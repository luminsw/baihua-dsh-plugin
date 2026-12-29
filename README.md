# baihua-dsh-plugin

在 DeepSeek Harness（DSH）上加载的、供百花对接的桥接插件。它复用 DSH 自带的
`webServer`（默认 `127.0.0.1:3080`），对外提供一套 HTTP + WebSocket 接口，
让百花 Web 页面作为客户端驱动 DSH 的 agent 会话，并实时接收执行事件流
（流式 token、工具调用时间线、回合边界）。

## 关于百花（Baihua）

[百花](https://github.com/luminsw/baihua) 是一个面向本地/局域网的家庭服务端：

- **知识库**：笔记管理、全文/语义搜索、Anki 记忆卡片、AI 生成笔记
- **家庭数据**：记账、任务/待办、学习打卡、成就/排行榜、家庭病历本（AI 诊断）
- **AI 能力**：本机 OpenVINO（OVMS）推理 + 云端模型路由（OpenAI 兼容 shim）+ 算力池互联
- **运维**：`bh` CLI（status/start/stop/build/update，Windows native 与 Linux docker·k8s）

服务组成：`Baihua.Family`(8788) · `Baihua.AI`(8791) · `Baihua.Vault`(8790) · `Baihua.Web`(5177)。

**定位：百花 = 能力提供方（算力池 / 本机模型 / 知识库 / 家庭数据），DSH（DeepSeek Harness）= 编排与交互面。** 本插件是这套生态里「百花 Web → DSH」的桥：百花页面把 AI 对话等消费型交互交给 DSH 智能体执行，同时把百花服务运维（`bh_*`）与绘图能力反哺给 DSH 的 agent；百花**数据**（知识库/记账/任务）统一走 `Baihua.Family` 内置 `/mcp` 端点（工具名 `mcp__baihua__*`），本插件不再重复注册数据工具。

同族插件（org `luminsw`，均已公开）：

- [`baihua-local-ai-dsh-plugin`](https://github.com/luminsw/baihua-local-ai-dsh-plugin) — DSH → 百花本地 AI（探测 OVMS/shim，注册 `baihua-local` provider，`local_ai_small_task` 省线上 token）

- [`hysteria-dsh-plugin`](https://github.com/luminsw/hysteria-dsh-plugin) — 本机 Hysteria 2 代理管理（开发网络兜底）

部署与配置总文档见百花仓库 [`docs/DSH_INTEGRATION.md`](https://github.com/luminsw/baihua/blob/main/docs/DSH_INTEGRATION.md)。

## 暴露的接口

| 方法 | 路径 | 说明 |
|------|------|------|
| GET  | `/dsh-bridge/status` | 健康检查（**不鉴权**）：本机回环额外返回活跃会话数 / pid / 工具调用统计，局域网只回 `{ service, ok }` |
| GET  | `/dsh-bridge/sessions` | 列出本进程管理过的会话（标题 / cwd / 时间 / 消息数） |
| POST | `/dsh-bridge/chat` | body `{ message, cwd?, sessionId? }` — 新建或续聊会话（非阻塞），返回 `{ ok, sessionId }` |
| GET  | `/dsh-bridge/sessions/{id}/history` | 返回某会话的全部事件（JSON 数组），供回放 |
| WS   | `/dsh-bridge/stream?sessionId=xxx&cwd=&token=` | 订阅会话事件流（每行一个 JSON 事件）；不带 `sessionId` 时由插件新建会话并先回 `{ kind: "session", sessionId }` |
| GET  | `/dsh-bridge/bh/status` | 百花服务运维状态（各服务就绪副本/镜像/重启数 + 运行中的长操作；配置 `bhCommand` 后可用，需 token） |
| POST | `/dsh-bridge/bh/action` | body `{ action, service? }` — 只接受 `stop <svc>`（快速）或 `build [svc]`（后台，返回 `opId`）；`start/restart/update` 返回 400 并提示改用宿主机 `bh` |
| GET  | `/dsh-bridge/bh/ops` / `/dsh-bridge/bh/ops/{opId}` | 长操作列表 / 单个操作进度与最近输出 |
| GET  | `/dsh-bridge/bh/logs?service=&lines=` | 查看指定服务最近日志 |
| GET  | `/dsh-bridge/baihua/open-url` | 向百花 WebUI 申请一次性 cli-token 并返回自动登录首页的 URL（供 DSH 设置页卡片「打开百花」入口调用，同源免 token、仅回环 webServer） |

> 除 `/status` 外的所有接口受 `token` 配置保护（见下文「安全」）。`/dsh-bridge/bh/*`
> 还会注册同名 DSH 工具（`bh_status` / `bh_stop` / `bh_build` / `bh_logs` /
> `bh_op_status` / `bh_git_commit_push` / `bh_bootstrap`）与绘图工具
> （`baihua_draw` / `baihua_draw_video`），供 agent 直接调用。其中**变更类运维工具**
> （stop、build、git 提交推送、引导安装）挂有 `tools/pre-execute` 审批门：审批策略为
> `ask` 时在 DSH 界面弹出确认，为 `never` 时自动拒绝；只读工具
> （`bh_status` / `bh_logs` / `bh_op_status`）不受影响。
>
> **插件不负责启动百花（2026-11-15 起）**：`bh_start` / `bh_restart` / `bh_build_restart` /
> `bh_update` 已移除。原因是插件经 `child_process` 起的服务是 DSH 的后代进程，DSH 重启/退出
> 时整棵树可能被 job object 连带杀掉（历史踩过）。启动职责交给宿主机：`bh start`，
> 或 `bh autostart on` 让百花登录自启。DSH 侧只保留「看状态、看日志、停止、编译」。

### 首次接入：没有百花源码也能自动下载（`bh_bootstrap`）

全新机器（没有百花源码、没装 bh）也能一键接入：agent 调用 `bh_bootstrap` 工具即可。

流程（后台长操作，返回 opId 用 `bh_op_status` 查询）：

1. **检测**：按 `BAIHUA_HOME` → 常见路径（`~/src/mdyj/baihua`、`~/src/baihua` 等）→ 当前目录向上，
   找 `tools/bh/bh.sh` 作为百花源码标志；已存在则直接返回路径，不做任何改动。
2. **克隆**：目标目录没有源码时，`git clone --depth 1`（浅克隆）到默认 `~/src/baihua`
   （参数 `target` 可覆盖；`url` 默认 `https://github.com/luminsw/baihua.git`，可换镜像）。
3. **安装**：克隆后自动执行仓库内 `bh install`，把自包含定位器装进 `~/.local/bin/bh`，
   之后 `bh status` / `bh build` 等立即可用。

插件启动时也会检测一次源码：缺失时打日志提示可用 `bh_bootstrap`，不阻塞启动。

### 百花绘图工具（DSH 工具，agent 直接可用）

| 工具 | 说明 | 依赖配置 |
|---|---|---|
| `baihua_draw` | 出图（txt2img，Z-Image-Turbo / SD1.5） | `drawGatewayUrl` / `drawToken` / `comfyModelType` / `comfyCheckpoint` |
| `baihua_draw_video` | 出视频（txt2video，LTX Video） | `drawGatewayUrl` / `drawToken` |

绘图统一经百花算力池绘图网关（`/mg/pool/v1/draw/*`），`drawGatewayUrl` 指向任一百花
节点（默认本机 `familyUrl`），跨机可用；文件下载走短时签名 URL。

### 百花数据工具 → 统一走 `Baihua.Family` 内置 `/mcp` 端点

本插件**不再注册**知识库 / 记账 / 任务等数据工具。百花只读数据能力统一由 `Baihua.Family`
内置 `/mcp` 端点（streamable-http，`ModelContextProtocol.AspNetCore`）暴露给任意 MCP 客户端；
DSH 内经 `@deepseek-ai/dsh-mcp-client` 接入后工具名带 `mcp__baihua__` 前缀
（`mcp__baihua__baihua_vault_search`、`mcp__baihua__baihua_budget_summary` 等）。

### DSH「插件」页「百花服务状态」卡片（客户端插件）

本包同时携带浏览器侧客户端模块（`client.js`，lazy-CJS factory 格式）：注册一张「百花服务」
卡片，只读展示百花各服务状态（就绪/副本/阶段/重启 + 运行中 bh 操作）+ 启停/编译/更新按钮，
每 10s 自动刷新。数据来自 host 侧 `/dsh-bridge/bh/status-ui`（仅 127.0.0.1 webServer、
免鉴权、只读；局域网桥不暴露此路由）。

> **槽位（DSH 0.2.x）**：卡片注册在 `plugins.bundle.config`（key = 包名 `baihua-dsh-plugin`），
> 渲染在「插件」页本 bundle 自己的页面上；改配置的表单注册在 `plugins.row.config`
> （key = `baihua-dsh-plugin#dsh-baihua-bridge`），宿主经 `props.form = { state, mutate }`
> 下发取值/写回。0.1.x 的 `settings.plugin.item` 槽位与 `settingsScope` 服务在 0.2.x 已删除，
> 旧的 `settings.installSection` 由 settings 服务按 Loader 条目 id 自动投影取代。

### 随包分发的 Agent 预设（`presets/*.patch.yml`）

本包的 bundle patch 列表除了 `cordis.patch.yml`，还带三个 agent preset 行：

```jsonc
"dsh": { "bundle": { "patch": ["./cordis.patch.yml",
                               "./presets/baihua-tcm.patch.yml",
                               "./presets/baihua-baishi.patch.yml",
                               "./presets/baihua-stock.patch.yml"] } }
```

**① 百花中医（`baihua-tcm`）**：循中医辨证论治思路逐步四诊问诊（红旗筛查 → 最小数据集 → 四诊 →
八纲/六经 → 经方）→ 给参考方与调护，收尾附就医提醒；可检索中医知识库、沉淀家庭病历本。
组合 = persona + **`baihua-dsh-plugin/tcm-guard`**（工具面硬隔离）+ `tool-web(fetch:true)` +
`tool-ask-user` + compaction 组。

> **为什么要 `tcm-guard`**：preset 里写「别用 shell / 别碰账本」只是嘴上约束，profile 级继承来的
> 160+ 个工具（`win_run`、`bh_*`、`baihua_stock_*`、`baihua_studio_*`、`openvino_*`、`mcp__playwright__*`、
> `cua_run_code` 等）在模型眼里依旧可调。`src/tcm-guard.js` 在 `agent/created` 与 `tools/change`
> 时扫一遍 agent，凡 `agentPresets.composedPreset() === 'baihua-tcm'` 就 `ctx.tools.restrict({allow})`
> 到 11 个工具，并对 restrict 管不到的工具（如 per-agent 注册的 `cua_run_code`）挂
> `ctx.tools.guard` 在调用前单调拒绝。实测：选中 preset 后可见工具 163 → 12（11 + 被守卫的
> `cua_run_code`）。
>
> ```bash
> node scripts/tcm-probe.mjs web baihua-tcm   # 断言：工具面 12、必备在、危险工具不在、守卫拒 cua_run_code
> node scripts/tools-probe.mjs web            # 打印 profile 全部已注册工具名（排查泄漏用）
> node scripts/tcm-chat.mjs web "我项背强几几、汗出恶风，该怎么辨"   # 真对话冒烟：看工具序列与「依据：」留痕（花 token）
> ```
>
> 实测口径（2026-12-29，web/desktop 两个 profile）：未选 preset 160 / 197 个工具 → 选中后 12 个；
> `cua_run_code` 调用被前置守卫拒绝；中医会话按 `vault_list → vault_search → read_note` 走，
> 末段给出「依据：中医师承/notes/方剂/桂枝加葛根汤.md」。
> 两个已知性能点：`baihua_vault_search` 单次 30 秒上下（语义重排），**用空格拼多个词会退到文件扫描并 60 秒超时**——
> persona 里已写死「一次只搜一个短词」，并限制一轮最多 3 次 search / 3 次 read_note。
>
> 桌面端另有一份同步副本，改完记得 `node scripts/tcm-probe.mjs desktop baihua-tcm` 也过一遍 ——
> profile 不同，继承来的工具集不同。
>
> **方剂卡片落库**：`scripts/import-jingfang-notes.mjs` 把百花 `data/tcm-quiz/jingfang-package.json`
> （75 首经方 / 135 题）转成「中医师承」知识库的 `notes/方剂/<方名>.md`（出处、组成含古量/今量/君臣佐使、
> 煎服法、病机治法主治、禁忌、鉴别、典型设问、题库索引），只新增不覆盖（`--force` 才覆盖）。
> 转完 `POST /api/search/reindex` 重建 FTS5 后，问诊时用短词（`项背强`、`手足厥冷`、`四逆汤`）即可命中。


**② 百花拜师（`baihua-baishi`）**：以「师父」身份带长期刻意练习的导师模式——出题 → 徒弟按固定
格式作答 → **结构化批改五步**（总评 / 抓对的与抓错的并讲错因 / 标准答案 / 一个可教鉴别点 /
肯定亮点）→ 落知识库 → 更新契约进度。组合 = persona（三条线定位 + 五阶段 + 红线 +
**开工先读契约文件**）+ `tool-fs`（read/write/edit，读写契约与医案）+ `tool-fs-search` +
`skill-filesystem`(`customSkillDirs`) + `tool-skill` + `tool-ask-user` + `tool-web(fetch:false)`
+ compaction 组。

**③ 百花股票（`baihua-stock`）**：纪律化 A 股投研模式，面向用户的真实账户。流程是「先读事实底座
（`baihua_stock_portfolio` / `advisor` / `performance` / `rule_settings` / `valuation`）→ 用
`hithink-finance` CLI 补行情/财报/估值/资讯 → 六步分析（目标约束 / 组合体检 / 公司与估值 /
催化与情绪 / 反证与风险 / 交易计划）→ 输出结论表 + 仓位与止损 + 失效条件 + 数据来源」。
组合 = persona（铁律 + 六步框架 + A 股 T+1/涨跌停/费用/仓位风控 + 写入需确认）+
`tool-pwsh` / `tool-bash`（按平台二选一，跑 hithink CLI）+ `tool-fs` + `tool-jobs` +
`skill-filesystem` + `tool-skill` + `tool-ask-user` + `tool-todo` + `tool-web(fetch:true)` +
`time-context` + compaction 组。
数据依赖是可降级的：没有百花 MCP 时明说「没读到真实持仓」再做中性分析；没有 hithink CLI 时
退回 web 检索，不报错。

> **hithink-finance CLI 依赖（本机已装）**：`npm i -g @hithink-tech/hithink-finance-cli`，首次用
> `hithink-finance auth login` 走 OAuth；技能 `hithink-finance-cli` 由 CLI 自带（`skills sync` 到
> `~/.agents/skills`，DSH 的 skill-filesystem 默认扫描该根）。换机器若未装 CLI，股票模式仍可运行，
> 只是行情/财报改由 web 检索与百花估值分位承担。

> 拜师 preset 里的 `customSkillDirs` 指向 `C:/Users/lumin/src/baihua/.dsh/skills`，persona 里的
> 契约路径是 `C:\Users\lumin\.dsh\baishi\BAISHI_MASTER.md`（**契约含个人进度，故意放在仓库外**；
> skill 目录里带脱敏模板 `templates/BAISHI_MASTER.template.md` 供他人起自己的契约）——
> **本机路径，换机器要改**。
> 之所以显式挂 `skill-filesystem`：根级的该行在 profile 层是 `disabled: true`，只有 preset 内嵌
> 才生效，且 `customSkillDirs` 不依赖 cwd（项目根 `.dsh/skills` 只在 lookup 带 cwd 时才扫）。

**自检（强烈建议改完 preset 就跑一次）**：

```bash
node scripts/preset-roster.mjs          # 默认 web profile；可传 tui 等
```

它在进程内 boot 一次 profile（随机端口，不打断在跑的实例），直接读 preset 注册表并打印
**每个 preset 的挂载诊断**，broken 时给出原因并以非 0 退出。

> 两个坑（都踩过）：
> 1. **客户端 picker 会隐藏 broken 的 preset**（`ui-agent-preset` 里
>    `presets.filter((p) => p.broken === void 0)`），所以「界面里看不到某个模式」基本就是
>    它挂载失败——详情只在设置页 → 「Agent 预设」的红字里。
> 2. **行 config 里必填字段漏了，会让整个 preset 挂掉**。实例：`@deepseek-ai/dsh-tool-fs-search`
>    的 `sampleOverCapGlobResults` **必填无默认**，漏写导致「百花拜师」整条 broken、picker 里消失。
>    写 preset 时按官方 `@deepseek-ai/dsh-web-app/presets/*.patch.yml` 里的同名行为准。

通用约定：

- 需要 DSH 0.2.x 的**声明式 preset 行**（`@deepseek-ai/dsh-agent-preset`，
  `config = { id, name?, description?, order?, plugins[] }`）。0.1.x 那种
  `~/.dsh/.agent-presets/<id>/{preset.yml,agent.cordis.yml}` 目录式 preset 在 0.2.x
  **已无人读取**；另外 `@deepseek-ai/dsh-persona` 的配置键由 `text` 改为 `prefix`。
- 装了本插件即可在会话的预设选择器里选到；Web 端「Agent 预设」编辑器对它的改动会按 id
  以**覆盖**形式写进 profile patch（profile 层晚于 bundle 层）。因此**不要在 profile patch 里
  再 insert 同名 id**——会 `duplicate loader entry id`。
- 预设里的百花知识库 / 病历本工具是**可选增强**：工具不在时 persona 会降级继续（纯对话辨证开方 /
  落库降级为把笔记正文回给用户），不会报错（未装百花 MCP 时也如此）。


### 事件流格式（每行一个 JSON）

- `turn/start` / `turn/end` / `step/start` / `step/end`：回合 / 步骤边界
- `user/message`：用户消息（`data.text` / `data.source`）
- `assistant/chunk`：流式 token 增量（`data.chunkType` = `text-delta` / `reasoning-delta` / `tool-call-delta`）
- `assistant/message`：完整回复（`data.text` / `data.toolCalls` / `data.usage`）
- `tool/call` / `tool/result`：工具调用开始 / 结束（`data.name` / `data.callId` / `data.isError`）

每个事件都带 `sessionId` / `seq` / `time` / `type`。

### 客户端典型流程（新建会话）

1. `WS /dsh-bridge/stream`（不带 sessionId，带 `cwd`）→ 先收 `{ kind: "session", sessionId }`，再收 `{ kind: "connected", sessionId }`。
2. `POST /dsh-bridge/chat` `{ message, sessionId }` → 立即返回 `{ ok, sessionId }`。
3. WebSocket 持续收到 `assistant/chunk` / `tool/call` / `turn/end` 等事件流，实时渲染。

续聊：`GET .../{id}/history` 拉历史，再 `WS ...?sessionId=id` 订阅，随后 `POST /chat`。

## 安全

桥接接口能让调用方**以本机 DSH 用户的权限驱动 agent**（任意 `cwd` + 全套工具），
属于高权限接口，请遵守：

- **保持 `webServer` 绑定 `127.0.0.1`**（`dsh web` 默认值）。绝不要用 `0.0.0.0`
  直接暴露 DSH 本体到局域网/公网（DSH 会拒绝 `--host 0.0.0.0`）。
- 需要让**局域网内的百花**（如 k8s 容器里的百花 Web）访问桥接接口时，配置
  `lanListen`（如 `"0.0.0.0:3081"`）：插件会起一个**只暴露 `/dsh-bridge/*`** 的
  小服务（同样带 token 鉴权，其余路径一律 404），DSH 核心 webServer 仍只监听
  127.0.0.1，不会把 DSH 的远程执行界面暴露到网络。
- 建议配置共享密钥 `token`（在 `~/.dsh/cordis.patch.yml` 的插件 `config` 中设置）。
  启用后，除 `/status` 外的所有 HTTP 接口要求 `Authorization: Bearer <token>`
  或查询参数 `?token=<token>`；WebSocket 升级要求 `?token=<token>`。百花侧
  通过 `DshApi:Token` 配置同步填入同一密钥。**配置 `lanListen` 为非回环地址时必须设置 token**。
- 本插件**不做**速率限制 / 审计。若需要，请在反向代理层补充。

## 安装与加载

本插件是一个标准的 DSH **组合包（bundle）**：`package.json` 声明了 `dsh.bundle`，
安装后由 profile 组合自动应用其 `cordis.patch.yml` 层，无需手动改补丁。推荐从
GitHub 仓库安装：

```bash
# 1) 进入 web profile 目录，用 DSH 的 plugin 命令安装本包（自动激活组合层）
cd "$HOME\.dsh\profiles\web"
dsh plugin --profile web add github:luminsw/baihua-dsh-plugin
```

> 也可从本地路径安装：`dsh plugin --profile web add link:C:\Users\lumin\src\baihua-dsh-plugin`
> 或用 pnpm 直接：`pnpm add file:C:\Users\lumin\src\baihua-dsh-plugin`。

> ⚠️ **本地路径 / `link:` 安装不会装本包依赖**（`ws`、`@deepseek-ai/schemastery`）：装完要到插件仓库里
> 执行一次 `pnpm install`（仓库已提交 `pnpm-lock.yaml` 固定版本），否则插件加载失败、DSH 日志报
> `failed to import: Cannot find package 'ws'`。`github:` 安装由 pnpm 自己处理，不需要这步。

> ⚠️ 从 git 安装会拉取源码并运行包的 `prepare` 脚本；pnpm ≥ 10 首次需要显式授权
> （`dsh plugin` 会提示把包键加入该 profile 的 `pnpm-workspace.yaml` 的
> `allowBuilds`，然后重新执行 `add`）。

2) 如需鉴权，在用户级补丁 `~/.dsh/cordis.patch.yml` 里**按 id 覆盖 config**
   （插件行由 bundle 自动插入，这里不要再 `insert` 同名行，避免重复）：

```yaml
- id: dsh-baihua-bridge
  config:
    token: 'your-shared-secret'   # 可选；不设置则保持开放（仅限回环）
    drawGatewayUrl: 'http://127.0.0.1:8788'
    drawToken: '<BAIHUA_AI_EXTERNAL_TOKEN>'
```

3) 启动 DSH（`npx @deepseek-ai/dsh web` 或 `dsh web`），插件随 web profile
   在 webServer 上加载。验证：

```bash
curl http://127.0.0.1:3080/dsh-bridge/status
```

> 旧方式（手动复制到 `profiles/node_modules` 再手改 `cordis.patch.yml`）仍然可用，
> 但不享受 `dsh plugin` 的层管理；推荐统一走上面的 bundle 安装。

## 百花侧对接

百花 Web（`services/Baihua.Web`，Blazor Server）通过
`Baihua.Web.Services.DshBridgeService` 作为客户端对接本插件，对应页面为
`/dsh`。DSH 服务地址默认 `http://127.0.0.1:3080`，可在
`appsettings.json` 的 `DshApi` 节覆盖（`BaseUrl` / `Token` / `MaxBufferBytes`）。

## 特性 / 限制

- 会话列表默认只展示**本进程运行期间管理过**的会话；点开会话时通过
  `GET .../{id}/history` 补齐元数据。历史会话（本进程重启后）会通过 DSH 的
  `sessionPersistence` 服务读取持久化日志（自动处理项目目录分组与压缩格式）。
- `POST /chat` 是非阻塞的：agent 在后台执行，过程事件走 WebSocket，避免请求
  挂起拖住任务长跑。
- 模型路由默认沿用 DSH 的 `agentDefaultModel`（与 `dsh web` 当前选择一致）。
- `history` 响应受 `maxBufferedText`（默认 1 MB）限制，超出部分截断并返回
  `truncated: true`。

## 环境要求

- DeepSeek Harness ≥ 0.2.0-rc.2（`@deepseek-ai/dsh-agent` / `dsh-session` /
  `dsh-llm` / `dsh-host-webserver` / `cordis`）；peerDependencies 里的
  `@deepseek-ai/dsh-*` 范围为 `^0.2.0-rc.2`，DSH 大版本升级后需同步 bump
- Node.js ≥ 22.19 或 ≥ 24

## License

MIT
