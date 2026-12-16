import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { getDatabase, type SqlDatabase } from '../db/database.ts';
import { getAuthUser } from './auth.ts';
import { archiveKeyId, BackupFailure, controlKey, digest, initial, isReady, mac, need, preparePart, secret,
  type DriveEnv, type Run } from '../utils/driveParts.ts';

import { sourceVersion, type SourceRun } from '../utils/driveRelease.ts';
import {applyDelta,emptyStats,prepareIncrement,type Stats,type Point,type Delta} from '../utils/driveIncremental.ts';
import {drill,enqueue,machineRequest,recordFailure,validateDrill,verificationKey,verificationView,
  type Verification,type VerificationTask} from '../utils/driveVerification.ts';
import {historyKinds,logBackup,logInterrupted,logManual,preserveHistory,readHistory,
  type HistoryIndex} from '../utils/driveHistory.ts';

const periods=['hourly','daily','weekly'] as const;
const preferences=z.object({
  includeSource:z.boolean().optional(), revision:z.string().max(36), folderUrl:z.string().trim().max(500), enabled:z.boolean(),
  frequency:z.enum(periods),time:z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),weekday:z.number().int().min(0).max(6)
}).strict();
export type DrivePreferences=z.infer<typeof preferences>;
type Success={id:string; started:number; completed:number; count:number; bytes:number; records:number; folderId:string;
  point?:Point;stats?:Stats;unchanged?:boolean;checkedAt?:number;full?:boolean;
  drill?:{verifiedAt:number;warnings:number;automatic?:boolean}};
export type State=DrivePreferences & {changed:number; editor:string; manual:boolean; lastSlot?:number; heartbeat?:number;
  history?:HistoryIndex;
  verification?:Verification;
  error?:string; failedAt?:number; job?:Run; last?:Success; v3?:boolean;forceFull?:boolean;
  sourcePending?:boolean; lastSource?:(SourceRun & {folderId:string;id:string;completed:number;keyId:string});
  sourceError?:string; sourceFailedAt?:number; failedRevision?:string; lastStep?:number;
  sourceHistory?:NonNullable<State['lastSource']>[]};
type Current={db:SqlDatabase;key:string;old:string|null;state:State;rows?:Delta['rows']};

export function driveFolderId(raw:string){
  if(!raw)return '';
  try{
    const url=new URL(raw);
    const match=url.pathname.match(/^\/drive\/(?:u\/\d+\/)?folders\/([a-zA-Z0-9_-]{10,128})\/?$/);
    if(url.origin==='https://drive.google.com' && !url.username && !url.password && match && !url.hash &&
      [...url.searchParams.keys()].every(k=>k==='usp'))return match[1];
  }catch{ /* Invalid URLs never reach the scheduler. */ }
  throw new BackupFailure('BAD_FOLDER');
}

// Return the latest due slot. All schedules use Asia/Ho_Chi_Minh (UTC+7).
export function dueSlot(plan:DrivePreferences,now:number){
  const [hour,minute]=plan.time.split(':').map(Number);
  const date=new Date(now+7*3600000);
  const period=plan.frequency==='weekly'?7*86400000:plan.frequency==='daily'?86400000:3600000;
  if(plan.frequency==='weekly')date.setUTCDate(date.getUTCDate()-(date.getUTCDay()-plan.weekday+7)%7);
  if(plan.frequency!=='hourly')date.setUTCHours(hour);
  date.setUTCMinutes(minute,0,0);
  const slot=date.getTime()-7*3600000;
  return slot>now?slot-period:slot;
}

