import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readFileSync, writeFileSync, unlinkSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fixture, oracle } from './fixtures.mjs';
import { capture, validateConfig, isolated, withLock, policyHash, revision } from './tasks.mjs';
import { readJson, uid } from './archive.mjs';
import { createJob, checkJob, monitor } from './jobs.mjs';
import { states, history, retention, localGate, pass, cases, validateRounds, verifyProbe, digest, status } from './evidence.mjs';
import { stagePlan } from './staging.mjs';
import { cliTarget, identity, readJsonc } from '../lib/tenant.mjs';
import { pagedObjects } from './sources.mjs';

const {cfg}=fixture('bpnm',7);
validateConfig(cfg,'bpnm');
const ref=oracle(cfg.input);
const good=createJob(cfg);

test('no ambiguous source, unsafe destination or implicit remote tenant',()=>{
  assert.throws(()=>cliTarget(['--remote']),/TENANT_REQUIRED/);
  const mixed=readJsonc();
  mixed.env['document-manage'].d1_databases=mixed.d1_databases;
  assert.throws(()=>identity('bpnm',mixed),/BINDING_MISMATCH/);
  assert.throws(()=>validateConfig({...cfg,restore:cfg.input},'bpnm'),/UNSAFE_DESTINATION/);
  assert.throws(()=>validateConfig({...cfg,source:identity('document-manage')},'bpnm'),/WRONG_SOURCE/);
  assert.throws(()=>withLock(cfg,()=>withLock(cfg,()=>true)),/JOB_BUSY/);
  assert.throws(()=>pagedObjects(()=>({IsTruncated:true,KeyCount:0})),/PAGE_MISSING/);
  assert.throws(()=>pagedObjects(()=>({IsTruncated:true,KeyCount:0,NextContinuationToken:'same'})),/PAGE_MISSING/);
});

test('real missing file and same-length substitution fail before publication despite clean SQL',()=>{
  const path=join(cfg.input,'uploads','current.pdf');
  const bytes=readFileSync(path);
  const sqlPass=()=>execFileSync(process.execPath,['scripts/preflight.mjs','--file',join(cfg.input,'app.db'),'--json']);
  unlinkSync(path);
  try{
    sqlPass();
    assert.throws(()=>capture(cfg),/FILE_MISSING/);
    writeFileSync(path,Buffer.alloc(bytes.length,97));
    sqlPass();
    assert.throws(()=>capture(cfg),/FILE_HASH/);
  }finally{writeFileSync(path,bytes);}
  assert.deepEqual(oracle(cfg.input),ref);
  const restored=checkJob(cfg,good.id,'restore');
  assert.deepEqual(oracle(restored.output),ref);
  assert.equal(restored.info.probes.before,restored.info.probes.after);
  assert.equal(restored.info.probes.during,9);
  assert.equal(states(history(cfg).events).find(c=>c.id===good.id).state,'verified');
  assert.equal(restored.info.shared,1);
  assert.equal(restored.info.legacy,2);
});

test('freshly created is not restored, and subsequent corruption revokes a verified copy',()=>{
  const unstable=createJob(cfg);
  checkJob(cfg,unstable.id);
  assert.ok(monitor(cfg).warnings.includes('old'));
  const page=join(cfg.vault,unstable.id,'page-0.bin');
  const bytes=readFileSync(page);
  bytes[16]^=1;
  writeFileSync(page,bytes);
  assert.throws(()=>checkJob(cfg,unstable.id),/PAGE_HASH/);
  assert.equal(states(history(cfg).events).find(c=>c.id===unstable.id).state,'excluded');
  assert.throws(()=>checkJob(cfg,unstable.id),/NOT_SELECTABLE/);
  assert.equal(isolated(cfg,good.id).info.manifestHash,good.manifestHash);
  assert.ok(monitor(cfg).warnings.includes('failed'));
  assert.deepEqual(retention([{state:'restored',id:'keep'}],1),[]);
  assert.throws(()=>retention([],0));
});

