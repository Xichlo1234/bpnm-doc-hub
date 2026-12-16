import React,{useEffect,useId,useState} from 'react';
import {Archive,ChevronDown,ChevronLeft,ChevronRight,Code2,Database,History,RefreshCw,ShieldCheck} from 'lucide-react';
import type {DriveView} from '../../../server/routes/driveBackup.ts';
import type {DriveHistoryPage,HistoryEntry} from '../../../server/utils/driveHistory.ts';
import {api} from '../services/api.ts';
import {useLanguage} from '../context/LanguageContext.tsx';
import {formatSystemDateTime} from '../utils/dateTime.ts';
import {formatFileSize} from '../utils/fileSize.ts';

type Kind=DriveHistoryPage['kind'];
type Result=NonNullable<HistoryEntry['verification']>;
const date=(n:number)=>formatSystemDateTime(new Date(n).toISOString());
const icons={data:Database,verify:ShieldCheck,source:Code2};

function Verification({check}:{check:Result}){
  const {t,tf}=useLanguage();
  const message=check.status==='verified'?(check.automatic?t.driveAutoVerified:t.driveHistoryManual):
    check.status==='pending'?t.driveHistoryPending:check.status==='retry'?tf('driveHistoryRetry',{count:check.attempt??1}):
    check.status==='interrupted'?t.driveHistoryStopped:t.driveHistoryFailed;
  const tone=check.status==='verified'?(check.warnings?'warn':'ok'):check.status==='failed'?'bad':'warn';
  return <span className="dh-proof" data-tone={tone}>
    {message}{check.at && <> · {date(check.at)}</>}
    {check.warnings!==undefined && <> · {tf('driveProofWarnings',{count:check.warnings})}</>}
    {check.error && <> · {check.error}</>}
    {check.retryAt && <> · {t.driveAutoRetry} {date(check.retryAt)}</>}
  </span>;
}

function HistoryRow({item,kind}:{item:HistoryEntry;kind:Kind}){
  const {t,tf}=useLanguage();
  const stats=item.stats;
  const success=item.result==='saved'||item.result==='unchanged';
  const label=item.result==='cancelled'?t.driveHistoryCancelled:item.result==='failed'?t.driveFailure:
    item.result==='unchanged'?t.driveHistorySame:t.driveHistorySaved;
  const tone=success?'ok':item.result==='failed'?'bad':'warn';
  const Icon=icons[kind];
  const metrics=item.files!==undefined && item.records!==undefined?
    tf('backupMetrics',{records:item.records,files:item.files,size:item.bytes===undefined?'—':formatFileSize(item.bytes)}):
    item.bytes===undefined?'':formatFileSize(item.bytes);
  if(!item.id && !item.run && !item.started)return <li className="dh-top dh-brief">
    <strong>{date(item.at)}</strong><span className="dh-chip" data-tone={tone}>{label}</span>
    {item.error && <span data-tone="bad">{item.error}</span>}
  </li>;
  return <li>
    <details className="dh-row">
      <summary>
        <Icon size={16} aria-hidden="true"/>
        <span className="dh-lines">
          <span className="dh-top">
            <strong>{kind==='verify' && t.driveHistoryBackup+' · '}{date(item.at)}</strong>
            {kind!=='verify' && <span className="dh-chip" data-tone={tone}>{label}</span>}
            {item.error && <span data-tone="bad">{item.error}</span>}
          </span>
          {(metrics || item.revision) && <span className="dh-metrics">
            {item.revision && <code>{item.revision.slice(0,10)}</code>}{metrics}
          </span>}
          {item.verification && <Verification check={item.verification}/>}
          {item.manual && <Verification check={item.manual}/>}
          {kind==='data' && success && !item.verification && !item.manual && <span>{t.backupUnknown}</span>}
        </span>
        <ChevronDown size={16} aria-hidden="true"/>
      </summary>
      <dl className="dh-info">
        {item.started && <div><dt>{t.driveHistoryStarted}</dt><dd>{date(item.started)}</dd></div>}
        {item.mode && <div><dt>{t.driveHistoryBackup}</dt><dd>{item.mode==='full'?t.driveHistoryFull:t.driveIncrement}</dd></div>}
        {stats && <>
          <div><dt>{t.driveAdded}</dt><dd>{stats.added}</dd></div>
          <div><dt>{t.driveReused}</dt><dd>{stats.reused}</dd></div>
          <div><dt>{t.driveSent}</dt><dd>{formatFileSize(stats.bytesSent)}</dd></div>
          <div><dt>{t.driveSql}</dt><dd>{stats.sqlSent} / {stats.sqlReused+stats.sqlSent}</dd></div>
        </>}
        {item.revision && <div className="dh-wide"><dt>{t.driveHistoryRevision}</dt><dd><code>{item.revision}</code></dd></div>}
        {item.id && <div className="dh-wide"><dt>{kind==='source'?t.driveHistorySourceId:t.driveHistoryPoint}</dt><dd><code>{item.id}</code></dd></div>}
        {item.run && <div className="dh-wide"><dt>{t.driveHistoryRun}</dt><dd><code>{item.run}</code></dd></div>}
        {item.digest && <div className="dh-wide"><dt>SHA-256</dt><dd><code>{item.digest}</code></dd></div>}
      </dl>
    </details>
  </li>;
}

