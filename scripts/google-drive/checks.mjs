import { test } from 'node:test';
import { buildSync } from 'esbuild';
import { randomBytes,randomUUID,createHmac } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { readFileSync, readdirSync, writeFileSync, mkdirSync, renameSync } from 'node:fs';
import assert from 'node:assert/strict';
import { fixture, appTest, oracle } from '../backup/fixtures.mjs';
import { readDrive } from './restore.mjs';
import { sha } from '../backup/snapshot.mjs';

const tenant=process.env.SYNTHETIC_DRIVE_TENANT??'document-manage';
const {cfg,base,bundle}=fixture(tenant,1001);
process.env.DATA_DIR=cfg.input;
const server=join(base,'server.mjs');
buildSync({stdin:{contents:"export {app} from './src/server/index.ts'; export {__createNodeDatabaseForTests as adapter} from './src/server/db/database.ts'; export {dueSlot,driveFolderId} from './src/server/routes/driveBackup.ts';",resolveDir:process.cwd()},
  bundle:true,format:'esm',platform:'node',target:'node24',outfile:server,logLevel:'silent'});
const {app,adapter,dueSlot,driveFolderId}=await import(pathToFileURL(server).href);
const db=new DatabaseSync(join(cfg.input,'app.db'));
const keys=join(base,'offline');
const dest=join(base,'Drive');
mkdirSync(keys);mkdirSync(dest);
const hex=()=>randomBytes(32).toString('hex');
const archive=hex(),signature=hex();
writeFileSync(join(keys,tenant+'.cipher.hex'),archive);
writeFileSync(join(keys,tenant+'.signature.hex'),signature);
const items=new Map(readdirSync(join(cfg.input,'uploads')).sort().map(n=>{
  const data=readFileSync(join(cfg.input,'uploads',n));
  return ['uploads/'+n,{data,key:'uploads/'+n,size:data.length,etag:sha(data),version:'1',uploaded:new Date(0)}];
}));
const env={ANDROID_TENANT:tenant,AUTH_SECRET:hex(),DB:adapter(db),DRIVE_ARCHIVE_KEY:archive,DRIVE_MANIFEST_KEY:signature,DRIVE_AGENT_SECRET:hex(),
  BUCKET:{
    async list({limit,cursor}){const all=[...items.keys()].sort().slice(Number(cursor||0)).map(k=>items.get(k));
      return {objects:all.slice(0,limit),truncated:all.length>limit,cursor:String(Number(cursor||0)+limit)};},
    async get(k){const o=items.get(k);return {...o,httpMetadata:{contentType:'application/pdf'},customMetadata:{test:'1'},
      arrayBuffer:async()=>o.data};}
  }};
const body=(data,token)=>({method:'POST',headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},
  body:JSON.stringify(data)});
const login=async username=>(await (await app.request('/api/auth/login',body({username,
  password:username==='admin'?'AdminTest@2026':'UserTest@2026'}),env)).json()).token;
const admin=await login('admin'),user=await login('user');
assert(admin && user);
const route='/api/admin/drive-backup';
const get=async()=>(await app.request(route,{headers:{Authorization:'Bearer '+admin}},env)).json();
async function update(data,status=200){
  const r=await app.request(route,body(data,admin),env);
  const v=await r.json();
  assert.equal(r.status,status,v.code);
  return v;
}
async function agent(data,secret=env.DRIVE_AGENT_SECRET){
  const raw=JSON.stringify({tenant,time:Date.now(),nonce:randomUUID(),...data});
  return app.request('/api/drive-agent',{method:'POST',headers:{'Content-Type':'application/json',
    'X-Drive-Signature':createHmac('sha256',Buffer.from(secret,'hex')).update('sgii-drive-v1\n'+raw).digest('hex')},body:raw},env);
}

