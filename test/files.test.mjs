import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,createHash} from 'node:crypto';
import {mkdtemp,rm,readFile,symlink,mkdir,readdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import {conversations} from '../plugins/codex-lan/conversation.mjs';
import {uploads,storeFiles} from '../plugins/codex-lan/files.mjs';
import {mesh} from '../plugins/codex-lan/link.mjs';

const id='01912345-1111-7777-8888-123456789abc',other='01912345-1111-7777-8888-123456789abd';
const requestId=randomBytes(16).toString('hex'),target='send:'+id;
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64');
const chunk=96*1024,sha=bytes=>createHash('sha256').update(bytes).digest('hex');
function part(bytes=png,offset=0,index=0,name='图.png'){
  return {requestId,target,index:String(index),name,size:String(bytes.length),offset:String(offset),
    data:bytes.subarray(offset,offset+chunk).toString('base64'),digest:sha(bytes)};
}
async function temp(t){
  const path=await mkdtemp(join(tmpdir(),'file-test-'));
  t.after(()=>rm(path,{recursive:true,force:true}));return path;
}
test('拒绝跨设备、跨会话、错序、重复、篡改、未完成或超时的附件',()=>{
  let now=0;
  const q=uploads(()=>now),b=randomBytes(chunk+31);
  const take=(peer='a',where=target)=>q.take(peer,requestId,where,'1');
  const first=part(b),last=part(b,chunk);
  assert.throws(()=>q.put('a',last));
  assert.equal(q.put('a',first).offset,chunk);
  assert.throws(()=>take());
  assert.throws(()=>q.put('a',first));
  assert.equal(q.put('a',last).sha256,sha(b));
  assert.throws(()=>take('b'));
  assert.throws(()=>take('a','fork:'+id));
  assert.throws(()=>take('a','send:'+other));
  assert.throws(()=>q.take('a',requestId,target,undefined));
  assert.deepEqual(take()[0].bytes,b);
  assert.throws(()=>take());
  assert.throws(()=>q.put('a',{...part(),digest:sha(b)}));
  q.put('a',part());now+=600001;assert.throws(()=>take());
  q.put('a',part());q.cancel('a',requestId);assert.throws(()=>take());
});
test('路径、文件名、大小和数量限制',()=>{
  const q=uploads();
  for(const name of ['../x','C:\\x','a:b','/.env','.git','CON.txt','a\nb','image.','a'.repeat(181)]){
    assert.throws(()=>q.put('a',{...part(),name}));
  }
  for(const extra of [{size:'26214401'},{index:'10'},{size:'1'},{offset:'-1'},{target:'../abc'},{data:'!'}]){
    assert.throws(()=>q.put('a',{...part(),...extra}));
  }
  for(let i=0;i<10;i++)q.put('a',part(Buffer.alloc(0),0,i));
  assert.equal(q.take('a',requestId,target,'10').length,10);
});
test('拒绝链接目录，同名文件互不覆盖，伪装图片只当普通附件',async t=>{
  const home=await temp(t),link=join(home,'Codex-LAN'),other=await temp(t);
  await symlink(other,link,process.platform==='win32'?'junction':'dir');
  await assert.rejects(storeFiles(id,[],home),{code:'FILE_SAVE'});
  assert.deepEqual(await readdir(other),[]);
  await rm(link,{force:true});
  await mkdir(link,{mode:0o700});
  const f={name:'a.png',bytes:Buffer.from('test')},v=await storeFiles(id,[f,f],home);
  assert.equal(v.inputs[0].type,'text');
  const paths=JSON.parse(v.inputs[0].text.split('\n').at(-1));
  assert.notEqual(paths[0],paths[1]);
  assert.deepEqual(await readFile(paths[1]),f.bytes);
  await v.discard();
  await assert.rejects(readFile(paths[0]));
});
function fixture(home,opts={}){
  let notify,standalone=0,closed=0;
  const calls=[];
  const rpc=async(method,p)=>{
    calls.push([method,p]);
    switch(method){
      case 'thread/loaded/list':return {data:opts.unloaded?[]:[id]};
      case 'thread/read':return {thread:{id,status:{type:opts.busy?'active':'idle'}}};
      case 'thread/turns/list':return {data:[]};
      case 'thread/resume':
      case 'thread/start':
      case 'thread/fork':return {thread:{id:method==='thread/resume'?id:other,forkedFromId:id},cwd:home,
        sandbox:{type:opts.sandbox||'workspaceWrite'},approvalPolicy:'on-request'};
      case 'turn/start':
        if(opts.error)throw Object.assign(new Error('rejected'),{code:'TURN_PARAMS'});
        return {turn:{id:'turn'}};
      default:assert.fail(method);
    }
  };
  const driver={attachmentHome:home,identity:async()=>opts.account||'mine',
    collect:async()=>({id,cwd:home}),newDirectory:()=>home,
    withServer:async(fn,note)=>{standalone++;if(note)notify=note;return fn(rpc);}};
  if(opts.shared)driver.sharedConnection=async(_,note)=>{
    notify=note;return {rpc,close(){closed++;}};
  };
  const handle=conversations('mine',driver);
  const event=(method,p={})=>notify({method,params:{threadId:id,turnId:'turn',...p}});
  return {handle,calls,event,standalone:()=>standalone,closed:()=>closed,done:threadId=>event('turn/completed',{threadId,turn:{status:'completed',id:'turn'}})};
}
const send={id,text:'test',requestId};
test('TLS 分片、图片输入、普通附件路径和整批发送',async t=>{
  const home=await temp(t),d=fixture(home),bytes=randomBytes(chunk*2+39);
  const options={nets:[{address:'127.0.0.1',has:ip=>ip==='127.0.0.1'}],key:randomBytes(32),manual:true,port:0};
  const a=mesh({...options,handler:d.handle}),b=mesh({...options,handler:()=>assert.fail()});
  t.after(()=>{a.close();b.close();});
  await a.start();await b.start();b.dial('127.0.0.1',a.self,a.servers[0].address().port);
  for(let i=0;i<80&&!b.peers.size;i++)await wait(20);
  const peer=b.peers.get(a.self);assert.ok(peer.files);
  await peer.request('upload',part());
  for(let i=0;i<bytes.length;i+=chunk)await peer.request('upload',part(bytes,i,1,'log.txt'));
  assert.deepEqual(await readdir(home),[]);
  await assert.rejects(peer.request('send',{...send,fileCount:'1'}));
  await peer.request('send',{...send,fileCount:'2'});
  const input=d.calls.find(([m])=>m==='turn/start')[1].input;
  assert.equal(input[0].text,'test');assert.equal(input[1].type,'localImage');
  assert.deepEqual(await readFile(input[1].path),png);
  const [file]=JSON.parse(input[2].text.split('\n').at(-1));
  assert.ok(file.startsWith(join(home,'Codex-LAN','Attachments',id)));
  assert.deepEqual(await readFile(file),bytes);d.done(id);
});
test('新建、分支和仅上传附件，提交被拒后清理',async t=>{
  for(const action of ['create','fork','send']){
    const home=await temp(t),d=fixture(home,{error:action==='send'}),baseId=action==='create'?'':id;
    await d.handle('upload',{...part(),target:action+':'+baseId});
    const r=d.handle(action,{id,baseId,requestId,text:'',fileCount:'1'});
    if(action==='send')await assert.rejects(r,{code:'TURN_PARAMS'});else assert.equal((await r).id,other);
    const [{path}]=d.calls.find(([m])=>m==='turn/start')[1].input;
    if(action==='send')await assert.rejects(readFile(path));
    else {assert.deepEqual(await readFile(path),png);d.done(other);}
  }
});
test('共享执行时保留原权限，按轮次转发流式输出，不启动第二个进程',async t=>{
  const d=fixture(await temp(t),{shared:true,sandbox:'readOnly'});
  const result=await d.handle('send',{...send,requireShared:'yes'});
  assert.equal(result.shared,true);assert.equal(d.standalone(),0);
  assert.deepEqual(d.calls.find(([m])=>m==='thread/resume')[1],{threadId:id,excludeTurns:true});
  d.event('item/agentMessage/delta',{turnId:'other',delta:'ignored'});
  d.event('item/agentMessage/delta',{delta:'part'});
  assert.equal((await d.handle('watch',{id,requestId})).partial,'part');
  d.done(id);await wait(10);assert.equal(d.closed(),1);
});
test('共享执行忙碌、断开、切换账号或权限不符时不重发，不接管',async t=>{
  const home=await temp(t);
  for(const [flags,code] of [[{busy:true},'BUSY'],[{unloaded:true},'SHARED'],[{account:'other'},'MISMATCH'],
    [{error:true},'TURN_PARAMS'],[{sandbox:'dangerFullAccess'},'APPROVAL']]){
    const d=fixture(home,{shared:true,...flags});
    await assert.rejects(d.handle('send',{...send,requireShared:'yes'}),{code});
    assert.equal(d.standalone(),0);
    assert.equal(d.calls.filter(([m])=>m==='turn/start').length,flags.error?1:0);
  }
});
