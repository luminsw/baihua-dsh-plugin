#!/usr/bin/env node
/**
 * 「百花中医」preset 的对话冒烟：真 boot profile、真建会话、真发一句话，
 * 把工具调用序列与最终回答打出来，用来回归「问诊脚本 + 知识库检索 + 引用留痕」。
 *
 * 用法：node scripts/tcm-chat.mjs [profile] "<问句>"
 * 例：  node scripts/tcm-chat.mjs web "我项背强几几、汗出恶风，该怎么辨"
 *
 * 注意：会真的调用模型（花 token），只在改 persona / guard 后手动跑一次。
 */
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';

const profile = process.argv[2] ?? 'web';
const prompt = process.argv[3] ?? '我项背强几几、汗出恶风，还怕风，该怎么辨？';
const require = createRequire(import.meta.url);

function dshPackageDir() {
  const fromEnv = process.env.DSH_INSTALL;
  if (fromEnv !== undefined && existsSync(join(fromEnv, 'package.json'))) return fromEnv;
  return dirname(require.resolve('@deepseek-ai/dsh/package.json'));
}

const dshDir = dshPackageDir();
const scopeDir = dirname(dshDir);
const { runProfile } = await import(pathToFileURL(join(dshDir, 'lib', 'profile-boot.js')).href);
const { loadLayeredEnv } = await import(pathToFileURL(join(scopeDir, 'dsh-app-boot', 'lib', 'index.js')).href);
const { createUserMessage } = await import(
  pathToFileURL(join(scopeDir, 'dsh-llm', 'lib', 'index.js')).href
).catch(() => import('@deepseek-ai/dsh-llm'));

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
if (!agents || !presets) {
  console.error('缺少 agents / agentPresets 服务');
  await shutdown.shutdown(1);
  process.exit(1);
}

const sid = `tcm-chat-${randomUUID()}`;
const collected = [];
ctx.on?.('session/event', (session, event) => {
  const id = session?.id ?? event?.sessionId;
  if (id === sid) collected.push(event);
});

const handle = await agents.create({
  sessionId: sid,
  agentOptions: { provider: 'deepseek-official', model: 'deepseek-flash' },
});
await presets.select(handle.agent, 'baihua-tcm');

console.log(`\n[用户] ${prompt}\n`);
await handle.agent.followup(createUserMessage({ content: [{ type: 'text', text: prompt }], source: { kind: 'user' } }));
await handle.agent.whenIdle();

const events = collected.length ? collected : (handle.agent.session?.events ?? []);
const byType = new Map();
for (const e of events) byType.set(e.type, (byType.get(e.type) ?? 0) + 1);
console.log(`[事件 ${events.length}] ` + [...byType].map(([k, v]) => `${k}×${v}`).join(' '));
const calls = events.filter((e) => e.type === 'tool/call');
console.log(`[工具调用 ${calls.length} 次]`);
for (const c of calls) console.log(`  - ${c.data?.name} ${JSON.stringify(c.data?.args ?? c.data?.input ?? {}).slice(0, 160)}`);

const textOf = (e) => {
  const d = e?.data ?? {};
  if (typeof d.text === 'string') return d.text;
  const blocks = d.content ?? d.message?.content ?? [];
  return blocks
    .filter((b) => b?.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text)
    .join('\n');
};
const replies = events.filter((e) => /assistant/.test(e.type) && textOf(e).trim());
const last = textOf(replies.at(-1));
if (!last) {
  console.log('\n[未取到助手文本，最后 5 个事件]');
  for (const e of events.slice(-5)) console.log(`  ${e.type} | ${JSON.stringify(e.data ?? {}).slice(0, 300)}`);
}
console.log(`\n[助手]\n${last}\n`);

const cited = /依据[:：]/.test(last);
const searched = calls.some((c) => /vault_search/.test(c.data?.name ?? ''));
console.log(`检查：知识库检索=${searched ? '是' : '否'}｜引用留痕=${cited ? '是' : '否'}`);

await handle.dispose();
await shutdown.shutdown(0);
