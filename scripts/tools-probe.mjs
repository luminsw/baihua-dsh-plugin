#!/usr/bin/env node
/**
 * 列出某 profile 里**全部已注册工具名**（不建 agent，只看全局工具面）。
 *
 * 用途：
 *  - 核对百花中医 preset 的 allowlist（ctx.tools.restrict 要求 allow 里的名字
 *    必须真实存在，否则整条限制会抛错）；
 *  - 排查“工具泄漏”：preset 只声明了自己的子插件，profile 层的工具仍会继承，
 *    本脚本把继承面打印出来。
 *
 * 用法：node scripts/tools-probe.mjs [profile]   # 默认 web
 */
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const profile = process.argv[2] ?? 'web';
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

let tools;
for (let i = 0; i < 200 && tools === undefined; i += 1) {
  tools = ctx.get('tools');
  if (tools === undefined) await new Promise((r) => setTimeout(r, 250));
}
if (tools === undefined) {
  console.error('[tools-probe] 拿不到 tools 服务');
  await shutdown.shutdown(1);
  process.exit(1);
}

const names = tools.getAll().map((t) => t.name).sort();
console.log(`\n=== ${profile} 已注册工具（${names.length}）===`);
for (const n of names) console.log('  ' + n);
await shutdown.shutdown(0);
process.exit(0);
