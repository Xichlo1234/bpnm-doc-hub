import { test } from 'node:test';
import { buildSync } from 'esbuild';
import { randomBytes,randomUUID,createHmac } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { Worker } from 'node:worker_threads';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { readFileSync, readdirSync, writeFileSync, mkdirSync, renameSync, utimesSync } from 'node:fs';
import assert from 'node:assert/strict';
import { fixture, appTest, oracle } from '../backup/fixtures.mjs';
import { packSource } from './source-archive.mjs';
import { receiveDrive,saveRelease } from './windows.mjs';
import { readDrive } from './restore.mjs';
import { runVerifier } from './auto-verify.mjs';
import { newestRecovery, materializeSelected, syncLatest } from './latest-recovery.mjs';
import { sha } from '../backup/snapshot.mjs';

const tenant=process.env.SYNTHETIC_DRIVE_TENANT??'document-manage';
const {cfg,base,bundle}=fixture(tenant,1001);
process.env.DATA_DIR=cfg.input;
const server=join(base,'server.mjs');
buildSync({stdin:{contents:"export {app} from './src/server/index.ts'; export {__createNodeDatabaseForTests as adapter} from './src/server/db/database.ts'; export {dueSlot,driveFolderId,driveWarning} from './src/server/routes/driveBackup.ts'; export {installRelease} from './src/server/utils/driveRelease.ts'; export {sealSource} from './scripts/google-drive/release.ts';",resolveDir:process.cwd()},
  bundle:true,format:'esm',platform:'node',target:'node24',outfile:server,logLevel:'silent'});
const {app,adapter,dueSlot,driveFolderId,driveWarning,installRelease,sealSource}=await import(pathToFileURL(server).href);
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
let parallel=0, peak=0, fastCalls=0, readCount=0, listCount=0;
const env={ANDROID_TENANT:tenant,AUTH_SECRET:hex(),DB:adapter(db),DRIVE_ARCHIVE_KEY:archive,DRIVE_MANIFEST_KEY:signature,DRIVE_AGENT_SECRET:hex(),
  BUCKET:{
    async list({limit,cursor}){listCount++;const all=[...items.keys()].sort().slice(Number(cursor||0)).map(k=>items.get(k));
      return {objects:all.slice(0,limit),truncated:all.length>limit,cursor:String(Number(cursor||0)+limit)};},
    async get(k){readCount++;const o=items.get(k);peak=Math.max(peak,++parallel);await Promise.resolve();parallel--;return {...o,httpMetadata:{contentType:'application/pdf'},customMetadata:{test:'1'},
      arrayBuffer:async()=>o.data};}
  }};
const body=(data,token)=>({method:'POST',headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},
  body:JSON.stringify(data)});
const login=async username=>(await (await app.request('/api/auth/login',body({username,
  password:username==='admin'?'AdminTest@2026':'UserTest@2026'}),env)).json()).token;
