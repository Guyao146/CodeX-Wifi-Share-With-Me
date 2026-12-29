'use strict';
const $=id=>document.getElementById(id);
const web=window.parent===window&&location.hostname==='127.0.0.1';
let channel='*',seq=0,legacy=false,token,started=false,checking=false,last=0,selected;
const pending=new Map(),states=new Map(),drafts=new Map();
let initialRoute,rects;
function layout(ctx={}){
 if(web)return;
 if(Array.isArray(ctx['openai/occludingRects']))rects=ctx['openai/occludingRects'];
 const bottom=rects===undefined?104:Math.max(0,...rects.filter(r=>Number.isFinite(r.y)&&r.y>=0&&r.width>0&&r.height>0&&r.y+r.height>innerHeight/2).map(r=>innerHeight-r.y+14));
 document.documentElement.style.setProperty('--reserved',Math.max(0,Math.min(innerHeight-230,bottom))+'px');
}
window.addEventListener('resize',()=>layout());
function post(method,params,id){parent.postMessage({jsonrpc:'2.0',method,params,...(id==null?{}:{id})},channel);}
function rpc(method,params,ms=34000){
 return new Promise((ok,no)=>{
  const id=++seq;
  const timer=setTimeout(()=>{pending.delete(id);no(new Error(method==='ui/initialize'?'桌面客户端未完成界面初始化。请点击刷新，或运行 node lan.mjs 打开本机面板。':'插件请求超时，请运行 node lan.mjs doctor 检查本机服务。'));},ms);
  pending.set(id,m=>{clearTimeout(timer);pending.delete(id);m.error?no(new Error(m.error.message)):ok(m.result);});
  post(method,params,id);
 });
}
window.addEventListener('message',ev=>{
 if(web||ev.source!==parent||(channel!=='*'&&ev.origin!==channel)||ev.data?.jsonrpc!=='2.0')return;
 const m=ev.data;
 if(m.method==='ui/notifications/host-context-changed'){layout(m.params?.hostContext||m.params||{});return;}
 if(m.method==='ui/resource-teardown'){disposed=true;clearInterval(auto);parent.postMessage({jsonrpc:'2.0',id:m.id,result:{}},channel);return;}
 if(!m.method&&pending.has(m.id)){
  if(channel==='*'&&ev.origin!=='null')channel=ev.origin;
  pending.get(m.id)(m);
 }
});
async function call(action,params={}){
 if(web){
  const res=await fetch('/rpc',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:JSON.stringify({action,params}),signal:AbortSignal.timeout(34000)});
  const obj=await res.json();
  if(!res.ok)throw new Error(obj.message||'本机服务已停止或面板地址失效，请重新运行 node lan.mjs。');
  return obj.data;
 }
 const name='lan_'+action;
 const r=legacy?await window.openai.callTool(name,params):await rpc('tools/call',{name,arguments:params},action==='status'?6500:34000);
 if(r?.isError||!r?._meta?.lan)throw new Error(r?.content?.[0]?.text||'未收到设备信息，请重新运行 node lan.mjs。');
 return r._meta.lan;
}

async function init(){
 $('warning').textContent='';$('refresh').disabled=true;
 try{
  if(web){
   const [auth,device,id]=location.hash.slice(1).split('/');
   token=auth||sessionStorage.getItem('lan3');
   if(device&&id)initialRoute={device,id};
   sessionStorage.setItem('lan3',token);history.replaceState({},'','/');
  }else{
   const init={appInfo:{name:'codex-lan',version:'3.5.0'},appCapabilities:{},protocolVersion:'2026-01-26'};
   layout();
   try{layout((await rpc('ui/initialize',init,3000))?.hostContext);}
   catch(e){if(typeof window.openai?.callTool==='function')legacy=true;else layout((await rpc('ui/initialize',init,3500))?.hostContext);}
   if(!legacy){post('ui/notifications/initialized',{});post('ui/notifications/size-changed',{height:670});}
  }
  started=true;
  await update();
 }catch(e){$('warning').textContent=e.message;$('app').classList.remove('details');$('list').textContent='本机插件初始化未完成';}
 finally{$('refresh').disabled=false;}
}
