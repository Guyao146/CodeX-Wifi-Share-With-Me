import {outbox} from './queue.mjs';
import {uploads,storeFiles} from './files.mjs';
import {withExisting,withNewThread,isLoaded} from './shared.mjs';
import host from './host.cjs';
import {createHash,randomBytes} from 'node:crypto';
import {pictureStore,extract} from './pictures.mjs';
import {setTimeout as delay} from 'node:timers/promises';
import {entry,timeline,track} from './activity.mjs';
import {signalReader,classify,jobSignal,signal} from './signals.mjs';
const {problem,uuid}=host;
export const errors={
  MANAGE:'无法验证设备记录，请在设备管理中刷新名单后重试。',
  GROUP_SCOPE:'当前登录方式不支持此设备组。仅使用服务商的电脑请选择跨账号组。',
  GROUP_CHANGED:'这个组的状态已更新。请核对最新名单后重新选择操作。',
  GROUP_PAIR:'已有配对正在进行。请先完成或取消配对，再管理设备。',
  GROUP_BUSY:'本机还有运行中的任务或待发消息，请处理完毕后再切换设备组。',
  GROUP_DISK:'本机配置在服务启动后发生了变化。请先保存草稿并重启局域网会话服务。',
  GROUP_WRITE:'未能读写本机设备组配置，请检查用户目录权限、文件占用和磁盘空间。',
  GROUP_IDENTITY:'本机未能生成或校验设备身份，请检查计算机名和 Node.js 版本。',
  MEMBER_LIMIT:'此组已达到 64 条身份记录上限，请新建组后重新邀请。',
  BLOCKED:'本机已拉黑该设备。若需恢复，请先在设备管理中解除拉黑。',
  PAIR_IP:'请输入邀请端显示的同一局域网 IPv4 地址，不含端口。',
  PAIR_LIMIT:'本次直连尝试已达上限，请检查邀请端地址后重新查找。',
  PAIR:'配对已失效或与现有设备组冲突，请核对设备组设置后重试。',
  QUEUE_VERSION:'请先将两端的局域网会话升级到 3.5。',
  QUEUE_FULL:'队列已满。每条会话最多等候 12 条，所有队列附件合计最多 96 MiB。',
  QUEUE_STARTED:'该消息已经开始发送，请查看会话进度。',
  QUEUE_PENDING:'会话已有待发消息，请按顺序加入队列。',
  SHARED:'共享会话已断开。为避免切换执行进程，消息未发送，请刷新会话。',
  FILE:'附件不完整、已过期或校验失败，未发送。请重试。',
  FILE_VERSION:'对方设备需要升级至 3.4 才能接收附件。',
  FILE_NAME:'请缩短文件名，去掉路径、特殊字符或开头的点后重试。',
  FILE_LIMIT:'单个附件最大 25 MiB，每次最多 10 个、合计 50 MiB。暂存区空间不足时请稍后重试。',
  FILE_SAVE:'附件保存失败，请检查原电脑用户目录的空间和写入权限。',
  PICTURE:'图片已过期、不可读或超出范围，请刷新会话或在原电脑查看。',
  KEY:'未找到有效设备组文件。请检查文件是否为 32 字节，Linux 和 macOS 文件权限应为 600。',
  KEYPATH:'请将设备组文件保存在仓库外的私人目录中。',
  OIDC:'OpenAI 登录未通过或已过期，请核对注册的客户端和本机账号，重新登录。',
  DEPS:'使用可选 OpenAI 登录前，请在源码目录执行 npm ci --ignore-scripts。',
  LOGIN:'请先登录 ChatGPT 并选择工作区。仅使用 API Key 或自定义接口的新设备请用 --provider 安装。',
  PROVIDER:'服务商模式需要已配置的 API Key 或本地自定义接口，且没有活动 ChatGPT 登录。请核对安装方式和服务商。',
  CLI:'无法启动 Codex CLI，请在终端运行 codex --version 检查。',
  VERSION:'当前 Codex 版本缺少所需接口，请升级 Codex CLI 或桌面版。',
  ROLLOUT:'原电脑暂时找不到这条会话的保存记录，请在原电脑打开会话后刷新。',
  RESUME:'原电脑未能恢复该会话，尚未发送。请检查项目和会话是否可用。',
  WRITER:'消息未发送。原电脑的桌面程序保留了会话写入权，即使上一轮已完成也可能继续占用。请使用共享入口重新打开原会话，或在原程序退出后重试。',
  FORK:'原电脑未能创建分支。消息尚未发送，请等原会话解除占用后再试。',
  CREATE:'原电脑未能新建会话，请检查工作目录和可用模型。',
  POLICY:'原电脑的权限配置不允许该操作，请在原电脑检查工作区权限。',
  TURN_PARAMS:'原电脑拒绝了本轮的参数，请检查模型与思考强度设置。',
  TURN:'原电脑未能启动本轮任务，请在原电脑核对会话状态。',
  INTERRUPT:'停止请求未成功，请查看原电脑的任务状态。',
  LIST:'暂时无法列出原电脑的会话，请稍后刷新。',
  HISTORY:'暂时无法读取已保存的历史消息，请稍后重试。',
  TIMEOUT:'读取超时。若刚发送了消息，请先查看原会话，避免重复发送。',
  MISMATCH:'账号或工作区发生变化，已断开连接。',
  NETWORK:'未找到可用的局域网 IPv4 网络，请检查 Wi-Fi 或网线。',
  PORT:'局域网连接端口 46883 已被占用。',
  UDP:'UDP 46882 自动发现不可用。可在查找邀请时输入对方的局域网 IP 直连。',
  OFFLINE:'原电脑已离线，或账号发生切换。请等待重新连接。',
  HOST:'无法读取原电脑上的会话，请检查原电脑的 Codex 状态。',
  MODEL:'宿主机当前不支持所选模型或思考强度，请刷新后重新选择。',
  UPGRADE:'对方设备需要升级至 3.1 才能使用此功能。',
  WINDOW:'独立窗口打开失败。请从系统应用菜单打开「局域网会话」。',
  NOTIFY:'系统暂时无法接收通知，请检查本机桌面会话和通知权限。',
  PREFS:'保存通知设置失败，请检查本机用户目录的写入权限。',
  GONE:'这条会话已归档或不可用。',BUSY:'会话仍在运行，请等当前任务结束后再发送。',
  CWD:'原项目目录已移动或不可访问。',REQUEST:'请求无效，请重新选择会话。',
  APPROVAL:'任务需要权限确认，插件未代为批准。请在原电脑查看。',
  INCOMPLETE:'正在跟随原窗口 · 等待本轮结束后即可发送',
  SEND:'发送未完成。请先在原电脑查看会话，再决定是否重试。',
  LOCAL:'本机服务没有响应。请在安装包目录运行 node lan.mjs doctor。',
  STOP:'局域网会话服务已停止。', LIMIT:'当前连接较多，请稍后再试。'
};
export function message(e){return Object.hasOwn(errors,e?.code)?errors[e.code]:errors.HOST;}
export async function history(rpc,id,cursor,liveTurn,meta={},register,echo='',shared=false) {
  const {data,nextCursor}=await rpc('thread/turns/list',{threadId:id,limit:8,sortDirection:'desc',itemsView:'full',deferImages:true,cursor});
  const rows=[];let promptSeen=false;
  for(const t of data.slice().reverse()){
    const activity=[];
    function flush(){
      if(!activity.length)return;
      rows.push({role:'activity',entries:timeline(activity)});
      activity.length=0;
    }
    for(const item of t.items||[]){
      if(liveTurn&&t.id===liveTurn&&item.type!=='userMessage')continue;
      const record=entry(item);
      if(record){
        activity.push(record);
        if(item.type==='imageGeneration'){
          const {images}=extract(item,t.id,register);
          if(images.length){flush();rows.push({role:'assistant',text:'',images});}
        }
        continue;
      }
      let text='',role;
      const media=extract(item,t.id,register);
      if(item.type==='userMessage'){
        role='user';text=(item.content||[]).filter(a=>a.type==='text').map(a=>a.text).join('\n');
      }else if(item.type==='agentMessage'&&item.phase!=='commentary'&&item.text){
        role='assistant';text=media.text;
      }
      if(/^\s*<(?:environment_context|permissions instructions|app-context|user_instructions|send_user_message_question_reply)>/.test(text))text='';
      if(!role||(!text&&!media.images.length))continue;
      if(liveTurn&&t.id===liveTurn&&role==='user')promptSeen=true;
      flush();
      rows.push({role,text:text.length>14000?text.slice(0,14000)+'\n…':text,...(media.images.length?{images:media.images}:{})});
    }
    flush();
  }
  if(liveTurn&&echo&&!promptSeen)rows.push({role:'user',text:echo});
  const last=data[0];
  // A second app-server can label a still-open desktop turn as interrupted.
  const unfinished=last?.status==='interrupted'&&last.completedAt==null;
  let budget=210000;
  const result=[];
  for(const row of rows.reverse()){
    if((budget-=JSON.stringify(row).length)<0||result.length>=128){
      result.unshift({role:'assistant',text:'这一页的部分文字过长，请在原电脑查看完整内容。'});break;
    }
    result.unshift(row);
  }
  const running=last?.status==='inProgress';
  const writerBusy=!shared&&!cursor&&!liveTurn&&!running&&!unfinished&&host.hasWriter(id);
  const revision=createHash('sha256').update(JSON.stringify([last?.id,result,running,unfinished,writerBusy,shared],(k,v)=>k==='key'?undefined:v)).digest('hex');
  const lamp=signal(id,classify(meta,last),last?.id,last?.completedAt||last?.startedAt);
  return {messages:result,running,unfinished,writerBusy,shared,next:nextCursor||null,revision,lamp};
}
export async function models(rpc){
  const result=[],seen=new Set();
  let cursor;
  do{
    if(seen.has(cursor))problem('MODEL');
    seen.add(cursor);
    const page=await rpc('model/list',{limit:100,includeHidden:false,cursor});
    for(const m of page.data){
      if(m.hidden||typeof m.model!=='string'||!m.model||result.some(x=>x.id===m.model))continue;
      const efforts=(m.supportedReasoningEfforts||[]).map(x=>x.reasoningEffort).filter(v=>typeof v==='string'&&v);
      result.push({id:m.model,name:m.displayName||m.model,efforts,defaultEffort:m.defaultReasoningEffort||'',preferred:!!m.isDefault});
    }
    cursor=page.nextCursor;
  }while(cursor);
  return result;
}
export function conversations(account,driver=host,options={}) {
  const jobs=new Map(),timestamps=new Map();
  const files=uploads(),pictures=pictureStore(),recent=new Map();
  function hosted(){
    pictures.sweep();
    return [...recent].map(([id,at])=>{
      const job=jobs.get(id);
      return {id,at,running:!!job?.running,...(job?.turnId?{state:jobSignal(id,job).state}:{})};
    }).reverse();
  }
  function liveState(id,job,peer){
    const images=job.generated.flatMap(item=>extract(item,job.turnId,pictures.issue(peer,id,job.cwd)).images);
    return {running:job.running,lamp:jobSignal(id,job),partial:job.answer,activity:job.activity.snapshot(),images,step:job.step,rev:String(job.rev),error:job.error?message({code:job.error}):null};
  }
  async function waitForChange(job,rev){
    if(job.running&&String(job.rev)===rev)await new Promise(ok=>{
      const wake=()=>{clearTimeout(t);job.waiters.delete(wake);ok();};
      const t=setTimeout(wake,2200);job.waiters.add(wake);
    });
  }
  const readStates=signalReader(driver,account,jobs);
  let sampling,lastTitles,titleRevision=0;
  const now=()=>Math.floor(Date.now()/1000);
  async function snapshot(rpc,after,onlySignals){
    const asOf=now();
    const result=await driver.collect(rpc,'list',account,undefined,after,true);
    const rows=await readStates(rpc,result.items);
    if(onlySignals){
      // Renames need not advance updatedAt. Keep the digest on the host and
      // send only a change counter to the background observer.
      const labels=result.items.map(t=>[t.id,t.title]).sort(([a],[b])=>a.localeCompare(b));
      const digest=createHash('sha256').update(JSON.stringify(labels)).digest('hex');
      if(lastTitles!==digest){lastTitles=digest;titleRevision++;}
      for(const [id,job] of jobs)if(job.running&&job.turnId&&uuid.test(id)&&!rows.some(r=>r.id===id))rows.push(jobSignal(id,job));
      return {rows,asOf,titleRevision};
    }
    return {items:result.items.map(({status,...t},i)=>({...t,state:rows[i].state})),next:result.next};
  }
  let count=0;
  const queue=outbox({
    execute:it=>execute(it.args,it.peer,false,false,it),
    authorize:options.authorize||(()=>{}),describe:message,delay:options.queueDelay,
    blocked:id=>jobs.get(id)?.running||[...jobs.values()].filter(j=>j.running).length>=2
  });
  function validate({id,text,requestId,model='',effort='',baseId='',fileCount,requireShared},peer,create,branch=false){
    if(typeof text!=='string'||(!text.trim()&&!fileCount)||text.length>8000||typeof requestId!=='string'||!/^[0-9a-f]{32}$/.test(requestId))problem('REQUEST');
    if(typeof model!=='string'||typeof effort!=='string'||(effort&&!model)||model.length>200||effort.length>60)problem('MODEL');
    if(create&&baseId!==''&&!uuid.test(baseId))problem('REQUEST');
    if(branch&&(!create||typeof baseId!=='string'||!uuid.test(baseId)))problem('REQUEST');
  }
  async function execute(params,peer,create,branch=false,queued=null){
    validate(params,peer,create,branch);
    let {id,text,requestId,model='',effort='',baseId='',fileCount,requireShared}=params;
    if(!queued&&(queue.reserved(requestId)||!create&&queue.has(id)))problem('QUEUE_PENDING');
    const prev=timestamps.get(requestId);
    if(prev){
      if(prev.peer!==peer||prev.create!==create||prev.branch!==branch||prev.baseId!==baseId||(!create&&prev.id!==id))problem('REQUEST');
      return {accepted:true,id:prev.id,lamp:prev.lamp,...(prev.shared?{shared:true}:{})};
    }
    if(create)id='new:'+requestId;
    if(jobs.get(id)?.running||[...jobs.values()].some(x=>x.running&&x.requestId===requestId)||[...jobs.values()].filter(x=>x.running).length>=2)problem('BUSY');
    const attachments=queued?queued.files.slice():files.take(peer,requestId,branch?'fork:'+baseId:create?'create:'+baseId:'send:'+id,fileCount);
    const job={running:true,answer:'',prompt:text.trim(),streams:new Map(),generated:[],error:null,peer,requestId,waiters:new Set(),rev:0,step:'准备中',activity:track()};
    function change(){job.rev++;for(const wake of job.waiters)wake();job.waiters.clear();}
    jobs.set(id,job);
    let resolve,decline,finish,started=false,timer,blocked=false;
    const accepted=new Promise((ok,no)=>{resolve=ok;decline=no;});
    const completion=new Promise(ok=>finish=ok);
    const earlyEvents=[];
    let submitting=false;
    function note(event){
      const p=event.params;
      if(event.method==='disconnected')return finish('SEND');
      if(p?.threadId!==id)return;
      if(job.shared&&!job.turnId){
        if(submitting&&earlyEvents.length<512)earlyEvents.push(event);
        return;
      }
      if(job.turnId&&p.turnId&&p.turnId!==job.turnId)return;
      if(event.id!=null){blocked=true;job.attention=true;job.step='需要原电脑确认';change();return;}
      if(event.method==='item/started'){
        job.activity.observe(p,true);
        const steps={commandExecution:'正在运行命令',fileChange:'正在编辑文件',webSearch:'正在搜索',mcpToolCall:'正在调用工具',agentMessage:'正在回复',reasoning:'正在思考'};
        job.step=steps[p.item?.type]||'处理中';change();
      }
      if(event.method==='item/agentMessage/delta'&&p.delta){
        if(job.item!==p.itemId){job.answer='';job.item=p.itemId;}
        job.answer=(job.answer+p.delta).slice(-14000);job.step='正在回复';change();
      }
      if(event.method==='item/completed'){
        if(p.item?.type==='imageGeneration'&&p.item.status!=='failed'&&job.generated.length<4){
          const {type,id:itemId,status,savedPath}=p.item;
          job.generated.push({type,id:itemId,status,savedPath});
        }
        const recorded=job.activity.observe(p,false);
        if(p.item?.type==='agentMessage'){
          job.answer=p.item.phase==='commentary'?'':(p.item.text||'').slice(-14000);
          if(p.item.phase==='commentary')job.step='处理中';
          change();
        }else if(recorded){job.step='处理中';change();}
      }
      if(event.method==='turn/completed'&&(!job.turnId||p.turn.id===job.turnId)){
        job.stopped=p.turn.status==='interrupted';
        finish(blocked&&!job.shared?'APPROVAL':['completed','interrupted'].includes(p.turn.status)?null:'SEND');
      }
    }
    const run=create?(fn,notify)=>withNewThread(driver,account,fn,notify)
      :(fn,notify)=>withExisting(driver,id,account,fn,notify,requireShared==='yes');
    run(async (rpc,shared=false)=>{
      job.shared=shared;
      if(await driver.identity(rpc,account)!==account)problem('MISMATCH');
      if(model){
        const found=(await models(rpc)).find(x=>x.id===model);
        if(!found||effort&&!found.efforts.includes(effort))problem('MODEL');
      }
      const policy={approvalPolicy:'on-request',sandbox:'workspace-write'};
      let session;
      if(create){
        const ref=baseId?await driver.collect(rpc,'workspace',account,baseId):null;
        if(await driver.identity(rpc,account)!==account)problem('MISMATCH');
        const cwd=ref?.cwd||driver.newDirectory();
        options.checkPeer?.(peer);
        if(branch){
          if(ref?.id!==baseId||ref.status?.type==='active'||jobs.get(baseId)?.running)problem('BUSY');
          const prior=await history(rpc,baseId);
          if(prior.running||prior.unfinished)problem('BUSY');
          if(await driver.identity(rpc,account)!==account)problem('MISMATCH');
          options.checkPeer?.(peer);
          session=await rpc('thread/fork',{...policy,threadId:baseId,cwd,ephemeral:false,excludeTurns:true,
            deferGoalContinuation:true,...(model?{model}:{})});
          if(session.thread?.forkedFromId!==baseId||session.cwd!==cwd)problem('FORK');
        }else session=await rpc('thread/start',{...policy,cwd,ephemeral:false,historyMode:'paginated',...(ref?.projectId?{projectId:ref.projectId}:{}),
          ...(model?{model,allowProviderModelFallback:false}:{})});
        const fresh=session.thread?.id;
        if(!uuid.test(fresh)||session.thread.ephemeral||fresh===baseId||jobs.has(fresh))problem('HOST');
        jobs.delete(id);id=fresh;jobs.set(id,job);
      }else{
        const selected=await driver.collect(rpc,'resume',account,id);
        const prior=await history(rpc,id);
        if(prior.running)problem('BUSY');
        if(prior.unfinished)problem('INCOMPLETE');
        if(shared){
          const {thread}=await rpc('thread/read',{threadId:id,includeTurns:false});
          if(thread?.id!==id||thread.status?.type!=='idle')problem('BUSY');
          if(!await isLoaded(rpc,id))problem('SHARED');
        }
        options.checkPeer?.(peer);
        session=await rpc('thread/resume',shared?{threadId:id,excludeTurns:true}:{threadId:id,cwd:selected.cwd,excludeTurns:true,...policy});
        if(session.thread?.id!==selected.id||session.thread?.status?.type==='active')problem('BUSY');
      }
      if(await driver.identity(rpc,account)!==account)problem('MISMATCH');
      const provider=host.providerId(account);
      if(provider&&(session.modelProvider!==provider||session.thread?.modelProvider!==provider))problem('PROVIDER');
      if((session.sandbox?.type!=='workspaceWrite'&&!(shared&&session.sandbox?.type==='readOnly'))||session.approvalPolicy!=='on-request')problem('APPROVAL');
      if(queued?.cancelled)problem('GONE');
      const input=text.trim()?[{type:'text',text:text.trim(),text_elements:[]}]:[];
      options.checkPeer?.(peer);
      const saved=attachments.length?await storeFiles(id,attachments,driver.attachmentHome):null;
      if(saved){
        input.push(...saved.inputs);attachments.length=0;
        try{if(await driver.identity(rpc,account)!==account)problem('MISMATCH');}catch(e){await saved.discard();throw e;}
      }
      let result;
      try{
        if(shared){
          const {thread}=await rpc('thread/read',{threadId:id,includeTurns:false});
          if(thread?.id!==id||thread.status?.type!=='idle')problem('BUSY');
        }
        options.checkPeer?.(peer);
        if(queued){
          if(queued.cancelled)problem('GONE');
          queued.committing=true;
        }
        submitting=true;
        result=await rpc('turn/start',{threadId:id,...(model?{model}:{}),...(effort?{effort}:{}),input});}
      catch(e){
        // Preserve files if the connection failed after a possibly accepted turn.
        if(!['CLI','TIMEOUT','SEND'].includes(e.code))await saved?.discard();
        throw e;
      }
      if(!result?.turn?.id)problem('SEND');
      job.turnId=result.turn.id;
      job.cwd=session.cwd;
      for(const event of earlyEvents.splice(0))note(event);
      job.cancel=async()=>{
        if(await driver.identity(rpc,account)!==account)problem('MISMATCH');
        await rpc('turn/interrupt',{threadId:id,turnId:job.turnId});
        job.step='正在停止';change();
      };
      started=true;job.timestamp=now();
      recent.delete(id);recent.set(id,Date.now());
      if(recent.size>20)recent.delete(recent.keys().next().value);
      const lamp=jobSignal(id,job);
      timestamps.set(requestId,{time:Date.now(),id,peer,create,branch,baseId,lamp,shared});
      resolve({accepted:true,id,lamp,...(shared?{shared:true}:{})});
      timer=setTimeout(()=>finish('TIMEOUT'),30*60*1000);
      timer.unref();
      job.error=await completion;
    },note).catch(e=>{
      job.error=Object.hasOwn(errors,e.code)?e.code:'SEND';
      if(!started)decline(e);
    }).finally(()=>{
      clearTimeout(timer);job.running=false;job.timestamp=now();job.cancel=null;change();
      if(started)queue.wake(id);
      if(started&&timestamps.has(requestId))timestamps.get(requestId).lamp=jobSignal(id,job);
      if(!started)jobs.delete(id);
      else setTimeout(()=>{if(jobs.get(id)===job)jobs.delete(id);},20000).unref();
    });
    return accepted;
  }
  async function handle(action,args={},peer='local'){
    if(count>=6)problem('LIMIT');
    count++;
    try{
      for(const [rid,t] of timestamps)if(Date.now()-t.time>3600000)timestamps.delete(rid);
      if(args.cursor!=null&&(typeof args.cursor!=='string'||args.cursor.length>8192))problem('REQUEST');
      if(action==='upload'){
        if(queue.reserved(args.requestId)||timestamps.has(args.requestId)||[...jobs.values()].some(j=>j.requestId===args.requestId))problem('REQUEST');
        return files.put(peer,args);
      }
      if(action==='discard')return files.cancel(peer,args.requestId);
      if(action==='list')return await driver.withServer(rpc=>snapshot(rpc,args.cursor||undefined,false));
      if(action==='signals'){
        if(!sampling)sampling=driver.withServer(rpc=>snapshot(rpc,undefined,true)).finally(()=>{sampling=null;});
        return await sampling;
      }
      if(action==='models')return await driver.withServer(async rpc=>{
        if(await driver.identity(rpc,account)!==account)problem('MISMATCH');
        const data=await models(rpc);
        if(host.providerId(account)){
          // A third-party model may not be present in the built-in catalog.
          data.forEach(m=>{m.preferred=false;});
          data.unshift({id:'',name:'宿主机默认模型',efforts:[],defaultEffort:'',preferred:true});
        }
        if(await driver.identity(rpc,account)!==account)problem('MISMATCH');
        return {models:data};
      });
      if(action==='fork')return await execute(args,peer,true,true);
      if(action==='create')return await execute(args,peer,true);
      if(!uuid.test(args.id))problem('REQUEST');
      if(['outbox','unqueue','enqueue'].includes(action)){
        const owner=args.queueOwner||peer;
        if(args.queueOwner!==undefined&&(typeof owner!=='string'||!/^[a-f0-9]{64}$/.test(owner)))problem('REQUEST');
        if(action==='outbox')return queue.list(args.id,owner);
        if(action==='unqueue')return queue.cancel(args.id,owner,args.requestId);
        validate(args,peer,false,false);
        if(timestamps.has(args.requestId)&&!queue.reserved(args.requestId))problem('REQUEST');
        await driver.withServer(rpc=>driver.collect(rpc,'view',account,args.id));
        const {id,requestId,model,effort,fileCount,text,requireShared}=args;
        options.checkPeer?.(peer);
        return queue.add({id,requestId,model,effort,fileCount,text,requireShared},peer,owner,
          ()=>files.take(peer,requestId,'send:'+id,fileCount));
      }
      if(action==='image'){
        if(!/^[0-9a-f]{40}$/.test(args.key)||!/^\d{1,8}$/.test(args.offset))problem('PICTURE');
        return await driver.withServer(async rpc=>{
          await driver.collect(rpc,'view',account,args.id);
          const part=await pictures.get(rpc,peer,args);
          if(await driver.identity(rpc,account)!==account)problem('MISMATCH');
          return part;
        });
      }
      if(action==='follow'){
        const match=/^stream:([a-f0-9]{32}):(\d{1,12})$/.exec(args.revision);
        if(match){
          const job=jobs.get(args.id);
          if(!job||job.streams.get(peer)!==match[1])return {changed:true};
          await waitForChange(job,match[2]);
          if(!job.running||jobs.get(args.id)!==job)return {changed:true};
          return {live:liveState(args.id,job,peer)};
        }
        if(!/^[0-9a-f]{64}$/.test(args.revision))problem('REQUEST');
        return await withExisting(driver,args.id,account,async(rpc,shared=false)=>{
          await driver.collect(rpc,'view',account,args.id);
          const until=Date.now()+5600;
          do{
            const watching=jobs.get(args.id);
            if(watching?.running){
              await delay(350);
              if(await driver.identity(rpc,account)!==account)problem('MISMATCH');
              return {changed:true};
            }
            const snap=await history(rpc,args.id,undefined,undefined,{},undefined,'',shared);
            if(snap.revision!==args.revision){
              if(await driver.identity(rpc,account)!==account)problem('MISMATCH');
              return {changed:true};
            }
            if(Date.now()>=until)break;
            await delay(snap.running||snap.unfinished?900:2700);
            if(await driver.identity(rpc,account)!==account)problem('MISMATCH');
          }while(Date.now()<until);
          return {changed:false};
        });
      }
      if(action==='watch'||action==='interrupt'){
        const job=jobs.get(args.id);
        if(!job||job.requestId!==args.requestId||job.peer!==peer)problem('GONE');
        if(action==='interrupt'){
          if(!job.running||!job.cancel)problem('GONE');
          await job.cancel();return {ok:true};
        }
        await waitForChange(job,args.rev);
        return liveState(args.id,job,peer);
      }
      if(action==='view'){
        return await withExisting(driver,args.id,account,async(rpc,shared=false)=>{
          const meta=await driver.collect(rpc,'view',account,args.id);
          const job=jobs.get(args.id);
          const saved=await history(rpc,args.id,args.cursor||undefined,job?.running?job.turnId:undefined,meta,pictures.issue(peer,args.id,meta.cwd),job?.prompt,shared);
          if(!args.cursor){saved.model=meta.model||'';saved.effort=meta.effort||'';}
          if(await driver.identity(rpc,account)!==account)problem('MISMATCH');
          if(job?.running&&job.turnId&&!args.cursor){
            Object.assign(saved,liveState(args.id,job,peer),{unfinished:false,writerBusy:false});
            if(job.peer===peer)saved.requestId=job.requestId;
            else{
              if(!job.streams.has(peer))job.streams.set(peer,randomBytes(16).toString('hex'));
              saved.stream=job.streams.get(peer);
            }
          }
          if(job?.turnId&&!args.cursor&&(job.running||saved.lamp.turn===job.turnId))saved.lamp=jobSignal(args.id,job);
          if(saved.unfinished&&!args.cursor)saved.status=saved.lamp.state==='unknown'?'未检测到近期活动，请在原电脑确认本轮是否结束。':errors.INCOMPLETE;
          if(!args.cursor&&saved.lamp.state==='failed')saved.error='上一轮执行失败，请在原电脑查看详情。';
          if(!args.cursor&&saved.lamp.state==='stopped')saved.status='上一轮已中断。';
          if(job?.error)saved.error=message({code:job.error});
          return saved;
        });
      }
      if(action==='send'){
        return await execute(args,peer,false);
      }
      problem('REQUEST');
    }finally{count--;}
  }
  handle.hosted=hosted;
  handle.pending=()=>queue.size;
  handle.revoke=allowed=>queue.revoke(allowed);
  return handle;
}
