import { createCipheriv, createDecipheriv, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, readdirSync, lstatSync } from 'node:fs';
import { join } from 'node:path';
import { sha, fingerprint, migrationDigest, schemaVersion, loadSql, reconcile, safeKey, diskFiles } from './snapshot.mjs';
import { check } from '../lib/tenant.mjs';

export const now=()=>new Date().toISOString();
export const uid=()=>randomUUID();
export const validId=id=>check(/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(id),'INVALID_ID');
export const write=(path,data)=>writeFileSync(path,data,{flag:'wx',mode:0o600,flush:!process.permission});
export const readJson=path=>JSON.parse(readFileSync(path,'utf8'));
export const makeDir=path=>mkdirSync(path,{mode:0o700});
const mac=(key,data)=>createHmac('sha256',key).update(data).digest();
export function keyring(folder,tenant){
  const keys=['cipher','signature'].map(label=>readFileSync(join(folder,tenant+'.'+label)));
  check(keys.every(k=>k.length===32)&&!keys[0].equals(keys[1]),'KEY_INVALID');
  return {cipher:keys[0],signature:keys[1],keyId:sha(Buffer.concat(keys)).slice(0,24)};
}
function seal(key,context,bytes){
  const nonce=randomBytes(12);
  const cipher=createCipheriv('aes-256-gcm',key,nonce);
  cipher.setAAD(Buffer.from(context));
  return Buffer.concat([nonce,cipher.update(bytes),cipher.final(),cipher.getAuthTag()]);
}
function open(key,context,bytes,code){
  try {
    const cipher=createDecipheriv('aes-256-gcm',key,bytes.subarray(0,12));
    cipher.setAAD(Buffer.from(context));
    cipher.setAuthTag(bytes.subarray(-16));
    return Buffer.concat([cipher.update(bytes.subarray(12,-16)),cipher.final()]);
  } catch {throw new Error(code);}
}
const pageName=i=>'page-'+i+'.bin';
const equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const pageLimit=1000;
const pageBytes=32*1024*1024;
export function createArchive({id,tenant,folder,keys,source,revision,configHash,environment,limitBytes,deadline,simulate}){
  validId(id);
  const start=now(), dbBytes=source.sql();
  check(Date.now()<deadline,'TIMEOUT');
  const database=loadSql(dbBytes);
  const context=tenant+'/'+id+'/';
  const checkTime=()=>check(Date.now()<deadline,'TIMEOUT');
  let total=0;
  function store(name,bytes){
    checkTime();
    total+=bytes.length;
    check(total<=limitBytes,'COST_LIMIT');
    write(join(folder,name),seal(keys.cipher,context+name,bytes));
  }
  try {
    const rows=fingerprint(database);
    const before=source.list();
    const files=[],pages=[];
    const dataAt=source.dataAt??start;
    const encountered=new Set();
    let chunks=[],length=0;
    function flush(){
      if(!chunks.length)return;
      const name=pageName(pages.length),bytes=Buffer.concat(chunks);
      store(name,bytes);
      pages.push({count:chunks.length,sha256:sha(bytes),size:length});
      chunks=[];length=0;
    }
    store('database.bin',dbBytes);
    simulate?.('after-sql');
    for(const item of before.items){
      checkTime();
      const key=safeKey(item.key);
      check(!encountered.has(key.toLowerCase()),'DUPLICATE_KEY');
      encountered.add(key.toLowerCase());
      const {data,metadata}=source.get(item);
      check(data.length===item.size && (!item.sha256 || sha(data)===item.sha256),'SOURCE_CHANGED');
      if(chunks.length===pageLimit || length+data.length>pageBytes)flush();
      files.push({key,metadata,size:data.length,sha256:sha(data)});
      chunks.push(data);
      length+=data.length;
    }
    flush();
    const audit=reconcile(database,files);
    const legacyBytes=audit.legacy.reduce((n,f)=>n+f.size,0);
    const after=source.list();
    check(equal(before,after) && source.unchanged(dbBytes,rows),'SOURCE_CHANGED');
    const manifest={format:1,tenant,id,revision,configHash,environment,dataAt,createdAt:now(),keyId:keys.keyId,
      schema:schemaVersion,migrationDigest,rows,sqlHash:sha(dbBytes),sqlSize:dbBytes.length,
      sourcePages:before.pages,pages,files,fileCount:files.length,legacyBytes,totalBytes:files.reduce((n,f)=>n+f.size,0),audit};
    const body=seal(keys.cipher,context+'manifest',Buffer.from(JSON.stringify(manifest)));
    const signed=Buffer.concat([mac(keys.signature,body),body]);
    checkTime();
    // A partial directory never receives this final, authenticated commit marker.
    write(join(folder,'manifest.bin'),signed);
    return {...manifest,manifestHash:sha(signed)};
  } finally { database.close(); }
}

