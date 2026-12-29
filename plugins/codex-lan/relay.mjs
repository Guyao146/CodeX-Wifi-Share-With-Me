import {spawn} from 'node:child_process';
import {socketTransport} from './shared.mjs';
import {once} from 'node:events';
import {rmdirSync} from 'node:fs';
import {setTimeout as delay} from 'node:timers/promises';
import {pathToFileURL} from 'node:url';
import {uniqueEndpoint,checkedSocket,announce} from './native.mjs';
import WebSocket from './ws.cjs';

// Keep Desktop's own initialization, configuration, notifications and approvals.
// Only convert line framing to WebSocket text frames on a private Unix socket.
export function listenArgs(argv,path){
  const at=argv.indexOf('app-server');
  if(at<0||argv[at+1]&&!argv[at+1].startsWith('-')||
    argv.some(s=>/^(--listen|--startup-|--ws-|--help$|--version$|-h$|-V$)/.test(s)))return;
  return [...argv.filter(s=>s!=='--stdio'),'--listen','unix://'+path];
}
function open(path,bin){
  const {transport,dispose}=socketTransport(path,[bin]);
  const ws=new WebSocket('ws://localhost/',{createConnection:transport,
    handshakeTimeout:2500,perMessageDeflate:false,followRedirects:false,maxPayload:128*1024*1024});
  ws.on('error',()=>{});ws.once('close',dispose);
  return ws;
}
export async function relay(bin,argv){
  const direct=async()=>{
    const child=spawn(bin,argv,{windowsHide:true,stdio:'inherit'});
    const [code]=await once(child,'exit');return code??1;
  };
  if(!listenArgs(argv,''))return direct();
  let ep;
  try{ep=uniqueEndpoint();}catch{return direct();}
  const child=spawn(bin,listenArgs(argv,ep.path),{windowsHide:true,stdio:['ignore','ignore','inherit']});
  let exited=false,closing=false,ws,connected=false;
  const exit=new Promise(ok=>{
    child.once('error',()=>{exited=true;ok(1);});
    child.once('exit',code=>{exited=true;ok(code??1);});
  });
  async function close(){
    if(closing)return;
    closing=true;
    process.stdin.pause();ws?.terminate();
    if(!exited){
      child.kill('SIGTERM');
      const timer=setTimeout(()=>{if(!exited)child.kill('SIGKILL');},4000);timer.unref();
      await exit;clearTimeout(timer);
    }
    try{rmdirSync(ep.dir);}catch{} // only empty, uniquely allocated directories
  }
  const interrupted=()=>void close();
  process.once('SIGTERM',interrupted);process.once('SIGINT',interrupted);process.once('SIGHUP',interrupted);
  try{
    const deadline=Date.now()+10000;
    while(Date.now()<deadline&&!exited&&!closing){
      const path=checkedSocket(ep.path);
      if(path){
        ws=open(path,bin);
        try{await once(ws,'open');break;}catch{ws.terminate();ws=null;}
      }
      await delay(45);
    }
    if(!ws||ws.readyState!==WebSocket.OPEN||closing)throw Error('startup');
    announce(ep);
    ws.once('close',interrupted);ws.once('error',interrupted);
    process.stdout.once('error',interrupted);process.stdin.once('error',interrupted);
    ws.on('message',(bytes,binary)=>{
      if(binary||closing)return;
      if(!process.stdout.write(Buffer.concat([bytes,Buffer.from('\n')]))){
        ws.pause();process.stdout.once('drain',()=>{if(!closing)ws.resume();});
      }
    });
    connected=true;
    const pump=async()=>{
      let line='';
      process.stdin.setEncoding('utf8');
      for await(const part of process.stdin){
        if(closing)break;
        line+=part;
        let end;
        while((end=line.indexOf('\n'))!==-1){
          const frame=line.slice(0,end).trimEnd();line=line.slice(end+1);
          if(frame)await new Promise((ok,no)=>ws.send(frame,e=>e?no(e):ok()));
        }
        if(line.length>128*1024*1024)throw Error('frame');
      }
    };
    await Promise.race([pump(),exit]);
  }catch{
    if(!connected&&!closing){
      await close();
      console.error('Codex LAN: private socket unavailable. Starting standard desktop transport.');
      return direct();
    }
    return 1;
  }finally{await close();}
  return 0;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  relay(process.argv[2],process.argv.slice(3)).then(code=>process.exit(code),()=>process.exit(1));
}
