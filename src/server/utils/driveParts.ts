// The Google agent sees only encrypted, numbered parts. No raw database or object
// download endpoint. Reads go through the application's existing storage adapters.
import { readSource, type SourceRun } from './driveRelease.ts';
import { Buffer } from 'node:buffer';
import type { SqlDatabase } from '../db/database.ts';
import type { Incremental, Delta } from './driveIncremental.ts';

export class BackupFailure extends Error {}
export function need(condition:unknown, code:string): asserts condition {
  if(!condition) throw new BackupFailure(code);
}
export const digest=async (value:string|Uint8Array)=>Buffer.from(await crypto.subtle.digest('SHA-256',
  typeof value==='string'?new TextEncoder().encode(value):new Uint8Array(value))).toString('hex');
export const secret=(k:string)=>new Uint8Array(Buffer.from(k,'hex'));
export async function mac(key:string, body:string){
  const h=await crypto.subtle.importKey('raw',secret(key),{name:'HMAC',hash:'SHA-256'},false,['sign']);
  return Buffer.from(await crypto.subtle.sign('HMAC',h,new TextEncoder().encode(body))).toString('hex');
}

export interface DriveEnv {
  ANDROID_TENANT?: string;
  BUCKET?: R2Bucket;
  ASSETS?: Fetcher;
  DB?: SqlDatabase;
  DRIVE_AGENT_SECRET?: string;
  DRIVE_ARCHIVE_KEY?: string;
  DRIVE_MANIFEST_KEY?: string;
}
export type ActiveDrive = Required<Omit<DriveEnv,'ASSETS'>> & Pick<DriveEnv,'ASSETS'>;
export function isReady(env:DriveEnv):env is ActiveDrive {
  const keys=[env.DRIVE_AGENT_SECRET,env.DRIVE_ARCHIVE_KEY,env.DRIVE_MANIFEST_KEY];
  return !!env.DB && !!env.BUCKET && ['document-manage','bpnm'].includes(env.ANDROID_TENANT??'') &&
    keys.every(k=>typeof k==='string' && /^[a-f0-9]{64}$/.test(k)) && new Set(keys).size===3;
}
export const controlKey=(tenant:string)=>'drive_backup_agent:'+tenant;
export type Phase='database'|'objects'|'checkObjects'|'checkDatabase'|'manifest';
export interface Position {
  phase:Phase; table:number; offset:number; after:string; dbHash:string; objectHash:string;
  cursor?:string; rowid?:string;
  checkHash:string; count:number; bytes:number; records:number; rows:number;
}
export function initial():Position{
  return {phase:'database',table:0,offset:0,after:'',dbHash:'',objectHash:'',checkHash:'',count:0,bytes:0,records:0,rows:0};
}
export type Run={format?:2|3;incremental?:Incremental;source?:SourceRun;id:string; started:number; index:number; chain:string; pos:Position; keyId:string;
  pending?:{hash:string; pos:Position; final:boolean;delta?:Delta}};
export async function archiveKeyId(env:ActiveDrive){
  return (await digest(Buffer.concat([secret(env.DRIVE_ARCHIVE_KEY),secret(env.DRIVE_MANIFEST_KEY)]))).slice(0,24);
}

const quote=(name:string)=>'"'+name.replaceAll('"','""')+'"';
const chain=async(last:string,part:string)=>digest(last+':'+await digest(part));
const LIMIT=256*1024*1024;
const PIECE=5*1024*1024;
// Keep the old page boundaries on in-flight v1 jobs. Otherwise the second
// inventory would hash different pages and incorrectly reject the same input.
export const fastLimits={objects:36,parallel:4,rows:192,checkPages:8};
const required=['documents','contracts','partners','attachments','users','d1_migrations','file_uploads','uploaded_files',
  'file_chunks','meta','app_config','storage_cleanup','record_history','audit_logs','notifications','auth_revoked_sessions',
  'auth_login_failures','system_data','number_sequences','import_batches','number_guard','write_guard','number_registry',
  'file_guard','partner_code_keys','request_commits'];

