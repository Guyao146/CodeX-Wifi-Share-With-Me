import host from './host.cjs';
const states=new Set(['running','done','attention','failed','stopped','unknown']);
const terminal=new Set(['done','failed','stopped','attention']);
const nowSeconds=()=>Math.floor(Date.now()/1000);
const epoch=x=>Number.isSafeInteger(x)&&x>=0?x:0;
const activeFlags=new Set(['waitingOnApproval','waitingOnUserInput']);

// A separate app-server may report an open desktop turn as interrupted.
// When evidence of activity is old, show uncertainty instead of declaring failure.
export function classify(meta,turn,now=nowSeconds()){
  if(meta.status?.type==='systemError')return 'failed';
  if(meta.status?.type==='active'){
    return meta.status.activeFlags?.some(f=>activeFlags.has(f))?'attention':'running';
  }
  if(!turn)return 'unknown';
  if(turn.status==='failed'||turn.error&&turn.status!=='interrupted')return 'failed';
  if(turn.status==='completed')return 'done';
  if(turn.status==='inProgress')return 'running';
  if(turn.status==='interrupted'){
    if(turn.completedAt!=null)return 'stopped';
    const updated=Math.max(epoch(meta.time),epoch(turn.startedAt));
    if(updated&&now-updated<600)return 'running';
  }
  return 'unknown';
}
export function signal(id,state,turn,at){
  return {id,state,turn:host.uuid.test(turn)?turn:'',at:epoch(at)};
}
export function jobSignal(id,job){
  const state=job.attention||job.error==='APPROVAL'?'attention':
    job.running?'running':job.error?'failed':job.stopped?'stopped':'done';
  return signal(id,state,job.turnId,job.timestamp);
}

// Avoid reading bodies or starting a second CLI for every sidebar row.
export function signalReader(driver,account,jobs){
  const cache=new Map();
  async function read(rpc,meta,now){
    const job=jobs.get(meta.id);
    if(job?.turnId&&job.running)return jobSignal(meta.id,job);
    const cached=cache.get(meta.id);
    if(cached&&cached.time===meta.time&&meta.status?.type!=='active'&&
       meta.status?.type!=='systemError'&&now<cached.until&&!job?.turnId)return cached.row;
    let turn;
    try{
      const page=await rpc('thread/turns/list',{threadId:meta.id,limit:1,sortDirection:'desc',itemsView:'notLoaded',deferImages:true});
      turn=page.data[0];
    }catch{
      return job?.turnId?jobSignal(meta.id,job):signal(meta.id,'unknown','',0);
    }
    const current=jobs.get(meta.id);
    if(current?.turnId&&(current.running||!turn||current.turnId===turn.id)){
      cache.delete(meta.id);return jobSignal(meta.id,current);
    }
    const state=classify(meta,turn,now);
    const row=signal(meta.id,state,turn?.id,turn?.completedAt||turn?.startedAt||meta.time);
    const ttl=state==='running'||state==='attention'?2:state==='unknown'?25:now-meta.time<60?8:240;
    cache.set(meta.id,{row,time:meta.time,until:now+ttl});
    if(cache.size>12000)cache.delete(cache.keys().next().value);
    return row;
  }
  return async(rpc,items)=>{
    const now=nowSeconds(),rows=[];
    for(let i=0;i<items.length;i+=4){
      rows.push(...await Promise.all(items.slice(i,i+4).map(t=>read(rpc,t,now))));
    }
    if(driver.identity&&await driver.identity(rpc,account)!==account)host.problem('MISMATCH');
    return rows;
  };
}

export function cleanSignal(row){
  if(!row||typeof row.id!=='string'||!host.uuid.test(row.id)||!states.has(row.state))return;
  return signal(row.id,row.state,typeof row.turn==='string'?row.turn:'',row.at);
}

// One instance per authenticated connection in the local service, shared by
// all its windows. The first observation of past work is always silent.
export function observer(emit){
  const known=new Map(),delivered=new Set();
  let baseline=null;
  function update(input,clock,source='poll'){
    const row=cleanSignal(input);
    if(!row)return;
    const prev=known.get(row.id);
    if(prev&&prev.clock>clock)return;
    const same=prev?.turn&&prev.turn===row.turn;
    if(prev?.turn&&row.turn&&prev.turn!==row.turn&&row.at<prev.at)return;
    if(same&&terminal.has(prev.state)&&prev.state!=='attention'&&['running','attention'].includes(row.state))return;
    if(prev&&prev.state!=='unknown'&&row.state==='unknown'&&!row.at)return;
    const started=source==='local'||same&&prev.started||['running','attention'].includes(row.state);
    known.set(row.id,{...row,clock,started});
    if(!terminal.has(row.state)||!row.turn)return;
    // A request for input can be resolved and followed by a final result.
    const key=row.id+'/'+row.turn+(row.state==='attention'?'/attention':'/result');
    if(delivered.has(key))return;
    delivered.add(key);
    if(delivered.size>1600)delivered.delete(delivered.values().next().value);
    const justFinished=baseline!==null&&row.at>baseline&&(!prev||!same);
    if((same&&prev.started)||(prev&&prev.state==='running'&&!prev.turn)||justFinished||source==='local'){
      emit(row);
    }
  }
  return {
    batch(rows,asOf,clock=Date.now()){
      if(!Array.isArray(rows)||rows.length>202||!Number.isSafeInteger(asOf))return;
      for(const row of rows)update(row,clock);
      baseline=Math.max(baseline||0,asOf-1);
      for(const [id,v] of known)if(clock-v.clock>60000)known.delete(id);
    },
    record(row){update(row,Date.now(),'local');},
    snapshot(){return [...known.values()].map(({id,state,turn,at})=>({id,state,turn,at}));}
  };
}
