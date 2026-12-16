import React,{useEffect,useId,useRef,useState} from 'react';
import {CloudDownload,ExternalLink,HardDrive,MonitorCheck} from 'lucide-react';
import {useLanguage} from '../context/LanguageContext.tsx';
import {api} from '../services/api.ts';
import {formatSystemDateTime} from '../utils/dateTime.ts';

type Source='disk'|'drive';
type Selection={source:Source} & (
  | {step:'loading'|'error'|'expired'|'requested'}
  | {step:'ready';expires:number;href:string}
);

export function LocalRecovery({dataAt}:{dataAt?:number}){
  const {t}=useLanguage();
  const title=useId(),details=useId();
  const [selection,setSelection]=useState<Selection>();
  const request=useRef(0);
  const buttons=useRef<Partial<Record<Source,HTMLButtonElement|null>>>({});
  const link=useRef<HTMLAnchorElement>(null);
  useEffect(()=>()=>{request.current++},[]);
  useEffect(()=>{
    if(selection?.step!=='ready')return;
    link.current?.focus({preventScroll:true});
    const timer=setTimeout(()=>setSelection({source:selection.source,step:'expired'}),selection.expires-Date.now());
    return ()=>clearTimeout(timer);
  },[selection]);
  async function select(source:Source){
    const id=++request.current;
    setSelection({source,step:'loading'});
    try{
      const ticket=await api.localRecovery(source);
      if(id===request.current)setSelection({source,step:'ready',...ticket});
    }catch{if(id===request.current)setSelection({source,step:'error'});}
  }
  function cancel(){
    request.current++;
    if(selection)buttons.current[selection.source]?.focus();
    setSelection(undefined);
  }
  const labels={disk:t.recoveryDisk,drive:t.recoveryDrive};
  const file=selection?.source==='disk'?'1-Tu-o-D.cmd':'2-Tu-Google-Drive.cmd';
  return <section className="local-recovery" aria-labelledby={title}
    onKeyDown={e=>{if(selection && e.key==='Escape'){e.stopPropagation();cancel();}}}>
    <h4 id={title}><MonitorCheck size={18} aria-hidden="true"/>{t.recoveryTitle}</h4>
    {dataAt!==undefined && Number.isFinite(dataAt) && dataAt>0 && dataAt<=8640000000000000 &&
      <div className="recovery-latest">{t.recoveryLatest} · <time dateTime={new Date(dataAt).toISOString()}>
        {formatSystemDateTime(new Date(dataAt).toISOString())} (UTC+7)</time></div>}
    <p>{t.recoveryHint}</p>
    <div className="recovery-sources">
      {(['disk','drive'] as const).map(source=>{
        const Icon=source==='disk'?HardDrive:CloudDownload;
        return <button key={source} type="button" className="kt-btn kt-btn--secondary"
          ref={el=>{buttons.current[source]=el;}}
          aria-expanded={selection?.source===source} aria-controls={details}
          onClick={()=>selection?.source===source?cancel():void select(source)}>
          <Icon size={18} aria-hidden="true"/>{labels[source]}
        </button>;
      })}
    </div>
    <div id={details} hidden={!selection} className="recovery-confirm">
      {selection && <>
        <strong>{labels[selection.source]}</strong>
        {selection.step==='loading' && <p role="status">{t.recoveryLoading}</p>}
        {selection.step==='error' && <p role="alert">{t.recoveryError}</p>}
        {selection.step==='expired' && <p role="status">{t.recoveryExpired}</p>}
        {selection.step==='requested' && <p role="status">{t.recoveryRequested}</p>}
        {selection.step==='ready' && <p>{t.recoveryPrompt}</p>}
        {selection.step!=='loading' && <small>{t.recoveryFallback} <code>{file}</code></small>}
        <div className="recovery-actions">
          {selection.step==='ready' && <a ref={link} className="kt-btn kt-btn--primary"
            href={selection.href} rel="noreferrer" onClick={event=>{
              const expired=Date.now()>=selection.expires;
              if(expired)event.preventDefault();
              setSelection({source:selection.source,step:expired?'expired':'requested'});
            }}>
            <ExternalLink size={16} aria-hidden="true"/>{t.recoveryOpen}
          </a>}
          {selection.step!=='ready' && selection.step!=='loading' &&
            <button type="button" className="kt-btn kt-btn--secondary" onClick={()=>select(selection.source)}>{t.recoveryRetry}</button>}
          <button type="button" className="kt-btn kt-btn--secondary" onClick={cancel}>
            {selection.step==='requested'?t.close:t.settingsCancel}
          </button>
        </div>
      </>}
    </div>
  </section>;
}
