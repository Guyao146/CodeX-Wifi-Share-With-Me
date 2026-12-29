import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {generateKeyPair,SignJWT} from 'jose';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {validate} from '../plugins/codex-lan/signin.mjs';
import {check,groupKey} from '../plugins/codex-lan/group.mjs';
import {page} from '../plugins/codex-lan/render.mjs';
import {conversations} from '../plugins/codex-lan/conversation.mjs';
import host from '../plugins/codex-lan/host.cjs';
const identity='["demo","account"]';
const id='01912345-1111-7777-8888-123456789abc';
const requestId=randomBytes(16).toString('hex');

test('OIDC 使用测试签名验证受众、身份、nonce、有效期与邮箱',async()=>{
  const {privateKey,publicKey}=await generateKeyPair('RS256');
  const client='oaiapp_demo001',email='sample@example.invalid',nonce='random-test';
  const now=Math.floor(Date.now()/1000);
  const create=overrides=>new SignJWT({iss:'https://auth.openai.com',sub:'demo',aud:client,iat:now,
    exp:now+120,nonce,email,email_verified:true,...overrides})
    .setProtectedHeader({alg:'RS256',kid:'test'}).sign(privateKey);
  const verify=async p=>validate(await create(p),client,nonce,email,publicKey);
  const result=await verify({});
  assert.deepEqual(Object.keys(result),['binding','until']);
  assert.notEqual(result.binding,(await verify({sub:'other'})).binding);
  for(const bad of [{iss:'other'},{aud:'other'},{exp:now-60},{nonce:'other'},{email_verified:false},{email:'other'},{azp:'other'}]){
    await assert.rejects(verify(bad));
  }
});

test('相同设备组、账号和工作区自动互认，支持从旧版独立升级',t=>{
  const home=mkdtempSync(join(tmpdir(),'codex-lan-test-'));
  t.after(()=>rmSync(home,{recursive:true,force:true}));
  const source=join(home,'repo'),base=join(home,'v3'),v2=join(home,'v2');
  for(const dir of [source,base,v2])mkdirSync(dir);
  const opt={source,base,identity};
  const a=groupKey(opt);
  assert.ok(a.created);
  const group=join(base,'devices.key');
  assert.deepEqual(a.key,groupKey({...opt,group}).key);
  assert.notDeepEqual(a.key,groupKey({...opt,identity:'other'}).key);
  assert.notDeepEqual(a.key,groupKey({...opt,verified:{binding:'verified'}}).key);
  assert.throws(()=>groupKey({...opt,group:join(source,'devices.key')}),/KEYPATH/);
  const prev=randomBytes(32);
  writeFileSync(join(v2,'config.json'),JSON.stringify({secret:prev.toString('hex'),account:check(prev,identity)}),{mode:0o600});
  const upgrade=()=>groupKey({...opt,fromV2:true}).key;
  assert.notDeepEqual(upgrade(),prev);assert.deepEqual(upgrade(),upgrade());
  assert.throws(()=>groupKey({...opt,fromV2:true,identity:'other'}),/MISMATCH/);
});

test('标题列表无固定 500 条限制，跨请求继续翻页',async()=>{
  const account={sessionId:'s',isActive:true,userId:'demo',selectedWorkspaceAccountId:'account',workspaces:[{accountId:'account'}]};
  const rpc=async(method,p)=>{
    if(method==='accountSession/list')return {activeSessionId:'s',sessions:[account]};
    if(method==='thread/turns/list'){assert.equal(p.itemsView,'notLoaded');return {data:[]};}
    assert.equal(method,'thread/list');assert.equal(p.currentAccountOnly,true);
    const offset=Number(p.cursor||0);
    const data=Array.from({length:Math.min(p.limit,523-offset)},(_,i)=>({
      id:id.slice(0,-6)+String(offset+i).padStart(6,'0'),name:'title '+(offset+i)}));
    return {data,nextCursor:offset+data.length<523?String(offset+data.length):null};
  };
  const act=conversations(identity,{withServer:fn=>fn(rpc),collect:host.collect});
  let cursor='',ids=new Set();
  do{
    const r=await act('list',{cursor});cursor=r.next;
    assert.ok(r.items.length<=200);
    for(const row of r.items)ids.add(row.id);
  }while(cursor);
  assert.equal(ids.size,523);
});

