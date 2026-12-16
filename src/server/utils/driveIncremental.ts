// Protocol 3. Every recovery point names the exact encrypted blocks it needs.
// The application cache is disposable. Recovery never consults D1 or a previous
// snapshot. A cache hit is only a proposal until Google checks the ciphertext.
import { Buffer } from 'node:buffer';
import { archiveKeyId, checkReferences, digest, inventoryPage, mac, need, objectChunk,
  readObjects, secret, sqlChunk, type ActiveDrive, type Position, type Run } from './driveParts.ts';

type Ref=[string,number]; // ciphertext SHA-256, entry within pack (-1 for SQL)
type CacheRow={key:string;value:string};
type Slot={key:string;version:string};
type Hit={ref:Ref;sha:string};
export type Stats={added:number;reused:number;bytesSent:number;blocks:number;sqlSent:number;sqlReused:number};
export type Point={keyId:string;manifest:string;root:string};
export type Incremental={
  scope:string; full:boolean; refs:Ref[]; pages:string[];stats:Stats;
  previous?:(Point & {id:string});
};
export type Delta={
  checks?:string[];onlyCheck?:boolean;reuseId?:string;rows?:CacheRow[];refs?:Ref[];
  page?:string;stats?:Stats;root?:string;
};
export const emptyStats=():Stats=>({added:0,reused:0,bytesSent:0,blocks:0,sqlSent:0,sqlReused:0});
const hex=/^[a-f0-9]{64}$/;
const MAX_BYTES=64*1024**3;
const PAGE=256;
const encoder=new TextEncoder();
const blockContext=(env:ActiveDrive,run:Run)=>'drive-block-v3/'+env.ANDROID_TENANT+'/'+run.keyId;

async function slot(env:ActiveDrive,inc:Incremental,kind:string,name:string,version:string):Promise<Slot>{
  const token=await mac(env.DRIVE_MANIFEST_KEY,JSON.stringify([inc.scope,kind,name]));
  return {key:'drive_backup_ref:'+env.ANDROID_TENANT+':'+token,version};
}

