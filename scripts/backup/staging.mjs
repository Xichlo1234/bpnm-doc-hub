// Read-only handoff. Only synthetic, already verified packages can be planned
// for staging. No Cloudflare credentials, import or object write in this step.
import { join, resolve } from 'node:path';
import { readFileSync, realpathSync, lstatSync } from 'node:fs';
import { check, destination } from '../lib/tenant.mjs';
import { validId, readJson } from './archive.mjs';
import { history, states } from './evidence.mjs';
import { isolated } from './tasks.mjs';
import { diskFiles, sha } from './snapshot.mjs';

export function stagePlan(cfg,id,targetId) {
  check(cfg.environment==='local','LOCAL_ONLY');
  validId(id);
  validId(targetId);
  const dest=destination(cfg.tenant,process.env.TARGET_WRANGLER_CONFIG);
  const copy=states(history(cfg).events).find(c=>c.id===id);
  check(copy?.rebuiltAt && !['excluded','retired'].includes(copy.state),'NO_REBUILD');
  const folder=join(cfg.restore,targetId);
  for(const name of ['','uploads','verified.json','database.sql','metadata.json']){
    const path=join(folder,name);
    check(realpathSync(path)===resolve(path) && !lstatSync(path).isSymbolicLink(),'UNSAFE_PATH');
  }
  const marker=readJson(join(folder,'verified.json'));
  check(marker.tenant===cfg.tenant && marker.id===id && marker.manifestHash===copy.manifestHash,'REPORT_BINDING');
  const {info}=isolated(cfg,id,'verify',{expectedHash:copy.manifestHash});
  const metadata=readFileSync(join(folder,'metadata.json'));
  check(sha(metadata)===info.metadataHash && sha(readFileSync(join(folder,'database.sql')))===info.sha256,'STAGE_HASH');
  const items=JSON.parse(metadata).map(({key,size,sha256})=>({key,size,sha256})).sort((a,b)=>a.key<b.key?-1:1);
  check(JSON.stringify(items)===JSON.stringify(diskFiles(join(folder,'uploads'))),'RESTORE_DIFFERENCE');
  return {tenant:cfg.tenant,id,targetId,manifestHash:info.manifestHash,database:dest.database,bucket:dest.bucket,
    sqlHash:info.sha256,metadataHash:info.metadataHash,objects:items.length,synthetic:true,dryRun:true,cutover:false};
}
