import test from 'node:test';
import assert from 'node:assert/strict';
import {basename} from 'node:path';
import {randomBytes} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {createSocket} from 'node:dgram';
import {mesh,secret,beacon,verify,privateIP} from '../plugins/codex-lan/link.mjs';
import {conversations,history} from '../plugins/codex-lan/conversation.mjs';
import host from '../plugins/codex-lan/host.cjs';
const identity='["demo","team"]',seed=randomBytes(32),key=secret(seed,identity);
const aId='0123456789abcdef01234567',thread='01912345-1111-7777-8888-123456789abc';
const nets=[{address:'127.0.0.1',broadcast:'127.0.0.1',has:ip=>ip==='127.0.0.1'}];
const user={isActive:true,userId:'demo',sessionId:'1',selectedWorkspaceAccountId:'team',workspaces:[{accountId:'team'}]};
const item={name:'同步验证',id:thread,preview:'hidden prompt',updatedAt:50,cwd:process.cwd()};
function mock(who=()=>user,turns=[]) {
 const driver={...host,withServer:async(fn,note)=>fn(async(method,p)=>{
  if(method==='accountSession/list')return {activeSessionId:'1',sessions:[who()]};
  if(method==='thread/list'){
   assert.equal(p.currentAccountOnly,true);assert.equal(p.archived,false);
   return {data:[item,{...item,id:'01912345-1111-7777-8888-123456789abd',parentThreadId:item.id}]};
  }
  if(method==='thread/turns/list')return {data:[{status:'completed',items:[{type:'userMessage',content:[{type:'text',text:'问题'}]},{type:'commandExecution',result:'sensitive'},{type:'agentMessage',text:'回复'}]}]};
  if(method==='thread/resume'){
   assert.equal(p.threadId,thread);assert.equal(p.approvalPolicy,'on-request');
   return {thread:{id:thread},sandbox:{type:'workspaceWrite'},approvalPolicy:'on-request'};
  }
  if(method==='turn/start'){
   turns.push(p);
   setTimeout(()=>note({method:'turn/completed',params:{threadId:thread,turn:{id:'ok',status:'completed'}}}),50);
   return {turn:{id:'ok'}};
  }
  assert.fail(method);
 })};
 return driver;
}
test('服务商模式保留账号过滤，严格限制服务商，不接受登录失效、切换接口或另一个活动账号',async()=>{
 let type='apiKey',provider='openai',active=false,url='http://127.0.0.1:9000/v1';
 const rpc=async(method,p)=>{
   if(method==='accountSession/list')return {sessions:active?[user]:[],activeSessionId:active?'1':null};
   if(method==='account/read')return {account:type?{type}:null,userId:null,requiresOpenaiAuth:provider==='openai'};
   if(method==='config/read')return {config:{model_provider:provider,model_providers:{demo:{base_url:url}}}};
   if(method==='thread/list'){
     assert.equal(p.currentAccountOnly,true);assert.deepEqual(p.modelProviders,[provider]);
     return {data:[{...item,modelProvider:provider},{...item,id:'01912345-1111-7777-8888-123456789abd',modelProvider:'other'}]};
   }
   assert.fail(method);
 };
 await assert.rejects(host.identity(rpc),{code:'LOGIN'});
 const key=(await host.current(rpc,{provider:true})).identity;
 assert.equal((await host.collect(rpc,'list',key)).items.length,1);
 type=null;
 await assert.rejects(host.identity(rpc,key),{code:'PROVIDER'});
 provider='demo';
 await assert.rejects(host.collect(rpc,'list',key),{code:'MISMATCH'});
 const local=(await host.current(rpc,{provider:true})).identity;
 assert.ok(!local.includes('127.0.0.1'));
 assert.equal((await host.collect(rpc,'list',local)).items.length,1);
 url+='b';
 await assert.rejects(host.collect(rpc,'list',local),{code:'MISMATCH'});
 active=true;
 await assert.rejects(host.current(rpc,{provider:true}),{code:'PROVIDER'});
 assert.equal(await host.identity(rpc),identity);
});
test('账号、工作区、设备组密钥三者均须相符，过期的通知无效',()=>{
 const v=beacon(key,aId);assert.equal(verify(key,v),aId);
 for(const k of [secret(seed,'["other","team"]'),secret(seed,'["demo","other"]'),secret(randomBytes(32),identity)])assert.equal(verify(k,v),undefined);
 assert.equal(verify(key,v,Date.now()+600000),undefined);
 assert.equal(verify(key,v+'x'),undefined);assert.ok(!v.includes('demo'));
});
test('局域网范围',()=>{
 for(const ip of ['10.1.2.3','172.16.31.1','192.168.11.24'])assert.ok(privateIP(ip));
 for(const ip of ['127.0.0.1','172.32.1.1','8.8.8.8','10.2.3.500'])assert.ok(!privateIP(ip));
});
test('真实 UDP 发现和双向 TLS 1.3，错误密钥无法连接',async()=>{
 const receiver=createSocket('udp4');
 await new Promise(ok=>receiver.bind(0,'127.0.0.1',ok));const port=receiver.address().port;await new Promise(ok=>receiver.close(ok));
 const base={nets,key,handler:conversations(identity,mock()),port:0,manual:true};
 const a=mesh({...base,name:'Windows'}),b=mesh({...base,name:'Ubuntu',discoveryPort:port,manual:false});
 const x=mesh({...base,key:randomBytes(32)});
 const sender=createSocket('udp4');
 try{
  await b.start();await a.start();await x.start();
  x.dial('127.0.0.1',b.self,b.servers[0].address().port);
  await delay(150);assert.equal(x.peers.size,0);assert.equal(b.peers.size,0);
  const receive=mesh(base);
  try{
   await receive.start();
   const dest=receive.servers[0].address().port;
   a.dial('127.0.0.1',receive.self,dest);
   await delay(150);
   assert.equal(a.peers.get(receive.self).socket.getProtocol(),'TLSv1.3');
   assert.ok(a.peers.get(receive.self).signals);
   const lamps=await a.peers.get(receive.self).request('signals');
   assert.equal(lamps.rows[0].state,'done');
   assert.equal(lamps.rows[0].title,undefined);
   assert.equal((await receive.peers.get(a.self).request('list')).items.length,1);
   assert.equal((await a.peers.get(receive.self).request('view',{id:thread})).messages.length,3);
   sender.send(beacon(key,a.self),port,'127.0.0.1');
   await delay(150);assert.ok(b.stats().seen>0);
  }finally{receive.close();}
 }finally{sender.close();a.close();b.close();x.close();}
});
test('仅返回标题，选中后读取文字和工具摘要，排除原始输出',async()=>{
 const act=conversations(identity,mock());
 const r=await act('list');
 assert.deepEqual(r.items,[{title:item.name,id:thread,time:50,folder:basename(item.cwd),state:'done'}]);
 const h=await act('view',{id:thread});
 assert.deepEqual(h.messages.filter(m=>m.role!=='activity'),[{role:'user',text:'问题'},{role:'assistant',text:'回复'}]);
 assert.equal(h.messages[1].entries[0].label,'运行命令');
 assert.ok(!JSON.stringify(h).includes('sensitive'));
 await assert.rejects(act('exec',{}),/REQUEST/);
 await assert.rejects(act('view',{id:'fake'}),/REQUEST/);
});
async function listedTitle(fields){
 const driver=mock();
 const rpc=async(method,params)=>method==='thread/list'?{data:[{...item,...fields}]}:driver.withServer(send=>send(method,params));
 const page=await host.collect(rpc,'list',identity);
 assert.equal(page.items.length,1);
 assert.ok(!('preview' in page.items[0]));
 return page.items[0].title;
}
test('宿主机正式标题等于预览时保留名称，并优先使用改名后的标题',async()=>{
 const name='查看项目运行日志';
 assert.equal(await listedTitle({name,preview:name}),name);
 assert.equal(await listedTitle({name:'修复连接',preview:name}),'修复连接');
 assert.equal(await listedTitle({name:' 任务\u202e标题\t1 ',preview:null}),'任务 标题 1');
 const long='😺'.repeat(130);
 assert.equal(await listedTitle({name:long,preview:long}),long);
 assert.equal(await listedTitle({name:'<environment_context>private',preview:null}),'未命名会话 · 789abc');
});
test('无正式标题时使用宿主机预览，限制长度并排除内部上下文',async()=>{
 assert.equal(await listedTitle({name:null,preview:'检查插件同步'}),'检查插件同步');
 assert.equal(await listedTitle({name:'  ',preview:'🌟'.repeat(160)}),'🌟'.repeat(120));
 for(const preview of ['',null,5,'  <environment_context>private','<app-context>private']){
   assert.equal(await listedTitle({name:null,preview}),'未命名会话 · 789abc');
 }
});
test('切换工作区立即拒绝读取',async()=>{
 let i=0;
 const act=conversations(identity,mock(()=>++i===1?user:{...user,userId:'other'}));
 await assert.rejects(act('list'),/MISMATCH/);
});
test('原机续聊只传文字到原编号，不重复发送，禁止传入外部命令选项',async()=>{
 const turns=[],act=conversations(identity,mock(undefined,turns));
 const args={id:thread,text:'下一步',requestId:randomBytes(16).toString('hex'),cwd:'ignored'};
 assert.ok((await act('send',args)).accepted);await act('send',args);
 assert.deepEqual(turns,[{threadId:thread,input:[{type:'text',text:'下一步',text_elements:[]}]}]);
 await assert.rejects(act('send',{...args,requestId:randomBytes(16).toString('hex')}),/BUSY/);
 await delay(90);
});
