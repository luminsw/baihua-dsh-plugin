#!/usr/bin/env node
/**
 * DSH 兼容性门禁。
 *
 * 用真实 DSH 运行时验证本插件：
 *   1. 临时 profile 能被 --dump-config 组合，且 bundle 没有被版本门跳过；
 *   2. 临时 Web 服务能启动（--port 0，不占用现有端口）；
 *   3. 插件客户端入口出现在启动图并被正常提供；
 *   4. --health 指定的状态端点返回 HTTP 200 + JSON；
 *   5. 结束后停止临时服务并清理临时 DSH_HOME。
 *
 * 运行时查找顺序：
 *   1. --dsh-cli <path> 或 DSH_CLI（使用当前 node 运行）
 *   2. 当前 DSH 会话的 DSH_NODE_EXECUTABLE + DSH_INSTALL_DIR
 *   3. 当前仓库可解析到的 @deepseek-ai/dsh
 *
 * 用法：
 *   node scripts/dsh-compat.mjs --health /path/to/status
 *   DSH_CLI=/path/to/@deepseek-ai/dsh/lib/bin.js node scripts/dsh-compat.mjs --health /path/to/status
 */
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, "package.json"), "utf8"));
const argv = process.argv.slice(2);

function argValue(flag) {
  const i = argv.indexOf(flag);
  return i >= 0 ? argv[i + 1] : undefined;
}

const healthPaths = [];
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === "--health" && argv[i + 1]) healthPaths.push(argv[++i]);
}
const cliArg = argValue("--dsh-cli") || process.env.DSH_CLI;

function resolveRuntime() {
  if (cliArg) {
    const cli = path.resolve(cliArg);
    if (!fs.existsSync(cli)) throw new Error(`DSH CLI 不存在: ${cli}`);
    return { node: process.execPath, cli, electron: false };
  }
  if (process.env.DSH_NODE_EXECUTABLE && process.env.DSH_INSTALL_DIR) {
    const cli = path.join(process.env.DSH_INSTALL_DIR, "lib", "bin.js");
    // app.asar 里的路径无法用普通 node 的 fs 探测，直接交给 Electron-as-Node。
    return { node: process.env.DSH_NODE_EXECUTABLE, cli, electron: true };
  }
  try {
    const req = createRequire(path.join(repoRoot, "package.json"));
    const manifest = req.resolve("@deepseek-ai/dsh/package.json");
    const cli = path.join(path.dirname(manifest), "lib", "bin.js");
    if (fs.existsSync(cli)) return { node: process.execPath, cli, electron: false };
  } catch {
    /* fall through */
  }
  throw new Error(
    "找不到 DSH 运行时：请设置 DSH_CLI（指向 @deepseek-ai/dsh/lib/bin.js），或在 DSH 会话内运行。",
  );
}

const runtime = resolveRuntime();
function readDshVersion() {
  const manifestPath = path.resolve(path.dirname(runtime.cli), "..", "package.json");
  try {
    return JSON.parse(fs.readFileSync(manifestPath, "utf8")).version ?? "unknown";
  } catch {
    /* app.asar 里的 package.json 需要 Electron 的 fs 才能读 */
  }
  if (!runtime.electron) return "unknown";
  const r = spawnSync(
    runtime.node,
    [
      "-e",
      "const fs=require('node:fs');process.stdout.write(String(JSON.parse(fs.readFileSync(process.argv[1],'utf8')).version||''))",
      manifestPath,
    ],
    {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
      encoding: "utf8",
      timeout: 15_000,
    },
  );
  return (r.stdout ?? "").trim() || "unknown";
}
const dshVersion = readDshVersion();

const baseEnv = { ...process.env };
delete baseEnv.DSH_PROFILE;
delete baseEnv.DSH_PROFILE_DIR;
delete baseEnv.DSH_HOME;
if (runtime.electron) baseEnv.ELECTRON_RUN_AS_NODE = "1";

