import { createHmac, createPublicKey, verify } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { check } from '../lib/tenant.mjs';
import { now,uid,readJson,write,keyring,validId } from './archive.mjs';
import { sha,schemaVersion } from './snapshot.mjs';
import { policyHash,revision } from './tasks.mjs';

export const pass='ĐẠT',fail='KHÔNG ĐẠT',unknown='CHƯA KIỂM CHỨNG',waiting='CHỜ DUYỆT';
export const cases=['missing-object','substitute-object','missing-file','same-size','missing-page','short-sql','manifest','wrong-key','access','wrong-tenant',
  'mixed-set','capture-stopped','restore-stopped','disk-full','overlap','changed-source','older-good','older-key',
  'before-deletion','loss-d1','loss-r2','loss-both','none-left','gate-no-report','gate-id','gate-tenant','timeout','target-conflict'];
export const digest=value=>sha(JSON.stringify(value));
const hour=3600000;
function publicKey(pem) {
  check(typeof pem==='string' && pem.startsWith('-----BEGIN PUBLIC KEY-----'),'SIGNATURE_REQUIRED');
  const key=createPublicKey(pem);
  check(key.asymmetricKeyType==='ed25519','SIGNATURE_REQUIRED');
  return key;
}
export function localGate(rounds,tests){
  check(rounds.length>=5 && rounds.slice(0,5).every((r,i)=>r.round===i+1 && r.automatic===pass),'LOCAL_ROUND');
  check(Array.isArray(tests) && tests.length===cases.length && cases.every(name=>tests.filter(t=>t.name===name &&
    t.status===pass && t.actual && t.actual===t.expected && t.actual!=='SKIPPED').length===1),'LOCAL_CASES');
}
export function validateRounds(report,cfg,info) {
  check(report.tenant===cfg.tenant && report.id===info.id && report.manifestHash===info.manifestHash,'REPORT_BINDING');
  check(report.rounds?.length===6,'ROUND_MISSING');
  for(const [i,r] of report.rounds.entries()){
    check(r.round===i+1 && r.status===pass && r.automatic===pass && r.differences===0 && r.errors?.length===0,'ROUND_MISSING');
    for (const k of ['id','tenant','dataAt','manifestHash','revision','environment','schema','configHash','keyId']) {
      check(r[k] && r[k]===info[k] && r[k]===report[k],'ROUND_BINDING');
    }
    check(r.operator && r.reviewer && r.expected && r.actual && r.evidence && Number.isFinite(Date.parse(r.at)),'EVIDENCE_MISSING');
  }
}
// A new archive requires its own isolated application probe. A machine receipt
// can establish round 4 only. It cannot approve a process or a cutover.
export function verifyProbe(cfg,copy,receipt,dir) {
  const {signature,...body}=receipt;
  check(cfg.environment==='protected' && copy.state==='verified' && copy.rebuiltAt,'NO_REBUILD');
  for(const key of ['id','tenant','dataAt','schema','manifestHash','revision','configHash','keyId','environment','targetId']){
    check(body[key] && body[key]===copy[key],'PROBE_BINDING');
  }
  check(body.revision===revision() && body.configHash===policyHash(cfg) && body.environment==='protected','REVIEW_REQUIRED');
  check(body.outcome===pass && body.differences===0 && body.rtoMs>0 && Number.isFinite(body.rtoMs)
    && Date.parse(body.at)>=Date.parse(copy.rebuiltAt) && Date.parse(body.at)<=Date.now(),'PROBE_FAILED');
  for(const k of ['integrity','preflight','allRows','allFiles','versions','auth','denied','api','browser','restart','isolated']){
    check(body.checks?.[k]===true,'PROBE_INCOMPLETE');
  }
  check(/^[a-f0-9]{64}$/.test(body.evidence) && sha(readFileSync(join(dir,body.evidence+'.json')))===body.evidence,'EVIDENCE_HASH');
  check(signature && cfg.probePublicKey && verify(null,Buffer.from(JSON.stringify(body)),publicKey(cfg.probePublicKey),Buffer.from(signature,'base64')),'SIGNATURE_REQUIRED');
  return body;
}