async function lookup(env:ActiveDrive,inc:Incremental,slots:Slot[]):Promise<(Hit|undefined)[]>{
  if(inc.full || !slots.length)return slots.map(()=>undefined);
  const sql='SELECT key,value FROM meta WHERE key IN ('+slots.map(()=>'?').join(',')+')';
  const data=await env.DB.prepare(sql).bind(...slots.map(x=>x.key)).all<CacheRow>();
  const map=new Map(data.results.map(r=>[r.key,r.value]));
  return Promise.all(slots.map(async s=>{
    const raw=map.get(s.key);
    if(!raw)return;
    try{
      const [version,block,index,sha,proof]=JSON.parse(raw);
      if(version!==s.version || !hex.test(block) || !hex.test(sha) ||
        !Number.isInteger(index) || index< -2 || index>=36)return;
      if(proof!==await mac(env.DRIVE_MANIFEST_KEY,JSON.stringify([s.key,version,block,index,sha])))return;
      return {ref:[block,index] as Ref,sha};
    }catch{return;}
  }));
}
async function remember(env:ActiveDrive,s:Slot,ref:Ref,sha:string):Promise<CacheRow>{
  const fields=[s.version,...ref,sha];
  const proof=await mac(env.DRIVE_MANIFEST_KEY,JSON.stringify([s.key,...fields]));
  return {key:s.key,value:JSON.stringify([...fields,proof])};
}
async function seal(env:ActiveDrive,context:string,value:unknown,final=false){
  const key=await crypto.subtle.importKey('raw',secret(env.DRIVE_ARCHIVE_KEY),'AES-GCM',false,['encrypt']);
  const nonce=crypto.getRandomValues(new Uint8Array(12));
  const cipher=await crypto.subtle.encrypt({name:'AES-GCM',iv:nonce,additionalData:encoder.encode(context)},
    key,encoder.encode(JSON.stringify(value)));
  const body=Buffer.concat([nonce,Buffer.from(cipher)]);
  const bytes=final?Buffer.concat([Buffer.from('SGD3'),secret(await mac(env.DRIVE_MANIFEST_KEY,context+'/'+await digest(body))),body]):body;
  return {hash:await digest(bytes),data:bytes.toString('base64')};
}
export function applyDelta(inc:Incremental,d:Delta){
  if(d.page){inc.pages.push(d.page);inc.refs=[];}
  if(d.refs)inc.refs.push(...d.refs);
  if(d.stats)inc.stats=d.stats;
}
type Output={pos:Position;hash?:string;data?:string;delta?:Delta;final?:boolean};
export async function prepareIncrement(env:ActiveDrive,run:Run):Promise<Output>{
  const inc=run.incremental!;
  need(run.format===3 && !run.source && run.keyId===await archiveKeyId(env),'KEY_CHANGED');
  const pos={...run.pos},stats={...inc.stats};
  need(run.index<100000 && inc.pages.length<1024,'COST_LIMIT');
  const checked=async(d:Delta):Promise<Output>=>({pos,hash:await digest(JSON.stringify([run.id,run.index,d.checks])),
    delta:{...d,stats,onlyCheck:true}});
  // Bound checkpoint size even for very large inventories. Index blocks are
  // content checked and reusable just like data blocks.
  if(inc.refs.length>=PAGE || pos.phase==='database'){
    const page=inc.refs.length>=PAGE;
    const item=page?{kind:'index',refs:inc.refs}:await sqlChunk(env,pos,true,true);
    need(item && pos.bytes<=MAX_BYTES,'COST_LIMIT');
    const version=await digest(JSON.stringify(item));
    const s=await slot(env,inc,page?'index':'sql',String(page?inc.pages.length:stats.sqlSent+stats.sqlReused),version);
    const [hit]=await lookup(env,inc,[s]);
    const index=page?-2:-1;
    const link=(hash:string):Delta=>page?{page:hash}:{refs:[[hash,index]]};
    if(hit && hit.ref[1]===index && hit.sha===version){
      if(!page)stats.sqlReused++;
      return checked({...link(hit.ref[0]),checks:[hit.ref[0]]});
    }
    const part=await seal(env,blockContext(env,run),item);
    if(!page){stats.sqlSent++;stats.bytesSent+=pos.bytes-run.pos.bytes;}
    stats.blocks++;
    const row=await remember(env,s,[part.hash,index],version);
    return {pos,...part,delta:{...link(part.hash),rows:[row],stats}};
  }
  if(pos.phase==='objects'){
    const {page,bytes,done,end,description}=await inventoryPage(env,pos,true);
    need(pos.bytes+bytes<=MAX_BYTES,'COST_LIMIT');
    const slots=await Promise.all(page.map(async o=>{
      need(o.version && o.etag,'SOURCE_CHANGED');
      return slot(env,inc,'object',o.key,await digest(JSON.stringify([o.version,o.etag,o.size,o.uploaded.toISOString()])));
    }));
    const hits=await lookup(env,inc,slots);
    const fresh=page.filter((_,i)=>!hits[i]);
    const items=await readObjects(env,fresh,true);
    const available=new Map(items.map(item=>[item.key,item]));
    await checkReferences(env,pos.after,end,done,page.map((o,i)=>({key:o.key,size:o.size,
      sha256:hits[i]?.sha??available.get(o.key)!.sha256})));
    pos.after=end;pos.bytes+=bytes;pos.count+=page.length;
    pos.objectHash=await digest(pos.objectHash+':'+await digest(description));
    if(done){pos.phase='checkObjects';pos.after='';}
    if(!page.length)return {pos};
    const checks=[...new Set(hits.flatMap(hit=>hit?[hit.ref[0]]:[]))];
    stats.reused+=page.length-fresh.length;
    if(!items.length)return checked({checks,refs:hits.map(h=>h!.ref)});
    const part=await seal(env,blockContext(env,run),{kind:'objects',items});
    const rows:CacheRow[]=[],refs:Ref[]=[];
    for(let i=0;i<hits.length;i++){
      const hit=hits[i];
      if(hit){refs.push(hit.ref);continue;}
      const index=rows.length,ref:Ref=[part.hash,index];
      rows.push(await remember(env,slots[i],ref,items[index].sha256));
      refs.push(ref);stats.added++;stats.bytesSent+=items[index].size;
    }
    stats.blocks++;
    return {pos,...part,delta:{refs,checks,rows,stats}};
  }
  if(pos.phase==='checkObjects'){
    for(let n=0;n<8 && pos.phase==='checkObjects';n++)await objectChunk(env,pos,true);
    return {pos};
  }
  if(pos.phase==='checkDatabase'){
    await sqlChunk(env,pos,true,true);
    return {pos};
  }
  need(pos.phase==='manifest' && stats.added+stats.reused===pos.count,'INCOMPLETE');
  const inventory={pages:inc.pages,refs:inc.refs};
  const root=await digest(JSON.stringify([pos.dbHash,pos.objectHash,inventory]));
  if(!inc.full && inc.previous?.root===root && !stats.blocks){
    // A no-op still verifies the signed manifest file on Drive. The original
    // ID and completion time remain visible, separately from the check time.
    return {pos,hash:inc.previous.manifest,final:true,delta:{onlyCheck:true,reuseId:inc.previous.id,root}};
  }
  const context='drive-manifest-v3/'+env.ANDROID_TENANT+'/'+run.id;
  const part=await seal(env,context,{kind:'incremental',version:3,tenant:env.ANDROID_TENANT,
    id:run.id,keyId:run.keyId,dataAt:new Date(run.started).toISOString(),counts:pos,inventory,root},true);
  return {pos,...part,delta:{root},final:true};
}
