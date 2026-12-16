// Built for a disposable local process. No network listener, no external services.
import { createServer } from 'node:http';
import { app } from '../../src/server/index.ts';
import { defaultUsers } from '../../src/server/db/persistence.ts';
import { setSeedDataset } from '../../src/server/db/seed.ts';
import { __createNodeDatabaseForTests } from '../../src/server/db/database.ts';
import { getStoredFile } from '../../src/server/utils/fileStorage.ts';
import { DatabaseSync } from 'node:sqlite';
import { writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';

const dir=process.env.DATA_DIR!;
const operation=process.argv[2];
const path=join(dir,'app.db');
const hash=(bytes:ArrayBuffer)=>createHash('sha256').update(Buffer.from(bytes)).digest('hex');
const password=(role:string)=>role==='admin'?'AdminTest@2026':'UserTest@2026';
const json=(body:object,method='POST')=>({method,body:JSON.stringify(body),headers:{'content-type':'application/json'}});
const request=async(token:string,url:string,init:RequestInit={},expected=200)=>{
  const headers=new Headers(init.headers);
  if(token)headers.set('Authorization','Bearer '+token);
  const res=await app.request('/api/'+url,{...init,headers});
  assert.equal(res.status,expected,url.split('/')[0]+' '+res.status);
  return res;
};
const get=async(token:string,url:string,init?:RequestInit,status?:number)=>(await request(token,url,init,status)).json() as Promise<any>;
const login=async(username:string)=>(await get('','auth/login',json({username,password:password(username)}))).token;
const create=(token:string,number:string,title:string,security_level='Thường')=>get(token,'documents',
  json({document_number:number,title,doc_type:'incoming',security_level,issue_date:'2026-01-10'}),201);

if(operation==='fixture'){
  assert(!existsSync(path));
  setSeedDataset({users:defaultUsers.map(user=>({...user,password:password(user.username),must_change_password:false}))});
  const token=await login('admin');
  const doc=await create(token,'THU-100','Hồ sơ kiểm chứng tiếng Việt','Mật');
  const contract=await get(token,'contracts',json({contract_number:'HD-790',title:'Hợp đồng kiểm chứng',party_a:'A',party_b:'B',
    value:9123,currency:'VND',start_date:'2026-01-01',signed_date:'2026-01-01',contract_type:'service'}),201);
  const trash=await create(token,'THU-101','Hồ sơ đã chuyển vào thùng rác');
  const shared=await create(token,'THU-102','Hồ sơ dùng chung');
  const legacy=await create(token,'THU-103','Hồ sơ lưu trữ cũ');
  const lost=await create(token,'THU-104','Hồ sơ cần phục hồi');
  writeFileSync(join(dir,'ids.json'),JSON.stringify({doc:doc.id,contract:contract.id,trash:trash.id,shared:shared.id,legacy:legacy.id,lost:lost.id}),{flag:'wx'});
} else {
  assert(existsSync(join(dir,'verified.json')) && existsSync(path));
  const db=new DatabaseSync(path,{readOnly:true});
  assert(db.prepare("SELECT value FROM meta WHERE key='legacy_import'").get());
  const config=(key:string)=>JSON.parse((db.prepare('SELECT value FROM app_config WHERE key=?').get(key) as any).value);
  const byNumber=(n:string)=>db.prepare('SELECT * FROM documents WHERE document_number=?').get(n) as any;
  const doc=byNumber('THU-100');
  if(operation==='serve'){
    db.close();
    const server=createServer(async(req,res)=>{
      const data:Buffer[]=[];
      for await(const chunk of req)data.push(chunk);
      const headers=new Headers();
      for(const [k,v] of Object.entries(req.headers))if(typeof v==='string')headers.set(k,v);
      if(req.method!=='GET' && req.url!=='/api/auth/login'){res.writeHead(403);res.end();return;}
      const result=await app.fetch(new Request('http://127.0.0.1'+req.url,{
        method:req.method,headers,body:data.length?Buffer.concat(data):undefined,
      }));
      res.writeHead(result.status,Object.fromEntries(result.headers));
      res.end(Buffer.from(await result.arrayBuffer()));
    });
    server.listen(0,'127.0.0.1',()=>console.log((server.address() as any).port));
    process.stdin.on('end',()=>server.close());
    process.stdin.resume();
  }else{
  const token=await login('admin');
  if(operation==='restart'){
    const saved=byNumber('THU-901');
    assert.equal((await get(token,'documents/'+saved.id)).title,'Đã sửa và lưu bền vững');
    console.log('RESTART_OK');
  }else{
    const user=await login('user');
    const found=await get(token,'search?q='+encodeURIComponent('kiểm chứng'));
    assert(found.documents.some((d:any)=>d.id===doc.id && d.title===doc.title));
    assert(found.contracts.some((c:any)=>c.contract_number==='HD-790' && c.value===9123));
    assert.equal((await get(token,'documents/'+doc.id)).title,'Hồ sơ kiểm chứng tiếng Việt');
    await request(user,'documents/'+doc.id,{},403);
    assert(!(await get(user,'search?q=THU-100')).documents.some((d:any)=>d.id===doc.id));
    const list=(await get(token,'attachments/document/'+doc.id+'?versions=1')).attachments;
    assert.equal(list.length,2);
    for(const a of list){
      assert.equal(a.file_key,a.version===1?'uploads/old.pdf':'uploads/current.pdf');
      const bytes=await (await request(token,'files/'+a.file_key)).arrayBuffer();
      assert.equal(hash(bytes),a.sha256);
      await request(user,'files/'+a.file_key,{},403);
    }
    const trash=await get(token,'trash');
    // Exercise the actual Cloudflare fallback via the D1 adapter, with no R2 write binding.
    for(const key of [byNumber('THU-103').file_key,'uploads/inline.pdf']){
      const legacy=await getStoredFile(key,{DB:__createNodeDatabaseForTests(db)});
      assert(legacy?.body instanceof Uint8Array);
      assert.equal(Buffer.from(legacy.body).toString(),'%PDF-văn bản cũ');
    }
    assert(trash.documents.some((d:any)=>d.document_number==='THU-101'));
    await request(user,'trash',{},403);
    assert((await get(token,'audit-logs')).some((r:any)=>r.entity_id===doc.id));
    assert((await get(token,'history/document/'+doc.id)).history.some((r:any)=>r.action==='create'));
    for(const [key,url] of [['settings','categories/settings'],['categories','categories'],['currencies','categories/currencies']])
      assert.deepEqual(await get(token,url),config(key));
    const lost=byNumber('THU-104');
    if(!lost.deleted_at){
      assert.equal((await get(token,'documents/'+lost.id)).title,'Hồ sơ cần phục hồi');
      assert.equal(await (await request(token,'files/'+lost.file_key)).text(),'%PDF-recover-lost');
    }
    const record=await create(token,'THU-901','Kiểm tra ghi');
    await get(token,'documents/'+record.id,json({title:'Đã sửa và lưu bền vững',expected_revision:record.revision},'PATCH'));
    console.log('APP_OK');
  }
  db.close();
  }
}
