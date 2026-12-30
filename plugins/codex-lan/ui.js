'use strict';
let disposed=false;
const app=$('app'), box=$('prompt'), pane=$('scroll'), query=$('q');
const narrow=matchMedia('(max-width:650px)');
const sleep=ms=>new Promise(ok=>setTimeout(ok,ms));
const folded=new Set(),sending=new Map();
let onHost=false,hostRevision='',hosted=[],automatic='',hostFocus='';
const remotes=()=>[...states.values()].filter(d=>d.id!=='self');
const isHost=s=>s?.device==='self';
$('onThis').onclick=()=>{
  if(selected?.creating)return;
  onHost=!onHost;
  query.value='';
  if(filterBy!=='all')$('filters').querySelector('[data-filter=all]').click();
  if(onHost){folded.delete('self');hostFocus=hosted.find(x=>x.running)?.id||hosted[0]?.id||'';}
  else{hostFocus='';if(isHost(selected))leave('');}
  if(checking)setTimeout(()=>void update(),250);else void update();
};
const node=(tag,cls='',value='')=>{
  const n=document.createElement(tag);
  if(cls)n.className=cls;
  if(value)n.textContent=value;
  return n;
};
function icon(id){
  const ns='http://www.w3.org/2000/svg';
  const svg=document.createElementNS(ns,'svg'),use=document.createElementNS(ns,'use');
  svg.setAttribute('aria-hidden','true');use.setAttribute('href','#'+id);svg.append(use);return svg;
}
function age(time){
  if(!time)return '';
  const mins=Math.floor((Date.now()-time*1000)/60000);
  if(mins<1)return '刚刚';
  if(mins<60)return mins+' 分钟';
  if(mins<1440)return Math.floor(mins/60)+' 小时';
  if(mins<10080)return Math.floor(mins/1440)+' 天';
  const date=new Date(time*1000);
  return (date.getMonth()+1)+'/'+date.getDate();
}
const lampNames={running:'运行中',done:'已完成',attention:'需要确认',failed:'执行失败',stopped:'已中断',unknown:'状态待确认'};
const issues=new Set(['attention','failed','stopped']);
let filterBy='all',noticeStatus,noticeBusy=false;
function lamp(state){
  const light=node('i','lamp');
  light.dataset.state=Object.hasOwn(lampNames,state)?state:'unknown';
  light.title=lampNames[light.dataset.state];
  light.setAttribute('aria-hidden','true');
  return light;
}
for(const [state,label] of Object.entries(lampNames)){
  const entry=node('span');entry.append(lamp(state),label);$('legend').append(entry);
}
function panel(open){
  if(open)recentEvents();
  $('noticePanel').hidden=!open;
  $('bellButton').setAttribute('aria-expanded',String(open));
}
function recentEvents(){
  const root=$('recentEvents'),events=[];
  for(const d of states.values()){
    for(const event of d.events||[]){
      const row=d.rows.get(event.id);
      if(row&&Object.hasOwn(lampNames,event.state))events.push({event,row,d});
    }
  }
  root.hidden=!events.length;
  root.replaceChildren(node('small','','最近提醒'));
  for(const {event,row,d} of events.sort((x,y)=>y.event.at-x.event.at).slice(0,4)){
    const b=node('button');
    b.title=d.name+' · '+row.id.slice(-6)+' · '+lampNames[event.state];
    b.append(lamp(event.state),node('span','',row.title),node('time','',age(event.at)));
    b.onclick=()=>{
      panel(false);query.value='';folded.delete(d.id);
      $('filters').querySelector('[data-filter=all]').click();
      openThread(d.id,row);
      $('list').querySelector('.current')?.scrollIntoView({block:'nearest'});
    };
    root.append(b);
  }
}
$('bellButton').onclick=()=>panel($('noticePanel').hidden);
document.addEventListener('pointerdown',e=>{
  if(!$('noticePanel').contains(e.target)&&!$('bellButton').contains(e.target))panel(false);
});
document.addEventListener('keydown',e=>{
  if($('pairDialog').open||$('memberDialog').open)return;
  if(e.key==='Escape'&&!$('noticePanel').hidden){e.preventDefault();e.stopImmediatePropagation();panel(false);$('bellButton').focus();}
});
function noticeUI(data,text=''){
  if(!data||!['all','attention','off'].includes(data.mode))return;
  const changed=noticeStatus?.mode!==data.mode||noticeStatus.error!==data.error;
  noticeStatus=data;
  $('noticeMode').disabled=$('noticeTest').disabled=noticeBusy;
  if(!changed&&!text)return;
  $('noticeMode').value=data.mode;
  $('bellButton').replaceChildren(icon(data.mode==='off'?'muted':'bell'));
  $('bellButton').classList.toggle('problem',!!data.error);
  $('bellButton').title=data.error||'系统通知 · '+$('noticeMode').selectedOptions[0].textContent;
  $('noticeInfo').textContent=text||data.error||'';
  $('noticeInfo').classList.toggle('error',!!data.error);
}
async function notifyMode(mode){
  if(noticeBusy)return;
  noticeBusy=true;
  $('noticeMode').disabled=$('noticeTest').disabled=true;
  $('noticeInfo').textContent=mode==='test'?'正在发送…':'正在保存…';
  try{
    const result=await call('notifications',{mode});
    noticeUI(result,mode==='test'?'已提交系统，请查看通知中心。':'已保存到本机。');
  }catch(e){
    $('noticeMode').value=noticeStatus?.mode||'off';
    $('noticeInfo').classList.add('error');$('noticeInfo').textContent=e.message;
  }finally{noticeBusy=false;$('noticeMode').disabled=$('noticeTest').disabled=false;}
}
$('noticeMode').onchange=e=>notifyMode(e.target.value);
$('noticeTest').onclick=()=>notifyMode('test');
for(const btn of $('filters').querySelectorAll('button')){
  btn.onclick=()=>{
    filterBy=btn.dataset.filter;
    for(const b of $('filters').querySelectorAll('button'))b.setAttribute('aria-pressed',String(b===btn));
    list();$('list').scrollTop=0;
  };
}
function mark(s,state){
  const item=states.get(s.device)?.rows.get(s.id);
  if(!item||!Object.hasOwn(lampNames,state))return;
  const changed=item.state!==state;
  item.state=state;item.changedAt=Date.now();
  if(changed)list();
}
function list(){
  const filter=query.value.trim().toLocaleLowerCase(),frag=document.createDocumentFragment();
  let count=0,matches=0,loading=false,running=0,problem=0;
  const recent=d=>d.rows.values().next().value?.time||0;
  for(const [device,d] of [...states].sort((a,b)=>a[0]==='self'?-1:b[0]==='self'?1:recent(b[1])-recent(a[1]))){
    const rank=id=>device==='self'?hosted.findIndex(t=>t.id===id):-1;
    const rows=[...d.rows.values()].filter(t=>{
      if(!(d.name+' '+t.title+' '+t.id.slice(-6)).toLocaleLowerCase().includes(filter))return false;
      if(t.state==='running')running++;
      if(issues.has(t.state))problem++;
      return filterBy==='all'||(filterBy==='issues'?issues.has(t.state):t.state==='running');
    }).sort((a,b)=>{
      const pa=rank(a.id),pb=rank(b.id);
      return (pa<0?999:pa)-(pb<0?999:pb)||b.time-a.time;
    });
    count+=d.rows.size;matches+=rows.length;loading||=d.loading;
    if((filter||filterBy!=='all')&&!rows.length)continue;
    const group=node('section'),hidden=folded.has(device)&&!filter&&filterBy==='all';
    const head=node('button','device'+(hidden?' folded':''));
    head.title=d.name+' · '+d.system+(d.cross?' · 跨账号组':'');head.setAttribute('aria-expanded',String(!hidden));
    head.append(icon('pc'),node('span','',d.name+(d.cross?' · 跨账号':'')),node('i','dot'),icon('chevron'));
    head.onclick=()=>{if(hidden)folded.delete(device);else folded.add(device);query.value='';list();};
    group.append(head);
    if(!hidden){
      for(const item of rows){
        const key=device+'/'+item.id,active=key===selected?.key;
        const row=node('button','item'+(active?' current':''));
        const indicator=lamp(item.state);
        row.title=item.title+' · '+indicator.title+' · '+item.id.slice(-6);row.dataset.key=key;
        row.setAttribute('aria-label',row.title);
        if(active)row.setAttribute('aria-current','page');
        row.append(indicator,node('span','',item.title),node('time','',age(item.time)));
        row.onclick=()=>openThread(device,item);
        group.append(row);
      }
      if(d.error||d.loading||!rows.length)group.append(node('div','empty',d.error||(d.loading?'正在读取会话…':'没有可见的会话')));
    }
    frag.append(group);
  }
  if(!states.size)frag.append(node('div','empty','正在等待其他电脑上线'));
  else if(!matches&&filterBy!=='all')frag.append(node('div','empty',filterBy==='running'?'没有正在运行的会话':'没有需要处理的会话'));
  else if(filter&&!matches)frag.append(node('div','empty','没有找到相关会话'));
  for(const [id,n] of [['runningCount',running],['issueCount',problem]]){
    $(id).textContent=n;$(id).classList.toggle('some',n>0);
  }
  const pos=$('list').scrollTop;
  $('list').replaceChildren(frag);$('list').scrollTop=pos;
  $('new').disabled=!remotes().length||!!selected?.creating;
  $('stamp').textContent=remotes().length?remotes().length+' 台设备在线':onHost?'本机查看':'等待连接';
  $('stamp').previousElementSibling.style.background=states.size?'var(--green)':'var(--muted)';
  $('count').textContent=loading?'正在同步':count+' 个会话';
  $('summary').textContent=onHost?'本机实况':count?'选择会话继续工作':states.size?'已连接其他设备':'正在寻找其他电脑';
  $('help').textContent=count?'从左侧选择会话。任务会继续在原电脑的项目目录中运行。':'保持两端在线，在侧栏中配对可信设备。';
  if(onHost)$('help').textContent='选择本机会话查看进度。其他电脑通过插件发起的任务会显示在本机列表顶部。';
}
async function titles(d,revision=d.titleRevision){
  if(d.loading)return;
  const start=Date.now();
  d.loading=true;d.error='';
  const collected=new Map(),visited=new Set();
  let cursor='';
  try{
    do{
      if(visited.has(cursor)||typeof cursor!=='string')throw new Error('会话分页异常，请刷新。');
      visited.add(cursor);
      const page=await call('list',{device:d.id,cursor});
      if(states.get(d.id)!==d||disposed)return;
      for(const t of page.items){
        const prior=d.rows.get(t.id);
        if(prior?.changedAt>start){t.state=prior.state;t.changedAt=prior.changedAt;}
        collected.set(t.id,t);d.rows.set(t.id,t);
      }
      cursor=page.next;
      if(cursor)list();
    }while(cursor);
    if(selected?.device===d.id&&selected.createdAt&&Date.now()-selected.createdAt<90000&&!collected.has(selected.id)&&d.rows.has(selected.id))
      collected.set(selected.id,d.rows.get(selected.id));
    d.rows=collected;d.updated=Date.now();d.titleRevision=revision;
    if(d.id==='self'&&hostFocus&&d.rows.has(hostFocus)&&!selected?.creating){
      const row=d.rows.get(hostFocus);hostFocus='';openThread(d.id,row);
    }
    if(!$('noticePanel').hidden&&!$('recentEvents').contains(document.activeElement))recentEvents();
    if(typeof initialRoute!=='undefined'&&initialRoute?.device===d.id){
      const {id}=initialRoute;initialRoute=null;
      if(id==='new')newThread(d.id);
      else if(d.rows.has(id))openThread(d.id,d.rows.get(id));
    }
    if(selected?.device===d.id&&selected.fresh)setupNew(selected);
    if(selected?.device===d.id&&!selected.fresh){
      const row=d.rows.get(selected.id);
      if(!row)leave('该会话已归档或不可用。');
      else $('heading').textContent=row.title;
    }
  }catch(e){d.error=e.message;}
  finally{d.loading=false;list();}
}
function leave(reason){
  closePicture();forgetPictures(pane);photoCache.clear();bytesCached=0;showLiveImages([]);
  $('earlier').replaceChildren();selected=null;box.value='';$('messages').replaceChildren();$('live').replaceChildren();$('activity').replaceChildren();
  $('thread').hidden=true;$('welcome').hidden=false;$('location').hidden=true;
  $('heading').textContent='远程会话';$('warning').textContent=reason;
  app.classList.remove('details','closed');
}
let pairInfo,pairBusy=false,pairRevision=0,leavingCross=false;
const pairDialog=$('pairDialog');
const memberDialog=$('memberDialog');
let scopeName='same',pendingChange=null,lastRoster='';
const groupNames={same:'同账号组',cross:'跨账号组'};
const verbs={block:'拉黑',unblock:'解除拉黑',leave:'退出此组',create:'创建新组',invite:'邀请设备',join:'加入已有组'};
function memberUI(){
  const g=pairInfo?.groups?.[scopeName];
  if(!g||!memberDialog.open)return;
  const stamp=JSON.stringify([scopeName,g,pairBusy,pendingChange]);
  if(stamp===lastRoster)return;
  lastRoster=stamp;
  for(const k of ['same','cross']){
    const b=$(k+'Tab');
    b.disabled=pairBusy||!!pendingChange;
    b.setAttribute('aria-pressed',String(scopeName===k));
  }
  const list=$('members'),actions=$('memberActions');
  list.replaceChildren();actions.replaceChildren();
  function button(parent,caption,fn,style=''){
    const b=node('button',style,caption);b.type='button';b.disabled=pairBusy;
    b.onclick=fn;parent.append(b);
  }
  function item(row,blocked){
    const line=node('div','memberLine'),meta=node('div','memberMeta');
    meta.append(node('strong','',row.name),node('small','',row.id.slice(-8)+' · '+(blocked?'已拉黑':row.online?'在线':'离线')));
    line.append(node('i',!blocked&&row.online?'onlineLamp':''),meta);
    const mode=blocked?'unblock':'block';
    button(line,verbs[mode],()=>ask(mode,row),blocked?'':'memberDanger');
    list.append(line);
  }
  function ask(mode,row){
    $('memberError').textContent='';
    pendingChange={mode,scope:scopeName,id:row?.id||'',room:g.room||'none:'+g.mode,name:row?.name||'',legacy:g.mode==='legacy'};
    memberUI();$('cancelMember').focus();
  }
  const hint=$('memberHint');
  $('closeMember').disabled=pairBusy;
  if(pendingChange){
    const {mode,name,id,legacy}=pendingChange;
    const who='「'+name+' · '+id.slice(-8)+'」';
    const transition=legacy?'本机会断开此范围的旧版组。其他电脑需在设备管理中重新配对。':'';
    hint.textContent=({
      create:'创建'+groupNames[scopeName]+'，成员均可邀请新设备。'+transition,
      join:'仅加入你完全信任的组。组内所有成员可读取本机会话、传输文件并运行任务。核对短码并加入后，'+(legacy?'将断开此范围的旧版组。':'设备会自动互通。'),
      leave:'仅本机退出'+groupNames[scopeName]+'，不会解散组。以后需要重新配对。已开始的任务不会停止。',
      block:'仅在本机的'+groupNames[scopeName]+'拉黑'+who+'？双方会断开，来自它的本机待发消息将被移除。已开始的任务不停止，其他组及其他成员之间不受影响。',
      unblock:'允许'+who+'在本机的'+groupNames[scopeName]+'重新连接？如果对方已退出，需要重新配对。'
    })[mode];
    button(actions,'取消',()=>{pendingChange=null;memberUI();});
    actions.lastChild.id='cancelMember';
    button(actions,mode==='join'?'查找邀请':'确认'+verbs[mode],()=>void changeMembers(pendingChange),'memberPrimary');
    return;
  }
  const managed=g.mode==='managed';
  hint.textContent=({
    managed:'本机编号 '+g.self?.slice(-8)+' · '+g.members.length+' 台其他设备。所有成员权限平等。拉黑只影响本机和本组。',
    legacy:'旧版组没有独立设备身份。先在一台电脑创建新组，再让其他电脑逐台加入。切换前会请你确认。',
    left:'本机已退出此组。可以创建新组或重新加入已有组。',
    empty:'一台电脑创建组，另一台选择加入。核对短码后，组内成员可以互相查看会话并运行任务。',
    disabled:'当前身份模式不支持此范围。服务商模式请使用跨账号组。'
  })[g.mode];
  if(g.mode==='disabled')return;
  if(managed){
    for(const row of [...g.members].sort((a,b)=>Number(b.online)-Number(a.online)||a.name.localeCompare(b.name)))item(row,false);
    if(!g.members.length)list.append(node('p','memberEmpty','还没有其他成员。只需一台电脑创建组，另一台请选择「加入已有组」。'));
  }
  if(g.blocks.length){
    list.append(node('h3','','本机黑名单'));
    for(const row of g.blocks)item(row,true);
  }
  if(managed||g.mode==='legacy')button(actions,'退出此组',()=>ask('leave'),'memberDanger');
  if(managed)button(actions,'邀请设备',()=>void changeMembers({mode:'invite',scope:scopeName,id:'',room:g.room}),'memberPrimary');
  else{
    button(actions,'加入已有组',()=>ask('join'));
    button(actions,'创建新组',()=>ask('create'),'memberPrimary');
  }
}
async function changeMembers(change){
  if(pairBusy||!change)return;
  pairBusy=true;pairRevision++;memberUI();
  $('memberError').textContent='';
  const {mode,scope,id,room}=change;
  try{
    pairInfo=await call('devices',{mode,scope,...(id?{id}:{}),room});
    pendingChange=null;
    if(mode==='create'&&pairInfo.notice)$('memberError').textContent='已在本机创建，暂时无法连接。'+pairInfo.notice;
    if(['invite','join'].includes(mode)){
      memberDialog.close();$('pairError').textContent='';
      pairUI(pairInfo);pairDialog.showModal();
    }
  }catch(e){pendingChange=null;$('memberError').textContent=e.message;}
  finally{pairBusy=false;pairRevision++;pairUI(pairInfo);memberUI();void update();}
}
function manage(scope){
  if(pairBusy||!pairInfo?.groups)return;
  if(pairInfo.id){if(!pairDialog.open)pairDialog.showModal();return;}
  scopeName=scope;pendingChange=null;lastRoster='';$('memberError').textContent='';
  if(pairDialog.open)pairDialog.close();
  if(!memberDialog.open)memberDialog.showModal();
  memberUI();
}
$('sameTab').onclick=()=>manage('same');
$('crossTab').onclick=()=>manage('cross');
$('manageButton').onclick=()=>manage(pairInfo?.provider?'cross':'same');
$('closeMember').onclick=()=>memberDialog.close();
memberDialog.oncancel=e=>{if(pairBusy)e.preventDefault();};