function runGoogle(options={}){
  return new Promise((resolve,reject)=>{
    const channel=new SharedArrayBuffer(1024*1024);
    const worker=new Worker(new URL('./mock-google.mjs',import.meta.url),{workerData:{channel,root:dest,tenant,token:env.DRIVE_AGENT_SECRET,...options}});
    const state=new Int32Array(channel,0,2);
    worker.on('message',async ({url,options:o})=>{
      try{
        const response=await app.fetch(new Request(url,{method:'POST',headers:{...o.headers,'Content-Type':o.contentType},body:o.payload}),env);
        const buf=new Uint8Array(await response.arrayBuffer());
        new Uint8Array(channel,8).set(buf);
        state[1]=buf.length;
        Atomics.store(state,0,response.status);
        Atomics.notify(state,0);
      }catch(err){worker.terminate();reject(err);}
    });
    worker.on('error',reject);
    worker.on('exit',code=>code===0?resolve():reject(Error('SCRIPT_FAILED')));
  });
}
const url='https://drive.google.com/drive/folders/MockFolderOnly_123';
const begin={revision:'',enabled:true,frequency:'daily',time:'02:00',weekday:1,folderUrl:url};
let original,good;

test('hourly, daily and weekly use Vietnam time, including the prior UTC date',()=>{
  for(const [frequency,at,expected] of [
    ['daily','2026-12-16T18:59:59Z','2026-12-15T19:00:00Z'],
    ['daily','2026-12-16T19:00:00Z','2026-12-16T19:00:00Z'],
    ['hourly','2026-12-16T19:37:00Z','2026-12-16T19:00:00Z'],
    ['weekly','2026-12-16T19:37:00Z','2026-12-13T19:00:00Z']]){
    assert.equal(dueSlot({...begin,frequency},Date.parse(at)),Date.parse(expected));
  }
  assert.equal(driveFolderId(url+'?usp=sharing'),'MockFolderOnly_123');
  for(const bad of ['http://drive.google.com/drive/folders/1234567891',url.replace('google.com','google.com.example.net'),
    'https://drive.google.com/file/d/MockFolderOnly_123/view','https://other.org/'])assert.throws(()=>driveFolderId(bad));
});
test('admin-only controls and separate signed agent, disabled by default, stale plan refused',async()=>{
  assert.equal((await app.request(route,{headers:{Authorization:'Bearer '+user}},env)).status,403);
  assert.equal((await app.request(route,body({action:'save',plan:begin},user),env)).status,403);
  assert.equal((await agent({action:'poll'},hex())).status,403);
  assert.equal((await agent({action:'poll',tenant:tenant==='bpnm'?'document-manage':'bpnm'})).status,403);
  assert.equal((await agent({action:'poll',time:0})).status,403);
  assert.equal((await get()).enabled,false);
  original=oracle(cfg.input);
  const saved=await update({action:'save',plan:begin});
  assert(saved.enabled && !JSON.stringify(saved).includes(archive));
  await update({action:'save',plan:begin},409);
  await runGoogle();
  assert.equal(readdirSync(dest).length,0);
  const next=await get();
  assert(next.heartbeat);
  await update({action:'queue',revision:next.revision});
  await update({action:'queue',revision:next.revision},409);
});
test('Apps Script transfers 1001 objects, SQL and legacy files, then opens the application with the source disconnected',async()=>{
  await runGoogle();
  const state=await get();
  assert(!state.error && state.last?.count===1001 && !state.running);
  const from=join(dest,tenant+'-'+state.last.id);
  good={tenant,keys,from,out:cfg.restore};
  const moved=join(base,'disconnected');
  db.close();
  renameSync(cfg.input,moved);
  try{
    const r=readDrive(good);
    assert.equal(r.legacy,2);assert.equal(r.records,6);assert.equal(r.tables,26);assert.equal(r.warnings,0);
    const output=join(cfg.restore,r.targetId);
    assert.deepEqual(oracle(output),original);
    appTest(bundle,output,'check');
    appTest(bundle,output,'restart');
    assert.equal(r.applicationChecked,false);
    console.log(tenant,'source offline',r.records,'records',r.files,'objects',r.legacy,'legacy','0 differences');
  }finally{renameSync(moved,cfg.input);env.DB=adapter(new DatabaseSync(join(cfg.input,'app.db')));}
});
test('no silent partial restore, altered bytes, missing page, wrong tenant and mixed keys',()=>{
  const before=readdirSync(cfg.restore).length;
  const path=join(good.from,'000000.sgb'),bytes=readFileSync(path);
  const bad=Buffer.from(bytes);bad[0]^=1;
  writeFileSync(path,bad);
  assert.throws(()=>readDrive(good),/PART_AUTH|MANIFEST_CHANGED/);
  writeFileSync(path,bytes);
  renameSync(path,join(base,'part'));
  assert.throws(()=>readDrive(good),/MANIFEST_MAC|INCOMPLETE/);
  renameSync(join(base,'part'),path);
  assert.throws(()=>readDrive({...good,tenant:tenant==='bpnm'?'document-manage':'bpnm'}));
  const key=join(keys,tenant+'.cipher.hex');
  writeFileSync(key,hex());assert.throws(()=>readDrive(good),/PART_AUTH/);
  writeFileSync(key,archive);
  assert.equal(readdirSync(cfg.restore).length,before);
  assert.equal(readDrive({...good,verifyOnly:true}).records,6);
});
test('public folder, bad readback and stale receipt fail closed, previous copy remains',async()=>{
  const before=await get();
  await assert.rejects(runGoogle({public:true}),/DRIVE_ACCESS/);
  assert.equal((await get()).error,'DRIVE_ACCESS');
  await update({action:'queue',revision:before.revision});
  await assert.rejects(runGoogle({damage:true}),/DRIVE_READBACK/);
  assert.equal((await get()).last.id,before.last.id);
  const disabled=await update({action:'save',plan:{...begin,enabled:false,revision:before.revision}});
  assert.equal((await agent({action:'ready',revision:before.revision})).status,409);
  assert.equal(disabled.enabled,false);
  assert.equal(readDrive({...good,verifyOnly:true}).files,1001);
});

