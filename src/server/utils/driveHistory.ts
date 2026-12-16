import {z} from 'zod';
import type {SqlDatabase} from '../db/database.ts';
import type {State} from '../routes/driveBackup.ts';
import type {Run} from './driveParts.ts';
import {verificationKey} from './driveVerification.ts';

// Number each stream independently. Numeric slots are looked up by exact primary
// key, so historical pages never scan encrypted block references or live data.
export const historyKinds=['data','verify','source'] as const;
type Kind=typeof historyKinds[number];
type Counts=Record<Kind,number>;
export type HistoryIndex={total:Counts;origin:Counts;epoch?:string;issued:number;latestData:number};
type Ledger={old:string|null;state:State;rows?:{key:string;value:string}[]};
type Ticket={epoch:string;n:number};
const count=z.number().int().nonnegative().safe();
const code=z.string().regex(/^[A-Z][A-Z0-9_]{1,48}$/);
const hash=z.string().regex(/^[a-f0-9]{64}$/);
const check=z.object({
  status:z.enum(['pending','retry','verified','failed','interrupted']),
  automatic:z.boolean(),at:count.optional(),warnings:count.optional(),error:code.optional(),
  attempt:count.optional(),retryAt:count.optional()
});
// A strict output allowlist also applies to the legacy rows. Never send a
// signed proof, file list, folder, machine identity or verifier ticket.
const entry=z.object({
  at:count,started:count.optional(),id:z.uuid().optional(),run:z.uuid().optional(),
  result:z.enum(['saved','unchanged','failed','cancelled']),
  error:code.optional(),revision:z.string().regex(/^[a-f0-9]{40}$/).optional(),
  bytes:count.optional(),files:count.optional(),records:count.optional(),digest:hash.optional(),
  mode:z.enum(['full','incremental']).optional(),
  stats:z.object({added:count,reused:count,bytesSent:count,sqlSent:count,sqlReused:count}).optional(),
  verification:check.optional(),manual:check.optional()
});
export type HistoryEntry=z.infer<typeof entry>;
type Stored=HistoryEntry & {ticket?:Ticket};
export type DriveHistoryPage={kind:Kind;total:number;before?:number;entries:HistoryEntry[]};
type Legacy=Record<Kind,Stored[]>;
const pageSize=8;
const prefix=(tenant:string)=>'drive_backup_ref:'+tenant+':history:';
const ref=(tenant:string,kind:Kind,n:number)=>prefix(tenant)+kind+':'+n;
const ticketKey=(tenant:string,t:Ticket)=>verificationKey(tenant,t,t.n);
const sourceItem=(s:NonNullable<State['lastSource']>):Stored=>({
  at:s.completed,id:s.id,result:'saved',revision:s.revision,bytes:s.bytes,digest:s.hash
});
function dataItem(s:NonNullable<State['last']>):Stored{
  return {at:s.checkedAt??s.completed,started:s.unchanged?undefined:s.started,id:s.id,
    bytes:s.bytes,records:s.records,files:s.count,digest:s.point?.manifest,stats:s.stats,
    result:s.unchanged?'unchanged':'saved',mode:!s.point||s.full?'full':'incremental'};
}
function manualItem(s:NonNullable<State['last']>,at:number,warnings:number):Stored{
  const item=dataItem(s);
  // A late manual import may verify the original point but predate its reuse.
  if(at<item.at){
    item.at=s.completed;item.started=s.started;item.stats=undefined;item.result='saved';
  }
  return {...item,verification:{status:'verified',automatic:false,at,warnings}};
}

// Before this release only the latest point, up to 32 source versions and
// the numbered verifier queue survived. Freeze their small summaries once,
// retaining references to the existing receipts (including outstanding jobs).
// Reading a page before the first new event is completely read-only.
function legacy(s:State){
  const v=s.verification,issued=v?.issued??0;
  const items:Legacy={data:[],verify:[],source:(s.sourceHistory??[]).map(sourceItem).reverse()};
  if(s.lastSource)items.source.push(sourceItem(s.lastSource));
  const last=s.last;
  if(last){
    const row=dataItem(last);
    if(last.drill && !last.drill.automatic){
      const m=manualItem(last,last.drill.verifiedAt,last.drill.warnings);
      items.verify.push(m);
      if(last.drill.verifiedAt>=row.at)row.manual=m.verification;
    }
    // An unchanged check reuses a point. Its original creation and the
    // subsequent run are distinct and must never share a verification by ID.
    if(!issued && last.unchanged && last.completed<row.at){
      const earlier=items.verify[0]?.at===last.completed?items.verify[0].verification:undefined;
      items.data.push({...row,at:last.completed,started:last.started,result:'saved',stats:undefined,manual:earlier});
    }
    items.data.push(row);
  }
  const origin={source:items.source.length,data:issued||items.data.length,verify:issued+items.verify.length};
  const index:HistoryIndex={total:{...origin},origin,issued,epoch:v?.epoch,latestData:origin.data};
  return {index,items};
}
function put(r:Ledger,key:string,value:unknown){
  (r.rows??=[]).push({key,value:JSON.stringify(value)});
}
export function preserveHistory(r:Ledger,tenant:string){
  if(!r.state.history){
    const start=legacy(JSON.parse(r.old??'{}') as State);
    r.state.history=start.index;
    put(r,prefix(tenant)+'origin',start.items);
  }
  return r.state.history;
}
function append(r:Ledger,tenant:string,kind:Kind,item:Stored){
  const n=++preserveHistory(r,tenant).total[kind];
  put(r,ref(tenant,kind,n),item);
}

