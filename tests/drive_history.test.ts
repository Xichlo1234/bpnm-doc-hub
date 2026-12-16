import {afterEach,describe,it,expect} from 'vitest';
import {randomUUID} from 'node:crypto';
import {__createNodeDatabaseForTests} from '../src/server/db/database.ts';
import {initial} from '../src/server/utils/driveParts.ts';
import {logBackup,logInterrupted,logManual,readHistory} from '../src/server/utils/driveHistory.ts';
import type {State} from '../src/server/routes/driveBackup.ts';
import {verificationKey} from '../src/server/utils/driveVerification.ts';

const tenant='document-manage';
const previous=():State=>({
  revision:randomUUID(),enabled:true,frequency:'weekly',weekday:1,time:'23:00',changed:1,editor:'admin',
  manual:false,folderUrl:'https://drive.google.com/drive/folders/PrivateFolder',
  last:{id:randomUUID(),started:10,completed:20,checkedAt:20,records:34,count:34,bytes:560,
    point:{manifest:'a'.repeat(64),keyId:'private',root:'secret'},folderId:'PrivateFolder'},
  lastSource:{id:randomUUID(),revision:'b'.repeat(40),hash:'c'.repeat(64),completed:12,
    keyId:'private',parts:3,bytes:40,folderId:'PrivateFolder'}
});
const {DatabaseSync}=(process as any).getBuiltinModule('node:sqlite');
const databases:{close:()=>void}[]=[];
afterEach(()=>{for(const db of databases.splice(0))db.close();});
function harness(s:State){
  const sqlite=new DatabaseSync(':memory:');
  databases.push(sqlite);
  sqlite.exec('CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
  const db=__createNodeDatabaseForTests(sqlite);
  const put=sqlite.prepare('INSERT OR REPLACE INTO meta VALUES (?,?)');
  const r={state:s,old:JSON.stringify(s),rows:[] as {key:string;value:string}[]};
  function save(){
    for(const row of r.rows.splice(0))put.run(row.key,row.value);
    r.old=JSON.stringify(s);
  }
  return {r,db,save,put};
}

describe('history upgrade and ownership',()=>{
  it('preserves existing receipts and old releases when a new source release is the first event',async()=>{
    const s=previous(),last=s.last!;
    s.verification={epoch:randomUUID(),registered:2,issued:1,handled:1,failed:0,attempt:0};
    const {r,db,save,put}=harness(s);
    const key=verificationKey(tenant,s.verification,1);
    const proof={id:last.id,verifiedAt:35,warnings:0,records:34,files:34,tenant,manifest:last.point!.manifest,mac:'secret'};
    put.run(key,JSON.stringify({checkedAt:20,run:last.id,proof}));
    const old=await readHistory(db,tenant,s,'verify');
    expect(old.entries[0].verification?.status).toBe('verified');
    expect(JSON.stringify(old)).not.toMatch(/secret|private|epoch|ticket|mac|folder/i);
    const source={...s.lastSource!,completed:60,id:randomUUID(),revision:'d'.repeat(40)};
    s.lastSource=source;
    logBackup(r,tenant,{source,id:source.id,started:41,index:4,pos:initial(),chain:'',keyId:'private'});
    save();
    expect(await readHistory(db,tenant,s,'verify')).toEqual(old);
    expect((await readHistory(db,tenant,s,'source')).entries.map(x=>x.revision)).toEqual([source.revision,'b'.repeat(40)]);
    expect((await readHistory(db,tenant,s,'data')).entries[0].id).toBe(last.id);
    await expect(readHistory(db,'bpnm',s,'verify')).rejects.toThrow('MISSING_HISTORY');
    put.run(key,JSON.stringify({checkedAt:20,run:last.id,proof:{...proof,files:1}}));
    await expect(readHistory(db,tenant,s,'data')).rejects.toThrow('UNRELATED_RECEIPT');
  });

  it('keeps a retained manual verification with the original point, never with a later reuse or a cancellation',async()=>{
    const s=previous();
    Object.assign(s.last!,{unchanged:true,checkedAt:61,drill:{verifiedAt:48,warnings:1}});
    const {r,db,save}=harness(s);
    s.manual=true;
    logInterrupted(r,tenant,90);
    save();
    const page=await readHistory(db,tenant,s,'data');
    expect(page.entries.map(x=>x.result)).toEqual(['cancelled','unchanged','saved']);
    expect(page.entries.map(x=>x.manual?.at)).toEqual([undefined,undefined,48]);
    logManual(r,tenant,110,0);
    save();
    expect((await readHistory(db,tenant,s,'data')).entries.map(x=>x.manual?.at)).toEqual([undefined,110,48]);
    const checks=await readHistory(db,tenant,s,'verify');
    expect(checks.entries.map(x=>x.at)).toEqual([61,20]);
    expect(checks.entries.map(x=>x.verification?.warnings)).toEqual([0,1]);
  });

  it('does not merge or skip entries if a newer run arrives between pages',async()=>{
    const s=previous(),{r,db,save}=harness(s);
    for(let i=1;i<=12;i++){s.manual=true;logInterrupted(r,tenant,30+i);save();}
    const page=await readHistory(db,tenant,s,'data');
    expect(page.before).toBe(6);
    logInterrupted(r,tenant,99);save();
    const more=await readHistory(db,tenant,s,'data',page.before);
    expect(more.entries.map(x=>x.at)).toEqual([34,33,32,31,20]);
    expect(more.before).toBeUndefined();
  });
});
