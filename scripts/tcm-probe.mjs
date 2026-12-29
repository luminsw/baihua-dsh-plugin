#!/usr/bin/env node
/**
 * 验证「百花中医」preset 的工具面（真机 boot，随机端口，不打断在跑的实例）：
 *   1) 建一个空白 agent，选中 baihua-tcm；
 *   2) 打印它**实际可见**的工具名（应收敛到医疗/知识库/联网问答 + cua_run_code）；
 *   3) 断言必备工具在、危险工具（shell/账本/绘图/浏览器）不在，
 *      且调用前守卫确实会拒掉 `cua_run_code`（restrict 管不到的那种）。
 *
 * 用法：node scripts/tcm-probe.mjs [profile] [presetId]
 */
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';

const profile = process.argv[2] ?? 'web';
const presetId = process.argv[3] ?? 'baihua-tcm';
const require = createRequire(import.meta.url);

function dshPackageDir() {
  const fromEnv = process.env.DSH_INSTALL;
  if (fromEnv !== undefined && existsSync(join(fromEnv, 'package.json'))) return fromEnv;
  try {
    return dirname(require.resolve('@deepseek-ai/dsh/package.json'));
  } catch {
    throw new Error('解析不到 @deepseek-ai/dsh：请在本插件的 node_modules 能触达它的地方运行，或设置 DSH_INSTALL');
  }
}

const dshDir = dshPackageDir();
const scopeDir = dirname(dshDir);
const bootEntry = join(dshDir, 'lib', 'profile-boot.js');
const appBootEntry = join(scopeDir, 'dsh-app-boot', 'lib', 'index.js');

const { runProfile } = await import(pathToFileURL(bootEntry).href);
const { loadLayeredEnv } = await import(pathToFileURL(appBootEntry).href);

const { ctx, shutdown } = await runProfile({
  environment: loadLayeredEnv('dsh'),
  profile,
  patchFiles: [],
  args: ['--port', '0', '--no-open'],
});

const waitFor = async (get, ms = 30000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = get();
    if (v !== undefined) return v;
    await new Promise((r) => setTimeout(r, 200));
  }
  return undefined;
};

const agents = await waitFor(() => ctx.get('agents'));
const presets = await waitFor(() => ctx.get('agentPresets'));
const tools = await waitFor(() => ctx.get('tools'));
if (!agents || !presets || !tools) {
  console.error('[tcm-probe] 缺少 agents / agentPresets / tools 服务');
  await shutdown.shutdown(1);
  process.exit(1);
}

const names = (scope) => {
  try {
    return tools.getAll(scope).map((t) => t.name).sort();
  } catch (err) {
    return ['<读取失败: ' + (err?.message ?? err) + '>'];
  }
};

const handle = await agents.create({
  sessionId: `probe-${randomUUID()}`,
  agentOptions: { provider: 'deepseek-official', model: 'deepseek-flash' },
});

const before = names(handle.agent);
console.log(`\n[1] 建会话后（未选 preset）可见工具：${before.length}`);
console.log('    ' + before.slice(0, 12).join(', ') + (before.length > 12 ? ' …' : ''));

await presets.select(handle.agent, presetId);
await new Promise((r) => setTimeout(r, 800));

const after = names(handle.agent);
console.log(`\n[2] 选中 ${presetId} 后可见工具：${after.length}`);
for (const n of after) console.log('    ' + n);

let guarded = false;
let guardNote = '';
try {
  const denial = handle.agent.ctx.tools.checkGuards({ name: 'cua_run_code', agent: handle.agent });
  guarded = denial !== undefined;
  guardNote = denial ? String(denial.reason ?? denial) : '未拒绝';
} catch (err) {
  guardNote = 'checkGuards 不可用：' + (err?.message ?? err);
}
console.log(`\n[3] cua_run_code 调用前守卫：${guarded ? '拒绝（OK）' : '未拒绝（FAIL）'}`);
console.log('    ' + guardNote.slice(0, 160));

const must = [
  'baihua_medical_members',
  'baihua_medical_record_save',
  'mcp__baihua__baihua_vault_search',
  'web_search',
  'web_fetch',
  'ask_user_question',
];
const mustNot = ['win_run', 'baihua_stock_portfolio', 'mcp__playwright__browser_navigate', 'baihua_studio_generate'];
const missing = must.filter((n) => !after.includes(n));
const leaked = mustNot.filter((n) => after.includes(n));

console.log('\n[4] 断言：');
console.log('    必须具备：' + (missing.length === 0 ? 'OK' : '缺少 ' + missing.join(', ')));
console.log('    必须屏蔽：' + (leaked.length === 0 ? 'OK' : '泄漏 ' + leaked.join(', ')));
console.log('    调用守卫：' + (guarded ? 'OK' : 'FAIL'));

await handle.dispose();
await shutdown.shutdown(0);
process.exit(missing.length === 0 && leaked.length === 0 && guarded ? 0 : 1);
