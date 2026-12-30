import {createHash,createPrivateKey,createPublicKey,diffieHellman,generateKeyPairSync,hkdfSync,randomBytes,sign,verify} from 'node:crypto';
import {hostname} from 'node:os';
import {isDeepStrictEqual} from 'node:util';
import {isIPv4} from 'node:net';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {commit} from './group.mjs';
import host from './host.cjs';

const scopes=['same','cross'];
const limit=64;
const fail=(code='MANAGE')=>host.problem(code);
const hex=s=>typeof s==='string'&&/^[a-f0-9]{24}$/.test(s);
const label=s=>typeof s==='string'?s.replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g,'').trim().slice(0,55):'';
const make=type=>generateKeyPairSync(type).privateKey.export({type:'pkcs8',format:'der'}).toString('base64url');
const unpack=s=>createPrivateKey({key:Buffer.from(s,'base64url'),format:'der',type:'pkcs8'});
const encode=k=>k.export({type:'spki',format:'der'}).toString('base64url');
const pub=s=>encode(createPublicKey(unpack(s)));
const fingerprint=s=>createHash('sha256').update(s).digest('hex').slice(0,24);
function decode(s,kind){
  if(typeof s!=='string'||s.length!==59)fail();
  const k=createPublicKey({key:Buffer.from(s,'base64url'),type:'spki',format:'der'});
  if(k.asymmetricKeyType!==kind||encode(k)!==s)fail();
  return k;
}
function body(scope,room,r){
  return Buffer.from(JSON.stringify(['codex-lan-device-v1',scope,room,r.signer,r.box,r.seq,r.name,r.active]));
}
function record(scope,room,slot,name,active){
  const signer=pub(slot.signer);
  const r={id:fingerprint(signer),signer,box:pub(slot.box),seq:slot.seq,name:label(name),active};
  r.sig=sign(null,body(scope,room,r),unpack(slot.signer)).toString('base64url');
  return r;
}
// Only the owner of a device identity can advance its membership or announce
// its departure. Blocks are local policy, never part of a signed announcement.
function validate(scope,room,row){
  if(!row||!hex(row.id)||typeof row.signer!=='string'||row.id!==fingerprint(row.signer)||
    !Number.isSafeInteger(row.seq)||row.seq<1||!label(row.name)||label(row.name)!==row.name||
    typeof row.active!=='boolean'||typeof row.sig!=='string'||row.sig.length!==86)fail();
  decode(row.box,'x25519');
  if(!verify(null,body(scope,room,row),decode(row.signer,'ed25519'),Buffer.from(row.sig,'base64url')))fail();
  const {id,signer,box,seq,name,active,sig}=row;
  return {id,signer,box,seq,name,active,sig};
}
function mergeRows(scope,slot,rows){
  if(!Array.isArray(rows)||!rows.length||rows.length>limit)fail();
  let changed=false;
  for(const raw of rows){
    const prior=hex(raw?.id)?slot.rows[raw.id]:undefined;
    if(prior&&prior.seq>=raw.seq)continue;
    const r=validate(scope,slot.room,raw);
    if(r.id===slot.self)fail();
    if(slot.addresses)delete slot.addresses[r.id];
    slot.rows[r.id]=r;changed=true;
  }
  if(Object.keys(slot.rows).length>limit)fail('MEMBER_LIMIT');
  return changed;
}
function connections(devices){
  const map=new Map();
  for(const scope of scopes){
    const slot=devices[scope];
    if(!slot)continue;
    if(!hex(slot.self)||fingerprint(pub(slot.signer))!==slot.self||!Number.isSafeInteger(slot.seq)||!slot.blocks)fail();
    if(!slot.room)continue;
    const me=slot.rows[slot.self];
    if(!hex(slot.room)||!me?.active||me.seq!==slot.seq||me.box!==pub(slot.box))fail();
    const local=unpack(slot.box);
    for(const [id,r] of Object.entries(slot.rows)){
      if(id!==r.id)fail();
      validate(scope,slot.room,r);
      if(!r.active||id===slot.self||slot.blocks[id])continue;
      const dh=diffieHellman({privateKey:local,publicKey:decode(r.box,'x25519')});
      const context=JSON.stringify(['codex-lan-edge-v1',scope,slot.room,...[slot.self,id].sort()]);
      const key=Buffer.from(hkdfSync('sha256',dh,'',context,32));dh.fill(0);
      const owner=['device',scope,slot.room,id,r.seq].join(':');
      const address=slot.addresses?.[id];
      map.set(id,{id,self:slot.self,scope,key,owner,name:r.name,address:isIPv4(address)?address:undefined});
    }
  }
  return map;
}
// Before enrollment there is no room id. A new panel sends the actual
// pre-enrollment mode. Older bridges may omit empty strings entirely.
export function checkGroupView(view,room,mode){
  if(!view||view.mode==='disabled')fail('GROUP_SCOPE');
  const stale=()=>fail('GROUP_CHANGED');
  if(view.room){
    if(room!==view.room||mode==='create'||mode==='join')stale();
  }else{
    if(room!=null&&room!==''&&room!=='none:'+view.mode)stale();
    if(mode==='block'||mode==='invite'||(mode==='leave'&&view.mode!=='legacy'))stale();
  }
}
export function deviceGroups({base,config,name=hostname(),changed=()=>{}}){
  let devices=config.devices||{},links=connections(devices);
  function get(scope){
    if(!scopes.includes(scope)||config.until||(scope==='same'&&config.provider))fail();
    return devices[scope];
  }
  function save(scope,slot){
    const next={...devices,[scope]:slot};
    const routes=connections(next);
    const file=join(base,'config.json');
    const disk=JSON.parse(readFileSync(file,'utf8'));
    if(!isDeepStrictEqual(disk,config))fail('GROUP_DISK');
    const updated={...config,devices:next};
    if(scope==='cross')delete updated.cross;
    commit(base,file,updated);
    if(scope==='cross')delete config.cross;
    Object.assign(config,updated);
    devices=next;links=routes;
    changed(scope);
  }
  function prepare(scope,room){
    const prev=get(scope);
    if(prev?.room||!hex(room))fail();
    const signer=prev?.signer||make('ed25519'),self=fingerprint(pub(signer));
    const slot={self,signer,seq:(prev?.seq||0)+1,blocks:prev?.blocks||{},room,box:make('x25519'),rows:{}};
    const entry=record(scope,room,slot,name,true);
    slot.rows[self]=entry;
    return {slot,entry};
  }
  function create(scope){
    if(get(scope)?.room)fail('GROUP_CHANGED');
    try{
      const {slot}=prepare(scope,randomBytes(12).toString('hex'));
      save(scope,slot);
    }catch(e){
      if(e.code==='MANAGE'||e.code?.startsWith('ERR_OSSL')||e.code?.startsWith('ERR_CRYPTO'))fail('GROUP_IDENTITY');
      if(['ENOENT','EPERM','EACCES','EBUSY','EROFS','ENOSPC'].includes(e.code))fail('GROUP_WRITE');
      throw e;
    }
  }
  function offer(scope){
    const s=get(scope);
    if(!s?.room)fail();
    return {room:s.room,host:s.self};
  }
  function propose(scope,invite){
    if(!hex(invite?.host)||!hex(invite.room))fail();
    const draft=prepare(scope,invite.room);
    if(draft.slot.blocks[invite.host]||draft.slot.self===invite.host)fail('BLOCKED');
    return {...draft,host:invite.host};
  }
  function inspect(scope,entry){
    const s=get(scope);
    if(!s?.room)fail();
    const r=validate(scope,s.room,entry);
    if(s.blocks[r.id])fail('BLOCKED');
    if(!r.active||r.id===s.self||s.rows[r.id]?.seq>=r.seq)fail();
    return r;
  }
  // Keep a local fallback for an approved peer. Never trust or propagate
  // addresses from received member records.
  function remember(slot,id,address){
    if(isIPv4(address))(slot.addresses??={})[id]=address;
  }
  function invite(scope,entry,address){
    const r=inspect(scope,entry),slot=structuredClone(get(scope));
    mergeRows(scope,slot,[r]);remember(slot,r.id,address);save(scope,slot);
    return Object.values(slot.rows);
  }
  function joinGroup(scope,draft,rows,address){
    if(get(scope)?.room||!draft?.slot)fail();
    const {slot,host}=draft;
    mergeRows(scope,slot,rows);
    if(!slot.rows[host]?.active||slot.blocks[host]||!rows.some(r=>r.sig===draft.entry.sig))fail();
    remember(slot,host,address);
    save(scope,slot);
  }
  function allowed(route){
    const r=links.get(route?.id);
    return !!r&&r.owner===route.owner&&r.key.equals(route.key);
  }
  function sync(route,rows){
    if(!allowed(route))fail();
    const slot=structuredClone(get(route.scope));
    if(mergeRows(route.scope,slot,rows))save(route.scope,slot);
  }
  function roster(route){
    if(!allowed(route))fail();
    return Object.values(get(route.scope).rows);
  }
  function block(scope,id,blocked){
    const s=get(scope);
    if(!s||!hex(id)||id===s.self)fail();
    const slot=structuredClone(s);
    if(blocked){
      if(!slot.rows?.[id]?.active||slot.blocks[id])fail();
      slot.blocks[id]=slot.rows[id].name;
    }else{
      if(!slot.blocks[id])fail();
      delete slot.blocks[id];
    }
    save(scope,slot);
  }
  function leave(scope,notify){
    const s=get(scope);
    if(s&&!s.room)fail();
    if(!s){
      // Retire the legacy listener as well. Never silently fall back to it.
      const signer=make('ed25519');
      save(scope,{self:fingerprint(pub(signer)),signer,seq:0,blocks:{}});
      return;
    }
    const {self,signer,blocks}=s,seq=s.seq+1;
    const goodbye=record(scope,s.room,{...s,seq},name,false);
    save(scope,{self,signer,seq,blocks});
    notify?.(scope,goodbye);
  }
  function status(peers){
    const view={};
    for(const scope of scopes){
      const s=devices[scope];
      const legacy=scope==='same'?!config.provider&&!config.pairPending:!!config.cross;
      const rows=Object.values(s?.rows||{}).filter(r=>r.active&&r.id!==s.self&&!s.blocks[r.id]);
      view[scope]={mode:config.until||scope==='same'&&config.provider?'disabled':s?.room?'managed':s?'left':legacy?'legacy':'empty',
        self:s?.self,room:s?.room,members:rows.map(({id,name})=>({id,name,online:peers?.get(id)?.route?.scope===scope})),
        blocks:Object.entries(s?.blocks||{}).map(([id,name])=>({id,name}))};
    }
    return view;
  }
  return {create,offer,propose,inspect,invite,joinGroup,allowed,sync,roster,block,leave,status,
    routes:()=>links,enabled:()=>scopes.some(k=>devices[k]?.room),
    active:owner=>[...links.values()].some(r=>r.owner===owner)};
}
