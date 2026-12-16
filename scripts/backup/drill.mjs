import { join, basename } from 'node:path';
import { cpSync, copyFileSync, writeFileSync, readFileSync, readdirSync, unlinkSync, renameSync, existsSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { check } from '../lib/tenant.mjs';
import { now, uid, makeDir, write } from './archive.mjs';
import { fixture, advance, oracle, appTest } from './fixtures.mjs';
import { sha, schemaVersion } from './snapshot.mjs';
import { openBrowser } from './browser.mjs';
import { isolated, withLock, validateConfig, cleanError, capture, policyHash, revision } from './tasks.mjs';
import { createJob, checkJob, choose } from './jobs.mjs';
import { append, states, history, pass, fail, unknown, waiting, saveReport, localGate, validateRounds, digest, cases } from './evidence.mjs';

const goals=['Phạm vi, đối chứng và phân tách','Đọc lại 100% và kiểm tra mã xác thực','Mất nguồn, dựng lại hai lần',
  'So khớp toàn bộ, thử API, giao diện và khởi động lại','Phát hiện lỗi và lùi mốc an toàn','Diễn tập độc lập và ký duyệt'];
const failure=(code)=>{throw new Error(code);};
function corrupt(path,short=false){
  const buf=readFileSync(path);
  buf[13]^=1;
  writeFileSync(path,short?buf.subarray(0,buf.length-20):buf);
}
const archiveHash=dir=>digest(readdirSync(dir).sort().map(f=>[f,sha(readFileSync(join(dir,f)))]));
const difference=(a,b)=>check(digest(a)===digest(b),'ORACLE_DIFFERENCE');

export async function drill(tenant) {
  const {cfg,base,bundle}=fixture(tenant);
  validateConfig(cfg,tenant);
  const tests=[],runs=[],errors=[],copies=[],controls=new Map(),checks=[[],[],[],[],[],[]];
  const stamp=now(),sourceDigest=policyHash(cfg);
  console.log('Local fixture config:',join(base,'config.json'));
  function result(index,actual,ok=true){
    checks[index-1].push({at:now(),actual,ok});
    if(!ok)errors.push(actual);
  }
  async function test(name,expected,fn,disposition='Loại bản thử'){
    let actual;
    try{actual=await fn()??'OK';}catch(e){actual=cleanError(e);}
    const ok=actual===expected;
    tests.push({name,expected,actual,status:ok?pass:fail,at:now(),disposition:ok?disposition:'Cần điều tra'});
    if(!ok)console.error('FAIL',name,actual);
  }
  const clock=Date.now;
  let browser,loss,incident;
  try{browser=await openBrowser();}catch{result(4,'BROWSER_UNAVAILABLE',false);}
  const saved=new Map();
  const verifyCopy=(copy,opts={})=>isolated(cfg,copy.id,'verify',{...opts,expectedHash:copy.manifestHash});
  const dataDir=copy=>join(cfg.vault,copy.id);
  const clone=copy=>{
    const target=join(cfg.scratch,uid());
    cpSync(dataDir(copy),target,{recursive:true,force:false,errorOnExist:true});
    return target;
  };
  async function exercise(copy,label,started=clock()){
    const expected=controls.get(copy.id);
    let step=2;
    try{
      const verified=checkJob(cfg,copy.id);
      check(verified.info.files===expected.files.length && verified.info.pages>=2 &&
        verified.info.shared===1 && verified.info.legacy===2 && verified.info.extras===0,'SCOPE');
      result(2,copy.id+' · '+verified.info.files+' R2 + '+verified.info.legacy+' D1');
      step=3;
      const {info,output}=checkJob(cfg,copy.id,'restore');
      check(info.probes.before>=9 && info.probes.before===info.probes.during && info.probes.after===info.probes.before,'SOURCE_VISIBLE');
      result(3,copy.id+' · '+info.probes.before+' phép đọc bị chặn trước, trong và sau');
      step=4;
      difference(expected,oracle(output));
      check(browser,'BROWSER_UNAVAILABLE');
      await browser.test(bundle,output,expected);
      const opened=clock();
      appTest(bundle,output,'check');
      appTest(bundle,output,'restart');
      const run={...info,targetId:basename(output),label,startedAt:new Date(started).toISOString(),openedAt:new Date(opened).toISOString(),
        rtoMs:opened-started,ms:clock()-started,status:pass,at:now(),differences:0,api:true,ui:true,restart:true};
      runs.push(run);
      append(cfg,{stage:'restored',info:{...info,ms:run.rtoMs},proof:digest(run)});
      result(4,copy.id+' · 0 sai lệch, API + UI, ghi bền vững');
      return run;
    }catch(e){
      const error=cleanError(e);
      result(step,error,false);
      runs.push({...copy,label,ms:clock()-started,status:fail,error});
      if(step===4)append(cfg,{stage:'failed',round:4,info:{id:copy.id},error});
      throw e;
    }
  }
  try{
    for(let i=1;i<=3;i++){
      try{
        if(i===3)incident=now();
        advance(cfg,i);
        const expected=oracle(cfg.input);
        check(expected.rights.length>=2 && expected.files.length>1000 && expected.versions.length===2 &&
          expected.documents.some(d=>d.deleted_at) && expected.contracts[0].value===9123,'ORACLE_SCOPE');
        const c=withLock(cfg,()=>createJob(cfg));
        check(c.tenant===tenant && c.configHash===sourceDigest,'SCOPE');
        copies.push(c);
        controls.set(c.id,expected);
        saved.set(c.id,archiveHash(dataDir(c)));
        result(1,'Mốc '+i+' · '+digest(expected));
      }catch(e){result(1,cleanError(e),false);}
    }
    const {input}=cfg;
    const frozen=oracle(input);
    for(const copy of copies) {
      try{await exercise(copy,'snapshot');}catch(e){console.error('FAIL snapshot',cleanError(e));}
    }
    const last=copies.at(-1);
    const previous=copies.at(-2);
    if(last){
      // Exercise an individual file independently of encrypted page-level damage.
      for(const [name,expected] of [['missing-object','FILE_MISSING'],['substitute-object','FILE_HASH']]){
        await test(name,expected,()=>{
          const other=join(cfg.scratch,uid()),id=uid();
          cpSync(input,other,{recursive:true,force:false,errorOnExist:true});
          const path=join(other,'uploads','current.pdf');
          if(name==='missing-object')unlinkSync(path);
          else corrupt(path);
          const preflight=JSON.parse(execFileSync(process.execPath,
            ['scripts/preflight.mjs','--file',join(other,'app.db'),'--json'],{encoding:'utf8'}));
          check(!preflight.blocking.length,'PREFLIGHT');
          try{capture({...cfg,input:other},{id});}
          finally{check(!existsSync(join(cfg.vault,id,'manifest.bin')),'PARTIAL_PUBLISHED');}
        },'SQL đạt, loại bộ thiếu hoặc sai nội dung');
      }
      // The final page has just one object. Remove it independently from the
      // multi-file page, and flip one ciphertext byte without changing its length.
      for(const [name,path,kind,expected] of [
        ['missing-file','page-1.bin','remove','PAGE_MISSING'],
        ['same-size','page-0.bin','flip','PAGE_HASH'],
        ['missing-page','page-0.bin','remove','PAGE_MISSING'],
        ['short-sql','database.bin','short','SQL_HASH'],
        ['manifest','manifest.bin','flip','MANIFEST_MAC']
      ])await test(name,expected,()=>{
        const dir=clone(last), file=join(dir,path);
        if(kind==='remove')unlinkSync(file);else corrupt(file,kind==='short');
        verifyCopy(last,{copy:dir});
      });
      const wrong=join(cfg.scratch,'wrong-keys');
      makeDir(wrong);
      write(join(wrong,tenant+'.cipher'),randomBytes(32));
      copyFileSync(join(cfg.keyDir,tenant+'.signature'),join(wrong,tenant+'.signature'));
      await test('wrong-key','KEY_OR_TENANT',()=>{verifyCopy(last,{keyDir:wrong});});
      await test('access','STORE_DENIED',()=>{
        // Use the OS permission model to withhold read permission on the vault.
        verifyCopy(last,{deny:true});
      },'Dừng đọc');
      await test('wrong-tenant','WRONG_ENVIRONMENT',()=>validateConfig(cfg,tenant==='bpnm'?'document-manage':'bpnm'),'Dừng trước I/O');
      await test('mixed-set','PAGE_HASH',()=>{
        const dir=clone(last);
        copyFileSync(join(dataDir(previous),'page-0.bin'),join(dir,'page-0.bin'));
        verifyCopy(last,{copy:dir});
      });
      for(const [name,code] of [['capture-stopped','INTERRUPTED'],['disk-full','ENOSPC']]){
        await test(name,code,()=>{
          const id=uid();
          try{capture(cfg,{id,simulate:()=>failure(code)});}
          finally{check(!existsSync(join(cfg.vault,id,'manifest.bin')),'PARTIAL_PUBLISHED');}
        });
      }
      await test('overlap','JOB_BUSY',()=>withLock(cfg,()=>withLock(cfg,()=>capture(cfg))),'Bị khóa');
      await test('restore-stopped','RESTORE_INTERRUPTED',()=>{
        const before=new Set(readdirSync(cfg.restore));
        try {isolated(cfg,last.id,'restore',{interrupt:true});}
        finally{check(readdirSync(cfg.restore).filter(x=>!before.has(x)).every(x=>!existsSync(join(cfg.restore,x,'verified.json'))),'PARTIAL_PUBLISHED');}
      });
      await test('timeout','TIMEOUT',()=>capture({...cfg,timeoutSeconds:0}));
      await test('target-conflict','UNSAFE_DESTINATION',()=>validateConfig({...cfg,restore:input},tenant),'Dừng trước I/O');
      await test('changed-source','SOURCE_CHANGED',()=>{
        const other=join(cfg.scratch,uid());
        cpSync(input,other,{recursive:true});
        capture({...cfg,input:other},{simulate:()=>write(join(other,'uploads','added.pdf'),'extra')});
      });
      const broken=clone(last);
      corrupt(join(broken,'page-0.bin'));
      const pool=()=>states(history(cfg).events);
      for(const name of ['older-good','older-key','before-deletion','loss-d1','loss-r2','loss-both']){
        await test(name,'RECOVERED',async()=>{
          const started=clock();
          const before=name==='before-deletion'?incident:new Date(started).toISOString();
          const opts=c=>c.id===last.id?(name==='older-good'?{copy:broken}:name==='older-key'?{keyDir:wrong}:{}):{};
          const chosen=choose(pool(),tenant,c=>verifyCopy(c,opts(c)),before);
          const back=name==='older-good'||name==='older-key'||name==='before-deletion';
          check(chosen.selected.id===(back?previous.id:last.id),'WRONG_POINT');
          if(name.startsWith('older-'))check(chosen.rejected.length===1,'NOT_EXCLUDED');
          if(name==='before-deletion')check(!controls.get(previous.id).documents.find(d=>d.document_number==='THU-104').deleted_at,'LOST_RECORD');
          // Hide the affected synthetic resource independently; the recovery
          // child is additionally denied all other source access in every case.
          const hidden=name==='loss-d1'?['app.db']:name==='loss-r2'?['uploads']:name==='loss-both'?['app.db','uploads']:[];
          const moved=[];
          let run;
          try{
            for(const item of hidden){
              const original=join(input,item),quarantine=join(cfg.scratch,uid());
              renameSync(original,quarantine);
              moved.push([quarantine,original]);
              check(!existsSync(original),'SOURCE_VISIBLE');
            }
            run=await exercise(chosen.selected,name,started);
            run.disconnected=hidden.map(s=>s==='uploads'?'R2':'D1');
          }finally{
            for(const [from,to] of moved)renameSync(from,to);
          }
          Object.assign(run,{incidentAt:before,rpoMs:chosen.gapMs,rejected:chosen.rejected});
          if(name==='loss-both')loss=run;
          return 'RECOVERED';
        },name.startsWith('older-')?'Loại bản lỗi, đọc lại bản trước':'Đích thử mới');
      }
      await test('none-left','NO_RECOVERABLE_COPY',()=>choose(pool(),tenant,c=>verifyCopy(c,{keyDir:wrong})),'Cảnh báo, không chuyển đích');
      const binding={...last,rounds:goals.map((_,i)=>({...last,round:i+1}))};
      await test('gate-no-report','ROUND_MISSING',()=>validateRounds({...binding,rounds:binding.rounds.slice(0,5)},cfg,last),'Chặn');
      await test('gate-id','REPORT_BINDING',()=>validateRounds({...binding,id:uid()},cfg,last),'Chặn');
      await test('gate-tenant','REPORT_BINDING',()=>validateRounds({...binding,tenant:tenant==='bpnm'?'document-manage':'bpnm'},cfg,last),'Chặn');
      try {
        difference(frozen,oracle(input));
        for(const c of copies)check(saved.get(c.id)===archiveHash(dataDir(c)),'ARCHIVE_CHANGED');
        result(5,'Nguồn và tất cả bản gốc không đổi');
      } catch(e){ result(5,cleanError(e),false); }
    }
  }finally{await browser?.close();}
  for(const name of cases)if(!tests.some(t=>t.name===name))tests.push({name,status:fail,expected:'RUN',actual:'SKIPPED',disposition:'Chưa chạy'});
  result(5,tests.filter(t=>t.status===pass).length+'/'+cases.length+' ca',tests.every(t=>t.status===pass));
  for(let n=1;n<=4;n++)if(checks[n-1].length< (n<=2?3:4))result(n,'INSUFFICIENT_RUNS',false);
  const basis=copies.at(-1)??{tenant,id:'UNKNOWN',manifestHash:null,schema:schemaVersion,revision:revision(),environment:'local',configHash:sourceDigest};
  const rounds=goals.map((expected,i)=>{
    const list=checks[i],ok=list.length>0 && list.every(c=>c.ok);
    const automatic=i===5?unknown:ok?pass:fail;
    return {...basis,round:i+1,at:now(),operator:'backup:drill',reviewer:null,automatic,
      status:i===0&&ok?waiting:automatic,expected,actual:list.map(e=>e.actual).join(' · ')||unknown,
      differences:i===5?null:list.filter(c=>!c.ok).length,errors:list.filter(c=>!c.ok).map(c=>c.actual),
      evidence:digest({round:i+1,checks:list,...(i===4?{tests}:{}),...(i===3?{runs}:{})})};
  });
  const report={...basis,at:now(),startedAt:stamp,rounds,checks,tests,runs,loss,errors,approved:false,cutover:false};
  const file=saveReport(cfg,report);
  console.log(JSON.stringify({tenant,file,rounds:rounds.map(r=>r.status),cases:tests.length,errors,ms:loss?.rtoMs},null,2));
  localGate(rounds,tests);
  return report;
}
