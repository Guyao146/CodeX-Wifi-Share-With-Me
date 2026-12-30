import {execFileSync} from 'node:child_process';
import {join} from 'node:path';
import {writeFileSync,renameSync,existsSync} from 'node:fs';
import {randomBytes} from 'node:crypto';
import {runtimeRoot} from './native.mjs';


// A diagnostic hint only. Windows can also apply port, interface and policy
// restrictions. Do not change rules or print process paths and network names.
export function pairingNetworkSummary(){
  if(process.platform!=='win32')return;
  const ps=join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
  const script=[
    "$ErrorActionPreference='Stop'",
    "$profiles=@(Get-NetConnectionProfile | ForEach-Object { [string]$_.NetworkCategory } | Sort-Object -Unique)",
    "$serviceId=(Get-NetTCPConnection -LocalAddress '127.0.0.1' -LocalPort 46884 -State Listen | Select-Object -First 1).OwningProcess",
    "$exe=(Get-Process -Id $serviceId).Path",
    "if(-not $exe -or (Split-Path -Leaf $exe) -ne 'node.exe'){throw 'runtime'}",
    "$blocks=@(Get-NetFirewallApplicationFilter -Program $exe -PolicyStore ActiveStore -ErrorAction SilentlyContinue | Get-NetFirewallRule | Where-Object { $_.Enabled -eq 'True' -and $_.Direction -eq 'Inbound' -and $_.Action -eq 'Block' })",
    "[pscustomobject]@{profiles=$profiles;blocks=$blocks.Count} | ConvertTo-Json -Compress"
  ].join('\n');
  try{
    const info=JSON.parse(execFileSync(ps,['-NoLogo','-NoProfile','-NonInteractive','-Command',script],
      {windowsHide:true,timeout:9000,encoding:'utf8',stdio:['ignore','pipe','ignore']}));
    const profiles=info.profiles.filter(s=>['Public','Private','DomainAuthenticated'].includes(s));
    console.log('Windows 网络类型',profiles.join(' / ')||'未知');
    if(info.blocks>0)console.log('检测到服务所用 Node.js 的入站阻止规则，请核对适用网络和端口。');
    else console.log('没有查到 Node.js 专用入站阻止规则，端口是否可达仍需两端配对验证。');
  }catch{console.log('无法读取 Windows 网络或防火墙摘要。');}
}

export function buildWindows(dir,home){
  const root=runtimeRoot(home,true);
  const system=process.env.SystemRoot;
  const compiler=join(system,'Microsoft.NET','Framework64','v4.0.30319','csc.exe');
  const source=join(dir,'plugins','codex-lan','WindowsLauncher.cs');
  if(!existsSync(compiler))throw Error('请检查 Windows .NET Framework 4 的编译器。');
  const opts={windowsHide:true,timeout:30000,encoding:'utf8',cwd:root};
  const suffix=randomBytes(6).toString('hex');
  for(const role of ['CodexLanCli','CodexLanDesktop']){
    const file=join(root,role+'.exe'),tmp=join(root,role+'-'+suffix+'.exe');
    const args=role==='CodexLanDesktop'?['/target:winexe','/define:DESKTOP']:['/target:exe'];
    execFileSync(compiler,['/nologo','/codepage:65001','/optimize+','/reference:System.Windows.Forms.dll',...args,'/out:'+tmp,source],opts);
    renameSync(tmp,file);
  }
  const temp=join(root,'node-'+suffix+'.tmp');
  writeFileSync(temp,process.execPath,{flag:'wx'});renameSync(temp,join(root,'node-path.txt'));
  return root;
}
export function setupWindows(dir){
  const root=buildWindows(dir);
  const target=join(root,'CodexLanDesktop.exe');
  execFileSync(target,['--check'],{windowsHide:true,timeout:22000});
  const script=[
    "$ErrorActionPreference='Stop'",
    "$app=Get-AppxPackage -Name OpenAI.Codex | Select-Object -First 1",
    "$icon=Join-Path $app.InstallLocation 'app\\ChatGPT.exe'",
    "$w=New-Object -ComObject WScript.Shell",
    "foreach($where in 'Programs','DesktopDirectory'){",
    "$folder=[Environment]::GetFolderPath($where)",
    "if(!$folder -or !(Test-Path -LiteralPath $folder)){continue}",
    "$lnk=$w.CreateShortcut((Join-Path $folder 'ChatGPT（局域网共享）.lnk'))",
    "$lnk.TargetPath=$env:LAN_DESKTOP_TARGET",
    "$lnk.WorkingDirectory=Split-Path -Parent $env:LAN_DESKTOP_TARGET",
    "$lnk.IconLocation=$icon+',0'",
    "$lnk.Description='使用本机共享执行进程打开 ChatGPT 和 Codex'",
    "$lnk.Save()","}"
  ].join('\n');
  const ps=join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
  execFileSync(ps,['-NoLogo','-NoProfile','-NonInteractive','-Command',script],
    {windowsHide:true,timeout:22000,env:{...process.env,LAN_DESKTOP_TARGET:target}});
  console.log('已添加「ChatGPT（局域网共享）」快捷方式。请正常退出后用该入口重新启动。');
}
