import {desktopSocket} from './native.mjs';
import {join,isAbsolute} from 'node:path';
import {homedir} from 'node:os';
import {spawn} from 'node:child_process';
import {Duplex} from 'node:stream';
import {createConnection} from 'node:net';
import {lstatSync,readdirSync} from 'node:fs';
import WebSocket from './ws.cjs';
import host from './host.cjs';

const {problem}=host;
export function controlPath(){
  const desktop=desktopSocket();
  if(desktop)return desktop;
  const home=process.env.CODEX_HOME||join(homedir(),'.codex');
  if(!isAbsolute(home)||/^(\\\\|\/\/)/.test(home))return;
  const dir=join(home,'app-server-control'),name='app-server-control.sock',path=join(dir,name);
  try{
    for(const p of [home,dir]){
      const st=lstatSync(p);
      if(!st.isDirectory()||st.isSymbolicLink()||process.getuid&&(st.uid!==process.getuid()||st.mode&0o022))return;
    }
    if(process.platform==='win32'){
      // AF_UNIX sockets are reparse points that node:fs cannot stat on Windows.
      if(!readdirSync(dir).includes(name))return;
    }else{
      const st=lstatSync(path);
      if(!st.isSocket()||st.uid!==process.getuid()||st.isSymbolicLink())return;
    }
    return path;
  }catch{return;}
}
export function socketTransport(path,command){
  let proxy,pipe;
  function transport(){
    if(process.platform!=='win32')return createConnection({path});
    const [bin,...prefix]=command||host.codexBin();
    proxy=spawn(bin,[...prefix,'app-server','proxy','--sock',path],
      {windowsHide:true,cwd:homedir(),stdio:['pipe','pipe','ignore']});
    pipe=Duplex.from({readable:proxy.stdout,writable:proxy.stdin});
    pipe.on('error',()=>{});
    proxy.on('error',e=>pipe.destroy(e));
    proxy.on('exit',()=>pipe.destroy());
    return pipe;
  }
  return {transport,dispose(){pipe?.destroy();proxy?.kill();}};
}
export async function connectShared(path,onEvent=()=>{}){
  let socket,seq=0,ready=false;
  const pending=new Map();
  const {transport,dispose}=socketTransport(path);
  function closed(){
    for(const cb of pending.values())cb(null,'CLI');
    pending.clear();
    if(ready){ready=false;onEvent({method:'disconnected'});}
  }
  function close(){
    ready=false;closed();socket?.terminate();dispose();
  }
  function write(m){socket.send(JSON.stringify(m));}
  async function rpc(method,params,ms=15000){
    if(socket.readyState!==WebSocket.OPEN)problem('CLI');
    const id=++seq;
    return new Promise((ok,no)=>{
      const timer=setTimeout(()=>pending.get(id)?.(null,'TIMEOUT'),ms);
      pending.set(id,(result,code,error)=>{
        clearTimeout(timer);pending.delete(id);
        if(error)code=host.rpcFailure(method,error);
        if(code)no(Object.assign(new Error(code),{code}));else ok(result);
      });
      try{write({id,method,params});}catch{pending.get(id)?.(null,'CLI');}
    });
  }
  try{
    // createConnection is always local. There is no TCP listener or peer-supplied endpoint.
    socket=new WebSocket('ws://localhost/',{createConnection:transport,handshakeTimeout:2200,
      followRedirects:false,perMessageDeflate:false,maxPayload:32*1024*1024});
    socket.on('error',closed);socket.on('close',closed);
    socket.on('message',raw=>{
      let m;try{m=JSON.parse(raw);}catch{socket.terminate();return;}
      if(!m?.method){pending.get(m?.id)?.(m?.result,null,m?.error);return;}
      // The existing UI owns interactive requests. Never approve or reject them here.
      if(ready)onEvent(m);
    });
    await new Promise((ok,no)=>{
      const timer=setTimeout(()=>no(new Error('offline')),2600);
      socket.once('open',()=>{clearTimeout(timer);ok();});
      socket.once('error',e=>{clearTimeout(timer);no(e);});
      socket.once('close',()=>{clearTimeout(timer);no(new Error('offline'));});
    });
    const info=await rpc('initialize',{clientInfo:{name:'codex_lan',version:'3.8.1'},capabilities:{experimentalApi:true}},3000);
    const match=/\/(\d+)\.(\d+)/.exec(info?.userAgent||'');
    if(!match||+match[1]===0&&+match[2]<180)problem('VERSION');
    write({method:'initialized'});ready=true;
    return {rpc,close};
  }catch(e){close();throw e;}
}
export async function isLoaded(rpc,id){
  let cursor;
  for(let i=0;i<10;i++){
    const page=await rpc('thread/loaded/list',{limit:200,cursor},3000);
    if(page.data.includes(id))return true;
    cursor=page.nextCursor;if(!cursor)return false;
  }
  return false;
}
export async function sharedAvailable(account){
  const path=controlPath();
  if(!path)return false;
  let conn;
  try{
    conn=await connectShared(path);
    return await host.identity(conn.rpc,account)===account;
  }catch{return false;}finally{conn?.close();}
}
export function withExisting(driver,id,account,fn,notify,requireShared=false){
  return withThread(driver,account,fn,notify,{id,requireShared});
}
export function withNewThread(driver,account,fn,notify){
  return withThread(driver,account,fn,notify,{create:true});
}
async function withThread(driver,account,fn,notify,{id,create=false,requireShared=false}){
  const open=driver.sharedConnection||connectShared;
  const path=driver.sharedConnection?'adapter':driver===host&&controlPath();
  let conn,attached=false;
  if(path){
    try{
      conn=await open(path,event=>{if(attached)notify?.(event);});
      if(await driver.identity(conn.rpc,account)!==account)problem('MISMATCH');
      // A new thread has no id to look up. Starting it here lets the desktop
      // receive thread/started; it can subscribe when the user opens the row.
      if(create||await isLoaded(conn.rpc,id)){
        attached=true;
        return await fn(conn.rpc,true);
      }
    }catch(e){
      // Never retry a submitted turn on a second process, even after disconnect.
      if(attached||e.code==='MISMATCH'||e.code==='LOGIN'||e.code==='PROVIDER')throw e;
    }finally{conn?.close();}
  }
  if(requireShared)problem('SHARED');
  if(!create&&notify&&driver===host&&host.hasWriter(id))problem('WRITER');
  return driver.withServer(fn,notify);
}