const tempHome = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-compat-"));
const profileDir = path.join(tempHome, "profiles", "compat");
const linkPath = path.join(profileDir, "node_modules", ...pkg.name.split("/"));
let child;
let stdout = "";
let stderr = "";

function tail(text, max = 6000) {
  return text.length > max ? text.slice(-max) : text;
}

function fail(message) {
  throw new Error(message);
}

function setupProfile() {
  fs.mkdirSync(profileDir, { recursive: true });
  fs.writeFileSync(path.join(profileDir, "cordis.yml"), "[]\n");
  fs.writeFileSync(path.join(profileDir, "cordis.patch.yml"), "# dsh-compat overlay\n[]\n");
  const profilePkg = {
    name: "dsh-profile-compat",
    private: true,
    dependencies: {
      [pkg.name]: `link:${repoRoot.replace(/\\/g, "/")}`,
    },
    dsh: {
      profile: {
        bundles: ["@deepseek-ai/dsh-base", "@deepseek-ai/dsh-web-app", pkg.name],
      },
    },
  };
  fs.writeFileSync(path.join(profileDir, "package.json"), JSON.stringify(profilePkg, null, 2) + "\n");
  fs.mkdirSync(path.dirname(linkPath), { recursive: true });
  fs.symlinkSync(repoRoot, linkPath, process.platform === "win32" ? "junction" : "dir");
}

function envFor(tempDir) {
  return { ...baseEnv, DSH_HOME: tempDir };
}

function checkDumpConfig() {
  const r = spawnSync(
    runtime.node,
    [runtime.cli, "--profile", "compat", "--dump-config"],
    {
      cwd: profileDir,
      env: envFor(tempHome),
      encoding: "utf8",
      timeout: 90_000,
      maxBuffer: 32 * 1024 * 1024,
    },
  );
  if (r.error) fail(`--dump-config 无法执行: ${r.error.message}`);
  const err = r.stderr ?? "";
  if (r.status !== 0) fail(`--dump-config 失败 (exit ${r.status}):\n${tail(err)}`);
  if (/skipping profile bundle|incompatible-version|is incompatible with dsh/i.test(err)) {
    fail(`DSH 拒绝了插件版本:\n${tail(err)}`);
  }
  const out = r.stdout ?? "";
  const escaped = pkg.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const applied =
    new RegExp(`(?:^|\\n)\\s*name:\\s*['"]?${escaped}['"]?\\s*(?:\\n|$)`).test(out) ||
    new RegExp(`(?:^|\\n)# == ${escaped}\\s*(?:\\n|$)`).test(out);
  if (!applied) {
    fail(
      `--dump-config 输出里没有找到 ${pkg.name} 的插件行（bundle 可能未被组合）。\n--- stderr ---\n${tail(err)}`,
    );
  }
}

function waitForHttpUrl(timeoutMs = 90_000) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const timer = setInterval(() => {
      const m = stdout.match(/dsh web:\s+(https?:\/\/\S+)/);
      if (m) {
        clearInterval(timer);
        resolve(m[1]);
        return;
      }
      if (Date.now() - started > timeoutMs) {
        clearInterval(timer);
        reject(new Error(`等待 DSH Web 启动超时（${timeoutMs}ms）\n--- stdout ---\n${tail(stdout)}\n--- stderr ---\n${tail(stderr)}`));
      }
    }, 100);
    child?.once("exit", (code, signal) => {
      clearInterval(timer);
      reject(new Error(`DSH 在 Web 启动前退出 (code=${code}, signal=${signal})\n--- stdout ---\n${tail(stdout)}\n--- stderr ---\n${tail(stderr)}`));
    });
  });
}

async function fetchChecked(url, label, timeoutMs = 30_000) {
  let current = url;
  let cookie = "";
  for (let hop = 0; hop < 5; hop++) {
    let res;
    try {
      res = await fetch(current, {
        signal: AbortSignal.timeout(timeoutMs),
        redirect: "manual",
        headers: cookie ? { cookie } : undefined,
      });
    } catch (e) {
      fail(`${label} 请求失败: ${e instanceof Error ? e.message : String(e)}`);
    }
    if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
      const setCookies = typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : [];
      if (setCookies.length > 0) cookie = setCookies.map((c) => c.split(";")[0]).join("; ");
      current = new URL(res.headers.get("location"), current).href;
      continue;
    }
    if (!res.ok) fail(`${label} 返回 HTTP ${res.status}`);
    return res;
  }
  fail(`${label} 重定向次数过多`);
}

