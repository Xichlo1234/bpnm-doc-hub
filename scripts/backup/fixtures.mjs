import { buildSync } from 'esbuild';
import { join } from 'node:path';
import { writeFileSync as writeFileSyncLocal, mkdtempSync, mkdirSync, copyFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { root, identity, check } from '../lib/tenant.mjs';
import { now, write, makeDir, readJson } from './archive.mjs';
import { sha, diskFiles, fingerprint, openSource } from './snapshot.mjs';

// Two small, valid PDFs so both versions can be opened by a real PDF reader.
function samplePdf(version){
  const content='BT /F1 18 Tf 48 730 Td (Doc Hub - synthetic version '+version+') Tj ET\n';
  const objects=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    '<< /Length '+content.length+' >>\nstream\n'+content+'endstream',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  let data='%PDF-1.4\n',xref='xref\n0 6\n0000000000 65535 f \n';
  for(const [i,obj] of objects.entries()){
    xref+=String(data.length).padStart(10,'0')+' 00000 n \n';
    data+=(i+1)+' 0 obj\n'+obj+'\nendobj\n';
  }
  return data+xref+'trailer\n<< /Root 1 0 R /Size 6 >>\nstartxref\n'+data.length+'\n%%EOF\n';
}

export function buildApp(dir){
  const bundle=join(dir,'app.mjs');
  buildSync({entryPoints:[join(root,'scripts/backup/application.ts')],bundle:true,format:'esm',platform:'node',
    target:'node24',outfile:bundle,logLevel:'silent'});
  return bundle;
}
export function appTest(bundle,dir,action){
  const p=spawnSync(process.execPath,['--permission','--allow-fs-read='+bundle,'--allow-fs-read='+dir,
    '--allow-fs-read='+join(root,'migrations'),'--allow-fs-write='+dir,bundle,action],
    {encoding:'utf8',windowsHide:true,cwd:root,timeout:60000,env:{SystemRoot:process.env.SystemRoot,
      AUTH_SECRET:randomBytes(32).toString('hex'),DATA_DIR:dir}});
  if(p.status!==0 && process.env.DEBUG_SYNTHETIC==='1')console.error(p.stderr);
  check(p.status===0 && (action==='fixture'||p.stdout.includes(action==='restart'?'RESTART_OK':'APP_OK')),'APP_'+action.toUpperCase());
}

export function fixture(tenant,volume=1001){
  const base=mkdtempSync(join(tmpdir(),'dochub-drill-'));
  const cfg={tenant,source:identity(tenant),environment:'local',timeoutSeconds:180,limitBytes:256*1024*1024,
    keep:30,maxAgeHours:24,intervalHours:24,drillDays:30,faultDays:7};
  for(const name of ['vault','evidence','status','restore','scratch','keyDir','input']){
    cfg[name]=join(base,name);
    makeDir(cfg[name]);
    write(join(cfg[name],'.scope'),tenant+'/local/'+name);
  }
  for(const label of ['cipher','signature','evidence'])write(join(cfg.keyDir,tenant+'.'+label),randomBytes(32));
  write(join(cfg.input,'synthetic.json'),JSON.stringify({tenant,synthetic:true}));
  makeDir(join(base,'escrow'));
  for(const label of ['cipher','signature']){
    const name=tenant+'.'+label;
    copyFileSync(join(cfg.keyDir,name),join(base,'escrow',name));
  }
  const bundle=buildApp(base);
  appTest(bundle,cfg.input,'fixture');
  const ids=readJson(join(cfg.input,'ids.json'));
  const db=new DatabaseSync(join(cfg.input,'app.db'));
  const folder=join(cfg.input,'uploads');
  mkdirSync(folder,{recursive:true});
  function file(name,content) {
    const key='uploads/'+name+'.pdf',data=Buffer.from(content);
    writeFileSyncLocal(join(cfg.input,key),data,{flag:'wx'});
    return {key,hash:sha(data),size:data.length};
  }
  for(const [name,version] of [['old',1],['current',2]]){
    const {key,hash,size}=file(name,samplePdf(version));
    db.prepare('INSERT INTO file_uploads (key,uploaded_by,original_name,size,mime_type,sha256,created_at,attached_at,stored_at) VALUES (?,?,?,?,?,?,?,?,?)')
      .run(key,'admin_root',name+'.pdf',size,'application/pdf',hash,now(),now(),now());
    db.prepare('INSERT INTO attachments (id,series_id,record_type,record_id,file_key,original_name,size,mime_type,sha256,version,is_current,uploaded_by,uploaded_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .run('att'+version,'versions','document',ids.doc,key,name+'.pdf',size,'application/pdf',hash,version,Number(version===2),'admin_root',now());
    if(version===2)db.prepare("UPDATE documents SET file_key=?,file_size=?,file_name='current.pdf',file_type='application/pdf' WHERE id=?").run(key,size,ids.doc);
  }
  const shared=file('shared','%PDF-shared');
  db.prepare('UPDATE documents SET file_key=?, google_drive_url=? WHERE id=?').run(shared.key,'https://drive.google.com/file/d/synthetic/view',ids.shared);
  db.prepare('UPDATE contracts SET file_key=? WHERE id=?').run(shared.key,ids.contract);
  db.prepare('UPDATE documents SET file_key=?,deleted_at=?,deleted_by=? WHERE id=?').run(file('trash','%PDF-trash').key,now(),'admin_root',ids.trash);
  db.prepare('UPDATE documents SET file_key=? WHERE id=?').run(file('lost','%PDF-recover-lost').key,ids.lost);
  const bytes=Buffer.from('%PDF-văn bản cũ'),key='uploads/legacy.pdf';
  db.prepare('UPDATE documents SET file_key=? WHERE id=?').run(key,ids.legacy);
  db.prepare('INSERT INTO uploaded_files VALUES (?,?,?,?,?)').run(key,'legacy.pdf','application/pdf',bytes.length,'');
  for(const [idx,chunk] of [bytes.toString('base64').slice(0,8),bytes.toString('base64').slice(8)].entries())
    db.prepare('INSERT INTO file_chunks VALUES (?,?,?,?)').run(key,idx,2,chunk);
  db.prepare('INSERT INTO uploaded_files VALUES (?,?,?,?,?)').run('uploads/inline.pdf','inline.pdf','application/pdf',bytes.length,bytes.toString('base64'));
  db.close();
  for(let i=5;i<volume;i++)file('padding-'+i,'%PDF-'+i);
  write(join(base,'config.json'),JSON.stringify(cfg));
  return {base,cfg,bundle,ids};
}

export function advance(cfg,point){
  const db=new DatabaseSync(join(cfg.input,'app.db'));
  db.prepare("UPDATE documents SET notes=? WHERE document_number='THU-100'").run('Mốc '+point);
  if(point===3)db.prepare("UPDATE documents SET deleted_at=? WHERE document_number='THU-104'").run(now());
  db.close();
}
// No SQL exporter or manifest data: this evidence is only consumed AFTER recovery.
export function oracle(path){
  const db=openSource(join(path,'app.db'));
  try {
    return {rows:fingerprint(db),files:diskFiles(join(path,'uploads')),
      documents:db.prepare('SELECT id,document_number,title,notes,deleted_at,file_key FROM documents ORDER BY id').all(),
      rights:db.prepare('SELECT id,role,status,can_access_labor_contracts,can_access_confidential_documents FROM users ORDER BY id').all(),
      contracts:db.prepare('SELECT id,contract_number,value,file_key FROM contracts ORDER BY id').all(),
      versions:db.prepare('SELECT record_id,file_key,version,sha256 FROM attachments ORDER BY id').all()};
  }finally{db.close();}
}
