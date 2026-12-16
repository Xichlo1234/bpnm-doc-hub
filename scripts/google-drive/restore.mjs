// Offline only. No Google credentials, D1/R2 bindings, schema upgrade or cutover.
import {createDecipheriv, createHmac, timingSafeEqual} from 'node:crypto';
import {readFileSync, readdirSync, lstatSync, realpathSync} from 'node:fs';
import {join, resolve, basename, sep} from 'node:path';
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

export function readDrive({tenant,from,keys,out,verifyOnly=false}){
  identity(tenant);
  checkedDirs([from,keys,...(verifyOnly?[]:[out])]);
  const id=basename(resolve(from)).slice(tenant.length+1);
  validId(id);
  check(basename(resolve(from))===tenant+'-'+id,'WRONG_TENANT');
  const cipher=key(keys,tenant+'.cipher.hex'), signature=key(keys,tenant+'.signature.hex');
  check(!cipher.equals(signature),'KEY_INVALID');
  const keyId=sha(Buffer.concat([cipher,signature])).slice(0,24);
  const names=readdirSync(from);
  const count=names.length-1;
  check(count>0 && count<10000 && names.includes('manifest.sgb'),'INCOMPLETE');
  const context=i=>['drive-v1',tenant,id,i].join('/');
  function open(bytes,i){
    try{
      const dec=createDecipheriv('aes-256-gcm',cipher,bytes.subarray(0,12));
      dec.setAAD(Buffer.from(context(i)));
      dec.setAuthTag(bytes.subarray(-16));
      return JSON.parse(Buffer.concat([dec.update(bytes.subarray(12,-16)),dec.final()]).toString('utf8'));
    }catch{throw new Error('PART_AUTH');}
  }
  const signed=read(from,'manifest.sgb'),body=signed.subarray(32);
  const mac=createHmac('sha256',signature).update(context(count)+'/'+sha(body)).digest();
  check(signed.length>60 && timingSafeEqual(mac,signed.subarray(0,32)),'MANIFEST_MAC');
  const m=open(body,count);
  check(m.tenant===tenant && m.id===id && m.parts===count && m.version===1 &&
    m.keyId===keyId && m.counts.phase==='manifest' && Date.parse(m.dataAt)<=Date.now(),'REPORT_BINDING');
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
  check(m.kind==='manifest','REPORT_BINDING');
  function scan(output){
    const queries=[],files=[],seen=new Set();
    let chain='',bytes=0,sqlHash='';
    for(let i=0;i<count;i++){
      const data=read(from,String(i).padStart(6,'0')+'.sgb');
      chain=sha(chain+':'+sha(data));
      const part=open(data,i);
      if(part.kind==='sql'){
        check(!files.length && typeof part.sql==='string','BAD_SQL');
        queries.push(part.sql);bytes+=Buffer.byteLength(part.sql);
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
      check(bytes<=256*1024*1024,'COST_LIMIT');
    }
    check(chain===m.chain && sqlHash===m.counts.dbHash && files.length===m.counts.count && bytes===m.counts.bytes,'MANIFEST_CHANGED');
    return {sql:Buffer.from(queries.join('')),files};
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
  const report={tenant,id,keyId,dataAt:m.dataAt,manifestHash:sha(signed),schema:schemaVersion,tables:Object.keys(rows.tables).length,
    records:m.counts.records,files:files.length,legacy:audit.legacy.length,withoutPriorHash:audit.withoutPriorHash,
    unreferenced:audit.unreferenced,shared:audit.shared,sqlHash:sha(sql),applicationChecked:false,cutover:false};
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
