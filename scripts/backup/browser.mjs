import { chromium } from 'playwright-core';
import { createServer } from 'vite';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { root, check } from '../lib/tenant.mjs';
import { sha } from './snapshot.mjs';
import { readJson } from './archive.mjs';

export async function openBrowser(){
  const server=await createServer({server:{host:'127.0.0.1',port:54561},logLevel:'error'});
  await server.listen();
  const url=server.resolvedUrls.local[0];
  let browser;
  try {
    browser=await chromium.launch({channel:process.env.TEST_BROWSER||'chrome',args:['--disable-background-networking']});
  } catch(err){await server.close(); throw err;}
  return {
    async close(){await browser.close();await server.close();},
    async test(bundle,dir,expected){
      const p=spawn(process.execPath,['--permission','--allow-fs-read='+bundle,'--allow-fs-read='+dir,
        '--allow-fs-read='+join(root,'migrations'),'--allow-fs-write='+dir,bundle,'serve'],
        {windowsHide:true,env:{SystemRoot:process.env.SystemRoot,AUTH_SECRET:randomBytes(32).toString('hex'),DATA_DIR:dir}});
      const page=await browser.newPage();
      page.setDefaultTimeout(12000);
      try{
        const port=Number(await Promise.race([once(p.stdout,'data').then(([data])=>data.toString().trim()),once(p,'exit').then(()=>0),
          new Promise(resolve=>setTimeout(()=>resolve(0),12000).unref())]));
        check(port>0 && port<65536,'APP_PORT');
        const local='http://127.0.0.1:'+port;
        const ctx=page.context();
        const downloads=new Map();
        await ctx.route('**/*',async r=>{
          const path=r.request().url();
          if(!path.startsWith(url))return r.abort();
          if(!path.startsWith(url+'api/'))return r.continue();
          const response=await r.fetch({url:local+new URL(path).pathname+new URL(path).search,maxRedirects:0});
          if(r.request().isNavigationRequest() && path.includes('/api/files/')){
            downloads.set(path,{status:response.status(),hash:sha(await response.body())});
          }
          await r.fulfill({response});
        });
        const target=expected.documents.find(d=>d.document_number==='THU-100');
        await page.goto(url+'documents/'+target.id);
        await page.locator('.login-input').first().fill('admin');
        await page.locator('.login-input').last().fill('AdminTest@2026');
        await page.locator('button[type=submit]').click();
        await page.locator('.attachments-panel .attachment-name').first().waitFor();
        await page.locator('.attachments-panel-header button').first().click();
        for (const v of expected.versions){
          const link=page.locator('.attachment-name[href="/api/files/'+v.file_key+'"]');
          await link.waitFor();
          // Follow the real same-origin download link with the signed session cookie.
          await link.evaluate(a=>a.target='_self');
          const response=page.waitForResponse(r=>r.request().isNavigationRequest() && r.url().endsWith('/api/files/'+v.file_key));
          await link.click();
          const file=await response;
          const download=downloads.get(file.url());
          if(process.env.DEBUG_SYNTHETIC==='1')console.log('download',file.status(),download?.status,download?.hash===v.sha256);
          check(download?.status===200 && download.hash===v.sha256,'UI_FILE_HASH');
          if(v===expected.versions.at(-1)) break;
          await page.goto(url+'documents/'+target.id);
          await page.locator('.attachments-panel .attachment-name').first().waitFor();
          await page.locator('.attachments-panel-header button').first().click();
        }
        return true;
      }catch(e){
        if(process.env.DEBUG_SYNTHETIC==='1')console.error(e.message);
        throw new Error('UI_FILES');
      }finally{await page.context().unrouteAll({behavior:'wait'});await page.close(); p.stdin.end();p.kill();}
    }
  };
}
