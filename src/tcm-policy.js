/**
 * tcm-policy — 「百花中医」模式的工具白名单（纯数据，零依赖）。
 *
 * 单独抽出来是为了让 `test/*.test.mjs` 能在**没装任何 npm 依赖**的 CI 里跑：
 * `tcm-guard.js` 需要 `@deepseek-ai/schemastery` 定义配置，而白名单本身只是字符串数组。
 * 改白名单只改这里；`tcm-guard.js` 会 import 后原样再导出。
 */

/**
 * 本模式允许的工具：
 *  - web_search / web_fetch：查指南、药典、条文原文（fetch 必须开，否则只能吃摘要）
 *  - ask_user_question：结构化追问
 *  - baihua_medical_*：家庭病历本（baihua-dsh-plugin 注册）
 *  - mcp__baihua__baihua_vault_{search,list,read_note}：百花知识库（只读）
 * 不给：知识库写入、账本、股票、绘图、运维、shell、浏览器、Computer Use。
 */
export const DEFAULT_ALLOW = [
  "web_search",
  "web_fetch",
  "ask_user_question",
  "baihua_medical_members",
  "baihua_medical_member_get",
  "baihua_medical_member_create",
  "baihua_medical_record_save",
  "baihua_medical_record_search",
  "mcp__baihua__baihua_vault_search",
  "mcp__baihua__baihua_vault_list",
  "mcp__baihua__baihua_vault_read_note",
];

/**
 * 明确不许出现在白名单里的能力（回归测试用）：出现即视为工具面被放宽。
 */
export const FORBIDDEN = [
  "win_run",
  "bash",
  "tool-pwsh",
  "run_code",
  "cua_run_code",
  "baihua_stock_portfolio",
  "baihua_studio_generate",
  "baihua_vault_create",
  "baihua_vault_write_note",
  "mcp__playwright__browser_navigate",
];