const admin=await login('admin'),user=await login('user');
assert(admin && user);
const route='/api/admin/drive-backup';
const feed=async (token,bindings=env)=>(await app.request('/api/notifications',{headers:{Authorization:'Bearer '+token}},bindings)).json();
const get=async()=>(await app.request(route,{headers:{Authorization:'Bearer '+admin}},env)).json();
const queryHistory=(query,token=admin)=>app.request(route+'/history?'+query,{headers:token?{Authorization:'Bearer '+token}:{}},env);
async function history(kind,before){
  const resp=await queryHistory('kind='+kind+(before?'&before='+before:''));
  assert.equal(resp.status,200);
  assert.match(resp.headers.get('cache-control'),/no-store/);
  const payload=await resp.text();
  for(const secret of [signature,archive,env.DRIVE_AGENT_SECRET,'MockFolderOnly','drive.google.com','"mac"','"targetId"','"keyId"','"ticket"','"epoch"','"folderId"','"tableHash"','"fileHash"']){
    assert(!payload.includes(secret),'Private field in history');
  }
  return JSON.parse(payload);
}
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
    let calls=0;
    const channel=new SharedArrayBuffer((options.large?16:4)*1024*1024);
    const worker=new Worker(new URL('./mock-google.mjs',import.meta.url),{workerData:{channel,root:dest,tenant,token:env.DRIVE_AGENT_SECRET,...options}});
    const state=new Int32Array(channel,0,2);
    worker.on('message',async ({url,options:o})=>{
      try{
        calls++;
        const response=await app.fetch(new Request(url,{method:'POST',headers:{...o.headers,'Content-Type':o.contentType},body:o.payload}),env);
        let buf=new Uint8Array(await response.arrayBuffer());
        if(!options.incremental && JSON.parse(o.payload).action==='poll'){
          const p=JSON.parse(Buffer.from(buf).toString());
          delete p.incremental;
          if(options.legacy)delete p.protocol;
          buf=Buffer.from(JSON.stringify(p));
        }
        new Uint8Array(channel,8).set(buf);
        state[1]=buf.length;
        Atomics.store(state,0,response.status);
        Atomics.notify(state,0);
      }catch(err){worker.terminate();reject(err);}
    });
    worker.on('error',reject);
    worker.on('exit',code=>code===0?resolve(calls):reject(Error('SCRIPT_FAILED')));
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
test('admins see missing configuration and missing folders without a trigger or an enabled data schedule',async()=>{
  assert.equal((await queryHistory('kind=data',null)).status,401);
  assert.equal((await queryHistory('kind=verify',user)).status,403);
  for(const query of ['kind=data&before=-1','kind=data&before=0','kind=secret','kind=source&tenant=other','kind=verify&before=1e6'])
    assert.equal((await queryHistory(query)).status,400);
  assert.deepEqual(await history('data'),{kind:'data',total:0,entries:[]});
  const noKeys={...env,DRIVE_AGENT_SECRET:undefined};
  const settings=await app.request(route,{headers:{Authorization:'Bearer '+admin}},noKeys);
  assert.equal((await settings.json()).warning,'NOT_CONFIGURED');
  assert.equal((await feed(admin,noKeys)).driveAlert,'NOT_CONFIGURED');
  assert.equal((await get()).warning,'NO_FOLDER');
  assert.equal((await feed(admin)).driveAlert,'NO_FOLDER');
  assert.equal((await feed(user)).driveAlert,undefined);
  assert.equal((await feed(user,noKeys)).driveAlert,undefined);
});
test('admin-only controls and separate signed agent, disabled by default, stale plan refused',async()=>{
  assert.equal((await app.request(route,{headers:{Authorization:'Bearer '+user}},env)).status,403);
  assert.equal((await app.request(route,body({action:'save',plan:begin},user),env)).status,403);
  assert.equal((await agent({action:'poll'},hex())).status,403);
  assert.equal((await agent({action:'poll',tenant:tenant==='bpnm'?'document-manage':'bpnm'})).status,403);
  assert.equal((await agent({action:'poll',time:0})).status,403);
  assert.equal((await get()).enabled,false);
  original=oracle(cfg.input);
  const saved=await update({action:'save',plan:{...begin,includeSource:false}});
  assert(saved.enabled && !JSON.stringify(saved).includes(archive));
  assert.equal(saved.warning,'WAITING_FOR_SIGNAL');
  assert.equal((await feed(admin)).driveAlert,saved.warning);
  await agent({action:'poll'});
  assert.equal((await get()).warning,'WAITING_FOR_SIGNAL');
  await update({action:'save',plan:begin},409);
  await runGoogle();
  assert.equal(readdirSync(dest).length,0);
  const next=await get();
  assert(next.heartbeat);
  assert.equal(next.warning,undefined);
  assert.equal((await feed(admin)).driveAlert,undefined);
  await update({action:'queue',revision:next.revision});
  await update({action:'queue',revision:next.revision},409);
});
test('Apps Script transfers 1001 objects, SQL and legacy files, then opens the application with the source disconnected',async()=>{
  fastCalls=await runGoogle();
  assert.equal(peak,4);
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
  assert.equal((await feed(admin)).driveAlert,'DRIVE_ACCESS');
  assert.equal((await feed(user)).driveAlert,undefined);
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

test('an in-flight v1 job keeps its original page boundaries and a v1 script can finish it',async()=>{
  const {revision}=await get();
  await update({action:'queue',revision});
  const j=(await (await agent({action:'ready',revision})).json()).job;
  const k='drive_backup_agent:'+tenant;
  const state=JSON.parse((await env.DB.prepare('SELECT value FROM meta WHERE key=?').bind(k).first()).value);
  delete state.job.format;
  await env.DB.prepare('UPDATE meta SET value=? WHERE key=?').bind(JSON.stringify(state),k).run();
  peak=0;
  const oldCalls=await runGoogle({legacy:true});
  assert.equal(peak,1);
  assert.equal(readDrive({...good,from:join(dest,tenant+'-'+j.id),verifyOnly:true}).files,1001);
  console.log(tenant,'requests including mock trigger setup',oldCalls,'to',fastCalls);
  assert(fastCalls<oldCalls*0.65);
});

const commit=execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim();
const zip=execFileSync('git',['archive','--format=zip',commit,'--','README.md']);
const assets=join(base,'private-build');
function deploy(revision=commit){
  const bytes=Buffer.concat([zip.subarray(0,-40),Buffer.from(revision)]);
  const release=sealSource(bytes,revision,[assets],2048);
  installRelease(release);
  env.ASSETS={fetch:async url=>{
    const name=new URL(url).pathname.slice(1);
    assert.match(name,/^drive-build\/[a-f0-9]{64}\.bin$/);
    return new Response(readFileSync(join(assets,name)));
  }};
  return release;
}

test('source alone uses the existing trigger once per release and never touches the data schedule',async()=>{
  const v=await get();
  const plan={...begin,frequency:'weekly',weekday:5,time:'22:37',enabled:false,includeSource:true,revision:v.revision};
  const saved=await update({action:'save',plan});
  const d=deploy();
  const metadata=await app.request('/api/source-version',{},env);
  assert.deepEqual(await metadata.json(),{tenant,revision:commit,hash:d.hash});
  assert.equal((await app.request('/drive-build/'+d.parts[0].name,{},env)).status,404);
  await runGoogle({legacy:true});
  const result=await get(),src=result.lastSource;
  assert(src && src.revision===commit && !result.sourceError);
  assert(!JSON.stringify(result).includes(d.transport));
  assert.equal(result.last.id,v.last.id);
  assert.equal(result.enabled,false);
  assert.equal(result.changed,saved.changed);
  const from=join(dest,tenant+'-'+src.id);
  const args={...good,from};
  const report=readDrive(args);
  assert.equal(report.kind,'source');
  assert.equal(report.hash,sha(zip));
  assert.deepEqual(readFileSync(join(cfg.restore,report.targetId,'source-'+commit+'.zip')),zip);
  assert.equal(readDrive({...args,verifyOnly:true}).revision,commit);
  const pc=join(base,'drive-offline');
  mkdirSync(pc);
  const inputs={root:pc,tenant,drive:dest};
  const block=join(from,'000000.sgb');
  renameSync(block,join(base,'in-transit'));
  assert.deepEqual(receiveDrive(inputs),{copied:0,incomplete:1,connected:true});
  renameSync(join(base,'in-transit'),block);
  assert.deepEqual(receiveDrive(inputs),{copied:1,incomplete:0,connected:true});
  assert.equal(receiveDrive(inputs).copied,0);
  const dir=join(pc,tenant==='bpnm'?'BPNM':'SGII');
  assert.deepEqual(readdirSync(dir),[tenant+'-'+src.id]);
  assert.equal(readDrive({...args,from:join(dir,tenant+'-'+src.id),verifyOnly:true}).hash,sha(zip));
  const n=readdirSync(dest).length;
  deploy();
  await runGoogle();
  assert.equal(readdirSync(dest).length,n);
  const off=await update({action:'save',plan:{...plan,revision:result.revision,includeSource:false}});
  assert.equal(off.changed,saved.changed);
  deploy('a'.repeat(40));
  await runGoogle();
  assert.equal(readdirSync(dest).length,n);
  const on=await update({action:'save',plan:{...plan,revision:off.revision,includeSource:true}});
  assert.equal(on.changed,saved.changed);
  await runGoogle();
  assert.equal(readdirSync(dest).length,n+1);
  deploy();
  await runGoogle();
  assert.equal(readdirSync(dest).length,n+1);
  const after=await get();
  assert.equal(after.lastSource.id,src.id);
  for(const key of ['enabled','frequency','time','weekday'])assert.equal(after[key],plan[key]);
  const path=join(from,'000000.sgb'),b=readFileSync(path);
  writeFileSync(path,Buffer.alloc(b.length));
  assert.throws(()=>readDrive(args),/PART_AUTH/);
  writeFileSync(path,b);
});

test('asset corruption, failed Drive writes and pending changes cannot replace the last source',async()=>{
  const d=deploy('b'.repeat(40));
  // A rollback displays its own archived copy. A previously unseen release
  // displays the most recent success until the new version has been verified.
  const {lastSource,revision}=await get();
  assert.equal(lastSource.revision,'a'.repeat(40));
  writeFileSync(join(assets,'drive-build',d.parts[0].name),Buffer.alloc(96));
  await assert.rejects(runGoogle(),/AGENT_HTTP_422/);
  assert.equal((await get()).sourceError,'SOURCE_ASSET');
  assert.equal((await get()).lastSource.id,lastSource.id);
  deploy('b'.repeat(40));
  await update({action:'source',revision});
  await update({action:'save',plan:{...begin,revision}},409);
  await assert.rejects(runGoogle({damage:true}),/DRIVE_READBACK/);
  assert.equal((await get()).lastSource.id,lastSource.id);
  await update({action:'source',revision});
  await runGoogle();
  const after=await get();
  assert.equal(after.sourceError,undefined);
  assert.equal(after.lastSource.revision,'b'.repeat(40));
  await update({action:'queue',revision});
  const j=(await (await agent({action:'ready',revision})).json()).job;
  await update({action:'save',cancel:'queue',plan:{...begin,revision}},409);
  assert.equal((await get()).running.id,j.id);
  await update({action:'save',cancel:j.id,plan:{...begin,enabled:false,revision}});
});

test('folder change immediately drops old success, alerts recover on ready, no effect on the data plan',async()=>{
  const before=await get();
  const saved=await update({action:'save',plan:{...begin,folderUrl:url+'New',revision:before.revision,enabled:false,includeSource:false}});
  assert.equal(saved.heartbeat,undefined);
  assert.equal(saved.warning,'WAITING_FOR_SIGNAL');
  assert.equal((await feed(admin)).driveAlert,saved.warning);
  assert.equal((await agent({action:'ready',revision:before.revision})).status,409);
  assert.equal((await agent({action:'ready',revision:saved.revision})).status,200);
  assert.equal((await feed(admin)).driveAlert,undefined);
  const fresh=await get();
  assert(fresh.heartbeat && !fresh.enabled && !fresh.running);
  assert.equal(fresh.last.id,before.last.id);
  const k='drive_backup_agent:'+tenant;
  const plan=JSON.parse((await env.DB.prepare('SELECT value FROM meta WHERE key=?').bind(k).first()).value);
  for(const [age,code] of [[11,'SIGNAL_DELAYED'],[21,'NO_SIGNAL']]){
    plan.heartbeat=Date.now()-age*60000;
    await env.DB.prepare('UPDATE meta SET value=? WHERE key=?').bind(JSON.stringify(plan),k).run();
    assert.equal((await get()).warning,code);
    assert.equal((await feed(admin)).driveAlert,code);
    assert.equal((await feed(user)).driveAlert,undefined);
  }
  await agent({action:'ready',revision:saved.revision});
  assert.equal((await get()).warning,undefined);
  assert.equal((await feed(admin)).driveAlert,undefined);
});
test('warnings distinguish a missing heartbeat, stalled progress, a new plan and restored access',()=>{
  const now=Date.now(),old=now-21*60*1000;
  const state={folderUrl:url,changed:old};
  assert.equal(driveWarning(state,now),'WAITING_FOR_SIGNAL');
  assert.equal(driveWarning({...state,folderUrl:''},now),'NO_FOLDER');
  assert.equal(driveWarning({...state,heartbeat:now-10*60000+1},now),undefined);
  assert.equal(driveWarning({...state,heartbeat:now-10*60000},now),'SIGNAL_DELAYED');
  assert.equal(driveWarning({...state,heartbeat:now-20*60000},now),'NO_SIGNAL');
  assert.equal(driveWarning({...state,sourceError:'DRIVE_WRITE'},now),'DRIVE_WRITE');
  assert.equal(driveWarning({...state,heartbeat:now,job:{started:old}},now),'NO_PROGRESS');
  assert.equal(driveWarning({...state,heartbeat:now},now),undefined);
  assert.equal(driveWarning({...state,heartbeat:now,verification:{waitingSince:now-86400000}},now),'VERIFY_DELAYED');
  assert.equal(driveWarning({...state,changed:now},now),'WAITING_FOR_SIGNAL');
});

test('Windows saves approved Git inputs once, refuses unexpected content and preserves existing archives',()=>{
  const root=join(base,'local-disk');
  mkdirSync(root);
  const archive=packSource(commit);
  // Inspect the central directory rather than matching text in source files.
  const eocd=archive.length-22-40;
  assert.equal(archive.readUInt32LE(eocd),0x06054b50);
  let pos=archive.readUInt32LE(eocd+16);
  const names=[];
  while(pos<eocd){
    assert.equal(archive.readUInt32LE(pos),0x02014b50);
    const end=pos+46+archive.readUInt16LE(pos+28);
    names.push(archive.toString('utf8',pos+46,end));
    pos=end+archive.readUInt16LE(pos+30)+archive.readUInt16LE(pos+32);
  }
  assert.equal(pos,eocd);
  assert.equal(names.length,archive.readUInt16LE(eocd+10));
  assert(names.includes('src/server/worker.ts') && names.includes('scripts/google-drive/restore.mjs'));
  assert(!names.some(name=>/^(data|dist|\.git|node_modules)\/|\/\.env|\.db$|\.hex$/i.test(name)));
  assert.throws(()=>packSource('--help'),/Invalid release/);
  const request={tenant,root,revision:commit,hash:sha(archive)};
  assert.throws(()=>saveRelease({...request,tenant:'wrong'},()=>archive),/WRONG_TENANT/);
  assert.throws(()=>saveRelease({...request,hash:hex()},()=>archive),/RELEASE_HASH/);
  assert.equal(saveRelease(request,()=>archive),'saved');
  assert.equal(saveRelease(request,()=>assert.fail('duplicate archive')),'unchanged');
  const folder=join(root,tenant==='bpnm'?'BPNM':'SGII',commit);
  const path=join(folder,readdirSync(folder).find(n=>n.endsWith('.zip')));
  const changed=Buffer.from('do not overwrite');
  writeFileSync(path,changed);
  assert.throws(()=>saveRelease(request,()=>archive),/EXISTING_COPY_CHANGED/);
  assert.deepEqual(readFileSync(path),changed);
});

const pool=join(dest,tenant+'-blocks-v3');
const queued=async(action='queue')=>update({action,revision:(await get()).revision});
const point=id=>({...good,from:join(dest,tenant+'-'+id)});
const measure=async(extra={})=>{
  const metrics=new SharedArrayBuffer(16),start=readCount,lists=listCount;
  const before=(await env.DB.prepare('SELECT total_changes() AS n').first()).n;
  const calls=await runGoogle({incremental:true,metrics,...extra});
  const writesDb=(await env.DB.prepare('SELECT total_changes() AS n').first()).n-before;
  const [writes,readback,checksums,folders]=new Int32Array(metrics);
  const info={calls,gets:readCount-start,lists:listCount-lists,writes,readback,checksums,folders,writesDb};
  console.log(tenant,JSON.stringify(info));
  assert(calls<=125,'unbounded protocol calls');
  return info;
};
let baseline,afterChange;
test('v3 creates a complete restore point once. Unchanged R2 versions never fetch a body or duplicate a Drive write',async()=>{
  await update({action:'save',plan:{...begin,enabled:false,includeSource:false,revision:(await get()).revision}});
  const idle=await measure();
  assert.equal(idle.calls,2);assert.equal(idle.gets+idle.lists+idle.writes+idle.folders,0);
  assert.equal((await get()).incremental,true);
  await queued();
  const first=await measure();
  const v=await get();baseline=v.last;
  assert(!v.error && !v.running && baseline.manifest && baseline.stats.added===1001);
  assert.equal(first.gets,1001);assert.equal(first.writes,baseline.stats.blocks+1);
  assert.equal(first.writes,first.readback);
  assert.equal(first.lists,2*Math.ceil(1001/36));
  assert.equal(first.folders,2);
  const out=readDrive(point(baseline.id));
  assert.equal(out.incremental,true);
  assert.deepEqual(oracle(join(cfg.restore,out.targetId)),original);
  await queued();
  const repeat=await measure();
  const again=(await get()).last;
  assert.equal(repeat.gets+repeat.writes+repeat.folders,0);
  assert(repeat.writesDb<=repeat.calls);
  assert.equal(repeat.checksums,1);assert.equal(repeat.readback,1);
  assert.equal(again.id,baseline.id);assert.equal(again.completed,baseline.completed);
  assert.equal(again.stats.reused,1001);assert.equal(again.stats.bytesSent,0);assert(again.unchanged);
  assert.equal(again.stats.sqlSent,0);
  const noWork=await measure();
  assert(noWork.writesDb<=1);
  assert.equal(noWork.gets+noWork.lists+noWork.writes,0);assert.equal(noWork.calls,2);
  const proof=JSON.parse(readFileSync(join(cfg.restore,out.targetId,'drive-proof.json')));
  const submit=(proof,status)=>update({action:'verify',revision:v.revision,proof},status);
  await submit({...proof,mac:hex()},409);
  await submit({...proof,id:randomUUID()},409);
  await submit({...proof,records:proof.records+1},409);
  assert.equal((await submit(proof,200)).last.drill.verifiedAt,proof.verifiedAt);
  await submit(proof,409);
  const manual=await history('verify');
  assert.equal(manual.total,1);
  assert.deepEqual(manual.entries[0].verification,{status:'verified',automatic:false,at:proof.verifiedAt,warnings:proof.warnings});
});
test('a changed file, deletion and insertion reuse unaffected files across shifted pages. Restore without the old manifest or live input',async()=>{
  const removed='uploads/padding-55.pdf',changed='uploads/padding-10.pdf';
  items.delete(removed);
  const data=Buffer.alloc(items.get(changed).size,97);
  items.set(changed,{...items.get(changed),version:'2',etag:sha(data),data});
  const key='uploads/aaa.pdf',newBytes=Buffer.from('private-test');
  items.set(key,{data:newBytes,key,size:newBytes.length,etag:sha(newBytes),version:'3',uploaded:new Date(9)});
  await queued();
  const stats=await measure();
  const s=await get();afterChange=s.last;
  assert(!s.error && !s.running);
  assert.equal(stats.gets,2);assert.equal(s.last.stats.reused,999);
  assert.equal(s.last.stats.sqlSent,0);assert.equal(s.last.stats.added,2);
  assert.equal(s.last.stats.bytesSent,data.length+newBytes.length);
  assert(!s.last.drill && s.last.id!==baseline.id);
  const old=point(baseline.id).from;
  renameSync(old,join(base,'old-snapshot'));
  const source=env.BUCKET;
  env.BUCKET=undefined;
  const store=env.DB;env.DB=undefined;
  try{
    const report=readDrive(point(s.last.id));
    const output=join(cfg.restore,report.targetId);
    const expected={...original,files:[...items.keys()].sort().map(key=>({key,size:items.get(key).size,sha256:sha(items.get(key).data)}))};
    assert.deepEqual(oracle(output),expected);
    appTest(bundle,output,'check');appTest(bundle,output,'restart');
    console.log(tenant,'incremental offline',report.files,'files 0 differences');
  }finally{
    env.BUCKET=source;env.DB=store;
    renameSync(join(base,'old-snapshot'),old);
  }
  assert.equal(readDrive({...point(baseline.id),verifyOnly:true}).files,1001);
});

test('missing and damaged shared blocks and manifests never promote a false restore point',async()=>{
  const output=point(afterChange.id);
  const blocks=readdirSync(pool);
  const count=readdirSync(cfg.restore).length;
  const manifest=join(output.from,'manifest.sgb'),raw=readFileSync(manifest);
  for(const target of [manifest,...blocks.map(k=>join(pool,k))]){
    const bytes=readFileSync(target);
    const bad=Buffer.from(bytes);bad[bad.length-1]^=2;
    writeFileSync(target,bad);
    let referenced=false;
    try{
      try{readDrive({...output,verifyOnly:true});}catch(e){
        assert.match(e.message,/MANIFEST_MAC|BLOCK_CHANGED/);referenced=true;
      }
      if(!referenced)continue;
      assert.throws(()=>readDrive(output),/MANIFEST_MAC|BLOCK_CHANGED/);
      await queued();
      await assert.rejects(measure(),/DRIVE_BLOCK_MISSING/);
      assert.equal((await get()).last.id,afterChange.id);
      assert.equal((await get()).error,'DRIVE_BLOCK_MISSING');
    }finally{writeFileSync(target,bytes);}
    if(target!==manifest && referenced){
      renameSync(target,join(base,'unavailable'));
      try{
        await queued();await assert.rejects(measure({noApi:true}),/DRIVE_BLOCK_MISSING/);
        assert.throws(()=>readDrive(output),/BLOCK_MISSING/);
      }finally{renameSync(join(base,'unavailable'),target);}
      break;
    }
  }
  assert.equal(readdirSync(cfg.restore).length,count);
  assert.deepEqual(readFileSync(manifest),raw);
  await queued();const fallback=await measure({noApi:true});
  assert(fallback.readback>1 && !fallback.writes && !fallback.gets);
  assert.equal((await get()).error,undefined);
  const other=tenant==='bpnm'?'document-manage':'bpnm';
  assert.throws(()=>readDrive({...output,tenant:other}),/WRONG_TENANT/);
  assert.equal(readDrive({...output,verifyOnly:true}).files,1001);
});

test('duplicate Drive cursors terminate, no repeated ready or autonomous requeue. Full rebuild keeps old points',async()=>{
  await queued();
  await assert.rejects(measure({stuck:true}),/DRIVE_LIMIT/);
  const failed=await get();
  assert.equal(failed.error,'DRIVE_LIMIT');assert(!failed.running && !failed.manual);
  const idle=await measure();assert.equal(idle.writes+idle.gets+idle.lists,0);
  const oldFiles=readdirSync(pool);
  await queued('full');
  const fresh=await measure();
  const recent=await get();
  assert.equal(fresh.gets,1001);assert(recent.last.full && !recent.error);
  assert.equal(recent.last.stats.reused,0);
  assert(oldFiles.every(name=>readdirSync(pool).includes(name)));
  assert.equal(readDrive({...point(afterChange.id),verifyOnly:true}).files,1001);
  assert.equal(readDrive({...point(recent.last.id),verifyOnly:true}).files,1001);
  const oldProof=readDrive(point(afterChange.id));
  const proof=JSON.parse(readFileSync(join(cfg.restore,oldProof.targetId,'drive-proof.json')));
  await update({action:'verify',revision:recent.revision,proof},409);
});

test('one SQL change, replayed and concurrent acks, mid-scan change, quota stops and no cache in SQL',async()=>{
  const before=await get();
  const change=async n=>env.DB.prepare('INSERT OR REPLACE INTO meta(key,value) VALUES (?,?)').bind('test_revision',String(n)).run();
  await change(1);await queued();
  const updateSql=await measure();
  const now=await get();
  assert(updateSql.gets===0 && updateSql.writes>0 && now.last.stats.sqlSent>0 && now.last.stats.sqlReused>0);
  assert.equal(now.last.stats.reused,1001);
  assert.equal(now.changed,before.changed);
  const restored=readDrive(point(now.last.id));
  const local=new DatabaseSync(join(cfg.restore,restored.targetId,'app.db'),{readOnly:true});
  assert.equal(local.prepare("SELECT value FROM meta WHERE key='test_revision'").get().value,'1');
  assert.equal(local.prepare("SELECT COUNT(*) n FROM meta WHERE key GLOB 'drive_backup_*'").get().n,0);local.close();
  const opts={revision:now.revision,v3:true};
  await queued();
  const job=(await (await agent({...opts,action:'ready'})).json()).job;
  const a={...opts,id:job.id,index:0};
  const part=await (await agent({...a,action:'step'})).json();
  assert(part.job.onlyCheck && !part.data && part.job.checks.length);
  assert.equal((await agent({...a,action:'ack',hash:hex()})).status,409);
  const ack=()=>agent({...a,action:'ack',hash:part.job.pending});
  assert.deepEqual((await Promise.all([ack(),ack()])).map(r=>r.status).sort(),[200,409]);
  assert.equal((await ack()).status,409);
  assert.equal((await get()).running.parts,1);
  await measure();
  assert.equal((await get()).last.id,now.last.id);
  // Change the database after the first inventory and before the validation pass.
  const listing=env.BUCKET.list;
  let changed=false;
  env.BUCKET.list=async args=>{if(!changed){changed=true;await change(2);}return listing(args);};
  try{
    await queued();
    await assert.rejects(measure(),/AGENT_HTTP_422/);
    assert.equal((await get()).error,'SOURCE_CHANGED');
    assert.equal((await get()).last.id,now.last.id);
  }finally{env.BUCKET.list=listing;}
  await queued();await measure();
  assert.notEqual((await get()).last.id,now.last.id);
  assert.equal((await agent({action:'ready',revision:now.revision})).status,409);
  assert.equal((await get()).error,'AGENT_UPDATE');
  await measure();assert.equal((await get()).error,undefined);
});

test('v3 still archives a source release once, read-only monitoring stays idle, timeout cannot restart the same slot',async()=>{
  const v=await get(),stamp=await env.DB.prepare('SELECT total_changes() AS n').first();
  await get();await feed(admin);await agent({action:'poll'});
  assert.deepEqual(await env.DB.prepare('SELECT total_changes() AS n').first(),stamp);
  deploy('c'.repeat(40));
  await queued('source');
  const release=await measure();
  const after=await get();
  assert.equal(after.lastSource.revision,'c'.repeat(40));
  assert(release.writes>1 && !release.gets && !release.lists);
  assert.equal(after.last.id,v.last.id);
  assert.equal((await measure()).writes,0);
  await queued();
  const req={action:'ready',v3:true,revision:v.revision};
  const {job}=await (await agent(req)).json();assert(job.incremental);
  const key='drive_backup_agent:'+tenant;
  const row=JSON.parse((await env.DB.prepare('SELECT value FROM meta WHERE key=?').bind(key).first()).value);
  row.job.started-=49*3600000;
  await env.DB.prepare('UPDATE meta SET value=? WHERE key=?').bind(JSON.stringify(row),key).run();
  assert.equal((await (await agent(req)).json()).job,null);
  const expired=await get();
  assert.equal(expired.error,'JOB_TIMEOUT');assert.equal(expired.last.id,v.last.id);
  assert.equal((await measure()).writes,0);
});

const verifier={tenant,drive:dest,keys,base:join(base,'auto')};
const requestLog=[];
const transport=async(url,init)=>{
  assert.equal(url,'https://'+tenant+'.tungcv.vn/api/drive-verifier');
  const fields=JSON.parse(init.body);
  assert(![archive,signature,env.DRIVE_AGENT_SECRET,'uploads/','drive.google.com',dest].some(s=>init.body.includes(s)));
  assert(init.body.length<2048);
  requestLog.push({url,init,action:fields.action});
  const res=await app.fetch(new Request(url,init),env);
  if(!res.ok)throw Error('HTTP_'+res.status);
  return res.json();
};
const auto=opts=>runVerifier(verifier,{send:transport,...opts});
const sendAgain=async entry=>app.fetch(new Request(entry.url,entry.init),env);
const checkReceipts=n=>{
  assert.deepEqual(readdirSync(verifier.base),['receipts']);
  const dir=join(verifier.base,'receipts');
  const ids=readdirSync(dir);
  assert.equal(ids.filter(id=>readdirSync(join(dir,id)).length).length,n);
  for(const id of ids)assert(readdirSync(join(dir,id)).every(f=>f==='drive-proof.json'));
};
test('activation binds signed local verifier to the correct point. Idle, source and failed backups never start a restore',async()=>{
  mkdirSync(verifier.base);
  assert.equal((await get()).verification,undefined);
  await assert.rejects(auto(),/HTTP_409/);
  await assert.rejects(auto({activate:true,send:async(url,init)=>{
    init.headers['X-Drive-Verification']=createHmac('sha256',Buffer.from(env.DRIVE_AGENT_SECRET,'hex'))
      .update('drive-verifier-v1\n'+init.body).digest('hex');
    return transport(url,init);
  }}),/HTTP_403/);
  await assert.rejects(runVerifier({...verifier,drive:cfg.restore},{activate:true,send:transport}),/DRIVE_SYNC/);
  assert.equal((await get()).verification,undefined);
  assert.equal((await auto({activate:true})).state,'paired');
  const v=await get();
  assert.equal(v.verification.pending,0);
  const stamp=()=>env.DB.prepare('SELECT total_changes() AS n').first();
  const before=await stamp();
  assert.equal((await auto()).state,'idle');
  assert.deepEqual(await stamp(),before);
  const {url,init}=requestLog.at(-1);
  const wrong=JSON.parse(init.body);
  for(const change of [{tenant:tenant==='bpnm'?'document-manage':'bpnm'},{time:1},{nonce:'invalid'}]){
    const payload=JSON.stringify({...wrong,...change});
    const headers={'Content-Type':'application/json','X-Drive-Verification':createHmac('sha256',Buffer.from(signature,'hex'))
      .update('drive-verifier-v1\n'+payload).digest('hex')};
    assert.equal((await app.fetch(new Request(url,{method:'POST',headers,body:payload}),env)).status,403);
  }
  deploy('d'.repeat(40));await queued('source');await measure();
  assert.equal((await get()).verification.pending,0);
  await queued();
  await assert.rejects(measure({stuck:true}),/DRIVE_LIMIT/);
  assert.equal((await get()).verification.pending,0);
  assert.deepEqual(readdirSync(verifier.base),[]);
});

test('offline backlog checks every successful data run, including no-change. Stale checks cannot promote the latest',async()=>{
  await queued();await measure();
  const first=(await get()).last;
  await queued();const again=await measure();
  assert.equal(again.writes+again.gets,0);
  assert.equal((await get()).last.id,first.id);
  assert.equal((await get()).verification.pending,2);
  const queuedPage=await history('data');
  const [newer,older]=queuedPage.entries;
  assert.equal(newer.id,older.id);assert.notEqual(newer.run,older.run);
  assert.equal(newer.result,'unchanged');assert.equal(newer.stats.bytesSent,0);
  assert.equal(older.verification.status,'pending');assert.equal(newer.verification.status,'pending');
  const previous=(await get()).last.drill;
  let receipts=0;
  const send=async(url,init)=>{
    const a=JSON.parse(init.body);
    if(a.action!=='receipt')return transport(url,init);
    receipts++;
    if(receipts===1){
      for(const bad of [{mac:hex()},{id:randomUUID()},{verifiedAt:1},{files:a.proof.files+1}]){
        const body=JSON.stringify({...a,proof:{...a.proof,...bad}});
        const headers={...init.headers,'X-Drive-Verification':createHmac('sha256',Buffer.from(signature,'hex'))
          .update('drive-verifier-v1\n'+body).digest('hex')};
        assert.equal((await app.fetch(new Request(url,{...init,body,headers}),env)).status,409);
      }
      assert.equal((await get()).verification.pending,2);
    }
    const result=await transport(url,init);
    if(receipts===1){
      const status=await get();
      assert.equal(status.verification.pending,1);
      const page=await history('verify');
      assert.equal(page.entries[0].verification.status,'pending');
      assert.equal(page.entries[1].verification.status,'verified');
      assert.equal(page.entries[1].run,older.run);
      assert.deepEqual(status.last.drill,previous);
      assert.equal((await sendAgain(requestLog.at(-1))).status,409);
    }
    return result;
  };
  const out=await auto({send});
  assert.equal(out.completed,2);checkReceipts(2);
  const v=await get();
  assert.equal(v.verification.pending,0);assert.equal(v.verification.last.id,first.id);
  assert(v.last.drill.automatic && v.last.drill.verifiedAt>=v.last.checkedAt);
  assert.equal(v.last.drill.warnings,v.verification.last.warnings);
  assert.equal((await sendAgain(requestLog.at(-1))).status,409);
  assert.equal((await auto()).state,'idle');
  await queued();const repeat=await measure();
  assert.equal(repeat.writes+repeat.gets,0);
  assert.equal((await get()).verification.pending,1);
});
test('missing Drive data backs off, interrupted receipt reuses the proof, successful trial erases its own plaintext only',async()=>{
  const before=await get(),id=before.last.id;
  const home=point(id).from,tmp=join(base,'not-synced');
  renameSync(home,tmp);
  try{
    assert.equal((await auto()).code,'DRIVE_SYNC');
    const failed=requestLog.at(-1);
    assert.equal((await sendAgain(failed)).status,409);
    assert.equal((await auto()).state,'deferred');
    assert.equal((await feed(admin)).driveAlert,'VERIFY_FAILED');
    assert.equal((await feed(user)).driveAlert,undefined);
    assert.deepEqual((await get()).last.drill,before.last.drill);
  }finally{renameSync(tmp,home);}
  const key='drive_backup_agent:'+tenant;
  const row=JSON.parse((await env.DB.prepare('SELECT value FROM meta WHERE key=?').bind(key).first()).value);
  row.verification.retryAt=1;
  await env.DB.prepare('UPDATE meta SET value=? WHERE key=?').bind(JSON.stringify(row),key).run();
  let held;
  await assert.rejects(auto({send:async(url,init)=>{
    if(JSON.parse(init.body).action==='receipt'){held=JSON.parse(init.body).proof;throw Error('OFFLINE');}
    return transport(url,init);
  }}),/OFFLINE/);
  assert(held);checkReceipts(3);
  assert.equal((await get()).verification.pending,1);
  assert.equal((await auto()).completed,1);
  assert.deepEqual(JSON.parse(requestLog.at(-1).init.body).proof,held);
  checkReceipts(3);
  const done=await get();
  assert.equal(done.warning,undefined);assert.equal(done.verification.pending,0);
  assert.equal(done.last.drill.verifiedAt,held.verifiedAt);
  assert.equal((await get()).last.id,id);
  assert.equal((await get()).enabled,before.enabled);
  console.log(tenant+' auto verifier delivered 3 proofs with no retained plaintext');
});

test('exhausted retries do not block the next run, unrelated directories survive cleanup, no polling writes',async()=>{
  const untouched=join(verifier.base,'work-12345678-'+randomUUID()+'-'+hex());
  mkdirSync(untouched);
  writeFileSync(join(untouched,'foreign.txt'),'untouched');
  await assert.rejects(auto(),/LOCAL_CLEANUP|BUSY/);
  assert.equal(readFileSync(join(untouched,'foreign.txt'),'utf8'),'untouched');
  renameSync(untouched,join(base,'not-our-data'));
  const old=(await get()).last.drill;
  await queued();await measure();
  const key='drive_backup_agent:'+tenant;
  const stalled=()=>runVerifier({...verifier,drive:cfg.restore},{send:transport});
  for(let i=0;i<4;i++){
    assert.equal((await stalled()).code,'DRIVE_SYNC');
    const status=await get();
    assert.deepEqual(status.last.drill,old);
    if(i<3){
      assert.equal(status.verification.attempt,i+1);
      const retry=(await history('verify')).entries[0].verification;
      assert.equal(retry.status,'retry');assert.equal(retry.attempt,i+1);assert.equal(retry.error,'DRIVE_SYNC');
      assert.equal((await auto()).state,'deferred');
      const row=JSON.parse((await env.DB.prepare('SELECT value FROM meta WHERE key=?').bind(key).first()).value);
      row.verification.retryAt=1;
      await env.DB.prepare('UPDATE meta SET value=? WHERE key=?').bind(JSON.stringify(row),key).run();
    }
  }
  const done=await get();
  assert.equal(done.verification.failed,1);
  assert.equal(done.verification.pending,0);assert.equal(done.warning,'VERIFY_FAILED');
  assert.equal((await auto()).state,'idle');
  await queued();const next=await measure();
  assert.equal(next.writes+next.gets,0);
  const view=await get();
  assert.equal(view.verification.pending,1);
  const prev=await env.DB.prepare('SELECT total_changes() AS n').first();
  assert.equal((await auto({activate:true})).state,'paired');
  assert.deepEqual(await env.DB.prepare('SELECT total_changes() AS n').first(),prev);
  assert.equal((await auto()).completed,1);
  const ok=await get();
  assert.equal(ok.verification.failed,1);assert.equal(ok.warning,undefined);
  assert(ok.last.drill.verifiedAt>old.verifiedAt);
  checkReceipts(4);
});
test('admin history pages by fixed slots, preserves old failures and receipts, never scans Drive or mutates state',async()=>{
  const stamp=async()=>[listCount,readCount,(await env.DB.prepare('SELECT total_changes() AS n').first()).n];
  const before=await stamp();
  const check=await history('verify');
  assert.equal(check.entries[0].verification.status,'verified');
  assert.equal(check.entries[1].verification.status,'failed');
  assert.equal(check.entries[1].verification.error,'DRIVE_SYNC');
  assert.equal(check.entries[0].id,check.entries[1].id);
  assert.notEqual(check.entries[0].run,check.entries[1].run);
  const source=await history('source');
  assert(source.entries.some(x=>x.revision==='d'.repeat(40) && x.result==='saved'));
  const first=await history('data');
  assert.equal(first.entries.length,8);assert(first.before);
  let page=first;
  const runs=[];
  for(let n=0;n<50;n++){
    runs.push(...page.entries);
    if(!page.before)break;
    const next=await history('data',page.before);
    assert(!next.before || next.before<page.before);
    page=next;
  }
  assert.equal(runs.length,first.total);
  assert(runs.some(x=>x.result==='failed'));
  assert.equal(new Set(runs.filter(x=>x.run).map(x=>x.run)).size,runs.filter(x=>x.run).length);
  assert.deepEqual(await stamp(),before);
  const planKey='drive_backup_agent:'+tenant;
  const readPlan=async()=>(await env.DB.prepare('SELECT value FROM meta WHERE key=?').bind(planKey).first()).value;
  const raw=await readPlan();
  const preUpgrade=JSON.parse(raw);delete preUpgrade.history;
  const put=value=>env.DB.prepare('UPDATE meta SET value=? WHERE key=?').bind(value,planKey).run();
  try{
    await put(JSON.stringify(preUpgrade));
    const old=await history('verify'),oldData=await history('data'),oldSource=await history('source');
    assert.equal(old.total,preUpgrade.verification.issued);
    assert.equal(old.entries[0].verification.status,'verified');
    assert.equal(old.entries[1].verification.status,'failed');
    assert.equal(oldData.entries[0].id,preUpgrade.last.id);
    assert.equal(oldSource.entries[0].revision,preUpgrade.lastSource.revision);
    assert.equal(await readPlan(),JSON.stringify(preUpgrade));
  }finally{await put(raw);}
});
if(tenant==='document-manage')test('latest data on disk and Drive, incremental mirror, fallback, pinning and offline recovery',async()=>{
  const cfg={...verifier,mirror:true};
  const outside=join(base,'no-drive');
  const local={...cfg,drive:outside};
  const mirror=join(cfg.base,'BanSaoMaHoa');
  const first=syncLatest(cfg);
  assert(first.copied>0);
  assert.equal(syncLatest(cfg).copied,0);
  assert.equal(newestRecovery(local,'D').report.id,first.id);
  assert.throws(()=>newestRecovery({...local,tenant:'bpnm'},'D'),/WRONG_TENANT/);
  assert.throws(()=>newestRecovery(cfg,'../'),/WRONG_TENANT/);
  await env.DB.prepare("INSERT OR REPLACE INTO meta(key,value) VALUES ('test_revision','new-recovery')").run();
  await queued();await measure();
  const next=(await get()).last;
  assert.notEqual(next.id,first.id);
  assert.equal((await runVerifier(cfg,{send:transport})).completed,1);
  const older=join(mirror,tenant+'-'+first.id,'manifest.sgb');
  const recent=join(mirror,tenant+'-'+next.id,'manifest.sgb');
  const archived=readFileSync(older);
  utimesSync(older,new Date(),new Date(Date.now()+86400000));
  const source=join(mirror,tenant+'-5c0de001-0000-4000-8000-000000000000');
  mkdirSync(source);writeFileSync(join(source,'manifest.sgb'),'not a data point');
  const selected=newestRecovery(local,'D');
  assert.equal(selected.rejected,0);
  assert.equal(selected.report.id,next.id);
  assert.equal(newestRecovery(cfg,'Drive').report.tableHash,selected.report.tableHash);
  assert.equal(syncLatest(cfg).copied,0);
  assert(readdirSync(join(mirror,tenant+'-blocks-v3')).length<2*first.copied);
  const out=join(base,'manual-recovery');
  mkdirSync(out);
  const bytes=readFileSync(recent);
  writeFileSync(recent,archived);
  const fallback=newestRecovery(local,'D');
  assert.equal(fallback.report.id,first.id);
  assert.equal(fallback.rejected,1);
  assert.throws(()=>materializeSelected(selected,out),/MANIFEST_CHANGED/);
  assert.deepEqual(readdirSync(out),[]);
  writeFileSync(older,'damaged');
  assert.throws(()=>newestRecovery(local,'D'),/NO_VALID_POINT/);
  writeFileSync(older,archived);writeFileSync(recent,bytes);
  assert.equal(materializeSelected(selected,out).id,next.id);
  assert.deepEqual(readFileSync(older),archived);
  console.log('SGII latest mirror verified offline');
});
if(process.env.SYNTHETIC_DRIVE_LARGE==='1')test('restore 260 MiB without the previous 256 MiB limit',async()=>{
  const data=Buffer.alloc(5*1024*1024,3),etag=sha(data);
  for(let i=0;i<52;i++){
    const key='uploads/large-'+i+'.pdf';
    items.set(key,{key,data,etag,version:'1',size:data.length,uploaded:new Date(0)});
  }
  await queued();const result=await measure({large:true});
  assert.equal(result.gets,52);
  let s=await get();
  for(let tick=0;s.running && tick<4;tick++){await measure({large:true});s=await get();}
  assert(!s.running && !s.error && s.last.bytes>260*1024**2);
  const report=readDrive(point(s.last.id));
  assert.equal(report.files,1053);
  assert.equal(report.bytes,s.last.bytes);
  for(let i=0;i<52;i++)assert.equal(sha(readFileSync(join(cfg.restore,report.targetId,'uploads','large-'+i+'.pdf'))),etag);
  console.log('large restore',report.bytes,report.files,'0 differences');
});