// SQLite encodes literals itself. Integers never pass through a JS number and
// hex protects embedded NULs. Bound the number of queries per Google invocation.
export async function sqlChunk(env:ActiveDrive,p:Position,fast:boolean,seek=false){
  const db=env.DB;
  const objects=(await db.prepare("SELECT type,name,sql FROM sqlite_schema WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '\\_cf\\_%' ESCAPE '\\' ORDER BY type,name")
    .all<{type:string;name:string;sql:string}>()).results;
  const tables=objects.filter(v=>v.type==='table');
  need(required.every(t=>tables.some(v=>v.name===t)) && !tables.some(v=>/VIRTUAL TABLE/i.test(v.sql)),'SCHEMA_MISMATCH');
  const seq=await db.prepare("SELECT 1 FROM sqlite_schema WHERE name='sqlite_sequence'").first();
  if(seq)tables.push({type:'table',name:'sqlite_sequence',sql:'DELETE FROM sqlite_sequence'});
  let sql='',remaining=fast?fastLimits.rows:64;
  for(let k=0;k<6 && p.table<tables.length && remaining>0;k++){
    const {name,sql:ddl}=tables[p.table];
    need(/^[a-zA-Z0-9_]+$/.test(name),'SCHEMA_MISMATCH');
    if(!p.offset)sql+=ddl+';\n';
    const fields=(await db.prepare('PRAGMA table_info('+quote(name)+')').all<{name:string}>()).results;
    need(fields.length>0,'SCHEMA_MISMATCH');
    const cols=fields.map(f=>quote(f.name));
    const values=cols.map(c=>"CASE typeof("+c+") WHEN 'text' THEN 'CAST(X'''||hex("+c+")||''' AS TEXT)' WHEN 'real' THEN printf('%!.17g',"+c+") ELSE quote("+c+") END").join("||','||");
    // Do not reactivate a saved schedule on a restored installation.
    // Backup checkpoints and the opaque block cache must never back themselves up.
    const filter=name==='meta'?"key NOT GLOB 'drive_backup_ref:*' AND key NOT IN ('drive_backup_agent:document-manage','drive_backup_agent:bpnm')":'';
    const clauses=[filter,seek && p.rowid!==undefined?'rowid>CAST(? AS INTEGER)':''].filter(Boolean);
    const where=clauses.length?' WHERE '+clauses.join(' AND '):'';
    const query='SELECT '+values+' AS line'+(seek?',CAST(rowid AS TEXT) AS rid':'')+' FROM '+quote(name)+where+
      ' ORDER BY rowid LIMIT ?'+(seek?'':' OFFSET ?');
    const take=fast && name==='file_chunks'?Math.min(2,remaining):remaining;
    const args=seek?(p.rowid===undefined?[take]:[p.rowid,take]):[take,p.offset];
    const rows=(await db.prepare(query).bind(...args).all<{line:string;rid:string}>()).results;
    for(const row of rows){
      need(typeof row.line==='string','SQL_INVALID');
      sql+='INSERT INTO '+quote(name)+' ('+cols.join(',')+') VALUES ('+row.line+');\n';
      if(p.phase==='database'){
        p.rows++;
        if(['documents','contracts','partners'].includes(name))p.records++;
      }
    }
    if(rows.length<take){p.table++;p.offset=0;delete p.rowid;}
    else {p.offset+=rows.length;if(seek)p.rowid=rows.at(-1)!.rid;}
    remaining-=rows.length;
    if(sql.length>1024*1024 || (fast && name==='file_chunks' && rows.length===take))break;
  }
  const done=p.table===tables.length;
  if(done)for(const obj of objects.filter(v=>v.type!=='table'))sql+=obj.sql+';\n';
  need(Buffer.byteLength(sql)<=8*1024*1024,'PART_LIMIT');
  if(p.phase==='database'){
    p.dbHash=await chain(p.dbHash,sql);
    p.bytes+=Buffer.byteLength(sql);
    if(done)p.phase='objects';
    return {kind:'sql',sql};
  }
  p.checkHash=await chain(p.checkHash,sql);
  if(done){
    need(p.dbHash===p.checkHash,'SOURCE_CHANGED');
    p.phase='manifest';
  }
  return null;
}

