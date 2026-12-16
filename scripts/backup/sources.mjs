import { join } from 'node:path';
import { readFileSync, mkdtempSync, unlinkSync, rmdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { check, root, remoteIdentity } from '../lib/tenant.mjs';
import { exportSql, openSource, diskFiles, safeKey, sha, loadSql, fingerprint } from './snapshot.mjs';
import { readJson } from './archive.mjs';

export function pagesOf(items){
  const pages=[];
  do {pages.push(Math.min(1000,items.length-pages.length*1000));} while(pages.length*1000<items.length);
  return {items,pages};
}
export function localSource(path,tenant){
  const marker=readJson(join(path,'synthetic.json'));
  check(marker.tenant===tenant && marker.synthetic===true,'WRONG_SOURCE');
  const sql=()=>{
    const db=openSource(join(path,'app.db'));
    try{return exportSql(db);}finally{db.close();}
  };
  return {
    sql, list:()=>pagesOf(diskFiles(join(path,'uploads'))),
    get:({key})=>({data:readFileSync(join(path,key)),metadata:{ContentType:key.endsWith('.pdf')?'application/pdf':'application/octet-stream',Metadata:{origin:'fixture'}}}),
    unchanged:bytes=>sha(bytes)===sha(sql()),
  };
}
export function pagedObjects(fetchPage) {
  const seen=new Set(), items=[], pages=[];
  let cursor;
  do {
    const result=fetchPage(cursor);
    const page=result.Contents??[];
    check(typeof result.IsTruncated==='boolean' && page.length===result.KeyCount && page.length<=1000,'PAGE_COUNT');
    pages.push(page.length);
    for (const f of page) {
      check(Number.isSafeInteger(f.Size) && f.Size>=0 && f.ETag && f.LastModified,'PAGE_METADATA');
      items.push({key:safeKey(f.Key),size:f.Size,etag:f.ETag,modified:f.LastModified});
    }
    cursor=result.NextContinuationToken;
    check(Boolean(cursor)===result.IsTruncated && (!cursor || !seen.has(cursor)),'PAGE_MISSING');
    seen.add(cursor);
  }while(cursor);
  return {items,pages};
}

// Only read operations. Independent process credentials and an approved private
// scratch mount are supplied by operations. Neither stderr nor signed URLs escape.
export function remoteSource(cfg,deadline) {
  const source=remoteIdentity(cfg.tenant);
  const token=process.env.CLOUDFLARE_API_TOKEN;
  const access=process.env.R2_READ_KEY_ID, secret=process.env.R2_READ_SECRET;
  check(token && access && secret,'SOURCE_AUTH');
  const base={PATH:process.env.PATH,HOME:process.env.HOME,SystemRoot:process.env.SystemRoot,CI:'true',WRANGLER_SEND_METRICS:'false'};
  function run(command,args,credentials) {
    for(let attempt=0;attempt<3;attempt++){
      const left=deadline-Date.now();
      check(left>0,'TIMEOUT');
      try{
        return execFileSync(command,args,{env:{...base,...credentials},windowsHide:true,
          stdio:['ignore','pipe','pipe'],timeout:Math.min(left,300000),maxBuffer:16*1024*1024,encoding:'utf8'});
      }catch(e){
        if(e.code==='ETIMEDOUT')throw new Error('TIMEOUT');
        if(attempt===2 || e.code==='ENOENT')throw new Error('SOURCE_UNAVAILABLE');
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,250*2**attempt);
      }
    }
  }
  function s3(action,params){
    return JSON.parse(run('aws',['s3api',action,'--endpoint-url','https://'+source.account+'.r2.cloudflarestorage.com',
      '--bucket',source.bucket,'--region','auto','--output','json','--no-paginate',...params],
    {AWS_ACCESS_KEY_ID:access,AWS_SECRET_ACCESS_KEY:secret,AWS_EC2_METADATA_DISABLED:'true',AWS_MAX_ATTEMPTS:'1'}));
  }
  function temp(fn){
    const dir=mkdtempSync(join(cfg.scratch,'capture-')), path=join(dir,'data');
    try{return fn(path);}finally{
      try{unlinkSync(path);}catch(e){if(e.code!=='ENOENT')throw e;}
      rmdirSync(dir);
    }
  }
  function sql(){
    return temp(path=>{
      run(process.execPath,[join(root,'node_modules/wrangler/bin/wrangler.js'),'d1','export',source.database,'--remote',
        '--output',path,'--config',join(root,'wrangler.jsonc'),...(source.tenant==='bpnm'?[]:['--env',source.tenant])],
        {CLOUDFLARE_ACCOUNT_ID:source.account,CLOUDFLARE_API_TOKEN:token});
      return readFileSync(path);
    });
  }
  return {
    sql, list:()=>pagedObjects(cursor=>s3('list-objects-v2',['--max-keys','1000',...(cursor?['--continuation-token',cursor]:[])])),
    get:item=>temp(path=>{
      check(item.size<=cfg.limitBytes,'COST_LIMIT');
      const info=s3('get-object',['--key',item.key,'--if-match',item.etag,path]);
      check(info.ETag===item.etag && info.ContentLength===item.size,'SOURCE_CHANGED');
      const metadata=Object.fromEntries(['ContentType','ContentDisposition','ContentEncoding','ContentLanguage','CacheControl','Expires','Metadata','StorageClass'].filter(k=>info[k]!=null).map(k=>[k,info[k]]));
      return {metadata,data:readFileSync(path)};
    }),
    unchanged:(_,rows)=>{
      const end=loadSql(sql());
      try{return JSON.stringify(fingerprint(end))===JSON.stringify(rows);}finally{end.close();}
    }
  };
}
