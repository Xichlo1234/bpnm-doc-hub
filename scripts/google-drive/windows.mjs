// User-level Windows receiver. Only public release IDs and archives from this
// repository, or encrypted *source* folders. No Google, Worker or storage tokens.
import {createHash,randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {existsSync,lstatSync,mkdirSync,readFileSync,readdirSync,realpathSync,renameSync,writeFileSync} from 'node:fs';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {packSource} from './source-archive.mjs';

const labels=new Map([['document-manage','SGII'],['bpnm','BPNM']]);
const remote='https://github.com/Xichlo1234/bpnm-doc-hub.git';
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const ensure=(ok,code)=>{if(!ok)throw Error(code);};
function directory(path,create=false){
  if(create && !existsSync(path))mkdirSync(path,{mode:0o700});
  ensure(lstatSync(path).isDirectory() && realpathSync(path).toLowerCase()===resolve(path).toLowerCase(),'UNSAFE_DIRECTORY');
  return path;
}
function unit(root,tenant){
  ensure(labels.has(tenant),'WRONG_TENANT');
  return directory(join(directory(root),labels.get(tenant)),true);
}
function read(path,size){
  const st=lstatSync(path);
  ensure(st.isFile() && st.size>0 && st.size<=size,'INVALID_FILE');
  const b=readFileSync(path);
  ensure(b.length===st.size,'READ_INTERRUPTED');
  return b;
}
function write(path,b){
  writeFileSync(path,b,{flag:'wx',flush:true,mode:0o600});
  ensure(sha(read(path,b.length))===sha(b),'DISK_READBACK');
}
function publish(target,populate){
  // An interrupted write leaves only a separate .partial directory. Neither a
  // sync deletion nor a failed retry can change a previously completed copy.
  const tmp=directory(join(dirname(target),'.partial-'+randomUUID()),true);
  populate(tmp);
  ensure(!existsSync(target),'ALREADY_PRESENT');
  renameSync(tmp,target);
}

export function saveRelease({root,tenant,revision,hash},getArchive){
  ensure(/^[a-f0-9]{40}$/.test(revision) && /^[a-f0-9]{64}$/.test(hash),'INVALID_RELEASE');
  const dest=join(unit(root,tenant),revision);
  const name=labels.get(tenant)+'-'+revision+'.zip';
  const checksum=Buffer.from(hash+'  '+name+'\n');
  if(existsSync(dest)){
    directory(dest);
    ensure(read(join(dest,'SHA256.txt'),512).equals(checksum) &&
      sha(read(join(dest,name),16*1024*1024))===hash,'EXISTING_COPY_CHANGED');
    return 'unchanged';
  }
  const zip=getArchive();
  ensure(zip.length<=16*1024*1024 && zip.subarray(0,4).toString('hex')==='504b0304' &&
    zip.subarray(-40).toString()===revision && sha(zip)===hash,'RELEASE_HASH');
  publish(dest,tmp=>{
    write(join(tmp,name),zip);
    write(join(tmp,'SHA256.txt'),checksum);
  });
  return 'saved';
}

export function receiveDrive({root,tenant,drive}){
  const local=unit(root,tenant);
  const result={copied:0,incomplete:0};
  if(!drive || !existsSync(drive))return {...result,connected:false};
  directory(drive);
  const source=new RegExp('^'+tenant+'-5c0de([0-9a-f]{3})-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$');
  for(const name of readdirSync(drive)){
    const match=source.exec(name);
    if(!match)continue;
    const count=parseInt(match[1],16);
    if(count<1 || count>32)continue;
    const dest=join(local,name);
    if(existsSync(dest)){directory(dest);continue;}
    const from=directory(join(drive,name));
    const parts=Array.from({length:count},(_,i)=>String(i).padStart(6,'0')+'.sgb').concat('manifest.sgb');
    const found=new Set(readdirSync(from));
    if(found.size!==parts.length || parts.some(p=>!found.has(p))){result.incomplete++;continue;}
    publish(dest,tmp=>{
      let size=0;
      for(const part of parts){
        const bytes=read(join(from,part),3*1024*1024);
        size+=bytes.length;
        ensure(size<=24*1024*1024 && bytes.length>28,'INVALID_PART');
        write(join(tmp,part),bytes);
      }
    });
    result.copied++;
  }
  return {...result,connected:true};
}

function committed(repo,git,revision){
  const run=args=>execFileSync(git,['-C',repo,...args],{windowsHide:true,timeout:90000,stdio:'pipe',
    env:{...process.env,GIT_TERMINAL_PROMPT:'0',GCM_INTERACTIVE:'Never'}});
  try{run(['cat-file','-e',revision+'^{commit}']);}
  catch{
    // A read-only fetch of a pinned public commit. Do not switch branches,
    // modify tracked files, tags, FETCH_HEAD, release refs or working copies.
    run(['-c','credential.helper=','fetch','--no-write-fetch-head','--no-tags','--no-recurse-submodules',
      '--no-auto-maintenance',remote,revision]);
  }
  return packSource(revision,repo,git);
}
export async function currentRelease(config,tenant){
  ensure(labels.has(tenant),'WRONG_TENANT');
  const response=await fetch('https://'+tenant+'.tungcv.vn/api/source-version',{
    redirect:'error',signal:AbortSignal.timeout(20000),cache:'no-store'});
  ensure(response.ok && response.headers.get('content-type')?.includes('application/json'),'NO_RELEASE');
  const meta=await response.json();
  ensure(meta.tenant===tenant,'WRONG_TENANT');
  const {revision,hash}=meta;
  const state=saveRelease({root:config.root,tenant,revision,hash},()=>committed(config.repo,config.git,revision));
  return {revision,state};
}

const self=fileURLToPath(import.meta.url);
if(process.argv[1] && resolve(process.argv[1])===self){
  const folder=dirname(self);
  const config=JSON.parse(read(join(folder,'settings.json'),8192).toString('utf8').replace(/^\uFEFF/,''));
  const report={checked:new Date().toISOString()};
  const failure=e=>{
    process.exitCode=1;
    return {error:/^[A-Z_]{3,32}$/.test(e.message)?e.message:'UNAVAILABLE'};
  };
  for(const [tenant,label] of labels){
    const item=report[label]={};
    try{item.version=await currentRelease(config,tenant);}catch(e){item.version=failure(e);}
    try{item.drive=receiveDrive({root:config.root,tenant,drive:config.drive[tenant]});}
    catch(e){item.drive=failure(e);}
  }
  const status=JSON.stringify(report,null,2);
  console.log(status);
  writeFileSync(join(folder,'status.json'),status,{mode:0o600});
}