async function current(env:DriveEnv):Promise<Current>{
  const db=await getDatabase(env);
  const key=controlKey(env.ANDROID_TENANT??'local');
  const old=(await db.prepare('SELECT value FROM meta WHERE key=?').bind(key).first<{value:string}>())?.value??null;
  const state:State=old?JSON.parse(old):{revision:'',folderUrl:'',enabled:false,frequency:'daily',time:'02:00',
    weekday:1,changed:0,editor:'',manual:false};
  return {db,key,old,state};
}
async function commit({db,key,old,state,rows}:Current){
  const raw=JSON.stringify(state);
  if(old!==null && rows?.length){
    // Persist opaque handles, history entries and receipts atomically with the job.
    // Both statements compare the prior checkpoint. A losing concurrent
    // request cannot create references or advance a newer job.
    const [,changed]=await db.batch([
      db.prepare("INSERT INTO meta(key,value) SELECT json_extract(j.value,'$.key'),json_extract(j.value,'$.value') "+
        "FROM json_each(?) AS j WHERE EXISTS(SELECT 1 FROM meta WHERE key=? AND value=?) "+
        "ON CONFLICT(key) DO UPDATE SET value=excluded.value WHERE meta.value<>excluded.value")
        .bind(JSON.stringify(rows),key,old),
      db.prepare('UPDATE meta SET value=? WHERE key=? AND value=? RETURNING key').bind(raw,key,old)
    ]);
    need(changed.results.length===1,'PLAN_CONFLICT');
    return;
  }
  const result=old===null?
    await db.prepare('INSERT OR IGNORE INTO meta(key,value) VALUES (?,?) RETURNING key').bind(key,raw).first():
    await db.prepare('UPDATE meta SET value=? WHERE key=? AND value=? RETURNING key').bind(raw,key,old).first();
  need(result,'PLAN_CONFLICT');
}
const pendingId=(s:State)=>s.job?.id || (s.manual?'queue':s.sourcePending?'source':'');
type SignalState=Pick<State,'folderUrl'|'heartbeat'|'job'|'lastStep'|'error'|'sourceError'|'verification'>;
// Only a signed "ready" after a successful folder check is a heartbeat.
// Saving a plan, polling, or copying an older release is not a connection test.
export function driveWarning(s:SignalState,now=Date.now(),configured=true){
  if(!configured)return 'NOT_CONFIGURED';
  if(!s.folderUrl)return 'NO_FOLDER';
  for(const error of [s.error,s.sourceError]){
    if(error && ['DRIVE_ACCESS','DRIVE_WRITE','DRIVE_READBACK'].includes(error))return error;
  }
  if(!s.heartbeat)return 'WAITING_FOR_SIGNAL';
  if(now-s.heartbeat>=20*60000)return 'NO_SIGNAL';
  if(now-s.heartbeat>=10*60000)return 'SIGNAL_DELAYED';
  if(s.job && now-(s.lastStep??s.job.started)>=20*60000)return 'NO_PROGRESS';
  if(s.error || s.sourceError)return s.error || s.sourceError;
  if(s.verification?.issue)return 'VERIFY_FAILED';
  if(s.verification?.waitingSince && now-s.verification.waitingSince>=24*3600000)return 'VERIFY_DELAYED';
  return undefined;
}

// Returned only to admins through the existing notification feed. Never persist
// duplicate alerts, folder IDs or any signed URL in notification history.
export async function driveNotification(env:DriveEnv){
  if(!env || !isReady(env))return 'NOT_CONFIGURED';
  const {state}=await current(env);
  return driveWarning(state);
}

function archived(s:State,folder:string){
  const version=sourceVersion();
  return [s.lastSource,...(s.sourceHistory??[])].find(item=>item && item.folderId===folder &&
    item.revision===version?.revision);
}
function view(state:State,env:DriveEnv){
  const {revision,folderUrl,enabled,frequency,time,weekday,heartbeat,error,failedAt,job,manual,last}=state;
  return {revision,folderUrl,enabled,frequency,time,weekday,heartbeat,error,failedAt,manual,
    verification:verificationView(state.verification),
    historyCounts:state.history?.total,
    incremental:state.v3===true,last:last?{...last,point:undefined,manifest:last.point?.manifest}:undefined,
    tenant:env.ANDROID_TENANT,configured:isReady(env),changed:state.changed,
    includeSource:state.includeSource!==false,sourceVersion:sourceVersion()?.revision,
    lastSource:archived(state,driveFolderId(folderUrl))??state.lastSource,sourcePending:!!state.sourcePending,sourceError:state.sourceError,
    sourceFailedAt:state.sourceFailedAt,warning:driveWarning(state,Date.now(),isReady(env)),
    running:job?{id:job.id,started:job.started,parts:job.index,source:!!job.source,files:job.pos.count,
      bytes:job.pos.bytes,phase:job.pos.phase,stats:job.incremental?.stats}:null};
}
export type DriveView=ReturnType<typeof view>;
const configRequest=z.discriminatedUnion('action',[
  z.object({action:z.literal('verify'),proof:drill,revision:z.string().max(36)}).strict(),
  z.object({action:z.literal('save'),plan:preferences,cancel:z.string().max(36).optional()}).strict(),
  z.object({action:z.literal('source'),revision:z.string().max(36)}).strict(),
  z.object({action:z.literal('full'),revision:z.string().max(36)}).strict(),
  z.object({action:z.literal('queue'),revision:z.string().max(36)}).strict()
]);