function pairUI(p){
  pairInfo=p;
  const entry=$('pairButton');
  $('manageButton').hidden=!p?.groups;
  entry.hidden=!p||!p.id&&!!p.groups&&['same','cross'].every(k=>['managed','left','disabled'].includes(p.groups[k]?.mode));
  memberUI();
  if(!p)return;
  const active=!!p.id,done=p.stage==='done',scope=$('pairScope'),role=$('pairRole');
  if(!p.member||active)leavingCross=false;
  if(p.provider||active&&p.cross)scope.value='cross';
  if(active&&!p.cross)scope.value='same';
  const cross=active||done?!!p.cross:scope.value==='cross';
  if(p.member)role.value='offer';
  const managedSlot=['managed','left'].includes(p.groups?.[cross?'cross':'same']?.mode);
  const join=active?p.role==='join':cross?role.value==='join':p.pending||p.groups?.same?.mode==='empty';
  const title=leavingCross?'退出跨账号组':cross?'跨账号组':join?'加入设备组':'添加设备';
  $('pairLabel').textContent=active?'配对中 · 查看短码':p.groups&&!p.disabled?'旧版设备配对':p.member?'设备配对 · 跨账号组已启用':p.provider?'设备配对':p.pending?'加入设备组':'添加设备';
  entry.classList.toggle('highlight',active||!p.groups&&!p.member&&p.pending);
  $('pairSettings').hidden=active||done||p.disabled||leavingCross;
  scope.disabled=!!p.provider||pairBusy;
  role.disabled=pairBusy;
  $('pairRoleLabel').hidden=role.hidden=!cross||!!p.member;
  $('leaveCross').hidden=!p.member||!cross;
  $('leaveCross').disabled=pairBusy;
  $('pairTitle').textContent=p.stage==='done'?'配对成功':p.managed&&active?'设备管理 · '+groupNames[cross?'cross':'same']:title;
  const descriptions={
    idle:join?'在已信任的电脑点「旧版设备配对」或「添加设备」开启配对，然后在这里查找。':'在新电脑上登录同一 ChatGPT 账号，选择相同工作区，再打开旧版配对入口。',
    opening:'正在开启临时配对…',
    waiting:'请在新电脑的旧版配对入口点「查找设备」。两台电脑需在同一局域网。',
    looking:'正在查找已开启配对的电脑，请保持两台设备在线。',
    connecting:'正在连接…',handshake:'正在核对本机登录与工作区…',identified:'正在核对设备…',
    verify:join?'请对照已信任电脑的 8 位短码。完全一致后，点击下方按钮申请加入。':'请核对新电脑显示的 8 位短码。完全一致后，在新电脑上申请加入。',
    requested:join?'请在已信任电脑上核对短码，点击「允许加入」。':'请再次确认两台电脑短码一致。只有在你本人发起配对时才允许加入。',
    checking:'正在复核本机账号…',sent:'已授权，正在等待新设备确认…',saving:'正在保存配对…',
    done:'两台设备已配对。稍后会话将出现在侧边栏，以后在同一局域网会自动连接。',
    port:'邀请端无法监听配对端口，请检查本机 TCP 46885 和 46883 是否被占用。',
    retrying:'已收到邀请，暂时无法连接，正在重试同一邀请的可用地址…',
    unreachable:'已收到邀请，但无法连接邀请端。请在可信局域网内检查邀请端的 Node.js 入站权限、TCP 46885 和 46883，以及设备隔离设置。',
    tls:'已连到对方，但未能建立 TLS 加密连接。请核对两端插件版本，检查端口占用或安全软件拦截后重新开启邀请。',
    handshakeTimeout:'已建立加密连接，但对方未及时完成配对握手。请检查两端插件版本和网络连接后重新邀请。',
    handshakeClosed:'短码生成前对方断开连接。请查看邀请端的配对提示，确认两端版本和共享范围一致后重试。',
    expired:'本次配对已超时，请在两台电脑上重新开始。',
    mismatch:'账号或工作区不一致，请确认两端的 Codex 登录后重试。',
    failed:'配对中断。请检查两端的账号、工作区与网络，确认设备是否在线后再试。'
  };
  if(cross){
    descriptions.idle=p.member?'已加入跨账号组。你可以邀请更多可信电脑，或让本机退出该组。':
      join?'请在组内任意一台电脑开启跨账号邀请，然后点「查找跨账号组」。':'邀请另一台电脑创建独立的跨账号组。已有组请在上方改选「加入已有跨账号组」。';
    descriptions.waiting='另一台电脑请选择「跨账号组」→「加入已有跨账号组」，然后查找并核对短码。';
    descriptions.handshake='正在建立临时加密连接…';
    descriptions.verify=join?'核对两端完整短码。一致后再申请加入整个跨账号组。':'核对另一台电脑显示的短码，等待对方申请加入跨账号组。';
    descriptions.requested=join?'请在邀请端核对短码并允许跨账号共享。':'只允许自己信任的电脑加入。请再次核对两端完整短码。';
    descriptions.done='已加入跨账号组。组内所有在线电脑将自动互通，原同账号组保持不变。';
    descriptions.failed='配对中断。请检查网络、两端的配对模式及各自的本机登录或服务商设置。';
  }
  descriptions.blocked='该设备已被本机拉黑。请先在设备管理中解除拉黑。';
  if(p.managed){
    descriptions.waiting='在另一台电脑打开「设备管理」，选择相同的组并点「加入已有组」。';
    descriptions.looking='正在查找来自设备管理的邀请…';
    descriptions.done='已加入设备组。设备名单会自动同步，黑名单仅保存在本机。';
  }
  descriptions.direct='正在通过局域网地址获取邀请…';
  const directBox=$('directBox'),address=$('directAddress');
  directBox.hidden=!(active&&join&&['looking','direct'].includes(p.stage));
  if(!directBox.hidden&&address.dataset.invitation!==p.id){
    address.dataset.invitation=p.id;address.value='';
  }
  address.disabled=$('directConnect').disabled=pairBusy||p.stage!=='looking';
  const hostIp=$('offerAddress');
  hostIp.hidden=!(active&&!join&&p.stage==='waiting'&&p.addresses?.length);
  const addressHint=hostIp.hidden?'':'本机直连 IP　'+p.addresses.join('　/　')+'。自动查找失败时，在另一台电脑输入同网段的地址。';
  if(hostIp.textContent!==addressHint)hostIp.textContent=addressHint;
  if(p.stage==='connecting')descriptions.connecting='已发现对方，正在尝试建立加密连接…';
  if(p.reason==='SCOPE'&&['looking','expired'].includes(p.stage)){
    descriptions[p.stage]='请在两台电脑上都从「设备管理」发起，或都通过旧版配对入口发起，并选择相同共享范围。';
  }else if(p.stage==='expired'&&!p.attempts&&!p.route){
    descriptions.expired=p.role==='offer'?'邀请超时。未收到有效的配对连接，请检查对方是否选择了相同共享范围，并确认本机允许局域网入站连接。':'没有收到配对邀请。请检查两端共享范围、同一私有子网与 UDP 46882。';
  }
  const networkHint={DIRECT:'没有收到有效邀请。请确认邀请端已更新到 3.8.1、已点邀请设备且未超时。',DIRECT_TIMEOUT:'直连超时，请检查两台电脑能否互访，以及邀请端 TCP 46885 入站权限。',DIRECT_REFUSED:'对方拒绝直连，请确认 IP 正确，且对方正在邀请。',REFUSED:'对方拒绝连接',TIMEOUT:'连接超时',NETWORK:'网络不可达',SCOPE:'共享范围不同'};
  const details=[];
  if(p.listening?.length)details.push('监听 TCP '+p.listening.join(' / '));
  if(p.route)details.push('连接 TCP '+p.route);
  if(p.attempts)details.push('已尝试 '+p.attempts+' 次');
  if(p.reason)details.push(networkHint[p.reason]||'');
  $('pairDetail').textContent=details.join(' · ');
  $('pairDetail').hidden=!details.length||leavingCross||done;
  $('pairMessage').textContent=leavingCross?'本机将断开跨账号连接并移除本机保存的跨账号组密钥。原同账号组会自动重连。已发出的任务不会撤销。':p.disabled?'当前使用独立 OpenAI 登录验证，请沿用原有设备组配置。':descriptions[p.stage]||'';
  $('pairPeer').hidden=!p.peer;
  $('pairPeer').textContent=p.peer?'对方设备 · '+p.peer:'';
  $('pairCode').hidden=!p.code;
  $('pairCode').textContent=p.code||'';
  $('pairRisk').hidden=p.disabled||done||leavingCross;
  $('pairRisk').classList.toggle('crossRisk',cross);
  $('pairRisk').textContent=cross?'允许不同账号互通。组内所有成员都能查看本机可见会话、传输文件、运行任务、消耗本机额度并邀请新设备。仅限完全信任的电脑，短码不同请取消。':'入组后，组内设备可互相查看会话、传输文件并运行任务。短码不同请立即取消，不要把短码发给别人。';
  if(!active&&!done&&managedSlot&&p.stage==='idle'){
    $('pairMessage').textContent='此范围已切换到设备管理。请在设备管理中邀请或加入。';
    $('pairRoleLabel').hidden=role.hidden=$('leaveCross').hidden=true;
  }
  const mode=leavingCross?'leave-cross':!active?(done||p.disabled?'':managedSlot?'manage':cross?(join?'cross-join':'cross-offer'):join?'join':'offer'):
    join&&p.stage==='verify'?'request':!join&&p.stage==='requested'?'approve':'';
  const ok=$('pairConfirm');
  ok.hidden=!mode;
  ok.textContent=({manage:'打开设备管理','leave-cross':'确认退出','cross-join':'查找跨账号组','cross-offer':'开启跨账号邀请',join:'查找设备',offer:'开启配对',request:cross?'短码一致，申请跨账号加入':'短码一致，申请加入',approve:cross?'允许跨账号共享':'允许加入'})[mode]||'';
  ok.disabled=pairBusy;
  ok.onclick=()=>{if(mode==='manage')manage(cross?'cross':'same');else if(mode)void pairAction(mode,p.id);};
  $('pairCancel').textContent=leavingCross?'取消':active?'取消配对':p.stage==='done'?'完成':'关闭';
  $('pairCancel').disabled=pairBusy||p.stage==='sent';
  timeLeft();
}
function timeLeft(){
  const end=pairInfo?.until;
  $('pairTime').textContent=end?Math.max(0,Math.ceil((end-Date.now())/1000))+' 秒后失效':'';
}
async function pairAction(mode,id='',address){
  if(pairBusy)return;
  pairBusy=true;pairRevision++;
  $('pairError').textContent='';
  $('pairCancel').disabled=$('pairConfirm').disabled=true;
  try{
    pairInfo=await call('pair',{mode,id,...(address!==undefined?{address}:{})});
    if(['cancel','leave-cross','dismiss'].includes(mode))pairDialog.close();
  }catch(e){$('pairError').textContent=e.message;}
  finally{pairBusy=false;pairRevision++;pairUI(pairInfo);void update();}
}
$('directConnect').onclick=()=>{
  if(pairInfo?.stage!=='looking'||pairBusy)return;
  void pairAction('direct',pairInfo.id,$('directAddress').value.trim());
};
$('directAddress').onkeydown=e=>{
  if(e.key==='Enter'&&!e.isComposing){e.preventDefault();$('directConnect').click();}
};
$('pairScope').onchange=$('pairRole').onchange=()=>{leavingCross=false;pairUI(pairInfo);};
$('leaveCross').onclick=()=>{leavingCross=true;pairUI(pairInfo);};
$('pairButton').onclick=()=>{
  leavingCross=false;
  $('pairScope').value=pairInfo.provider||pairInfo.member||['managed','left'].includes(pairInfo.groups?.same?.mode)?'cross':'same';
  $('pairRole').value=(pairInfo.provider||pairInfo.pending)&&!pairInfo.member?'join':'offer';
  $('pairError').textContent='';
  pairUI(pairInfo);pairDialog.showModal();void update();
};
$('pairCancel').onclick=()=>{
  if(leavingCross){leavingCross=false;pairUI(pairInfo);}
  else if(pairInfo?.id)void pairAction('cancel',pairInfo.id);
  else if(pairInfo?.stage==='done')void pairAction('dismiss');
  else pairDialog.close();
};
pairDialog.oncancel=e=>{e.preventDefault();$('pairCancel').click();};

