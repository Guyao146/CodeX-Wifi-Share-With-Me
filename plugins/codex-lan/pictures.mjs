import {randomBytes,createHmac} from 'node:crypto';
import {isAbsolute,resolve,relative,parse,basename,dirname,join,sep} from 'node:path';
import {homedir,tmpdir} from 'node:os';
import {constants} from 'node:fs';
import {realpath,open,lstat} from 'node:fs/promises';
import host from './host.cjs';

const max=12*1024*1024,chunk=192*1024;
const extension=/\.(png|jpe?g|webp|gif)$/i;
const invalid=()=>host.problem('PICTURE');
const clean=s=>String(s||'').replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g,' ').trim().slice(0,80);
const localPath=s=>typeof s==='string'&&s.length<4096&&!/^(?:[\\/]{2}|[a-z]+:\/\/)/i.test(s)&&!s.replace(/^[a-z]:[\\/]/i,'').includes(':')&&!/[\0\r\n]/.test(s);
function below(dir,file){
  const s=relative(dir,file);
  return !!s&&!isAbsolute(s)&&!s.split(sep).some(p=>p.startsWith('.'));
}
async function fileImage(src){
  const {file,cwd,kind,id}=src;
  if(!localPath(file)||!extension.test(file)||file.split(/[\\/]/).includes('..'))invalid();
  if(!isAbsolute(file)&&(!localPath(cwd)||!isAbsolute(cwd)))invalid();
  const path=isAbsolute(file)?resolve(file):resolve(cwd,file);
  const home=homedir();
  const project=localPath(cwd)&&isAbsolute(cwd)&&resolve(cwd)!==parse(cwd).root&&resolve(cwd)!==resolve(home);
  const roots=[];
  if(project)roots.push(resolve(cwd));
  if(kind==='upload'){
    roots.push(home);
    if(/^codex-clipboard-[a-f0-9-]{8,}\.(png|jpg|jpeg|webp|gif)$/i.test(basename(path))&&dirname(path)===resolve(tmpdir()))roots.push(resolve(tmpdir()));
  }
  if(kind==='generated'||kind==='reply')roots.push(join(process.env.CODEX_HOME||join(home,'.codex'),'generated_images',id));
  const root=roots.find(r=>below(r,path));
  if(!root)invalid();
  const rootReal=await realpath(root);
  if(relative(rootReal,root)!==''||rootReal===parse(rootReal).root)invalid();
  const rel=relative(root,path);
  // Only regular files within the selected root, never follow attachments
  // through symlinks, mount redirects or alternate data streams.
  let target=rootReal;
  for(const part of rel.split(sep)){
    target=join(target,part);
    if((await lstat(target)).isSymbolicLink())invalid();
  }
  if(relative(target,await realpath(target))!=='')invalid();
  const stat=await lstat(target);
  if(!stat.isFile()||stat.nlink!==1||stat.size>max||stat.size<8)invalid();
  const f=await open(target,constants.O_RDONLY|(constants.O_NOFOLLOW||0)|(constants.O_NONBLOCK||0));
  try{
    const info=await f.stat();
    if(!info.isFile()||info.dev!==stat.dev||info.ino!==stat.ino||info.size!==stat.size)invalid();
    const data=Buffer.alloc(info.size);
    let pos=0;
    while(pos<info.size){
      const {bytesRead}=await f.read(data,pos,info.size-pos,pos);
      if(!bytesRead)invalid();
      pos+=bytesRead;
    }
    return data;
  }finally{await f.close();}
}
function decode(value){
  if(typeof value!=='string'||value.length>max*4/3+128)invalid();
  const body=value.replace(/^data:image\/(?:png|jpe?g|gif|webp);base64,/i,'');
  if(!body||body.length>max*4/3||!/^[a-z0-9+/]+={0,2}$/i.test(body))invalid();
  return Buffer.from(body,'base64');
}
function mediaType(b){
  if(!b||b.length>max||b.length<12)invalid();
  if(b.subarray(0,8).toString('hex')==='89504e470d0a1a0a')return 'image/png';
  if(b[0]===255&&b[1]===216&&b[2]===255)return 'image/jpeg';
  if(['GIF89a','GIF87a'].includes(b.toString('ascii',0,6)))return 'image/gif';
  if(b.toString('ascii',0,4)==='RIFF'&&b.toString('ascii',8,12)==='WEBP')return 'image/webp';
  invalid();
}
async function load(rpc,src){
  if(src.inline)return decode(src.inline);
  if(src.lookup){
    try{
      const r=await rpc('thread/images/read',src.lookup);
      if(r.url?.startsWith('data:')||r.result)return decode(r.result||r.url);
    }catch{ /* Some releases only persist the generated file. */ }
  }
  if(src.file)return fileImage(src);
  invalid();
}