test('one job per slot, bad receipts rejected, lost acknowledgement resumes from Drive',async()=>{
  const plan=await update({action:'save',plan:{...begin,frequency:'hourly',revision:(await get()).revision}});
  const k='drive_backup_agent:'+tenant;
  const readState=async()=>JSON.parse((await env.DB.prepare('SELECT value FROM meta WHERE key=?').bind(k).first()).value);
  // Simulate a schedule saved an hour earlier without changing the system clock.
  const s=await readState();
  s.changed-=3600000;
  await env.DB.prepare('UPDATE meta SET value=? WHERE key=?').bind(JSON.stringify(s),k).run();
  const next=async()=>(await (await agent({action:'ready',revision:plan.revision})).json()).job;
  const j=await next();
  assert(j && (await next()).id===j.id);
  const params={revision:plan.revision,id:j.id,index:0};
  const part=await (await agent({action:'step',...params})).json();
  const folder=join(dest,tenant+'-'+j.id);
  mkdirSync(folder);
  writeFileSync(join(folder,'000000.sgb'),Buffer.from(part.data,'base64'));
  assert.equal((await agent({...params,hash:hex(),action:'ack'})).status,409);
  assert.equal((await agent({...params,action:'step'})).status,409);
  await runGoogle();
  assert.equal((await get()).last.id,j.id);
  assert.equal(await next(),null);
  assert.equal(readDrive({...good,from:folder,verifyOnly:true}).files,1001);
});

test('missing object or equal-size corruption blocks the manifest and preserves the previous good job',async()=>{
  const live=await get();
  const name='uploads/current.pdf',saved=items.get(name);
  for(const code of ['FILE_MISSING','FILE_HASH']){
    if(code==='FILE_MISSING')items.delete(name);
    else items.set(name,{...saved,data:Buffer.alloc(saved.size,42)});
    const before=new Set(readdirSync(dest));
    await update({action:'queue',revision:live.revision});
    await assert.rejects(runGoogle(),/AGENT_HTTP_422/);
    const view=await get();
    assert.equal(view.error,code);assert.equal(view.last.id,live.last.id);
    const created=readdirSync(dest).filter(f=>!before.has(f));
    assert.equal(created.length,1);
    assert(!readdirSync(join(dest,created[0])).includes('manifest.sgb'));
    items.set(name,saved);
  }
});