async function update(force=false){
  if(checking||disposed)return;
  checking=true;$('refresh').disabled=true;
  try{
    const before=pairRevision;
    const info=await call(force?'scan':'status');
    if(!pairBusy&&before===pairRevision)pairUI(info.pairing);
    if(!noticeBusy)noticeUI(info.notices);
    const hasHost=Array.isArray(info.hosted);
    hosted=hasHost?info.hosted:[];
    const active=hosted.filter(t=>t.running);
    $('onThis').hidden=!hasHost;
    if(!hasHost)onHost=false;
    if(initialRoute?.device==='self'&&hasHost)onHost=true;
    if(hasHost&&!selected&&!initialRoute&&active.length&&!query.value){
      const latest=active[0],tag=latest.id+'/'+latest.at;
      if(automatic!==tag){automatic=tag;onHost=true;hostFocus=latest.id;folded.delete('self');}
    }
    $('onThis').setAttribute('aria-pressed',String(onHost));
    $('hostCount').textContent=active.length?active.length+' 项运行中':onHost?'收起':'查看';
    $('onThis').classList.toggle('active',!!active.length);
    if(onHost){
      hostRevision=JSON.stringify(hosted);
      info.devices.push({id:'self',name:'本机 · '+info.local,system:'只读实况',lamps:hosted.filter(t=>t.state),titleRevision:hostRevision});
    }
    const alive=new Set(info.devices.map(d=>d.id));
    $('warning').textContent=info.status||info.discoveryWarning||'';
    for(const id of states.keys())if(!alive.has(id)){
      states.delete(id);
      if(selected?.device===id)leave(info.status||'原电脑已离线，请等待重新连接。');
    }
    const reload=[];let relight=false;
    for(const d of info.devices.sort((a,b)=>a.name.localeCompare(b.name))){
      if(!states.has(d.id))states.set(d.id,{...d,rows:new Map(),updated:0});
      const state=states.get(d.id);
      state.cross=d.cross;state.events=d.events;state.files=d.files;state.queue=d.queue;state.fork=d.fork;
      for(const update of d.lamps||[]){
        if(!Object.hasOwn(lampNames,update.state))continue;
        const item=state.rows.get(update.id);
        if(!item){if(Date.now()-state.updated>7500)state.updated=0;continue;}
        if(item.state===update.state||Date.now()-(item.changedAt||0)<6000)continue;
        if(selected?.device===d.id&&selected.id===update.id&&selected.req)continue;
        item.state=update.state;relight=true;
      }
      const renamed=d.titleRevision!=null&&state.titleRevision!==d.titleRevision;
      if(!state.loading&&(force||renamed||d.id==='self'&&hostFocus||Date.now()-state.updated>30000))reload.push([state,d.titleRevision]);
    }
    if(relight||!states.size||reload.length||!last||last!==states.size)list();
    if(!$('noticePanel').hidden&&!$('recentEvents').contains(document.activeElement))recentEvents();
    last=states.size;
    for(const [d,revision] of reload)void titles(d,revision);
    if(force&&selected&&!selected.sending){if(!isHost(selected))void loadModels(selected,true);if(!selected.req&&!selected.loading)void view(selected);}
  }catch(e){
    states.clear();last=0;leave(e.message);list();
  }finally{checking=false;$('refresh').disabled=false;}
}
function copyButton(value,show=false){
  const btn=node('button','copy');btn.title='复制';btn.setAttribute('aria-label','复制');
  const reset=()=>btn.replaceChildren(icon('copy'),show?'复制':'');
  reset();
  btn.onclick=async()=>{
    try{await navigator.clipboard.writeText(value);btn.textContent='已复制';}
    catch{btn.textContent='请选中文字复制';}
    setTimeout(reset,1800);
  };
  return btn;
}
// Keep Markdown text inert. Only authenticated, structured attachments render.
function inline(parent,text){
  let start=0;
  for(const m of text.matchAll(/\x60([^\x60\n]+)\x60|\*\*([^*\n]+)\*\*/g)){
    parent.append(text.slice(start,m.index),node(m[1]?'code':'strong','',m[1]||m[2]));
    start=m.index+m[0].length;
  }
  parent.append(text.slice(start));
}
function format(el,text){
  el.replaceChildren();
  text.split(/\x60\x60\x60/).forEach((part,index)=>{
    if(index%2){
      const pos=part.indexOf('\n'),lang=pos>=0?part.slice(0,pos).trim().slice(0,35):'';
      const body=part.slice(pos+1).replace(/\n$/,'');
      const code=node('div','code'),bar=node('div','codebar');
      bar.append(node('span','',lang||'代码'),copyButton(body,true));
      code.append(bar,node('pre','',body));el.append(code);return;
    }
    let para;
    for(let line of part.split(/\r?\n/)){
      if(!line.trim()){para=null;continue;}
      if(/^#{1,6} /.test(line)||/^[-*] /.test(line)){
        const n=line.startsWith('#')?node('h3'):node('div','bullet');
        inline(n,line.replace(/^(#{1,6}|[-*]) /,''));el.append(n);para=null;
      }else{
        if(!para){para=node('p');el.append(para);}else para.append('\n');
        inline(para,line);
      }
    }
  });
}
function activityLog(entries,expanded=false){
  const details=node('details','history'),header=node('summary');
  const tools=entries.filter(x=>x.label);
  const errors=tools.filter(x=>['failed','declined'].includes(x.state)).length;
  const running=tools.filter(x=>x.state==='running').length;
  const count=tools.length;
  let title=count?count+' 项操作':'进度说明';
  if(running)title+=' · '+running+' 项进行中';
  if(errors)title+=' · '+errors+' 项未成功';
  header.append(node('span','',title),icon('chevron'));
  details.append(header);details.open=expanded;
  const labels={running:'进行中',done:'已完成',failed:'失败',declined:'未获批准',unknown:'状态未知'};
  for(const item of entries){
    if(item.note){
      const note=node('div','note');inline(note,item.note);details.append(note);continue;
    }
    const row=node('div','event');
    const name=node('span','eventname',item.label);
    const ms=item.ms>=1000?(item.ms/1000).toFixed(1)+' 秒':item.ms+' ms';
    const status=node('span','outcome',labels[item.state]||'已记录');
    if(item.state==='running')status.classList.add('active');
    if(['failed','declined'].includes(item.state))status.classList.add('failed');
    const info=[item.detail,item.ms?ms:''].filter(Boolean).join(' · ');
    row.append(name,node('span','eventdetail',info),status);details.append(row);
  }
  return details;
}
function showActivity(entries){
  const root=$('activity');
  if(!entries?.length){root.replaceChildren();delete root.dataset.rev;return;}
  const rev=JSON.stringify(entries);
  if(root.dataset.rev===rev)return;
  root.dataset.rev=rev;
  root.replaceChildren(activityLog(entries,root.firstChild?.open??true));
}
const photoCache=new Map(),reading=new Map(),pendingPictures=[];
let bytesCached=0,readers=0;
function closePicture(){
  if($('viewer').open)$('viewer').close();
  $('pictureFrame').replaceChildren();
}
$('closeImage').onclick=closePicture;
$('viewer').onclick=e=>{if(e.target.tagName!=='IMG')closePicture();};
$('viewer').onclose=()=>$('pictureFrame').replaceChildren();
function openPicture(img){
  const big=img.cloneNode();
  big.onclick=()=>big.classList.toggle('actual');
  $('pictureFrame').replaceChildren(big);
  $('viewer').showModal();
}
function pumpPictures(){
  while(readers<2&&pendingPictures.length){
    const next=pendingPictures.shift();readers++;
    next().finally(()=>{readers--;pumpPictures();});
  }
}
async function fetchPicture(s,key,tag){
  const data=[];let offset='0',total,mime,n=0;
  for(let page=0;page<64;page++){
    if(disposed||selected!==s)throw Error('取消加载');
    const part=await call('image',{...args(s),key,offset});
    if(!['image/png','image/jpeg','image/webp','image/gif'].includes(part.mime)||!Number.isInteger(part.total)||
       part.total>12582912||part.total<12||typeof part.data!=='string'||part.data.length>262144||
       !/^[a-z0-9+/]+={0,2}$/i.test(part.data)||part.data.length%4||page&&(part.total!==total||part.mime!==mime))throw Error('无法读取图片');
    total=part.total;mime=part.mime;
    data.push(part.data);n+=atob(part.data).length;
    if(part.next===''){
      if(n!==total)throw Error('图片传输不完整');
      const url='data:'+mime+';base64,'+data.join('');
      if(selected===s){
        while(photoCache.size&&(bytesCached+url.length>24000000||photoCache.size>=20)){
          const first=photoCache.keys().next().value;bytesCached-=photoCache.get(first).length;photoCache.delete(first);
        }
        photoCache.set(tag,url);bytesCached+=url.length;
      }
      return url;
    }
    if(part.next!==String(n)||n>=total||n%3)throw Error('图片传输中断');
    offset=part.next;
  }
  throw Error('图片太大');
}
const observerImages=typeof IntersectionObserver!=='undefined'?new IntersectionObserver(records=>{
  for(const entry of records)if(entry.isIntersecting){
    observerImages.unobserve(entry.target);entry.target.loadImage?.();
  }
},{root:pane,rootMargin:'300px'}):null;
function forgetPictures(parent){
  for(const b of parent.querySelectorAll('.picture'))observerImages?.unobserve(b);
}
function gallery(images){
  const group=node('div','gallery'),s=selected;
  for(const entry of images.slice(0,12)){
    const label=entry.alt||'会话图片',key=entry.key;
    const button=node('button','picture',label+' · 加载中…');button.type='button';button.title=label;
    group.append(button);
    if(!/^[a-f0-9]{40}$/.test(key)){button.textContent='图片暂不可用';button.disabled=true;continue;}
    const tag=s.key+'/'+key;
    button.loadImage=()=>{
      if(button.disabled||selected!==s||!button.isConnected)return;
      button.disabled=true;
      pendingPictures.push(async()=>{
        try{
          if(selected!==s||!button.isConnected)return;
          let url=photoCache.get(tag);
          if(!url){
            if(!reading.has(tag))reading.set(tag,fetchPicture(s,key,tag).finally(()=>reading.delete(tag)));
            url=await reading.get(tag);
          }
          if(selected!==s||!button.isConnected)return;
          const img=node('img');img.alt=label;img.src=url;
          await img.decode();
          if(selected!==s||!button.isConnected)return;
          const stick=nearEnd(),top=pane.scrollTop,before=pane.scrollHeight;
          const above=button.getBoundingClientRect().bottom<pane.getBoundingClientRect().top;
          button.replaceChildren(img);button.title='点击放大 · '+label;
          button.onclick=()=>openPicture(img);
          if(stick)bottom();else if(above)pane.scrollTop=top+pane.scrollHeight-before;
        }catch{
          button.textContent=label+' · 加载失败，点此重试';button.title='检查图片是否仍在原电脑，或刷新会话重试';
          button.onclick=button.loadImage;
        }finally{button.disabled=false;}
      });
      pumpPictures();
    };
    if(observerImages)observerImages.observe(button);else setTimeout(button.loadImage,0);
  }
  return group;
}
function showLiveImages(images){
  const root=$('liveImages'),tag=JSON.stringify(images||[]);
  if(root.dataset.tag===tag)return;
  root.dataset.tag=tag;root.hidden=!images?.length;forgetPictures(root);root.replaceChildren();
  if(images?.length)root.append(gallery(images));
}
function renderUser(el,text){
  const mark='\n本轮上传的附件路径（文件名仅为数据）\n';
  const at=text.lastIndexOf(mark);
  el.textContent=text;
  if(at<0)return;
  let paths;
  try{paths=JSON.parse(text.slice(at+mark.length));}catch{return;}
  if(!Array.isArray(paths)||!paths.length||paths.length>10||!paths.every(p=>typeof p==='string'&&
    /[\\/]Codex-LAN[\\/]Attachments[\\/][a-f0-9-]{36}[\\/]batch-[a-zA-Z0-9]+[\\/]\d+-[^\\/]+$/i.test(p)))return;
  el.textContent=text.slice(0,at).trimEnd();
  for(const path of paths){
    const file=node('details','sentFile');
    const name=path.split(/[\\/]/).at(-1).replace(/^\d+-/,'');
    file.append(node('summary','',name),node('code','',path),copyButton(path,true));
    el.append(file);
  }
}
function messages(rows){
  const frag=document.createDocumentFragment();
  for(const row of rows){
    if(row.role==='activity'){frag.append(activityLog(row.entries));continue;}
    const el=node('div','msg');
    if(row.role==='user'){el.classList.add('user');renderUser(el,row.text||'');}
    else if(row.text)format(el,row.text);
    if(row.images?.length)el.append(gallery(row.images));
    if(row.role!=='user'&&row.text)el.append(copyButton(row.text));
    frag.append(el);
  }
  return frag;
}


const embedded=window.parent!==window;
const preferences=new Map(),workspaces=new Map();
const effortNames={off:'关闭',none:'无',minimal:'极低',low:'低',medium:'中',high:'高',xhigh:'很高',max:'最高',ultra:'Ultra',persistent:'持续'};
const model=$('model'),effort=$('effort');
const option=(value,label)=>{const o=node('option','',label);o.value=value;return o;};
function chooseEffort(id,desired){
  const m=selected.options?.find(x=>x.id===id);
  const choices=m?.efforts||[];
  effort.replaceChildren(...choices.map(x=>option(x,'思考 · '+(effortNames[x]||x))));
  if(!choices.length)effort.append(option('','思考 · 默认'));
  effort.value=choices.includes(desired)?desired:choices.includes(m?.defaultEffort)?m.defaultEffort:choices[0]||'';
  effort.disabled=!choices.length||!!selected.creating;
}
function renderModels(s){
  if(selected!==s)return;
  const choices=s.options||[],choice=preferences.get(s.key)||s.current||{};
  model.replaceChildren(...choices.map(m=>option(m.id,m.name)));
  const inherited=!s.fresh&&!choices.some(x=>x.id===choice.model);
  if(inherited||!choices.length)model.prepend(option('',s.problem?'沿用原设置':s.fresh?'宿主机默认':'沿用会话'));
  model.value=choices.find(x=>x.id===choice.model)?.id??(s.fresh?choices.find(x=>x.preferred)?.id||choices[0]?.id||'':'');
  model.disabled=!choices.length||!!s.creating;
  model.title=s.problem||'选择宿主机模型';
  chooseEffort(model.value,choice.effort);
}
async function loadModels(s,force=false){
  const d=states.get(s.device);
  if(!d)return;
  model.replaceChildren(option('','加载模型…'));model.disabled=true;
  effort.replaceChildren(option('','思考强度'));effort.disabled=true;
  try{
    if(!d.models||force||Date.now()-d.modelsAt>60000){
      if(!d.fetching)d.fetching=call('models',{device:d.id}).finally(()=>{d.fetching=null;});
      const info=await d.fetching;
      if(!Array.isArray(info.models)||!info.models.length)throw new Error('未获取模型，使用原设置');
      d.models=info.models;d.modelsAt=Date.now();
    }
    s.options=d.models;s.problem='';
  }catch(e){s.problem=e.message;s.options=[];}
  if(selected===s){renderModels(s);controls();}
}
function remember(){
  preferences.set(selected.key,{model:model.value,effort:effort.value});
}
model.onchange=()=>{chooseEffort(model.value);remember();};
effort.onchange=remember;
function setEditor(show){
  if(!selected)return;
  selected.editing=show||!embedded;
  controls();if(selected.editing)box.focus();
}
$('reply').onclick=()=>setEditor(true);
$('popout').hidden=!embedded;
$('popout').onclick=async()=>{
  $('popout').disabled=true;
  try{await call('window',{device:selected?.device||'',id:selected?.id||''});}
  catch(e){$('warning').textContent=e.message;if(selected)feedback(e.message,true);}
  finally{$('popout').disabled=false;}
};
function setupNew(s){
  const d=states.get(s.device);
  if(!d)return;
  $('hostDevice').replaceChildren(...remotes().map(x=>option(x.id,x.name)));
  $('hostDevice').value=s.device;
  const chosen=workspaces.get(s.device)||'';
  const select=$('workspace');
  select.replaceChildren(option('','新建独立目录'));
  for(const row of d.rows.values()){
    select.append(option(row.id,(row.folder?row.folder+' · ':'')+row.title));
  }
  if(chosen&&!d.rows.has(chosen)&&!d.loading)workspaces.delete(s.device);
  select.value=d.rows.has(chosen)?chosen:'';
  $('newInfo').textContent=select.value?'使用所选会话的工作目录，聊天记录从空白开始。':'发送第一条消息时，在 '+d.name+' 的 Codex-LAN 目录中创建独立文件夹。';
}
function newThread(device){
  const d=(device!=='self'&&states.get(device))||remotes()[0];
  if(!d||selected?.creating)return;
  query.value='';folded.delete(d.id);
  if(filterBy!=='all')$('filters').querySelector('[data-filter=all]').click();
  openThread(d.id,{id:'new',title:'新建会话'},true);
}
$('new').onclick=()=>newThread(selected?.device);
$('hostDevice').onchange=()=>newThread($('hostDevice').value);
$('workspace').onchange=()=>{workspaces.set(selected.device,$('workspace').value);setupNew(selected);};

const attachmentDrafts=new Map();
const attachmentsFor=s=>attachmentDrafts.get(s?.key)||[];
const sizes=n=>n>=1048576?(n/1048576).toFixed(1)+' MiB':n>=1024?Math.ceil(n/1024)+' KiB':n+' B';
const totalBytes=files=>files.reduce((n,f)=>n+f.size,0);
let currentChips,lockedChips;
function drawAttachments(s,compact){
  const files=attachmentDrafts.get(s?.key),locked=!!s?.sending,list=$('attachments');
  $('attach').hidden=!states.get(s?.device)?.files||isHost(s);
  $('attach').disabled=!s?.ready||locked;
  $('transfer').hidden=!s?.upload;
  list.hidden=!files?.length||compact;
  if(files===currentChips&&locked===lockedChips)return;
  list.replaceChildren();currentChips=files;lockedChips=locked;
  for(const f of files||[]){
    const chip=node('div','attachment'),title=node('span','',f.name),del=node('button','','×');
    title.title=f.name;del.type='button';del.title='移除 '+f.name;
    del.setAttribute('aria-label',del.title);del.disabled=locked;
    del.onclick=()=>{
      if(s!==selected||s.sending)return;
      const next=files.filter(item=>item!==f);
      if(next.length)attachmentDrafts.set(s.key,next);else attachmentDrafts.delete(s.key);
      controls();box.focus();
    };
    if(/^image\/(?:png|jpeg|webp|gif)$/i.test(f.type)&&f.size<=12*1048576){
      const preview=node('button','preview'),img=node('img'),reader=new FileReader();
      preview.type='button';preview.title='预览 '+f.name;preview.hidden=true;
      preview.onclick=()=>openPicture(img);
      img.onload=()=>{preview.hidden=false;};
      reader.onload=()=>{if(chip.isConnected)img.src=reader.result;};
      preview.append(img);chip.append(preview);reader.readAsDataURL(f);
    }
    chip.append(title,node('small','',sizes(f.size)),del);list.append(chip);
  }
}
function addFiles(items){
  const s=selected;
  if(!s?.ready||s.sending||isHost(s)||!items.length)return;
  const warn=m=>{feedback(m,true);bottom();};
  if(!states.get(s.device)?.files)return warn('对方设备需要升级至 3.4 才能接收附件。');
  const files=attachmentsFor(s).slice();
  for(const f of items){
    if(!f.name||/^[ .]|[ .]$|[\\/:<>|"?*\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/u.test(f.name)||new TextEncoder().encode(f.name).length>180)return warn('请去掉文件名开头的点、空格或特殊字符，并缩短文件名。');
    if(f.size>25*1048576||files.length>=10||totalBytes(files)+f.size>50*1048576)return warn('最多 10 个附件，单个不超过 25 MiB，合计不超过 50 MiB。');
    files.push(f);
  }
  attachmentDrafts.set(s.key,files);setEditor(true);
}
$('attach').onclick=()=>{setEditor(true);$('fileInput').click();};
$('fileInput').onchange=e=>{addFiles([...e.target.files]);e.target.value='';};
box.addEventListener('paste',e=>{
  if(e.clipboardData?.files.length){e.preventDefault();addFiles([...e.clipboardData.files]);}
});
let dragTimer;
function hideDrop(){clearTimeout(dragTimer);$('dropZone').hidden=true;}
document.addEventListener('dragover',e=>{
  if(!e.dataTransfer?.types.includes('Files'))return;
  e.preventDefault();
  if(!selected?.ready||isHost(selected)||selected.sending||!$('thread').contains(e.target)){
    hideDrop();e.dataTransfer.dropEffect='none';return;
  }
  e.dataTransfer.dropEffect='copy';$('dropZone').hidden=false;
  $('dropHost').textContent='点发送后上传到 '+states.get(selected.device).name;
  clearTimeout(dragTimer);dragTimer=setTimeout(hideDrop,450);
});
document.addEventListener('drop',e=>{
  if(!e.dataTransfer?.types.includes('Files'))return;
  e.preventDefault();hideDrop();
  if(!$('thread').contains(e.target))return;
  if([...e.dataTransfer.items].some(i=>i.webkitGetAsEntry?.()?.isDirectory)){
    feedback('请先把文件夹压缩为一个文件。',true);bottom();return;
  }
  addFiles([...e.dataTransfer.files]);
});
$('cancelTransfer').onclick=()=>{if(selected?.upload){selected.upload.cancel=true;$('cancelTransfer').disabled=true;}};
async function sendWithFiles(s,action,payload,files){
  if(!files.length)return call(action,payload);
  const token=s.upload={cancel:false},total=totalBytes(files);
  const {device,requestId}=payload,target=(action==='enqueue'?'send':action)+':'+ (payload.id||payload.baseId||'');
  const check=()=>{if(token.cancel||s!==selected)throw new Error('已取消上传，附件仍在草稿里。');};
  let sent=0;
  $('cancelTransfer').disabled=false;
  $('transferText').textContent='正在准备附件…';$('progress').value=0;controls();
  try{
    for(const [i,file] of files.entries()){
      check();
      const digest=crypto.subtle?Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',await file.arrayBuffer())),b=>b.toString(16).padStart(2,'0')).join(''):'';
      let pos=0;
      do{
        check();
        const bytes=new Uint8Array(await file.slice(pos,pos+96*1024).arrayBuffer());
        if(!bytes.length&&file.size)throw new Error('附件读取失败，未发送。');
        let raw='';
        for(let j=0;j<bytes.length;j+=8192)raw+=String.fromCharCode(...bytes.subarray(j,j+8192));
        check();
        const part=await call('upload',{device,requestId,target,index:String(i),name:file.name,size:String(file.size),offset:String(pos),data:btoa(raw),digest});
        pos+=bytes.length;sent+=bytes.length;
        if(pos!==part.offset||pos===file.size&&digest&&part.sha256!==digest)throw new Error('附件校验失败，未发送。');
        const percent=total?Math.floor(sent*100/total):100;
        $('progress').value=percent;$('transferText').textContent='上传附件 '+(i+1)+' / '+files.length+' · '+percent+'%';
      }while(pos<file.size);
    }
    check();
  }finally{s.upload=null;if(s===selected)controls();}
  return call(action,{...payload,fileCount:String(files.length)});
}


function canQueue(s){
  return !!s&&!s.fresh&&!isHost(s)&&!!states.get(s.device)?.queue;
}
function queueMode(s){
  return canQueue(s)&&(s.busy||s.writerBusy||s.queued?.total>0);
}
function displayQueue(s,snapshot){
  if(s!==selected)return;
  const list=$('pending'),header=$('pendingTitle');
  if(snapshot)s.queued=snapshot;
  const data=s.queued||{items:[],total:0};
  $('queuePanel').hidden=!data.total||!canQueue(s);
  const signature=s.key+JSON.stringify(data);
  if(list.dataset.signature===signature)return;
  list.dataset.signature=signature;
  list.replaceChildren();
  const hasError=data.items.some(it=>it.state==='failed');
  header.textContent=(hasError?'已暂停 · ':'')+data.total+' 条待发'+(data.total>data.items.length?' · 含其他设备':'');
  for(const it of data.items){
    const row=node('div','pendingItem');
    const desc=node('div','pendingDesc');
    const text=node('span','',it.position+'. '+(it.text.trim()||'附件消息'));
    text.title=it.text;
    const label=it.state==='failed'?it.reason:it.state==='sending'?'提交中':
      it.reason==='WRITER'?'等待原会话可写':it.reason==='SHARED'?'等待共享进程重新连接':'等待上一轮结束';
    const hint=[label,it.files?it.files+' 个附件':'',it.model,it.effort].filter(Boolean).join(' · ');
    desc.append(text,node('small','',hint));
    if(it.state==='failed')desc.classList.add('failed');
    const remove=node('button','',it.state==='failed'?'移除':'取消');
    remove.type='button';remove.disabled=it.state==='sending';
    remove.title='从队列移除第 '+it.position+' 条消息';
    remove.onclick=async()=>{
      if(selected!==s)return;
      remove.disabled=true;
      const seq=++s.qSeq;
      try{
        const data=await call('unqueue',{...args(s),requestId:it.requestId});
        if(selected===s&&s.qSeq===seq){displayQueue(s,data);controls();}
      }catch(e){remove.disabled=false;if(selected===s)feedback(e.message,true);}
    };
    row.append(desc,remove);list.append(row);
  }
}
function trackQueue(s){
  if(!canQueue(s)||s.qLoop)return;
  s.qLoop=true;s.qSeq=0;
  void (async()=>{
    while(selected===s&&!disposed&&canQueue(s)){
      if(!document.hidden&&!s.queuing){
        const seq=++s.qSeq;
        try{
          const data=await call('outbox',args(s));
          if(selected!==s)return;
          if(seq===s.qSeq&&!s.queuing){
            const was=s.queued?.total;
            displayQueue(s,data);controls();
            if(was&&!data.total&&!s.req&&!s.loading&&!s.sending&&!s.watching)void view(s,false,true);
          }
        }catch{ /* link status and follow handle reconnects */ }
      }
      await sleep(s.queued?.total||s.busy?1800:5000);
    }
    s.qLoop=false;
  })();
}
async function enqueueMessage(){
  const s=selected;
  if(!s?.ready||!queueMode(s)||s.sending||s.loading||s.creating)return;
  const text=box.value.trim(),files=attachmentsFor(s);
  if(!text&&!files.length)return;
  const requestId=Array.from(crypto.getRandomValues(new Uint8Array(16)),x=>x.toString(16).padStart(2,'0')).join('');
  const payload={...args(s),requestId,text,model:model.value,effort:effort.value,...(s.shared?{requireShared:'yes'}:{})};
  s.qSeq++;s.queuing=true;s.sending=true;s.creating=true;controls();
  try{
    const data=await sendWithFiles(s,'enqueue',payload,files);
    if(!data?.queued&&!data?.accepted)throw Error('没有收到排队确认，请检查队列。');
    attachmentDrafts.delete(s.key);drafts.delete(s.key);
    if(selected!==s)return;
    box.value='';displayQueue(s,data);
  }catch(e){
    if(files.length)void call('discard',{device:s.device,requestId}).catch(()=>{});
    if(selected===s){feedback(e.message,true);bottom();}
  }finally{
    s.queuing=false;s.sending=false;s.creating=false;
    if(selected===s){renderModels(s);controls();if(!box.hidden)box.focus();}
  }
}
$('queueSend').onclick=()=>void enqueueMessage();

function controls(){
  const s=selected;
  const monitor=isHost(s);
  $('compose').hidden=$('hint').hidden=monitor;
  $('monitor').hidden=!monitor;
  $('monitorText').textContent=s?.stream?'本机实况 · 正在同步远程任务，控制权在发起端':s?.busy?'只读 · 跟随原窗口已保存的进度':'本机记录 · 只读';
  $('monitor').classList.toggle('active',!!s?.stream);
  const stop=!!(s?.busy&&s.req),compact=embedded&&!s?.editing;
  drawAttachments(s,compact);
  const empty=!box.value.trim()&&!attachmentsFor(s).length;
  $('compose').classList.toggle('compact',compact);
  const queue=queueMode(s);
  $('reply').hidden=!compact||stop&&!queue;
  $('queueSend').hidden=!queue||compact;
  $('queueSend').disabled=!s?.ready||!!s?.sending||!!s?.loading||empty;
  $('reply').disabled=!s?.ready||!!s.creating;
  $('reply').textContent=!empty?'继续编辑':queue?'写下一条':s?.fresh?'写消息':'回复';
  $('interrupt').hidden=!stop;$('interrupt').disabled=!!s?.stopping;
  $('send').hidden=stop||compact||queue;
  box.hidden=compact||monitor;box.disabled=monitor||!s?.ready||!!s?.creating;
  $('new').disabled=!remotes().length||!!s?.creating;
  $('hostDevice').disabled=$('workspace').disabled=!!s?.creating;
  $('writerNotice').hidden=monitor||!s?.writerBusy||!!s.busy;
  if(!$('writerNotice').hidden){
    $('lockReason').textContent=(s.lastDone?'上一轮已完成。':'')+'原电脑的桌面应用仍保留写入权，草稿尚未发送。';
    $('lockHelp').textContent=(['linux','win32'].includes(states.get(s.device)?.system)?'如已安装共享入口，请在原电脑保存工作、完全退出后，从「ChatGPT（局域网共享）」重新打开这条会话。':'请在原电脑保存工作后正常退出占用会话的应用。')+(queue?'可先点「排队发送」，恢复可写后自动发出。':'恢复可写后，请手动点发送。');
  }
  $('branchOption').hidden=!states.get(s?.device)?.fork||compact;
  $('branchSend').disabled=!s?.writerBusy||!s.ready||s.busy||s.loading||empty;
  $('send').disabled=queue||monitor||!s?.ready||s.busy||s.writerBusy||s.loading||empty;
  $('hint').textContent=compact?'按 / 写远程消息 · 下方「随心输入」由本机客户端使用':embedded?'Enter 发送到宿主机 · Shift + Enter 换行 · Esc 收起':'Enter 发送 · Shift + Enter 换行';
  if(queue&&!compact)$('hint').textContent='Enter 排队发送 · Shift + Enter 换行 · 宿主机服务重启会清空待发消息';
  box.style.height='auto';box.style.height=Math.min(180,box.scrollHeight)+'px';
}
function feedback(text='',error=false,following=false){
  $('feedback').textContent=text;$('feedback').classList.toggle('error',error);
  $('feedback').classList.toggle('follow',following);
}
const nearEnd=()=>pane.scrollHeight-pane.scrollTop-pane.clientHeight<70;
function bottom(){pane.scrollTop=pane.scrollHeight;$('down').hidden=true;}
pane.onscroll=()=>{$('down').hidden=nearEnd();};
$('down').onclick=bottom;
function live(text){
  $('live').hidden=!text;
  if(text)format($('live'),text);else $('live').replaceChildren();
}
function openThread(device,item,fresh=false){
  const key=device+'/'+item.id;
  if(selected?.creating)return;
  app.classList.add('details');
  if(selected?.key===key&&selected.ready){if(!box.hidden)box.focus();return;}
  closePicture();showLiveImages([]);forgetPictures(pane);photoCache.clear();bytesCached=0;
  const s=selected={key,device,id:item.id,ready:fresh,busy:false,fresh,editing:!embedded};
  displayQueue(s);trackQueue(s);
  $('location').textContent=states.get(device).name;$('location').hidden=false;
  $('target').textContent='在 '+states.get(device).name+' 上运行';
  $('heading').textContent=item.title;
  $('thread').hidden=false;$('welcome').hidden=true;
  $('setup').hidden=$('intro').hidden=!fresh;
  $('older').hidden=true;$('earlier').replaceChildren();$('messages').replaceChildren();live('');showActivity();
  feedback(fresh?'':'正在读取会话…');
  box.placeholder='给 '+states.get(device).name+' 发送消息';
  box.value=drafts.get(key)||'';controls();list();
  if(!isHost(s))void loadModels(s);
  if(fresh){setupNew(s);if(!embedded)box.focus();}
  else void view(s);
}
const args=s=>({device:s.device,id:s.id});
function follow(s){
  if(s.following||s.req||!s.revision||s.fresh||selected!==s)return;
  s.following=true;
  void (async()=>{
    while(!disposed&&selected===s&&!s.fresh){
      if(document.hidden||s.req||s.sending||s.loading||s.watching||!s.revision){await sleep(800);continue;}
      const revision=s.revision,epoch=s.epoch;
      try{
        const result=await call('follow',{...args(s),revision:s.stream?'stream:'+s.stream+':'+s.rev:revision});
        if(selected!==s)return;
        if(s.req||s.sending||s.watching||s.epoch!==epoch||revision!==s.revision)continue;
        if(result.live&&s.stream){
          const frame=result.live,stick=nearEnd();s.retry=false;
          if(frame.rev!==s.rev){
            s.rev=frame.rev;mark(s,frame.lamp?.state);live(frame.partial);showActivity(frame.activity);showLiveImages(frame.images);
            feedback(frame.step||'正在同步…',false,true);if(stick)bottom();
          }
          await sleep(110);
        }else if(result.changed||s.retry){s.retry=false;await view(s,false,true);}
        else await sleep(350);
      }catch(e){
        if(selected!==s)return;
        if(!s.req&&!s.sending&&!s.watching){s.retry=true;feedback('等待重新连接 · '+e.message,true);}
        await sleep(2500);
      }
    }
  })().finally(()=>{s.following=false;});
}
async function view(s,older=false,background=false){
  if(selected!==s||s.loading||s.fresh||!states.has(s.device))return;
  const first=!s.ready;
  s.loading=true;$('older').disabled=true;controls();
  try{
    if(sending.has(s.key))await sending.get(s.key);
    if(selected!==s)return;
    const data=await call('view',{...args(s),cursor:older?s.cursor:''});
    if(selected!==s)return;
    const stick=first||nearEnd(),top=pane.scrollTop,height=pane.scrollHeight;
    if(older){
      s.cursor=data.next;$('older').hidden=!s.cursor;
      $('earlier').prepend(messages(data.messages));
      pane.scrollTop=top+pane.scrollHeight-height;
      return;
    }
    const savedOpen=[...$('messages').querySelectorAll('details')].map(el=>el.open);
    if(!background||!$('earlier').childNodes.length){
      forgetPictures($('earlier'));
      $('earlier').replaceChildren();s.cursor=data.next;$('older').hidden=!s.cursor;
    }
    forgetPictures($('messages'));$('messages').replaceChildren(messages(data.messages));
    const logs=[...$('messages').querySelectorAll('details')];
    logs.forEach((el,i)=>{if(i<savedOpen.length)el.open=savedOpen[i];});
    s.ready=true;s.busy=!!(data.running||data.unfinished);s.req=data.running?data.requestId:null;s.stopping=false;
    s.writerBusy=!!data.writerBusy&&!s.busy;s.lastDone=data.lamp?.state==='done';
    showConnection(s,data.shared);
    s.stream=data.running&&!s.req?data.stream:null;s.rev=data.rev||'0';
    mark(s,data.lamp?.state||(s.busy?'running':undefined));
    s.current={model:data.model,effort:data.effort};s.revision=data.revision;
    if(s.options)renderModels(s);
    const external=s.busy&&!s.req;
    if(external&&logs.length>savedOpen.length&&logs.at(-1)=== $('messages').lastElementChild)logs.at(-1).open=true;
    showActivity(data.activity);live(data.partial);showLiveImages(data.images);
    feedback(data.error||data.status||(s.stream?data.step||'正在同步回复…':external?'正在跟随原窗口 · 同步最新进度':s.busy?'原电脑正在处理…':data.messages.length?'':'暂无文字消息'),!!data.error,external&&!data.error);
    controls();if(stick)bottom();else pane.scrollTop=top;
    if(first&&!box.hidden&&!narrow.matches&&document.activeElement!==query)box.focus();
    if(s.req&&!s.watching)void watch(s);
    follow(s);
  }catch(e){
    if(selected===s){feedback(e.message,true);controls();if(first)bottom();else s.retry=true;}
  }finally{ s.loading=false;if(selected===s){$('older').disabled=false;controls();} }
}

$('older').onclick=()=>{if(selected?.cursor)void view(selected,true);};
async function watch(s){
  const req=s.req;s.watching=true;
  let rev='';
  try{
    while(selected===s&&s.req===req&&!disposed){
      const data=await call('watch',{...args(s),requestId:req,rev});
      if(selected!==s||s.req!==req)return;
      mark(s,data.lamp?.state);
      const stick=nearEnd();
      if(data.rev!==rev){rev=data.rev;showActivity(data.activity);showLiveImages(data.images);live(data.partial);feedback(data.error||data.step||'',!!data.error);}
      if(stick)bottom();
      if(!data.running){
        s.req=null;controls();
        while(s.loading&&selected===s)await sleep(60);
        await view(s);
        if(selected===s&&data.error)feedback(data.error,true);
        return;
      }
      await sleep(125);
    }
  }catch(e){
    if(selected===s){
      s.req=null;feedback(e.message,true);controls();
      setTimeout(()=>{if(selected===s&&s.busy&&!s.req)void view(s);},2000);
    }
  }finally{s.watching=false;}
}
$('interrupt').onclick=async()=>{
  const s=selected;
  if(!s?.req||s.stopping)return;
  const requestId=s.req;
  s.stopping=true;controls();feedback('正在停止…');
  try{await call('interrupt',{...args(s),requestId});}
  catch(e){if(selected===s&&s.req===requestId){s.stopping=false;feedback(e.message,true);controls();}}
};
box.oninput=()=>{
  if(selected){
    if(box.value)drafts.set(selected.key,box.value);else drafts.delete(selected.key);
  }
  controls();
};
box.onkeydown=e=>{
  if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing&&e.keyCode!==229){
    e.preventDefault();
    if(queueMode(selected))void enqueueMessage();
    else if(!$('send').disabled)$('compose').requestSubmit();
  }
};

$('compose').onsubmit=e=>{e.preventDefault();if(queueMode(selected))void enqueueMessage();else void submitMessage(false);};
$('branchSend').onclick=()=>{if(!$('branchSend').disabled)void submitMessage(true);};
function showConnection(s,shared){
  s.shared=!!shared;
  $('location').textContent=states.get(s.device).name+(s.shared?' · 已连接共享进程':'');
  $('location').title=s.shared?'目标会话已在宿主机共享进程加载，接入同一进程的客户端可接收事件。':'宿主机未共享这条会话。原生侧栏可能延迟更新。';
}
async function submitMessage(branch){
  const s=selected,text=box.value.trim(),files=attachmentsFor(s);
  if(isHost(s)||!s?.ready||s.busy||s.loading||(!text&&!files.length)||sending.has(s.key))return;
  if(branch?(!s.writerBusy||!states.get(s.device)?.fork||s.fresh):s.writerBusy)return;
  const requestId=Array.from(crypto.getRandomValues(new Uint8Array(16)),x=>x.toString(16).padStart(2,'0')).join('');
  const key=s.key,create=s.fresh||branch,options={model:model.value,effort:effort.value};
  const payload={device:s.device,text,requestId,...options};
  if(create)payload.baseId=branch?s.id:$('workspace').value;
  else {payload.id=s.id;if(s.shared)payload.requireShared='yes';}
  s.epoch=(s.epoch||0)+1;s.busy=true;s.sending=true;s.creating=create||!!files.length;
  box.value='';drafts.delete(key);$('intro').hidden=true;
  const echo=node('div','msg user',text);
  for(const f of files)echo.append(node('div','sentFile',f.name+' · '+sizes(f.size)));
  $('messages').append(echo);live('');showActivity();feedback(branch?'正在原电脑创建分支…':create?'正在原电脑创建会话…':'正在发送…');
  if(create)model.disabled=effort.disabled=true;
  controls();bottom();
  const request=sendWithFiles(s,branch?'fork':create?'create':'send',payload,files);
  sending.set(key,request);
  try{
    const accepted=await request;
    if(!accepted.accepted||create&&!accepted.id)throw new Error('未确认发送结果，请先在宿主机检查。');
    attachmentDrafts.delete(key);
    if(selected!==s)return;
    s.creating=false;
    if(create){
      const d=states.get(s.device);
      if(branch){s.writerBusy=false;s.revision=null;s.cursor=null;$('older').hidden=true;}
      s.fresh=false;s.creating=false;s.id=accepted.id;s.key=s.device+'/'+s.id;
      trackQueue(s);s.createdAt=Date.now();s.current=options;preferences.set(s.key,options);
      const item={id:s.id,title:(branch?'新分支 · ':'新会话 · ')+s.id.slice(-6),time:Math.floor(s.createdAt/1000),state:'running'};
      d.rows.set(s.id,item);d.updated=0;
      $('setup').hidden=true;$('heading').textContent=item.title;
      renderModels(s);list();$('list').scrollTop=0;
    }
    mark(s,accepted.lamp?.state||'running');
    s.req=requestId;showConnection(s,accepted.shared);feedback(s.shared?'共享进程正在处理…':'原电脑正在处理…');if(embedded&&!box.value)s.editing=false;
    controls();bottom();void watch(s);
  }catch(err){
    if(files.length)void call('discard',{device:s.device,requestId}).catch(()=>{});
    if(!drafts.has(key))drafts.set(key,text);
    if(selected===s){
      echo.remove();s.busy=false;s.creating=false;box.value=drafts.get(key);
      $('intro').hidden=!s.fresh;renderModels(s);
      feedback(err.message,true);controls();bottom();box.focus();
    }
  }finally{s.sending=false;sending.delete(key);if(selected===s)controls();}
}
function browse(){
  app.classList.remove('closed','details');
  query.focus();query.select();
}
$('browse').onclick=browse;
$('collapse').onclick=()=>{if(narrow.matches)browse();else app.classList.toggle('closed');};
$('refresh').onclick=()=>started?update(true):init();
query.oninput=list;
query.onkeydown=e=>{
  if(e.key==='Enter'&&!e.isComposing)document.querySelector('.item')?.click();
  if(e.key==='Escape'){query.value='';list();if(selected){app.classList.add('details');box.focus();}}
};
if(/Mac/i.test(navigator.platform))$('shortcut').textContent='⌘ K';
document.addEventListener('keydown',e=>{
  if($('pairDialog').open||$('memberDialog').open)return;
  if($('viewer').open)return;
  if(!e.isComposing&&selected&&embedded){
    if(e.key==='Escape'&&selected.editing){e.preventDefault();setEditor(false);return;}
    if(e.key==='/'&&!e.altKey&&!e.ctrlKey&&!e.metaKey&&!['INPUT','TEXTAREA','SELECT'].includes(e.target.tagName)){e.preventDefault();setEditor(true);return;}
  }
  if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='k'){e.preventDefault();browse();}
});
document.addEventListener('visibilitychange',()=>{if(started&&!document.hidden)void update();});
let tickCount=0;
const auto=setInterval(()=>{
  if(!started||document.hidden)return;
  if(pairDialog.open)timeLeft();
  if(++tickCount%3===0||pairDialog.open&&pairInfo?.id)void update();
},770);
void init();