test('offline staging plan rejects a production UUID and modified staging input',()=>{
  const dest='bpnm-restore-synthetic', targetId=uid(), config=join(cfg.scratch,'target.json');
  const env={TARGET_D1_UUID:targetId,TARGET_D1_NAME:dest,TARGET_WORKER:dest,TARGET_R2_BUCKET:dest,TARGET_WRANGLER_CONFIG:config};
  const previous={...process.env};
  Object.assign(process.env,env);
  const save=uuid=>writeFileSync(config,JSON.stringify({account_id:cfg.source.account,name:dest,
    d1_databases:[{binding:'DB',database_name:dest,database_id:uuid}],
    r2_buckets:[{binding:'BUCKET',bucket_name:dest}]}));
  try{
    const copy=states(history(cfg).events).find(c=>c.id===good.id);
    const plan=()=>stagePlan(cfg,good.id,copy.targetId);
    save(identity('document-manage').uuid);
    assert.throws(plan,/UNSAFE_DESTINATION/);
    save(targetId);
    assert.equal(plan().objects,7);
    const sql=join(cfg.restore,copy.targetId,'database.sql');
    const bytes=readFileSync(sql);
    try{writeFileSync(sql,bytes.subarray(4));assert.throws(plan,/STAGE_HASH/);}
    finally{writeFileSync(sql,bytes);}
  }finally{
    for(const k of Object.keys(env))if(previous[k]===undefined)delete process.env[k];else process.env[k]=previous[k];
  }
});

test('recording a probe needs matching IDs, complete evidence and an independent machine signature',()=>{
  const protectedCfg={...cfg,environment:'protected'};
  const at=new Date().toISOString();
  const proof={at,checks:Object.fromEntries(['integrity','preflight','allRows','allFiles','versions','auth','denied','api','browser','restart','isolated'].map(k=>[k,true]))};
  const copy={...good,environment:'protected',state:'verified',rebuiltAt:at,targetId:uid(),revision:revision(),configHash:policyHash(protectedCfg)};
  const body={...copy,...proof,rtoMs:100,differences:0,outcome:pass,evidence:digest(proof)};
  const probe=r=>verifyProbe(protectedCfg,copy,r,cfg.evidence);
  assert.throws(()=>probe({...body,id:uid()}),/PROBE_BINDING/);
  assert.throws(()=>probe({...body,checks:{}}),/PROBE_INCOMPLETE/);
  const file=join(cfg.evidence,body.evidence+'.json');
  writeFileSync(file,'{}');
  assert.throws(()=>probe(body),/EVIDENCE_HASH/);
  writeFileSync(file,JSON.stringify(proof));
  assert.throws(()=>probe(body),/SIGNATURE_REQUIRED/);
  const events=[{stage:'started',at,info:{id:copy.id}},{stage:'created',at,info:copy}];
  assert.ok(status(protectedCfg,events,Date.now()+cfg.timeoutSeconds*1000+1).warnings.includes('failed'));
});

test('missing cases, rounds, altered IDs and evidence from another tenant block acceptance',()=>{
  const rounds=Array.from({length:6},(_,i)=>({...good,round:i+1,automatic:pass,status:pass,differences:0,errors:[]}));
  const tests=cases.map(name=>({name,status:pass,actual:'expected',expected:'expected'}));
  localGate(rounds,tests);
  assert.throws(()=>localGate(rounds,tests.slice(1)),/LOCAL_CASES/);
  assert.throws(()=>localGate(rounds.slice(1),tests),/LOCAL_ROUND/);
  const report={...good,rounds};
  assert.throws(()=>validateRounds({...report,rounds:rounds.slice(0,5)},cfg,good),/ROUND_MISSING/);
  assert.throws(()=>validateRounds({...report,id:uid()},cfg,good),/REPORT_BINDING/);
  assert.throws(()=>validateRounds({...report,tenant:'document-manage'},cfg,good),/REPORT_BINDING/);
  assert.throws(()=>validateRounds(report,cfg,good),/EVIDENCE_MISSING/);
  const file=join(cfg.evidence,readdirSync(cfg.evidence).find(n=>n.endsWith('.event.json')));
  const event=readJson(file);
  event.body.sequence=999;
  writeFileSync(file,JSON.stringify(event));
  assert.throws(()=>history(cfg),/EVIDENCE_CHAIN/);
});
