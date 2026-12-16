import { DatabaseSync, constants as sqlite } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, lstatSync } from 'node:fs';
import { join } from 'node:path';
import { root, check } from '../lib/tenant.mjs';

export const sha = bytes => createHash('sha256').update(bytes).digest('hex');
export const migrations = readdirSync(join(root,'migrations')).filter(n=>n.endsWith('.sql')).sort();
export const schemaVersion = migrations.at(-1);
export const migrationDigest = sha(migrations.map(n=>sha(readFileSync(join(root,'migrations',n),'utf8').replaceAll('\r\n','\n'))).join(':'));
const ident = name => '"' + name.replaceAll('"','""') + '"';
const asHex = bytes => "X'" + Buffer.from(bytes).toString('hex') + "'";
function literal(value) {
  if (value === null) return 'NULL';
  if (value instanceof Uint8Array) return asHex(value);
  if (typeof value === 'string') return value.includes('\0') ? 'CAST('+asHex(value)+' AS TEXT)' : "'" + value.replaceAll("'","''") + "'";
  check(typeof value === 'bigint' || Number.isFinite(value),'INVALID_NUMBER');
  return String(value);
}
export function openSource(path) {
  check(lstatSync(path).isFile(), 'SOURCE_UNAVAILABLE');
  return new DatabaseSync(path,{readOnly:true});
}

// Local equivalent of a full Wrangler export. Build secondary objects after rows,
// so loading the snapshot never fires application triggers.
export function exportSql(db) {
  db.exec('BEGIN');
  try {
    const objects=db.prepare("SELECT type,name,sql FROM sqlite_schema WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY name").all();
    const lines=[];
    for(const {name,sql} of objects.filter(o=>o.type==='table')) {
      check(!/CREATE VIRTUAL/i.test(sql),'VIRTUAL_TABLE');
      lines.push(sql+';');
      const q=db.prepare('SELECT * FROM '+ident(name));
      q.setReadBigInts(true);
      for(const row of q.iterate()) {
        lines.push('INSERT INTO '+ident(name)+' VALUES ('+Object.values(row).map(literal).join(',')+');');
      }
    }
    if(db.prepare("SELECT 1 FROM sqlite_schema WHERE name='sqlite_sequence'").get()){
      lines.push('DELETE FROM sqlite_sequence;');
      for(const {name,seq} of db.prepare('SELECT * FROM sqlite_sequence').all())
        lines.push('INSERT INTO sqlite_sequence VALUES ('+literal(name)+','+literal(seq)+');');
    }
    for(const o of objects.filter(o=>o.type!=='table')) lines.push(o.sql+';');
    return Buffer.from(lines.join('\n')+'\n');
  } finally { db.exec('ROLLBACK'); }
}

export function loadSql(bytes,path=':memory:'){
  const db = new DatabaseSync(path,{enableForeignKeyConstraints:false,allowExtension:false});
  try {
    db.setAuthorizer((op, arg)=>[sqlite.SQLITE_ATTACH,sqlite.SQLITE_DETACH,sqlite.SQLITE_CREATE_VTABLE].includes(op)
      || (op===sqlite.SQLITE_PRAGMA && !['defer_foreign_keys','foreign_keys'].includes(String(arg).toLowerCase()))
      ? sqlite.SQLITE_DENY : sqlite.SQLITE_OK);
    // Drive v3 SQL pages end at statement boundaries. Do not concatenate a
    // large database export into one V8 string.
    if(Array.isArray(bytes)){for(const page of bytes)db.exec(page.toString('utf8'));}
    else db.exec(bytes.toString('utf8'));
    db.setAuthorizer(null);
    check(!db.isTransaction,'SQL_INCOMPLETE');
    db.exec('PRAGMA foreign_keys=ON');
    return db;
  } catch {db.close(); throw new Error('SQL_INVALID');}
}

// Independent of the SQL encoder. Canonicalise typed rows, including their PK,
// without trusting insertion order, SQL quoting or number of records alone.
export function fingerprint(db) {
  const ddl=db.prepare("SELECT type,name,tbl_name,sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name").all();
  const tables=Object.create(null);
  for(const {name,type} of ddl) {
    if(type!=='table') continue;
    const q=db.prepare('SELECT * FROM '+ident(name));
    q.setReadBigInts(true);
    const rows=[];
    for(const row of q.iterate()) rows.push(sha(JSON.stringify(row,(_,v)=>typeof v==='bigint'?['integer',String(v)]:v instanceof Uint8Array?['blob',Buffer.from(v).toString('base64')]:v)));
    tables[name]={count:rows.length,sha256:sha(rows.sort().join(''))};
  }
  const sequence=db.prepare("SELECT 1 FROM sqlite_schema WHERE name='sqlite_sequence'").get()
    ?db.prepare('SELECT * FROM sqlite_sequence ORDER BY name').all():[];
  return {ddl:sha(JSON.stringify([ddl,sequence])), tables};
}
export function validateDb(db) {
  check(db.prepare('PRAGMA integrity_check').get().integrity_check==='ok','INTEGRITY');
  check(!db.prepare('PRAGMA foreign_key_check').get(),'FOREIGN_KEY');
  const applied=db.prepare('SELECT name FROM d1_migrations ORDER BY id').all().map(r=>r.name);
  check(JSON.stringify(applied)===JSON.stringify(migrations),'SCHEMA_MISMATCH');
  check(db.prepare("SELECT value FROM meta WHERE key='legacy_import'").get(),'NO_SEED_FALLBACK');
  const tables=new Set(db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all().map(r=>r.name));
  for (const file of migrations) {
    const body=readFileSync(join(root,'migrations',file),'utf8');
    for(const match of body.matchAll(/CREATE TABLE (?:IF NOT EXISTS )?(\w+)/gi))
      check(tables.has(match[1]),'MISSING_TABLE');
  }
}

