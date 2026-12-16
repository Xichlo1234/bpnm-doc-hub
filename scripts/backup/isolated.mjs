// Deliberately no app, seed, networking, source driver or child processes here.
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { sha } from './snapshot.mjs';
import { verifyArchive, recover, keyring, validId } from './archive.mjs';
import { check } from '../lib/tenant.mjs';

const options=JSON.parse(process.argv[2]);
const {tenant,id,folder,output,keyDir,probes,operation}=options;
function isolated(){
  check(process.permission && !process.permission.has('child') && !process.env.AUTH_SECRET && !process.env.DATA_DIR && !process.env.SEED_DEMO,'NOT_ISOLATED');
  let denied=0;
  for(const path of probes){
    try { readFileSync(path); }
    catch(err){ if(err.code==='ERR_ACCESS_DENIED') denied++; }
  }
  check(denied===probes.length && !process.permission.has('fs.write',folder) && !process.permission.has('fs.write',keyDir),'SOURCE_VISIBLE');
  return denied;
}
try{
  validId(id);
  check(['document-manage','bpnm'].includes(tenant),'TENANT_REQUIRED');
  const before=isolated();
  const opts={...options,keys:keyring(keyDir,tenant)};
  let during=null;
  const m=operation==='verify'?verifyArchive(opts).manifest:recover(opts,output,()=>{
    during=isolated();
    if(options.interrupt)throw new Error('RESTORE_INTERRUPTED');
  });
  const after=isolated();
  const {rows,audit}=m;
  process.stdout.write(JSON.stringify({id,tenant,manifestHash:m.manifestHash,schema:m.schema,dataAt:m.dataAt,
    createdAt:m.createdAt,environment:m.environment,configHash:m.configHash,revision:m.revision,keyId:m.keyId,
    files:m.fileCount,bytes:m.totalBytes+m.legacyBytes,records:rows.tables.documents.count+rows.tables.contracts.count+rows.tables.partners.count,
    tables:Object.keys(rows.tables).length,pages:m.sourcePages.length,sha256:m.sqlHash,metadataHash:sha(JSON.stringify(m.files)),shared:audit.shared,extras:m.extras,
    legacy:audit.legacy.length,withoutPriorHash:audit.withoutPriorHash,unreferenced:audit.unreferenced,
    links:audit.links,samples:audit.samples,probes:{before,during,after}}));
}catch(err){
  if(options.debug && options.environment==='local')console.error(err);
  process.stdout.write(JSON.stringify({error:/^[A-Z_]+$/.test(err.message)?err.message:'ISOLATED_IO'}));
  process.exitCode=1;
}
