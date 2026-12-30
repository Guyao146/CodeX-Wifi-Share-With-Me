import {existsSync,mkdirSync,readFileSync,lstatSync,writeFileSync,realpathSync,renameSync,unlinkSync} from 'node:fs';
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
export function savePair(base,previous,key,identity){
  const file=join(base,'config.json');
  const disk=JSON.parse(readFileSync(file,'utf8'));
  if(previous.devices?.same||previous.provider||!previous.pairPending||previous.paired||previous.until||previous.fromV2||previous.external||
    JSON.stringify(disk)!==JSON.stringify(previous)||existsSync(join(base,'devices.key'))||
    !Buffer.isBuffer(key)||key.length!==32||check(Buffer.from(previous.secret,'hex'),identity)!==previous.account)host.problem('PAIR');
  const next={...previous,secret:key.toString('hex'),account:check(key,identity),paired:true,pairPending:false};
  return commit(base,file,next);
}
// Store an independent group key. Never give a cross-account member the
// original group's secret, or silently replace another cross-account group.
export function saveCross(base,previous,key,identity){
  const file=join(base,'config.json');
  const disk=JSON.parse(readFileSync(file,'utf8'));
  if(previous.devices?.cross||previous.until||JSON.stringify(disk)!==JSON.stringify(previous)||
     check(Buffer.from(previous.secret,'hex'),identity)!==previous.account||
     (key===null?!previous.cross:previous.cross||!Buffer.isBuffer(key)||key.length!==32||key.toString('hex')===previous.secret))host.problem('PAIR');
  const next={...previous};
  if(key===null)delete next.cross;
  else next.cross=key.toString('hex');
  return commit(base,file,next);
}
export function commit(base,file,next){
  const tmp=join(base,'config-'+randomBytes(12).toString('hex'));
  writeFileSync(tmp,JSON.stringify(next),{mode:0o600,flag:'wx'});
  try{renameSync(tmp,file);}catch(e){try{unlinkSync(tmp);}catch{}throw e;}
  return next;
}
export function groupKey({base,source,identity,fromV2=false,group,verified,previous,joining=false}){
  if(joining||previous?.pairPending||previous?.paired){
    if(group||verified||fromV2||previous?.until||previous?.external||previous?.fromV2||
       existsSync(join(base,'devices.key'))||(!previous&&existsSync(join(dirname(base),'v2','config.json'))))host.problem('PAIR');
    if(!previous)return {key:randomBytes(32),pairPending:true};
    if(!!previous.pairPending===!!previous.paired||(joining&&!previous.pairPending))host.problem('PAIR');
    const key=Buffer.from(previous.secret,'hex');
    if(key.length!==32||check(key,identity)!==previous.account)host.problem('MISMATCH');
    return {key,pairPending:!!previous.pairPending,paired:!!previous.paired};
  }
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
