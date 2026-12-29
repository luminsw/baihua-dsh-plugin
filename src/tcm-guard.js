/**
 * tcm-guard — 把「百花中医」preset 的工具面收窄到「医疗 + 知识库 + 联网问答」。
 *
 * 为什么需要它：agent preset 只声明自己的子插件，**profile 层的工具照样继承**
 * （实测 web profile 注册 163 个工具：win_run / baihua_stock_* / baihua_studio_* /
 * playwright / gitnexus / openvino / cua_run_code … 全会出现在中医会话里）。
 * 一个面向家人的健康咨询助手握着「跑命令、改账本、起服务、开浏览器、跑 TypeScript」
 * 的能力，既干扰选型，也放大风险。
 *
 * 为什么不是在自己的 apply 里直接 restrict：preset 的插件树在定义期就加载，那时
 * 本 agent 的 web/ask 行、MCP 工具还没注册完，`restrict({allow})` 会因为
 * “unknown inherited tool” 整条失败。所以在 `agent/created` 时拿到该 agent 的
 * `agent.ctx` 再动手 —— 这是 DSH 官方推荐的「把一个会话的能力集收窄且不影响邻居」
 * 的机制，限制随 agent 销毁自动解除。
 *
 * 两层防护：
 *  1) `agent.ctx.tools.restrict({ allow })` —— 把用不上的工具从工具列表摘掉。
 *  2) `agent.ctx.tools.guard(...)` —— 兜底拒绝：CUA 的 `cua_run_code` 由 per-agent
 *     子作用域注册、restrict 管不到，而它能在 Node 里跑 TypeScript（等价 shell），
 *     必须在调用前拒掉。
 */

import z from "@deepseek-ai/schemastery";

import { DEFAULT_ALLOW } from "./tcm-policy.js";

export { DEFAULT_ALLOW };

export const name = "dsh-tcm-guard";

export const inject = ["tools", "agents"];

export const Config = z.object({
  /** preset 身份；只有组合在本 preset 下的 agent 会被收窄。 */
  presetId: z.string().default("baihua-tcm"),
  /** 允许的工具名；改这里等于改中医模式的工具面。 */
  allow: z.array(z.string()).default([...DEFAULT_ALLOW]),
  /** 是否同时启用调用前兜底拒绝（默认开）。 */
  enforce: z.boolean().default(true),
});

function logWarn(text) {
  // 不依赖具体日志服务：preset 里日志缺失不该影响功能
  // eslint-disable-next-line no-console
  console.warn(`[dsh-tcm-guard] ${text}`);
}

export function apply(ctx, config) {
  const allow = (config?.allow ?? DEFAULT_ALLOW).filter((n) => n !== "run_code");
  const allowed = new Set(allow);
  const presetId = config?.presetId ?? "baihua-tcm";
  const enforce = config?.enforce ?? true;
  const handled = new WeakSet();
  const warnedAgents = new WeakSet();

  const composedOf = (agent) => {
    try {
      return ctx.get("agentPresets")?.composedPreset?.(agent.ctx);
    } catch {
      return undefined;
    }
  };

  const harden = (agent) => {
    if (!agent?.ctx || handled.has(agent)) return;
    const composed = composedOf(agent);
    // 识别不出组合时不动手：宁可漏收窄，也不能误伤别的 preset 的会话
    if (composed !== presetId) return;
    handled.add(agent);

    // 兜底拒绝：注册即生效，不依赖工具是否已注册
    if (enforce) {
      try {
        agent.ctx.tools.guard((exec) => {
          if (allowed.has(exec?.name)) return undefined;
          return `「百花中医」模式不开放工具 ${exec?.name ?? "(unknown)"}：本模式只做四诊问诊、辨证、经方参考与知识库检索，不执行命令、不改账本、不动服务。`;
        });
      } catch (err) {
        logWarn(`调用前守卫注册失败：${err?.message ?? err}`);
      }
    }

    // 收窄工具列表：等本 agent 的 web/ask 行与 MCP 工具注册齐后再落一次
    let hidden = false;
    const tryHide = () => {
      if (hidden) return true;
      try {
        agent.ctx.tools.restrict({ allow });
        hidden = true;
        return true;
      } catch (err) {
        if (!warnedAgents.has(agent)) {
          warnedAgents.add(agent);
          const available = (() => {
            try {
              return agent.ctx.tools.getAll().map((t) => t.name);
            } catch {
              return [];
            }
          })();
          const missing = allow.filter((n) => !available.includes(n));
          if (missing.length) {
            logWarn(
              `工具白名单暂未生效（${err?.message ?? err}）；尚未注册：${missing.join(", ")}` +
                "；注册完成后会自动重试（调用前守卫不受影响）",
            );
          }
        }
        return false;
      }
    };
    if (tryHide()) return;
    const delays = [50, 150, 400, 1000, 2500, 5000];
    delays.forEach((ms, i) => {
      const timer = setTimeout(() => {
        if (tryHide()) return;
        if (i === delays.length - 1) {
          logWarn(`工具白名单最终未生效（agent ${agent.id}）：列表仍会暴露 profile 级工具，调用前守卫仍然有效`);
        }
      }, ms);
      timer.unref?.();
    });
  };

  const sweep = () => {
    try {
      for (const agent of ctx.get("agents")?.list?.() ?? []) harden(agent);
    } catch {
      /* 服务尚未就绪：等下一次事件 */
    }
  };

  ctx.on?.("agent/created", ({ agent } = {}) => {
    harden(agent);
    sweep();
  });
  // 新会话常常是「先建 agent、再选 preset」，选 preset 会重排工具并触发 tools/change；
  // 这时 agent/created 早已过去，必须再扫一遍。
  ctx.on?.("tools/change", sweep);
  sweep();
}
