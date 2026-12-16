// Windows URI handler for the two offline SGII recovery presets. No shell,
// client-supplied paths, network calls, automatic extraction or cloud writes.
import {createHash,createHmac,timingSafeEqual} from 'node:crypto';
import {lstatSync,readFileSync,realpathSync,writeFileSync} from 'node:fs';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {createInterface} from 'node:readline/promises';

const here=fileURLToPath(import.meta.url);
const tenant='document-manage';
const uri=/^sgii-recovery:\/\/open\/(disk|drive)\/(\d{13})\/([a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12})\/([a-f0-9]{64})$/;
function requireValid(ok,code='INVALID_REQUEST'){
  if(!ok)throw Error(code);
}
function checkedFile(file,max){
  const s=lstatSync(file);
  requireValid(s.isFile() && s.size>0 && s.size<=max && realpathSync(file)===file,'INVALID_INSTALLATION');
  return readFileSync(file);
}
function config(file){
  return JSON.parse(checkedFile(file,8192).toString('utf8').replace(/^\uFEFF/,''));
}
export function verifyLink(args,key,now=Date.now()){
  requireValid(args.length===1 && typeof args[0]==='string' && args[0].length<170);
  const parts=uri.exec(args[0]);
  requireValid(parts && parts[0]===args[0] && Buffer.isBuffer(key) && key.length===32);
  const [,source,expires,nonce,proof]=parts;
  const tag=createHmac('sha256',key).update(['sgii-local-open-v1',tenant,source,expires,nonce].join('/')).digest();
  requireValid(timingSafeEqual(tag,Buffer.from(proof,'hex')));
  requireValid(+expires>now && +expires<=now+120000,'EXPIRED');
  return {mode:source==='disk'?'D':'Drive',nonce};
}
export function selectRecovery(args,home,verifier){
  const settings=config(join(verifier,'verifier.json'));
  requireValid(settings.tenant===tenant && resolve(settings.keys)===settings.keys,'WRONG_TENANT');
  const hex=checkedFile(join(settings.keys,tenant+'.signature.hex'),128).toString('utf8').trim();
  requireValid(/^[0-9a-f]{64}$/.test(hex),'KEY');
  const key=Buffer.from(hex,'hex');
  let request;
  try{request=verifyLink(args,key);}finally{key.fill(0);}
  const {folder,digest}=config(join(home,'installation.json'));
  requireValid(resolve(folder)===folder && realpathSync(folder)===folder &&
    lstatSync(folder).isDirectory() && !lstatSync(folder).isSymbolicLink(),'INSTALLATION');
  const file=join(folder,'Khoi-phuc-SGII.mjs');
  requireValid(createHash('sha256').update(checkedFile(file,128*1024)).digest('hex')===digest,'TOOL_CHANGED');
  // Exclusive creation also protects against two Windows activations racing.
  // Markers are empty and contain no signature or file contents.
  const opened=join(home,'opened');
  requireValid(realpathSync(opened)===opened && lstatSync(opened).isDirectory(),'INSTALLATION');
  writeFileSync(join(opened,request.nonce),'',{flag:'wx',mode:0o600});
  return {file,mode:request.mode};
}

async function main(){
  try{
    requireValid(process.platform==='win32' && process.stdin.isTTY && process.stdout.isTTY,'NO_CONSOLE');
    const {file,mode}=selectRecovery(process.argv.slice(2),dirname(here),
      join(process.env.LOCALAPPDATA,'DocHub-Verify-document-manage'));
    // Exactly the interactive invocation used by 1-Tu-o-D.cmd / 2-Tu-Google-Drive.cmd.
    // In particular, never accept --restore-local from a protocol URL.
    const result=spawnSync(process.execPath,['--',file,mode],{shell:false,stdio:'inherit',cwd:dirname(file),
      env:{...process.env,NODE_OPTIONS:'',NODE_PATH:''}});
    process.exitCode=result.status===0?0:1;
  }catch(e){
    process.exitCode=1;
    if(e.message==='INVALID_REQUEST')return;
    console.error(e.message==='EXPIRED' || e.code==='EEXIST'
      ? 'Liên kết đã hết hạn hoặc đã dùng. Hãy mở lại từ trang quản trị SGII.'
      : 'Không mở được công cụ. Kiểm tra cài đặt SGII trên máy Windows và ổ D.');
  }
  if(process.stdin.isTTY){
    const prompt=createInterface({input:process.stdin,output:process.stdout});
    try{await prompt.question('\nNhấn Enter để đóng cửa sổ.');}finally{prompt.close();}
  }
}
if(process.argv[1] && resolve(process.argv[1])===here)await main();
