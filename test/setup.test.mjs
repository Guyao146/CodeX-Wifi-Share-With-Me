import test from 'node:test';
import assert from 'node:assert/strict';
import {plan} from '../scripts/setup.mjs';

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
