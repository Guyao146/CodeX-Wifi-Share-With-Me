import {createServer} from 'node:http';
import {page} from './render.mjs';
import {hostname} from 'node:os';
import {createHmac,timingSafeEqual,randomBytes} from 'node:crypto';
import host from './host.cjs';
import {settings,origin,base} from './client.mjs';
import {observer} from './signals.mjs';
import {notifier} from './notify.mjs';
import {checkGroupView,deviceGroups} from './devices.mjs';
import {pairing} from './pair.mjs';
import {savePair,saveCross} from './group.mjs';
import {mesh,localNets} from './link.mjs';
import {conversations,message} from './conversation.mjs';
const config=settings();
let key=Buffer.from(config.secret,'hex');
const queueOwner=createHmac('sha256',Buffer.from(config.token,'hex')).update('lan-queue-owner').digest('hex');
if(config.bin)process.env.CODEX_LAN_CLI=config.bin;
let link,state='START',refreshing,netid='',closed=false,account,checking,checkedAt=0;
const views=new Map();
let localFeed;
const streaming=(action,args)=>action==='watch'||action==='outbox'||action==='upload'||action==='discard'||(action==='follow'&&typeof args?.revision==='string'&&args.revision.startsWith('stream:'));
const alerts=notifier(base);
function tracker(peer){
  if(!peer.tracker)peer.tracker=observer(row=>alerts.enqueue(peer,row,
    ()=>link?.peers.get(peer.id)===peer&&(!config.until||Date.now()<config.until)));
  return peer.tracker;
}
async function observe(peer){
  if(!peer.signals||peer.polling||closed||link?.peers.get(peer.id)!==peer)return;
  const started=Date.now();
  peer.polling=true;
  try{
    if(started-checkedAt>4200)await verify();
    if(link?.peers.get(peer.id)!==peer)return;
    const sample=await peer.request('signals');
    if(Date.now()-checkedAt>4500)await verify();
    if(link?.peers.get(peer.id)!==peer||!sample)return;
    tracker(peer).batch(sample.rows,sample.asOf,started);
    if(Number.isSafeInteger(sample.titleRevision)&&sample.titleRevision>0)peer.titleRevision=sample.titleRevision;
    peer.sampled=Date.now();
  }catch{/* A transient disconnect is not a failed task. */}
  finally{peer.polling=false;peer.nextCheck=Date.now()+6000;}
}
function observePeers(){
  if(closed||!link)return;
  for(const peer of link.peers.values())if(!peer.nextCheck||peer.nextCheck<=Date.now())void observe(peer);
}
async function identity(){
  if(config.until&&config.until<=Date.now())host.problem('OIDC');
  if(!checking)checking=host.withServer(async rpc=>(await host.current(rpc,{provider:!!config.provider})).identity).finally(()=>{checking=undefined;});
  const k=await checking;
  if(!timingSafeEqual(createHmac('sha256',key).update('check:'+k).digest(),Buffer.from(config.account,'hex')))host.problem('MISMATCH');
  checkedAt=Date.now();
  return k;
}
let restartAfterPair=false;
function reconnect(){
  setImmediate(async()=>{
    await refreshing;
    if(closed)return;
    disconnect();state='START';
    await refresh();
  });
}
function changeGroup(next){
  const saved=saveCross(base,config,next,account);
  if(next){
    config.cross=saved.cross;
    if(!link?.addCross(next))restartAfterPair=true;
  }else{
    delete config.cross;
    if(!link?.retireLegacy('cross')){disconnect();state='START';reconnect();}
  }
}
const allowedPeer=peer=>!peer?.startsWith('device:')||groups.active(peer);
function checkPeer(peer){if(!allowedPeer(peer))host.problem('BLOCKED');}
const groups=deviceGroups({base,config,changed:scope=>{
  if(pair.status().managed&&pair.status().stage==='saving'&&!link?.retireLegacy(scope))restartAfterPair=true;
  localFeed?.handle.revoke(allowedPeer);
  // Let the final signed departure frame be queued before closing the socket.
  setImmediate(()=>link?.resync(scope));
}});
const pair=pairing({
  groups,
  settled:()=>{
    if(restartAfterPair){restartAfterPair=false;reconnect();}
  },
  verify:async()=>{
    const prior=link;
    const id=await verify();
    if(!prior||link!==prior||closed||state||id!==account||config.until)host.problem('PAIR');
    const task=pair.status();
    if(task.managed&&task.role==='join'){
      if(localFeed?.handle.pending()||localFeed?.handle.hosted().some(j=>j.running))host.problem('BUSY');
    }
    return id;
  },
  readKey:cross=>{
    if(config.until)host.problem('PAIR');
    if(cross){
      if(!config.cross)changeGroup(randomBytes(32));
      return Buffer.from(config.cross,'hex');
    }
    if(config.pairPending||config.provider)host.problem('PAIR');
    return key;
  },
  saveKey:(next,cross)=>{
    if(cross)return changeGroup(next);
    if(config.provider||!config.pairPending||localFeed?.handle.pending()||localFeed?.handle.hosted().some(j=>j.running))host.problem('PAIR');
    const saved=savePair(base,config,next,account);
    Object.assign(config,saved);
    key=next;
    restartAfterPair=true;
  }
});
function disconnect(){pair.close();link?.close();link=null;views.clear();alerts.clear();}
async function verify(){
  try{return await identity();}
  catch(e){disconnect();state=e.code||'LOGIN';throw e;}
}
async function discover(){
  if(closed)return;
  const k=await verify();
  const nets=localNets(),current=nets.map(n=>n.address+'/'+n.broadcast).join(',');
  if(link&&current===netid&&k===account)return true;
  disconnect();netid=current;account=k;
  if(closed)return;
  if(!localFeed||localFeed.account!==k)localFeed={account:k,handle:conversations(k,host,{checkPeer,authorize:async peer=>{if(closed||state||await verify()!==k)host.problem('MISMATCH');checkPeer(peer);}})};
  const {handle}=localFeed;
  const next=mesh({nets,key,pair,groups,crossKey:config.cross&&!config.devices?.cross?Buffer.from(config.cross,'hex'):undefined,pendingPair:!!config.pairPending||!!config.devices?.same,handler:async(action,args,peer)=>{
    if(config.until&&config.until<=Date.now())host.problem('OIDC');
    if(streaming(action,args)&&Date.now()-checkedAt>4000)await verify();
    checkPeer(peer);
    const data=await handle(action,args,peer);
    checkPeer(peer);
    if(streaming(action,args)&&Date.now()-checkedAt>4000)await verify();
    if(link!==next||closed)host.problem('OFFLINE');
    return data;
  }});
  try{
    await next.start();
    if(closed||!account){next.close();return;}
    link=next;state='';
  }catch(e){next.close();state=e.code||'NETWORK';}
  // Identity verification succeeded even when the LAN listener is unavailable.
  return true;
}
function refresh(){
  if(!refreshing)refreshing=discover().catch(e=>{state=e.code||'NETWORK';}).finally(()=>{refreshing=undefined;});
  return refreshing;
}
function status(){
  if(config.until&&config.until<=Date.now()){disconnect();state='OIDC';}
  for(const id of views.keys())if(!link?.peers.has(id))views.delete(id);
  const stats=link?.stats()||{};
  return {version:'3.8.1',pairing:{...pair.status(),groups:groups.status(link?.peers),member:!!config.cross,provider:!!config.provider,pending:!!config.pairPending&&!config.devices?.same&&!config.devices?.cross?.room,disabled:!!config.until},pending:localFeed?.handle.pending()||0,local:hostname(),hosted:!state&&localFeed?localFeed.handle.hosted():undefined,status:state==='START'?'正在核对本机账号…':state?message({code:state}):'',discoveryWarning:stats.problem?message({code:stats.problem}):'',
    notices:alerts.status(),networkCount:stats.networkCount||0,seen:stats.seen||0,
    devices:link?[...link.peers.values()].map(p=>({id:p.id,name:p.name,cross:!!p.cross,system:p.system,fork:p.fork,files:p.files,queue:p.queue,events:p.events||[],titleRevision:p.titleRevision,
      lamps:p.signals&&Date.now()-(p.sampled||0)<22000?tracker(p).snapshot().map(({id,state})=>({id,state})):[]})):[]};
}
async function dispatch(action,args){
  if(action==='status')return status();
  if(action==='devices'){
    const {mode,scope,id,room}=args;
    if(!['same','cross'].includes(scope))host.problem('REQUEST');
    if(config.until||scope==='same'&&config.provider)host.problem('GROUP_SCOPE');
    if(pair.status().id||restartAfterPair)host.problem('GROUP_PAIR');
    const verified=await refresh();
    if(closed)host.problem('LOCAL');
    if(!verified||state&&!['NETWORK','PORT','UDP'].includes(state))host.problem(state||'LOGIN');
    if(pair.status().id||restartAfterPair)host.problem('GROUP_PAIR');
    const view=groups.status(link?.peers)[scope];
    checkGroupView(view,room,mode);
    if(mode!=='create'&&(state||!link))host.problem(state||'NETWORK');
    const busy=localFeed?.handle.pending()||localFeed?.handle.hosted().some(j=>j.running);
    if(mode==='block'||mode==='unblock'){
      groups.block(scope,id,mode==='block');link.resync(scope);
    }else if(mode==='create'||mode==='leave'){
      if(busy)host.problem('GROUP_BUSY');
      if(mode==='create')groups.create(scope);
      else groups.leave(scope,(k,row)=>link.resync(k,row));
      pair.reset();
      if(link&&!link.retireLegacy(scope)){disconnect();state='START';await refresh();}
    }else if(mode==='invite'||mode==='join'){
      if(mode==='join'&&busy)host.problem('GROUP_BUSY');
      await pair.begin(mode==='join'?'join':'offer',localNets(),scope==='cross',!!link.servers.length,true);
      link?.announce();
    }else host.problem('REQUEST');
    const result=status();
    return {...result.pairing,notice:result.status};
  }
  if(action==='pair'){
    if(config.until)host.problem('PAIR');
    if(args.mode==='leave-cross'){
      await verify();
      if(!config.cross||pair.status().id||closed||localFeed?.handle.pending()||localFeed?.handle.hosted().some(j=>j.running))host.problem('PAIR');
      changeGroup(null);pair.reset();
    }else if(args.mode==='direct'){
      await verify();
      if(closed||state||!link)host.problem(state||'NETWORK');
      pair.direct(args.id,args.address);
    }else if(args.mode==='dismiss')pair.reset();
    else if(['offer','join','cross-offer','cross-join'].includes(args.mode)){
      await refresh();
      const cross=args.mode.startsWith('cross-'),role=cross?args.mode.slice(6):args.mode;
      if(!link||state||closed||restartAfterPair)host.problem('PAIR');
      if(config.devices?.[cross?'cross':'same'])host.problem('MANAGE');
      if(cross?(role==='join'&&config.cross):(config.provider||!!config.pairPending!==(role==='join')))host.problem('PAIR');
      await pair.begin(role,localNets(),cross,!!link.servers.length);
      link?.announce();
    }else await pair.act(args.mode,args.id);
    return status().pairing;
  }
  if(action==='notifications'){
    if(args.mode==='test')return alerts.test();
    return alerts.configure(args.mode);
  }
  if(action==='scan'){await refresh();link?.announce();return status();}
  if(action==='stop'){closed=true;disconnect();setTimeout(()=>process.exit(0),180);return {stopped:true};}
  if(!['list','view','send','watch','interrupt','models','create','fork','follow','image','upload','discard','enqueue','outbox','unqueue'].includes(action))host.problem('REQUEST');
  const realtime=streaming(action,args);
  if(!realtime||Date.now()-checkedAt>4000||config.until&&config.until<=Date.now())await verify();
  if(args.device==='self'){
    if(!localFeed||state||localFeed.account!==account)host.problem('LOGIN');
    if(!['list','view','image','follow'].includes(action))host.problem('REQUEST');
    const feed=localFeed;
    const result=await feed.handle(action,args,'self');
    if(feed!==localFeed||state)host.problem('MISMATCH');
    if(realtime&&Date.now()-checkedAt>4000)await verify();
    return result;
  }
  const peer=link?.peers.get(args.device);
  if(!peer)host.problem('OFFLINE');
  if(!peer.extended&&(['models','create','follow'].includes(action)||args.model||args.effort))host.problem('UPGRADE');
  if(action==='models')return peer.request('models');
  if(action==='list'){
    const result=await peer.request('list',{cursor:args.cursor});
    if(!Array.isArray(result?.items)||result.items.length>200||result.items.some(t=>!host.uuid.test(t.id)||typeof t.title!=='string'))host.problem('HOST');
    const now=Date.now();
    const ids=views.get(peer.id)||new Map();
    for(const [id,until] of ids)if(until<now)ids.delete(id);
    for(const t of result.items)ids.set(t.id,now+300000);
    views.set(peer.id,ids);
    return result;
  }
  const view=views.get(peer.id);
  if((action==='upload'||action==='discard'||args.fileCount!==undefined)&&!peer.files)host.problem('FILE_VERSION');
  if(action==='discard')return peer.request(action,{requestId:args.requestId});
  if(action==='upload'){
    const {requestId,target,index,name,size,offset,data,digest}=args;
    const id=String(target).split(':')[1];
    if(id&&!(view?.get(id)>Date.now()))host.problem('GONE');
    return peer.request(action,{requestId,target,index,name,size,offset,data,digest});
  }
  if(action==='create'||action==='fork'){
    if(action==='fork'&&(!peer.fork||!args.baseId))host.problem('REQUEST');
    if(args.baseId&&!(view?.get(args.baseId)>Date.now()))host.problem('GONE');
    const r=await peer.request(action,{baseId:args.baseId,text:args.text,model:args.model,effort:args.effort,fileCount:args.fileCount,requestId:args.requestId});
    if(!r?.accepted||!host.uuid.test(r.id))host.problem('HOST');
    const ids=view||new Map();
    ids.set(r.id,Date.now()+300000);views.set(peer.id,ids);
    if(r.lamp?.id===r.id)tracker(peer).record(r.lamp);
    return r;
  }
  if(action!=='watch'&&action!=='interrupt'&&!(view?.get(args.id)>Date.now()))host.problem('GONE');
  if(['outbox','enqueue','unqueue'].includes(action)){
    if(!peer.queue)host.problem('QUEUE_VERSION');
    const {id,requestId,text,model,effort,fileCount,requireShared}=args;
    return peer.request(action,{id,requestId,queueOwner,...(action==='enqueue'?{text,model,effort,fileCount,requireShared}:{})});
  }
  if(action==='view')return peer.request('view',{id:args.id,cursor:args.cursor});
  if(action==='image'){
    if(!peer.pictures)host.problem('PICTURE');
    const part=await peer.request('image',{id:args.id,key:args.key,offset:args.offset});
    if(link?.peers.get(args.device)!==peer)host.problem('OFFLINE');
    return part;
  }
  if(action==='follow'){
    const data=await peer.request('follow',{id:args.id,revision:args.revision});
    if(!realtime||Date.now()-checkedAt>4000)await verify();
    if(link?.peers.get(args.device)!==peer)host.problem('OFFLINE');
    return data;
  }
  const reply=action==='send'
    ?await peer.request('send',{id:args.id,requireShared:args.requireShared,text:args.text,requestId:args.requestId,model:args.model,effort:args.effort,fileCount:args.fileCount})
    :await peer.request(action,{id:args.id,requestId:args.requestId,rev:args.rev});
  if(reply?.lamp?.id===args.id)tracker(peer).record(reply.lamp);
  return reply;
}
const server=createServer(async(req,res)=>{
  function reply(status,body,html=false){
    res.writeHead(status,{'Content-Type':(html?'text/html':'application/json')+'; charset=utf-8',
      'Content-Security-Policy':"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src data:; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
      'Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff','Cache-Control':'no-store'});
    res.end(html?body:JSON.stringify(body));
  }
  if('http://'+req.headers.host!==origin)return reply(403,{});
  if(req.method==='GET'&&req.url==='/')return reply(200,page,true);
  if(req.method!=='POST'||req.url!=='/rpc'||req.headers.origin!==origin||req.headers.authorization!=='Bearer '+config.token||req.headers['content-type']!=='application/json')return reply(403,{});
  try{
    const chunks=[];let n=0;
    for await(const data of req){n+=data.length;if(n>165000)return reply(413,{});chunks.push(data);}
    const {action,params}=JSON.parse(Buffer.concat(chunks).toString('utf8'));
    reply(200,{data:await dispatch(action,params||{})});
  }catch(e){reply(400,{error:Object.hasOwn({LOCAL:1},e.code)?'LOCAL':e.code||'HOST',message:message(e)});}
});
server.on('error',()=>process.exit(1));
server.listen(46884,'127.0.0.1',()=>{refresh();setInterval(refresh,15000);setInterval(observePeers,900);});
for(const s of ['SIGINT','SIGTERM'])process.on(s,()=>{disconnect();server.close();process.exit(0);});
