import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, CalendarClock, CheckCircle2, ChevronRight, CloudUpload, RefreshCw, ShieldCheck } from 'lucide-react';
import type { DrivePreferences, DriveView } from '../../../server/routes/driveBackup.ts';
import { api } from '../services/api.ts';
import { useLanguage } from '../context/LanguageContext.tsx';
import { formatSystemDateTime } from '../utils/dateTime.ts';
import { formatFileSize } from '../utils/fileSize.ts';
import { driveStatus } from '../utils/driveStatus.ts';
import { DriveHistory } from './DriveHistory.tsx';
import { LocalRecovery } from './LocalRecovery.tsx';

const date=(t?:number)=>t?formatSystemDateTime(new Date(t).toISOString()):'—';
const plan=({folderUrl,frequency,weekday,time,revision,enabled,includeSource}:DriveView):DrivePreferences=>
  ({folderUrl,frequency,weekday,time,revision,enabled,includeSource});

// Keep one observer across all management tabs. A late GET must not replace a
// newer save, or give a false green status after the browser goes offline.
export function useDriveMonitor(admin:boolean){
  const [saved,setSaved]=useState<DriveView>();
  const [unavailable,setUnavailable]=useState(false);
  const request=useRef(0);
  const accept=useCallback((data:DriveView)=>{
    request.current++;
    setSaved(data);
    setUnavailable(false);
  },[]);
  const refresh=useCallback(async()=>{
    if(!admin)return;
    const id=++request.current;
    try{
      const result=await api.driveSchedule();
      if(id===request.current)accept(result);
    }catch{if(id===request.current)setUnavailable(true);}
  },[admin,accept]);
  const running=!!saved?.running;
  useEffect(()=>{
    if(!admin){setSaved(undefined);setUnavailable(false);return;}
    function offline(){request.current++;setUnavailable(true);}
    void refresh();
    const timer=setInterval(()=>{if(!document.hidden && navigator.onLine)void refresh();},running?10000:30000);
    window.addEventListener('offline',offline);
    window.addEventListener('online',refresh);
    window.addEventListener('focus',refresh);
    return ()=>{
      request.current++;
      clearInterval(timer);
      window.removeEventListener('offline',offline);
      window.removeEventListener('online',refresh);
      window.removeEventListener('focus',refresh);
    };
  },[admin,refresh,running]);
  // Never display "connected" from an empty or older response without proof.
  const warning=unavailable?'DRIVE_UNAVAILABLE':saved?.warning ??
    (saved && (!saved.configured?'NOT_CONFIGURED':!saved.folderUrl?'NO_FOLDER':!saved.heartbeat?'WAITING_FOR_SIGNAL':undefined));
  return {saved,warning,refresh,accept,unavailable};
}

type Monitor=ReturnType<typeof useDriveMonitor>;
export function DriveSignal({monitor,open}:{monitor:Monitor;open?:()=>void}){
  const {t}=useLanguage();
  const {saved,warning}=monitor;
  const loading=!saved && !warning;
  const state=driveStatus(t,warning);
  const text=loading?t.driveChecking:state.label;
  const tone=loading?'loading':!warning?'ok':warning==='SIGNAL_DELAYED'?'delayed':'warning';
  const icon=loading?<RefreshCw size={17}/>:warning?<AlertTriangle size={18}/>:<CheckCircle2 size={18}/>;
  const content=<>
    {icon}
    <span>
      <strong>Google Drive · {text}</strong>
      {saved?.heartbeat && <small>{t.driveLastSignal} · {date(saved.heartbeat)} (UTC+7)</small>}
      {!open && warning && <span className="drive-hint">{state.hint}</span>}
    </span>
  </>;
  if(open)return <button type="button" className="drive-signal drive-shortcut" data-tone={tone}
    onClick={open} title={t.driveTitle}>
    {content}<ChevronRight size={17} aria-hidden="true"/>
  </button>;
  return <div className="drive-signal drive-detail" data-tone={tone} role={warning?'alert':'status'}>
    {content}
  </div>;
}

