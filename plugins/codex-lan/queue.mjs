import host from './host.cjs';
const {problem}=host;
const transient=new Set(['BUSY','WRITER','INCOMPLETE','SHARED']);
const pendingLimit=96*1024*1024;
export function outbox({execute,blocked,authorize,describe,delay=3000}){
  const threads=new Map(),done=new Map();
  let bytes=0,total=0;
  function find(requestId){
    for(const t of threads.values()){
      const it=t.items.find(x=>x.args.requestId===requestId);
      if(it)return it;
    }
  }
  function forget(){
    for(const [rid,r] of done)if(Date.now()-r.at>3600000)done.delete(rid);
  }
  function remove(t,it,sent=false){
    const n=t.items.indexOf(it);
    if(n<0)return;
    t.items.splice(n,1);total--;bytes-=it.size;
    const {requestId,id}=it.args;
    done.set(requestId,{at:Date.now(),id,owner:it.owner,sent});
    if(!t.items.length){
      clearTimeout(t.timer);threads.delete(id);
    }
  }
  function schedule(t,ms){
    if(!t?.items.length||t.timer||t.working||t.items[0].error)return;
    t.timer=setTimeout(()=>{t.timer=null;void pump(t);},ms);t.timer.unref();
  }
  async function pump(t){
    const it=t.items[0];
    if(t.working||!it||it.error)return;
    if(blocked(it.args.id)){schedule(t,delay);return;}
    t.working=true;
    try{
      await authorize(it.peer);
      if(it.cancelled)return;
      await execute(it);
      remove(t,it,true);
    }catch(e){
      if(it.cancelled)return;
      if(!it.committing&&transient.has(e.code))it.reason=e.code;
      else it.error=describe(e);
    }finally{
      t.working=false;
      schedule(t,delay);
    }
  }
  function list(id,owner){
    const t=threads.get(id);
    const items=[];
    for(const [n,it] of (t?.items||[]).entries()){
      if(it.owner!==owner)continue;
      items.push({requestId:it.args.requestId,position:n+1,text:it.args.text.slice(0,140),
        files:it.args.fileCount||'',model:it.args.model||'',effort:it.args.effort||'',
        state:it.error?'failed':it.committing?'sending':'waiting',reason:it.error||it.reason||''});
    }
    return {items,total:t?.items.length||0};
  }
  function add(args,peer,owner,take){
    forget();
    const {id,requestId}=args;
    const prev=find(requestId),seen=done.get(requestId);
    if(prev||seen){
      if(prev?prev.owner!==owner||prev.args.id!==id:seen.owner!==owner||seen.id!==id)problem('REQUEST');
      if(seen&&!seen.sent)problem('GONE');
      return {queued:!!prev,accepted:!!seen,...list(id,owner)};
    }
    const t=threads.get(id)||{items:[],working:false};
    if(t.items.length>=12||total>=64)problem('QUEUE_FULL');
    const files=take(),size=files.reduce((v,f)=>v+f.bytes.length,0);
    if(bytes+size>pendingLimit)problem('QUEUE_FULL');
    t.items.push({args,files,peer,owner,size});total++;bytes+=size;
    threads.set(id,t);schedule(t,100);
    return {queued:true,...list(id,owner)};
  }
  function cancel(id,owner,requestId){
    const t=threads.get(id),it=t?.items.find(x=>x.owner===owner&&x.args.requestId===requestId);
    if(!it)problem('GONE');
    if(it.committing&&!it.error)problem('QUEUE_STARTED');
    it.cancelled=true;remove(t,it);schedule(t,100);
    return list(id,owner);
  }
  function revoke(allowed){
    for(const t of threads.values()){
      for(const it of [...t.items])if(!allowed(it.peer)&&(!it.committing||it.error)){
        it.cancelled=true;remove(t,it);
      }
      schedule(t,100);
    }
  }
  return {list,add,cancel,revoke,has:id=>threads.has(id),reserved:rid=>{forget();return !!find(rid)||done.has(rid);},
    wake(id){const t=threads.get(id);if(t){clearTimeout(t.timer);t.timer=null;schedule(t,350);}},
    get size(){return total;}};
}