function demo({unfinished=false}={}){
  let notify,cancel;
  const driver={
    identity:async()=>identity,collect:async()=>({id}),
    withServer:async(fn,note)=>{
      if(note)notify=note;
      return fn(async(method,p)=>{
        if(method==='thread/turns/list')return {data:[{status:unfinished?'interrupted':'completed',completedAt:unfinished?null:22,items:[]}]};
        if(method==='thread/resume')return {thread:{id},sandbox:{type:'workspaceWrite'},approvalPolicy:'on-request'};
        if(method==='turn/start')return {turn:{id:'turn'}};
        if(method==='turn/interrupt'){
          cancel=p;notify({method:'turn/completed',params:{threadId:id,turn:{id:'turn',status:'interrupted'}}});return {};
        }
        assert.fail(method);
      });
    }
  };
  return {act:conversations(identity,driver),cancel:()=>cancel,
    item:(method,item)=>notify({method,params:{threadId:id,turnId:'turn',item}}),
    delta:(delta,turnId='turn')=>notify({method:'item/agentMessage/delta',params:{threadId:id,itemId:'item',turnId,delta}})};
}
test('流式输出隔离其他轮次，只有发起的客户端能停止自己的任务',async()=>{
  const d=demo(),args={id,requestId};
  await d.act('send',{...args,text:'demo'},'first');
  const start=await d.act('watch',args,'first');
  const waiting=d.act('watch',{...args,rev:start.rev},'first');
  d.delta('other','other');d.delta('第一段');d.delta(' 第二段');
  assert.equal((await waiting).partial,'第一段 第二段');
  await assert.rejects(d.act('interrupt',args,'second'),/GONE/);
  await assert.rejects(d.act('interrupt',{...args,requestId:'invalid'},'first'),/GONE/);
  await d.act('interrupt',args,'first');
  assert.deepEqual(d.cancel(),{threadId:id,turnId:'turn'});
  await new Promise(ok=>setImmediate(ok));
  assert.equal((await d.act('watch',args,'first')).running,false);
});
test('另一进程中尚未写入结束记录的会话拒绝新一轮',async()=>{
  const d=demo({unfinished:true});
  assert.equal((await d.act('view',{id})).unfinished,true);
  await assert.rejects(d.act('send',{id,requestId,text:'test'}),/INCOMPLETE/);
});
test('公开工具状态与进度，保留顺序，不传原始输出、参数、差异或内部推理',async()=>{
  const d=demo(),args={id,requestId};
  await d.act('send',{...args,text:'demo'});
  const command={id:'1',type:'commandExecution',command:'private text',status:'inProgress'};
  d.item('item/started',command);
  assert.equal((await d.act('watch',args)).activity[0].state,'running');
  d.item('item/completed',{type:'reasoning',summary:['private text'],content:['private text']});
  d.item('item/completed',{type:'agentMessage',phase:'commentary',text:'正在检查'});
  d.item('item/completed',{...command,status:'failed',exitCode:1,aggregatedOutput:'private text',durationMs:911});
  d.item('item/completed',{type:'mcpToolCall',server:'demo',tool:'read',arguments:'private text',result:{content:['private text']}});
  d.item('item/completed',{type:'fileChange',changes:[{kind:{type:'update'},path:'private text',diff:'private text'}]});
  const {activity}=await d.act('watch',args);
  assert.equal(activity.length,4);assert.equal(activity[0].state,'failed');assert.equal(activity[0].ms,911);
  assert.equal(activity[0].detail,'退出码 1');assert.equal(activity[1].note,'正在检查');
  assert.equal(activity[2].label,'demo / read');assert.equal(activity[3].detail,'修改 1 个文件');
  assert.ok(!JSON.stringify(activity).includes('private text'));
  await d.act('interrupt',args);
});

