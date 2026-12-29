// Build a new, small public record. Never serialize an app-server item.
const timings=(x,start,end)=>{
  const ms=x.durationMs??((end??x.completedAtMs)-(start??x.startedAtMs));
  return Number.isFinite(ms)&&ms>0&&ms<86400000?Math.round(ms):undefined;
};
const safeName=x=>typeof x==='string'&&/^[a-zA-Z0-9_.-]{1,60}$/.test(x)?x:'';
const count=(n,unit)=>Number.isSafeInteger(n)&&n>=0?n+' '+unit:'';
const names=new Map([
  ['commandExecution','运行命令'],['fileChange','编辑文件'],['webSearch','搜索网页'],
  ['mcpToolCall','调用 MCP 工具'],['dynamicToolCall','调用工具'],['collabAgentToolCall','协作任务'],
  ['imageView','查看图片'],['imageGeneration','生成图片'],['contextCompaction','整理上下文'],
  ['subAgentActivity','子任务'],['sleep','等待'],['functionCallOutput','工具返回']
]);
const commands=new Map([['read','读取文件'],['listFiles','列出目录'],['search','搜索项目']]);

export function entry(x,{running=false,start,end}={}){
  if(!x)return;
  if(x.type==='agentMessage'&&x.phase==='commentary'&&!running&&typeof x.text==='string'&&x.text)
    return {note:x.text.length>1800?x.text.slice(0,1800)+'…':x.text};
  let label=names.get(x.type);
  if(!label||x.type==='functionCallOutput'&&x.kind!=='toolResult')return;
  const detail=[];
  if(x.type==='commandExecution'){
    label=commands.get(x.commandActions?.[0]?.type)||label;
    if(Number.isInteger(x.exitCode))detail.push('退出码 '+x.exitCode);
  }else if(x.type==='fileChange'&&Array.isArray(x.changes)){
    for(const [type,title] of [['add','新增'],['update','修改'],['delete','删除']]){
      const n=x.changes.filter(c=>c.kind?.type===type).length;
      if(n)detail.push(title+' '+count(n,'个文件'));
    }
    if(!detail.length&&x.changes.length)detail.push(count(x.changes.length,'个文件'));
  }else if(['mcpToolCall','dynamicToolCall','collabAgentToolCall','functionCallOutput'].includes(x.type)){
    const name=[safeName(x.server??x.namespace),safeName(x.tool??x.name)].filter(Boolean).join(' / ');
    if(name)label=name;
    const n=x.result?.content?.length??x.contentItems?.length;
    if(Number.isSafeInteger(n))detail.push(count(n,'项返回内容'));
  }
  const state=running?'running':x.status==='declined'?'declined':
    x.status==='failed'||x.success===false||x.error||Number.isInteger(x.exitCode)&&x.exitCode!==0?'failed':
    x.status==='inProgress'?'unknown':'done';
  return {label,state,detail:detail.join('，'),ms:timings(x,start,end)};
}
export function timeline(entries){
  const list=[];
  let size=0;
  for(const item of entries.slice().reverse()){
    size+=item.note?.length||180;
    if(list.length>=120||size>22000){
      list.unshift({note:'较早的执行记录未传输，请在原电脑查看。'});break;
    }
    list.unshift(item);
  }
  return list;
}
export function track(){
  const entries=new Map(),starts=new Map();
  let serial=0;
  return {
    observe(p,running){
      const x=p.item;
      const itemKey=x?.type+':'+(x?.id??++serial);
      const data=entry(x,{running,start:starts.get(itemKey),end:p.completedAtMs});
      if(!data)return false;
      if(running)starts.set(itemKey,p.startedAtMs);
      else starts.delete(itemKey);
      entries.set(itemKey,data);
      if(entries.size>121){const key=entries.keys().next().value;entries.delete(key);starts.delete(key);}
      return true;
    },
    snapshot:()=>timeline([...entries.values()])
  };
}
