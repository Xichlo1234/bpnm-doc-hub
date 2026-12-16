export type SourceIdentity={revision:string;hash:string;bytes:number};
export type Release=SourceIdentity & {transport:string;parts:{name:string;hash:string}[]};
export type SourceRun=SourceIdentity & {parts:number};
let release:Release|undefined;

// The application and tests import index.ts without the production build entry.
export function installRelease(value:Release) { release=value; }
export function sourceVersion():SourceRun|undefined {
  if(!release)return;
  const {revision,hash,bytes,parts}=release;
  return {revision,hash,bytes,parts:parts.length};
}
export async function readSource(binding:Fetcher|undefined,src:SourceRun,index:number) {
  const part=release?.parts[index];
  if(!release || !part || !binding || src.revision!==release.revision || src.hash!==release.hash)
    throw Error('SOURCE_RELEASE_CHANGED');
  const res=await binding.fetch('https://assets.local/drive-build/'+part.name);
  if(!res.ok)throw Error('SOURCE_ASSET');
  const bytes=await res.arrayBuffer();
  if(bytes.byteLength>2*1024*1024)throw Error('SOURCE_ASSET');
  const raw=new Uint8Array(release.transport.match(/../g)!.map(x=>parseInt(x,16)));
  const key=await crypto.subtle.importKey('raw',raw,'AES-GCM',false,['decrypt']);
  const clear=await crypto.subtle.decrypt({name:'AES-GCM',iv:bytes.slice(0,12),
    additionalData:new TextEncoder().encode(src.revision+'/'+index)},key,bytes.slice(12));
  return {clear,hash:part.hash};
}