export function DriveSchedule({monitor}:{monitor:Monitor}){
  const {t,tf,language}=useLanguage();
  const {saved,unavailable}=monitor;
  const [draft,setDraft]=useState<DrivePreferences>();
  const form=draft??(saved && plan(saved));
  const [busy,setBusy]=useState(false);
  const [notice,setNotice]=useState('');
  const [error,setError]=useState('');
  const dirty=!!(form && saved && JSON.stringify(form)!==JSON.stringify(plan(saved)));
  const change=(next:Partial<DrivePreferences>)=>{
    if(form)setDraft({...form,...next});
    setError('');setNotice('');
  };
  useEffect(()=>{
    if(location.hash==='#drive-heading')document.getElementById('drive-heading')?.scrollIntoView();
  },[]);
  const pending=saved?.running?.id || (saved?.manual?'queue':saved?.sourcePending?'source':undefined);
  async function submit(action:'save'|'queue'|'source'|'full'){
    if(!form || busy)return;
    if(action==='full' && !window.confirm(t.driveFullConfirm))return;
    if(action==='save' && pending && !window.confirm(t.driveCancelPending))return;
    setBusy(true);setError('');setNotice('');
    try{
      const result=await api.driveSchedule(action==='save'?{action,plan:form,cancel:pending}:{action,revision:form.revision});
      monitor.accept(result);setDraft(undefined);setNotice(action==='save'?t.driveSaved:'');
    }catch(e){
      const code=e instanceof Error?e.message:'';
      setError(code==='JOB_BUSY'?t.driveBusy:code==='BAD_FOLDER'?t.driveInvalid:code==='PLAN_CONFLICT'?t.driveConflict:
        code==='NOT_CONFIGURED'?t.driveSetup:t.driveScheduleFailed);
    }finally{setBusy(false);}
  }
  const source=saved?.lastSource && saved.folderUrl.endsWith('/'+saved.lastSource.folderId)?saved.lastSource:undefined;
  const sourceCurrent=!!source && source.revision===saved?.sourceVersion;
  const last=saved?.last && saved.folderUrl.endsWith('/'+saved.last.folderId)?saved.last:undefined;
  const stats=saved?.running?.stats??last?.stats;
  const checks=saved?.verification;
  const checked=last?.drill && (!checks || (!checks.pending && !checks.issue) ||
    last.drill.verifiedAt>=(last.checkedAt??last.completed))?last.drill:undefined;
  const picker=useRef<HTMLInputElement>(null);
  async function importProof(file?:File){
    if(!file || busy || !last?.manifest || !saved)return;
    setBusy(true);setError('');setNotice('');
    try{
      if(file.name!=='drive-proof.json' || file.size>2048)throw Error();
      const proof=JSON.parse(await file.text());
      // Never forward arbitrary files, keys, or the full restore report.
      if(!proof || proof.id!==last.id || proof.manifest!==last.manifest || proof.tenant!==saved.tenant ||
        ![proof.mac,proof.tableHash,proof.fileHash].every(h=>typeof h==='string' && /^[a-f0-9]{64}$/.test(h)) ||
        ![proof.records,proof.files,proof.warnings,proof.verifiedAt].every(Number.isSafeInteger) ||
        typeof proof.targetId!=='string' || !/^[a-f0-9-]{36}$/.test(proof.targetId) ||
        Object.keys(proof).length!==11)throw Error();
      monitor.accept(await api.driveSchedule({action:'verify',proof,revision:saved.revision}));
      setNotice(t.driveProofAccepted);
    }catch{setError(t.driveProofError);}finally{setBusy(false);}
  }
  const weekdays=Array.from({length:7},(_,i)=>new Intl.DateTimeFormat(language,{weekday:'long',timeZone:'UTC'})
    .format(new Date(Date.UTC(2024,0,7+i))));
  return <section className="backup-panel drive-schedule" aria-labelledby="drive-heading">
    <header>
      <CalendarClock size={19} aria-hidden="true"/>
      <h3 id="drive-heading">{t.driveTitle}</h3>
      {saved && <span className="drive-state">{saved.enabled?t.driveOn:t.driveOff}</span>}
      <button type="button" className="kt-icon" disabled={busy} title={t.backupRetry} aria-label={t.backupRetry}
        onClick={()=>{if(!dirty || window.confirm(t.driveDiscard)){setNotice('');setError('');setDraft(undefined);void monitor.refresh();}}}>
        <RefreshCw size={15}/>
      </button>
    </header>
    <DriveSignal monitor={monitor}/>
    {saved?.tenant==='document-manage' && <LocalRecovery dataAt={last?.started}/>}
    {form && saved && <>
      <p>{t.driveExplanation}</p>
      {saved.incremental && <div className="drive-increment">
        <strong><ShieldCheck size={17} aria-hidden="true"/>{t.driveIncrement}</strong>
        <small>{t.driveIncrementHint}</small>
        {stats && <dl aria-live="polite">
          <div><dt>{t.driveAdded}</dt><dd>{stats.added}</dd></div>
          <div><dt>{t.driveReused}</dt><dd>{stats.reused}</dd></div>
          <div><dt>{t.driveSent}</dt><dd>{formatFileSize(stats.bytesSent)}</dd></div>
          <div><dt>{t.driveSql}</dt><dd>{stats.sqlSent} / {stats.sqlSent+stats.sqlReused}</dd></div>
        </dl>}
        {saved.running?.stats?<p role="status">{tf('driveIncrementRunning',{files:saved.running.files,size:formatFileSize(saved.running.bytes)})}</p>:
          last?.checkedAt?<p>{last.unchanged?t.driveUnchanged:t.drivePointCreated} · {date(last.checkedAt)}</p>:
          <p>{t.driveBaseline}</p>}
      </div>}
      <fieldset disabled={busy}>
        <label>{t.driveDestination}
          <input type="url" className="form-input" maxLength={500} autoComplete="off"
            value={form.folderUrl} onChange={e=>change({folderUrl:e.target.value})}
            placeholder="https://drive.google.com/drive/folders/…"/>
        </label>
        <div className="drive-options">
          <label>{t.driveInterval}
            <select className="form-input" value={form.frequency}
              onChange={e=>change({frequency:e.target.value as DrivePreferences['frequency']})}>
              <option value="hourly">{t.driveHourly}</option>
              <option value="daily">{t.driveDaily}</option>
              <option value="weekly">{t.driveWeekly}</option>
            </select>
          </label>
          {form.frequency==='weekly' && <label>{t.driveWeekday}
            <select className="form-input" value={form.weekday} onChange={e=>change({weekday:Number(e.target.value)})}>
              {weekdays.map((label,i)=><option key={i} value={i}>{label}</option>)}
            </select>
          </label>}
          {form.frequency==='hourly'?<label>{t.driveMinute}
            <select className="form-input" value={form.time.slice(-2)}
              onChange={e=>change({time:form.time.slice(0,3)+e.target.value})}>
              {Array.from({length:60},(_,i)=>String(i).padStart(2,'0')).map(mm=><option key={mm}>{mm}</option>)}
            </select>
          </label>:<label>{t.driveTime} · UTC+7
            <input type="time" className="form-input" value={form.time} onChange={e=>change({time:e.target.value})}/>
          </label>}
        </div>
        <label className="drive-enable">
          <input type="checkbox" checked={form.enabled} disabled={!form.enabled && (!saved.configured || !form.folderUrl.trim())}
            onChange={e=>change({enabled:e.target.checked})}/>
          {t.driveEnable}
        </label>
        <div className="drive-source">
          <label className="drive-enable">
            <input type="checkbox" checked={form.includeSource!==false}
              onChange={e=>change({includeSource:e.target.checked})}/>
            {t.driveSourceEnable}
          </label>
          <small>{t.driveSourceNote}</small>
          {saved.sourceVersion && <div className="backup-meta">
            <span>{t.driveVersion}</span><code title={saved.sourceVersion}>{saved.sourceVersion.slice(0,10)}</code>
            {sourceCurrent && <strong>{t.driveSourceSaved}</strong>}
          </div>}
        </div>
        <div className="backup-meta">
          <button type="button" className="kt-btn kt-btn--primary" disabled={unavailable || !dirty || !form.time || (form.enabled && !form.folderUrl.trim())}
            onClick={()=>submit('save')}>{t.driveSave}</button>
          <button type="button" className="kt-btn kt-btn--secondary" onClick={()=>submit('queue')}
            disabled={unavailable || dirty || !saved.configured || !saved.folderUrl || !!pending}>
            <CloudUpload size={16}/>{t.driveNow}
          </button>
          {saved.sourceVersion && !sourceCurrent && <button type="button" className="kt-btn kt-btn--secondary"
            disabled={unavailable || dirty || !saved.configured || !saved.folderUrl || !!pending} onClick={()=>submit('source')}>
            {t.driveSourceNow}
          </button>}
        </div>
      </fieldset>
      {dirty && <p>{t.driveUnsaved}</p>}
      {saved.configured && <dl>
        <div><dt>{t.driveCopy}</dt><dd>{date(last?.completed)}</dd></div>
        <div><dt>{t.driveSourceCopy}</dt><dd>{date(source?.completed)}</dd></div>
      </dl>}
      {saved.running && !saved.running.stats && <p role="status">{saved.running.source && t.driveSourceCopy+' · '}{tf('driveRunning',{count:saved.running.parts})}</p>}
      {!saved.running && pending && <p role="status">{t.driveQueued}</p>}
      {saved.error && <aside role="alert">{t.driveFailure} · {date(saved.failedAt)} · {saved.error}</aside>}
      {saved.sourceError && <aside role="alert">{t.driveSourceCopy} · {date(saved.sourceFailedAt)} · {saved.sourceError}</aside>}
      {source && <div className="backup-meta">
        <strong>{t.driveSourceCopy}</strong>
        <code title={source.revision}>{source.revision.slice(0,10)}</code><span>{formatFileSize(source.bytes)}</span>
        <code>{saved.tenant}-{source.id}</code>
      </div>}
      {last && <div className="backup-meta">
        <code>{last.id}</code>
        <span>{tf('backupMetrics',{records:last.records,files:last.count,size:formatFileSize(last.bytes)})}</span>
        {checked?<span className="drive-drill">{checked.automatic?t.driveAutoVerified:t.driveProofAccepted} · {date(checked.verifiedAt)} · {tf('driveProofWarnings',{count:checked.warnings})}</span>:
          checks?.pending?null:
          <span>{t.driveUnverified}</span>}
      </div>}
      {saved.incremental && checks && <div className="drive-auto" aria-live="polite">
        <strong><ShieldCheck size={17} aria-hidden="true"/>{t.driveAutoTitle}</strong>
        <span>{checks.pending?tf('driveAutoPending',{count:checks.pending}):checks.issue?t.driveAutoIssue:t.driveAutoReady}</span>
        {checks.last && <small>{t.driveAutoLast} · {date(checks.last.at)} · {tf('driveProofWarnings',{count:checks.last.warnings})}</small>}
        {checks.issue && <span className="drive-auto-issue">{checks.issue}
          {checks.retryAt && <> · {t.driveAutoRetry} {date(checks.retryAt)}</>}</span>}
        {checks.failed>0 && <small>{tf('driveAutoFailedCount',{count:checks.failed})} · {checks.lastError?.code} · {date(checks.lastError?.at)}</small>}
        <small>{t.driveAutoHelp}</small>
      </div>}
      <DriveHistory saved={saved}/>
      {saved.incremental && <details className="drive-verify">
        <summary>{t.driveProofTitle}</summary>
        {!checks && <p>{t.driveAutoNotInstalled}</p>}
        <p>{t.driveProofHint}</p>
        {last?.manifest && <p>SHA-256 · <code>{last.manifest}</code></p>}
        <div className="backup-meta">
          {last?.manifest && <>
            <input hidden type="file" ref={picker} accept=".json" onChange={e=>{
              const file=e.target.files?.[0];e.target.value='';void importProof(file);
            }}/>
            <button type="button" className="kt-btn kt-btn--secondary" disabled={busy || unavailable || dirty || !!pending}
              onClick={()=>picker.current?.click()}>{t.driveImportProof}</button>
          </>}
          <button type="button" className="kt-btn kt-btn--secondary" disabled={busy || unavailable || dirty || !!pending || !saved.configured || !saved.folderUrl}
            onClick={()=>submit('full')}>{t.driveFull}</button>
        </div>
      </details>}
    </>}
    {notice && <p role="status">{notice}</p>}
    {error && <aside role="alert">{error}</aside>}
  </section>;
}