async function checkClientEntry(origin, html) {
  if (!fs.existsSync(path.join(repoRoot, "client.js"))) return;
  if (!html.includes(pkg.name)) {
    fail(`启动图 HTML 中找不到客户端包 ${pkg.name}`);
  }
  const resources = [...html.matchAll(/(?:href|src)="(plugins\/[^"]+)"/g)].map((m) =>
    m[1].replaceAll("&amp;", "&"),
  );
  const rel = resources.find((u) => u.includes(`${pkg.name}/client.js`));
  if (!rel) fail(`启动图资源里找不到 ${pkg.name}/client.js`);
  const res = await fetchChecked(`${origin}/${rel}`, `${pkg.name} client bundle`, 30_000);
  const body = await res.text();
  const escaped = pkg.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (!new RegExp(`id\\s*:\\s*["'\`]${escaped}["'\`]`).test(body)) {
    fail(`客户端 bundle 中没有找到 id: "${pkg.name}" 注册`);
  }
}

async function checkHealth(origin) {
  for (const healthPath of healthPaths) {
    const url = new URL(healthPath, `${origin}/`).href;
    const res = await fetchChecked(url, `健康检查 ${healthPath}`, 30_000);
    const text = await res.text();
    try {
      JSON.parse(text);
    } catch {
      fail(`健康检查 ${healthPath} 返回的不是 JSON: ${tail(text, 500)}`);
    }
  }
}

async function stopChild() {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise((resolve) => child.once("exit", resolve));
  child.kill();
  const timer = setTimeout(() => {
    try {
      child.kill("SIGKILL");
    } catch {
      /* already gone */
    }
  }, 5000);
  await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 8000))]);
  clearTimeout(timer);
}

async function main() {
  console.log(`[dsh-compat] ${pkg.name}@${pkg.version} ↔ DSH ${dshVersion}`);
  console.log(`[dsh-compat] runtime: ${runtime.cli}`);
  setupProfile();
  checkDumpConfig();
  console.log("[dsh-compat] --dump-config: bundle applied, no version refusal");

  child = spawn(
    runtime.node,
    [runtime.cli, "--profile", "compat", "--no-open", "--port", "0"],
    {
      cwd: profileDir,
      env: envFor(tempHome),
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (d) => {
    stdout += d;
    if (stdout.length > 128 * 1024) stdout = stdout.slice(-96 * 1024);
  });
  child.stderr.on("data", (d) => {
    stderr += d;
    if (stderr.length > 128 * 1024) stderr = stderr.slice(-96 * 1024);
  });

  const url = await waitForHttpUrl();
  const { origin } = new URL(url);
  const htmlRes = await fetchChecked(url, "启动页", 30_000);
  const html = await htmlRes.text();
  await checkClientEntry(origin, html);
  await checkHealth(origin);
  console.log(`[dsh-compat] web: ${origin} (client entry + ${healthPaths.length} health endpoint(s) OK)`);
  console.log(`[dsh-compat] OK: ${pkg.name} is compatible with DSH ${dshVersion}`);
}

let exitCode = 0;
try {
  await main();
} catch (e) {
  exitCode = 1;
  console.error(`[dsh-compat] FAILED: ${e instanceof Error ? e.message : String(e)}`);
  if (stdout || stderr) {
    console.error("--- DSH stdout ---");
    console.error(tail(stdout));
    console.error("--- DSH stderr ---");
    console.error(tail(stderr));
  }
} finally {
  await stopChild();
  try {
    fs.rmSync(tempHome, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  } catch {
    /* best effort cleanup */
  }
}
process.exit(exitCode);