// Mounted inside adminRouter, after requireAdmin. Never include secrets, cursors
// or a link to an individual backup object in the browser response.
export const driveAdmin=new Hono();
// Only the SGII administrator may ask the paired PC to open one of its two
// fixed tools. No filenames, executable paths or backup content cross the API.
const recoveryRequest=z.object({source:z.enum(['disk','drive'])}).strict();
driveAdmin.post('/local-recovery',async c=>{
  c.header('Cache-Control','private, no-store');
  const env=(c.env??{}) as DriveEnv;
  const origin='https://document-manage.tungcv.vn';
  if(env.ANDROID_TENANT!=='document-manage' || new URL(c.req.url).origin!==origin)
    return c.json({code:'UNAVAILABLE'},404);
  if(c.req.header('Origin')!==origin || c.req.header('Content-Type')?.split(';')[0].trim()!=='application/json')
    return c.json({code:'INVALID_ORIGIN'},403);
  const input=recoveryRequest.safeParse(await c.req.json().catch(()=>null));
  if(!input.success)return c.json({code:'BAD_INPUT'},400);
  if(!isReady(env))return c.json({code:'NOT_CONFIGURED'},503);
  const {source}=input.data;
  const expires=Date.now()+90_000;
  const nonce=crypto.randomUUID();
  const proof=await mac(env.DRIVE_MANIFEST_KEY,
    ['sgii-local-open-v1',env.ANDROID_TENANT,source,expires,nonce].join('/'));
  return c.json({source,expires,nonce,proof});
});
const historyQuery=z.object({kind:z.enum(historyKinds),before:z.string().regex(/^[1-9]\d{0,14}$/).optional()}).strict();
driveAdmin.get('/history',async c=>{
  const query=historyQuery.safeParse(c.req.query());
  c.header('Cache-Control','no-store');
  if(!query.success)return c.json({code:'BAD_INPUT'},400);
  const env=(c.env??{}) as DriveEnv;
  try{
    const {db,state}=await current(env);
    const {kind,before}=query.data;
    return c.json(await readHistory(db,env.ANDROID_TENANT??'local',state,kind,before?Number(before):undefined));
  }catch{return c.json({code:'HISTORY_UNAVAILABLE'},503);}
});
driveAdmin.get('/',async c=>{
  const env=(c.env??{}) as DriveEnv;
  return c.json(view((await current(env)).state,env),200,{'Cache-Control':'no-store'});
});
driveAdmin.post('/',async c=>{
  const env=(c.env??{}) as DriveEnv;
  const input=configRequest.safeParse(await c.req.json().catch(()=>null));
  if(!input.success)return c.json({code:'BAD_INPUT'},400);
  const data=input.data, record=await current(env), s=record.state;
  try{
    need(s.revision===(data.action==='save'?data.plan.revision:data.revision),'PLAN_CONFLICT');
    if(data.action==='verify'){
      const proof=data.proof,last=s.last;
      need(isReady(env) && last?.point && last.folderId===driveFolderId(s.folderUrl) &&
        last.point.keyId===await archiveKeyId(env) &&
        proof.verifiedAt>(last.drill?.verifiedAt??0),'PROOF_INVALID');
      await validateDrill(env,proof,{id:last.id,manifest:last.point.manifest,records:last.records,files:last.count},last.started);
      logManual(record,env.ANDROID_TENANT,proof.verifiedAt,proof.warnings);
      last.drill={verifiedAt:proof.verifiedAt,warnings:proof.warnings};
    }else if(data.action!=='save'){
      need(isReady(env) && !!driveFolderId(s.folderUrl),'NOT_CONFIGURED');
      need(!pendingId(s),'JOB_BUSY');
      if(data.action==='source'){
        need(sourceVersion() && env.ASSETS && !s.sourcePending,'SOURCE_UNAVAILABLE');
        s.sourcePending=true;
      }else{
        if(data.action==='full')need(s.v3,'AGENT_UPDATE');
        s.manual=true;s.forceFull=data.action==='full';
      }
    }else{
      const plan=data.plan;
      const folderId=driveFolderId(plan.folderUrl);
      need(!plan.enabled || (isReady(env) && !!folderId),'NOT_CONFIGURED');
      const url=folderId?'https://drive.google.com/drive/folders/'+folderId:'';
      // Do not let a stale form discard the active or queued backup.
      need((data.cancel??'')===pendingId(s),'JOB_BUSY');
      const sameFolder=url===s.folderUrl;
      if(pendingId(s))logInterrupted(record,env.ANDROID_TENANT??'local',Date.now());
      if(!sameFolder && s.verification?.issued)preserveHistory(record,env.ANDROID_TENANT??'local');
      const sameSchedule=sameFolder && plan.enabled===s.enabled && plan.frequency===s.frequency &&
        plan.time===s.time && plan.weekday===s.weekday;
      // A source-only edit must not move the start of the next data slot.
      record.state={...plan,includeSource:plan.includeSource??s.includeSource,folderUrl:url,
        revision:crypto.randomUUID(),editor:getAuthUser(c)!.id,changed:sameSchedule?s.changed:Date.now(),
        manual:false,last:s.last,lastSource:s.lastSource,sourceHistory:s.sourceHistory,history:s.history,
        ...(sameFolder?{verification:s.verification,heartbeat:s.heartbeat,v3:s.v3,error:s.error,failedAt:s.failedAt,lastSlot:s.lastSlot,
          ...(plan.includeSource===false?{}:{sourceError:s.sourceError,sourceFailedAt:s.sourceFailedAt,failedRevision:s.failedRevision})}:{})};
    }
    await commit(record);
    return c.json(view(record.state,env),200,{'Cache-Control':'no-store'});
  }catch(e){
    if(e instanceof BackupFailure)return c.json({code:e.message},e.message==='BAD_FOLDER'?400:409);
    throw e;
  }
});

