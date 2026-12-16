// Only used by the local test harness. Execute the unchanged Apps Script V8
// source against a throwaway folder. No network, no Google account.
import { workerData as w, parentPort } from 'node:worker_threads';
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import assert from 'node:assert/strict';

const signed=b=>Array.from(new Int8Array(b));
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
    isTrashed:()=>false,getSharingAccess:()=>w.public?'public':'private',
    getFoldersByName:name=>lookup(join(path,name),folder(join(path,name))),
    createFolder:name=>{assert(/^(document-manage|bpnm)-[a-f0-9-]+$/.test(name));mkdirSync(join(path,name));return folder(join(path,name));},
    getFilesByName:name=>lookup(join(path,name),{getId:()=>join(path,name)}),
    createFile:file=>{
      assert(/^(manifest|\d{6})\.sgb$/.test(file.name));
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
    getFileById:path=>({getBlob:()=>blob(readFileSync(path))})},
  PropertiesService:{getScriptProperties:()=>({getProperty:n=>({TENANT:w.tenant,DRIVE_AGENT_SECRET:w.token})[n]})},
  LockService:{getScriptLock:()=>({tryLock:()=>true,releaseLock:()=>{}})},
  ScriptApp:{getProjectTriggers:()=>[],newTrigger:fn=>({timeBased:()=>({everyMinutes:n=>({create:()=>{assert.equal(n,5);assert.equal(fn,'sgiiDriveTick');}})})})},
  Utilities:util,
  UrlFetchApp:{fetch:(url,options)=>{
    assert.equal(options.followRedirects,false);
    assert.equal(url,'https://'+w.tenant+'.tungcv.vn/api/drive-agent');
    Atomics.store(state,0,0);
    parentPort.postMessage({url,options});
    assert.notEqual(Atomics.wait(state,0,0,25000),'timed-out');
    const code=Atomics.load(state,0);
    const body=Buffer.from(bytes.subarray(0,state[1])).toString();
    return {getResponseCode:()=>code,getContentText:()=>body};
  }}
};
runInNewContext(readFileSync(new URL('Code.gs',import.meta.url),'utf8')+'\ninstallDriveSchedule();sgiiDriveTick();',sandbox);
