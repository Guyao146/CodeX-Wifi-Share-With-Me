import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,writeFileSync,rmSync,existsSync,statSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {randomBytes} from 'node:crypto';
import {groupKey,check,savePair,saveCross} from '../plugins/codex-lan/group.mjs';
import {plan} from '../scripts/setup.mjs';

test('服务商模式仅在明确选择后启用，升级保留绑定，不覆盖原有组',()=>{
  assert.equal(plan({provider:true}),'provider');
  assert.equal(plan({previous:{provider:true,pairPending:true}}),'provider');
  for(const other of [{previous:{}},{group:true},{first:true},{legacy:true},{external:true},{oidc:true}]){
    assert.throws(()=>plan({...other,provider:true}));
  }
});
test('建立或退出跨账号组不改变现有组，不能替换已有密钥或接受同一密钥',t=>{
  const base=mkdtempSync(join(tmpdir(),'lan-cross-'));
  t.after(()=>rmSync(base,{recursive:true,force:true}));
  const file=join(base,'config.json'),key=randomBytes(32),cross=randomBytes(32),identity='local';
  const previous={secret:key.toString('hex'),account:check(key,identity),fromV2:true};
  writeFileSync(file,JSON.stringify(previous));
  assert.throws(()=>saveCross(base,previous,key,identity));
  assert.throws(()=>saveCross(base,previous,cross,'wrong'));
  const next=saveCross(base,previous,cross,identity);
  assert.equal(next.cross,cross.toString('hex'));
  assert.equal(next.secret,previous.secret);
  assert.throws(()=>saveCross(base,next,randomBytes(32),identity));
  assert.deepEqual(saveCross(base,next,null,identity),previous);
  assert.deepEqual(JSON.parse(readFileSync(file,'utf8')),previous);
});
test('安装助手不会在新电脑上静默生成不同的设备组',()=>{
  assert.equal(plan({}),'need-group');
  assert.equal(plan({first:true}),'first');
  assert.equal(plan({group:true}),'join');
  assert.equal(plan({external:true}),'join');
  assert.throws(()=>plan({first:true,group:true}));
  assert.throws(()=>plan({first:true,previous:{}}));
});
test('升级沿用原信任方式，原始材料缺失时停止',()=>{
  assert.equal(plan({legacy:true}),'confirm-legacy');
  assert.equal(plan({legacy:true,fromV2:true}),'legacy');
  assert.equal(plan({previous:{fromV2:true},legacy:true}),'legacy');
  assert.throws(()=>plan({previous:{fromV2:true}}));
  assert.throws(()=>plan({previous:{}}));
  assert.throws(()=>plan({previous:{},legacy:true,fromV2:true}));
  assert.equal(plan({previous:{},group:true}),'upgrade');
  assert.throws(()=>plan({previous:{external:true},group:true}));
  assert.equal(plan({previous:{external:true},external:true}),'upgrade');
  assert.throws(()=>plan({previous:{until:1},group:true}));
  assert.throws(()=>plan({previous:{},group:true,oidc:true}));
});
test('短码入组不能覆盖原有信任、迁移或独立登录设置',()=>{
  assert.equal(plan({joining:true}),'pending');
  assert.equal(plan({previous:{pairPending:true}}),'pending');
  assert.equal(plan({previous:{paired:true}}),'paired');
  for(const other of [{first:true},{group:true},{external:true},{legacy:true},{oidc:true},{fromV2:true},{previous:{}},{previous:{paired:true}}])
    assert.throws(()=>plan({joining:true,...other}));
  assert.throws(()=>plan({previous:{paired:true},group:true}));
});
test('待配对及配对后升级均保持身份绑定，不创建组种子，不覆盖已改动的配置',t=>{
  const base=mkdtempSync(join(tmpdir(),'lan-config-'));
  t.after(()=>rmSync(base,{recursive:true,force:true}));
  const file=join(base,'config.json');
  const identity='["local","workspace"]';
  const init=groupKey({base,identity,joining:true});
  const previous={pairPending:true,account:check(init.key,identity),secret:init.key.toString('hex'),token:randomBytes(32).toString('hex')};
  assert.equal(init.pairPending,true);
  assert.deepEqual(groupKey({base,identity,previous}).key,init.key);
  const key=randomBytes(32);
  writeFileSync(file,JSON.stringify({...previous,pairPending:false}));
  assert.throws(()=>savePair(base,previous,key,identity));
  writeFileSync(file,JSON.stringify(previous));
  assert.throws(()=>savePair(base,previous,key,'other'));
  const saved=savePair(base,previous,key,identity);
  assert.deepEqual(JSON.parse(readFileSync(file,'utf8')),saved);
  assert.equal(saved.token,previous.token);
  assert.equal(saved.paired,true);
  assert.equal(saved.pairPending,false);
  assert.equal(existsSync(join(base,'devices.key')),false);
  if(process.platform!=='win32')assert.equal(statSync(file).mode&0o077,0);
  assert.throws(()=>savePair(base,previous,init.key,identity));
  assert.deepEqual(groupKey({base,identity,previous:saved}).key,key);
  assert.throws(()=>groupKey({base,identity:'changed',previous:saved}));
  assert.throws(()=>groupKey({base,identity,previous:saved,joining:true}));
  assert.throws(()=>groupKey({base,identity,previous:saved,verified:{binding:'test'}}));
});