// A separate signed channel for the offline verifier. It cannot change
// schedules, start a backup, export private data or impersonate an admin.
export async function driveVerifier(c:Context){
  c.header('Cache-Control','no-store');
  if(!c.req.header('X-Drive-Verification'))return c.json({code:'AUTH_REQUIRED'},401);
  const env=(c.env??{}) as DriveEnv;
  const denied=()=>c.json({code:'VERIFIER_UNAVAILABLE'},403);
  if(!isReady(env))return denied();
  try{
    const a=await machineRequest(c,env);
    if(!a)return denied();
    const record=await current(env),s=record.state,last=s.last,now=Date.now();
    need(s.v3 && last?.point && last.folderId===driveFolderId(s.folderUrl),'NO_POINT');
    if(a.action==='inspect' || a.action==='activate'){
      need(last.point.keyId===a.keyId,'KEY_CHANGED');
      if(a.action==='activate'){
        need(a.id===last.id && a.manifest===last.point.manifest,'POINT_CHANGED');
        if(!s.verification){
          s.verification={epoch:crypto.randomUUID(),registered:now,issued:0,handled:0,failed:0,attempt:0};
          await commit(record);
        }
      }
      return c.json({id:last.id,manifest:last.point.manifest,active:!!s.verification});
    }
    const v=s.verification;
    need(v,'NOT_PAIRED');
    // Do not compete with a running upload for its progress checkpoint.
    if(s.job){
      need(a.action==='poll','JOB_BUSY');
      return c.json({task:null,pending:v.issued-v.handled});
    }
    if(v.handled===v.issued || (v.retryAt && now<v.retryAt)){
      need(a.action==='poll','STALE_CHECK');
      return c.json({task:null,retryAt:v.retryAt,pending:v.issued-v.handled});
    }
    const fetchTask=async(n:number)=>{
      const key=verificationKey(env.ANDROID_TENANT,v,n);
      const row=await record.db.prepare('SELECT value FROM meta WHERE key=?').bind(key).first<{value:string}>();
      need(row,'MISSING_CHECK');
      return {key,task:JSON.parse(row.value) as VerificationTask};
    };
    const {key,task}=await fetchTask(v.handled+1);
    if(a.action==='poll')return c.json({task:{...task,attempt:v.attempt},pending:v.issued-v.handled});
    need(a.run===task.run && a.attempt===v.attempt,'STALE_CHECK');
    if(a.action==='failure'){
      if(!recordFailure(v,a.code,now)){
        await commit(record);
        return c.json({ok:true,retryAt:v.retryAt});
      }
    }else{
      const p=a.proof;
      need(task.keyId===a.keyId && p.targetId!==v.last?.targetId,'PROOF_INVALID');
      await validateDrill(env,p,task,task.checkedAt);
      v.last={at:p.verifiedAt,warnings:p.warnings,id:task.id,checkedAt:task.checkedAt,targetId:p.targetId};
      delete v.issue;
      // A PC can be several backups behind. Never mark a later run verified,
      // even when both checks refer to the same unchanged manifest.
      if(v.handled+1===v.issued && last.id===task.id && last.point.manifest===task.manifest &&
        last.checkedAt===task.checkedAt && p.verifiedAt>(last.drill?.verifiedAt??0)){
        last.drill={verifiedAt:p.verifiedAt,warnings:p.warnings,automatic:true};
      }
    }
    // Atomically convert the pending entry into a receipt, and advance FIFO.
    record.rows=[{key,value:JSON.stringify({run:task.run,checkedAt:task.checkedAt,
      ...(a.action==='receipt'?{proof:a.proof}:{id:task.id,error:a.code,failedAt:now})})}];
    v.handled++;v.attempt=0;delete v.retryAt;
    v.waitingSince=v.handled<v.issued?(await fetchTask(v.handled+1)).task.checkedAt:undefined;
    await commit(record);
    return c.json({ok:true});
  }catch(e){
    return e instanceof BackupFailure?c.json({code:e.message},409):c.json({code:'VERIFIER_UNAVAILABLE'},503);
  }
}

