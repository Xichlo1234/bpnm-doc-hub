// All selection and decryption happens on this PC. A local restore never
// consults the network, Google Drive, Cloudflare, or a previous restore.
import {existsSync,lstatSync,mkdirSync,readFileSync,readdirSync,realpathSync,
  statfsSync,writeFileSync,linkSync,unlinkSync,renameSync} from 'node:fs';
import {join,resolve,dirname,sep} from 'node:path';
import {randomUUID} from 'node:crypto';
import {check,root} from '../lib/tenant.mjs';
import {sha} from '../backup/snapshot.mjs';
import {inspectDataPoint,readDrive} from './restore.mjs';

const tenant='document-manage';
const prefix=tenant+'-';
const point=/^document-manage-(?!5c0de)[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const hash=/^[a-f0-9]{64}$/;
function directory(dir,create=false){
  check(resolve(dir)===dir && dirname(dir)!==dir,'LOCAL_STORAGE');
  if(create && !existsSync(dir))mkdirSync(dir,{mode:0o700});
  check(realpathSync(dir)===dir && lstatSync(dir).isDirectory(),'LOCAL_STORAGE');
  return dir;
}
function separate(paths){
  const ids=paths.map(p=>(resolve(p)+sep).toLowerCase());
  check(ids.every((p,i)=>!ids.some((q,j)=>i!==j && p.startsWith(q))),'UNSAFE_DESTINATION');
}
function bytes(file){
  const s=lstatSync(file);
  check(s.isFile() && s.size>0 && s.size<=16*1024**2,'BAD_COMPONENT');
  return readFileSync(file);
}
function configPaths(cfg,mode,create=false){
  check(cfg.tenant===tenant && (mode==='D'||mode==='Drive'),'WRONG_TENANT');
  const keys=directory(cfg.keys);
  const folder=mode==='D'?join(directory(cfg.base),'BanSaoMaHoa'):cfg.drive;
  separate([root,keys,folder]);
  return {keys,folder:directory(folder,create)};
}

// Read only signed data manifests when ordering candidates. Read entire
// contents in descending data time until one passes. Never choose source ZIPs.
export function newestRecovery(cfg,mode){
  const {folder,keys}=configPaths(cfg,mode);
  const candidates=[];
  let rejected=0;
  for(const name of readdirSync(folder)){
    if(!point.test(name))continue;
    const from=join(folder,name);
    try{
      const header=inspectDataPoint({tenant,keys,from});
      candidates.push({...header,from});
    }catch{rejected++;}
  }
  candidates.sort((a,b)=>Date.parse(b.dataAt)-Date.parse(a.dataAt)||b.id.localeCompare(a.id));
  for(const candidate of candidates){
    const input={tenant,keys,from:candidate.from,expectedManifest:candidate.manifest};
    try{
      const report=readDrive({...input,verifyOnly:true});
      check(report.incremental && report.id===candidate.id && report.dataAt===candidate.dataAt,'POINT_CHANGED');
      return {input,report,rejected};
    }catch{rejected++;}
  }
  throw Error(rejected?'NO_VALID_POINT':'NO_DATA_POINT');
}

export function materializeSelected(selection,out){
  const {input,report}=selection;
  const target=directory(out);
  const space=statfsSync(target);
  check(space.bavail*space.bsize>report.bytes*2+128*1024**2,'NOT_ENOUGH_SPACE');
  // Re-read exactly the point the operator saw, even if another backup
  // completed while waiting for confirmation.
  const result=readDrive({...input,out:target});
  check(result.id===report.id && result.manifestHash===report.manifestHash &&
    result.tableHash===report.tableHash && result.fileHash===report.fileHash,'POINT_CHANGED');
  return result;
}

// Reuse reads during a normal Drive drill. An interrupted run may leave
// ciphertext in the pool but cannot publish a partial recovery point.
export function startMirror(cfg,task){
  check(cfg.tenant===tenant && point.test(prefix+task.id) && hash.test(task.manifest),'BAD_TASK');
  separate([root,cfg.base,cfg.keys,cfg.drive]);
  const {folder,keys}=configPaths(cfg,'D',true);
  const pool=directory(join(folder,prefix+'blocks-v3'),true);
  const destination=join(folder,prefix+task.id);
  const seen=new Set();
  let copied=0;
  function onBlock(id,data){
    check(hash.test(id) && sha(data)===id,'BLOCK_CHANGED');
    if(seen.has(id))return;
    const file=join(pool,id+'.sgb');
    if(!existsSync(file)){
      const tmp=join(pool,'.pending-'+randomUUID());
      writeFileSync(tmp,data,{flag:'wx',flush:true,mode:0o600});
      try{
        check(sha(bytes(tmp))===id,'LOCAL_STORAGE');
        // Publish without replacing an existing block, including concurrent copies.
        try{linkSync(tmp,file);copied++;}catch(e){if(e.code!=='EEXIST')throw e;}
      }finally{unlinkSync(tmp);}
    }
    check(sha(bytes(file))===id,'LOCAL_STORAGE');
    seen.add(id);
  }
  function publish(report){
    check(report.incremental && report.tenant===tenant && report.id===task.id &&
      report.manifestHash===task.manifest && seen.size>0,'POINT_CHANGED');
    if(!existsSync(destination)){
      const from=directory(join(directory(cfg.drive),prefix+task.id));
      const manifest=bytes(join(from,'manifest.sgb'));
      check(sha(manifest)===task.manifest,'POINT_CHANGED');
      const staging=directory(join(folder,'.pending-'+randomUUID()),true);
      const tmp=join(staging,'manifest.sgb');
      writeFileSync(tmp,manifest,{flag:'wx',flush:true,mode:0o600});
      check(sha(bytes(tmp))===task.manifest,'LOCAL_STORAGE');
      renameSync(staging,destination);
    }
    const saved=inspectDataPoint({tenant,keys,from:directory(destination)});
    check(saved.manifest===task.manifest && saved.id===task.id,'LOCAL_STORAGE');
    return {copied,reused:seen.size-copied};
  }
  return {onBlock,publish};
}

export function syncLatest(cfg){
  const selected=newestRecovery(cfg,'Drive');
  const {report,input}=selected;
  const mirror=startMirror(cfg,{id:report.id,manifest:report.manifestHash});
  const checked=readDrive({...input,verifyOnly:true,onBlock:mirror.onBlock});
  const stats=mirror.publish(checked);
  const disk=readDrive({tenant,keys:cfg.keys,from:join(cfg.base,'BanSaoMaHoa',prefix+checked.id),
    expectedManifest:checked.manifestHash,verifyOnly:true});
  check(disk.tableHash===report.tableHash && disk.fileHash===report.fileHash,'LOCAL_STORAGE');
  return {...stats,id:disk.id,dataAt:disk.dataAt,records:disk.records,files:disk.files};
}
