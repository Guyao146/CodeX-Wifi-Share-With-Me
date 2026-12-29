import test from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {createServer} from 'node:http';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {cp} from 'node:fs/promises';
import {buildWindows} from '../plugins/codex-lan/windows.mjs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createInterface} from 'node:readline';
import {setTimeout as delay} from 'node:timers/promises';
import {mkdtemp,rm,writeFile,mkdir,chmod} from 'node:fs/promises';
import {listenArgs} from '../plugins/codex-lan/relay.mjs';
import {connectShared,isLoaded} from '../plugins/codex-lan/shared.mjs';
import {desktopSocket,runtimeRoot} from '../plugins/codex-lan/native.mjs';
import {conversations} from '../plugins/codex-lan/conversation.mjs';
const id='01912345-1111-7777-8888-123456789abc';
test('仅转换桌面默认传输，保留配置覆盖，跳过显式监听、代理和登录流程',()=>{
  const config=['-c','example=true','app-server','--analytics-default-enabled'];
  assert.deepEqual(listenArgs([...config,'--stdio'],'/x'),[...config,'--listen','unix:///x']);
  for(const extra of [['proxy'],['daemon','start'],['--listen','unix://'],['--listen=off'],['--startup-oauth'],['--version']]){
    assert.equal(listenArgs(['app-server',...extra],'/x'),undefined);
  }
});
test('已完成与持锁相互独立，已共享的空闲会话可发送，断开后不会尝试接管',async()=>{
  let loaded=true;
  const driver={collect:async()=>({id}),identity:async()=>'account',
    sharedConnection:async()=>({rpc:async method=>{
      if(method==='thread/loaded/list')return {data:loaded?[id]:[]};
      if(method==='thread/turns/list')return {data:[{id,status:'completed',items:[],completedAt:100}]};
      assert.fail(method);
    },close(){}}),withServer:async()=>assert.fail('must not acquire a second writer')};
  const service=conversations('account',driver),v=await service('view',{id});
  assert.equal(v.shared,true);assert.equal(v.writerBusy,false);assert.equal(v.running,false);
  loaded=false;
  await assert.rejects(service('send',{id,text:'test',requestId:'7'.repeat(32),requireShared:'yes'}),{code:'SHARED'});
});
async function isolated(t){
  const home=await mkdtemp(join(tmpdir(),'lan-check-'));
  t.after(()=>rm(home,{force:true,recursive:true,maxRetries:2}));
  await mkdir(join(home,'.codex-lan','v3'),{recursive:true,mode:0o700});
  return home;
}
test('Linux 拒绝不安全的本机共享指针和运行目录',{skip:process.platform!=='linux'},async t=>{
  const home=await isolated(t),root=runtimeRoot(home,true);
  await writeFile(join(root,'current'),'../../elsewhere',{mode:0o600});
  assert.equal(desktopSocket(home),undefined);
  await chmod(root,0o755);
  assert.throws(()=>runtimeRoot(home));
});
test('桌面隔离 CLI 验证原会话持锁时的共享续发，两个客户端都收到本地模拟流',
  {skip:!['win32','linux'].includes(process.platform)||!process.env.CODEX_LAN_CLI,timeout:45000},async t=>{
    const home=await isolated(t);
    const relay=fileURLToPath(new URL('../plugins/codex-lan/relay.mjs',import.meta.url));
    const cli=process.env.CODEX_LAN_CLI;
    const env={PATH:process.env.PATH,HOME:home,CODEX_HOME:join(home,'.codex'),LANG:'C.UTF-8'};
    await mkdir(env.CODEX_HOME,{mode:0o700});
    let calls=0;
    const local=createServer(async(req,res)=>{
  const chunks=[];for await(const data of req)chunks.push(data);
  if(!req.url.includes('/responses')){res.writeHead(404);res.end();return;}
  calls++;
  res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache'});
  const item={id:'msg_demo',type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text:'demo OK',annotations:[]}]};
  const evt=x=>res.write('event: '+x.type+'\ndata: '+JSON.stringify(x)+'\n\n');
  evt({type:'response.created',response:{id:'resp_demo',status:'in_progress',output:[]}});
  evt({type:'response.output_item.added',output_index:0,item:{...item,status:'in_progress',content:[]}});
  for(const delta of ['demo ','OK']){evt({type:'response.output_text.delta',output_index:0,content_index:0,item_id:item.id,delta});await delay(200);}
  evt({type:'response.output_item.done',output_index:0,item});
  evt({type:'response.completed',response:{id:'resp_demo',status:'completed',output:[item],usage:{input_tokens:1,output_tokens:2,total_tokens:3}}});
  res.end();
});
await new Promise(ok=>local.listen(0,'127.0.0.1',ok));
const config='model_provider = "local_test"\nmodel = "gpt-6.3-astra"\n[model_providers.local_test]\nname = "local_test"\nbase_url = "http://127.0.0.1:'+local.address().port+'/v1"\nwire_api = "responses"\nrequires_openai_auth = false\n';

    t.after(()=>local.close());
    await writeFile(join(env.CODEX_HOME,'config.toml'),config+'\n[projects.'+JSON.stringify(home)+']\ntrust_level = "trusted"\n');
    const events=[];
    async function until(fn){
      for(let n=0;n<120;n++){if(fn())return;await delay(50);}
      assert.fail('Timed out waiting for isolated stream');
    }
    let cmd=process.execPath,params=[relay,cli,'app-server','--stdio'];
    if(process.platform==='win32'){
      Object.assign(env,{USERPROFILE:home,SystemRoot:process.env.SystemRoot,LOCALAPPDATA:home,
        TEMP:process.env.TEMP,TMP:process.env.TMP,CODEX_LAN_DESKTOP_CLI:cli});
      const dir=join(home,'.codex-lan','v3','app');
      await cp(fileURLToPath(new URL('../plugins',import.meta.url)),join(dir,'plugins'),{recursive:true});
      cmd=join(buildWindows(dir,home),'CodexLanCli.exe');
      params=['-c','model="gpt-6.3-astra"','app-server','--analytics-default-enabled'];
    }
    const child=spawn(cmd,params,{cwd:home,env,windowsHide:true,stdio:['pipe','pipe','ignore']});
    const exit=once(child,'exit');
    t.after(()=>{child.stdin.destroy();child.stdout.destroy();if(child.exitCode===null)child.kill();});
    let seq=0;
    const pending=new Map();
    createInterface({input:child.stdout,crlfDelay:Infinity}).on('line',line=>{
      const msg=JSON.parse(line);
      if(msg.method)events.push(msg);
      if(msg.id&&!msg.method)pending.get(msg.id)?.(msg);
    });
    function call(method,params){
      return new Promise((ok,no)=>{
        const id=++seq;
        const timeout=setTimeout(()=>{child.stdin.end();no(Error('timeout '+method));},13000);
        pending.set(id,m=>{clearTimeout(timeout);pending.delete(id);if(m.error)no(Error(method+' rejected'));else ok(m.result);});
        child.stdin.write(JSON.stringify({method,params,id})+'\n');
      });
    }
    await call('initialize',{clientInfo:{name:'local_test',version:'1.0.0'},capabilities:{experimentalApi:true}});
    child.stdin.write('{"method":"initialized"}\n');
    const path=desktopSocket(home);assert.ok(path,'No private shared endpoint');
    const subscriber=[];
    const b=await connectShared(path,e=>subscriber.push(e));
    try{
      const result=await call('thread/start',{cwd:home,ephemeral:false,historyMode:'paginated',sandbox:'read-only',approvalPolicy:'on-request'});
      assert.equal(result.modelProvider,'local_test');
      assert.ok(await isLoaded(b.rpc,result.thread.id));
      const id=result.thread.id;
      await call('turn/start',{threadId:id,input:[{type:'text',text:'local fixture',text_elements:[]}]});
      await until(()=>events.some(e=>e.method==='turn/completed'));
      assert.equal(events.filter(e=>e.method==='item/agentMessage/delta').map(e=>e.params.delta).join(''),'demo OK');
      events.length=0;
      const service=conversations('test',{
        identity:async()=> 'test',collect:async()=>({id,cwd:home}),
        sharedConnection:(_,note)=>connectShared(path,note),
        withServer:async(fn,notify)=>{assert.equal(notify,undefined,'attempted to take a second lock');return fn(b.rpc);}
      });
      const requestId='a'.repeat(32);
      const accepted=await service('send',{id,text:'second fixture',requestId,requireShared:'yes'});
      assert.ok(accepted.shared);assert.equal(accepted.id,id);
      const queuedId='b'.repeat(32);
      const queued=await service('enqueue',{id,text:'queued fixture',requestId:queuedId,requireShared:'yes'});
      assert.equal(queued.total,1);
      await until(()=>events.some(e=>e.method==='turn/completed'));
      const result2=await service('watch',{id,requestId});
      assert.equal(result2.partial,'demo OK');assert.equal(result2.error,null);
      assert.equal(events.filter(e=>e.method==='item/agentMessage/delta').map(e=>e.params.delta).join(''),'demo OK');
      await until(()=>events.filter(e=>e.method==='turn/completed').length===2);
      const result3=await service('watch',{id,requestId:queuedId});
      assert.equal(result3.partial,'demo OK');assert.equal(result3.error,null);
      assert.equal(service.pending(),0);
      assert.equal(events.filter(e=>e.method==='item/agentMessage/delta').map(e=>e.params.delta).join(''),'demo OKdemo OK');
      assert.ok(calls>=3);
      // Use only an echo inside the synthetic test profile, never a user's thread.
      events.length=0;
      await b.rpc('thread/resume',{threadId:id,excludeTurns:true});
      await b.rpc('thread/shellCommand',{threadId:id,command:'echo CODEx_LAN_CHECK',timeoutMs:5000});
      await until(()=>events.some(e=>e.method==='turn/completed')&&subscriber.some(e=>e.method==='turn/completed'));
      for(const side of [events,subscriber]){
        for(const method of ['item/started','item/completed'])
          assert.ok(side.some(e=>e.method===method&&e.params.threadId===id&&e.params.item.type==='commandExecution'));
      }
      assert.equal((await b.rpc('thread/read',{threadId:result.thread.id,includeTurns:false})).thread.status.type,'idle');
    }finally{b.close();child.stdin.end();}
    const [code]=await exit;assert.equal(code,0);
    await delay(100);
  });
