'use strict';
const {createHash}=require('node:crypto');
const { spawn, execFileSync } = require('node:child_process');
const { createInterface } = require('node:readline');

const { existsSync, statSync, mkdirSync, mkdtempSync, readFileSync } = require('node:fs');
const { join, isAbsolute, delimiter, basename } = require('node:path');
const { homedir } = require('node:os');
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const problem = code => { throw Object.assign(new Error(code), { code }); };
function codexBin() {
  if (process.env.CODEX_LAN_CLI && isAbsolute(process.env.CODEX_LAN_CLI)) return [process.env.CODEX_LAN_CLI];
  if (process.platform !== 'win32') {
    for (const dir of [...(process.env.PATH||'').split(delimiter), '/opt/homebrew/bin', '/usr/local/bin', join(homedir(),'.local','bin'), '/Applications/ChatGPT.app/Contents/Resources','/Applications/Codex.app/Contents/Resources','/opt/ChatGPT/resources','/opt/Codex/resources','/opt/codex/resources','/opt/chatgpt/resources']) {
      if (isAbsolute(dir) && existsSync(join(dir, 'codex'))) return [join(dir,'codex')];
    }
    return ['codex'];
  }
  for (const dir of (process.env.PATH || '').split(delimiter)) {
    if (!isAbsolute(dir)) continue;
    if (existsSync(join(dir,'codex.exe'))) return [join(dir,'codex.exe')];
    const js = join(dir,'node_modules','@openai','codex','bin','codex.js');
    if (existsSync(js)) return [process.execPath, js];
  }
  try {
    const root=execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',
      '[Console]::OutputEncoding=[Text.UTF8Encoding]::new(); (Get-AppxPackage -Name OpenAI.Codex | Select-Object -First 1).InstallLocation'],
      {encoding:'utf8',windowsHide:true,timeout:8000}).trim();
    const cli=join(root,'app','resources','codex.exe');
    if(isAbsolute(cli) && existsSync(cli)) return [cli];
  } catch {}
  problem('CLI');
}

