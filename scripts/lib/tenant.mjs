import { readFileSync, existsSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = fileURLToPath(new URL('../../', import.meta.url));
const account = 'cc8e2a546317d0e17f696b246a8f69b9';
// Independent allowlist. A changed binding must be reviewed, never learned from an export.
const expected = {
  'document-manage': ['quan-ly-cong-van','document-manager-db','dd6a5309-85ff-449b-bdbd-b1aa239dcb77','document-manager-files','document-manage.tungcv.vn'],
  bpnm: ['bpnm-doc-hub','bpnm-doc-hub-db','3b47381d-1449-403c-9c84-87f81213010c','bpnm-doc-hub-files','bpnm.tungcv.vn'],
};

export function readJsonc(file = join(root, 'wrangler.jsonc')) {
  const raw = readFileSync(file, 'utf8').replace(/^\uFEFF/,'');
  const quoted = /"(?:\\.|[^"\\])*"|\/\/[^\n]*|\/\*[\s\S]*?\*\//g;
  return JSON.parse(raw.replace(quoted, match=>match.startsWith('"')?match:' ')
    .replace(/"(?:\\.|[^"\\])*"|,(?=\s*[}\]])/g, match=>match===','?'':match));
}

export function check(ok, code) {
  if (!ok) throw new Error(code);
}

export function identity(tenant, config = readJsonc()) {
  check(Object.hasOwn(expected,tenant),'TENANT_REQUIRED');
  check(config.account_id===account,'ACCOUNT_MISMATCH');
  for(const [id, values] of Object.entries(expected)){
    const item=id==='bpnm'?config:config.env?.[id];
    const db=item?.d1_databases?.[0], bucket=item?.r2_buckets?.[0];
    check(item && (!item.account_id || item.account_id===account) && item.vars?.ANDROID_TENANT===id &&
      item.routes?.length===1 && item.d1_databases?.length===1 && item.r2_buckets?.length===1 &&
      db?.binding==='DB' && bucket?.binding==='BUCKET' &&
      [item.name,db.database_name,db.database_id,bucket.bucket_name,item.routes[0].pattern].every((v,i)=>v===values[i]),
      'BINDING_MISMATCH');
  }
  const [worker,database,uuid,bucket,domain]=expected[tenant];
  return {tenant,account,worker,database,uuid,bucket,domain};
}

export function remoteIdentity(tenant) {
  const result=identity(tenant);
  for(const folder of new Set([root,process.cwd()])) {
    for(const file of ['wrangler.json','wrangler.toml','.wrangler/deploy/config.json']) {
      check(!existsSync(join(folder,file)), 'AMBIGUOUS_CONFIG');
    }
  }
  check(!process.env.CLOUDFLARE_ACCOUNT_ID || process.env.CLOUDFLARE_ACCOUNT_ID===account,'ACCOUNT_MISMATCH');
  return result;
}

export function cliTarget(args) {
  const remote=args.includes('--remote');
  check(!remote || !args.includes('--local'),'AMBIGUOUS_TARGET');
  const at=args.indexOf('--tenant');
  check(at===args.lastIndexOf('--tenant'),'AMBIGUOUS_TARGET');
  const tenant=at<0?undefined:args[at+1];
  const info=remote?remoteIdentity(tenant):identity(tenant??'bpnm');
  const flags=['--config',resolve(root,'wrangler.jsonc')];
  if(info.tenant==='document-manage') flags.push('--env',info.tenant);
  return {...info,flags};
}

// Only a separate, inventoried staging destination may be used for PR09 commands.
export function destination(tenant, file) {
  const source=remoteIdentity(tenant);
  check(file,'DESTINATION_REQUIRED');
  const cfg=readJsonc(file), db=cfg.d1_databases?.[0], r2=cfg.r2_buckets?.[0];
  const prefix=tenant+'-restore-';
  check(cfg.account_id===source.account && cfg.name?.startsWith(prefix) &&
    (!cfg.vars?.ANDROID_TENANT || cfg.vars.ANDROID_TENANT===tenant) &&
    !db?.preview_database_id && !r2?.preview_bucket_name &&
    !cfg.env && !cfg.routes?.length && !cfg.route && cfg.d1_databases?.length===1 && cfg.r2_buckets?.length===1 &&
    db?.binding==='DB' && r2?.binding==='BUCKET' && db.database_name?.startsWith(prefix) &&
    r2.bucket_name?.startsWith(prefix) && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/.test(db.database_id) &&
    !Object.values(expected).some(e=>e.includes(db.database_id)) &&
    db.database_id===process.env.TARGET_D1_UUID && db.database_name===process.env.TARGET_D1_NAME &&
    cfg.name===process.env.TARGET_WORKER && r2.bucket_name===process.env.TARGET_R2_BUCKET, 'UNSAFE_DESTINATION');
  return {database:db.database_name,bucket:r2.bucket_name,flags:['--config',resolve(file)]};
}