// This parser runs only on structured items returned by the host. The
// networking API accepts a short opaque reference, never a filename or URL.
export function extract(item,turnId,register){
  const images=[];
  const put=(kind,alt,src)=>{
    if(images.length>=12)return;
    const caption=clean(alt)||({upload:'上传的图片',generated:'生成的图片',reply:'回复图片'})[kind];
    const key=register?.({kind,...src});
    images.push({kind,alt:caption,key:key||''});
  };
  const lookup=(source,index)=>({turnId,itemId:item.id,index,
    ...(typeof source.imageRef?.sourceKey==='string'?{sourceKey:source.imageRef.sourceKey}:{})});
  let text='';
  if(item.type==='userMessage'){
    for(const [index,x] of (item.content||[]).entries()){
      if(x.type==='image')put('upload','',{lookup:lookup(x,index),...(x.url?.startsWith('data:')?{inline:x.url}:{})});
      if(x.type==='localImage')put('upload','',{file:x.path});
    }
  }else if(item.type==='imageGeneration'&&item.status!=='failed'&&!item.failure&&item.status!=='inProgress'){
    put('generated','',{lookup:lookup(item,0),file:item.savedPath,...(item.result?{inline:item.result}:{})});
  }else if(item.type==='agentMessage'&&item.phase!=='commentary'){
    text=(item.text||'').split(/(\x60\x60\x60[\s\S]*?(?:\x60\x60\x60|$)|\x60[^\x60\n]*\x60)/g).map((part,i)=>i%2?part:
      part.replace(/!\[([^\]\n]{0,160})\]\((?:<([^>\n]+)>|([^)\n]+))\)/g,(all,alt,a,b)=>{
        let file=(a||b).trim().replace(/\s+"[^"]*"$/,'');
        try{file=decodeURIComponent(file);}catch{return all;}
        if(!localPath(file)||!extension.test(file))return all;
        put('reply',alt,{file});
        return '';
      })).join('').trim();
  }
  return {images,text};
}

export function pictureStore(){
  const seed=randomBytes(32),refs=new Map(),cache=new Map();
  let held=0,buffered=0;
  function discard(key){
    const entry=refs.get(key),hit=cache.get(key);
    held-=entry?.src.inline?.length||0;buffered-=hit?.bytes.length||0;
    refs.delete(key);cache.delete(key);
  }
  function sweep(){
    const now=Date.now();
    for(const [key,row] of refs)if(row.until<now)discard(key);
    for(const [key,hit] of cache)if(hit.until<now){buffered-=hit.bytes.length;cache.delete(key);}
  }
  function issue(peer,id,cwd){
    sweep();let count=0;
    return desc=>{
      if(++count>64||desc.inline?.length>max*4/3+128)return '';
      const src={...desc,id,cwd};
      if(src.lookup)src.lookup.threadId=id;
      const key=createHmac('sha256',seed).update(JSON.stringify([peer,src])).digest('hex').slice(0,40);
      if(!refs.has(key)){
        held+=src.inline?.length||0;
        refs.set(key,{peer,id,src,until:Date.now()+900000});
      }else refs.get(key).until=Date.now()+900000;
      while(refs.size>1024||held>36*1024*1024)discard(refs.keys().next().value);
      return key;
    };
  }
  async function get(rpc,peer,{id,key,offset}){
    sweep();
    const row=refs.get(key),pos=Number(offset);
    if(!row||row.id!==id||row.peer!==peer||!Number.isSafeInteger(pos)||pos<0||pos%chunk||pos>=max)invalid();
    let hit=cache.get(key);
    if(!hit){
      if(pos!==0)invalid();
      try{
        const bytes=await load(rpc,row.src);
        hit={bytes,mime:mediaType(bytes),until:Date.now()+60000};
      }catch{invalid();}
      if(cache.has(key))buffered-=cache.get(key).bytes.length;
      cache.set(key,hit);buffered+=hit.bytes.length;
      while(buffered>max*3){
        const first=cache.keys().next().value;
        buffered-=cache.get(first).bytes.length;cache.delete(first);
      }
    }
    if(pos>=hit.bytes.length)invalid();
    const b=hit.bytes.subarray(pos,pos+chunk);
    return {mime:hit.mime,total:hit.bytes.length,data:b.toString('base64'),next:pos+b.length<hit.bytes.length?String(pos+b.length):''};
  }
  return {issue,get,sweep};
}
