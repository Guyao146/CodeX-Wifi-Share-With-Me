import tls from 'node:tls';
import {createSocket} from 'node:dgram';
import {networkInterfaces,hostname} from 'node:os';
import {isIPv4} from 'node:net';
import {createHmac,randomBytes,timingSafeEqual} from 'node:crypto';
const group='239.255.76.72',marker='codex-lan-v3',crossMarker='codex-lan-cross-v1';
export const UDP=46882,TCP=46883;
const tlsOpts={minVersion:'TLSv1.3',maxVersion:'TLSv1.3',ciphers:'TLS_AES_128_GCM_SHA256'};
const mac=(key,value)=>createHmac('sha256',key).update(value).digest();
const uid=()=>randomBytes(12).toString('hex');
const label=s=>String(s||'').replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g,'').slice(0,55);
export const secret=(seed,identity)=>mac(seed,marker+':TLS:'+identity);
export function beacon(key,id,now=Date.now()){
  const tag=marker+' '+id+' '+Math.floor(now/60000);
  return tag+' '+mac(key,tag).toString('hex');
}
export function verify(key,value,now=Date.now()){
  const parts=/^codex-lan-v3 ([0-9a-f]{24}) (\d{8,10}) ([a-f0-9]{64})$/.exec(value);
  if(!parts||Math.abs(+parts[2]-Math.floor(now/60000))>3)return;
  return timingSafeEqual(mac(key,value.slice(0,-65)),Buffer.from(parts[3],'hex'))?parts[1]:undefined;
}
export function privateIP(ip){
  return isIPv4(ip)&&/^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(ip);
}
const bytes=s=>s.split('.').map(Number);
export function localNets(){
  const out=[];
  for(const [name,rows] of Object.entries(networkInterfaces())){
    if(/^(?:lo$|docker|br-|virbr|veth|vmnet|vbox|vmware|tailscale|zerotier|utun|tun\d|tap\d|cfw-tap|wg\d|vethernet)/i.test(name))continue;
    for(const {address,internal,netmask} of rows){
      if(internal||!privateIP(address)||!isIPv4(netmask))continue;
      const bits=bytes(netmask);
      const mask=ip=>bytes(ip).map((n,i)=>n&bits[i]).join('.');
      const broadcast=bytes(address).map((n,i)=>n|(255-bits[i])).join('.');
      out.push({address,broadcast,has:ip=>privateIP(ip)&&mask(ip)===mask(address)});
    }
  }
  return out;
}
const failure=code=>Object.assign(new Error(code),{code});
export function mesh({key,crossKey,handler,pair,groups,pendingPair=false,nets=localNets(),port=TCP,discoveryPort=UDP,name=hostname(),system=process.platform,manual=false}){
  const self=uid(),peers=new Map(),dialing=new Map(),sockets=new Set(),servers=[],senders=[];
  let disposed=false,udp,tick,problem='',count=0;
  const visible=ip=>nets.some(net=>net.has(ip));
  const incoming=new WeakMap();
  const responses=new Map();
  const seek='codex-lan-seek-v1';
  const listening=!pendingPair||crossKey||groups?.enabled();
  const approved=route=>!route||groups?.allowed(route);
  function accept(socket,outgoing,expected,cross=false,route){
    const me=route?.self||self;
    const permitted=()=>route?approved(route):cross?!!crossKey:!pendingPair;
    if(disposed||!permitted()||!visible(socket.remoteAddress)||socket.getProtocol()!=='TLSv1.3'||!socket.isSessionReused()){socket.destroy();return;}
    sockets.add(socket);
    const pending=new Map();
    socket.setEncoding('utf8');socket.setNoDelay(true);socket.setTimeout(7000);
    socket.on('error',()=>socket.destroy());socket.on('timeout',()=>socket.destroy());
    const send=obj=>{
      if(!permitted()||socket.destroyed||socket.writableLength>2e6)return socket.destroy();
      const str=JSON.stringify(obj);
      if(Buffer.byteLength(str)>1700000)return socket.destroy();
      socket.write(str+'\n');
    };
    let peer,buffer='',active=0,heartbeat;
    function request(action,params={}){
      return new Promise((ok,no)=>{
        if(!permitted()||socket.destroyed||pending.size>=10){no(failure('OFFLINE'));return;}
        const rid=uid();
        const timer=setTimeout(()=>{pending.delete(rid);no(failure('TIMEOUT'));},26000);
        pending.set(rid,(data,error)=>{clearTimeout(timer);pending.delete(rid);error?no(failure(error)):ok(data);});
        send({rid,action,params});
      });
    }
    const consume=line=>{
      if(!permitted())return socket.destroy();
      const v=JSON.parse(line);
      if(!peer){
        if(!/^[0-9a-f]{24}$/.test(v.hello)||v.hello===me||(expected&&v.hello!==expected))return socket.destroy();
        const existing=peers.get(v.hello);
        if(!route&&groups?.routes().has(v.hello))return socket.destroy();
        const preferred=outgoing===(me<v.hello);
        if(existing&&!!existing.route===!!route&&(existing.preferred||!preferred))return socket.destroy();
        if(existing)existing.socket.destroy();
        peer={id:v.hello,cross,preferred,route,name:route?.name||label(v.name),system:label(v.system),extended:v.features===31,signals:v.signals===true,fork:v.fork===true,queue:v.queue===true,files:v.files===true,pictures:v.pictures===true,socket,request};
        if(route){
          peer.publish=()=>send({roster:groups.roster(route)});
          peer.depart=record=>{
            peers.delete(peer.id);sockets.delete(socket);clearInterval(heartbeat);
            socket.end(JSON.stringify({roster:[record]})+'\n',()=>socket.destroy());
          };
        }
        peers.set(peer.id,peer);
        peer.publish?.();
        socket.setTimeout(24000);
        heartbeat=setInterval(()=>send({ping:1}),7000);
        return;
      }
      if(v.roster){
        if(!route)return socket.destroy();
        groups.sync(route,v.roster);return;
      }
      if(v.ping)return;
      if(v.reply){pending.get(v.reply)?.(v.data,v.error);return;}
      if(!/^[a-f0-9]{24}$/.test(v.rid)||!['list','view','send','watch','interrupt','models','create','fork','follow','signals','image','upload','discard','enqueue','outbox','unqueue'].includes(v.action))return socket.destroy();
      if(active>=6)return send({reply:v.rid,error:'LIMIT'});
      active++;
      Promise.resolve().then(()=>{
        if(!permitted()||socket.destroyed)throw failure('OFFLINE');
        return handler(v.action,v.params,route?.owner||(peer.cross?'cross:'+peer.id:peer.id));
      }).then(
        data=>send({reply:v.rid,data}),
        e=>send({reply:v.rid,error:/^[A-Z_]{1,25}$/.test(e.code)?e.code:'HOST'})
      ).finally(()=>active--);
    };
    socket.on('data',data=>{
      buffer+=data;
      if(buffer.length>2000000)return socket.destroy();
      let idx;
      while(!socket.destroyed&&(idx=buffer.indexOf('\n'))>=0){
        const line=buffer.slice(0,idx);buffer=buffer.slice(idx+1);
        try{consume(line);}catch{socket.destroy();}
      }
    });
    socket.on('close',()=>{
      clearInterval(heartbeat);sockets.delete(socket);
      if(peer&&peers.get(peer.id)===peer)peers.delete(peer.id);
      for(const cb of pending.values())cb(null,'OFFLINE');
    });
    send({hello:me,name,system,features:31,signals:true,fork:true,pictures:true,files:true,queue:true});
  }
  function dial(ip,id,targetPort=port,cross=false,route){
    const target=route?'device:'+id:ip;
    if(disposed||(route?!approved(route):cross?!crossKey:pendingPair)||!visible(ip)||id===self||peers.has(id)||dialing.has(target)||dialing.size>10)return;
    const identity=route?'lan-device-v1 '+route.self:cross?crossMarker:marker;
    const psk=route?.key||(cross?crossKey:key);
    const s=tls.connect({...tlsOpts,host:ip,port:targetPort,pskCallback:()=>({identity,psk}),checkServerIdentity:()=>undefined},
      ()=>{dialing.delete(target);accept(s,true,id,cross,route);});
    dialing.set(target,s);
    s.setTimeout(4000);s.on('timeout',()=>s.destroy());
    s.on('error',()=>s.destroy());s.on('close',()=>{if(dialing.get(target)===s)dialing.delete(target);});
  }
  async function start(){
    if(!nets.length)throw failure('NETWORK');
    if(listening)for(const net of nets){
      const server=tls.createServer({...tlsOpts,handshakeTimeout:4000,pskCallback:(socket,identity)=>{
        if(!visible(socket.remoteAddress))return null;
        if(identity.startsWith('lan-device-v1 ')){
          const route=groups?.routes().get(identity.slice(14));
          if(!route)return null;
          incoming.set(socket,route);return route.key;
        }
        if(identity===marker&&!pendingPair){incoming.set(socket,false);return key;}
        if(identity===crossMarker&&crossKey){incoming.set(socket,true);return crossKey;}
        if(!net.has(socket.remoteAddress))return null;
        return pair?.acceptKey?.(socket,identity)??null;
      }},s=>{
        if(incoming.has(s)){
          const r=incoming.get(s);
          if(typeof r==='boolean')accept(s,false,undefined,r);
          else accept(s,false,r.id,r.scope==='cross',r);
        }
        else if(pair?.acceptPair)pair.acceptPair(s);
        else s.destroy();
      });
      server.maxConnections=140;
      server.on('tlsClientError',(_err,s)=>s.destroy());
      const listening=await new Promise(ok=>{server.on('error',()=>ok(false));server.listen(port,net.address,()=>ok(true));});
      if(listening)servers.push(server);
    }
    if(listening&&!servers.length)throw failure('PORT');
    if(manual)return;
    udp=createSocket({type:'udp4',reuseAddr:true});
    udp.on('error',()=>{problem='UDP';});
    udp.on('message',(buf,src)=>{
      if(disposed||buf.length>180||!visible(src.address))return;
      const data=buf.toString('ascii');
      if(data===seek){
        const offer=pair?.invitation();
        if(!offer)return;
        const now=Date.now();
        for(const [key,at] of responses)if(now-at>1500)responses.delete(key);
        if(responses.has(src.address)||responses.size>=32)return;
        responses.set(src.address,now);
        udp.send(offer,discoveryPort,src.address,()=>{});
        return;
      }
      if(data.startsWith('codex-lan-pair-')){pair?.receive(data,src.address);return;}
      const route=groups?.routes().get(data.slice(marker.length+1,marker.length+25));
      if(route&&verify(route.key,data)===route.id){
        if(!peers.has(route.id)&&!dialing.has('device:'+route.id)){
          count++;dial(src.address,route.id,port,route.scope==='cross',route);
          if(src.port===discoveryPort)udp.send(beacon(route.key,route.self),discoveryPort,src.address,()=>{});
        }
        return;
      }
      const normal=!pendingPair&&verify(key,data);
      const id=normal||(crossKey&&verify(crossKey,data));
      if(!id||id===self||peers.has(id))return;
      count++;
      if(!dialing.has(src.address)){
        dial(src.address,id,port,!normal);
        if(src.port===discoveryPort)udp.send(beacon(normal?key:crossKey,self),discoveryPort,src.address,()=>{});
      }
    });
    // Discovery is optional for manual invites and previously approved peers.
    try{
      await new Promise((ok,no)=>{udp.once('error',no);udp.bind(discoveryPort,'0.0.0.0',ok);});
      udp.setBroadcast(true);
    }catch{
      problem='UDP';
      try{udp.close();}catch{}
      udp=null;announce();tick=setInterval(announce,5000);return;
    }
    for(const net of nets){
      try{
        udp.addMembership(group,net.address);
        const sender=createSocket('udp4');
        sender.on('error',()=>{});
        sender.bind(0,net.address,()=>{
          if(disposed)return sender.close();
          try{sender.setMulticastInterface(net.address);sender.setMulticastTTL(1);senders.push(sender);}catch{sender.close();}
        });
      }catch{}
    }
    announce();tick=setInterval(announce,5000);
  }
  function announce(){
    if(disposed||manual)return;
    if(!pendingPair)broadcast(beacon(key,self));
    if(crossKey)broadcast(beacon(crossKey,self));
    for(const r of groups?.routes().values()||[]){
      broadcast(beacon(r.key,r.self));
      if(r.address&&nets.some(n=>n.has(r.address)&&n.address!==r.address&&n.broadcast!==r.address)){
        dial(r.address,r.id,port,r.scope==='cross',r);
      }
    }
    if(pair?.status?.().stage==='looking')broadcast(seek);
    const offer=pair?.invitation();
    if(offer)broadcast(offer);
  }
  function broadcast(data){
    if(!udp)return;
    for(const net of nets)if(net.address!==net.broadcast&&privateIP(net.broadcast))udp.send(data,discoveryPort,net.broadcast,()=>{});
    for(const s of senders)s.send(data,discoveryPort,group,()=>{});
  }
  function resync(scope,goodbye){
    for(const peer of peers.values()){
      if(peer.route?.scope!==scope)continue;
      if(goodbye){peer.depart(goodbye);continue;}
      if(!approved(peer.route)){
        peers.delete(peer.id);peer.socket.destroy();
      }else peer.publish();
    }
    announce();
  }
  function close(){
    disposed=true;clearInterval(tick);
    for(const s of [...servers,...senders,udp])try{s?.close();}catch{}
    for(const s of [...sockets,...dialing.values()])s.destroy();
    peers.clear();dialing.clear();
  }
  // A scope can switch to per-device keys without dropping the other scope.
  // Handshakes already in flight recheck the listener state in accept().
  function retireLegacy(scope){
    if(scope==='same')pendingPair=true;
    else if(scope==='cross')crossKey=undefined;
    else throw failure('REQUEST');
    for(const peer of peers.values()){
      if(peer.route||peer.cross!==(scope==='cross'))continue;
      peers.delete(peer.id);peer.socket.destroy();
    }
    return !!servers.length===!!(!pendingPair||crossKey||groups?.enabled());
  }
  function addCross(k){
    if(crossKey||pendingPair||!Buffer.isBuffer(k)||k.length!==32)return false;
    crossKey=k;announce();return true;
  }
  return {start,close,announce,resync,dial,peers,self,servers,addCross,retireLegacy,stats:()=>({networkCount:nets.length,seen:count,problem})};
}