function HistoryPages({saved}:{saved:DriveView}){
  const {t,tf}=useLanguage();
  const [kind,setKind]=useState<Kind>('data');
  const [stack,setStack]=useState<number[]>([]);
  const [version,reload]=useState(0);
  const [page,setPage]=useState<DriveHistoryPage>();
  const [failed,setFailed]=useState(false);
  const before=stack.at(-1);
  const v=saved.verification;
  // No timer here. Only a new run, result, retry or explicit action can
  // invalidate this page. A Drive heartbeat alone must not read history.
  const stamp=kind==='source'?saved.historyCounts?.source:
    [saved.historyCounts?.[kind],v?.pending,v?.attempt,v?.last?.at,saved.last?.drill?.verifiedAt].join('/');
  useEffect(()=>{
    let live=true;
    setPage(undefined);setFailed(false);
    api.driveHistory(kind,before).then(result=>{
      if(live)setPage(result);
    }).catch(()=>{if(live)setFailed(true);});
    return ()=>{live=false;};
  },[kind,before,version,stamp]);
  const labels={data:t.driveHistoryData,verify:t.driveHistoryVerify,source:t.driveHistorySource};
  return <>
    <div className="dh-tools">
      <div className="dh-categories" role="group" aria-label={t.filter}>
        {(['data','verify','source'] as const).map(id=><button type="button" key={id} aria-pressed={id===kind}
          onClick={()=>{setKind(id);setStack([]);}}>{labels[id]}</button>)}
      </div>
      <button type="button" className="kt-icon" aria-label={t.backupRetry} title={t.backupRetry}
        onClick={()=>{setStack([]);reload(x=>x+1);}}><RefreshCw size={15}/></button>
    </div>
    <div className="dh-meta"><small>{t.driveHistoryNote}</small>
      {page && <strong>{tf('driveHistoryTotal',{count:page.total})}</strong>}</div>
    {failed?<p role="alert">{t.driveHistoryError}</p>:!page?<p role="status">{t.listLoading}</p>:
      !page.entries.length?<p role="status"><Archive size={16} aria-hidden="true"/> {t.driveHistoryEmpty}</p>:
      <ul className="dh-list" aria-label={labels[kind]}>
        {page.entries.map((item,i)=><HistoryRow key={[kind,before,i,item.run,item.at].join('-')} item={item} kind={kind}/>)}
      </ul>}
    {(stack.length>0 || page?.before!==undefined) && <div className="dh-pages">
      <button type="button" className="kt-btn kt-btn--secondary" disabled={!stack.length}
        onClick={()=>setStack(a=>a.slice(0,-1))}><ChevronLeft size={15}/>{t.driveHistoryNewer}</button>
      <button type="button" className="kt-btn kt-btn--secondary" disabled={!page?.before}
        onClick={()=>{if(page?.before)setStack([...stack,page.before]);}}>{t.driveHistoryOlder}<ChevronRight size={15}/></button>
    </div>}
  </>;
}

export function DriveHistory({saved}:{saved:DriveView}){
  const {t}=useLanguage();
  const [open,setOpen]=useState(false);
  const id=useId();
  return <div className="drive-history">
    <button type="button" className="dh-toggle" aria-expanded={open} aria-controls={id} onClick={()=>setOpen(!open)}>
      <History size={18} aria-hidden="true"/><span>{t.driveHistoryTitle}</span><ChevronDown size={17} aria-hidden="true"/>
    </button>
    <div id={id} hidden={!open}>{open && <HistoryPages saved={saved}/>}</div>
  </div>;
}
