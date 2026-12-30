import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {randomBytes} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {createServer} from 'node:net';
import {checkGroupView,deviceGroups} from '../plugins/codex-lan/devices.mjs';
import {mesh} from '../plugins/codex-lan/link.mjs';
import {pairing} from '../plugins/codex-lan/pair.mjs';
import {outbox} from '../plugins/codex-lan/queue.mjs';
const ip='127.0.0.1',nets=[{address:ip,has:x=>x===ip}];
const random=()=>randomBytes(32).toString('hex');
const id=(m,k='same')=>m.groups.status()[k].self;
async function until(fn){
  for(let i=0;i<160;i++){if(fn())return;await delay(20);}
  assert.ok(fn());
}
function device(t,name,opts={}){
  const base=mkdtempSync(join(tmpdir(),'lan-groups-')),file=join(base,'config.json');
  const d={name,base,config:{secret:random(),account:random(),token:random(),...opts}};
  writeFileSync(file,JSON.stringify(d.config));
  function reload(){
    d.config=JSON.parse(readFileSync(file,'utf8'));
    d.groups=deviceGroups({base,name,config:d.config,changed:scope=>setImmediate(()=>d.link?.resync(scope))});
  }
  d.reload=reload;reload();
  t.after(()=>{d.link?.close();d.link=null;rmSync(base,{recursive:true,force:true});});
  return d;
}
test('跨账号组首次创建接受省略的空参数，已入组时缺少组编号不能覆盖或退出',t=>{
  for(const opts of [{},{provider:true,pairPending:true},{cross:random()}]){
    const d=device(t,'Windows',opts);
    const before=d.groups.status().cross;
    for(const room of [undefined,null,'','none:'+before.mode]){
      checkGroupView(before,room,'create');
      checkGroupView(before,room,'join');
    }
    assert.throws(()=>checkGroupView(before,'none:left','create'),{code:'GROUP_CHANGED'});
    assert.throws(()=>checkGroupView(before,'unknown','create'),{code:'GROUP_CHANGED'});
    d.groups.create('cross');d.reload();
    const current=d.groups.status().cross;
    assert.equal(current.mode,'managed');
    for(const mode of ['leave','block','unblock','invite','create','join']){
      for(const room of [undefined,'',null,'none:'+before.mode,'stale'])
        assert.throws(()=>checkGroupView(current,room,mode),{code:'GROUP_CHANGED'});
    }
    checkGroupView(current,current.room,'invite');
    assert.throws(()=>d.groups.create('cross'),{code:'GROUP_CHANGED'});
    assert.equal(d.groups.status().cross.room,current.room);
    if(opts.provider)assert.throws(()=>checkGroupView(d.groups.status().same,'','create'),{code:'GROUP_SCOPE'});
  }
});
test('配置仅调整字段顺序时允许创建，实际内容变化时保留磁盘上的配置',t=>{
  const d=device(t,'Windows'),file=join(d.base,'config.json');
  writeFileSync(file,JSON.stringify(Object.fromEntries(Object.entries(d.config).reverse())));
  d.groups.create('cross');
  const changed=JSON.stringify({...d.config,token:random()});
  writeFileSync(file,changed);
  assert.throws(()=>d.groups.create('same'),{code:'GROUP_DISK'});
  assert.equal(readFileSync(file,'utf8'),changed);
  assert.equal(d.groups.status().same.mode,'legacy');
});
function add(a,b,k='same'){
  const draft=b.groups.propose(k,a.groups.offer(k));
  const rows=a.groups.invite(k,draft.entry);
  b.groups.joinGroup(k,draft,rows);
}
async function start(d){
  const link=d.link=mesh({nets,groups:d.groups,key:randomBytes(32),pendingPair:true,manual:true,name:d.name,port:0,
    handler:async(_action,_args,owner)=>({ok:d.groups.active(owner)})});
  await link.start();
}
function dial(a,b,k='same'){
  const route=a.groups.routes().get(id(b,k));
  assert.ok(route);
  a.link.dial(ip,route.id,b.link.servers[0].address().port,k==='cross',route);
}
test('同账号与跨账号管理组通过真实短码连接建立，成员身份、密钥与名单分开',async t=>{
  const a=device(t,'A'),b=device(t,'B');
  const srv=createServer();await new Promise(ok=>srv.listen(0,ip,ok));
  const port=srv.address().port;await new Promise(ok=>srv.close(ok));
  for(const scope of ['same','cross']){
    const cross=scope==='cross';
    a.groups.create(scope);
    const guest=pairing({port,groups:b.groups,name:b.name,verify:async()=>cross?'different':'same'});
    const host=pairing({port,groups:a.groups,name:a.name,verify:async()=>'same'});
    t.after(()=>{host.close();guest.close();});
    await host.begin('offer',nets,cross,false,true);
    await guest.begin('join',nets,cross,false,true);
    if(cross)guest.direct(guest.status().id,ip);
    else guest.receive(host.invitation(),ip);
    await until(()=>host.status().stage==='verify');
    assert.equal(host.status().code,guest.status().code);
    await guest.act('request',guest.status().id);
    await until(()=>host.status().stage==='requested');
    assert.equal(a.groups.status()[scope].members.length,0);
    await host.act('approve',host.status().id);
    await until(()=>host.status().stage==='done');
    assert.equal(guest.status().stage,'done');
    const r=a.groups.routes().get(id(b,scope));
    assert.deepEqual(r.key,b.groups.routes().get(id(a,scope)).key);
    assert.equal(r.address,ip);
    assert.equal(b.groups.routes().get(id(a,scope)).address,ip);
    assert.ok(!JSON.stringify(a.groups.roster(r)).includes(ip));
    assert.equal(a.groups.status()[scope].members[0].online,false);
    assert.ok(!JSON.stringify(a.groups.status()).includes(a.config.devices[scope].signer));
    assert.ok(!JSON.stringify(a.groups.roster(r)).includes(a.config.devices[scope].box));
  }
  assert.notEqual(id(a),id(a,'cross'));
  a.groups.block('same',id(b),true);a.reload();
  assert.equal(a.groups.routes().has(id(b)),false);
  assert.ok(a.groups.routes().has(id(b,'cross')));
  assert.equal(a.groups.status().same.blocks[0].id,id(b));
  a.groups.block('same',id(b),false);assert.ok(a.groups.routes().has(id(b)));
});
test('平权三端同步，B 邀请 C。A 拉黑 B 后 A-C 和 B-C 保持在线，旧记录与重连不能恢复 A-B',async t=>{
  const a=device(t,'A'),b=device(t,'B'),c=device(t,'C');
  a.groups.create('same');add(a,b);
  for(const d of [a,b])await start(d);
  dial(a,b);await until(()=>a.link.peers.size===1&&b.link.peers.size===1);
  add(b,c);
  await until(()=>a.groups.routes().has(id(c)));
  await start(c);dial(c,a);dial(c,b);
  await until(()=>[a,b,c].every(d=>d.link.peers.size===2));
  const route=a.groups.routes().get(id(b)),peer=a.link.peers.get(id(b));
  assert.equal((await peer.request('list')).ok,true);
  a.groups.block('same',id(b),true);
  await assert.rejects(peer.request('list'));
  await until(()=>a.link.peers.size===1&&b.link.peers.size===1);
  dial(b,a);await delay(200);
  assert.equal(a.link.peers.has(id(b)),false);
  assert.equal(a.groups.allowed(route),false);
  assert.equal(c.link.peers.size,2);
  assert.equal((await b.link.peers.get(id(c)).request('list')).ok,true);
  assert.equal((await a.link.peers.get(id(c)).request('list')).ok,true);
  assert.deepEqual(c.groups.status().same.blocks,[]);
  a.groups.block('same',id(b),false);dial(a,b);
  await until(()=>a.link.peers.size===2&&b.link.peers.size===2);
  b.groups.leave('same',(scope,row)=>b.link.resync(scope,row));
  await until(()=>a.groups.status().same.members.length===1&&c.groups.status().same.members.length===1);
  b.reload();assert.equal(b.groups.routes().size,0);
  assert.equal(b.groups.status().same.mode,'left');
  add(a,b);
  assert.equal(id(b),route.id);
  assert.ok(!a.groups.routes().get(id(b)).key.equals(route.key));
  assert.equal(a.groups.allowed(route),false);
});
test('切换或退出同账号组时，跨账号连接和请求保持连续，原共享密钥失效',async t=>{
  const a=device(t,'A'),b=device(t,'B'),key=randomBytes(32);
  a.groups.create('cross');add(a,b,'cross');
  for(const d of [a,b]){
    d.link=mesh({nets,groups:d.groups,key,manual:true,name:d.name,port:0,handler:async()=>({ok:true})});
    await d.link.start();
  }
  dial(a,b,'cross');
  const old=()=>b.link.dial(ip,a.link.self,a.link.servers[0].address().port);
  old();await until(()=>a.link.peers.size===2&&b.link.peers.size===2);
  const keep=a.link.peers.get(id(b,'cross')),legacy=a.link.peers.get(b.link.self);
  a.groups.create('same');assert.equal(a.link.retireLegacy('same'),true);
  await assert.rejects(legacy.request('list'));
  await until(()=>b.link.peers.size===1);
  old();await delay(180);
  assert.equal(a.link.peers.size,1);
  assert.equal(a.link.peers.get(id(b,'cross')),keep);
  assert.equal((await keep.request('list')).ok,true);
  add(a,b);b.link.retireLegacy('same');dial(a,b);
  await until(()=>a.link.peers.size===2&&b.link.peers.size===2);
  a.groups.leave('same',(scope,row)=>a.link.resync(scope,row));
  assert.equal(a.link.retireLegacy('same'),true);
  await until(()=>b.groups.status().same.members.length===0);
  assert.equal(a.link.peers.get(id(b,'cross')),keep);
  assert.equal((await keep.request('list')).ok,true);
});
test('签名名单拒绝冒名退出与旧记录回放，离线拉黑后不接受重配',t=>{
  const a=device(t,'A'),b=device(t,'B'),c=device(t,'C');
  a.groups.create('same');add(a,b);add(a,c);
  const r=a.groups.routes().get(id(b)),old=structuredClone(a.groups.roster(r));
  const fake={...old.find(x=>x.id===id(c)),seq:3,active:false};
  assert.throws(()=>a.groups.sync(r,[fake]));
  assert.ok(a.groups.routes().has(id(c)));
  c.groups.leave('same',(_,v)=>a.groups.sync(r,[v]));
  a.groups.sync(r,old);assert.equal(a.groups.routes().has(id(c)),false);
  a.groups.block('same',id(b),true);b.groups.leave('same');
  assert.throws(()=>add(a,b),{code:'BLOCKED'});
  assert.throws(()=>a.groups.sync(r,old));
  assert.throws(()=>a.groups.block('same',id(a),true));
});
test('阻止本机待发任务，仅撤销指定设备未提交的队列项',async()=>{
  let ready=false;
  const started=[];
  const q=outbox({blocked:()=>!ready,execute:async it=>started.push(it.peer),authorize:async()=>{},delay:10});
  for(const peer of ['A','B'])q.add({id:'t',requestId:peer,text:'test'},peer,peer,()=>[]);
  q.revoke(p=>p!=='A');ready=true;
  await until(()=>q.size===0);
  assert.deepEqual(started,['B']);
});
test('旧组退出后不会回退，服务商或 OIDC 不能越权建组',t=>{
  const a=device(t,'A',{cross:random()}),b=device(t,'B',{provider:true,pairPending:true}),c=device(t,'C',{until:1});
  assert.equal(a.groups.status().same.mode,'legacy');
  a.groups.leave('same');a.reload();
  assert.equal(a.groups.status().same.mode,'left');
  assert.equal(a.groups.status().cross.mode,'legacy');
  a.groups.create('cross');a.reload();
  assert.equal(a.config.cross,undefined);
  assert.throws(()=>b.groups.create('same'));b.groups.create('cross');
  assert.throws(()=>c.groups.create('cross'));
});
