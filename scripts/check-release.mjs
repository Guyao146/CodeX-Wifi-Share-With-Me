import {readdirSync,readFileSync,lstatSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import assert from 'node:assert/strict';

const root=fileURLToPath(new URL('../',import.meta.url));
const allowed=new Set([
  '.agents/plugins/marketplace.json','.gitattributes','.gitignore','README.md','SECURITY.md','AGENTS.md','LICENSE',
  'Check.cmd','Install.cmd','Join.cmd','Start.cmd','Stop.cmd','Upgrade-v2.cmd',
  'lan.mjs','package-lock.json','package.json','scripts/check-release.mjs','scripts/setup.mjs','test/setup.test.mjs','test/pair.test.mjs','test/devices.test.mjs',
  'test/auto.test.mjs','test/flows.test.mjs','test/status.test.mjs','test/live.test.mjs','test/files.test.mjs','test/desktop.test.mjs','test/queue.test.mjs',
  ...['activity.mjs','client.mjs','conversation.mjs','files.mjs','queue.mjs','shared.mjs','ws.cjs','native.mjs','relay.mjs','windows.mjs','WindowsLauncher.cs','group.mjs','pair.mjs','devices.mjs','host.cjs','link.mjs','mcp.json','mcp.mjs',
    'notify.mjs','signals.mjs','pictures.mjs','panel.html','plugin.json','render.mjs','service.mjs','signin.mjs','theme.css','transport.js','ui.js']
    .map(name=>'plugins/codex-lan/'+name)
]);
let count=0;
function visit(prefix=''){
  for(const name of readdirSync(join(root,prefix))){
    if(!prefix&&(name==='.git'||name==='node_modules'))continue;
    const path=prefix+name,file=join(root,path),meta=lstatSync(file);
    assert(!meta.isSymbolicLink(),'不允许符号链接 '+path);
    if(meta.isDirectory()){visit(path+'/');continue;}
    assert(allowed.delete(path)&&meta.isFile(),'请检查未登记的发布文件 '+path);
    const content=readFileSync(file,'utf8');
    const forbidden=[
      /\x00/,/\b[0-9a-f]{64}\b/i,/-----BEGIN [A-Z ]*PRIVATE KEY-----/,
      /["'](?:token|secret|privateKey|password)["']\s*:\s*["'][^"']+["']/i,
      /(?:[A-Z]:[\\/]Users[\\/]|\/Users\/|\/home\/)[\w.-]+[\\/]/i,
      /\b(?:sk-(?:proj-)?[a-zA-Z0-9_-]{20,}|ghp_\w{30,}|eyJ[\w-]{15,}\.[\w-]{15,}\.)/
    ];
    for(const pattern of forbidden)assert(!pattern.test(content),'检查可能包含本地信息的文件 '+path);
    if(path.endsWith('.json'))JSON.parse(content);
    count++;
  }
}
visit();assert.equal(allowed.size,0,'缺少文件 '+[...allowed].join(', '));
console.log('已核对 '+count+' 个源码文件。提交前还应人工检查 git diff --cached。');
