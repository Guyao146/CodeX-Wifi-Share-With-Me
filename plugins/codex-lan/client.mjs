import {join,dirname} from 'node:path';
import {homedir} from 'node:os';
import {readFileSync} from 'node:fs';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import host from './host.cjs';
export const base=join(homedir(),'.codex-lan','v3');
export const origin='http://127.0.0.1:46884';
export function settings(){
  let s;
  try{s=JSON.parse(readFileSync(join(base,'config.json'),'utf8'));}catch{host.problem('KEY');}
  if(![s.secret,s.account,s.token].every(x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x)))host.problem('KEY');
  if(s.cross!==undefined&&(s.until||s.cross===s.secret||typeof s.cross!=='string'||!/^[a-f0-9]{64}$/.test(s.cross)))host.problem('KEY');
  if(s.provider&&(!s.pairPending||s.paired||s.until||s.external||s.fromV2))host.problem('PROVIDER');
  return s;
}
export async function local(action,params={},ms=30000){
  const c=settings();
  const res=await fetch(origin+'/rpc',{method:'POST',redirect:'error',signal:AbortSignal.timeout(ms),
    headers:{'Content-Type':'application/json',Origin:origin,Authorization:'Bearer '+c.token},body:JSON.stringify({action,params})}).catch(()=>host.problem('LOCAL'));
  const r=await res.json();
  if(!res.ok)host.problem(r.error||'LOCAL');
  return r.data;
}
let running;
async function startup(){
  try{return await local('status',{},900);}catch(e){if(e.code!=='LOCAL')throw e;}
  const file=join(dirname(fileURLToPath(import.meta.url)),'service.mjs');
  const child=spawn(process.execPath,[file],{cwd:base,detached:true,stdio:'ignore',windowsHide:true});
  child.on('error',()=>{});child.unref();
  for(let i=0;i<18;i++){
    await delay(130);
    try{return await local('status',{},600);}catch(e){if(e.code!=='LOCAL')throw e;}
  }
  host.problem('LOCAL');
}
export function start(){
  if(!running)running=startup().finally(()=>{running=undefined;});
  return running;
}
