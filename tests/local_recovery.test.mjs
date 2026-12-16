import {afterEach,describe,expect,it} from 'vitest';
import {createHash,randomBytes} from 'node:crypto';
import {existsSync,mkdtempSync,mkdirSync,realpathSync,readdirSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {driveAdmin} from '../src/server/routes/driveBackup.ts';
import {fetchAs} from './setup.ts';
import {selectRecovery,verifyLink} from '../scripts/google-drive/open-local-recovery.mjs';

const origin='https://document-manage.tungcv.vn';
const key=randomBytes(32);
const env={ANDROID_TENANT:'document-manage',DRIVE_MANIFEST_KEY:key.toString('hex'),
  DRIVE_AGENT_SECRET:'a'.repeat(64),DRIVE_ARCHIVE_KEY:'b'.repeat(64),
  DB:{prepare(){throw Error('must not query D1')}},BUCKET:{}};
const init=(body,site=origin)=>({method:'POST',headers:{Origin:site,'Content-Type':'application/json'},body:JSON.stringify(body)});
const request=(body,bindings=env,from=origin,host=origin)=>
  driveAdmin.request(host+'/local-recovery',init(body,from),bindings);
async function issue(source){
  const r=await request({source});
  expect(r.status).toBe(200);
  expect(r.headers.get('Cache-Control')).toContain('no-store');
  const t=await r.json();
  expect(Object.keys(t).sort()).toEqual(['expires','nonce','proof','source']);
  expect(JSON.stringify(t)).not.toContain(env.DRIVE_MANIFEST_KEY);
  return {link:['sgii-recovery://open',t.source,t.expires,t.nonce,t.proof].join('/'),...t};
}

const temps=[];
afterEach(()=>{for(const dir of temps.splice(0))rmSync(dir,{recursive:true,force:true});});
function installation(){
  const dir=realpathSync(mkdtempSync(join(tmpdir(),'sgii-recovery-test-')));
  temps.push(dir);
  const home=join(dir,'launcher'),verifier=join(dir,'verifier'),folder=join(dir,'offline');
  for(const d of [home,verifier,folder,join(home,'opened')])mkdirSync(d);
  const file=join(folder,'Khoi-phuc-SGII.mjs');
  writeFileSync(file,'synthetic fixture');
  const digest=createHash('sha256').update('synthetic fixture').digest('hex');
  writeFileSync(join(home,'installation.json'),JSON.stringify({folder,digest}));
  writeFileSync(join(verifier,'verifier.json'),JSON.stringify({tenant:'document-manage',keys:verifier}));
  writeFileSync(join(verifier,'document-manage.signature.hex'),key.toString('hex'));
  return {home,verifier,file};
}

describe('SGII admin local restore launch',()=>{
  it('denies signed-out and non-admin callers before issuing any ticket',async()=>{
    for(const [user,status] of [[null,401],['user_viewer',403]]){
      const r=await fetchAs(user,'/api/admin/drive-backup/local-recovery',init({source:'drive'}));
      expect(r.status).toBe(status);
    }
  });
  it('rejects other tenants, hosts, cross-origin, missing secrets and unsupported inputs',async()=>{
    const body={source:'disk'};
    expect((await request(body,{...env,ANDROID_TENANT:'bpnm'})).status).toBe(404);
    expect((await request(body,env,origin,'https://example.com')).status).toBe(404);
    expect((await request(body,env,'https://example.com')).status).toBe(403);
    expect((await request(body,{...env,DRIVE_MANIFEST_KEY:undefined})).status).toBe(503);
    for(const invalid of [{...body,path:'test'},{source:'DuPhong'},{source:'drive',auto:true},{}])
      expect((await request(invalid)).status).toBe(400);
  });
  for(const [source,mode] of [['disk','D'],['drive','Drive']]){
    it('maps '+source+' once to a fixed interactive tool without invoking it',async()=>{
      const {home,verifier,file}=installation();
      const {link,nonce}=await issue(source);
      expect(selectRecovery([link],home,verifier)).toEqual({file,mode});
      expect(existsSync(join(home,'opened',nonce))).toBe(true);
      expect(()=>selectRecovery([link],home,verifier)).toThrow();
      expect(readdirSync(join(home,'opened'))).toHaveLength(1);
    });
  }
  it('refuses stale, altered and extra arguments and a different local key',async()=>{
    const {link,expires}=await issue('disk');
    expect(()=>verifyLink([link],key,expires)).toThrow('EXPIRED');
    expect(()=>verifyLink([link],key,expires-120001)).toThrow('EXPIRED');
    expect(()=>verifyLink([link],randomBytes(32))).toThrow();
    for(const args of [[],[link,'--restore-local'],[link+'?option=1'],[link+'#x'],[link+'\n'],
      [link.replace('disk','drive')],[link.replace('sgii-recovery','https')],[link.replace('open','other')]])
      expect(()=>verifyLink(args,key)).toThrow();
  });
  it('refuses modified local scripts and a verifier for another tenant',async()=>{
    const {home,verifier,file}=installation();
    const {link}=await issue('drive');
    writeFileSync(file,'changed');
    expect(()=>selectRecovery([link],home,verifier)).toThrow('TOOL_CHANGED');
    writeFileSync(join(verifier,'verifier.json'),JSON.stringify({tenant:'bpnm',keys:verifier}));
    expect(()=>selectRecovery([link],home,verifier)).toThrow('WRONG_TENANT');
    expect(readdirSync(join(home,'opened'))).toHaveLength(0);
  });
});
