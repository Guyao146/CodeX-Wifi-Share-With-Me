import {join,dirname,isAbsolute,basename} from 'node:path';
import {homedir} from 'node:os';
import {mkdirSync,lstatSync,realpathSync,readFileSync,writeFileSync,mkdtempSync,renameSync,
  accessSync,constants,chmodSync,readdirSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {randomBytes} from 'node:crypto';

const win=process.platform==='win32';
function privateDirectory(path,create=false){
  if(create)try{mkdirSync(path,{mode:0o700});}catch(e){if(e.code!=='EEXIST')throw e;}
  const s=lstatSync(path);
  if(!s.isDirectory()||s.isSymbolicLink()||(!win&&(s.uid!==process.getuid()||(s.mode&0o077)!==0))||realpathSync(path)!==path)
    throw Error('请检查局域网会话目录的所有者和权限。');
  return path;
}
export function runtimeRoot(home=homedir(),create=false){
  if(!win&&process.platform!=='linux'||!isAbsolute(home)||win&&!/^[a-z]:[\\/]/i.test(home))throw Error('请使用 Windows 或 Linux 本地用户目录。');
  const root=privateDirectory(join(home,'.codex-lan','v3'));
  return privateDirectory(join(root,'native'),create);
}
export function uniqueEndpoint(home=homedir()){
  const root=runtimeRoot(home,true);
  if(Buffer.byteLength(join(root,'run-XXXXXX','app.sock'))>103)throw Error('本机用户目录路径太长。');
  const dir=mkdtempSync(join(root,'run-'));
  if(win){
    // The CLI verifies the socket's parent DACL. Only restrict this new, empty directory.
    const script=[
      "$ErrorActionPreference='Stop'",
      "$uid=[Security.Principal.WindowsIdentity]::GetCurrent().User",
      "$acl=New-Object Security.AccessControl.DirectorySecurity",
      "$acl.SetAccessRuleProtection($true,$false)",
      "$acl.SetOwner($uid)",
      "$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($uid,'FullControl','ContainerInherit,ObjectInherit','None','Allow'))",
      "Set-Acl -LiteralPath $env:LAN_SOCKET_DIRECTORY -AclObject $acl"
    ].join('\n');
    execFileSync(join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'),
      ['-NoProfile','-NonInteractive','-Command',script],
      {windowsHide:true,timeout:12000,env:{...process.env,LAN_SOCKET_DIRECTORY:dir}});
  }
  return {dir,root,path:join(dir,'app.sock')};
}
export function checkedSocket(path){
  try{
    privateDirectory(dirname(path));
    if(win)return readdirSync(dirname(path)).includes('app.sock')&&basename(path)==='app.sock'?path:undefined;
    const entry=lstatSync(path);
    if(entry.uid!==process.getuid())return;
    const real=realpathSync(path);
    // Some CLI builds atomically publish an alias to a separate private socket.
    if(real!==path){
      if(!entry.isSymbolicLink())return;
      privateDirectory(dirname(real));
    }
    const st=lstatSync(real);
    if(st.uid===process.getuid()&&st.isSocket())return real;
  }catch{}
}
export function announce({root,dir,path}){
  if(!checkedSocket(path))throw Error('无法验证本机共享接口。');
  const tmp=join(dir,'ready');
  writeFileSync(tmp,basename(dir),{flag:'wx',mode:0o600});
  renameSync(tmp,join(root,'current'));
}
export function desktopSocket(home=homedir()){
  if(!win&&process.platform!=='linux')return;
  try{
    const root=runtimeRoot(home),file=join(root,'current'),s=lstatSync(file);
    if(!s.isFile()||s.isSymbolicLink()||!win&&(s.uid!==process.getuid()||(s.mode&0o077))||s.size>40)return;
    const name=readFileSync(file,'utf8');
    if(!/^run-[a-zA-Z0-9]{6}$/.test(name))return;
    return checkedSocket(join(root,name,'app.sock'));
  }catch{}
}
const quote=s=>"'"+s.replaceAll("'","'\\''")+"'";
function atomic(file,body,mode){
  const tmp=file+'.'+randomBytes(8).toString('hex');
  writeFileSync(tmp,body,{mode,flag:'wx'});chmodSync(tmp,mode);renameSync(tmp,file);
}
// Optional launcher. Do not edit the vendor's package, .desktop file, or global environment.
export function setupDesktop(cli,dir,home=homedir()){
  const root=runtimeRoot(home,true),wrapper=join(root,'codex'),launch=join(root,'start.sh');
  const adapter=join(dir,'plugins','codex-lan','relay.mjs');
  const desktop=['/usr/bin/chatgpt','/usr/lib/chatgpt/ChatGPT','/usr/bin/codex-desktop','/opt/codex-desktop/start.sh']
    .find(file=>{try{accessSync(file,constants.X_OK);return true;}catch{return false;}});
  if(!desktop)throw Error('找不到支持的 ChatGPT 或 Codex 桌面启动器。');
  if(!isAbsolute(cli)||realpathSync(cli)===wrapper||/[\r\n"%\x60$\\]/.test(launch))throw Error('请检查本机程序路径。');
  accessSync(cli,constants.X_OK);accessSync(adapter,constants.R_OK);
  const node=quote(process.execPath),bin=quote(cli);
  atomic(wrapper,'#!/bin/sh\nunset CODEX_CLI_PATH\n'+
    'for arg do\n  if [ "$arg" = app-server ]; then\n    exec '+node+' '+quote(adapter)+' '+bin+' "$@"\n  fi\ndone\n'+
    'exec '+bin+' "$@"\n',0o700);
  atomic(launch,'#!/bin/sh\nexport CODEX_CLI_PATH='+quote(wrapper)+'\nexec '+quote(desktop)+' "$@"\n',0o700);
  const menu=join(home,'.local','share','applications');
  mkdirSync(menu,{recursive:true,mode:0o755});
  const entry=join(menu,'codex-lan-shared-chatgpt.desktop');
  atomic(entry,'[Desktop Entry]\nType=Application\nName=ChatGPT（局域网共享）\n'+
    'Comment=在当前用户的本机共享进程中打开桌面应用\nExec="'+launch+'"\n'+
    'Icon=chatgpt\nTerminal=false\nCategories=Development;\n',0o644);
  console.log('已添加「ChatGPT（局域网共享）」入口。原入口不变。');
  console.log('保存工作并正常退出桌面应用后，使用新入口启动。');
}
