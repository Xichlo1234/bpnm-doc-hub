import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';

describe('Google Drive schedule and offline recovery with fake Google services',()=>{
  for(const tenant of ['document-manage','bpnm']){
    it(tenant+' checks the real Apps Script source against the application and restores from Drive alone',()=>{
      const report=execFileSync(process.execPath,['--test','scripts/google-drive/checks.mjs'],{
        encoding:'utf8',timeout:105000,windowsHide:true,env:{...process.env,NODE_OPTIONS:'',NODE_TEST_CONTEXT:undefined,SYNTHETIC_DRIVE_TENANT:tenant}
      });
      expect(report).toContain(tenant+' source offline 6 records 1001 objects 2 legacy 0 differences');
      expect(report).toContain(tenant+' incremental offline 1001 files 0 differences');
      expect(report).toContain(tenant+' auto verifier delivered 3 proofs with no retained plaintext');
      expect(report).toMatch(tenant==='document-manage'?/pass 26\b/:/pass 25\b/);
      if(tenant==='document-manage')expect(report).toContain('SGII latest mirror verified offline');
      expect(report).toMatch(/skipped 0\b/);
    },110000);
  }
});