const references="SELECT file_key AS k,NULL AS h,file_size AS n FROM documents UNION ALL "+
  "SELECT file_key,NULL,file_size FROM contracts UNION ALL SELECT file_key,sha256,size FROM attachments UNION ALL "+
  "SELECT key,sha256,size FROM file_uploads WHERE key NOT IN (SELECT key FROM storage_cleanup WHERE status IN ('pending','deleted'))";

export async function inventoryPage(env:ActiveDrive,p:Position,fast:boolean){
  const listing=await env.BUCKET.list({limit:fast?fastLimits.objects:24,...(p.cursor?{cursor:p.cursor}:{})});
  need(!listing.truncated || (listing.objects.length && listing.cursor && listing.cursor!==p.cursor),'PAGE_MISSING');
  const page:R2Object[]=[];
  let bytes=0;
  for(const o of listing.objects){
    // A list page may span multiple encrypted parts. Reuse its cursor and
    // skip only the keys already acknowledged in the previous part.
    if(Buffer.compare(Buffer.from(o.key),Buffer.from(p.after))<=0)continue;
    need(/^uploads\/[^\\/:*?"<>|\x00-\x1f]+$/.test(o.key) && !o.key.includes('..') && o.size<=PIECE,'UNSUPPORTED_FILE');
    if(bytes+o.size>PIECE)break;
    page.push(o);bytes+=o.size;
  }
  need(page.length || (!listing.truncated && !listing.objects.length && !p.after),'PAGE_MISSING');
  const end=page.at(-1)?.key??'';
  const consumed=end===(listing.objects.at(-1)?.key??'');
  const done=consumed && !listing.truncated;
  if(consumed)p.cursor=listing.truncated?listing.cursor:undefined;
  const description=JSON.stringify(page.map(o=>[o.key,o.size,o.etag,o.version,o.uploaded.toISOString()]));
  return {page,bytes,done,end,description};
}
export async function readObjects(env:ActiveDrive,page:R2Object[],fast:boolean){
  const one=async(item:R2Object)=>{
    const obj=await env.BUCKET.get(item.key);
    need(obj && obj.etag===item.etag && obj.version===item.version,'SOURCE_CHANGED');
    const data=new Uint8Array(await obj.arrayBuffer());
    need(data.length===item.size,'FILE_SIZE');
    const h=obj.httpMetadata??{};
    const metadata={ContentType:h.contentType,ContentEncoding:h.contentEncoding,ContentLanguage:h.contentLanguage,
      ContentDisposition:h.contentDisposition,CacheControl:h.cacheControl,Expires:h.cacheExpiry?.toISOString(),
      Metadata:obj.customMetadata??{},StorageClass:obj.storageClass};
    return {key:item.key,size:data.length,sha256:await digest(data),metadata,body:Buffer.from(data).toString('base64')};
  };
  const items:Awaited<ReturnType<typeof one>>[]=[];
  const width=fast?fastLimits.parallel:1;
  for(let i=0;i<page.length;i+=width)items.push(...await Promise.all(page.slice(i,i+width).map(one)));
  return items;
}
export async function checkReferences(env:ActiveDrive,after:string,end:string,done:boolean,
  items:{key:string;size:number;sha256:string}[]){
  const refs=await env.DB.prepare('SELECT DISTINCT k,h,n FROM ('+references+
    ") WHERE k GLOB 'uploads/*' AND k > ? AND (?=1 OR k<=?) AND NOT EXISTS (SELECT 1 FROM uploaded_files WHERE key=k)")
    .bind(after,Number(done),end).all<{k:string;h:string|null;n:number|null}>();
  for(const ref of refs.results){
    const f=items.find(v=>v.key===ref.k);
    need(f,'FILE_MISSING');
    need(!ref.h || f.sha256===ref.h,'FILE_HASH');
    need(!ref.n || f.size===ref.n,'FILE_SIZE');
  }
}
export async function objectChunk(env:ActiveDrive,p:Position,fast:boolean){
  const {page,bytes,done,end,description}=await inventoryPage(env,p,fast);
  if(p.phase==='checkObjects'){
    p.checkHash=await chain(p.checkHash,description);
    p.after=end;
    if(done){
      need(p.checkHash===p.objectHash,'SOURCE_CHANGED');
      p.phase='checkDatabase';p.checkHash='';p.table=0;p.offset=0;
    }
    return null;
  }
  const items=await readObjects(env,page,fast);
  await checkReferences(env,p.after,end,done,items);
  p.after=end;p.bytes+=bytes;p.count+=items.length;
  p.objectHash=await chain(p.objectHash,description);
  if(done){p.phase='checkObjects';p.after='';}
  return {kind:'objects',items};
}

async function partPayload(env:ActiveDrive,run:Run,p:Position){
  if(run.source){
    const src=run.source;
    need(src.parts>0 && run.index<src.parts,'SOURCE_LIMIT');
    let block;
    try{block=await readSource(env.ASSETS,src,run.index);}catch{throw new BackupFailure('SOURCE_ASSET');}
    const bytes=new Uint8Array(block.clear);
    need(await digest(bytes)===block.hash,'SOURCE_HASH');
    p.bytes+=bytes.length;
    if(run.index+1===src.parts){
      need(p.bytes===src.bytes,'SOURCE_SIZE');
      p.phase='manifest';
    }
    return {kind:'source',body:Buffer.from(bytes).toString('base64')};
  }
  const fast=run.format===2;
  if(p.phase==='checkObjects' && fast){
    // Several read-only pages can share a signed request. The checkpoint is
    // written only after the whole batch succeeds.
    for(let n=0;n<fastLimits.checkPages && p.phase==='checkObjects';n++)await objectChunk(env,p,true);
    return null;
  }
  if(p.phase==='database'||p.phase==='checkDatabase')return sqlChunk(env,p,fast);
  return objectChunk(env,p,fast);
}

// Only publish the authenticated manifest after a second read of both inventories.
// Each ciphertext digest binds its position in the chain and is acknowledged
// only after Apps Script reads the saved bytes back from Drive.
export async function preparePart(env:ActiveDrive, run:Run){
  const pos={...run.pos};
  need(run.keyId===await archiveKeyId(env),'KEY_CHANGED');
  const context=['drive-v1',env.ANDROID_TENANT,run.id,run.index].join('/');
  const final=pos.phase==='manifest';
  const value=final?{kind:run.source?'source-manifest':'manifest',source:run.source,version:1,tenant:env.ANDROID_TENANT,id:run.id,keyId:run.keyId,
    dataAt:new Date(run.started).toISOString(),parts:run.index,chain:run.chain,counts:pos}:
    await partPayload(env,run,pos);
  need(pos.bytes<=LIMIT && run.index<10000,'COST_LIMIT');
  if(!value)return {pos};
  const nonce=crypto.getRandomValues(new Uint8Array(12));
  const key=await crypto.subtle.importKey('raw',secret(env.DRIVE_ARCHIVE_KEY),'AES-GCM',false,['encrypt']);
  const encrypted=await crypto.subtle.encrypt({name:'AES-GCM',iv:nonce,additionalData:new TextEncoder().encode(context)},
    key,new TextEncoder().encode(JSON.stringify(value)));
  const payload=Buffer.concat([nonce,Buffer.from(encrypted)]);
  const data=final?Buffer.concat([secret(await mac(env.DRIVE_MANIFEST_KEY,context+'/'+await digest(payload))),payload]):payload;
  return {pos,hash:await digest(data),data:data.toString('base64'),final};
}
