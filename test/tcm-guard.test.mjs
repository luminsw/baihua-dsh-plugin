import { test } from 'node:test';
import assert from 'node:assert/strict';

import { DEFAULT_ALLOW, Config } from '../src/tcm-guard.js';

test('中医模式工具白名单只含医疗/知识库/联网问答', () => {
  const forbidden = [
    'win_run',
    'bash',
    'tool-pwsh',
    'run_code',
    'baihua_stock_portfolio',
    'baihua_studio_generate',
    'baihua_vault_create',
    'baihua_vault_write_note',
    'mcp__playwright__browser_navigate',
    'cua_run_code',
  ];
  for (const name of forbidden) {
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

test('默认配置：presetId=baihua-tcm、enforce 开、allow 与常量一致', () => {
  const c = Config();
  assert.equal(c.presetId, 'baihua-tcm');
  assert.equal(c.enforce, true);
  assert.deepEqual([...c.allow], [...DEFAULT_ALLOW]);
});

test('配置里的 allow 支持覆盖（但 run_code 会被过滤）', () => {
  const c = Config({ allow: ['web_search', 'run_code'] });
  assert.deepEqual([...c.allow], ['web_search', 'run_code']);
  // apply 内部仍会把 run_code 滤掉——这里只校验配置层不撒谎
  assert.equal(c.allow.includes('run_code'), true);
});
