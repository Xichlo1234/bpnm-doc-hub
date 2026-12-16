import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { getDatabase, type SqlDatabase } from '../db/database.ts';
import { getAuthUser } from './auth.ts';
import { archiveKeyId, BackupFailure, controlKey, digest, initial, isReady, need, preparePart, secret,
  type DriveEnv, type Run } from '../utils/driveParts.ts';

import { sourceVersion, type SourceRun } from '../utils/driveRelease.ts';

const periods=['hourly','daily','weekly'] as const;
const preferences=z.object({
  includeSource:z.boolean().optional(), revision:z.string().max(36), folderUrl:z.string().trim().max(500), enabled:z.boolean(),
  frequency:z.enum(periods),time:z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),weekday:z.number().int().min(0).max(6)
}).strict();
export type DrivePreferences=z.infer<typeof preferences>;
type Success={id:string; started:number; completed:number; count:number; bytes:number; records:number; folderId:string};
type State=DrivePreferences & {changed:number; editor:string; manual:boolean; lastSlot?:number; heartbeat?:number;
  error?:string; failedAt?:number; job?:Run; last?:Success;
  sourcePending?:boolean; lastSource?:(SourceRun & {folderId:string;id:string;completed:number;keyId:string});
  sourceError?:string; sourceFailedAt?:number; failedRevision?:string; lastStep?:number;
  sourceHistory?:NonNullable<State['lastSource']>[]};
type Current={db:SqlDatabase;key:string;old:string|null;state:State};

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
async function commit({db,key,old,state}:Current){
  const raw=JSON.stringify(state);
  const result=old===null?
    await db.prepare('INSERT OR IGNORE INTO meta(key,value) VALUES (?,?) RETURNING key').bind(key,raw).first():
    await db.prepare('UPDATE meta SET value=? WHERE key=? AND value=? RETURNING key').bind(raw,key,old).first();
  need(result,'PLAN_CONFLICT');
}
const pendingId=(s:State)=>s.job?.id || (s.manual?'queue':s.sourcePending?'source':'');
type SignalState=Pick<State,'folderUrl'|'heartbeat'|'job'|'lastStep'|'error'|'sourceError'>;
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
  return s.error || s.sourceError;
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
  return {revision,folderUrl,enabled,frequency,time,weekday,heartbeat,error,failedAt,manual,last,
    tenant:env.ANDROID_TENANT,configured:isReady(env),changed:state.changed,
    includeSource:state.includeSource!==false,sourceVersion:sourceVersion()?.revision,
    lastSource:archived(state,driveFolderId(folderUrl))??state.lastSource,sourcePending:!!state.sourcePending,sourceError:state.sourceError,
    sourceFailedAt:state.sourceFailedAt,warning:driveWarning(state,Date.now(),isReady(env)),
    running:job?{id:job.id,started:job.started,parts:job.index,source:!!job.source,files:job.pos.count,
      bytes:job.pos.bytes,phase:job.pos.phase}:null};
}
export type DriveView=ReturnType<typeof view>;
const configRequest=z.discriminatedUnion('action',[
  z.object({action:z.literal('save'),plan:preferences,cancel:z.string().max(36).optional()}).strict(),
  z.object({action:z.literal('source'),revision:z.string().max(36)}).strict(),
  z.object({action:z.literal('queue'),revision:z.string().max(36)}).strict()
]);