function rpcFailure(method,error){
  if(error.code===-32601)return 'VERSION';
  const msg=String(error.message||'');
  if(method==='thread/resume' && /\balready has an active writer\b/i.test(msg))return 'WRITER';
  if(/no rollout found|thread not found|no saved thread|missing rollout/i.test(msg))return 'ROLLOUT';
  if(/already active|already running|turn (is )?in progress|another turn|thread is busy/i.test(msg))return 'BUSY';
  if(/not authenticated|authentication required|login required|not logged in|unauthorized/i.test(msg))return 'LOGIN';
  if(/invalid model|model .{0,70}(unavailable|not available|not supported|not found)|reasoning effort|unknown model/i.test(msg))return 'MODEL';
  if(/sandbox|permission profile|approval policy/i.test(msg))return 'POLICY';
  if(/working directory|no such directory|invalid cwd|cannot find the path/i.test(msg))return 'CWD';
  if(method==='thread/resume')return 'RESUME';
  if(method==='thread/fork')return 'FORK';
  if(method==='thread/start')return 'CREATE';
  if(method==='turn/start')return error.code===-32602?'TURN_PARAMS':'TURN';
  if(method==='turn/interrupt')return 'INTERRUPT';
  if(method==='model/list')return 'MODEL';
  if(method==='thread/turns/list')return 'HISTORY';
  if(method==='thread/list')return 'LIST';
  if(method==='accountSession/list')return 'LOGIN';
  return 'HOST';
}
// Presence of the file alone is not evidence of a writer. Only consult
// kernel metadata for the selected local thread. Never modify the lock.
function hasWriter(id) {
  if(process.platform!=='linux'||typeof id!=='string'||!uuid.test(id))return false;
  const home=process.env.CODEX_HOME||join(homedir(),'.codex');
  if(!isAbsolute(home))return false;
  try{
    const file=statSync(join(home,'thread-writer-locks',id+'.lock'),{bigint:true,throwIfNoEntry:false});
    if(!file?.isFile()||file.uid!==BigInt(process.getuid()))return false;
    return writerHeld(file,readFileSync('/proc/locks','utf8'));
  }catch{return false;} // thread/resume remains authoritative on all platforms
}
function writerHeld({dev,ino},locks) {
  // Linux dev_t has split major/minor bit fields. /proc/locks prints hex:hex:decimal.
  const major=((dev>>8n)&0xfffn)|((dev>>32n)&0xfffff000n);
  const minor=(dev&0xffn)|((dev>>12n)&0xffffff00n);
  for(const line of locks.split('\n')){
    if(!line.includes(':'+ino+' '))continue;
    const m=/^\d+:\s+FLOCK\s+ADVISORY\s+WRITE\s+-?\d+\s+([\da-f]+):([\da-f]+):(\d+)\s/i.exec(line);
    if(m&&BigInt('0x'+m[1])===major&&BigInt('0x'+m[2])===minor&&BigInt(m[3])===ino)return true;
  }
  return false;
}
async function withServer(fn, onEvent=()=>{}) {
  const [bin,...prefix] = codexBin();
  const child = spawn(bin,[...prefix,'app-server','--stdio'],{windowsHide:true,stdio:['pipe','pipe','ignore'],cwd:homedir()});
  let seq=0, stopped=false;
  const waiting=new Map();
  function stop() {
    stopped=true;
    for(const cb of waiting.values()) cb(null,'CLI');
    waiting.clear();
  }
  child.on('error',stop);
  child.stdin.on('error',stop);
  const lines=createInterface({input:child.stdout,crlfDelay:Infinity});
  lines.on('close',()=>{stop();onEvent({method:'disconnected'});});
  const write = data => child.stdin.write(JSON.stringify(data)+'\n');
  lines.on('line',line=>{
    let m;
    try { m=JSON.parse(line); } catch {return;}
    if (m.method) {
      onEvent(m);
      if(m.id==null)return;
      write({id:m.id,error:{code:-32601,message:'No interactive capabilities'}});
      return;
    }
    waiting.get(m.id)?.(m.result,null,m.error);
  });
  async function rpc(method,params) {
    if (stopped) problem('CLI');
    const id=++seq;
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>waiting.get(id)?.(null,'TIMEOUT'),15000);
      waiting.set(id,(result,code,error)=>{
        if(error)code=rpcFailure(method,error);
        clearTimeout(timer); waiting.delete(id);
        if(code) reject(Object.assign(new Error(code),{code}));
        else resolve(result);
      });
      write({id,method,params});
    });
  }
  try {
    const info=await rpc('initialize',{clientInfo:{name:'codex_lan',version:'3.7.0'},capabilities:{experimentalApi:true}});
    write({method:'initialized'});
    const match=/\/(\d+)\.(\d+)/.exec(info?.userAgent||'');
    // Older releases can silently ignore currentAccountOnly. Restrict this helper
    // to the tested protocol generation or newer, and require accountSession/list.
    if(!match || (+match[1]===0 && +match[2]<180)) problem('VERSION');
    return await fn(rpc);
  } finally {
    lines.close(); child.stdin.end();
    const timer=setTimeout(()=>child.kill(),1200); timer.unref();
    child.once('exit',()=>clearTimeout(timer));
  }
}
function providerId(expected){
  return typeof expected==='string'&&expected.startsWith('provider:')?expected.split(':')[1]:undefined;
}
async function current(rpc,{provider=false}={}) {
  const {sessions,activeSessionId}=await rpc('accountSession/list',{refreshWorkspaceMetadata:false});
  const active=sessions?.filter(s=>s.isActive && activeSessionId && activeSessionId===s.sessionId);
  if(provider){
    // A local provider is an explicit installation mode, never an automatic
    // fallback after a ChatGPT login or workspace check fails.
    if(!Array.isArray(sessions)||activeSessionId||sessions.some(s=>s.isActive))problem('PROVIDER');
    const a=await rpc('account/read',{refreshToken:false});
    const {config}=await rpc('config/read',{includeLayers:false,excludeOrigins:true});
    const id=config?.model_provider??'openai';
    if(typeof id!=='string'||!(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,99}$/).test(id)||a.userId)problem('PROVIDER');
    const custom=Object.hasOwn(config?.model_providers||{},id)?config.model_providers[id]:null;
    if(a.account?.type!=='apiKey'&&!(a.account===null&&a.requiresOpenaiAuth===false&&custom&&id!=='openai'))problem('PROVIDER');
    // Neither provider configuration nor its URL leaves this process.
    const scope=createHash('sha256').update(JSON.stringify([id,a.account?.type||'custom',custom?.base_url||'',
      process.env.CODEX_HOME||join(homedir(),'.codex')])).digest('hex');
    return {identity:'provider:'+id+':'+scope};
  }
  const a=active?.[0];
  if(active?.length!==1 || !a.userId || !a.selectedWorkspaceAccountId) problem('LOGIN');
  if(!a.workspaces?.some(w=>w.accountId===a.selectedWorkspaceAccountId && !w.isDeactivated)) problem('LOGIN');
  return {identity:JSON.stringify([a.userId,a.selectedWorkspaceAccountId]),email:a.email};
}
async function identity(rpc,expected){return (await current(rpc,{provider:!!providerId(expected)})).identity;}
function titleText(value) {
  if(typeof value!=='string')return '';
  return value.replace(/[\x00-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069]/g,' ').trim();
}
function safeName(t) {
  // Desktop can save a genuine title that is identical to the preview.
  const name=titleText(t.name);
  const text=name||titleText(t.preview);
  if(!text||/^<(?:environment_context|app-context|permissions instructions|system|developer|user_instructions)\b/i.test(text))
    return '未命名会话 · '+t.id.slice(-6);
  // Only the display label enters the list. Bound long first messages separately.
  return Array.from(text.slice(0,2048)).slice(0,name?1024:120).join('');
}
async function collect(rpc,action,expected,id,after,includeState=false) {
  if(!['list','resume','view','workspace'].includes(action) || (action!=='list' && !uuid.test(id))) problem('REQUEST');
  const key=await identity(rpc,expected);
  if(key!==expected) problem('MISMATCH');
  const opts={archived:false, currentAccountOnly:true, useStateDbOnly:true,sortKey:'updated_at',limit:100};
  if(action!=='list') opts.includedThreadIds=[id];
  const provider=providerId(expected);
  if(provider)opts.modelProviders=[provider];
  const items=[], seen=new Set();
  let cursor=after, chosen;
  for(let page=0;page<2;page++){
    const res=await rpc('thread/list',{...opts,cursor});
    for(const t of res.data){
      if(provider&&t.modelProvider!==provider)continue;
      if(!uuid.test(t.id) || t.ephemeral || t.parentThreadId || t.attachedToThreadId || seen.has(t.id)) continue;
      seen.add(t.id);
      if(action!=='list'){
        if(t.id===id) chosen=t;
      } else {
        const folder=t.cwd&&isAbsolute(t.cwd)?basename(t.cwd).replace(/[\x00-\x1f\u202a-\u202e\u2066-\u2069]/g,'').slice(0,80):'';
        items.push({id:t.id,title:safeName(t),time:Number.isSafeInteger(t.updatedAt)?t.updatedAt:0,folder,...(includeState?{status:t.status}:{})});
      }
    }
    cursor=res.nextCursor;
    if(!cursor || action!=='list') break;
  }
  if(await identity(rpc,expected)!==key) problem('MISMATCH');
  if(action==='list') return {items,next:cursor||null};
  if(!chosen) problem('GONE');
  if(action==='view')return {id:chosen.id,cwd:chosen.cwd,model:chosen.model||'',effort:chosen.reasoningEffort||'',time:chosen.updatedAt,status:chosen.status};
  if(action==='resume'&&chosen.status?.type==='active') problem('BUSY');
  if(!chosen.cwd || !isAbsolute(chosen.cwd) || !statSync(chosen.cwd,{throwIfNoEntry:false})?.isDirectory()) problem('CWD');
  return {cwd:chosen.cwd,id:chosen.id,projectId:chosen.projectId,status:chosen.status};
}
function newDirectory(){
  const root=join(homedir(),'Codex-LAN');
  mkdirSync(root,{recursive:true,mode:0o700});
  return mkdtempSync(join(root,'chat-'));
}
module.exports={withServer,current,identity,providerId,collect,uuid,codexBin,problem,newDirectory,rpcFailure,hasWriter,writerHeld};
