import React, { useEffect, useState } from 'react';
import { CalendarClock, CloudUpload, RefreshCw } from 'lucide-react';
import type { DrivePreferences, DriveView } from '../../../server/routes/driveBackup.ts';
import { api } from '../services/api.ts';
import { useLanguage } from '../context/LanguageContext.tsx';
import { formatSystemDateTime } from '../utils/dateTime.ts';
import { formatFileSize } from '../utils/fileSize.ts';

const date=(t?:number)=>t?formatSystemDateTime(new Date(t).toISOString()):'—';
const plan=({folderUrl,frequency,weekday,time,revision,enabled,includeSource}:DriveView):DrivePreferences=>
  ({folderUrl,frequency,weekday,time,revision,enabled,includeSource});

export function DriveSchedule(){
  const {t,tf,language}=useLanguage();
  const [saved,setSaved]=useState<DriveView>();
  const [form,setForm]=useState<DrivePreferences>();
  const [busy,setBusy]=useState(false);
  const [notice,setNotice]=useState('');
  const [error,setError]=useState('');
  const [refresh,setRefresh]=useState(0);
  const dirty=!!(form && saved && JSON.stringify(form)!==JSON.stringify(plan(saved)));
  const change=(next:Partial<DrivePreferences>)=>{
    if(form)setForm({...form,...next});
    setError('');setNotice('');
  };
  useEffect(()=>{
    if(busy)return;
    let active=true;
    async function read(){
      try{
        const data=await api.driveSchedule();
        if(active){
          setSaved(data);
          if(!dirty){setForm(plan(data));setError('');}
        }
      }catch{if(active)setError(t.backupFailed);}
    }
    void read();
    const timer=setInterval(read,saved?.running?10000:30000);
    return ()=>{active=false;clearInterval(timer);};
  },[busy,dirty,refresh,language,!!saved?.running]);
  const pending=saved?.running?.id || (saved?.manual?'queue':saved?.sourcePending?'source':undefined);
  async function submit(action:'save'|'queue'|'source'){
    if(!form || busy)return;
    if(action==='save' && pending && !window.confirm(t.driveCancelPending))return;
    setBusy(true);setError('');setNotice('');
    try{
      const result=await api.driveSchedule(action==='save'?{action,plan:form,cancel:pending}:{action,revision:form.revision});
      setSaved(result);setForm(plan(result));setNotice(action==='save'?t.driveSaved:'');
    }catch(e){
      const code=e instanceof Error?e.message:'';
      setError(code==='JOB_BUSY'?t.driveBusy:code==='BAD_FOLDER'?t.driveInvalid:code==='PLAN_CONFLICT'?t.driveConflict:
        code==='NOT_CONFIGURED'?t.driveSetup:t.driveScheduleFailed);
    }finally{setBusy(false);}
  }
  const source=saved?.lastSource && saved.folderUrl.endsWith('/'+saved.lastSource.folderId)?saved.lastSource:undefined;
  const sourceCurrent=!!source && source.revision===saved?.sourceVersion;
  const last=saved?.last && saved.folderUrl.endsWith('/'+saved.last.folderId)?saved.last:undefined;
  const weekdays=Array.from({length:7},(_,i)=>new Intl.DateTimeFormat(language,{weekday:'long',timeZone:'UTC'})
    .format(new Date(Date.UTC(2024,0,7+i))));
  return <section className="backup-panel drive-schedule" aria-labelledby="drive-heading">
    <header>
      <CalendarClock size={19} aria-hidden="true"/>
      <h3 id="drive-heading">{t.driveTitle}</h3>
      {saved && <span className="drive-state">{saved.enabled?t.driveOn:t.driveOff}</span>}
      <button type="button" className="kt-icon" disabled={busy} title={t.backupRetry} aria-label={t.backupRetry}
        onClick={()=>{if(!dirty || window.confirm(t.driveDiscard)){setNotice('');setForm(undefined);setRefresh(n=>n+1);}}}>
        <RefreshCw size={15}/>
      </button>
    </header>
    {form && saved && <>
      <p>{t.driveExplanation}</p>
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
          <button type="button" className="kt-btn kt-btn--primary" disabled={!dirty || !form.time || (form.enabled && !form.folderUrl.trim())}
            onClick={()=>submit('save')}>{t.driveSave}</button>
          <button type="button" className="kt-btn kt-btn--secondary" onClick={()=>submit('queue')}
            disabled={dirty || !saved.configured || !saved.folderUrl || !!pending}>
            <CloudUpload size={16}/>{t.driveNow}
          </button>
          {saved.sourceVersion && !sourceCurrent && <button type="button" className="kt-btn kt-btn--secondary"
            disabled={dirty || !saved.configured || !saved.folderUrl || !!pending} onClick={()=>submit('source')}>
            {t.driveSourceNow}
          </button>}
        </div>
      </fieldset>
      {dirty && <p>{t.driveUnsaved}</p>}
      {!saved.configured?<p>{t.driveSetup}</p>:<dl>
        <div><dt>Google Apps Script</dt><dd>{saved.heartbeat?date(saved.heartbeat):t.driveWaiting}</dd></div>
        <div><dt>{t.driveCopy}</dt><dd>{date(last?.completed)}</dd></div>
        <div><dt>{t.driveSourceCopy}</dt><dd>{date(source?.completed)}</dd></div>
      </dl>}
      {saved.warning && <aside role="alert">
        <strong>{t.driveAlert}</strong> · {saved.warning==='NO_SIGNAL'?t.driveStale:
          saved.warning==='NO_PROGRESS'?t.driveStalled:t.driveCheck}
      </aside>}
      {saved.running && <p role="status">{saved.running.source && t.driveSourceCopy+' · '}{tf('driveRunning',{count:saved.running.parts})}</p>}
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
        <span>{t.driveUnverified}</span>
      </div>}
    </>}
    {notice && <p role="status">{notice}</p>}
    {error && <aside role="alert">{error}</aside>}
  </section>;
}
