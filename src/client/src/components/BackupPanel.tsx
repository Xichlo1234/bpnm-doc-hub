import React, { useEffect, useState } from 'react';
import { ArchiveRestore, Clock3, RefreshCw, TriangleAlert } from 'lucide-react';
import { useLanguage } from '../context/LanguageContext.tsx';
import { api } from '../services/api.ts';
import { formatFileSize } from '../utils/fileSize.ts';
import { formatSystemDateTime } from '../utils/dateTime.ts';
import type { BackupStatus } from '../../../server/utils/backupStatus.ts';

type Copy = Extract<BackupStatus, {state:'ready'}>['copies'][number];
const date = (iso?: string|null) => iso ? formatSystemDateTime(iso) : '—';
export function BackupPanel(){
  const {t,tf}=useLanguage();
  const [data,setData]=useState<BackupStatus | 'error' | null>(null);
  const [cycle,setCycle]=useState(0);
  useEffect(()=>{
    let active=true;
    const read=()=>{
      api.backupStatus().then(result=>{if(active)setData(result);}).catch(()=>{if(active)setData('error');});
    };
    read();
    const timer=setInterval(read,60000);
    return ()=>{ active=false; clearInterval(timer); };
  },[cycle]);
  const tenant=data && data!=='error' ? data.tenant : null;
  const view=data && data!=='error' && data.state==='ready' ? data : null;
  const copies=view?.copies??[];
  const good=copies.find(c=>c.state==='restored');
  const latest=(key:'restoredAt'|'verifiedAt')=>date(copies.map(c=>c[key]).filter(Boolean).sort().at(-1));
  const statuses={created:t.backupCreated,verified:t.backupVerified,restored:t.backupRestored,excluded:t.backupExcluded,started:t.backupStarted};
  const labels={'ĐẠT':t.backupPass,'CHƯA KIỂM CHỨNG':t.backupUnknown,'KHÔNG ĐẠT':t.backupFail,'CHỜ DUYỆT':t.backupWaiting};
  const alerts={schedule:t.backupSchedule,old:tf('backupOld',{hours:view?.maxAgeHours??24}),drill:t.backupDrill,failed:t.backupIssue};
  const meta=(c: Copy)=><>
    <code>{c.id}</code>
    <span>{c.environment==='local'? t.backupLocal : t.backupProtected}</span>
    {c.records!==undefined && <span>{tf('backupMetrics',{records:c.records,files:(c.files??0)+(c.legacy??0),size:formatFileSize(c.bytes??0)})}</span>}
    {c.ms!==undefined && <span>{tf('backupTime',{seconds:(c.ms/1000).toFixed(2)})}</span>}
  </>;
  return <section className="backup-panel" aria-label={t.backupTitle}>
    <header>
      <ArchiveRestore size={19} aria-hidden="true"/>
      <h3>{t.backupTitle}</h3>
      {tenant && <strong>{tenant==='document-manage'?'SGII':'BPNM'}</strong>}
      <button type="button" className="kt-icon" aria-label={t.backupRetry} title={t.backupRetry} onClick={()=>setCycle(n=>n+1)}><RefreshCw size={15}/></button>
    </header>
    <div className="backup-point" role="status">
      <span>{t.backupUntil} · UTC+7</span>
      <strong>{good?date(good.dataAt):t.backupNone}</strong>
      {good && <div className="backup-meta">{meta(good)}</div>}
    </div>
    {!view ? <p>{data==='error'?t.backupFailed:!data?'…':data.state==='unconfigured'?t.backupUnconfigured:t.backupEmpty}</p> :
      <>
        {view.alerts.length>0 && <aside role="alert">{view.alerts.map(key=><div key={key}><TriangleAlert size={15}/>{alerts[key]}</div>)}</aside>}
        <dl>
          {[[t.backupLastRun,date(view.lastRun)],[t.backupVerified,latest('verifiedAt')],[t.backupRestored,latest('restoredAt')],
            [t.backupApproval,view.approved?t.backupApproved:t.backupWaiting],
            [t.backupDue,view.reviewedAt?date(new Date(Date.parse(view.reviewedAt)+view.drillDays*86400000).toISOString()):t.backupUnknown]]
            .map(([name,value])=><div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}
        </dl>
        <details>
          <summary>{t.backupEvidence}</summary>
          <ol>{view.rounds.map((status,i)=><li key={i}>{tf('backupRound',{number:i+1})} — {labels[status]}</li>)}</ol>
        </details>
        <details>
          <summary>{t.backupHistory} ({copies.length})</summary>
          {copies.map(c=><article key={c.id}>
            <strong><Clock3 size={14}/> {date(c.dataAt??c.last)} · {statuses[c.state]}</strong>
            <div className="backup-meta">{meta(c)}</div>
            <div className="backup-meta">
              {[c.verifiedAt,c.rebuiltAt,c.restoredAt].map((at,i)=><span key={i}>{tf('backupRound',{number:i+2})} · {at?date(at):t.backupUnknown}</span>)}
            </div>
            {c.error && <strong>{t.backupExcluded} · {c.error}</strong>}
          </article>)}
        </details>
      </>}
    <small>{t.backupScope}</small>
  </section>;
}