export function acceptance(report,cfg,info,roster,approvalDir) {
  validateRounds(report,cfg,info);
  check(cfg.environment==='protected' && report.environment==='protected' && report.revision===revision() &&
    report.configHash===policyHash(cfg) && report.schema===schemaVersion && report.keyId===keyring(cfg.keyDir,cfg.tenant).keyId,'REVIEW_REQUIRED');
  localGate(report.rounds,report.tests);
  const review=report.independent;
  check(review && review.tenant===cfg.tenant && review.staging?.length===2 && review.staging.every(s=>s.environment==='staging'
    && s.synthetic===true && s.tenant===cfg.tenant && s.result===pass && s.target && s.id && s.dataAt && s.revision===report.revision
    && s.manifestHash && s.evidence && s.rtoMs>0 && s.rpoMs>=0) &&
    ['id','target','dataAt','manifestHash'].every(k=>review.staging[0][k]!==review.staging[1][k]) &&
    review.staging.some(s=>s.rejectedNewest===true) && review.firstProtectedCopy===info.id,'INDEPENDENT_DRILL');
  check(report.operator && report.author && report.author!==report.operator && report.rounds[5].operator===report.operator,'INDEPENDENCE');
  for(const s of review.staging){
    validId(s.id);
    validId(s.target);
    check(s.id!==info.id && ![cfg.source.uuid,info.targetId].includes(s.target) &&
      /^[a-f0-9]{64}$/.test(s.manifestHash) && s.manifestHash!==info.manifestHash && s.schema===report.schema &&
      s.operator===report.operator && s.differences===0,'INDEPENDENT_DRILL');
  }
  check([review.rpoLimitMs,review.rtoLimitMs].every(v=>Number.isFinite(v)&&v>0),'TARGETS_REQUIRED');
  for(const item of [...review.staging,review]){
    check(Number.isFinite(item.rtoMs) && item.rtoMs>0 && item.rtoMs<=review.rtoLimitMs &&
      Number.isFinite(item.rpoMs) && item.rpoMs>=0 && item.rpoMs<=review.rpoLimitMs,'OBJECTIVE_MISSED');
    check(Date.parse(item.incidentAt)-Date.parse(item.dataAt)===item.rpoMs &&
      Date.parse(item.startedAt)>=Date.parse(item.incidentAt) && Date.parse(item.openedAt)<=Date.parse(review.at) &&
      Date.parse(item.openedAt)-Date.parse(item.startedAt)===item.rtoMs,'MEASUREMENT_MISMATCH');
  }
  check(review.dataAt===info.dataAt && Date.parse(review.at)<=Date.now() && Date.now()-Date.parse(review.at)<=cfg.drillDays*24*hour,'OVERDUE');
  for (const r of [...report.rounds,...review.staging]){
    check(/^[a-f0-9]{64}$/.test(r.evidence) && sha(readFileSync(join(approvalDir,r.evidence+'.json')))===r.evidence,'EVIDENCE_HASH');
  }
  const {signatures,...body}=report;
  check(roster?.tenant===cfg.tenant && digest(roster)===cfg.rosterHash,'UNTRUSTED_ROSTER');
  const people=new Set([report.author]), keys=new Set([publicKey(cfg.probePublicKey).export({format:'der',type:'spki'}).toString('hex')]);
  for (const role of ['technical','operator','business','owner']){
    const member=roster[role];
    const key=publicKey(member?.publicKey), code=key.export({format:'der',type:'spki'}).toString('hex');
    check(member?.id && !people.has(member.id) && !keys.has(code) &&
      (role!=='operator'||member.id===report.operator) && (role!=='technical'||member.id===report.rounds[0].reviewer),'INDEPENDENCE');
    people.add(member.id); keys.add(code);
    check(signatures?.[role] && verify(null,Buffer.from(JSON.stringify(body)),key,Buffer.from(signatures[role],'base64')),'SIGNATURE_REQUIRED');
  }
  return {reviewedAt:review.at,approved:true,cutover:false};
}

