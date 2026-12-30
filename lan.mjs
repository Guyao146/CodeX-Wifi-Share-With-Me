import {join,dirname,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {mkdirSync,cpSync,readFileSync,writeFileSync,existsSync,renameSync,chmodSync} from 'node:fs';
import {execFileSync,spawn} from 'node:child_process';
import {randomBytes,createHmac} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {setupWindows,pairingNetworkSummary} from './plugins/codex-lan/windows.mjs';
import {setupDesktop} from './plugins/codex-lan/native.mjs';
import {sharedAvailable} from './plugins/codex-lan/shared.mjs';
import host from './plugins/codex-lan/host.cjs';
import {groupKey} from './plugins/codex-lan/group.mjs';
import {signIn} from './plugins/codex-lan/signin.mjs';
import {base,settings,local,start,origin} from './plugins/codex-lan/client.mjs';
import {message} from './plugins/codex-lan/conversation.mjs';
const here=dirname(fileURLToPath(import.meta.url));
const dir=join(base,'app');
const cmd=process.argv[2]||'open';
async function prepare(){
  const group=process.env.CODEX_LAN_GROUP_FILE;
  const client=process.env.CODEX_LAN_OIDC_CLIENT_ID;
  const previous=existsSync(join(base,'config.json'))?settings():null;
  const provider=process.argv.includes('--provider')||!!previous?.provider;
  if(provider&&(group||client||previous&&!previous.provider||process.argv.includes('--from-v2')))host.problem('PROVIDER');
  const {identity,email}=await host.withServer(rpc=>host.current(rpc,{provider}));
  const fromV2=process.argv.includes('--from-v2')||(!group&&previous?.fromV2===true);
  if(previous?.external&&!group&&!fromV2)host.problem('KEY');
  if(previous?.until&&!client)host.problem('OIDC');
  const verified=client?await signIn(client,email,launch,Number(process.env.CODEX_LAN_OIDC_PORT||0)):undefined;
  if(await host.withServer(rpc=>host.identity(rpc,identity))!==identity)host.problem('MISMATCH');
  mkdirSync(base,{recursive:true,mode:0o700});
  const {key,created,pairPending,paired}=groupKey({base,source:here,identity,fromV2,group,verified,previous,joining:provider||process.argv.includes('--join')});
  if(created)console.log('已生成个人设备组文件。请保管好',join(base,'devices.key'),'，不要放入公开仓库。');
  const account=createHmac('sha256',key).update('check:'+identity).digest('hex');
  if((previous?.cross||previous?.devices)&&previous.account!==account)host.problem('MISMATCH');
  const [bin,...prefix]=host.codexBin();
  const config={provider,devices:previous?.devices,cross:previous?.cross,bin:prefix.length||process.platform==='win32'?'':bin,account,secret:key.toString('hex'),token:randomBytes(32).toString('hex'),until:verified?.until??null,fromV2,external:!!group,pairPending,paired};
  mkdirSync(base,{recursive:true,mode:0o700});
  if(process.platform!=='win32')chmodSync(base,0o700);
  if(existsSync(join(base,'config.json'))){
    let status;
    try{status=await local('status',{},1800);}catch{}
    if(status?.pairing?.id||status?.pending||status?.hosted?.some(j=>j.running))throw Error('正在配对或还有任务运行或排队中，请处理完毕再升级。');
    try{await local('stop',{},1200);await delay(500);}catch{}
  }
  if(dir!==here){
    for(const path of ['.agents','plugins','lan.mjs'])cpSync(join(here,path),join(dir,path),{recursive:true});
  }
  const m=join(dir,'plugins','codex-lan','mcp.json');
  const meta=JSON.parse(readFileSync(m,'utf8'));
  if(process.platform!=='win32'){
    const entry=meta.mcpServers['codex-lan'];
    entry.command='sh';
    entry.args=['${PLUGIN_ROOT}/start.sh'];
    const binary=process.execPath.replaceAll("'","'\\''");
    writeFileSync(join(dirname(m),'start.sh'),"#!/bin/sh\nexec '"+binary+"' \"$(dirname \"$0\")/mcp.mjs\"\n",{mode:0o700});
  }
  writeFileSync(m,JSON.stringify(meta,null,2)+'\n');
  const tmp=join(base,'config-'+randomBytes(6).toString('hex'));
  writeFileSync(tmp,JSON.stringify(config),{mode:0o600,flag:'wx'});
  renameSync(tmp,join(base,'config.json'));
  const run=(...args)=>execFileSync(bin,[...prefix,'plugin',...args],{stdio:'inherit',cwd:dir});
  const catalog=JSON.parse(execFileSync(bin,[...prefix,'plugin','marketplace','list','--json'],{encoding:'utf8',cwd:dir}));
  const prev=catalog.marketplaces.find(m=>m.name==='codex-lan-local')?.root;
  const move=prev&&resolve(prev)!==resolve(dir),market='codex-lan-local',plugin='codex-lan@'+market;
  if(move)run('marketplace','remove',market);
  try{if(!prev||move)run('marketplace','add',dir);run('add',plugin);}
  catch(e){
    if(move&&existsSync(prev)){
      try{run('marketplace','remove',market);}catch{}
      run('marketplace','add',prev);run('add',plugin);
    }
    throw e;
  }
  console.log('已安装局域网会话 3.8.1。',previous?.devices?'已保留设备管理配置。':provider?'使用服务商模式。请在「设备管理」中选择跨账号组。':verified?'已验证 OpenAI 登录，有效至 '+new Date(config.until).toLocaleString():pairPending?'请打开「局域网会话」→「设备管理」，加入已有组并核对短码。':'使用本机 Codex 登录与独立设备组密钥。');
}
function reportPair(state){
  const {role,stage,cross,attempts,route,reason,listening}=state.pairing||{};
  console.log('配对诊断',role||'-',stage||'-','· 范围',role?(cross?'跨账号':'同账号'):'-',
    '· 监听',listening?.join('/')||'-','· 连接端口',route||'-','· 尝试',attempts||0,'· 网络',reason||'-');
}
async function pairCheck(){
  const s=await local('status');
  console.log('系统',process.platform,'· Node.js',process.version,'· 服务',s.version,'· 本机网卡',s.networkCount,'· 在线设备',s.devices.length);
  if(s.status||s.discoveryWarning)console.log(s.status||s.discoveryWarning);
  reportPair(s);
  const modes={disabled:'不可用',empty:'未加入',left:'已退出',legacy:'旧版组',managed:'已入组'};
  for(const [k,g] of Object.entries(s.pairing?.groups||{})){
    console.log(k==='cross'?'跨账号组':'同账号组','·',modes[g.mode]||'未知');
  }
  pairingNetworkSummary();
}
async function doctor(){
  console.log('系统',process.platform,'· Node.js',process.version);
  const [bin,...prefix]=host.codexBin();
  console.log(execFileSync(bin,[...prefix,'--version'],{encoding:'utf8',timeout:8000}).trim());
  const provider=!!settings().provider;
  const account=await host.withServer(async rpc=>(await host.current(rpc,{provider})).identity);
  console.log(provider?'已识别本机 Codex 服务商。':'可识别 Codex 账号与工作区。');
  console.log(await sharedAvailable(account)?'可连接本机共享进程。具体会话以面板标记为准。':'未检测到同账号共享进程。原生窗口可能只显示占用标记。');
  const state=await local('status');
  console.log('服务版本',state.version,'· 本机网卡',state.networkCount,'· 在线设备',state.devices.length,'· 匹配的发现通知',state.seen);
  if(state.pairing?.stage&&state.pairing.stage!=='idle')reportPair(state);
  for(const [scope,g] of Object.entries(state.pairing?.groups||{})){
    const name=scope==='same'?'同账号组':'跨账号组';
    if(g.mode==='managed')console.log(name,'· 其他设备',g.members.length,'· 本机拉黑',g.blocks.length);
    if(g.mode==='left')console.log(name,'· 本机已退出');
  }
  if(state.pairing?.member)console.log('已启用旧版跨账号组。');
  else if(provider&&!state.pairing?.groups?.cross?.room)console.log('请在「设备管理」中创建或加入跨账号组。');
  else if(state.pairing?.pending)console.log('等待配对。打开「设备管理」加入已有组。');
  if(state.notices)console.log('系统通知',({all:'已开启',attention:'仅需处理',off:'关闭'})[state.notices.mode],state.notices.error||'');
  if(state.status||state.discoveryWarning)console.log(state.status||state.discoveryWarning);
  await host.withServer(async rpc=>{
    const {data}=await rpc('mcpServerStatus/list',{serverName:'codex-lan'});
    const p=data?.find(s=>s.name==='codex-lan');
    if(!p?.tools?.lan_sessions||!p.tools.lan_notifications||!p.tools.lan_image||!p.tools.lan_upload||!p.tools.lan_enqueue||!p.tools.lan_pair||!p.tools.lan_devices||!p.resources?.some(r=>r.uri.endsWith('/auto-v381.html')))host.problem('VERSION');
    console.log('Codex 已加载新版侧栏入口和面板。');
  });
}
function launch(url,onFail=()=>console.error('无法唤起浏览器。请从插件侧栏打开。')){
  if(process.platform==='linux'&&!process.env.DISPLAY&&!process.env.WAYLAND_DISPLAY){
    console.log('当前没有桌面环境。');onFail();return;
  }
  const [cmd,...args]=process.platform==='win32'?['rundll32.exe','url.dll,FileProtocolHandler',url]:[process.platform==='darwin'?'open':'xdg-open',url];
  const proc=spawn(cmd,args,{windowsHide:true,stdio:'ignore',detached:true});
  proc.on('error',onFail);proc.on('exit',code=>{if(code)onFail();});proc.unref();
}
async function main(){
  const [major,minor]=process.versions.node.split('.').map(Number);
  if(major<22||major===22&&minor<13)throw new Error('请安装 Node.js 22.13 或更高版本。');
  if(cmd==='stop'){await local('stop');console.log('本机局域网服务已停止。');return;}
  if(cmd==='pair-check')return pairCheck();
  if(cmd==='doctor')return doctor();
  if(cmd==='desktop-setup')return process.platform==='win32'?setupWindows(dir):setupDesktop(settings().bin,dir);
  if(!['install','open','start'].includes(cmd))throw new Error('用法 node lan.mjs [install | open | start | doctor | pair-check | desktop-setup | stop]');
  if(cmd==='install')await prepare();
  await start();let status=await local('scan');
  console.log(status.status||'已启用自动发现。等待已授权的设备上线。');
  if(cmd!=='start'&&!process.argv.includes('--no-open'))launch(origin+'/#'+settings().token);
}
main().catch(e=>{console.error(e.code==='ENOENT'?'缺少安装文件或 Codex 命令，请确认解压完整。':e.code?message(e):e.status!=null?'插件安装失败。请检查上方 Codex 输出。':e.message);process.exitCode=1;});