const requestSchema=z.object({
  action:z.enum(['poll','ready','step','ack','failure']),tenant:z.enum(['document-manage','bpnm']),
  advance:z.boolean().optional(),time:z.number().int(),nonce:z.uuid(),revision:z.string().max(36).optional(),id:z.uuid().optional(),
  index:z.number().int().min(0).optional(),hash:z.string().regex(/^[a-f0-9]{64}$/).optional(),
  v3:z.boolean().optional(),
  error:z.enum(['DRIVE_ACCESS','DRIVE_WRITE','DRIVE_READBACK','AGENT_INTERRUPTED','DRIVE_BLOCK_MISSING','DRIVE_LIMIT']).optional()
}).strict();

const jobInfo=(job?:Run)=>job?{id:job.id,index:job.index,pending:job.pending?.hash,final:job.pending?.final,
  incremental:job.incremental?true:undefined,checks:job.pending?.delta?.checks,
  onlyCheck:job.pending?.delta?.onlyCheck,reuseId:job.pending?.delta?.reuseId}:null;
function markFailed(record:Current,tenant:string,error:string){
  const s=record.state;
  logInterrupted(record,tenant,Date.now(),error);
  if(s.job?.source){
    s.sourceError=error;s.sourceFailedAt=Date.now();s.failedRevision=s.job.source.revision;s.sourcePending=false;
  }else{
    s.error=error;s.failedAt=Date.now();s.manual=false;s.sourcePending=false;
    if(s.job)s.lastSlot=dueSlot(s,s.failedAt);
  }
  delete s.job;delete s.lastStep;
}

