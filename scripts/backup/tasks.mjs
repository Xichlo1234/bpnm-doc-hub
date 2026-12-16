import { join, resolve, isAbsolute, sep, dirname } from 'node:path';
import { readFileSync, realpathSync, readdirSync, unlinkSync, lstatSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { check, root, identity, remoteIdentity } from '../lib/tenant.mjs';
import { now, uid, keyring, validId, write, makeDir, createArchive } from './archive.mjs';
import { sha, migrationDigest } from './snapshot.mjs';
import { localSource, remoteSource } from './sources.mjs';

let currentRevision,toolHash;
export function revision() {
  return currentRevision ??= execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim();
}
export function codeHash() {
  const dir=join(root,'scripts/backup');
  return toolHash ??= sha([migrationDigest,...readdirSync(dir).filter(n=>/\.(mjs|ts)$/.test(n)).sort().map(n=>join(dir,n))
    .concat(['scripts/lib/tenant.mjs','scripts/preflight.mjs','scripts/lib/preflight-core.mjs',
      'scripts/google-drive/Code.gs','scripts/google-drive/restore.mjs','scripts/google-drive/keys.mjs',
      'scripts/google-drive/release.ts','scripts/google-drive/source-archive.mjs','scripts/google-drive/windows.mjs',
      'scripts/google-drive/Install-Windows.ps1','src/server/utils/driveRelease.ts',
      'src/server/routes/driveBackup.ts','src/server/utils/driveParts.ts'].map(p=>join(root,p)))
    .map(p=>sha(readFileSync(p,'utf8').replaceAll('\r\n','\n')))].join(':'));
}
export const cleanError=e=>/^[A-Z][A-Z0-9_]{2,42}$/.test(e.message)?e.message:
  ['EACCES','EPERM','ENOSPC','ETIMEDOUT','ENOENT','EEXIST'].includes(e.code)?e.code:'IO_ERROR';

export function validateConfig(cfg,tenant,remote=false,sourceRequired=true) {
  const source=remote?remoteIdentity(tenant):identity(tenant);
  check(cfg.tenant===tenant && cfg.environment===(remote?'protected':'local'),'WRONG_ENVIRONMENT');
  check(Object.entries(source).every(([k,v])=>cfg.source?.[k]===v),'WRONG_SOURCE');
  if(remote) {
    check(process.env.BACKUP_APPROVED_CONFIG_SHA256===sha(JSON.stringify(cfg)),'CONFIG_APPROVAL');
    check(cfg.vaultId===tenant+'-private-vault' && cfg.runner===tenant+'-recovery-only','WRONG_VAULT');
    check(/^[a-f0-9]{24}$/.test(cfg.keyId) && cfg.accessRevision && !cfg.input,'PROTECTED_CONFIG');
  }
  const names=['vault','evidence','status','restore','scratch','keyDir',...(remote?['recoveryKeyDir']:['input'])];
  const paths=[];
  for(const name of names){
    const path=cfg[name];
    check(typeof path==='string' && isAbsolute(path),'UNSAFE_PATH');
    if(name!=='input' || sourceRequired)check(resolve(path)===realpathSync(path) && lstatSync(path).isDirectory(),'UNSAFE_PATH');
    const norm=(resolve(path)+sep).toLowerCase();
    const repo=(resolve(root)+sep).toLowerCase();
    check(!norm.startsWith(repo) && !repo.startsWith(norm) && !paths.some(p=>p.startsWith(norm)||norm.startsWith(p)),'UNSAFE_DESTINATION');
    paths.push(norm);
  }
  for(const name of names){
    if(name==='input' && !sourceRequired)continue;
    check(readFileSync(join(cfg[name],'.scope'),'utf8')===[tenant,cfg.environment,name].join('/'),'WRONG_VAULT');
  }
  for(const key of ['timeoutSeconds','limitBytes','keep','maxAgeHours','drillDays','intervalHours','faultDays']){
    check(Number.isSafeInteger(cfg[key])&&cfg[key]>0,'BAD_POLICY');
  }
  return cfg;
}
export function policyHash(cfg) {
  return sha(JSON.stringify([cfg,codeHash()]));
}
export function withLock(cfg,fn){
  const file=join(cfg.evidence,'running.lock');
  try {write(file,JSON.stringify({at:now(),pid:process.pid}));}catch(e){if(e.code==='EEXIST')throw new Error('JOB_BUSY');throw e;}
  try{return fn();}finally{unlinkSync(file);}
}
export function summary(m) {
  return {id:m.id,tenant:m.tenant,environment:m.environment,revision:m.revision,configHash:m.configHash,keyId:m.keyId,
    dataAt:m.dataAt,createdAt:m.createdAt,manifestHash:m.manifestHash,schema:m.schema,files:m.fileCount,bytes:m.totalBytes+m.legacyBytes,legacy:m.audit.legacy.length,
    records:m.rows.tables.documents.count+m.rows.tables.contracts.count+m.rows.tables.partners.count,
    unreferenced:m.audit.unreferenced,withoutPriorHash:m.audit.withoutPriorHash};
}
export function capture(cfg,options={}) {
  const id=options.id??uid();
  validId(id);
  const deadline=Date.now()+1000*cfg.timeoutSeconds;
  const folder=join(cfg.vault,id);
  const keys=keyring(cfg.keyDir,cfg.tenant);
  if(cfg.environment==='protected')check(keys.keyId===cfg.keyId,'KEY_INVALID');
  const source=cfg.environment==='local'?localSource(cfg.input,cfg.tenant):remoteSource(cfg,deadline);
  const info={id,tenant:cfg.tenant,environment:cfg.environment,revision:revision(),configHash:policyHash(cfg)};
  makeDir(folder);
  return summary(createArchive({...info,source,folder,keys,limitBytes:cfg.limitBytes,deadline,simulate:options.simulate}));
}
export function isolated(cfg,id,operation='verify',args={}){
  validId(id);
  check(['verify','restore'].includes(operation),'BAD_OPERATION');
  const started=Date.now(),deadline=started+cfg.timeoutSeconds*1000;
  const folder=args.copy??join(cfg.vault,id);
  check(!args.copy || cfg.environment==='local','UNSAFE_PATH');
  check(realpathSync(folder)===resolve(folder) && !lstatSync(folder).isSymbolicLink(),'UNSAFE_PATH');
  if(cfg.environment==='protected')check(!args.keyDir && /^[a-f0-9]{24}$/.test(args.keyId),'RECOVERY_KEY_REQUIRED');
  const keyDir=args.keyDir??(cfg.environment==='local'?join(dirname(cfg.keyDir),'escrow'):join(cfg.recoveryKeyDir,args.keyId));
  check(keyDir && resolve(keyDir)!==resolve(cfg.keyDir),'RECOVERY_KEY_REQUIRED');
  check(realpathSync(keyDir)===resolve(keyDir),'UNSAFE_PATH');
  const output=operation==='restore'?join(cfg.restore,uid()):null;
  if(output)makeDir(output);
  const probes=[join(root,'data','app.db'),join(root,'src/server/db/seed.ts'),join(root,'tests/fixtures/documents.json'),
    join(root,'node_modules/.vite/cache'),join(cfg.scratch,'capture.sql'),join(cfg.evidence,'.scope')];
  if(cfg.input)probes.push(join(cfg.input,'app.db'),join(cfg.input,'uploads','current.pdf'),join(cfg.input,'synthetic.json'));
  const input={debug:cfg.environment==='local' && process.env.DEBUG_SYNTHETIC==='1',folder,keyDir,operation,id,tenant:cfg.tenant,environment:cfg.environment,output,deadline,
    probes,expectedHash:args.expectedHash,interrupt:args.interrupt};
  const allowed=[...(args.deny?[]:[folder]),join(keyDir,cfg.tenant+'.cipher'),join(keyDir,cfg.tenant+'.signature'),join(root,'scripts/backup'),
    join(root,'scripts/lib/tenant.mjs'),join(root,'migrations'),join(root,'package.json')];
  if(output)allowed.push(output);
  const p=spawnSync(process.execPath,['--permission',...allowed.map(path=>'--allow-fs-read='+path),
    ...(output?['--allow-fs-write='+output]:[]),join(root,'scripts/backup/isolated.mjs'),JSON.stringify(input)],
    {encoding:'utf8',windowsHide:true,cwd:root,env:{SystemRoot:process.env.SystemRoot,PATH:process.env.PATH},timeout:cfg.timeoutSeconds*1000});
  check(!p.error,'TIMEOUT');
  if(p.status && process.env.DEBUG_SYNTHETIC==='1' && cfg.environment==='local')console.error(p.stderr);
  check(p.stdout,'ISOLATION_FAILED');
  const result=JSON.parse(p.stdout);
  if(result.error)throw new Error(result.error);
  check(p.status===0 && result.id===id && result.tenant===cfg.tenant,'BAD_REPORT');
  if(output) {
    const pre=spawnSync(process.execPath,[join(root,'scripts/preflight.mjs'),'--file',join(output,'app.db'),'--json'],
      {encoding:'utf8',windowsHide:true,cwd:root,timeout:Math.max(1,deadline-Date.now()),env:{SystemRoot:process.env.SystemRoot}});
    check(pre.status===0,'PREFLIGHT');
    const report=JSON.parse(pre.stdout);
    check(!report.blocking.length && !report.info.pending_migrations.length,'PREFLIGHT');
    result.warnings=report.warnings.length;
    write(join(output,'verified.json'),JSON.stringify({tenant:cfg.tenant,id,manifestHash:result.manifestHash}));
  }
  return {info:{...result,ms:Date.now()-started},output};
}