export function verifyArchive({folder,tenant,id,keys,environment,consume,expectedHash,deadline=Infinity}){
  validId(id);
  const context=tenant+'/'+id+'/';
  const read=(name,code)=>{
    const path=join(folder,name);
    try { check(lstatSync(path).isFile(),code);return readFileSync(path); }
    catch(err){ throw new Error(['EACCES','ERR_ACCESS_DENIED'].includes(err.code)?'STORE_DENIED':code); }
  };
  const signed=read('manifest.bin','INCOMPLETE'),body=signed.subarray(32);
  check(signed.length>60 && timingSafeEqual(mac(keys.signature,body),signed.subarray(0,32)),'MANIFEST_MAC');
  const manifestHash=sha(signed);
  if(expectedHash)check(expectedHash===manifestHash,'MANIFEST_CHANGED');
  const m=JSON.parse(open(keys.cipher,context+'manifest',body,'KEY_OR_TENANT'));
  check(m.format===1 && m.tenant===tenant && m.id===id && m.keyId===keys.keyId && m.environment===environment,'WRONG_SNAPSHOT');
  check(Number.isFinite(Date.parse(m.dataAt))&&m.dataAt<=m.createdAt && m.createdAt<=now(),'INVALID_TIME');
  check(m.schema===schemaVersion && m.migrationDigest===migrationDigest,'SCHEMA_MISMATCH');
  const sql=open(keys.cipher,context+'database.bin',read('database.bin','SQL_MISSING'),'SQL_HASH');
  check(sql.length===m.sqlSize && sha(sql)===m.sqlHash,'SQL_HASH');
  const db=loadSql(sql);
  try {
    check(equal(fingerprint(db),m.rows),'ROW_MISMATCH');
    const names=new Set(['database.bin','manifest.bin']);
    let n=0,total=0;
    const unique=new Set();
    for(const [index,page] of m.pages.entries()){
      check(Date.now()<deadline,'TIMEOUT');
      const name=pageName(index);
      names.add(name);
      const bytes=open(keys.cipher,context+name,read(name,'PAGE_MISSING'),'PAGE_HASH');
      check(bytes.length===page.size && sha(bytes)===page.sha256 && page.count>0 && page.count<=pageLimit,'PAGE_HASH');
      let offset=0;
      for(let j=0;j<page.count;j++){
        const f=m.files[n++];
        check(f && f.size>=0 && !unique.has(safeKey(f.key).toLowerCase()),'INDEX_INVALID');
        unique.add(f.key.toLowerCase());
        const file=bytes.subarray(offset,offset+f.size);
        check(file.length===f.size && sha(file)===f.sha256,'FILE_HASH');
        consume?.(f,file);
        offset+=f.size;
      }
      check(offset===bytes.length,'PAGE_LENGTH');
      total+=offset;
    }
    check(n===m.fileCount && n===m.files.length && total===m.totalBytes &&
      m.sourcePages.length>=1 && m.sourcePages.reduce((sum,count)=>sum+count,0)===n,'PAGE_COUNT');
    check(equal(reconcile(db,m.files),m.audit) && m.legacyBytes===m.audit.legacy.reduce((n,f)=>n+f.size,0),'REFERENCE_MISMATCH');
    const extras=readdirSync(folder).filter(name=>!names.has(name)).length;
    return {manifest:{...m,manifestHash,extras},sql};
  } finally { db.close(); }
}

// The restore process has no access to the source. Always authenticate the whole
// set before creating output, then re-read each page while writing the fresh copy.
export function recover(options,output,simulate) {
  const {manifest:m,sql}=verifyArchive(options);
  check(readdirSync(output).length===0,'TARGET_NOT_EMPTY');
  const folder=join(output,'uploads');
  makeDir(folder);
  const db=loadSql(sql,join(output,'app.db'));
  try {
    simulate?.('restoring');
    verifyArchive({...options,expectedHash:m.manifestHash,consume:(f,data)=>write(join(output,f.key),data)});
    const files=diskFiles(folder);
    const expected=m.files.map(({key,size,sha256})=>({key,size,sha256})).sort((a,b)=>a.key<b.key?-1:1);
    check(equal(files,expected) && equal(fingerprint(db),m.rows),'RESTORE_DIFFERENCE');
    check(equal(reconcile(db,files),m.audit),'REFERENCE_MISMATCH');
    // Private staging input. The CLI never imports into a remote database.
    write(join(output,'database.sql'),sql);
    check(sha(readFileSync(join(output,'database.sql')))===m.sqlHash,'SQL_HASH');
    write(join(output,'metadata.json'),JSON.stringify(m.files));
    check(equal(readJson(join(output,'metadata.json')),m.files),'METADATA_MISMATCH');
    return m;
  } finally {db.close();}
}
