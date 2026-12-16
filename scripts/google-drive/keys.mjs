// Optional, one-time, offline generation. Never emit key material to stdout.
import {randomBytes} from 'node:crypto';
import {parseArgs} from 'node:util';
import {realpathSync} from 'node:fs';
import {join,resolve,sep} from 'node:path';
import {root,identity,check} from '../lib/tenant.mjs';
import {write,makeDir} from '../backup/archive.mjs';
import {sha} from '../backup/snapshot.mjs';
try{
  const {values:{tenant,out},tokens}=parseArgs({tokens:true,options:{tenant:{type:'string'},out:{type:'string'}}});
  identity(tenant);
  check(out && tokens.length===2 && resolve(out)===realpathSync(out),'UNSAFE_PATH');
  const dir=join(resolve(out),tenant+'-drive-keys');
  check(!(dir+sep).toLowerCase().startsWith((resolve(root)+sep).toLowerCase()),'UNSAFE_PATH');
  makeDir(dir);
  const keys=['cipher','signature','agent'].map(name=>{
    const bytes=randomBytes(32);
    write(join(dir,tenant+'.'+name+'.hex'),bytes.toString('hex'));
    return bytes;
  });
  console.log(JSON.stringify({tenant,keyId:sha(Buffer.concat(keys.slice(0,2))).slice(0,24)}));
}catch(e){console.error('KEY_SETUP_FAILED',e.code==='EEXIST'?'ALREADY_EXISTS':'CHECK_PATH_AND_TENANT');process.exitCode=1;}