function signed(cfg,body){
  const key=readFileSync(join(cfg.keyDir,cfg.tenant+'.evidence'));
  check(key.length===32,'EVIDENCE_KEY');
  return createHmac('sha256',key).update(JSON.stringify(body)).digest('hex');
}
export function history(cfg) {
  const events=[];
  let previous='genesis';
  for(const file of readdirSync(cfg.evidence).filter(f=>f.endsWith('.event.json')).sort()){
    const {body,mac}=readJson(join(cfg.evidence,file));
    check(body.previous===previous && body.sequence===events.length+1 && signed(cfg,body)===mac && body.tenant===cfg.tenant,'EVIDENCE_CHAIN');
    events.push(body);
    previous=mac;
  }
  return {events,previous};
}
export function states(events) {
  const copies=new Map();
  for(const event of events){
    if (!event.info?.id)continue;
    const {id}=event.info;
    const old=copies.get(id)??{};
    const copy={...old,...event.info,last:event.at};
    if(event.stage==='started')copy.state='started';
    if(event.stage==='created')copy.state='created';
    if(event.stage==='rebuilt')copy.rebuiltAt=event.at;
    if(event.stage==='verified'){
      copy.verifiedAt=event.at;
      if(copy.state!=='restored')copy.state='verified';
    }
    if(event.stage==='restored') {copy.restoredAt=event.at;copy.state='restored';}
    if(event.stage==='failed' || old.state==='excluded') {
      copy.state='excluded';copy.error=old.error||event.error;
    }
    if(event.stage==='retired')copy.state='retired';
    copies.set(id,copy);
  }
  return [...copies.values()].sort((a,b)=>(b.dataAt||b.last).localeCompare(a.dataAt||a.last));
}
export function status(cfg,events,at=Date.now()){
  const copies=states(events).filter(r=>r.state!=='retired');
  const last=events.findLast(e=>e.stage==='started');
  const latestGood=copies.find(c=>c.state==='restored');
  const decision=events.findLast(e=>['accepted','review-failed','failed'].includes(e.stage) ||
    (e.stage==='report' && e.rounds.includes(fail)));
  const approved=decision?.stage==='accepted' && decision.configHash===policyHash(cfg) && decision.revision===revision() ? decision : null;
  const independent=events.findLast(e=>e.stage==='accepted')?.reviewedAt??null;
  const warnings=[];
  if(!last || at-Date.parse(last.at)>cfg.intervalHours*hour)warnings.push('schedule');
  if(!latestGood || at-Date.parse(latestGood.dataAt)>cfg.maxAgeHours*hour)warnings.push('old');
  if(!approved || !independent || at-Date.parse(independent)>cfg.drillDays*24*hour)warnings.push('drill');
  if(copies[0]?.state==='excluded' || copies.find(c=>c.id===last?.info.id)?.state==='excluded' ||
    decision?.stage==='failed' || decision?.stage==='review-failed' ||
    copies.some(c=>['started','created','verified'].includes(c.state) && at-Date.parse(c.createdAt??c.last)>cfg.timeoutSeconds*1000))
    warnings.push('failed');
  const report=events.findLast(e=>e.rounds);
  const rounds=report && report.configHash===policyHash(cfg) && report.revision===revision() ? [...report.rounds] : Array(6).fill(unknown);
  if(warnings.includes('drill') && rounds[5]===pass)rounds[5]=waiting;
  if(decision?.stage==='failed')rounds[decision.round?decision.round-1:1]=fail;
  return {tenant:cfg.tenant,generatedAt:now(),lastRun:last?.at??null,reviewedAt:independent,rounds,
    approved:!!approved && !warnings.includes('drill') && !warnings.includes('failed'),maxAgeHours:cfg.maxAgeHours,
    drillDays:cfg.drillDays,intervalHours:cfg.intervalHours,warnings,copies};
}
export function append(cfg,event){
  const {events,previous}=history(cfg);
  const body={tenant:cfg.tenant,sequence:events.length+1,at:now(),previous,...event};
  const name=String(body.sequence).padStart(10,'0')+'.event.json';
  write(join(cfg.evidence,name),JSON.stringify({body,mac:signed(cfg,body)}));
  const view=status(cfg,[...events,body]);
  const temp=join(cfg.status,uid()+'.tmp');
  write(temp,JSON.stringify(view));
  renameSync(temp,join(cfg.status,'latest.json'));
  return view;
}
export function retention(copies,keep){
  check(Number.isInteger(keep)&&keep>=1,'BAD_POLICY');
  return copies.filter(c=>c.state==='restored').slice(keep).map(c=>c.id);
}