export function safeKey(key) {
  check(typeof key==='string' && /^uploads\/[^\\/:*?"<>|\x00-\x1f]+$/.test(key) && !key.includes('..')
    && !/[. ]$/.test(key) && !/^uploads\/(?:con|nul|prn|aux|com\d|lpt\d)(\.|$)/i.test(key),'UNSAFE_KEY');
  return key;
}

export function legacyFiles(db){
  const legacy=[];
  for(const row of db.prepare('SELECT * FROM uploaded_files ORDER BY key').all()){
    const chunks=db.prepare('SELECT * FROM file_chunks WHERE key=? ORDER BY chunk_index').all(row.key);
    if(!row.data) check(chunks.length && chunks.every((c,i)=>c.chunk_index===i && (!c.total_chunks || c.total_chunks===chunks.length)),'LEGACY_CHUNK');
    const encoded=row.data||chunks.map(c=>c.data).join('');
    const bytes=Buffer.from(encoded,'base64');
    check(bytes.toString('base64')===encoded && (!row.size || row.size===bytes.length),'LEGACY_INVALID');
    legacy.push({key:safeKey(row.key),sha256:sha(bytes),size:bytes.length,filename:row.filename,mime:row.mime_type});
  }
  check(!db.prepare('SELECT 1 FROM file_chunks c WHERE NOT EXISTS(SELECT 1 FROM uploaded_files u WHERE u.key=c.key)').get(),'LEGACY_CHUNK');
  return legacy;
}

// Match referencedFileKeys including soft-deleted rows, detached and superseded versions.
export function reconcile(db,files){
  validateDb(db);
  const legacy=legacyFiles(db);
  const entries=new Map(legacy.map(f=>[f.key,f]));
  const refs=new Map(), known=new Set();
  let links=0, samples=0;
  for(const f of files) {
    if(entries.has(f.key)) check(entries.get(f.key).sha256===f.sha256,'LEGACY_CONFLICT');
    entries.set(f.key,f);
  }
  const checkFile=(key,hash,size,owner)=>{
    if (!key) return;
    if (key.startsWith('samples/')) { samples++; return; }
    if (/^https?:\/\//i.test(key)) {links++; return;}
    const file=entries.get(safeKey(key));
    if(owner) {
      check(file,'FILE_MISSING');
      if(!refs.has(key))refs.set(key,new Set());
      refs.get(key).add(owner);
    }
    if(!file)return;
    if(hash) {check(file.sha256===hash,'FILE_HASH');known.add(key);}
    if(size)check(file.size===size,'FILE_SIZE');
  };
  for(const kind of ['document','contract']){
    for(const r of db.prepare('SELECT id,file_key,file_size,google_drive_url FROM '+kind+'s').iterate()) {
      checkFile(r.file_key,null,r.file_size,kind+':'+r.id);
      if(r.google_drive_url)links++;
    }
  }
  for(const a of db.prepare('SELECT * FROM attachments').iterate()){
    check(['document','contract'].includes(a.record_type)&&db.prepare('SELECT 1 FROM '+a.record_type+'s WHERE id=?').get(a.record_id),'ATTACHMENT_PARENT');
    checkFile(a.file_key,a.sha256,a.size,a.record_type+':'+a.record_id);
  }
  const retired=new Set(db.prepare("SELECT key FROM storage_cleanup WHERE status IN ('pending','deleted')").all().map(r=>r.key));
  for(const f of db.prepare('SELECT * FROM file_uploads').iterate()){
    if(!retired.has(f.key))check(f.stored_at && entries.has(f.key),'FILE_MISSING');
    checkFile(f.key,f.sha256,f.size,null);
  }
  return {legacy, links, samples, references:refs.size,shared:[...refs.values()].filter(s=>s.size>1).length,
    unreferenced:[...entries.keys()].filter(k=>!refs.has(k)).length,
    withoutPriorHash:[...entries.keys()].filter(k=>!known.has(k)).length};
}

export function diskFiles(folder) {
  return readdirSync(folder).sort().map(name=>{
    const path=join(folder,name);
    check(lstatSync(path).isFile(),'UNSAFE_KEY');
    const bytes=readFileSync(path);
    return {key:safeKey('uploads/'+name),size:bytes.length,sha256:sha(bytes)};
  });
}
