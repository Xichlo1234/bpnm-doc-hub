import { parseArgs } from 'node:util';
import { dirname,join,basename } from 'node:path';
import { identity,check } from '../lib/tenant.mjs';
import { readJson, now, validId, write } from './archive.mjs';
import { validateConfig, withLock, cleanError, policyHash, revision } from './tasks.mjs';
import { append, verifyProbe, digest, history, states, status, acceptance } from './evidence.mjs';
import { createJob,checkJob,monitor,retire,choose } from './jobs.mjs';

async function main(){
  const command=process.argv[2];
  const options=Object.fromEntries(['tenant','id','before','config','report','roster','retire-id','target-id'].map(name=>[name,{type:'string'}]));
  for(const name of ['local','remote','dry-run'])options[name]={type:'boolean'};
  const {values:v,tokens}=parseArgs({args:process.argv.slice(3),options,tokens:true});
  check(new Set(tokens.map(t=>t.name)).size===tokens.length,'DUPLICATE_ARGUMENT');
  const {tenant,id}=v;
  identity(tenant);
  check(Boolean(v.local)!==Boolean(v.remote),'EXPLICIT_MODE_REQUIRED');
  if(['fixture','drill'].includes(command)){
    check(v.local && !v.config && !id,'LOCAL_ONLY');
    if(v['dry-run'])return {tenant,command,dryRun:true};
    if(command==='fixture') {
      const {fixture}=await import('./fixtures.mjs');
      return {tenant,config:join(fixture(tenant).base,'config.json')};
    }
    const {drill}=await import('./drill.mjs');
    await drill(tenant);
    return;
  }
  check(v.config,'CONFIG_REQUIRED');
  const cfg=validateConfig(readJson(v.config),tenant,v.remote,['create','cycle'].includes(command));
  if(command==='stage-plan'){
    check(v.local && !v.remote,'LOCAL_ONLY');
    const {stagePlan}=await import('./staging.mjs');
    return stagePlan(cfg,id,v['target-id']);
  }
  if(['restore','verify'].includes(command))validId(id);
  if(v['dry-run'] && command!=='retention')return {tenant,command,dryRun:true,remote:!!v.remote,configHash:policyHash(cfg)};
  if(command==='monitor'){
    const result=monitor(cfg);
    process.exitCode=result.exit;
    return result;
  }
  if(command==='publish'){
    check(v.remote && cfg.statusNamespace===process.env.STATUS_NAMESPACE_ID && /^[a-f0-9]{32}$/.test(cfg.statusNamespace)
      && process.env.STATUS_WRITE_TOKEN,'STATUS_CONFIG');
    const summary=status(cfg,history(cfg).events);
    const response=await fetch('https://api.cloudflare.com/client/v4/accounts/'+cfg.source.account+
      '/storage/kv/namespaces/'+cfg.statusNamespace+'/values/'+tenant+'-status',{
      method:'PUT',redirect:'error',signal:AbortSignal.timeout(30000),body:JSON.stringify(summary),
      headers:{'Authorization':'Bearer '+process.env.STATUS_WRITE_TOKEN,'Content-Type':'application/octet-stream'}});
    check(response.ok && (await response.json()).success,'PUBLISH_FAILED');
    return {published:tenant};
  }
  if(command==='retention' && (!v['retire-id'] || v['dry-run']))return retire(cfg);
  return withLock(cfg,()=>{
    switch(command){
      case 'create': return createJob(cfg);
      case 'cycle': {
        check(v.local || process.env.BACKUP_SCHEDULE_ENABLED===tenant,'SCHEDULE_DISABLED');
        const copy=createJob(cfg);
        const {output}=checkJob(cfg,copy.id,'restore');
        const targetId=basename(output);
        const pending={...copy,targetId,queuedAt:now(),applicationChecked:false,cutover:false};
        // The protected application runner consumes only this request and the
        // isolated target. No private approval key or application password here.
        write(join(cfg.evidence,targetId+'.pending.json'),JSON.stringify(pending));
        return pending;
      }
      case 'verify':
      case 'restore': {
        const {info,output}=checkJob(cfg,id,command);
        return {...info,targetId:output?.split(/[\\/]/).at(-1),applicationChecked:false,cutover:false};
      }
      case 'retention': return retire(cfg,v['retire-id']);
      case 'select':{
        const copies=states(history(cfg).events);
        return choose(copies,tenant,c=>checkJob(cfg,c.id),v.before??now());
      }
      case 'record-probe':{
        check(v.report && v.remote,'PROTECTED_ONLY');
        const selected=states(history(cfg).events).find(c=>c.id===id);
        check(selected,'NOT_SELECTABLE');
        const receipt=readJson(v.report);
        let body;
        try{
          body=verifyProbe(cfg,selected,receipt,dirname(v.report));
        }catch(e){
          if(['PROBE_FAILED','PROBE_INCOMPLETE'].includes(e.message)){
            append(cfg,{stage:'failed',round:4,info:{id},error:cleanError(e)});
          }else append(cfg,{stage:'review-failed',error:cleanError(e)});
          throw e;
        }
        checkJob(cfg,id);
        append(cfg,{stage:'restored',info:{id,ms:body.rtoMs},proof:digest(body)});
        return {id,applicationChecked:true,cutover:false};
      }
      case 'accept':{
        check(v.report,'APPROVAL_REQUIRED');
        const report=readJson(v.report);
        const selected=states(history(cfg).events).find(c=>c.id===report.id);
        check(selected && !['excluded','retired'].includes(selected.state),'NOT_SELECTABLE');
        let accepted;
        try{
          accepted=acceptance(report,cfg,selected,v.roster?readJson(v.roster):null,dirname(v.report));
        }catch(e){
          append(cfg,{stage:'review-failed',error:cleanError(e)});
          throw e;
        }
        checkJob(cfg,selected.id);
        check(selected.state==='restored','RECOVERY_PROOF_REQUIRED');
        append(cfg,{stage:'accepted',revision:revision(),configHash:policyHash(cfg),reportHash:digest(report),
          id:report.id,manifestHash:report.manifestHash,rounds:report.rounds.map(r=>r.status),...accepted});
        return accepted;
      }
      default:throw new Error('UNKNOWN_COMMAND');
    }
  });
}
try{
  const result=await main();
  if(result)console.log(JSON.stringify(result,null,2));
}catch(e){
  if(process.env.DEBUG_SYNTHETIC==='1' && process.argv.includes('--local') && !process.argv.includes('--remote'))console.error(e);
  console.error('BACKUP_ALERT',cleanError(e));
  process.exitCode=1;
}
