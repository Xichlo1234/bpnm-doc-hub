import { execFileSync } from 'node:child_process';
import { createCipheriv, createHash, randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Plugin } from 'vite';
import type { Release } from '../../src/server/utils/driveRelease';

import { packSource } from './source-archive.mjs';
const git = (args: string[]) => execFileSync('git', args, {windowsHide:true,maxBuffer:32*1024*1024});
const sha = (b:Buffer) => createHash('sha256').update(b).digest('hex');

// Only ciphertext is put in either static directory. The one-build transport
// key lives outside the assets and is imported only by the Worker entrypoint.
export function sealSource(zip:Buffer,revision:string,targets:string[],chunkSize=1536*1024): Release {
  if(zip.length>16*1024*1024 || !zip.length || chunkSize<=0) throw Error('Source archive size');
  const key=randomBytes(32);
  const info:Release={revision,bytes:zip.length,hash:sha(zip),parts:[],transport:key.toString('hex')};
  for(let i=0;i<zip.length;i+=chunkSize){
    const block=zip.subarray(i,i+chunkSize);
    const nonce=randomBytes(12);
    const cipher=createCipheriv('aes-256-gcm',key,nonce);
    cipher.setAAD(Buffer.from(revision+'/'+info.parts.length));
    const bytes=Buffer.concat([nonce,cipher.update(block),cipher.final(),cipher.getAuthTag()]);
    const name=sha(bytes)+'.bin';
    for(const dir of targets){
      const dest=join(dir,'drive-build');
      mkdirSync(dest,{recursive:true});
      writeFileSync(join(dest,name),bytes,{flag:'wx'});
    }
    info.parts.push({name,hash:sha(block)});
  }
  return info;
}

export function releaseBackup(): Plugin {
  return {
    name:'doc-hub-archive-release',apply:'build',
    closeBundle() {
      const root=resolve('dist');
      const revision=git(['rev-parse','HEAD']).toString().trim();
      const expected=process.env.WORKERS_CI_COMMIT_SHA;
      if(expected && expected!==revision) throw Error('Release commit mismatch');
      const zip=packSource(revision);
      const info=sealSource(zip,revision,[join(root,'client'),join(root,'client-document-manage')]);
      writeFileSync(join(root,'drive-release.json'),JSON.stringify(info),{mode:0o600});
      console.log('Source archive',revision,info.bytes,'bytes',info.hash);
    }
  };
}
