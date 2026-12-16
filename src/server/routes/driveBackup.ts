import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { getDatabase, type SqlDatabase } from '../db/database.ts';
import { getAuthUser } from './auth.ts';
import { archiveKeyId, BackupFailure, controlKey, digest, initial, isReady, need, preparePart, secret,
  type DriveEnv, type Run } from '../utils/driveParts.ts';

const periods=['hourly','daily','weekly'] as const;
const preferences=z.object({
  revision:z.string().max(36), folderUrl:z.string().trim().max(500), enabled:z.boolean(),
  frequency:z.enum(periods),time:z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),weekday:z.number().int().min(0).max(6)
}).strict();
export type DrivePreferences=z.infer<typeof preferences>;
type Success={id:string; started:number; completed:number; count:number; bytes:number; records:number; folderId:string};
type State=DrivePreferences & {changed:number; editor:string; manual:boolean; lastSlot?:number; heartbeat?:number;
  error?:string; failedAt?:number; job?:Run; last?:Success};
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
function view(state:State,env:DriveEnv){
  const {revision,folderUrl,enabled,frequency,time,weekday,heartbeat,error,failedAt,job,manual,last}=state;
  return {revision,folderUrl,enabled,frequency,time,weekday,heartbeat,error,failedAt,manual,last,
    tenant:env.ANDROID_TENANT,configured:isReady(env),changed:state.changed,
    running:job?{id:job.id,started:job.started,parts:job.index}:null};
}
export type DriveView=ReturnType<typeof view>;
const configRequest=z.discriminatedUnion('action',[
  z.object({action:z.literal('save'),plan:preferences}).strict(),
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
    if(data.action==='queue'){
      need(isReady(env) && !!driveFolderId(s.folderUrl),'NOT_CONFIGURED');
      need(!s.job && !s.manual,'JOB_BUSY');
      s.manual=true;
    }else{
      const plan=data.plan;
      const folderId=driveFolderId(plan.folderUrl);
      need(!plan.enabled || (isReady(env) && !!folderId),'NOT_CONFIGURED');
      const url=folderId?'https://drive.google.com/drive/folders/'+folderId:'';
      // Changing or disabling the plan invalidates all outstanding part receipts.
      record.state={...plan,folderUrl:url,revision:crypto.randomUUID(),editor:getAuthUser(c)!.id,changed:Date.now(),
        manual:false,last:s.last,heartbeat:url===s.folderUrl?s.heartbeat:undefined};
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
  time:z.number().int(),nonce:z.uuid(),revision:z.string().max(36).optional(),id:z.uuid().optional(),
  index:z.number().int().min(0).optional(),hash:z.string().regex(/^[a-f0-9]{64}$/).optional(),
  error:z.enum(['DRIVE_ACCESS','DRIVE_WRITE','DRIVE_READBACK','AGENT_INTERRUPTED']).optional()
}).strict();

const jobInfo=(job?:Run)=>job?{id:job.id,index:job.index,pending:job.pending?.hash,final:job.pending?.final}:null;
function markFailed(s:State,error:string){
  s.error=error;s.failedAt=Date.now();delete s.job;s.manual=false;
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
    if(a.action==='poll')return c.json({folder,revision:s.revision,job:jobInfo(s.job)});
    need(folder && a.revision===s.revision,'PLAN_CONFLICT');
    if(a.action==='failure'){
      need(s.job?.id===a.id && s.job?.index===a.index,'PLAN_CONFLICT');
      markFailed(s,a.error??'DRIVE_WRITE');
      await commit(record);
      return c.json({ok:true});
    }
    if(a.action==='ready'){
      s.heartbeat=now;
      if(s.job && now-s.job.started>4*3600000)markFailed(s,'JOB_TIMEOUT');
      const slot=dueSlot(s,now);
      if(!s.job && (s.manual || (s.enabled && slot>=s.changed && slot>(s.lastSlot??0)))){
        s.job={id:crypto.randomUUID(),started:now,index:0,chain:'',pos:initial(),keyId:await archiveKeyId(env)};
        s.lastSlot=slot;s.manual=false;
      }
      await commit(record);
      return c.json({job:jobInfo(s.job)});
    }
    const job=s.job;
    need(job && job.id===a.id && job.index===a.index,'PLAN_CONFLICT');
    if(a.action==='ack'){
      const pending=job.pending;
      need(pending && pending.hash===a.hash,'BAD_RECEIPT');
      job.pos=pending.pos;
      job.chain=await digest(job.chain+':'+pending.hash);
      job.index++;
      delete job.pending;
      if(pending.final){
        s.last={id:job.id,started:job.started,completed:now,bytes:job.pos.bytes,count:job.pos.count,
          records:job.pos.records,folderId:folder};
        delete s.job;delete s.failedAt;delete s.error;
      }
      await commit(record);
      return c.json({job:jobInfo(s.job)});
    }
    need(!job.pending,'AWAITING_RECEIPT');
    let part;
    try{
      part=await preparePart(env,job);
    }catch(err){
      markFailed(s,err instanceof BackupFailure?err.message:'SOURCE_READ');
      await commit(record);
      return c.json({code:s.error},422);
    }
    if(part.hash)job.pending={hash:part.hash,pos:part.pos,final:!!part.final};
    else job.pos=part.pos;
    await commit(record);
    return c.json({job:jobInfo(job),data:part.data});
  }catch(e){
    return e instanceof BackupFailure?c.json({code:e.message},409):c.json({code:'DRIVE_UNAVAILABLE'},503);
  }
}
