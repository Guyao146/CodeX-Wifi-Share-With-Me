import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {setTimeout as delay} from 'node:timers/promises';
import {conversations} from '../plugins/codex-lan/conversation.mjs';
import {mesh} from '../plugins/codex-lan/link.mjs';
import host from '../plugins/codex-lan/host.cjs';
const id='01912345-1111-7777-8888-123456789abc';
const post=(text,opts={})=>({id,requestId:randomBytes(16).toString('hex'),text,...opts});
async function until(predicate){
  for(let i=0;i<150;i++){if(await predicate())return;await delay(20);}
  assert.fail('timeout');
}
function fixture(options={}){
  const started=[],handlers=[];
  let owner='mine',locked=false,fail=false,sending=false;
  const driver={
    attachmentHome:options.home,
    identity:async()=>owner,
    collect:async()=>({id,cwd:options.home||process.cwd()}),
    withServer:async(fn,note)=>fn(async(method,params)=>{
      if(method==='model/list')return {data:[{model:'demo',supportedReasoningEfforts:[{reasoningEffort:'high'}]}]};
      if(method==='thread/turns/list')return {data:[]};
      if(method==='thread/resume'){
        if(locked)host.problem('WRITER');
        return {thread:{id},sandbox:{type:'workspaceWrite'},approvalPolicy:'on-request'};
      }
      if(method==='turn/start'){
        assert.equal(sending,false);sending=true;started.push(params);
        if(fail)host.problem('TIMEOUT');
        handlers.push(note);return {turn:{id:'turn'+started.length}};
      }
      assert.fail(method);
    })
  };
  const act=conversations('mine',driver,{queueDelay:20});
  const done=()=>{sending=false;handlers.shift()({method:'turn/completed',params:{threadId:id,turn:{id:'turn'+started.length,status:'completed'}}});};
  return {act,done,started,lock:flag=>locked=flag,fail:()=>fail=true,switch:()=>owner='other'};
}
test('排队严格按顺序接续，去重，允许撤销，保留模型和思考强度',async()=>{
  const f=fixture(),a=post('1'),b=post('2',{model:'demo',effort:'high'}),c=post('3'),d=post('4');
  await f.act('send',a);
  await f.act('enqueue',b);await f.act('enqueue',b);
  await f.act('enqueue',c);await f.act('enqueue',d);
  assert.equal((await f.act('outbox',{id})).items.length,3);
  assert.equal((await f.act('outbox',{id},'other')).items.length,0);
  await assert.rejects(f.act('unqueue',c,'other'),{code:'GONE'});
  await assert.rejects(f.act('send',post('jump')),{code:'QUEUE_PENDING'});
  await f.act('unqueue',c);
  await delay(200);assert.equal(f.started.length,1);
  f.done();await until(()=>f.started.length===2);
  assert.equal(f.started[1].model,'demo');assert.equal(f.started[1].effort,'high');
  f.done();await until(()=>f.started.length===3);
  assert.deepEqual(f.started.map(x=>x.input[0].text),['1','2','4']);
  f.done();assert.equal(f.act.pending(),0);
  assert.ok((await f.act('enqueue',b)).accepted);assert.equal(f.started.length,3);
});
test('写入锁未解除时等待、取消、限制长度，提交结果不明时暂停且不重发',async()=>{
  const f=fixture();f.lock(true);const a=post('1');
  await f.act('enqueue',a);
  for(let i=0;i<11;i++)await f.act('enqueue',post('other'));
  await assert.rejects(f.act('enqueue',post('full')),{code:'QUEUE_FULL'});
  await until(async()=> (await f.act('outbox',{id})).items[0]?.reason==='WRITER');
  assert.equal(f.started.length,0);f.fail();f.lock(false);
  await until(async()=> (await f.act('outbox',{id})).items[0]?.state==='failed');
  await delay(90);assert.equal(f.started.length,1);
  for(const item of (await f.act('outbox',{id})).items)await f.act('unqueue',{id,requestId:item.requestId});
  assert.equal(f.act.pending(),0);
});
test('共享连接不可用时不自动转到独立进程，切换账号拒绝发送',async()=>{
  const f=fixture(),a=post('lock',{requireShared:'yes'});await f.act('enqueue',a);
  await until(async()=> (await f.act('outbox',{id})).items[0]?.reason==='SHARED');
  await f.act('unqueue',a);
  const b=post('account');await f.act('enqueue',b);f.switch();
  await until(async()=> (await f.act('outbox',{id})).items[0]?.state==='failed');
  assert.equal(f.started.length,0);
});
test('TLS 发起端断开后宿主机仍执行原会话队列，保留附件',async t=>{
  const home=await mkdtemp(join(tmpdir(),'queue-'));
  const f=fixture({home}),key=randomBytes(32);
  const base={nets:[{address:'127.0.0.1',has:ip=>ip==='127.0.0.1'}],key,manual:true,port:0};
  const a=mesh({...base,handler:f.act}),b=mesh({...base,handler:()=>assert.fail()});
  t.after(async()=>{a.close();b.close();await rm(home,{recursive:true,force:true});});
  await a.start();await b.start();b.dial('127.0.0.1',a.self,a.servers[0].address().port);
  await until(()=>b.peers.size>0);
  const peer=b.peers.get(a.self);assert.ok(peer.queue);
  await peer.request('send',post('one'));
  const item=post('two',{fileCount:'1'});
  await peer.request('upload',{requestId:item.requestId,target:'send:'+id,index:'0',name:'a.txt',size:'3',offset:'0',data:'YWJj',digest:''});
  const queued=await peer.request('enqueue',item);
  assert.equal(queued.items[0].files,'1');assert.equal(queued.total,1);
  b.close();f.done();await until(()=>f.started.length===2);
  const path=JSON.parse(f.started[1].input[1].text.split('\n').at(-1))[0];
  assert.equal(await readFile(path,'utf8'),'abc');f.done();
});
