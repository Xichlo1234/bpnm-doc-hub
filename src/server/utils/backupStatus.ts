import { z } from 'zod';

const iso = z.iso.datetime();
const count = z.number().int().min(0);
const round = z.enum(['ĐẠT','KHÔNG ĐẠT','CHƯA KIỂM CHỨNG','CHỜ DUYỆT']);
const tenantId = z.enum(['document-manage','bpnm']);
const copySchema = z.object({
  id: z.uuid(), tenant: tenantId, state: z.enum(['started','created','verified','restored','excluded']),
  environment: z.enum(['protected','local']), dataAt: iso.optional(), createdAt: iso.optional(),
  verifiedAt: iso.optional(), restoredAt: iso.optional(), last: iso,
  records: count.optional(), bytes: count.optional(), files: count.optional(), ms: count.optional(),
  legacy: count.optional(), error: z.string().optional(), rebuiltAt: iso.optional(),
}).refine(c => c.state !== 'restored' || !!(c.verifiedAt && c.restoredAt && c.dataAt && c.ms && c.createdAt));
const snapshot = z.object({
  tenant: tenantId, generatedAt: iso, lastRun: iso.nullable(), reviewedAt: iso.nullable(),
  approved: z.boolean(), rounds: z.array(round).length(6),
  maxAgeHours: count.positive(), intervalHours: count.positive(), drillDays: count.positive(),
  copies: z.array(copySchema), warnings: z.array(z.enum(['schedule','old','drill','failed'])).optional(),
});
const reasons = new Set(['SQL_HASH','FILE_MISSING','FILE_HASH','PAGE_HASH','PAGE_MISSING','MANIFEST_MAC','KEY_OR_TENANT',
  'STORE_DENIED','SOURCE_CHANGED','INCOMPLETE','PREFLIGHT','COST_LIMIT','TIMEOUT','ENOSPC','UI_FILES','RESTORE_DIFFERENCE',
  'ISOLATION_FAILED','SOURCE_UNAVAILABLE','SCHEMA_MISMATCH','MANIFEST_CHANGED','ORACLE_DIFFERENCE','APP_CHECK','APP_RESTART']);
export type BackupEnv = {
  ANDROID_TENANT?: string;
  BACKUP_STATUS?: {get: (key:string)=>Promise<string | null>};
};

export async function readBackupStatus(env: BackupEnv | undefined, clock=Date.now()) {
  const tenant=tenantId.safeParse(env?.ANDROID_TENANT).data;
  if (!env?.BACKUP_STATUS) return {state:'unconfigured' as const,tenant};
  if (!tenant) throw new Error('INVALID_TENANT');
  const raw=await env.BACKUP_STATUS.get(tenant+'-status');
  if (raw===null) return {state:'empty' as const,tenant};
  const data=snapshot.parse(JSON.parse(raw));
  const future=(value?: string|null)=>!!value && Date.parse(value)>clock+60000;
  if (data.tenant!==tenant || [data.generatedAt,data.lastRun,data.reviewedAt].some(future)
    || new Set(data.copies.map(c=>c.id)).size!==data.copies.length ||
    data.copies.some(c=>c.tenant!==tenant || [c.last,c.dataAt,c.createdAt,c.verifiedAt,c.rebuiltAt,c.restoredAt].some(future)))
    throw new Error('STATUS_MISMATCH');
  if (!data.copies.length && !data.lastRun) return {state:'empty' as const,tenant};
  const copies=data.copies.map(c=>({...c,error:c.error ? (reasons.has(c.error)?c.error:'CHECK_FAILED'):undefined}))
    .sort((a,b)=>(b.dataAt??b.last).localeCompare(a.dataAt??a.last));
  const best=copies.find(c=>c.state==='restored');
  const overdue=(date:string|null|undefined,hours:number)=>!date || clock-Date.parse(date)>hours*3600000;
  const alerts:Array<'schedule'|'old'|'drill'|'failed'>=[];
  if(overdue(data.lastRun,data.intervalHours))alerts.push('schedule');
  if(overdue(best?.dataAt,data.maxAgeHours))alerts.push('old');
  if(overdue(data.reviewedAt,24*data.drillDays) || data.warnings?.includes('drill'))alerts.push('drill');
  if(copies[0]?.state==='excluded' || data.warnings?.includes('failed'))alerts.push('failed');
  const approved=data.approved && data.rounds.every(r=>r==='ĐẠT') && !alerts.includes('drill') &&
    !alerts.includes('failed') && best?.environment==='protected';
  return {...data,copies,approved:!!approved,alerts,state:'ready' as const};
}
export type BackupStatus = Awaited<ReturnType<typeof readBackupStatus>>;
