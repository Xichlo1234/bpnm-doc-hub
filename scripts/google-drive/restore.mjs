// Offline only. No Google credentials, D1/R2 bindings, schema upgrade or cutover.
import {createDecipheriv, createHash, createHmac, timingSafeEqual} from 'node:crypto';
import {readFileSync, readdirSync, lstatSync, realpathSync} from 'node:fs';
import {join, resolve, basename, dirname, sep} from 'node:path';
import {parseArgs} from 'node:util';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {root, check, identity} from '../lib/tenant.mjs';
import {sha, loadSql, fingerprint, safeKey, reconcile, diskFiles, schemaVersion} from '../backup/snapshot.mjs';
import {uid,validId,write,makeDir} from '../backup/archive.mjs';

function read(folder,name){
  const path=join(folder,name);
  check(lstatSync(path).isFile() && lstatSync(path).size<=16*1024*1024,'BAD_COMPONENT');
  return readFileSync(path);
}
function key(folder,name){
  const hex=read(folder,name).toString('utf8').trim();
  check(/^[a-f0-9]{64}$/.test(hex),'KEY_INVALID');
  return Buffer.from(hex,'hex');
}
function checkedDirs(list){
  const paths=[root,...list].map(p=>{
    const abs=resolve(p);
    check(realpathSync(abs)===abs && lstatSync(abs).isDirectory(),'UNSAFE_PATH');
    return (abs+sep).toLowerCase();
  });
  paths.forEach((p,i)=>check(!paths.some((q,j)=>i!==j && p.startsWith(q)),'UNSAFE_DESTINATION'));
}

function openArchive({tenant,from,keys,out,verifyOnly=false,expectedManifest}){
  identity(tenant);
  checkedDirs([from,keys,...(verifyOnly?[]:[out])]);
  const id=basename(resolve(from)).slice(tenant.length+1);
  check(basename(resolve(from))===tenant+'-'+id,'WRONG_TENANT');
  validId(id);
  const cipher=key(keys,tenant+'.cipher.hex'), signature=key(keys,tenant+'.signature.hex');
  check(!cipher.equals(signature),'KEY_INVALID');
  const keyId=sha(Buffer.concat([cipher,signature])).slice(0,24);
  const names=readdirSync(from);
  const count=names.length-1;
  check(count>=0 && count<10000 && names.includes('manifest.sgb'),'INCOMPLETE');
  const context=i=>['drive-v1',tenant,id,i].join('/');
  function open(bytes,i,aad=context(i)){
    try{
      const dec=createDecipheriv('aes-256-gcm',cipher,bytes.subarray(0,12));
      dec.setAAD(Buffer.from(aad));
      dec.setAuthTag(bytes.subarray(-16));
      return JSON.parse(Buffer.concat([dec.update(bytes.subarray(12,-16)),dec.final()]).toString('utf8'));
    }catch{throw new Error('PART_AUTH');}
  }
  const signed=read(from,'manifest.sgb'),incremental=count===0 && signed.subarray(0,4).toString()==='SGD3';
  if(expectedManifest)check(incremental && sha(signed)===expectedManifest,'MANIFEST_CHANGED');
  check(incremental || count>0,'INCOMPLETE');
  const pool=join(dirname(resolve(from)),tenant+'-blocks-v3');
  if(incremental)checkedDirs([from,pool,keys,...(verifyOnly?[]:[out])]);
  const offset=incremental?4:0;
  const body=signed.subarray(offset+32);
  const aad=incremental?'drive-manifest-v3/'+tenant+'/'+id:context(count);
  const mac=createHmac('sha256',signature).update(aad+'/'+sha(body)).digest();
  check(body.length>28 && timingSafeEqual(mac,signed.subarray(offset,offset+32)),'MANIFEST_MAC');
  const m=open(body,count,aad);
  check(m.tenant===tenant && m.id===id && (incremental?m.kind==='incremental' && m.version===3:m.parts===count && m.version===1) &&
    m.keyId===keyId && m.counts.phase==='manifest' && Date.parse(m.dataAt)<=Date.now(),'REPORT_BINDING');
  return {id,signature,keyId,count,open,signed,incremental,pool,m};
}

// Authenticate the small header first, independently of file and directory
// modification times. Only a full readDrive can establish recoverability.
export function inspectDataPoint({tenant,from,keys}){
  const {id,signed,incremental,m}=openArchive({tenant,from,keys,verifyOnly:true});
  check(incremental && Number.isFinite(Date.parse(m.dataAt)),'NOT_DATA_POINT');
  return {id,dataAt:m.dataAt,manifest:sha(signed)};
}