test('本机与 MCP 使用同一个离线界面，静态资源完整',()=>{
  assert.ok(page.includes('function openThread('));
  assert.ok(page.includes('function call('));
  assert.ok(page.includes('prefers-color-scheme'));
  assert.doesNotMatch(page,/\.innerHTML|<script[^>]+src=|\/\* (ui|transport|theme) \*\//);
  for(const match of page.matchAll(/<script>([\s\S]*?)<\/script>/g))new Function(match[1]);
});

function mockDesktop(){
  const requests=[];
  const newId='01912345-1111-7777-8888-123456789abb';
  const latest={id:'native-turn',status:'interrupted',completedAt:null,items:[]};
  const driver={
    newDirectory:()=>'/private/only-on-host',
    identity:async()=>identity,collect:async(rpc,action,who,base)=>{
      assert.equal(base,id);assert.equal(who,identity);
      return {cwd:'/approved/only-on-host',id,model:'demo',effort:'low'};
    },
    withServer:async(fn,note)=>fn(async(method,params)=>{
      requests.push([method,params]);
      if(method==='model/list')return {data:[{model:'hidden',hidden:true},{model:'demo',isDefault:true,displayName:'Demo',supportedReasoningEfforts:[{reasoningEffort:'low'},{reasoningEffort:'high'}]}]};
      if(method==='thread/turns/list')return {data:[latest]};
      if(method==='thread/fork')return {thread:{id:newId,forkedFromId:params.threadId},cwd:params.cwd,sandbox:{type:'workspaceWrite'},approvalPolicy:'on-request'};
      if(['thread/start','thread/resume'].includes(method))return {thread:{id:method==='thread/start'?newId:id},sandbox:{type:'workspaceWrite'},approvalPolicy:'on-request'};
      if(method==='turn/start'){
        setTimeout(()=>note({method:'turn/completed',params:{threadId:params.threadId,turn:{id:'created',status:'completed'}}}),15);
        return {turn:{id:'created'}};
      }
      assert.fail(method);
    })
  };
  return {act:conversations(identity,driver),requests,newId,latest};
}
test('区分接口缺失、会话恢复、权限和参数错误',()=>{
  assert.equal(host.rpcFailure('thread/resume',{code:-32601}),'VERSION');
  assert.equal(host.rpcFailure('thread/resume',{code:-32600,message:'no rollout found for thread id example'}),'ROLLOUT');
  assert.equal(host.rpcFailure('turn/start',{code:-32602}),'TURN_PARAMS');
  assert.equal(host.rpcFailure('turn/start',{code:-32600,message:'invalid sandbox policy'}),'POLICY');
  assert.equal(host.rpcFailure('thread/resume',{code:-32000}),'RESUME');
});
test('区分已结束但仍被桌面占用的会话，锁文件存在本身不代表占用',()=>{
  assert.equal(host.rpcFailure('thread/resume',{code:-32600,message:'thread '+id+' already has an active writer'}),'WRITER');
  const file={dev:0x801n,ino:100n},row='102: FLOCK  ADVISORY  WRITE 456 08:01:100 0 EOF';
  assert.equal(host.writerHeld(file,row),true);
  assert.equal(host.writerHeld(file,''),false);
  assert.equal(host.writerHeld(file,row.replace('WRITE','READ')),false);
  assert.equal(host.writerHeld(file,row.replace('08:01','08:02')),false);
  assert.equal(host.writerHeld(file,row.replace('100 ','1100 ')),false);
  assert.equal(host.writerHeld(file,row.replace('FLOCK','-> FLOCK')),false);
  assert.equal(host.hasWriter('../invalid'),false);
});
test('恢复冲突不重发、不自动分支、不调用 turn/start',async()=>{
  let calls=[];
  const driver={identity:async()=>identity,collect:async()=>({id}),withServer:(fn)=>fn(async method=>{
    calls.push(method);
    if(method==='thread/turns/list')return {data:[]};
    if(method==='thread/resume')host.problem('WRITER');
    assert.fail(method);
  })};
  await assert.rejects(conversations(identity,driver)('send',{id,requestId,text:'test'}),/WRITER/);
  assert.deepEqual(calls,['thread/turns/list','thread/resume']);
});
test('仅显式分支后在新编号发送，沿用原目录和权限，拒绝活动中的会话和重复提交',async()=>{
  const {act,requests,latest,newId}=mockDesktop();
  const args={baseId:id,text:'test',requestId,model:'demo',effort:'low',cwd:'ignore'};
  await assert.rejects(act('fork',{...args,baseId:''}),/REQUEST/);
  await assert.rejects(act('fork',args),/BUSY/);
  assert.ok(!requests.some(([n])=>n==='thread/fork'));
  await new Promise(r=>setImmediate(r));
  latest.status='completed';
  assert.equal((await act('fork',args)).id,newId);
  assert.equal((await act('fork',args)).id,newId);
  await assert.rejects(act('create',args),/REQUEST/);
  assert.equal(requests.filter(([n])=>n==='thread/fork').length,1);
  const params=requests.find(([n])=>n==='thread/fork')[1];
  assert.deepEqual([params.threadId,params.cwd,params.sandbox,params.approvalPolicy,params.deferGoalContinuation],[id,'/approved/only-on-host','workspace-write','on-request',true]);
  assert.equal(requests.find(([n])=>n==='turn/start')[1].threadId,newId);
  assert.equal(requests.filter(([n])=>n==='turn/start').length,1);
});
test('新建会话只用宿主机选择的目录，按模型校验强度并防止重复新建',async()=>{
  const {act,requests,newId}=mockDesktop();
  const opts=await act('models');
  assert.deepEqual(opts.models.map(m=>m.id),['demo']);
  const args={text:'test',baseId:id,model:'demo',effort:'high',requestId,cwd:'untrusted'};
  await assert.rejects(act('create',{...args,model:'hidden'}),/MODEL/);
  await assert.rejects(act('create',{...args,effort:'invalid'}),/MODEL/);
  await assert.rejects(act('create',{...args,baseId:'../escape'}),/REQUEST/);
  assert.equal((await act('create',args)).id,newId);
  assert.equal((await act('create',args)).id,newId);
  const starts=requests.filter(([method])=>method==='thread/start');
  assert.equal(starts.length,1);assert.equal(starts[0][1].cwd,'/approved/only-on-host');
  assert.equal(starts[0][1].model,'demo');assert.equal(starts[0][1].approvalPolicy,'on-request');
  const turn=requests.find(([method])=>method==='turn/start')[1];
  assert.equal(turn.threadId,newId);assert.equal(turn.model,'demo');assert.equal(turn.effort,'high');
  assert.equal(turn.cwd,undefined);
});
test('新目录在宿主机生成，已有会话可切换模型和强度',async()=>{
  const a=mockDesktop(),b=mockDesktop();
  const opts={requestId,text:'test',model:'demo',effort:'low'};
  await a.act('create',opts);
  assert.equal(a.requests.find(([k])=>k==='thread/start')[1].cwd,'/private/only-on-host');
  b.latest.status='completed';
  await b.act('send',{...opts,id});
  const turn=b.requests.find(([k])=>k==='turn/start')[1];
  assert.deepEqual([turn.threadId,turn.model,turn.effort],[id,'demo','low']);
});
test('旁观原生会话时继续同步进度和最终消息，不恢复或启动任务',async()=>{
  const {act,requests,latest}=mockDesktop();
  const first=await act('view',{id});
  assert.ok(first.unfinished);assert.equal(first.error,undefined);
  const waiting=act('follow',{id,revision:first.revision});
  setTimeout(()=>latest.items.push({type:'agentMessage',phase:'commentary',text:'测试进度'}),70);
  assert.ok((await waiting).changed);
  const progress=await act('view',{id});
  assert.equal(progress.messages[0].entries[0].note,'测试进度');
  latest.status='completed';latest.items.push({type:'agentMessage',text:'结束'});
  assert.ok((await act('follow',{id,revision:progress.revision})).changed);
  const final=await act('view',{id});
  assert.ok(!final.unfinished);assert.equal(final.messages.at(-1).text,'结束');
  assert.ok(requests.every(([method])=>method==='thread/turns/list'));
});