// Dedicated machine identity. No cookies, admin tokens, source credentials,
// arbitrary queries/paths or user-controlled destinations accepted here.
export async function driveAgent(c:Context){
  c.header('Cache-Control','no-store');
  const env=(c.env??{}) as DriveEnv;
  if(!c.req.header('X-Drive-Signature'))return c.json({code:'AUTH_REQUIRED'},401);
  const denied=()=>c.json({code:'DRIVE_UNAVAILABLE'},403);
  if(!isReady(env) || !c.req.header('Content-Type')?.startsWith('application/json'))return denied();
  const signed=c.req.header('X-Drive-Signature')??'';
  if(!/^[a-f0-9]{64}$/.test(signed))return denied();
  const raw=await c.req.text();
  if(raw.length>1024)return denied();
  const key=await crypto.subtle.importKey('raw',secret(env.DRIVE_AGENT_SECRET),{name:'HMAC',hash:'SHA-256'},false,['verify']);
  if(!await crypto.subtle.verify('HMAC',key,secret(signed),new TextEncoder().encode('sgii-drive-v1\n'+raw)))return denied();
  let data:unknown;
  try {data=JSON.parse(raw);}catch{return denied();}
  const req=requestSchema.safeParse(data);
  if(!req.success || req.data.tenant!==env.ANDROID_TENANT || Math.abs(req.data.time-Date.now())>120000)return denied();
  const a=req.data,now=Date.now();
  try{
    const record=await current(env),s=record.state;
    const folder=driveFolderId(s.folderUrl);
    if(a.action==='poll')return c.json({protocol:2,incremental:3,folder,revision:s.revision,job:jobInfo(s.job)});
    need(folder && a.revision===s.revision,'PLAN_CONFLICT');
    need(!s.job?.incremental || a.v3,'AGENT_UPDATE');
    if(a.action==='failure'){
      need(s.job?.id===a.id && s.job?.index===a.index,'PLAN_CONFLICT');
      markFailed(record,a.tenant,a.error??'DRIVE_WRITE');
      await commit(record);
      return c.json({ok:true});
    }
    if(a.action==='ready'){
      if(s.v3 && !a.v3 && !s.job){
        if(s.error!=='AGENT_UPDATE'){s.error='AGENT_UPDATE';s.failedAt=now;await commit(record);}
        throw new BackupFailure('AGENT_UPDATE');
      }
      s.v3=!!a.v3;
      s.heartbeat=now;
      if(s.error==='DRIVE_ACCESS'||s.error==='AGENT_UPDATE'){delete s.error;delete s.failedAt;}
      if(s.sourceError==='DRIVE_ACCESS'){delete s.sourceError;delete s.sourceFailedAt;}
      if(s.job && (now-s.job.started>(s.job.incremental?48:4)*3600000 ||
        now-(s.lastStep??s.job.started)>4*3600000)){
        markFailed(record,a.tenant,'JOB_TIMEOUT');
        await commit(record);
        return c.json({job:null});
      }
      const slot=dueSlot(s,now);
      if(!s.job && (s.manual || (s.enabled && slot>=s.changed && slot>(s.lastSlot??0)))){
        let id=crypto.randomUUID();
        while(id.startsWith('5c0de'))id=crypto.randomUUID();
        s.job={format:2,id,started:now,index:0,chain:'',pos:initial(),keyId:await archiveKeyId(env)};
        if(a.v3){
          const last=s.last?.folderId===folder?s.last:undefined;
          const previous=last?.point && last.point.keyId===s.job.keyId?{...last.point,id:last.id}:undefined;
          s.job.format=3;
          s.job.incremental={scope:await digest(JSON.stringify([env.ANDROID_TENANT,folder,s.job.keyId])),
            full:!!s.forceFull,refs:[],pages:[],stats:emptyStats(),previous};
        }
        delete s.forceFull;
        s.lastStep=now;s.lastSlot=slot;s.manual=false;
      }else if(!s.job && (s.sourcePending || s.includeSource!==false)){
        // The signed ready signal is independent of the data timer. A folder is
        // required. A rebuild of an existing commit never queues another copy.
        const source=sourceVersion();
        if(archived(s,folder)){
          s.sourcePending=false;
          delete s.sourceError;delete s.sourceFailedAt;
        }else if(!source || !env.ASSETS){
          if(!s.sourceFailedAt)s.sourceFailedAt=now;
          s.sourceError='SOURCE_UNAVAILABLE';delete s.failedRevision;s.sourcePending=false;
        }else if(s.sourcePending || s.failedRevision!==source.revision || !s.sourceFailedAt || now-s.sourceFailedAt>=3600000){
          // Reserved prefix + part count lets a Windows receiver wait for the
          // entire encrypted set, even if Drive syncs the manifest first.
          need(source.parts>=1 && source.parts<=32,'SOURCE_LIMIT');
          const id='5c0de'+source.parts.toString(16).padStart(3,'0')+crypto.randomUUID().slice(8);
          s.job={format:2,source,id,started:now,index:0,chain:'',pos:initial(),keyId:await archiveKeyId(env)};
          s.lastStep=now;s.sourcePending=false;
        }
      }
      await commit(record);
      return c.json({job:jobInfo(s.job)});
    }
    const job=s.job;
    need(job && job.id===a.id && job.index===a.index,'PLAN_CONFLICT');
    s.lastStep=now;
    if(a.action==='ack'){
      const pending=job.pending;
      need(pending && pending.hash===a.hash,'BAD_RECEIPT');
      need(job.keyId===await archiveKeyId(env),'KEY_CHANGED');
      if(pending.delta && job.incremental){
        applyDelta(job.incremental,pending.delta);
        record.rows=pending.delta.rows;
      }
      job.pos=pending.pos;
      job.chain=await digest(job.chain+':'+pending.hash);
      job.index++;
      delete job.pending;
      if(pending.final){
        if(job.source){
          if(s.lastSource)s.sourceHistory=[s.lastSource,...(s.sourceHistory??[])].slice(0,31);
          s.lastSource={...job.source,id:job.id,completed:now,folderId:folder,keyId:job.keyId};
          delete s.sourceError;delete s.sourceFailedAt;delete s.failedRevision;
        }else{
          const inc=job.incremental;
          if(inc && pending.delta?.reuseId){
            need(s.last && s.last.id===pending.delta.reuseId && s.last.point?.manifest===pending.hash,'PLAN_CONFLICT');
            s.last={...s.last,unchanged:true,checkedAt:now,stats:inc.stats};
          }else{
            s.last={id:job.id,started:job.started,completed:now,bytes:job.pos.bytes,count:job.pos.count,
              records:job.pos.records,folderId:folder};
            if(inc){
              need(pending.delta?.root,'INCOMPLETE');
              s.last.point={keyId:job.keyId,manifest:pending.hash,root:pending.delta.root};
              s.last.stats=inc.stats;s.last.checkedAt=now;s.last.full=inc.full;
            }
          }
          // Commit the queue entry with the final Google acknowledgement,
          // including no-change runs that reuse an existing recovery point.
          if(inc && s.verification && s.last.point){
            const row=enqueue(s.verification,env.ANDROID_TENANT,{run:job.id,checkedAt:now,
              id:s.last.id,manifest:s.last.point.manifest,keyId:s.last.point.keyId,
              files:s.last.count,records:s.last.records,bytes:s.last.bytes});
            record.rows=[...(record.rows??[]),row];
          }
          // Do not start back-to-back catch-up jobs when one spans several slots.
          s.lastSlot=dueSlot(s,now);
          delete s.failedAt;delete s.error;
        }
        logBackup(record,a.tenant,job);
        delete s.job;delete s.lastStep;
      }
      if(!a.advance || pending.final){
        await commit(record);
        return c.json({job:jobInfo(s.job)});
      }
      // v2 piggybacks the next encrypted part on the receipt. CAS below
      // validates the same predecessor, so two concurrent ACKs cannot skip data.
    }
    need(!job.pending,'AWAITING_RECEIPT');
    let part:{pos:Run['pos'];hash?:string;final?:boolean;data?:string;delta?:Delta};
    try{
      part=job.incremental?await prepareIncrement(env,job):await preparePart(env,job);
      if(!part.hash)need(JSON.stringify(part.pos)!==JSON.stringify(job.pos),'NO_PROGRESS');
    }catch(err){
      markFailed(record,a.tenant,err instanceof BackupFailure?err.message:'SOURCE_READ');
      await commit(record);
      return c.json({code:job.source?s.sourceError:s.error},422);
    }
    if(part.hash)job.pending={hash:part.hash,pos:part.pos,final:!!part.final,delta:part.delta};
    else {job.pos=part.pos;if(job.incremental)job.index++;}
    await commit(record);
    return c.json({job:jobInfo(job),data:part.data});
  }catch(e){
    return e instanceof BackupFailure?c.json({code:e.message},409):c.json({code:'DRIVE_UNAVAILABLE'},503);
  }
}
