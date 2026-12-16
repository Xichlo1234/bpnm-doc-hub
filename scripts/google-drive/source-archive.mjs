import { execFileSync } from 'node:child_process';

// Package only committed application inputs. No working-directory files, DB,
// user documents, generated output, signing material or local settings.
const include = ['src','scripts','migrations','tests','ui-kit','android','.github/workflows',
  'docs/ops','docs/i18n','.gitignore','package.json','package-lock.json','README.md','vite.config.ts',
  'vitest.config.ts','tsconfig.json','wrangler.jsonc'];
export function packSource(revision, repo=process.cwd(), executable='git') {
  const git=args=>execFileSync(executable,['-C',repo,'-c','core.autocrlf=false',...args],{
    windowsHide:true,maxBuffer:32*1024*1024,timeout:60000,env:{...process.env,TZ:'UTC'}
  });
  if(!/^[a-f0-9]{40}$/.test(revision)) throw Error('Invalid release revision');
  const paths = git(['ls-tree','-r','-z',revision,'--',...include]).toString().split('\0').filter(Boolean);
  for(const entry of paths){
    const [attrs,name]=entry.split('\t');
    if(!name || entry.split('\t').length!==2 || /[\r\n\\]/.test(name) || !/^100(644|755) blob /.test(attrs) ||
      /(^|\/)(\.env\b|\.dev\.vars|\.wrangler|\.git|node_modules|uploads|private|secrets?)(\.|\/|$)|\.(pem|key|hex|pfx|p12|jks|keystore|db|sqlite|sgb|kdbx|bak|log)$/i.test(name)){
      throw Error('Unsafe source archive entry');
    }
  }
  for(const name of ['src/server/worker.ts','src/client/index.html','package-lock.json','scripts/google-drive/restore.mjs','wrangler.jsonc']){
    if(!paths.some(p=>p.endsWith('\t'+name))) throw Error('Missing release input: '+name);
  }
  return git(['archive','--format=zip','-0',revision,'--',...include]);
}
