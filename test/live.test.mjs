import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {mkdtempSync,writeFileSync,rmSync,mkdirSync,symlinkSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {setTimeout as delay} from 'node:timers/promises';
import {conversations} from '../plugins/codex-lan/conversation.mjs';
import {pictureStore,extract} from '../plugins/codex-lan/pictures.mjs';
import {mesh} from '../plugins/codex-lan/link.mjs';
const id='01912345-1111-7777-8888-123456789abc',other='01912345-1111-7777-8888-123456789abd';
const tid='01912345-1111-7777-8888-123456789abe';
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64');
function run(items=[],cwd=process.cwd()){
  let notify,completed=false,owner='mine',requests=[];
  const handle=conversations('mine',{
    collect:async(rpc,action,account,key)=>{
      if(owner!==account||key!==id)throw Error('MISMATCH');
      return {id,cwd};
    },
    identity:async()=>owner,
    withServer:async(fn,note)=>{
      if(note)notify=note;
      return fn(async(method,args)=>{
        requests.push([method,args]);
        if(method==='thread/turns/list')return {data:[{id:completed?tid:other,status:'completed',items}]};
        if(method==='thread/resume')return {thread:{id},sandbox:{type:'workspaceWrite'},approvalPolicy:'on-request',cwd};
        if(method==='turn/start')return {turn:{id:tid}};
        if(method==='thread/images/read')return {result:png.toString('base64')};
        assert.fail(method);
      });
    }
  });
  const event=(method,update)=>notify({method,params:{threadId:id,turnId:tid,...update}});
  return {handle,requests,event,change:()=>{owner='other';},done:()=>{
    completed=true;items.push({type:'agentMessage',text:'最终回复'});
    event('turn/completed',{turn:{id:tid,status:'completed'}});
  }};
}
test('本机与局域网共享流，旁观者没有停止权，完成后切换为保存记录',async t=>{
  const d=run(),requestId=randomBytes(16).toString('hex'),key=randomBytes(32);
  const base={nets:[{address:'127.0.0.1',has:ip=>ip==='127.0.0.1'}],key,manual:true,port:0};
  const a=mesh({...base,handler:d.handle}),b=mesh({...base,handler:()=>assert.fail()});
  t.after(()=>{a.close();b.close();});
  await a.start();await b.start();
  b.dial('127.0.0.1',a.self,a.servers[0].address().port);
  for(let i=0;i<80&&!b.peers.size;i++)await delay(20);
  const client=b.peers.get(a.self);
  assert.equal(client.pictures,true);
  await client.request('send',{id,text:'远端测试',requestId});
  const view=await d.handle('view',{id},'self');
  assert.equal(view.stream.length,32);
  assert.equal(view.requestId,undefined);assert.equal(view.messages.at(-1).text,'远端测试');
  assert.equal(d.handle.hosted()[0].running,true);
  const peerView=await d.handle('view',{id},'third');
  assert.ok(peerView.stream);assert.equal(peerView.requestId,undefined);
  assert.notEqual(peerView.stream,view.stream);
  assert.deepEqual(await d.handle('follow',{id,revision:'stream:'+view.stream+':0'},'third'),{changed:true});
  await assert.rejects(d.handle('interrupt',{id,requestId},'self'),/GONE/);
  const follow=rev=>d.handle('follow',{id,revision:'stream:'+view.stream+':'+rev},'self');
  const pending=follow(view.rev);
  d.event('item/started',{item:{id:'a',type:'commandExecution',command:'not-public'}});
  d.event('item/agentMessage/delta',{itemId:'r',delta:'第一段'});
  const f=await pending;
  assert.equal(f.live.activity[0].state,'running');
  assert.ok(!JSON.stringify(f).includes('not-public'));
  assert.equal(f.live.partial,'第一段');
  assert.equal((await client.request('watch',{id,requestId})).partial,f.live.partial);
  d.event('item/completed',{item:{id:'a',type:'commandExecution',exitCode:0}});
  d.event('item/agentMessage/delta',{itemId:'r',delta:'第二段'});
  const next=await follow(f.live.rev);
  assert.equal(next.live.partial,'第一段第二段');assert.equal(next.live.activity[0].state,'done');
  d.done();await delay(5);
  assert.equal((await follow(next.live.rev)).changed,true);
  assert.equal((await d.handle('view',{id},'self')).messages.at(-1).text,'最终回复');
  assert.equal(d.handle.hosted()[0].running,false);
  assert.equal(d.requests.filter(([n])=>n==='turn/start').length,1);
});
test('图片按会话和设备隔离，支持跨分片读取和宿主机保存的附件及生成图',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'lan-images-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,'local.png'),large=Buffer.concat([png,Buffer.alloc(450000)]);
  writeFileSync(file,large);
  const d=run([{type:'userMessage',id:'a',content:[{type:'text',text:'问题'},{type:'image',imageRef:{sourceKey:'private-key'}},{type:'localImage',path:file}]},
    {type:'imageGeneration',status:'completed',id:'b',imageRef:{index:0}},
    {type:'agentMessage',text:'预览 ![本地](local.png)'}],dir);
  const messages=(await d.handle('view',{id},'self')).messages;
  const files=messages.flatMap(m=>m.images||[]);
  assert.deepEqual(files.map(x=>x.kind),['upload','upload','generated','reply']);
  assert.ok(!JSON.stringify(messages).includes('local.png'));assert.ok(!JSON.stringify(messages).includes('private-key'));
  const read=(f,offset='0',peer='self')=>d.handle('image',{id,key:f.key,offset},peer);
  assert.equal((await read(files[0])).data,png.toString('base64'));
  const lookup=d.requests.find(([n])=>n==='thread/images/read')[1];
  assert.deepEqual(lookup,{threadId:id,turnId:other,itemId:'a',index:1,sourceKey:'private-key'});
  assert.equal((await read(files[2])).mime,'image/png');
  for(const f of [files[1],files[3]]){
    const parts=[];let offset='0';
    do{const part=await read(f,offset);offset=part.next;parts.push(Buffer.from(part.data,'base64'));}while(offset);
    assert.equal(parts.length,3);assert.deepEqual(Buffer.concat(parts),large);
  }
  await assert.rejects(read(files[0],'0','other'),/PICTURE/);
  await assert.rejects(read(files[0],'66'),/PICTURE/);
  d.change();await assert.rejects(read(files[0]),/MISMATCH/);
});
test('拒绝外链、目录外文件、符号链接、伪装文件、SVG 和跨会话请求',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'lan-images-')),cwd=join(dir,'workspace');
  t.after(()=>rmSync(dir,{recursive:true,force:true}));mkdirSync(cwd);
  const f=join(dir,'private.png');writeFileSync(f,png);
  writeFileSync(join(cwd,'fake.png'),'<svg>not an image</svg>');
  const vault=pictureStore(),issue=vault.issue('a',id,cwd);
  if(process.platform!=='win32')symlinkSync(f,join(cwd,'link.png'));
  for(const file of ['../private.png',f,'link.png','fake.png','a.svg','https://example.invalid/1.png','//host/pic.png']){
    const key=issue({kind:'reply',file});
    await assert.rejects(vault.get(null,'a',{id,key,offset:'0'}),/PICTURE/);
  }
  const key=issue({kind:'upload',inline:'data:image/png;base64,'+png.toString('base64')});
  await assert.rejects(vault.get(null,'a',{id:other,key,offset:'0'}),/PICTURE/);
  assert.equal(extract({type:'agentMessage',text:'![x](https://example.invalid/1.png)'},tid,issue).images.length,0);
  assert.equal(extract({type:'agentMessage',text:'![x](a.svg)'},tid,issue).images.length,0);
});