export function logBackup(r:Ledger,tenant:string,job:Run){
  const s=r.state;
  if(job.source){
    append(r,tenant,'source',{...sourceItem(s.lastSource!),started:job.started});
    return;
  }
  const item=dataItem(s.last!);
  item.started=job.started;
  item.run=job.id;
  const v=s.verification;
  if(v && job.incremental && s.last?.point){
    item.ticket={epoch:v.epoch,n:v.issued};
    append(r,tenant,'verify',item);
  }
  append(r,tenant,'data',item);
  s.history!.latestData=s.history!.total.data;
}
export function logManual(r:Ledger,tenant:string,at:number,warnings:number){
  const m=manualItem(r.state.last!,at,warnings);
  append(r,tenant,'verify',m);
  // Preserve each manual import in the verify stream, and attach its latest
  // summary only to the specific data run it covers.
  if(at>=(r.state.last!.checkedAt??r.state.last!.completed))
    put(r,prefix(tenant)+'manual:'+r.state.history!.latestData,m.verification);
}
export function logInterrupted(r:Ledger,tenant:string,at:number,error?:string){
  const {job,manual,sourcePending}=r.state;
  if(!job && !manual && !sourcePending)return;
  const source=job?!!job.source:!manual && sourcePending;
  append(r,tenant,source?'source':'data',{at,started:job?.started,run:job?.id,revision:job?.source?.revision,
    result:error?'failed':'cancelled',error});
}

async function readKeys(db:SqlDatabase,keys:string[]){
  const unique=[...new Set(keys)];
  if(!unique.length)return new Map<string,string>();
  const sql='SELECT key,value FROM meta WHERE key IN ('+unique.map(()=>'?').join(',')+')';
  const rows=await db.prepare(sql).bind(...unique).all<{key:string;value:string}>();
  return new Map(rows.results.map(x=>[x.key,x.value]));
}
function decode<T>(rows:Map<string,string>,key:string):T{
  const value=rows.get(key);
  if(!value)throw Error('MISSING_HISTORY');
  return JSON.parse(value) as T;
}
type StoredTask={run:string;checkedAt:number;id?:string;files?:number;records?:number;bytes?:number;
  error?:string;failedAt?:number;manifest?:string;
  proof?:{tenant:string;id:string;manifest:string;files:number;records:number;verifiedAt:number;warnings:number}};

function link(item:Stored,task:StoredTask,ticket:Ticket,s:State,tenant:string){
  const v=s.verification,p=task.proof;
  const id=p?.id??task.id;
  if(!id || (p && p.tenant!==tenant) || (item.id && item.id!==id) || (item.run && item.run!==task.run) ||
    (item.at && task.checkedAt!==item.at) || (p && ((item.digest && p.manifest!==item.digest) ||
      (item.records!==undefined && item.records!==p.records) || (item.files!==undefined && item.files!==p.files) ||
      p.verifiedAt<task.checkedAt)))
    throw Error('UNRELATED_RECEIPT');
  item.id=id;item.at=task.checkedAt;item.run=task.run;
  item.bytes??=task.bytes;item.records??=p?.records??task.records;
  item.files??=p?.files??task.files;item.digest??=p?.manifest??task.manifest;
  if(task.run!==id)item.result='unchanged';
  if(p)item.verification={automatic:true,status:'verified',at:p.verifiedAt,warnings:p.warnings};
  else if(task.error)item.verification={automatic:true,status:'failed',error:task.error,at:task.failedAt};
  else if(!v || ticket.epoch!==v.epoch)item.verification={automatic:true,status:'interrupted'};
  else if(ticket.n===v.handled+1 && v.retryAt)
    item.verification={automatic:true,status:'retry',error:v.issue,attempt:v.attempt,retryAt:v.retryAt};
  else item.verification={automatic:true,status:'pending'};
}

export async function readHistory(db:SqlDatabase,tenant:string,s:State,kind:Kind,before?:number):Promise<DriveHistoryPage>{
  const start=s.history?undefined:legacy(s);
  const idx=s.history??start!.index;
  const total=idx.total[kind],top=Math.min(total,before===undefined?total:before-1);
  const slots=Array.from({length:Math.min(top,pageSize)},(_,i)=>top-i);
  const origin=prefix(tenant)+'origin';
  const first=await readKeys(db,slots.flatMap(n=>n>idx.origin[kind]?[ref(tenant,kind,n)]:start?[]:[origin]));
  const prior=first.has(origin)?decode<Legacy>(first,origin):start?.items;
  const items=slots.map((n):Stored=>{
    if(n>idx.origin[kind])return decode(first,ref(tenant,kind,n));
    if(kind!=='source' && n<=idx.issued){
      // Only the last legacy point has complete transfer statistics.
      const summary=n===idx.issued?prior?.data.at(-1):undefined;
      return {at:0,result:'saved',...summary,manual:kind==='data'?summary?.manual:undefined,
        ticket:{epoch:idx.epoch!,n}};
    }
    const offset=kind==='verify'?idx.issued:0;
    const value=prior?.[kind][n-offset-1];
    if(!value)throw Error('MISSING_HISTORY');
    return value;
  });
  const manualKey=(i:number)=>prefix(tenant)+'manual:'+slots[i];
  const related=await readKeys(db,items.flatMap((item,i)=>[
    ...(item.ticket?[ticketKey(tenant,item.ticket)]:[]),...(kind==='data'?[manualKey(i)]:[])
  ]));
  const entries=items.map((item,i)=>{
    if(item.ticket)link(item,decode(related,ticketKey(tenant,item.ticket)),item.ticket,s,tenant);
    if(kind==='data' && related.has(manualKey(i)))item.manual=decode(related,manualKey(i));
    return entry.parse(item);
  });
  return {kind,total,before:top>pageSize?slots.at(-1):undefined,entries};
}
