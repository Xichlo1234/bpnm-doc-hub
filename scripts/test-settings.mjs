// Browser regression suite on an ephemeral, loopback-only server with synthetic fixtures.
import { chromium } from 'playwright-core';
import { createServer } from 'vite';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';

const before = process.argv.includes('--before');
const sizes = [[1920,1080],[1366,768],[1280,720],[1024,768],[768,1024],[390,844],[320,568]];
const tabs = ['doc_types','agencies','departments','personnel','contract_config','alert_settings','currencies','users','audit','trash'];
const out = process.env.SETTINGS_EVIDENCE_DIR || 'docs/design/recovery-admin/' + (before ? 'before' : 'after');
mkdirSync(out, {recursive:true});
process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'sgii-test-data-'));
process.env.SEED_DEMO='1';
const server = await createServer({server:{host:'127.0.0.1', port:53910}, logLevel:'error'});
await server.listen();
const url = server.resolvedUrls.local[0];
const browser = await chromium.launch({channel: process.env.TEST_BROWSER || 'chrome', args:['--disable-background-networking']});
const checks = [];
const errors = [];
try {
  for (const role of ['admin','user']) {
    const page=await browser.newPage({viewport:{width:1280,height:720}});
    const device=await page.context().newCDPSession(page);
    page.setDefaultTimeout(10000);
    await page.route('**/*', r=>r.request().url().startsWith(url)?r.continue():r.abort());
    page.on('pageerror',e=>errors.push(e.message));
    page.on('request',r=>{
      if(role==='user' && /\/api\/(admin|trash|users|audit-logs)\b/.test(r.url())) errors.push('unauthorised request');
    });
    await page.goto(url+'settings/doc_types?lang=vi');
    await page.locator('.login-input').first().fill(role);
    await page.locator('.login-input').last().fill(role==='admin'?'AdminTest@2026':'UserTest@2026');
    await page.locator('button[type=submit]').click();
    const buttons=page.locator('.kt-settings-tab');
    await buttons.first().waitFor();
    if(!before){
      assert.equal(await page.locator('.drive-signal').count(),0);
      if(role==='admin'){
        await page.locator('.header-notifications > button').click();
        await page.locator('a.drive-notification[href="/settings/alert_settings#drive-heading"]').waitFor();
        await page.locator('.header-notifications > button').click();
      }
    }
    const allowed=tabs.slice(0,role==='admin'?10:7);
    assert.equal(await buttons.count(),allowed.length);
    for (const lang of ['vi','en','km']) {
      await page.locator('.kt-account').click();
      await page.locator('.user-menu-language select').selectOption(lang);
      await page.keyboard.press('Escape');
      for (const theme of ['dark','light']) {
        if (await page.locator('html').getAttribute('data-theme')!==theme) {
          await page.locator('.kt-account').click();
          await page.locator('.kt-account-item').first().click();
          await page.keyboard.press('Escape');
        }
        assert.equal(await page.locator('html').getAttribute('data-theme'),theme);
        for (const [width,height] of sizes) {
          for(const zoom of width>=1024?[1,1.25,1.5]:[1]){
            // Desktop page zoom changes the CSS viewport and device pixel ratio.
            const viewport={width:Math.floor(width/zoom),height:Math.floor(height/zoom)};
            await page.setViewportSize(viewport);
            await device.send('Emulation.setDeviceMetricsOverride',{...viewport,deviceScaleFactor:zoom,mobile:false});
            await page.mouse.move(0,0);
            await buttons.evaluateAll(async list=>{
              await document.fonts.ready;
              await Promise.all(list.flatMap(el=>el.getAnimations().map(a=>a.finished.catch(()=>{}))));
            });
            const stamp=[role,lang,theme,width,height,zoom].join('-');
            const metrics=await buttons.evaluateAll(list=>{
              const nav=list[0].parentElement, box=nav.getBoundingClientRect();
              return {client:nav.clientWidth,scroll:nav.scrollWidth,columns:list.filter(n=>n.offsetTop===list[0].offsetTop).length,
                fail:list.flatMap((b,i)=>{
                  const r=b.getBoundingClientRect(), l=b.querySelector('span');
                  return r.x<box.x-1||r.right>box.right+1||r.height<44||b.scrollWidth>b.clientWidth+1||l.scrollWidth>l.clientWidth+1||l.scrollHeight>l.clientHeight+1||b.disabled?[{i,h:r.height,w:r.width,x:r.x,right:r.right,label:[l.scrollWidth,l.clientWidth,l.scrollHeight,l.clientHeight]}]:[];
                })};
            });
            if(!before && lang==='vi' && viewport.width===1280){
              const nav=await page.locator('.sidebar-nav .kt-nav-top').first().boundingBox();
              assert(nav && await buttons.evaluateAll((list,max)=>list.every(el=>el.offsetHeight<=max),nav.height),stamp);
            }
            checks.push({stamp,...metrics});
            if(!before && (metrics.scroll>metrics.client+1||metrics.fail.length)) errors.push(stamp);
            if(!before) {
              // Exercise the native controls, real router and app state at every size.
              for(const [i,tab] of allowed.entries()) {
                const button=buttons.nth(i);
                await button.click();
                assert.equal(await button.getAttribute('aria-pressed'),'true',stamp+' '+tab);
                assert.equal(new URL(page.url()).pathname,'/settings/'+tab);
                assert.equal(await page.locator('.settings-content').getAttribute('data-section'),tab);
                assert.ok(await page.locator('.settings-content > *').count());
                if(tab==='alert_settings') assert.equal(await page.locator('.backup-panel:not(.drive-schedule)').count(),role==='admin'?1:0);
                assert.equal(await page.locator('.drive-signal').count(),tab==='alert_settings' && role==='admin'?1:0);
                if(tab==='alert_settings' && role==='admin'){
                  const save=page.locator('.settings-content form button[type=submit]');
                  await save.scrollIntoViewIfNeeded();
                  await save.click({trial:true});
                }
              }
              await buttons.first().click();
            }
            if(zoom===1 && lang==='vi' && (role==='admin' && theme==='light'||role==='user'&&theme==='dark'&&width===390)){
              await page.locator('.settings-workspace').evaluateAll(all=>all[0]?.scrollTo(0,0));
              const png=await page.screenshot({path:join(out,stamp+'.png')});
              assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [width,height],stamp);
            }
          }
        }
      }
    }
    if(!before){
      if(role==='admin'){
        await page.locator('.kt-account').click();
        await page.locator('.user-menu-language select').selectOption('vi');
        await page.keyboard.press('Escape');
        await buttons.nth(tabs.indexOf('alert_settings')).click();
        const panel=page.locator('.drive-schedule');
        await panel.locator('.drive-signal[role=alert]').waitFor();
        assert.equal(await panel.locator('.drive-signal .drive-hint').count(),1);
        assert.match(await panel.locator('.drive-signal').innerText(),/Chưa cấu hình kết nối/);
        const link=panel.locator('input[type=url]');
        const save=panel.locator('.kt-btn--primary');
        const frequency=panel.locator('select').first();
        await link.fill('https://example.org/drive/folders/invalid');
        await save.click();
        await panel.locator('aside[role=alert]').waitFor();
        const folder='https://drive.google.com/drive/folders/SyntheticExampleFolderOnly';
        await link.fill(folder+'?usp=sharing');
        await frequency.selectOption('hourly');
        await panel.locator('select').last().selectOption('35');
        await frequency.selectOption('weekly');
        await panel.locator('select').last().selectOption('5');
        await panel.locator('input[type=time]').fill('02:35');
        await save.click();
        await panel.locator('[role=status]').waitFor();
        await page.reload();
        await link.waitFor();
        assert.equal(await link.inputValue(),folder);
        assert.equal(await frequency.inputValue(),'weekly');
        assert.equal(await panel.locator('input[type=time]').inputValue(),'02:35');
        assert.equal(await panel.locator('select').last().inputValue(),'5');
        const toggles=panel.locator('input[type=checkbox]');
        assert.equal(await toggles.count(),2);
        assert(await toggles.first().isDisabled());
        assert(await toggles.last().isChecked());
        await toggles.last().uncheck();
        await save.click();
        await panel.locator('[role=status]').waitFor();
        await page.reload();
        await link.waitFor();
        assert.equal(await toggles.last().isChecked(),false);
        assert.equal(await frequency.inputValue(),'weekly');
        assert.equal(await panel.locator('input[type=time]').inputValue(),'02:35');
        assert.equal(await panel.locator('select').last().inputValue(),'5');
        for(const [width,height] of [[1280,950],[390,1150],[320,1150]]){
          await page.setViewportSize({width,height});
          await device.send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
          await panel.evaluate(el=>el.scrollIntoView({block:'center'}));
          assert(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
          await panel.screenshot({path:join(out,'drive-'+width+'.png')});
        }
        const endpoint='**/api/admin/drive-backup';
        let warning,incremental=false,drill,verification,tenant='bpnm';
        const receipt={id:'fake-id',folderId:folder.split('/').at(-1),count:1001,bytes:123450,records:6,
          started:Date.UTC(2026,11,16,12,48,48),completed:Date.now(),
          stats:{added:0,reused:1001,bytesSent:0,sqlSent:0,sqlReused:5},checkedAt:Date.now(),manifest:'a'.repeat(64),unchanged:true};
        await page.route(endpoint,r=>{
          if(r.request().method()==='POST'){
            assert.equal(r.request().postDataJSON().action,'verify');
            drill={verifiedAt:Date.now(),warnings:0};
          }
          if(warning==='FETCH_FAILED')return r.fulfill({status:503,json:{code:'UNAVAILABLE'}});
          return r.fulfill({json:{configured:true,enabled:false,frequency:'weekly',weekday:5,time:'02:35',
            incremental,verification,tenant,last:incremental?{...receipt,drill}:undefined,
            folderUrl:folder,revision:'synthetic',manual:false,includeSource:false,warning,
            heartbeat:warning==='WAITING_FOR_SIGNAL'?undefined:Date.now()}});
        });
        for(const [code,label,tone] of [
          ['WAITING_FOR_SIGNAL','Chưa nhận tín hiệu','warning'],
          ['NO_FOLDER','Chưa kết nối thư mục','warning'],
          ['DRIVE_ACCESS','Không truy cập được thư mục','warning'],
          ['DRIVE_BLOCK_MISSING','Thiếu hoặc sai dữ liệu trên Drive','warning'],
          ['VERIFY_FAILED','Chưa kiểm chứng được bản sao','warning'],
          ['VERIFY_DELAYED','Chờ kiểm chứng quá 24 giờ','warning'],
          ['SIGNAL_DELAYED','Tín hiệu chậm','delayed'],
          ['NO_SIGNAL','Mất kết nối','warning'],
          [undefined,'Đã kết nối','ok'],
          ['FETCH_FAILED','Không kiểm tra được kết nối','warning'],
          [undefined,'Đã kết nối','ok']
        ]){
          warning=code;
          await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
          const detail=panel.locator('.drive-signal[data-tone='+tone+']').filter({hasText:label});
          await detail.waitFor();
          assert.equal(await detail.getAttribute('role'),code?'alert':'status');
          assert.equal(await page.locator('.drive-signal').count(),1);
          assert(await detail.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
          if(!code)assert((await detail.innerText()).includes('UTC+7'));
          if(code==='NO_SIGNAL' || !code)await panel.screenshot({path:join(out,'signal-'+tone+'.png')});
        }
        incremental=true;
        await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
        await panel.locator('.drive-increment').waitFor();
        assert((await panel.locator('.drive-increment').innerText()).includes('1001'));
        assert((await panel.locator('.drive-increment').innerText()).includes('dữ liệu không đổi'));
        await panel.locator('.drive-verify summary').click();
        const input=panel.locator('input[type=file]');
        await input.setInputFiles({name:'wrong.json',mimeType:'application/json',buffer:Buffer.from('{}')});
        await panel.getByText(/Biên bản không hợp lệ/).waitFor();
        assert(!drill);
        const proof={tenant:'bpnm',id:receipt.id,manifest:receipt.manifest,verifiedAt:Date.now(),targetId:'a'.repeat(36),
          records:6,files:1001,tableHash:'b'.repeat(64),fileHash:'c'.repeat(64),warnings:0,mac:'d'.repeat(64)};
        await input.setInputFiles({name:'drive-proof.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(proof))});
        await panel.locator('.drive-drill').waitFor();
        verification={pending:2,issue:'DRIVE_SYNC',failed:0,retryAt:Date.now()+300000};
        await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
        await panel.locator('.drive-auto').filter({hasText:'Đang chờ kiểm chứng · 2 lượt'}).waitFor();
        assert((await panel.locator('.drive-auto').innerText()).includes('DRIVE_SYNC'));
        verification={pending:0,failed:0,last:{at:Date.now(),warnings:0}};
        drill={verifiedAt:Date.now(),warnings:0,automatic:true};
        await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
        await panel.locator('.drive-drill').filter({hasText:'Đã kiểm chứng tự động'}).waitFor();
        const history=panel.locator('.drive-history');
        const historyUrl='**/api/admin/drive-backup/history?*';
        let reads=0,offline=false,empty=false;
        const at=Date.UTC(2026,11,16,11,30,16);
        const saved={at,started:at-70000,id:'a'.repeat(36),run:'b'.repeat(36),digest:'c'.repeat(64),result:'saved',
          files:34,records:34,bytes:38419825,mode:'incremental',stats:{added:0,reused:34,bytesSent:244736,sqlSent:3,sqlReused:2}};
        const verified={...saved,verification:{automatic:true,status:'verified',at:at+135000,warnings:0}};
        const retry={...saved,run:'e'.repeat(36),at:at-3600000,started:at-3690000,result:'unchanged',
          stats:{added:0,reused:34,bytesSent:0,sqlSent:0,sqlReused:5},
          verification:{automatic:true,status:'retry',retryAt:at+500000,attempt:1,error:'DRIVE_SYNC'}};
        await page.route(historyUrl,r=>{
          reads++;
          assert.equal(r.request().method(),'GET');
          if(offline)return r.fulfill({status:503,json:{}});
          const params=new URL(r.request().url()).searchParams;
          const kind=params.get('kind'),older=params.get('before');
          const entries=empty?[]:kind==='source'?[{result:'saved',at,revision:'a'.repeat(40),bytes:5102000,id:saved.id}]:
            kind==='verify'?[verified,retry,{...saved,verification:{status:'failed',automatic:true,error:'LOCAL_STORAGE',at}}]:
            older?[{at:at-86400000,run:saved.run,result:'failed',error:'DRIVE_WRITE'}]:[verified,retry];
          return r.fulfill({json:{kind,entries,total:kind==='data'?3:entries.length,before:kind==='data'&&!older?2:undefined}});
        });
        const toggle=history.locator('.dh-toggle');
        assert.equal(await toggle.getAttribute('aria-expanded'),'false');
        assert.equal(reads,0);
        await toggle.click();
        const categories=history.locator('.dh-categories button');
        const rows=history.locator('.dh-row');
        await rows.first().filter({hasText:'Đã kiểm chứng tự động'}).waitFor();
        await rows.first().locator('summary').click();
        await rows.first().getByText('239.0 KB',{exact:true}).waitFor();
        assert((await history.innerText()).includes('18:30:16'));
        assert((await history.innerText()).includes('18:32:31'));
        assert((await history.innerText()).includes('3 / 5'));
        const initialReads=reads;
        await Promise.all([page.waitForResponse(r=>r.url().endsWith('/api/admin/drive-backup')),
          page.evaluate(()=>window.dispatchEvent(new Event('focus')))]);
        assert.equal(reads,initialReads);
        for(const [width,height] of [[320,2080],[1280,1240]]){
          await page.setViewportSize({width,height});
          await device.send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
          assert(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
          await panel.evaluate(el=>el.scrollIntoView({block:'center'}));
          await panel.screenshot({path:join(out,'incremental-'+width+'.png')});
          await history.screenshot({path:join(out,'history-'+width+'.png')});
          assert(await history.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
        }
        await history.locator('.dh-pages button').last().click();
        await rows.filter({hasText:'DRIVE_WRITE'}).waitFor();
        await history.locator('.dh-pages button').first().click();
        await rows.first().filter({hasText:'Đã kiểm chứng tự động'}).waitFor();
        await categories.nth(1).click();
        await rows.filter({hasText:'LOCAL_STORAGE'}).waitFor();
        await categories.nth(2).click();
        await history.getByText('aaaaaaaaaa',{exact:true}).waitFor();
        offline=true;
        await history.locator('.kt-icon').click();
        await history.locator('[role=alert]').waitFor();
        offline=false;empty=true;
        await history.locator('.kt-icon').click();
        await history.getByText('Chưa có lịch sử trong mục này.').waitFor();
        await toggle.click();
        await page.unroute(historyUrl);
        const recovery=panel.locator('.local-recovery');
        assert.equal(await recovery.count(),0);
        const openUrl='**/api/admin/drive-backup/local-recovery';
        const requested=[];
        let failOpen=false;
        await page.route(openUrl,r=>{
          assert.equal(r.request().method(),'POST');
          const body=r.request().postDataJSON();
          assert.deepEqual(Object.keys(body),['source']);
          requested.push(body.source);
          return failOpen?r.fulfill({status:503,json:{code:'NOT_CONFIGURED'}}):r.fulfill({json:{
            source:body.source,expires:Date.now()+90000,nonce:'67644c8e-9597-4a80-b0f5-3514b20f0e8b',proof:'b'.repeat(64)
          }});
        });
        tenant='document-manage';
        await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
        await recovery.waitFor();
        assert.match(await recovery.locator('time').innerText(),/19:48:48/);
        assert.match(await recovery.innerText(),/tự tìm bản sao mới nhất/);
        assert.equal(requested.length,0);
        const disk=recovery.getByRole('button',{name:'Phục hồi từ ổ D',exact:true});
        const drive=recovery.getByRole('button',{name:'Phục hồi từ Google Drive',exact:true});
        const open=recovery.getByRole('link',{name:'Mở trên Windows'});
        await disk.click();
        await open.waitFor();
        assert.match(await open.getAttribute('href'),/^sgii-recovery:\/\/open\/disk\//);
        assert.equal(await recovery.locator('code').innerText(),'1-Tu-o-D.cmd');
        await page.keyboard.press('Escape');
        assert.equal(await open.count(),0);
        assert(await disk.evaluate(el=>el===document.activeElement));
        await drive.click();
        await open.waitFor();
        assert.match(await open.getAttribute('href'),/^sgii-recovery:\/\/open\/drive\//);
        assert.equal(await recovery.locator('code').innerText(),'2-Tu-Google-Drive.cmd');
        for(const width of [1280,390,320]){
          await page.setViewportSize({width,height:950});
          await device.send('Emulation.setDeviceMetricsOverride',{width,height:950,deviceScaleFactor:1,mobile:false});
          assert(await recovery.evaluate(el=>el.scrollWidth<=el.clientWidth+1 &&
            [...el.querySelectorAll('.kt-btn')].every(b=>b.scrollWidth<=b.clientWidth+1 && b.offsetHeight>=44)));
          await recovery.screenshot({path:join(out,'sgii-recovery-'+width+'.png')});
        }
        // The test records the browser hand-off but never starts a real desktop app.
        await open.evaluate(el=>el.addEventListener('click',e=>e.preventDefault(),{once:true}));
        await open.click();
        await recovery.locator('[role=status]').filter({hasText:'nhập 1'}).waitFor();
        assert.equal(await open.count(),0);
        failOpen=true;
        await disk.click();
        await recovery.locator('[role=alert]').waitFor();
        assert.equal(await open.count(),0);
        assert.deepEqual(requested,['disk','drive','disk']);
        tenant='bpnm';
        await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
        await recovery.waitFor({state:'detached'});
        await page.unroute(openUrl);
        await page.unroute(endpoint);
        await buttons.first().click();
      }
      if(role==='admin' && process.env.SYNTHETIC_BACKUP_STATUS){
        const raw=readFileSync(process.env.SYNTHETIC_BACKUP_STATUS,'utf8');
        const {readBackupStatus}=await server.ssrLoadModule('/@fs/'+process.cwd().replaceAll('\\','/')+'/src/server/utils/backupStatus.ts');
        const state=await readBackupStatus({ANDROID_TENANT:'document-manage',BACKUP_STATUS:{get:async()=>raw}});
        assert.ok(state.copies.every(c=>c.environment==='local'));
        await page.route('**/api/admin/backup-status',r=>r.fulfill({json:state}));
        await page.locator('.kt-account').click();
        await page.locator('.user-menu-language select').selectOption('vi');
        await page.keyboard.press('Escape');
        for(const [width,height] of [[1280,900],[390,1100]]){
          await page.setViewportSize({width,height});
          await device.send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
          await buttons.nth(5).click();
          await page.locator('.backup-point code').waitFor();
          assert.equal(await page.locator('.backup-point code').textContent(),state.copies[0].id);
          await page.locator('.backup-panel details').first().locator('summary').click();
          await page.locator('.backup-panel:not(.drive-schedule)').screenshot({path:join(out,'status-'+width+'.png')});
          await buttons.first().click();
        }
      }
      await buttons.first().focus();
      await page.keyboard.press('Tab');
      await page.keyboard.press('Enter');
      await page.locator('.settings-content[data-section=agencies]').waitFor();
      await page.goBack();
      await page.locator('.settings-content[data-section=doc_types]').waitFor();
      await page.goForward();
      await page.locator('.settings-content[data-section=agencies]').waitFor();
      await page.reload();
      await page.locator('.settings-content[data-section=agencies]').waitFor();
      for(const tab of role==='admin'?['bad']:['bad','users','audit','trash']){
        await page.goto(url+'settings/'+tab);
        await page.locator('.settings-content[data-section=doc_types]').waitFor();
        await page.waitForURL('**/settings/doc_types');
      }
    }
    await page.close();
  }
} finally {
  writeFileSync(join(out,'measurements.json'),JSON.stringify({checks,errors},null,2)+'\n');
  await browser.close();
  await server.close();
}
console.log('Settings matrix',checks.length,'layouts',errors.length,'errors');
assert.equal(checks.length,180);
assert.deepEqual(errors,[]);
