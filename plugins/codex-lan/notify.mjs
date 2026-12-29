import {execFile,spawn} from 'node:child_process';
import {promisify} from 'node:util';
import {join} from 'node:path';
import {readFileSync,writeFileSync,renameSync,statSync} from 'node:fs';
import {randomBytes} from 'node:crypto';
import host from './host.cjs';

const exec=promisify(execFile);
const options={windowsHide:true,timeout:6000,maxBuffer:65536};
const modes=new Set(['all','attention','off']);
const labels={done:'已完成',failed:'执行失败',attention:'需要处理',stopped:'已中断'};
const nameOf=s=>String(s||'远程设备').replace(/[^\p{L}\p{N}\-_. ]/gu,'').trim().slice(0,40)||'远程设备';

export function noticeText(name,rows){
  const status=rows.length===1?labels[rows[0].state]:rows.some(x=>x.state!=='done')?'有任务需要查看':'已完成';
  const label=rows.length===1?'会话 '+rows[0].id.slice(-6):rows.length+' 个会话';
  return {title:'局域网会话 · '+status,body:nameOf(name)+' · '+label};
}

// Pass the two strings as data, never interpolate them into shell source.
const balloon=String.raw`
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$icon=New-Object System.Windows.Forms.NotifyIcon
try {
  $icon.Icon=[System.Drawing.SystemIcons]::Information
  $icon.Text='Codex LAN'
  $icon.Visible=$true
  $icon.ShowBalloonTip(5500,$env:LAN_NOTICE_TITLE,$env:LAN_NOTICE_BODY,[System.Windows.Forms.ToolTipIcon]::Info)
  [Console]::WriteLine('queued')
  for ($i=0;$i -lt 65;$i++) {
    [System.Windows.Forms.Application]::DoEvents()
    Start-Sleep -Milliseconds 100
  }
} finally {
  $icon.Visible=$false
  $icon.Dispose()
}
`;
function windowsNotice({title,body}){
  return new Promise((resolve,reject)=>{
    const executable=join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
    const child=spawn(executable,['-NoProfile','-NonInteractive','-WindowStyle','Hidden','-Command',balloon],{
      env:{...process.env,LAN_NOTICE_TITLE:title,LAN_NOTICE_BODY:body},
      windowsHide:true,stdio:['ignore','pipe','ignore'],timeout:14500
    });
    const timer=setTimeout(()=>reject(new Error('NOTIFY')),6200);
    const finish=ok=>{clearTimeout(timer);if(ok)resolve();else reject(new Error('NOTIFY'));};
    let response='';
    child.stdout.on('data',buf=>{response+=buf.toString();if(response.includes('queued'))finish(true);});
    child.on('error',()=>finish(false));child.on('close',code=>finish(code===0));
  });
}
export async function desktopNotice({title,body}){
  if(process.platform==='win32')return windowsNotice({title,body});
  if(process.platform==='darwin'){
    await exec('/usr/bin/osascript',['-e','on run argv','-e','display notification (item 2 of argv) with title (item 1 of argv)','-e','end run',title,body],options);
    return;
  }
  if(process.platform!=='linux')throw new Error('NOTIFY');
  const env={...process.env};
  const run='/run/user/'+process.getuid();
  const bus=statSync(run+'/bus',{throwIfNoEntry:false});
  if(bus?.isSocket()&&bus.uid===process.getuid()){
    env.XDG_RUNTIME_DIR=run;
    env.DBUS_SESSION_BUS_ADDRESS='unix:path='+run+'/bus';
  }
  const opts={...options,env};
  try{
    await exec('/usr/bin/notify-send',['-a','Codex LAN','-i','network-workgroup','--',title,body],opts);
  }catch(e){
    if(e.code!=='ENOENT'&&e.code!==1)throw e;
    await exec('/usr/bin/gdbus',['call','--session','--dest','org.freedesktop.Notifications',
      '--object-path','/org/freedesktop/Notifications','--method','org.freedesktop.Notifications.Notify',
      'Codex LAN','0','network-workgroup',title,body,'[]','{}','6000'],opts);
  }
}

export function notifier(base,show=desktopNotice){
  const file=join(base,'notifications.json');
  let mode='all',error='',lastTest=0;
  try{
    const data=JSON.parse(readFileSync(file,'utf8'));
    mode=modes.has(data.mode)?data.mode:'off';
  }catch(e){if(e.code!=='ENOENT')mode='off';}
  const status=()=>({mode,error});
  function configure(next){
    if(!modes.has(next))host.problem('REQUEST');
    const tmp=file+'.'+randomBytes(6).toString('hex');
    try{
      writeFileSync(tmp,JSON.stringify({mode:next}),{flag:'wx',mode:0o600});
      renameSync(tmp,file);
    }catch{host.problem('PREFS');}
    mode=next;error='';
    return status();
  }
  async function deliver(data){
    try{await show(data);error='';return true;}
    catch{error='未能提交通知，请检查本机桌面会话和系统通知权限。';return false;}
  }
  async function test(){
    if(Date.now()-lastTest<3500)host.problem('LIMIT');
    lastTest=Date.now();
    if(!await deliver({title:'局域网会话 · 测试通知',body:'本机可以接收远程会话的状态提醒。'}))host.problem('NOTIFY');
    return status();
  }
  const allows=row=>mode!=='off'&&Object.hasOwn(labels,row.state)&&(mode==='all'||row.state!=='done');
  const queue=new Map();
  function enqueue(peer,row,valid=()=>true){
    if(!allows(row))return;
    let batch=queue.get(peer);
    if(!batch){
      batch={items:new Map()};queue.set(peer,batch);
      batch.timer=setTimeout(async()=>{
        queue.delete(peer);
        const rows=[...batch.items.values()].filter(allows);
        if(rows.length&&valid()){
          const recent=rows.map(({id,state})=>({id,state,at:Math.floor(Date.now()/1000)}));
          peer.events=[...recent,...(peer.events||[])].slice(0,4);
          await deliver(noticeText(peer.name,rows));
        }
      },900);
      batch.timer.unref();
    }
    batch.items.set(row.id,row);
  }
  function clear(){
    for(const batch of queue.values())clearTimeout(batch.timer);
    queue.clear();
  }
  return {status,configure,test,enqueue,clear};
}