export function readDrive({tenant,from,keys,out,verifyOnly=false,expectedManifest,onBlock}){
  const {id,signature,keyId,count,open,signed,incremental,pool,m}=openArchive({tenant,from,keys,out,verifyOnly,expectedManifest});
  if(m.kind==='source-manifest'){
    const src=m.source;
    check(src && /^[a-f0-9]{40}$/.test(src.revision) && /^[a-f0-9]{64}$/.test(src.hash)
      && count===src.parts && count<=32 && src.bytes===m.counts.bytes,'SOURCE_BINDING');
    const blocks=[];
    let chain='',total=0;
    for(let i=0;i<count;i++){
      const raw=read(from,String(i).padStart(6,'0')+'.sgb');
      chain=sha(chain+':'+sha(raw));
      const item=open(raw,i);
      check(item.kind==='source' && typeof item.body==='string','BAD_PART');
      const block=Buffer.from(item.body,'base64');
      total+=block.length;
      check(total<=16*1024*1024,'COST_LIMIT');
      blocks.push(block);
    }
    const zip=Buffer.concat(blocks);
    check(chain===m.chain && total===src.bytes && sha(zip)===src.hash &&
      zip.subarray(0,4).toString('hex')==='504b0304' && zip.subarray(-40).toString()===src.revision,'SOURCE_HASH');
    const report={tenant,id,keyId,dataAt:m.dataAt,manifestHash:sha(signed),kind:'source',...src,cutover:false};
    if(verifyOnly)return report;
    const targetId=uid(),folder=join(out,targetId),name='source-'+src.revision+'.zip';
    makeDir(folder);
    write(join(folder,name),zip);
    check(sha(read(folder,name))===src.hash,'RESTORE_DIFFERENCE');
    const result={...report,targetId};
    write(join(folder,'verified.json'),JSON.stringify(result));
    return result;
  }
  check(incremental || m.kind==='manifest','REPORT_BINDING');
  function* blocks(){
    if(!incremental){
      let chain='';
      for(let i=0;i<count;i++){
        const data=read(from,String(i).padStart(6,'0')+'.sgb');
        chain=sha(chain+':'+sha(data));
        yield open(data,i);
      }
      check(chain===m.chain,'MANIFEST_CHANGED');
      return;
    }
    const {pages,refs}=m.inventory;
    check(Array.isArray(pages) && pages.length<1024 && Array.isArray(refs) && refs.length<256 &&
      sha(JSON.stringify([m.counts.dbHash,m.counts.objectHash,m.inventory]))===m.root,'MANIFEST_CHANGED');
    function load(hash){
      check(typeof hash==='string' && /^[a-f0-9]{64}$/.test(hash),'BAD_BLOCK');
      let bytes;
      try{bytes=read(pool,hash+'.sgb');}catch{throw Error('BLOCK_MISSING');}
      check(sha(bytes)===hash,'BLOCK_CHANGED');
      const block=open(bytes,0,'drive-block-v3/'+tenant+'/'+keyId);
      onBlock?.(hash,bytes);
      return block;
    }
    // Direct references only. A snapshot never walks another manifest. Filter
    // entries by slot so an old pack cannot resurrect a deleted or replaced file.
    let recent,part;
    for(let p=0;p<=pages.length;p++){
      const page=p===pages.length?{kind:'index',refs}:load(pages[p]);
      check(page.kind==='index' && Array.isArray(page.refs) && page.refs.length<=291,'BAD_INDEX');
      for(const [hash,index] of page.refs){
        if(recent!==hash){part=load(hash);recent=hash;}
        if(index===-1){
          check(part.kind==='sql','BAD_SQL');
          yield part;
        }else{
          check(Number.isInteger(index) && index>=0 && index<36 && part.kind==='objects' &&
            Array.isArray(part.items) && part.items[index],'BAD_INDEX');
          yield {kind:'objects',items:[part.items[index]]};
        }
      }
    }
  }
  function scan(output){
    const queries=[],files=[],seen=new Set();
    let bytes=0,sqlHash='';
    for(const part of blocks()){
      if(part.kind==='sql'){
        check(!files.length && typeof part.sql==='string','BAD_SQL');
        if(!output)queries.push(part.sql);
        bytes+=Buffer.byteLength(part.sql);
        sqlHash=sha(sqlHash+':'+sha(part.sql));
      }else{
        check(part.kind==='objects' && Array.isArray(part.items),'BAD_PART');
        for(const {key,size,metadata,sha256,body} of part.items){
          const name=safeKey(key);
          check(!seen.has(name.toLowerCase()),'DUPLICATE_KEY');
          seen.add(name.toLowerCase());
          const buf=Buffer.from(body,'base64');
          check(size===buf.length && sha(buf)===sha256,'FILE_HASH');
          files.push({key,size,metadata,sha256});
          bytes+=size;
          if(output)write(join(output,name),buf);
        }
      }
      check(bytes<=(incremental?64*1024**3:256*1024*1024),'COST_LIMIT');
    }
    check(sqlHash===m.counts.dbHash && files.length===m.counts.count && bytes===m.counts.bytes,'MANIFEST_CHANGED');
    return {sql:queries,files};
  }
  // Complete readback before writing anything. Authentication includes tenant,
  // backup UUID and part index. Never use SQL or a file from a different run.
  const {sql,files}=scan();
  const db=loadSql(sql);
  let rows,audit;
  try{
    rows=fingerprint(db);audit=reconcile(db,files);
    const records=['documents','contracts','partners'].reduce((n,k)=>n+rows.tables[k].count,0);
    const seq=db.prepare("SELECT 1 FROM sqlite_schema WHERE name='sqlite_sequence'").get()?
      db.prepare('SELECT COUNT(*) AS n FROM sqlite_sequence').get().n:0;
    check(records===m.counts.records && Object.values(rows.tables).reduce((n,t)=>n+t.count,seq)===m.counts.rows,'ROW_MISMATCH');
  }finally{db.close();}
  const sqlDigest=createHash('sha256');
  for(const page of sql)sqlDigest.update(page);
  const report={tenant,id,keyId,dataAt:m.dataAt,manifestHash:sha(signed),schema:schemaVersion,tables:Object.keys(rows.tables).length,
    records:m.counts.records,files:files.length,legacy:audit.legacy.length,withoutPriorHash:audit.withoutPriorHash,
    unreferenced:audit.unreferenced,shared:audit.shared,sqlHash:sqlDigest.digest('hex'),applicationChecked:false,cutover:false,
    incremental,bytes:m.counts.bytes,rows:m.counts.rows,tableHash:sha(JSON.stringify(rows)),fileHash:sha(JSON.stringify(files))};
  if(verifyOnly)return report;
  const targetId=uid(),folder=join(out,targetId);
  makeDir(folder);
  makeDir(join(folder,'uploads'));
  scan(folder);
  const raw=loadSql(sql,join(folder,'app.db'));
  try{
    const disk=diskFiles(join(folder,'uploads'));
    const index=files.map(({key,size,sha256})=>({key,size,sha256})).sort((a,b)=>a.key<b.key?-1:1);
    check(JSON.stringify(fingerprint(raw))===JSON.stringify(rows) && JSON.stringify(disk)===JSON.stringify(index)
      && JSON.stringify(reconcile(raw,disk))===JSON.stringify(audit),'RESTORE_DIFFERENCE');
    write(join(folder,'metadata.json'),JSON.stringify(files));
    check(readFileSync(join(folder,'metadata.json'),'utf8')===JSON.stringify(files),'METADATA_MISMATCH');
  }finally{raw.close();}
  const pre=spawnSync(process.execPath,[join(root,'scripts/preflight.mjs'),'--file',join(folder,'app.db'),'--json'],
    {cwd:root,env:{SystemRoot:process.env.SystemRoot},encoding:'utf8',windowsHide:true,timeout:60000});
  check(pre.status===0,'PREFLIGHT');
  const checkup=JSON.parse(pre.stdout);
  check(!checkup.blocking.length && !checkup.info.pending_migrations.length,'PREFLIGHT');
  const result={...report,targetId,warnings:checkup.warnings.length};
  if(incremental){
    const proof={tenant,id,manifest:report.manifestHash,verifiedAt:Date.now(),targetId,
      records:report.records,files:report.files,tableHash:report.tableHash,fileHash:report.fileHash,warnings:result.warnings};
    const mac=createHmac('sha256',signature).update('drive-drill-v3/'+JSON.stringify(proof)).digest('hex');
    write(join(folder,'drive-proof.json'),JSON.stringify({...proof,mac}));
  }
  write(join(folder,'verified.json'),JSON.stringify(result));
  return result;
}
if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  try{
    const {values:v,tokens}=parseArgs({tokens:true,options:{tenant:{type:'string'},from:{type:'string'},keys:{type:'string'},
      out:{type:'string'},'verify-only':{type:'boolean'}}});
    check(new Set(tokens.map(t=>t.name)).size===tokens.length && v.from && v.keys && !!v.out!==!!v['verify-only'],'BAD_ARGUMENTS');
    console.log(JSON.stringify(readDrive({...v,verifyOnly:v['verify-only']})));
  }catch(e){
    console.error('DRIVE_RESTORE_FAILED',/^[A-Z_]{3,40}$/.test(e.message)?e.message:'INVALID_PACKAGE');
    process.exitCode=1;
  }
}
