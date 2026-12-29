import tls from 'node:tls';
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
export function pairing({verify,readKey,saveKey,settled,port=46885,ttl=120000,name=hostname()}){
  let current,last={stage:'idle'};
  const active=p=>!!p&&current===p&&Date.now()<p.until;
  function finish(p,stage='failed'){
    if(!p||current!==p)return;
    current=null;last={stage,...(p.cross?{cross:true}:{})};
    clearTimeout(p.timer);
    for(const server of p.servers)server.close();
    for(const socket of p.sockets)socket.destroy();
    p.privateKey=null;
    settled?.();
  }
  function status(){
    if(!current)return last;
    const {id,role,stage,until,code,peer}=current;
    return {id,role,stage,until,code,peer,cross:current.cross};
  }
  function secure(p,s){
    if(!active(p)||p.socket!==s||!p.nets.some(n=>n.has(s.remoteAddress))||
       !s.isSessionReused()||s.getProtocol()!=='TLSv1.3')return s.destroy();
    s.setTimeout(0);s.setNoDelay(true);s.setEncoding('utf8');
    s.on('error',()=>s.destroy());
    s.on('close',()=>finish(p));
    const host=p.role==='offer';
    const binding=s.exportKeyingMaterial(32,'EXPORTER-Codex-LAN-pair-v1',Buffer.alloc(0));
    const tag=role=>createHmac('sha256',binding).update(role+'\0'+(p.cross?'codex-lan-cross-v1':p.account)).digest();
    const send=obj=>s.write(JSON.stringify(obj)+'\n');
    const match=(role,v)=>hex(v)&&timingSafeEqual(tag(role),Buffer.from(v,'hex'));
    const show=peer=>{
      p.peer=clean(peer);
      if(!p.peer)fail();
      const n=s.exportKeyingMaterial(6,'EXPORTER-Codex-LAN-code-v1',Buffer.alloc(0)).readUIntBE(0,6);
      p.code=String(n%100000000).padStart(8,'0').replace(/(.{4})/,'$1 ');
      p.stage='verify';
    };
    p.stage='handshake';
    let buffer='',lines=0;
    function consume(v){
      if(!active(p)||++lines>4)fail();
      if(p.stage==='handshake'){
        if(!match(host?'join':'offer',v.proof))return finish(p,'mismatch');
        if(host){
          p.stage='identified';
          send({proof:tag('offer').toString('hex'),name:clean(name)});
        }else{
          show(v.name);
          send({name:clean(name)});
        }
      }else if(host&&p.stage==='identified')show(v.name);
      else if(host&&p.stage==='verify'&&v.request===true)p.stage='requested';
      else if(!host&&p.stage==='requested'&&hex(v.key)){
        p.stage='saving';
        // Re-read the active account after the user compared this particular code.
        void verify().then(account=>{
          if(!active(p)||account!==p.account||s.destroyed)fail();
          saveKey(Buffer.from(v.key,'hex'),p.cross);
          p.sockets.delete(s);s.end('{"saved":true}\n');
          finish(p,'done');
        }).catch(()=>finish(p));
      }else if(host&&p.stage==='sent'&&v.saved===true)finish(p,'done');
      else fail();
    }
    s.on('data',chunk=>{
      try{
        buffer+=chunk;
        if(buffer.length>1024)fail();
        let i;
        while((i=buffer.indexOf('\n'))>=0){
          const line=buffer.slice(0,i);buffer=buffer.slice(i+1);
          consume(JSON.parse(line));
        }
      }catch{finish(p);}
    });
    if(!host)send({proof:tag('join').toString('hex')});
  }
  async function begin(role,nets,cross=false){
    if(current||!nets.length||!['offer','join'].includes(role))fail();
    const account=await verify();
    if(current||!account)fail();
    const {privateKey,publicKey}=generateKeyPairSync('x25519');
    const p=current={role,nets,account,cross,prefix:cross?crossPrefix:prefix,privateKey,pub:encode(publicKey),id:randomBytes(16).toString('hex'),
      stage:role==='offer'?'opening':'looking',until:Date.now()+ttl,servers:[],sockets:new Set()};
    p.timer=setTimeout(()=>finish(p,'expired'),ttl);
    if(role==='join')return;
    for(const net of nets){
      if(!active(p))return;
      const server=tls.createServer({...options,handshakeTimeout:5000,pskCallback:(s,id)=>{
        if(!active(p)||p.stage!=='waiting'||!net.has(s.remoteAddress)||!id.startsWith(p.prefix))return null;
        try{
          const guest=id.slice(p.prefix.length);
          const psk=derive(privateKey,guest,p.pub,guest);
          p.stage='connecting';p.socket=s;
          p.sockets.add(s);s.on('close',()=>finish(p));
          return psk;
        }catch{return null;}
      }},s=>secure(p,s));
      server.maxConnections=4;
      server.on('tlsClientError',(_,s)=>s.destroy());
      server.on('connection',s=>{
        if(!active(p)||!net.has(s.remoteAddress))return s.destroy();
        p.sockets.add(s);s.on('close',()=>p.sockets.delete(s));
      });
      const ok=await new Promise(resolve=>{
        server.on('error',()=>resolve(false));
        server.listen(port,net.address,()=>resolve(true));
      });
      if(!active(p)){server.close();return;}
      if(ok)p.servers.push(server);
    }
    if(!p.servers.length){finish(p,'port');return;}
    p.stage='waiting';
  }
  function receive(value,ip){
    const p=current;
    if(!active(p)||p.stage!=='looking'||!value.startsWith(p.prefix)||!p.nets.some(n=>n.has(ip)))return;
    const hostKey=value.slice(p.prefix.length);
    let psk;
    try{psk=derive(p.privateKey,hostKey,hostKey,p.pub);}catch{return;}
    p.stage='connecting';
    try{
      const s=p.socket=tls.connect({...options,host:ip,port,pskCallback:()=>({identity:p.prefix+p.pub,psk}),
        checkServerIdentity:()=>undefined},()=>secure(p,s));
      p.sockets.add(s);
      s.setTimeout(5000,()=>s.destroy());
      s.on('error',()=>s.destroy());s.on('close',()=>finish(p));
    }catch{finish(p);}
  }
  async function act(mode,id){
    const p=current;
    if(!p||!id||id!==p.id)fail();
    if(mode==='cancel'&&p.stage!=='sent')return finish(p,'idle');
    if(!active(p)||!p.socket||p.socket.destroyed)fail();
    if(mode==='request'&&p.role==='join'&&p.stage==='verify'){
      p.stage='requested';p.socket.write('{"request":true}\n');
    }else if(mode==='approve'&&p.role==='offer'&&p.stage==='requested'){
      p.stage='checking';
      try{
        if(await verify()!==p.account||!active(p)||p.socket.destroyed)fail();
        const key=readKey(p.cross);
        if(!Buffer.isBuffer(key)||key.length!==32)fail();
        p.stage='sent';p.socket.write(JSON.stringify({key:key.toString('hex')})+'\n');
      }catch{finish(p);fail();}
    }else fail();
  }
  function reset(){if(current)fail();last={stage:'idle'};}
  return {begin,status,act,receive,reset,close:()=>finish(current),
    invitation:()=>active(current)&&current.stage==='waiting'?current.prefix+current.pub:undefined};
}
