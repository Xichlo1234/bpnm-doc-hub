import type {Context} from 'hono';
import {z} from 'zod';
import {archiveKeyId,need,secret,type ActiveDrive} from './driveParts.ts';

const sha=z.string().regex(/^[0-9a-f]{64}$/);
const count=z.number().int().nonnegative();
// Keep the field order in sync with the canonical signature in restore.mjs.
export const drill=z.object({
  tenant:z.enum(['document-manage','bpnm']),id:z.uuid(),manifest:sha,verifiedAt:z.number().int().positive(),
  targetId:z.uuid(),records:count,files:count,tableHash:sha,fileHash:sha,warnings:count,mac:sha
}).strict();
type Receipt=z.infer<typeof drill>;
type Expected=Pick<Receipt,'id'|'manifest'|'records'|'files'>;
type Task=Expected & {run:string;checkedAt:number;bytes:number;keyId:string};
export type Verification={
  epoch:string;registered:number;issued:number;handled:number;waitingSince?:number;failed:number;
  attempt:number;retryAt?:number;issue?:string;lastError?:{at:number;code:string};
  last?:{at:number;warnings:number;id:string;checkedAt:number;targetId:string};
};

export function verificationView(v?:Verification){
  if(!v)return;
  const {registered,issued,handled,waitingSince,failed,attempt,retryAt,issue,lastError,last}=v;
  return {registered,pending:issued-handled,waitingSince,failed,attempt,retryAt,issue,lastError,last};
}

// These keys share the already excluded prefix. They are never part of the
// next SQL snapshot. One indexed lookup per pending check, no queue scans.
export const verificationKey=(tenant:string,v:Pick<Verification,'epoch'>,i:number)=>
  'drive_backup_ref:'+tenant+':verify:'+v.epoch+':'+i;
export function enqueue(v:Verification,tenant:string,task:Task){
  if(v.handled===v.issued)v.waitingSince=task.checkedAt;
  return {key:verificationKey(tenant,v,++v.issued),value:JSON.stringify(task)};
}

async function signed(env:ActiveDrive,body:string,signature:string){
  const key=await crypto.subtle.importKey('raw',secret(env.DRIVE_MANIFEST_KEY),{name:'HMAC',hash:'SHA-256'},false,['verify']);
  return crypto.subtle.verify('HMAC',key,secret(signature),new TextEncoder().encode(body));
}
export async function validateDrill(env:ActiveDrive,receipt:Receipt,expected:Expected,earliest:number){
  const {mac,...proof}=receipt;
  need(proof.tenant===env.ANDROID_TENANT && proof.id===expected.id && proof.manifest===expected.manifest &&
    proof.records===expected.records && proof.files===expected.files && proof.verifiedAt>=earliest &&
    proof.verifiedAt<=Date.now()+120000 &&
    await signed(env,'drive-drill-v3/'+JSON.stringify(proof),mac),'PROOF_INVALID');
}

const base=z.object({tenant:drill.shape.tenant,time:count,nonce:z.uuid(),keyId:z.string().regex(/^[0-9a-f]{24}$/)});
const result=base.extend({run:z.uuid(),attempt:z.number().int().min(0).max(3)});
const request=z.discriminatedUnion('action',[
  base.extend({action:z.literal('inspect')}).strict(),
  base.extend({action:z.literal('activate'),id:z.uuid(),manifest:sha}).strict(),
  base.extend({action:z.literal('poll')}).strict(),
  result.extend({action:z.literal('receipt'),proof:drill}).strict(),
  result.extend({action:z.literal('failure'),code:z.enum([
    'DRIVE_SYNC','NOT_ENOUGH_SPACE','RESTORE_FAILED','LOCAL_CLEANUP','LOCAL_STORAGE','WRONG_KEYS'
  ])}).strict()
]);
// The Google polling credential cannot read verification jobs or sign receipts.
// Authenticate the exact bytes before any DB access. A replay cannot advance
// twice: each result must match the current run and retry number under CAS.
export async function machineRequest(c:Context,env:ActiveDrive){
  const sig=c.req.header('X-Drive-Verification');
  if(!sig || !sha.safeParse(sig).success || !c.req.header('Content-Type')?.startsWith('application/json'))return;
  const raw=await c.req.text();
  if(raw.length>3072 || !await signed(env,'drive-verifier-v1\n'+raw,sig))return;
  let value:unknown;
  try{value=JSON.parse(raw);}catch{return;}
  const r=request.safeParse(value);
  if(!r.success || r.data.tenant!==env.ANDROID_TENANT || Math.abs(r.data.time-Date.now())>120000 ||
    r.data.keyId!==await archiveKeyId(env))return;
  return r.data;
}

export type VerificationTask=Task;
export function recordFailure(v:Verification,code:string,now:number){
  const backoff=[5,15,60];
  v.issue=code;
  if(v.attempt<backoff.length){
    v.retryAt=now+backoff[v.attempt++]*60000;
    return false;
  }
  v.failed++;
  v.lastError={code,at:now};
  return true;
}
