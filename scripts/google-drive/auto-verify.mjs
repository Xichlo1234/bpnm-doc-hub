// Windows verifier. The uploader never sees either recovery key. No admin
// session, browser profile, Google API token or direct Cloudflare access.
import {createHmac,randomUUID,timingSafeEqual} from 'node:crypto';
import {existsSync,lstatSync,mkdirSync,readFileSync,readdirSync,realpathSync,renameSync,
  rmSync,statfsSync,writeFileSync} from 'node:fs';
import {dirname,join,resolve,sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {check,identity,root} from '../lib/tenant.mjs';
import {sha} from '../backup/snapshot.mjs';
import {readDrive} from './restore.mjs';
import {startMirror} from './latest-recovery.mjs';

const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const hash=/^[a-f0-9]{64}$/;
const issueCodes=new Set(['DRIVE_SYNC','NOT_ENOUGH_SPACE','RESTORE_FAILED','LOCAL_CLEANUP','LOCAL_STORAGE','WRONG_KEYS']);
const safeError=e=>issueCodes.has(e.message)?e.message:'LOCAL_STORAGE';
function directory(p){
  check(resolve(p)===p && realpathSync(p)===p && lstatSync(p).isDirectory(),'LOCAL_STORAGE');
  return p;
}
function read(path,max){
  const s=lstatSync(path);
  check(s.isFile() && s.size>0 && s.size<=max,'LOCAL_STORAGE');
  const bytes=readFileSync(path);
  check(bytes.length===s.size,'LOCAL_STORAGE');
  return bytes;
}
function writeNew(path,bytes){
  writeFileSync(path,bytes,{flag:'wx',mode:0o600,flush:true});
  check(read(path,4096).equals(bytes),'LOCAL_STORAGE');
}
function keyAt(folder,tenant,kind){
  const raw=read(join(folder,tenant+'.'+kind+'.hex'),128).toString('utf8').trim();
  check(hash.test(raw),'WRONG_KEYS');
  return Buffer.from(raw,'hex');
}
function sign(key,value){
  return createHmac('sha256',key).update(value).digest('hex');
}
function validatePoint(item){
  check(item && uuid.test(item.id) && !item.id.startsWith('5c0de') && hash.test(item.manifest),'BAD_TASK');
}
function validateTask(item){
  validatePoint(item);
  check(uuid.test(item.run) && /^[0-9a-f]{24}$/.test(item.keyId) &&
    [item.files,item.records,item.bytes,item.checkedAt,item.attempt].every(n=>Number.isSafeInteger(n)&&n>=0) &&
    item.attempt<=3 && item.checkedAt>0 && item.bytes<=64*1024**3,'BAD_TASK');
}

async function post(url,options){
  const res=await fetch(url,{...options,redirect:'error',credentials:'omit',cache:'no-store',signal:AbortSignal.timeout(20000)});
  check(res.ok && res.headers.get('content-type')?.includes('application/json'),'SERVER_UNAVAILABLE');
  return res.json();
}

// Only work directories created by this verifier are disposable. Authenticate
// their exact names and reject links, foreign files and nested directories.
function removeWork(base,name,key){
  const m=/^work-(\d+)-([0-9a-f-]{36})-([a-f0-9]{64})$/.exec(name);
  check(m && uuid.test(m[2]) && m[3]===sign(key,'work-v1/'+base+'/'+m[1]+'/'+m[2]),'LOCAL_CLEANUP');
  const dir=directory(join(directory(base),name));
  check(dirname(dir)===base && dir===resolve(base,name),'LOCAL_CLEANUP');
  const targets=readdirSync(dir);
  check(targets.length<=1,'LOCAL_CLEANUP');
  for(const id of targets){
    check(uuid.test(id),'LOCAL_CLEANUP');
    const trial=directory(join(dir,id));
    for(const part of readdirSync(trial)){
      const path=join(trial,part);
      if(part==='uploads'){
        for(const f of readdirSync(directory(path)))check(lstatSync(join(path,f)).isFile(),'LOCAL_CLEANUP');
      }else check(/^(app\.db(-journal|-shm|-wal)?|metadata\.json|verified\.json|drive-proof\.json)$/.test(part) &&
        lstatSync(path).isFile(),'LOCAL_CLEANUP');
    }
  }
  rmSync(dir,{recursive:true,maxRetries:3,retryDelay:250});
  check(!existsSync(dir),'LOCAL_CLEANUP');
}
function clearInterrupted(base,key){
  for(const n of readdirSync(base)){
    if(!n.startsWith('work-'))continue;
    const pid=Number(n.split('-')[1]);
    check(Number.isSafeInteger(pid) && pid>0,'LOCAL_CLEANUP');
    let alive=true;
    try{process.kill(pid,0);}catch(e){alive=e.code!=='ESRCH';}
    check(!alive,'BUSY');
    try{removeWork(base,n,key);}catch{throw Error('LOCAL_CLEANUP');}
  }
}
function verifyLocalProof(file,task,tenant,key){
  const {mac,...p}=JSON.parse(read(file,2048));
  const fields=['tenant','id','manifest','verifiedAt','targetId','records','files','tableHash','fileHash','warnings'];
  check(Object.keys(p).join(',')===fields.join(',') && hash.test(mac) &&
    timingSafeEqual(Buffer.from(mac,'hex'),Buffer.from(sign(key,'drive-drill-v3/'+JSON.stringify(p)),'hex')) &&
    p.tenant===tenant && p.id===task.id && p.manifest===task.manifest && p.verifiedAt>=task.checkedAt &&
    p.records===task.records && p.files===task.files && uuid.test(p.targetId),'RESTORE_FAILED');
  return {...p,mac};
}

export async function runVerifier(config,{activate=false,send=post}={}){
  const {tenant,drive,keys,base}=config;
  identity(tenant);
  // The work area must be private and independent of Google Drive and keys.
  const paths=[resolve(root),directory(base),directory(keys),drive].map(p=>{
    check(p===resolve(p) && p!==dirname(p),'LOCAL_STORAGE');
    return (p+sep).toLowerCase();
  });
  paths.forEach((p,i)=>check(!paths.some((other,j)=>i!==j && p.startsWith(other)),'LOCAL_STORAGE'));
  const sig=keyAt(keys,tenant,'signature'),cipher=keyAt(keys,tenant,'cipher');
  check(!cipher.equals(sig),'WRONG_KEYS');
  const keyId=sha(Buffer.concat([cipher,sig])).slice(0,24);
  cipher.fill(0);
  const url='https://'+tenant+'.tungcv.vn/api/drive-verifier';
  const request=(action,fields={})=>{
    const body=JSON.stringify({action,tenant,time:Date.now(),nonce:randomUUID(),keyId,...fields});
    return send(url,{method:'POST',headers:{'Content-Type':'application/json',
      'X-Drive-Verification':sign(sig,'drive-verifier-v1\n'+body)},body});
  };
  const source=task=>join(directory(drive),tenant+'-'+task.id);
  const match=task=>{
    try{
      const folder=directory(source(task));
      check(sha(read(join(folder,'manifest.sgb'),16*1024**2))===task.manifest,'DRIVE_SYNC');
      directory(join(drive,tenant+'-blocks-v3'));
      return folder;
    }catch{throw Error('DRIVE_SYNC');}
  };
  clearInterrupted(base,sig);
  if(activate){
    const current=await request('inspect');
    validatePoint(current);match(current);
    const attached=await request('activate',{id:current.id,manifest:current.manifest});
    check(attached.active && attached.id===current.id && attached.manifest===current.manifest,'NOT_PAIRED');
    return {state:'paired'};
  }
  function materialize(task){
    check(task.keyId===keyId,'WRONG_KEYS');
    const receiptDir=join(base,'receipts');
    if(!existsSync(receiptDir))mkdirSync(receiptDir,{mode:0o700});
    const dest=join(directory(receiptDir),task.run);
    if(!existsSync(dest))mkdirSync(dest,{mode:0o700});
    const receipt=join(directory(dest),'drive-proof.json');
    // Retry an unacknowledged upload without redoing a successful restore.
    const mirrorEnabled=tenant==='document-manage' && config.mirror===true;
    if(existsSync(receipt)){
      const previous=verifyLocalProof(receipt,task,tenant,sig);
      if(mirrorEnabled){
        const from=join(directory(join(base,'BanSaoMaHoa')),tenant+'-'+task.id);
        const copy=readDrive({tenant,from,keys,verifyOnly:true,expectedManifest:task.manifest});
        check(copy.tableHash===previous.tableHash && copy.fileHash===previous.fileHash,'LOCAL_STORAGE');
      }
      return previous;
    }
    const from=match(task);
    const disk=statfsSync(base);
    check(disk.bavail*disk.bsize>task.bytes*2+128*1024**2,'NOT_ENOUGH_SPACE');
    const id=randomUUID();
    const name='work-'+process.pid+'-'+id+'-'+sign(sig,'work-v1/'+base+'/'+process.pid+'/'+id);
    const out=join(base,name);
    mkdirSync(out,{mode:0o700});
    try{
      const mirror=mirrorEnabled?startMirror(config,task):null;
      const report=readDrive({tenant,from,keys,out,expectedManifest:task.manifest,onBlock:mirror?.onBlock});
      check(report.incremental && report.bytes===task.bytes && uuid.test(report.targetId),'RESTORE_FAILED');
      const file=join(directory(join(out,report.targetId)),'drive-proof.json');
      const proof=verifyLocalProof(file,task,tenant,sig);
      check(proof.targetId===report.targetId && proof.tableHash===report.tableHash &&
        proof.fileHash===report.fileHash && report.warnings===proof.warnings,'RESTORE_FAILED');
      if(mirror){
        mirror.publish(report);
        const copy=readDrive({tenant,keys,from:join(base,'BanSaoMaHoa',tenant+'-'+task.id),
          verifyOnly:true,expectedManifest:task.manifest});
        check(copy.tableHash===report.tableHash && copy.fileHash===report.fileHash,'LOCAL_STORAGE');
      }
      const staged=join(dest,'proof-'+randomUUID()+'.tmp');
      writeNew(staged,Buffer.from(JSON.stringify(proof)));
      check(!existsSync(receipt),'LOCAL_STORAGE');
      renameSync(staged,receipt);
      return verifyLocalProof(receipt,task,tenant,sig);
    }catch(e){
      if(e.message==='BLOCK_MISSING' || ['ENOENT','EIO','EBUSY'].includes(e.code))throw Error('DRIVE_SYNC');
      if(e.code==='ENOSPC')throw Error('NOT_ENOUGH_SPACE');
      throw Error(issueCodes.has(e.message)?e.message:'RESTORE_FAILED');
    }finally{
      try{removeWork(base,name,sig);}catch{throw Error('LOCAL_CLEANUP');}
    }
  }
  let completed=0;
  const seen=new Set();
  // Limit catch-up work. No server writes, Drive scans or local restores on idle.
  while(completed<3){
    const {task,retryAt,pending}=await request('poll');
    if(!task)return {state:retryAt?'deferred':completed?'verified':'idle',completed,pending,retryAt};
    validateTask(task);
    check(!seen.has(task.run),'BAD_TASK');seen.add(task.run);
    const ticket={run:task.run,attempt:task.attempt};
    let proof;
    try{proof=materialize(task);}catch(e){
      const code=safeError(e);
      const failed=await request('failure',{...ticket,code});
      check(failed.ok,'NOT_ACCEPTED');
      return {state:'failed',completed,code,retryAt:failed.retryAt};
    }
    const accepted=await request('receipt',{...ticket,proof});
    check(accepted.ok,'NOT_ACCEPTED');
    completed++;
    if(pending===1)break;
  }
  return {state:'verified',completed};
}

if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  try{
    check(process.argv.length===2 || (process.argv.length===3 && process.argv[2]==='--activate'),'BAD_ARGUMENTS');
    const cfg=JSON.parse(read(join(root,'verifier.json'),8192).toString('utf8').replace(/^\uFEFF/,''));
    const result=await runVerifier(cfg,{activate:process.argv[2]==='--activate'});
    console.log(JSON.stringify(result));
    if(result.state==='failed')process.exitCode=1;
  }catch(e){
    const code=/^(DRIVE_SYNC|BUSY|LOCAL_CLEANUP|LOCAL_STORAGE|WRONG_KEYS|NOT_PAIRED|BAD_TASK|SERVER_UNAVAILABLE)$/.test(e.message)?e.message:'VERIFIER_UNAVAILABLE';
    console.error(code);process.exitCode=1;
  }
}
