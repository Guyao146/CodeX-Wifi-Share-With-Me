import {test} from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as wait} from 'node:timers/promises';
import {randomBytes} from 'node:crypto';
import {createSocket} from 'node:dgram';
import {createServer} from 'node:net';
import {pairing} from '../plugins/codex-lan/pair.mjs';
import {mesh} from '../plugins/codex-lan/link.mjs';
const ip='127.0.0.1',nets=[{address:ip,has:x=>x===ip}];
async function until(fn){
  for(let i=0;i<150;i++){if(fn())return;await wait(20);}
  assert.ok(fn(),'Timed out');
}
async function setup(t,ttl=10000){
  const probe=createServer();
  await new Promise(resolve=>probe.listen(0,ip,resolve));
  const port=probe.address().port;
  await new Promise(resolve=>probe.close(resolve));
  const key=randomBytes(32),state={a:'same',b:'same',reads:0};
  const a=pairing({verify:async()=>state.a,readKey:cross=>{state.readCross=cross;state.reads++;return key;},port,ttl,name:'A'});
  const b=pairing({verify:async()=>state.b,saveKey:(k,cross)=>{state.saveCross=cross;state.saved=k;},port,ttl,name:'B'});
  t.after(()=>{a.close();b.close();});
  async function connect(cross=false){
    await a.begin('offer',nets,cross);await b.begin('join',nets,cross);
    const ad=a.invitation();
    assert.ok(ad&&!ad.includes('same')&&!ad.includes(key.toString('hex')));
    b.receive(ad,'10.0.0.1');assert.equal(b.status().stage,'looking');
    b.receive(ad,ip);
    await until(()=>['verify','failed','mismatch'].includes(a.status().stage));
  }
  return {a,b,state,key,connect};
}
test('配对需要两端确认同一加密连接，确认后能自动接入原会话网络',async t=>{
  const {a,b,state,key,connect}=await setup(t);
  await connect();
  assert.equal(a.status().stage,'verify');
  assert.equal(a.status().peer,'B');
  assert.equal(b.status().peer,'A');
  assert.match(a.status().code,/^\d{4} \d{4}$/);
  assert.equal(a.status().code,b.status().code);
  assert.equal(a.invitation(),undefined);
  await assert.rejects(a.act('approve',a.status().id));
  await assert.rejects(b.act('request','stale'));
  await b.act('request',b.status().id);
  await until(()=>a.status().stage==='requested');
  await assert.rejects(a.act('approve',b.status().id));
  assert.equal(state.reads,0);assert.equal(state.saved,undefined);
  await a.act('approve',a.status().id);
  await until(()=>a.status().stage==='done');
  assert.deepEqual(b.status(),{stage:'done'});
  assert.deepEqual(state.saved,key);assert.equal(state.reads,1);
  const opts={nets,manual:true,port:0,handler:async()=>({ok:true})};
  const one=mesh({...opts,key}),two=mesh({...opts,key:state.saved});
  t.after(()=>{one.close();two.close();});
  await one.start();await two.start();
  two.dial(ip,one.self,one.servers[0].address().port);
  await until(()=>two.peers.size===1&&one.peers.size===1);
  assert.deepEqual(await two.peers.get(one.self).request('list'),{ok:true});
});
test('待配对设备仅侦听发现通告，不开放会话端口，接收真实 UDP 邀请',async t=>{
  const {a,b}=await setup(t);
  await a.begin('offer',nets);await b.begin('join',nets);
  const send=createSocket('udp4'),probe=createSocket('udp4');
  await new Promise(resolve=>probe.bind(0,ip,resolve));
  const port=probe.address().port;
  await new Promise(resolve=>probe.close(resolve));
  const guest=mesh({nets:[{...nets[0],broadcast:ip}],key:randomBytes(32),port:0,discoveryPort:port,pendingPair:true,pair:b});
  t.after(()=>{guest.close();send.close();});
  await guest.start();
  assert.equal(guest.servers.length,0);
  send.send(a.invitation(),port,ip);
  await until(()=>a.status().stage==='verify');
  assert.equal(guest.peers.size,0);
  assert.equal(b.status().code,a.status().code);
});
test('不同账号只在两端选择跨账号组后配对，并独立复核每一端',async t=>{
  const {a,b,state,key,connect}=await setup(t);
  state.b='provider:custom:test';
  await a.begin('offer',nets,true);await b.begin('join',nets);
  b.receive(a.invitation(),ip);assert.equal(b.status().stage,'looking');
  a.close();b.close();
  await connect(true);
  assert.equal(a.status().cross,true);assert.equal(a.status().code,b.status().code);
  await assert.rejects(a.act('approve',a.status().id));
  await b.act('request',b.status().id);
  await until(()=>a.status().stage==='requested');
  assert.equal(state.reads,0);
  await a.act('approve',a.status().id);
  await until(()=>a.status().stage==='done');
  assert.ok(state.readCross&&state.saveCross);
  assert.deepEqual(state.saved,key);
  a.reset();b.reset();
  await connect(true);
  await b.act('request',b.status().id);
  await until(()=>a.status().stage==='requested');
  state.a='changed';
  await assert.rejects(a.act('approve',a.status().id));
  assert.equal(state.reads,1);
});
test('同账号组和跨账号组同时在线，第三台跨账号成员互通，不能访问未加入的设备',async t=>{
  const normal=randomBytes(32),cross=randomBytes(32);
  const opts={nets,manual:true,port:0,handler:async(_action,_args,peer)=>({cross:peer.startsWith('cross:')})};
  const shared=mesh({...opts,key:normal}),old=mesh({...opts,key:normal});
  const other=mesh({...opts,key:randomBytes(32),crossKey:cross});
  const provider=mesh({...opts,key:randomBytes(32),crossKey:cross,pendingPair:true});
  const nodes=[shared,old,other,provider];t.after(()=>nodes.forEach(n=>n.close()));
  for(const n of nodes)await n.start();
  async function dial(a,b,x){
    a.dial(ip,b.self,b.servers[0].address().port,x);
    await until(()=>a.peers.has(b.self)&&b.peers.has(a.self));
    assert.deepEqual(await a.peers.get(b.self).request('list'),{cross:x});
  }
  await dial(old,shared,false);
  assert.ok(shared.addCross(cross));
  await dial(provider,shared,true);
  await dial(other,shared,true);
  await dial(provider,other,true);
  assert.equal(shared.peers.size,3);
  provider.dial(ip,old.self,old.servers[0].address().port,true);
  await wait(180);
  assert.equal(old.peers.size,1);assert.equal(provider.peers.size,2);
  assert.equal(shared.peers.get(old.self).cross,false);
});
test('不同账号或工作区不能入组',async t=>{
  const {a,b,state,connect}=await setup(t);
  state.b='other';await connect();
  assert.equal(a.status().stage,'mismatch');
  await until(()=>b.status().stage==='failed');
  assert.equal(state.reads,0);assert.equal(state.saved,undefined);
});
test('撤销后旧按钮不能用于新的配对，临时连接不能自动重试',async t=>{
  const {a,b,state,connect}=await setup(t);
  await connect();
  const old=a.status().id;
  await a.act('cancel',old);
  await until(()=>b.status().stage==='failed');
  await connect();
  await b.act('request',b.status().id);
  await until(()=>a.status().stage==='requested');
  await assert.rejects(a.act('approve',old));
  state.a='changed';
  await assert.rejects(a.act('approve',a.status().id));
  assert.equal(state.reads,0);assert.equal(state.saved,undefined);
});
test('超时清除邀请，禁止迟到的批准',async t=>{
  const {a,b,state,connect}=await setup(t,550);
  await connect();
  const id=a.status().id;
  await b.act('request',b.status().id);
  await wait(620);
  await assert.rejects(a.act('approve',id));
  assert.equal(a.invitation(),undefined);
  assert.equal(state.reads,0);assert.equal(state.saved,undefined);
});
test('新设备切换账号后不会落盘',async t=>{
  const {a,b,state,connect}=await setup(t);
  await connect();
  await b.act('request',b.status().id);
  await until(()=>a.status().stage==='requested');
  state.b='other';
  await a.act('approve',a.status().id);
  await until(()=>b.status().stage==='failed');
  assert.equal(state.saved,undefined);
});
