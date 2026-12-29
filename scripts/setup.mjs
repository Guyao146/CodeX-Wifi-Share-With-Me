import {existsSync, lstatSync, readFileSync} from 'node:fs';
import {join, dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {homedir} from 'node:os';
import {base, local, settings} from '../plugins/codex-lan/client.mjs';
import host from '../plugins/codex-lan/host.cjs';
import {message} from '../plugins/codex-lan/conversation.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const readVersion = dir => JSON.parse(readFileSync(join(dir,'plugins/codex-lan/plugin.json'),'utf8')).version;

export function plan({previous, legacy, group, external, first, fromV2, oidc}) {
  if (first && (previous || group || legacy || external || fromV2))
    throw Error('已有设备组或指定了其他安装方式，请移除 --first。');
  if (previous?.until && !oidc) throw Error('升级需要沿用原来的 OpenAI 登录设置。');
  if (previous && !!previous.until !== !!oidc) throw Error('请沿用现有安装的身份验证方式。');
  if (previous && !!previous.external !== !!external)
    throw Error('外部设备组文件设置已变化，请核对 CODEX_LAN_GROUP_FILE。');
  if (fromV2 || previous?.fromV2) {
    if (!legacy || external || (previous && !previous.fromV2))
      throw Error('无法沿用已有的 2.0 设备组，请核对原安装。');
    return 'legacy';
  }
  if (external || group) return previous ? 'upgrade' : 'join';
  if (previous) throw Error('本机缺少原设备组文件，请恢复原文件。');
  if (first) return 'first';
  return legacy ? 'confirm-legacy' : 'need-group';
}

function run(...args) {
  const r = spawnSync(process.execPath, args, {cwd:root, stdio:'inherit', windowsHide:true});
  if (r.error || r.status !== 0) throw Error('上一步未成功，安装流程已停止。');
}

async function main() {
  const flags = new Set(process.argv.slice(2));
  if ([...flags].some(f => !['--check','--apply','--first','--from-v2','--desktop'].includes(f))
    || flags.has('--apply') && flags.has('--check'))
    throw Error('用法 node scripts/setup.mjs [--check | --apply] [--first | --from-v2] [--desktop]');
  const [major, minor] = process.versions.node.split('.').map(Number);
  if (major < 22 || major === 22 && minor < 13) throw Error('需要 Node.js 22.13 或更新版本。');
  const desktop = flags.has('--desktop');
  if (desktop && !['win32','linux'].includes(process.platform))
    throw Error('此系统请省略 --desktop，使用普通模式。');
  if (process.platform === 'linux' && !process.env.CODEX_LAN_CLI) {
    const bundled = ['/usr/lib/chatgpt/resources/codex','/usr/lib/codex/resources/codex'].find(existsSync);
    if (bundled) process.env.CODEX_LAN_CLI = bundled;
  }
  const previous = existsSync(join(base,'config.json')) ? settings() : null;
  const external = process.env.CODEX_LAN_GROUP_FILE;
  const keyPath = external ? resolve(external) : join(base,'devices.key');
  const group = existsSync(keyPath);
  const mode = plan({previous, legacy:existsSync(join(dirname(base),'v2','config.json')),
    group, external, first:flags.has('--first'), fromV2:flags.has('--from-v2'),
    oidc:process.env.CODEX_LAN_OIDC_CLIENT_ID});
  if (mode !== 'legacy' && (group || external)) {
    const st = lstatSync(keyPath, {throwIfNoEntry:false});
    if (!st?.isFile() || st.size !== 32 || process.platform !== 'win32' && (st.mode & 0o077))
      throw Error('请核对设备组文件是否存在、长度是否为 32 字节，Linux 和 macOS 权限应为 600。');
  }
  const version = readVersion(root);
  console.log('Codex LAN', version, '·', process.platform, '· Node.js', process.version);
  const labels = {first:'创建新组',join:'使用预先放好的组文件',upgrade:'沿用本机设备组',
    legacy:'沿用旧版设备组','need-group':'需要设备组文件或指定第一台电脑',
    'confirm-legacy':'检测到 2.0 配置，请核对后使用 --from-v2'};
  console.log('安装方式 ·',labels[mode]);
  await host.withServer(host.identity);
  console.log('已识别本机 Codex 账号和工作区。');
  let status;
  if (previous) {
    try { status = await local('status',{},3000); }
    catch (e) { if (e.code !== 'LOCAL') throw e; }
    if (status) console.log('服务',status.version,'· 在线设备',status.devices.length,'· 待发',status.pending||0);
  }
  if (!flags.has('--apply')) {
    console.log('仅检查，未执行安装。');
    return;
  }
  if (mode === 'need-group' || mode === 'confirm-legacy')
    throw Error('尚未确定设备组。第一台全新设备使用 --first，其他设备先放好组文件，旧版设备请见 README。');
  if (status?.pending || status?.hosted?.some(j=>j.running))
    throw Error('请等待远程任务结束并处理待发队列。');
  const installed = join(base,'app');
  let current = false;
  try { current = status?.version === version && readVersion(installed) === version && !status.status; } catch {}
  if (current) console.log('当前版本已运行，跳过重装。');
  else run('lan.mjs','install','--no-open',...(mode==='legacy'?['--from-v2']:[]));
  if (desktop) {
    const entry = process.platform==='win32' ? join(base,'native','CodexLanDesktop.exe')
      : join(homedir(),'.local','share','applications','codex-lan-shared-chatgpt.desktop');
    const relay = join(base,'native',process.platform==='win32'?'CodexLanCli.exe':'codex');
    if (!current || !existsSync(entry) || !existsSync(relay)) run('lan.mjs','desktop-setup');
    else console.log('已有共享启动入口。');
  }
  run('lan.mjs','doctor');
  const verified = await local('status');
  if (verified.version !== version || verified.status) throw Error('服务状态异常，请查看诊断结果。');
  if (!verified.devices.length) console.log('本机已就绪，尚未验证跨设备连接。');
  else console.log('已发现可信设备，尚未发送测试消息。');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(e=>{
    console.error(e.code ? message(e) : e.message);
    process.exitCode=1;
  });
}
