import { test } from 'node:test';
import assert from 'node:assert/strict';

// 只 import 策略数据（零依赖）：CI 不装 npm 依赖也能跑。
import { DEFAULT_ALLOW, FORBIDDEN } from '../src/tcm-policy.js';

test('中医模式工具白名单不含 shell / 账本 / 绘图 / 写入类能力', () => {
  for (const name of FORBIDDEN) {
    assert.equal(DEFAULT_ALLOW.includes(name), false, `不该放行 ${name}`);
  }
});

test('必备工具都在白名单里', () => {
  for (const name of [
    'web_search',
    'web_fetch',
    'ask_user_question',
    'baihua_medical_record_save',
    'mcp__baihua__baihua_vault_search',
    'mcp__baihua__baihua_vault_list',
    'mcp__baihua__baihua_vault_read_note',
  ]) {
    assert.equal(DEFAULT_ALLOW.includes(name), true, `缺少 ${name}`);
  }
});

test('白名单规模受控（新增工具必须显式评审，不能静默变宽）', () => {
  assert.equal(DEFAULT_ALLOW.length, 11, '白名单条数变了：请确认是有意放宽/收紧，并同步本断言');
});
