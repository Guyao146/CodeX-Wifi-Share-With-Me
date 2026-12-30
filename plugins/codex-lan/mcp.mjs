import {createInterface} from 'node:readline';
import {page as panel} from './render.mjs';
import {start,local,settings,origin} from './client.mjs';
import {spawn} from 'node:child_process';
import host from './host.cjs';
import {message} from './conversation.mjs';
const uri='ui://codex-lan/auto-v381.html',mimeType='text/html;profile=mcp-app';
const schema=(names=[],optional=[])=>({type:'object',properties:Object.fromEntries(names.map(n=>[n,{type:'string'}])),required:names.filter(k=>k!=='fileCount'&&k!=='requireShared'&&!optional.includes(k)),additionalProperties:false});
const resource={uri,name:'局域网会话',mimeType};
const tools=[
  {name:'lan_sessions',title:'局域网会话',description:'打开已授权设备的局域网会话面板。具体会话和正文仅供用户在交互界面选择。',inputSchema:schema(),
   annotations:{readOnlyHint:true,destructiveHint:false,openWorldHint:false,idempotentHint:true},
   _meta:{ui:{resourceUri:uri},'openai/ui':{entrypoints:[{type:'global'}]},'openai/outputTemplate':uri,'openai/widgetAccessible':true}},
  ...[['status','查看在线设备'],['scan','重新发现设备'],['list','读取标题','device','cursor'],['view','查看文字','device','id','cursor'],
    ['models','读取原电脑支持的模型','device'],['follow','跟随原窗口','device','id','revision'],
    ['upload','暂存附件分片','device','requestId','target','index','name','size','offset','data','digest'],
    ['discard','丢弃暂存附件','device','requestId'],
    ['image','加载所选会话的图片分片','device','id','key','offset'],
    ['window','打开本机独立窗口','device','id'],
    ['devices','在本机管理设备与黑名单','mode','scope','id','room'],
    ['pair','在本机面板核对并配对设备','mode','id','address'],
    ['notifications','配置或测试本机系统通知','mode'],
    ['fork','在原电脑从已有会话新建分支并发送','device','baseId','text','requestId','model','effort','fileCount'],
    ['create','在原电脑新建会话并发送','device','baseId','text','requestId','model','effort','fileCount'],
    ['outbox','查看本设备在原会话的待发消息','device','id'],
    ['unqueue','取消本设备在原会话的待发消息','device','id','requestId'],
    ['enqueue','将下一条消息放入宿主机队列','device','id','text','requestId','model','effort','fileCount','requireShared'],
    ['send','用户在原会话发消息','device','id','text','requestId','model','effort','fileCount','requireShared'],['watch','读取本轮输出','device','id','requestId','rev'],['interrupt','停止本轮生成','device','id','requestId']].map(([action,label,...args])=>({
    name:'lan_'+action,title:label,description:label,inputSchema:schema(args,action==='devices'?['id','room']:action==='pair'?['address']:[]),
    annotations:{readOnlyHint:!['create','fork','send','interrupt','enqueue','unqueue','window','pair','devices','notifications','upload','discard'].includes(action),destructiveHint:['create','fork','send','interrupt','enqueue','unqueue','pair','devices'].includes(action),openWorldHint:true},
    _meta:{ui:{visibility:['app']},'openai/visibility':'private','openai/widgetAccessible':true}
  }))
];
async function openPanel({device,id}){
  if((device&&device!=='self'&&!/^[a-f0-9]{24}$/.test(device))||(id&&id!=='new'&&!host.uuid.test(id)))host.problem('REQUEST');
  if(device&&device!=='self'&&!(await local('status')).devices.some(x=>x.id===device))host.problem('OFFLINE');
  const url=origin+'/#'+settings().token+(device&&id?'/'+device+'/'+id:'');
  const [cmd,...args]=process.platform==='win32'?['rundll32.exe','url.dll,FileProtocolHandler',url]:[process.platform==='darwin'?'open':'xdg-open',url];
  await new Promise((ok,no)=>{
    const proc=spawn(cmd,args,{stdio:'ignore',windowsHide:true});
    const fail=()=>no(Object.assign(new Error('WINDOW'),{code:'WINDOW'}));
    proc.on('error',fail);proc.on('exit',code=>code===0?ok():fail());
    const timer=setTimeout(()=>{proc.unref();ok();},2500);timer.unref();
    proc.on('close',()=>clearTimeout(timer));
  });
  return {opened:true};
}
function send(obj){process.stdout.write(JSON.stringify({jsonrpc:'2.0',...obj})+'\n');}
async function receive({method,id,params:p}){
  if(id==null)return;
  const reply=result=>send({id,result});
  const fail=(code,message)=>send({id,error:{code,message}});
  switch(method){
    case 'initialize':return reply({protocolVersion:['2025-11-25','2025-06-18','2025-03-26','2024-11-05'].includes(p?.protocolVersion)?p.protocolVersion:'2025-11-25',
        capabilities:{tools:{},resources:{}},serverInfo:{name:'codex-lan',version:'3.8.1'}});
    case 'ping':return reply({});
    case 'resources/list':return reply({resources:[resource]});
    case 'resources/templates/list':return reply({resourceTemplates:[]});
    case 'resources/read':
      if(p?.uri!==uri)return fail(-32602,'Unknown resource');
      return reply({contents:[{uri,mimeType,text:panel,_meta:{ui:{prefersBorder:false,csp:{connectDomains:[],resourceDomains:[]}}}}]});
    case 'tools/list':return reply({tools});
    case 'tools/call':{
      if(!tools.some(t=>t.name===p?.name))return fail(-32602,'Unknown tool');
      if(p.name==='lan_sessions'){
        reply({content:[{type:'text',text:'请在局域网会话面板选择设备。若界面无响应，也可运行 node lan.mjs。'}],structuredContent:{version:'3.8.1'}});
        start().catch(()=>{});return;
      }
      try{
        const action=p.name.slice(4);
        const data=action==='status'?await start():action==='window'?await openPanel(p.arguments||{}):await local(action,p.arguments||{});
        return reply({content:[{type:'text',text:'操作完成'}],_meta:{lan:data}});
      }catch(e){return reply({isError:true,content:[{type:'text',text:message(e)}]});}
    }
    default:return fail(-32601,'Method not found');
  }
}
createInterface({input:process.stdin,crlfDelay:Infinity}).on('line',line=>{
  try{const req=JSON.parse(line);receive(req).catch(()=>send({id:req?.id??null,error:{code:-32603,message:'Request failed'}}));}
  catch {send({id:null,error:{code:-32700,message:'Parse error'}});}
});
