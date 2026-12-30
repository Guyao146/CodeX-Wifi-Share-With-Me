import tls from 'node:tls';
import {connect,createServer,isIPv4} from 'node:net';
import {hostname} from 'node:os';
import {constants,createHmac,createPublicKey,diffieHellman,generateKeyPairSync,hkdfSync,randomBytes,timingSafeEqual} from 'node:crypto';

// A separate, short-lived listener. No session RPCs are ever dispatched here.
// Discovery and names are untrusted. Only the humans can authenticate the channel.
const prefix='codex-lan-pair-v1 ',crossPrefix='codex-lan-pair-x1 ';
const options={minVersion:'TLSv1.3',maxVersion:'TLSv1.3',ciphers:'TLS_AES_128_GCM_SHA256',secureOptions:constants.SSL_OP_NO_TICKET};
const encode=key=>key.export({format:'der',type:'spki'}).toString('base64url');
function derive(privateKey,raw,hostKey,guestKey){
  if(!/^[a-zA-Z0-9_-]{59}$/.test(raw))throw Error();
  const publicKey=createPublicKey({key:Buffer.from(raw,'base64url'),type:'spki',format:'der'});
  if(publicKey.asymmetricKeyType!=='x25519'||encode(publicKey)!==raw)throw Error();
  const shared=diffieHellman({privateKey,publicKey});
  try{return Buffer.from(hkdfSync('sha256',shared,'',prefix+hostKey+' '+guestKey,32));}
  finally{shared.fill(0);}
}
const clean=s=>typeof s==='string'?s.replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g,'').trim().slice(0,55):'';
const fail=()=>{throw Object.assign(Error('PAIR'),{code:'PAIR'});};
const hex=s=>typeof s==='string'&&/^[0-9a-f]{64}$/.test(s);
export function pairing({verify,readKey,saveKey,groups,settled,port=46885,alternate=port===46885?46883:0,connectMs=3200,retryMs=1400,ttl=120000,name=hostname()}){
  let current,last={stage:'idle'};
  const active=p=>!!p&&current===p&&Date.now()<p.until;
  function finish(p,stage='failed'){
    if(!p||current!==p)return;
    current=null;last={stage,...(p.managed?{managed:true}:{}),...(p.cross?{cross:true}:{})};
    if(!['done','idle'].includes(stage))Object.assign(last,diagnostic(p));
    clearTimeout(p.timer);clearTimeout(p.retry);clearTimeout(p.handshake);
    for(const server of p.servers)server.close();
    for(const socket of p.sockets)socket.destroy();
    p.privateKey=null;p.psk=null;
    settled?.();
  }
  function diagnostic(p){
    return {managed:p.managed,role:p.role,attempts:p.attempts,route:p.route,reason:p.reason,listening:p.listening};
  }
  function status(){
    if(!current)return last;
    const {id,role,stage,until,code,peer}=current;
    const addresses=stage==='waiting'?current.servers.map(s=>s.address()).filter(a=>a?.port===port).map(a=>a.address):undefined;
    return {id,role,stage,until,code,peer,addresses,cross:current.cross,...diagnostic(current)};
  }
  function secure(p,s){
    if(!active(p)||p.socket!==s||!p.nets.some(n=>n.has(s.remoteAddress))||
       !s.isSessionReused()||s.getProtocol()!=='TLSv1.3')return s.destroy();
    p.reason=undefined;
    p.handshake=setTimeout(()=>finish(p,'handshakeTimeout'),7000);
    s.setTimeout(0);s.setNoDelay(true);s.setEncoding('utf8');
    s.on('error',()=>s.destroy());
    s.on('close',()=>finish(p,['handshake','identified'].includes(p.stage)?'handshakeClosed':'failed'));
    const host=p.role==='offer';
    const binding=s.exportKeyingMaterial(32,'EXPORTER-Codex-LAN-pair-v1',Buffer.alloc(0));
    const tag=role=>createHmac('sha256',binding).update((p.managed?'managed:':'')+role+'\0'+(p.cross?'codex-lan-cross-v1':p.account)).digest();
    const send=obj=>s.write(JSON.stringify(obj)+'\n');
    const match=(role,v)=>hex(v)&&timingSafeEqual(tag(role),Buffer.from(v,'hex'));
    const show=peer=>{
      p.peer=clean(peer);
      if(!p.peer)fail();
      const n=s.exportKeyingMaterial(6,'EXPORTER-Codex-LAN-code-v1',Buffer.alloc(0)).readUIntBE(0,6);
      p.code=String(n%100000000).padStart(8,'0').replace(/(.{4})/,'$1 ');
      clearTimeout(p.handshake);
      p.stage='verify';
    };
    p.stage='handshake';
    let buffer='',lines=0;
    function consume(v){
      if(!active(p)||++lines>4)fail();
      if(p.stage==='handshake'){
        if(!match(host?'join':'offer',v.proof)){
          if(!host)return finish(p,v.mismatch===true?'mismatch':'handshakeClosed');
          p.stage='rejecting';
          s.write('{"mismatch":true}\n',()=>finish(p,'mismatch'));
          return;
        }
        if(host){
          p.stage='identified';
          send({proof:tag('offer').toString('hex'),name:clean(name),...(p.managed?{invite:groups.offer(p.scope)}:{})});
        }else{
          if(p.managed)p.draft=groups.propose(p.scope,v.invite);
          show(v.name);
          send({name:clean(name)});
        }
      }else if(host&&p.stage==='identified')show(v.name);
      else if(host&&p.stage==='verify'&&v.request===true){
        if(p.managed){
          p.entry=groups.inspect(p.scope,v.entry);
          if(p.entry.name!==p.peer)fail();
        }
        p.stage='requested';
      }
      else if(!host&&p.stage==='requested'&&(p.managed?Array.isArray(v.roster):hex(v.key))){
        p.stage='saving';
        // Re-read the active account after the user compared this particular code.
        void verify().then(account=>{
          if(!active(p)||account!==p.account||s.destroyed)fail();
          if(p.managed)groups.joinGroup(p.scope,p.draft,v.roster,s.remoteAddress);
          else saveKey(Buffer.from(v.key,'hex'),p.cross);
          p.sockets.delete(s);s.end('{"saved":true}\n');
          finish(p,'done');
        }).catch(()=>finish(p));
      }else if(host&&p.stage==='sent'&&v.saved===true)finish(p,'done');
      else fail();
    }
    s.on('data',chunk=>{
      try{
        buffer+=chunk;
        if(buffer.length>(p.managed?32768:1024))fail();
        let i;
        while((i=buffer.indexOf('\n'))>=0){
          const line=buffer.slice(0,i);buffer=buffer.slice(i+1);
          consume(JSON.parse(line));
        }
      }catch(e){finish(p,e.code==='BLOCKED'?'blocked':'failed');}
    });
    if(!host)send({proof:tag('join').toString('hex')});
  }
  // Called only by an invitation listener or the local mesh's PSK callback.
  // Pairing sockets never enter the session RPC dispatcher.
  function acceptKey(s,id){
    const p=current;
    if(!active(p)||p.role!=='offer'||p.stage!=='waiting'||!p.nets.some(n=>n.has(s.remoteAddress))||
       typeof id!=='string'||!id.startsWith(p.prefix))return null;
    try{
      const guest=id.slice(p.prefix.length);
      const psk=derive(p.privateKey,guest,p.pub,guest);
      p.stage='connecting';p.socket=s;p.route=s.localPort;
      p.sockets.add(s);
      s.on('close',()=>{if(p.stage==='connecting')finish(p,'tls');});
      return psk;
    }catch{return null;}
  }
  function acceptPair(s){
    const p=current;
    if(!active(p)||p.socket!==s||p.role!=='offer')return s.destroy();
    secure(p,s);
  }
  async function listen(p,net,number){
    const secureServer=tls.createServer({...options,handshakeTimeout:5000,
      pskCallback:(s,id)=>net.has(s.remoteAddress)?acceptKey(s,id):null},acceptPair);
    secureServer.on('tlsClientError',(_,s)=>s.destroy());
    const server=createServer(s=>{
      if(!active(p)||!net.has(s.remoteAddress))return s.destroy();
      p.sockets.add(s);s.on('close',()=>p.sockets.delete(s));
      s.on('error',()=>s.destroy());
      const timer=setTimeout(()=>s.destroy(),4000);
      s.once('close',()=>clearTimeout(timer));
      s.once('readable',()=>{
        clearTimeout(timer);
        const first=s.read(1);
        if(!active(p)||!first||p.stage!=='waiting')return s.destroy();
        if(number===port&&first[0]===0x3f){
          s.setTimeout(2000,()=>s.destroy());
          s.end(p.prefix+p.pub+'\n',()=>s.destroy());
          return;
        }
        if(first[0]!==0x16)return s.destroy();
        s.unshift(first);
        secureServer.emit('connection',s);
      });
    });
    server.maxConnections=6;
    const ok=await new Promise(resolve=>{
      server.on('error',()=>resolve(false));
      server.listen(number,net.address,()=>resolve(true));
    });
    if(!active(p)){server.close();return;}
    if(ok)p.servers.push(server);
  }
  async function begin(role,nets,cross=false,shared=false,managed=false){
    if(current||!nets.length||!['offer','join'].includes(role))fail();
    const account=await verify();
    if(current||!account)fail();
    const {privateKey,publicKey}=generateKeyPairSync('x25519');
    const scope=cross?'cross':'same';
    if(managed&&role==='offer')groups.offer(scope);
    const marker=managed?(cross?'codex-lan-pair-mx ':'codex-lan-pair-ms '):(cross?crossPrefix:prefix);
    const p=current={role,nets,account,cross,managed,scope,prefix:marker,privateKey,pub:encode(publicKey),id:randomBytes(16).toString('hex'),
      stage:role==='offer'?'opening':'looking',until:Date.now()+ttl,servers:[],sockets:new Set(),addresses:[],attempts:0};
    p.timer=setTimeout(()=>finish(p,'expired'),ttl);
    if(role==='join')return;
    for(const net of nets){
      if(!active(p))return;
      await listen(p,net,port);
      // A pending device has no mesh listener. Only expose pairing here,
      // and only for the lifetime of the manually opened invitation.
      if(active(p)&&!shared&&alternate&&alternate!==port)await listen(p,net,alternate);
    }
    if(!active(p))return;
    if(!p.servers.length&&!shared){finish(p,'port');return;}
    p.listening=[...new Set([...p.servers.map(s=>s.address().port),...(shared?[alternate]:[])])];
    p.stage='waiting';
  }
  function advance(p){
    if(!active(p)||p.socket||!p.hostKey)return;
    clearTimeout(p.retry);
    // Only pre-connect network failures can advance to a different path.
    // Try other interfaces for the same key before trying the alternate port.
    const item=p.addresses.filter(a=>a.next<p.ports.length).sort((a,b)=>a.next-b.next)[0];
    if(!item){
      p.stage='retrying';
      p.retry=setTimeout(()=>{
        if(!active(p)||p.socket)return;
        if(p.round>=2){finish(p,'unreachable');return;}
        p.round++;
        for(const a of p.addresses)a.next=0;
        advance(p);
      },retryMs);
      return;
    }
    const number=p.ports[item.next++];
    p.stage='connecting';p.route=number;p.attempts++;
    let s,connected=false,reason='NETWORK';
    try{
      s=p.socket=tls.connect({...options,host:item.ip,port:number,
        pskCallback:()=>({identity:p.prefix+p.pub,psk:p.psk}),checkServerIdentity:()=>undefined},
        ()=>secure(p,s));
    }catch{finish(p,'tls');return;}
    p.sockets.add(s);
    s.once('connect',()=>{connected=true;});
    s.setTimeout(connectMs,()=>{reason='TIMEOUT';s.destroy();});
    s.on('error',e=>{
      if(e.code==='ECONNREFUSED')reason='REFUSED';
      if(e.code==='ETIMEDOUT')reason='TIMEOUT';
      s.destroy();
    });
    s.once('close',()=>{
      p.sockets.delete(s);
      if(!active(p)||p.socket!==s||p.stage!=='connecting')return;
      if(connected){finish(p,'tls');return;}
      p.socket=null;p.reason=reason;
      advance(p);
    });
  }
  function receive(value,ip){
    const p=current;
    if(!active(p)||p.role!=='join'||!['looking','connecting','retrying'].includes(p.stage)||
       !p.nets.some(n=>n.has(ip)))return;
    if(!value.startsWith(p.prefix)){
      if(!p.hostKey&&value.startsWith('codex-lan-pair-'))p.reason='SCOPE';
      return;
    }
    const hostKey=value.slice(p.prefix.length);
    if(p.hostKey&&p.hostKey!==hostKey||p.addresses.some(a=>a.ip===ip)||p.addresses.length>=4)return;
    if(!p.hostKey){
      try{p.psk=derive(p.privateKey,hostKey,hostKey,p.pub);}catch{return;}
      p.hostKey=hostKey;p.ports=[...new Set([port,alternate].filter(Boolean))];p.round=1;p.reason=undefined;
    }
    p.addresses.push({ip,next:0});
    advance(p);
  }
  function direct(id,ip){
    const p=current;
    if(!active(p)||p.id!==id||p.role!=='join'||p.stage!=='looking'||p.hostKey||p.probe)fail();
    if(typeof ip!=='string'||!isIPv4(ip)||!p.nets.some(n=>n.has(ip)&&n.broadcast!==ip))
      throw Object.assign(Error('PAIR_IP'),{code:'PAIR_IP'});
    if((p.probes||0)>=6)throw Object.assign(Error('PAIR_LIMIT'),{code:'PAIR_LIMIT'});
    p.probes=(p.probes||0)+1;
    p.reason=undefined;p.stage='direct';
    // This socket only retrieves the same public announcement sent over UDP.
    // The actual connection still needs TLS and both short-code confirmations.
    const s=p.probe=connect({host:ip,port,family:4});
    let data='',reason='DIRECT';
    p.sockets.add(s);
    s.setTimeout(connectMs,()=>{reason='DIRECT_TIMEOUT';s.destroy();});
    s.once('connect',()=>s.write('?'));
    s.on('error',e=>{if(e.code==='ECONNREFUSED')reason='DIRECT_REFUSED';s.destroy();});
    s.on('data',chunk=>{
      data+=chunk.toString('ascii');
      if(data.length>140)s.destroy();
    });
    s.once('end',()=>{
      if(!active(p)||p.probe!==s||!/^codex-lan-pair-[a-z0-9]{2} [A-Za-z0-9_-]{59}\n$/.test(data))return;
      p.probe=null;p.stage='looking';p.reason='DIRECT';
      receive(data.trimEnd(),ip);
    });
    s.once('close',()=>{
      p.sockets.delete(s);
      if(!active(p)||p.probe!==s)return;
      p.probe=null;p.stage='looking';p.reason=reason;
    });
  }
  async function act(mode,id){
    const p=current;
    if(!p||!id||id!==p.id)fail();
    if(mode==='cancel'&&p.stage!=='sent')return finish(p,'idle');
    if(!active(p)||!p.socket||p.socket.destroyed)fail();
    if(mode==='request'&&p.role==='join'&&p.stage==='verify'){
      p.stage='requested';p.socket.write(JSON.stringify({request:true,...(p.managed?{entry:p.draft.entry}:{})})+'\n');
    }else if(mode==='approve'&&p.role==='offer'&&p.stage==='requested'){
      p.stage='checking';
      try{
        if(await verify()!==p.account||!active(p)||p.socket.destroyed)fail();
        if(p.managed){
          const roster=groups.invite(p.scope,p.entry,p.socket.remoteAddress);
          p.stage='sent';p.socket.write(JSON.stringify({roster})+'\n');
          return;
        }
        const key=readKey(p.cross);
        if(!Buffer.isBuffer(key)||key.length!==32)fail();
        p.stage='sent';p.socket.write(JSON.stringify({key:key.toString('hex')})+'\n');
      }catch{finish(p);fail();}
    }else fail();
  }
  function reset(){if(current)fail();last={stage:'idle'};}
  return {begin,status,act,direct,receive,acceptKey,acceptPair,reset,close:()=>finish(current),
    invitation:()=>active(current)&&current.stage==='waiting'?current.prefix+current.pub:undefined};
}
