// Only used by the local test harness. Execute the unchanged Apps Script V8
// source against a throwaway folder. No network, no Google account.
import { workerData as w, parentPort } from 'node:worker_threads';
import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync } from 'node:fs';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import assert from 'node:assert/strict';

const signed=b=>w.large && b.length>1024?new Int8Array(b):Array.from(new Int8Array(b));
const counts=w.metrics?new Int32Array(w.metrics):new Int32Array(4);
const calls={create:0,readback:1,checksums:2,folder:3};
const blob=(bytes,type,name)=>({name,getBytes:()=>signed(Buffer.from(bytes))});
const util={
  getUuid:randomUUID, DigestAlgorithm:{SHA_256:'sha256'},newBlob:blob,
  base64Decode:s=>signed(Buffer.from(s,'base64')),
  computeDigest:(alg,data)=>signed(createHash(alg).update(Buffer.from(data)).digest()),
  computeHmacSha256Signature:(data,key)=>signed(createHmac('sha256',Buffer.from(key)).update(Buffer.from(data)).digest())
};
function lookup(path,value){
  let present=existsSync(path);
  return {hasNext:()=>present,next:()=>{assert(present);present=false;return value;}};
}
function folder(path){
  return {
    getId:()=>'mock_pool',
    isTrashed:()=>false,getSharingAccess:()=>w.public?'public':'private',
    getFoldersByName:name=>lookup(join(path,name),folder(join(path,name))),
    createFolder:name=>{counts[calls.folder]++;assert(/^(document-manage|bpnm)-([a-f0-9-]+|blocks-v3)$/.test(name));mkdirSync(join(path,name));return folder(join(path,name));},
    getFilesByName:name=>lookup(join(path,name),{getId:()=>join(path,name)}),
    createFile:file=>{
      counts[calls.create]++;
      assert(/^(manifest|\d{6}|[a-f0-9]{64})\.sgb$/.test(file.name));
      const p=join(path,file.name);
      const buf=Buffer.from(file.getBytes());
      assert(!buf.includes('INSERT INTO') && !buf.includes('uploads/current.pdf'));
      if(w.damage)buf[0]^=1;
      writeFileSync(p,buf,{flag:'wx'});
      return {getId:()=>p};
    }
  };
}
const state=new Int32Array(w.channel,0,2);
const bytes=new Uint8Array(w.channel,8);
const sandbox={
  DriveApp:{Access:{PRIVATE:'private'},getRootFolder:()=>({getId:()=>'fake'}),
    getFolderById:id=>{assert.equal(id,'MockFolderOnly_123');return folder(w.root);},
    getFileById:path=>({getBlob:()=>{counts[calls.readback]++;return blob(readFileSync(path));}})},
  PropertiesService:{getScriptProperties:()=>({getProperty:n=>({TENANT:w.tenant,DRIVE_AGENT_SECRET:w.token})[n]})},
  LockService:{getScriptLock:()=>({tryLock:()=>true,releaseLock:()=>{}})},
  ScriptApp:{getOAuthToken:()=> 'mock-token',getProjectTriggers:()=>[],newTrigger:fn=>({timeBased:()=>({everyMinutes:n=>({create:()=>{assert.equal(n,5);assert.equal(fn,'sgiiDriveTick');}})})})},
  Utilities:util,
  UrlFetchApp:{fetch:(url,options)=>{
    assert.equal(options.followRedirects,false);
    if(options.method==='get'){
      counts[calls.checksums]++;
      const u=new URL(url);
      assert.equal(u.origin,'https://www.googleapis.com');assert.equal(u.pathname,'/drive/v3/files');
      assert.equal(u.searchParams.get('q'),"'mock_pool' in parents and trashed=false");
      assert.equal(options.headers.Authorization,'Bearer mock-token');
      if(w.noApi)return {getResponseCode:()=>403};
      const pool=join(w.root,w.tenant+'-blocks-v3');
      const files=readdirSync(pool).map(name=>({name,sha256Checksum:createHash('sha256').update(readFileSync(join(pool,name))).digest('hex')}));
      return {getResponseCode:()=>200,getContentText:()=>JSON.stringify({files,nextPageToken:w.stuck?'stuck':undefined})};
    }
    assert.equal(options.headers.Authorization,undefined);
    assert.equal(url,'https://'+w.tenant+'.tungcv.vn/api/drive-agent');
    Atomics.store(state,0,0);
    parentPort.postMessage({url,options});
    assert.notEqual(Atomics.wait(state,0,0,25000),'timed-out');
    const code=Atomics.load(state,0);
    const body=Buffer.from(bytes.subarray(0,state[1])).toString();
    return {getResponseCode:()=>code,getContentText:()=>body};
  }}
};
runInNewContext(readFileSync(new URL('Code.gs',import.meta.url),'utf8')+(w.incremental?'\nsgiiDriveTick();':'\ninstallDriveSchedule();sgiiDriveTick();'),sandbox);