export function saveReport(cfg,report){
  const stem=uid(),file=join(cfg.evidence,stem);
  const json=JSON.stringify(report,null,2)+'\n';
  for(const [i,r] of report.rounds.entries()){
    const bytes=JSON.stringify({round:i+1,checks:report.checks[i],...(i===4?{tests:report.tests}:{}),...(i===3?{runs:report.runs}:{})});
    check(sha(bytes)===r.evidence,'EVIDENCE_HASH');
    const evidence=join(cfg.evidence,r.evidence+'.json');
    if(!existsSync(evidence))write(evidence,bytes);
    check(sha(readFileSync(evidence))===r.evidence,'EVIDENCE_HASH');
  }
  const md=['# Diễn tập '+cfg.tenant,'','Môi trường **'+report.environment+'** · '+report.at,
    '','Bản '+report.id+' · dữ liệu đến '+report.dataAt+' · '+report.schema,
    '','Git '+report.revision+' · manifest '+report.manifestHash,
    '','Đã thử với dữ liệu giả, chưa kiểm chứng bản sao thật. Chưa cho phép chuyển lưu lượng.',
    '','| Vòng | Tự động | Kết luận | Kỳ vọng | Kết quả | Bằng chứng |','|---|---|---|---|---|---|',
    ...report.rounds.map(r=>'| '+[r.round,r.automatic,r.status,r.expected,r.differences===null?unknown:r.differences+' sai lệch','[JSON · vòng '+r.round+']('+r.evidence+'.json)'].join(' | ')+' |'),
    '','[Toàn bộ biên bản JSON]('+stem+'.json) · Tác vụ backup:drill · Người rà soát chưa xác định.',
    '','Mã khóa '+report.keyId+' · SHA-256 cấu hình và công cụ '+report.configHash,
    '','## Mất đồng thời hai nguồn','',report.loss?[
      'Bản '+report.loss.id+' · '+report.loss.dataAt+' UTC · '+report.loss.records+' hồ sơ · '+report.loss.files+' tệp R2 · '+report.loss.legacy+' tệp D1 cũ.',
      'Khoảng lùi '+report.loss.rpoMs+' ms. Từ khi bắt đầu đến khi mở hồ sơ và tệp qua ứng dụng '+report.loss.rtoMs+' ms.',
      'Đã đối chiếu '+report.loss.tables+' bảng, '+report.loss.pages+' trang, '+report.loss.shared+' tệp dùng chung. Có '+report.loss.unreferenced+' tệp không tham chiếu được giữ nguyên và '+report.loss.withoutPriorHash+' tệp thiếu hash trước lần sao lưu.',
      'Mục tiêu RPO/RTO và xác nhận độc lập đang chờ duyệt.'].join(' '):'Chưa xác định.',
    '','## Thử chủ động gây lỗi trên bản dùng một lần','','| Ca | Kỳ vọng | Thực tế | Phép thử | Bản thử |','|---|---|---|---|---|',
    ...report.tests.map(t=>'| '+[t.name,t.expected,t.actual,t.status,t.disposition].join(' | ')+' |'),
    '','## Các lần đọc lại và khôi phục','','| Ca | Bản | Mốc UTC | Sự cố UTC | Khoảng lùi (ms) | Đến lúc mở (ms) | Kết quả |','|---|---|---|---|---|---|---|',
    ...report.runs.map(t=>'| '+[t.label,t.id,t.dataAt,t.incidentAt??'—',t.rpoMs??'—',t.rtoMs??'—',t.status].join(' | ')+' |'),
    '','Khi lùi mốc, giữ và đối soát riêng mọi phát sinh trong khoảng từ mốc bản chọn đến sự cố, kể cả lần xóa nhầm. Không chuyển lưu lượng.',''].join('\n');
  write(file+'.json',json);write(file+'.md',md);
  append(cfg,{stage:'report',revision:report.revision,configHash:report.configHash,rounds:report.rounds.map(r=>r.status),reportHash:sha(json),markdownHash:sha(md)});
  return file;
}
