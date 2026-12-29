import {existsSync,mkdirSync,readFileSync,lstatSync,writeFileSync,realpathSync} from 'node:fs';
import {dirname,join,relative,isAbsolute,resolve,sep} from 'node:path';
import {randomBytes,createHmac,timingSafeEqual} from 'node:crypto';
import {secret} from './link.mjs';
import host from './host.cjs';

export function check(key,identity) {
  return createHmac('sha256',key).update('check:'+identity).digest('hex');
}
function folderBelow(dir,root) {
  const path=relative(realpathSync(root),realpathSync(dir));
  return !isAbsolute(path)&&path!=='..'&&!path.startsWith('..'+sep);
}
export function groupKey({base,source,identity,fromV2=false,group,verified}){
  if(group&&fromV2)host.problem('REQUEST');
  let seed,created=false;
  if(fromV2){
    const file=join(dirname(base),'v2','config.json');
    if(!existsSync(file))host.problem('KEY');
    const prev=JSON.parse(readFileSync(file,'utf8'));
    if(!/^[a-f0-9]{64}$/.test(prev.secret)||!/^[a-f0-9]{64}$/.test(prev.account))host.problem('KEY');
    seed=Buffer.from(prev.secret,'hex');
    if(!timingSafeEqual(Buffer.from(check(seed,identity),'hex'),Buffer.from(prev.account,'hex')))host.problem('MISMATCH');
  }else{
    const path=group?resolve(group):join(base,'devices.key');
    if(!existsSync(dirname(path))||folderBelow(dirname(path),source))host.problem('KEYPATH');
    if(!existsSync(path)){
      if(group)host.problem('KEY');
      writeFileSync(path,randomBytes(32),{mode:0o600,flag:'wx'});created=true;
    }
    const meta=lstatSync(path);
    if(!meta.isFile()||meta.size!==32||(process.platform!=='win32'&&(meta.mode&0o077)))host.problem('KEY');
    seed=readFileSync(path);
  }
  const context=JSON.stringify([identity,fromV2?'upgrade':'group',verified?.binding??null]);
  return {key:secret(seed,context),created};
}