// Mounted inside adminRouter, after requireAdmin. Never include secrets, cursors
// or a link to an individual backup object in the browser response.
export const driveAdmin=new Hono();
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
    if(data.action!=='save'){
      need(isReady(env) && !!driveFolderId(s.folderUrl),'NOT_CONFIGURED');
      need(!pendingId(s),'JOB_BUSY');
      if(data.action==='source'){
        need(sourceVersion() && env.ASSETS && !s.sourcePending,'SOURCE_UNAVAILABLE');
        s.sourcePending=true;
      }else{
        s.manual=true;
      }
    }else{
      const plan=data.plan;
      const folderId=driveFolderId(plan.folderUrl);
      need(!plan.enabled || (isReady(env) && !!folderId),'NOT_CONFIGURED');
      const url=folderId?'https://drive.google.com/drive/folders/'+folderId:'';
      // Do not let a stale form discard the active or queued backup.
      need((data.cancel??'')===pendingId(s),'JOB_BUSY');
      const sameFolder=url===s.folderUrl;
      const sameSchedule=sameFolder && plan.enabled===s.enabled && plan.frequency===s.frequency &&
        plan.time===s.time && plan.weekday===s.weekday;
      // A source-only edit must not move the start of the next data slot.
      record.state={...plan,includeSource:plan.includeSource??s.includeSource,folderUrl:url,
        revision:crypto.randomUUID(),editor:getAuthUser(c)!.id,changed:sameSchedule?s.changed:Date.now(),
        manual:false,last:s.last,lastSource:s.lastSource,sourceHistory:s.sourceHistory,
        ...(sameFolder?{heartbeat:s.heartbeat,error:s.error,failedAt:s.failedAt,lastSlot:s.lastSlot,
          ...(plan.includeSource===false?{}:{sourceError:s.sourceError,sourceFailedAt:s.sourceFailedAt,failedRevision:s.failedRevision})}:{})};
    }
    await commit(record);
    return c.json(view(record.state,env),200,{'Cache-Control':'no-store'});
  }catch(e){
    if(e instanceof BackupFailure)return c.json({code:e.message},e.message==='BAD_FOLDER'?400:409);
    throw e;
  }
});

const requestSchema=z.object({
  action:z.enum(['poll','ready','step','ack','failure']),tenant:z.enum(['document-manage','bpnm']),
  advance:z.boolean().optional(),time:z.number().int(),nonce:z.uuid(),revision:z.string().max(36).optional(),id:z.uuid().optional(),
  index:z.number().int().min(0).optional(),hash:z.string().regex(/^[a-f0-9]{64}$/).optional(),
  error:z.enum(['DRIVE_ACCESS','DRIVE_WRITE','DRIVE_READBACK','AGENT_INTERRUPTED']).optional()
}).strict();

const jobInfo=(job?:Run)=>job?{id:job.id,index:job.index,pending:job.pending?.hash,final:job.pending?.final}:null;
function markFailed(s:State,error:string){
  if(s.job?.source){
    s.sourceError=error;s.sourceFailedAt=Date.now();s.failedRevision=s.job.source.revision;s.sourcePending=false;
  }else{
    s.error=error;s.failedAt=Date.now();s.manual=false;s.sourcePending=false;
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
    if(a.action==='poll')return c.json({protocol:2,folder,revision:s.revision,job:jobInfo(s.job)});
    need(folder && a.revision===s.revision,'PLAN_CONFLICT');
    if(a.action==='failure'){
      need(s.job?.id===a.id && s.job?.index===a.index,'PLAN_CONFLICT');
      markFailed(s,a.error??'DRIVE_WRITE');
      await commit(record);
      return c.json({ok:true});
    }
    if(a.action==='ready'){
      s.heartbeat=now;
      if(s.error==='DRIVE_ACCESS'){delete s.error;delete s.failedAt;}
      if(s.sourceError==='DRIVE_ACCESS'){delete s.sourceError;delete s.sourceFailedAt;}
      if(s.job && now-s.job.started>4*3600000)markFailed(s,'JOB_TIMEOUT');
      const slot=dueSlot(s,now);
      if(!s.job && (s.manual || (s.enabled && slot>=s.changed && slot>(s.lastSlot??0)))){
        let id=crypto.randomUUID();
        while(id.startsWith('5c0de'))id=crypto.randomUUID();
        s.job={format:2,id,started:now,index:0,chain:'',pos:initial(),keyId:await archiveKeyId(env)};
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
          s.last={id:job.id,started:job.started,completed:now,bytes:job.pos.bytes,count:job.pos.count,
            records:job.pos.records,folderId:folder};
          delete s.failedAt;delete s.error;
        }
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
    let part;
    try{
      part=await preparePart(env,job);
    }catch(err){
      markFailed(s,err instanceof BackupFailure?err.message:'SOURCE_READ');
      await commit(record);
      return c.json({code:job.source?s.sourceError:s.error},422);
    }
    if(part.hash)job.pending={hash:part.hash,pos:part.pos,final:!!part.final};
    else job.pos=part.pos;
    await commit(record);
    return c.json({job:jobInfo(job),data:part.data});
  }catch(e){
    return e instanceof BackupFailure?c.json({code:e.message},409):c.json({code:'DRIVE_UNAVAILABLE'},503);
  }
}
