import { join } from 'node:path';
import { readdirSync, unlinkSync, rmdirSync } from 'node:fs';
import { check } from '../lib/tenant.mjs';
import { now, uid, validId } from './archive.mjs';
import { append, states, history, status, retention } from './evidence.mjs';
import { capture, isolated, cleanError } from './tasks.mjs';

export function createJob(cfg,options={}){
  const id=uid();
  const stub={tenant:cfg.tenant,id,environment:cfg.environment};
  append(cfg,{stage:'started',info:stub});
  try{
    const info=capture(cfg,{...options,id});
    append(cfg,{stage:'created',info});
    return info;
  }catch(err){
    append(cfg,{stage:'failed',info:stub,error:cleanError(err)});
    throw err;
  }
}

export function checkJob(cfg,id,stage='verify'){
  validId(id);
  const record=states(history(cfg).events).find(r=>r.id===id);
  check(record?.manifestHash && !['excluded','retired'].includes(record.state),'NOT_SELECTABLE');
  if(stage==='restore')checkJob(cfg,id,'verify');
  try {
    const result=isolated(cfg,id,stage,{expectedHash:record.manifestHash,keyId:record.keyId});
    const {ms,...info}=result.info;
    append(cfg,{stage:stage==='verify'?'verified':'rebuilt',info:{...info,verifiedAt:now(),
      ...(stage==='restore'?{targetId:result.output.split(/[\\/]/).at(-1),restoreMs:ms}:{})}});
    return result;
  }catch(e){
    append(cfg,{stage:'failed',info:{id},round:stage==='restore'?3:2,error:cleanError(e)});
    throw e;
  }
}
export function choose(copies,tenant,verify,before=now()){
  check(Number.isFinite(Date.parse(before)),'BAD_TIME');
  const rejected=[];
  for(const c of [...copies].filter(c=>c.tenant===tenant && ['verified','restored'].includes(c.state) &&
    Date.parse(c.dataAt)<Date.parse(before)).sort((a,b)=>b.dataAt.localeCompare(a.dataAt))){
    try {verify(c);return {selected:c,rejected,from:c.dataAt,to:before,gapMs:Date.parse(before)-Date.parse(c.dataAt)};}
    catch(e){rejected.push({id:c.id,error:cleanError(e)});}
  }
  throw new Error('NO_RECOVERABLE_COPY');
}

// Keep the last good copy even if policy changes. No deletion on capture or verify.
// Retiring one exact ID requires a separate operation, after the preview.
export function retire(cfg,id){
  const candidates=states(history(cfg).events);
  const ids=retention(candidates,cfg.keep);
  if(!id)return {dryRun:true,candidates:ids};
  validId(id);
  check(ids.includes(id),'KEEP_LAST_GOOD');
  const keep=candidates.find(c=>c.state==='restored');
  check(keep && keep.id!==id,'KEEP_LAST_GOOD');
  checkJob(cfg,keep.id);
  checkJob(cfg,id);
  const path=join(cfg.vault,id);
  const names=readdirSync(path);
  check(names.every(n=>/^(manifest|database|page-\d+)\.bin$/.test(n)),'UNEXPECTED_EXTRA');
  append(cfg,{stage:'retired',info:{id}});
  for(const name of names)unlinkSync(join(path,name));
  rmdirSync(path);
  return {retired:id};
}

export function monitor(cfg){
  const view=status(cfg,history(cfg).events);
  return {channel:'simulation',tenant:cfg.tenant,at:now(),warnings:view.warnings,exit:view.warnings.length?1:0};
}
