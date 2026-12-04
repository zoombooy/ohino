# AGENTS.md

面向 AI 编码助手的项目指南。修改本仓库前请先阅读本文件。

## 项目概述

o-hino —— 基于 Electron 42 + Vue 3 的桌面端个人知识智能助手，集成 AI Agent（o-hino）、RAG 知识检索、富文本笔记、绘图、日程日历、Office 套件。所有数据本地存储。

- 技术栈：Electron 42 / Vue 3 / Vite 6 / Pinia / LangChain + DeepAgents / Zvec 向量库 / sql.js (SQLite)
- 语言：纯 JavaScript（无 TypeScript），ESM 为主
- Node >= 20（推荐 22），npm >= 10

## 常用命令

```bash
# 安装依赖（必须带 --legacy-peer-deps，否则安装失败）
npm install --legacy-peer-deps

# 仅前端开发（Vite，端口 5173）
npm run dev

# Electron + 前端联调（完整应用）
npm run electron:dev

# 前端构建验证（改完代码至少跑这个确认可编译）
npm run build

# 运行测试（node:test，无 npm test 脚本；Node 24 下目录参数不会被展开，要用通配符）
node --test "scripts/tests/*.test.mjs"
node --test scripts/*.test.cjs

# 构建安装包（macOS arm64 示例，产物在 release/）
npm run electron:build:mac
```

无 ESLint/Prettier 配置，请遵循现有代码风格：2 空格缩进、单引号、无分号。

## 架构

双进程模型，边界必须清晰：

```
渲染进程 (src/)                    主进程 (main.js + src-electron/)
┌──────────────────┐   preload    ┌─────────────────────────────┐
│ Vue 3 SPA        │◄──preload.cjs◄┤ ipcMain.handle 注册各域命令  │
│ src/views/       │  window.     │ src-electron/               │
│ src/store/       │  electronAPI │ ├── agent/  o-hino 智能体   │
│ src/services/    │              │ ├── rag/    RAG 流水线      │
│ electron.js ─────┼──invoke─────►│ ├── db.js   SQLite          │
└──────────────────┘              │ └── office/ Office 桥接     │
                                  └─────────────────────────────┘
```

- **渲染进程永不直接 import electron**，一律通过 `preload.cjs` 暴露的 `window.electronAPI`，前端封装在 `src/services/electron.js`
- **IPC 模式**：主进程按域用 `ipcMain.handle('域-命令', handler)` 注册（如 `src-electron/agent/ipc.js` 的 `registerAgentCommands`）；主进程推送事件用 `mainWindow.webContents.send(通道, payload)`
- **新增 IPC 命令**：主进程注册 handler → preload.cjs 转发 → 前端 services 封装，三层都要加

### Agent 子系统（src-electron/agent/）

- 工具统一走注册表模式：`registerTool({ name, description, schema, handler, meta })`，见 `src-electron/agent/tools/registry.js`，内置工具在 `tools/builtin/`
- `schema` 必须是**纯 z.object**（需审批的工具会用 `.extend` 注入 riskAssessment，refine/and 包装会报错）
- `meta.requireApproval: true` 的工具自动进入 HITL 审批流程（humanInTheLoop.js），**不得绕过或弱化**
- 工具 description 是写给 LLM 的提示词，用中文、写清用途/参数含义/副作用
- Agent 文件系统权限白名单见 `agent/permissions.js`：仅 `/SKILL/**`、`/memories/**`、`/SANDBOX{,/**}` 可写；LLM 生成的文件只允许落在 SANDBOX
- 跨会话记忆是文件系统实现（/memories/*.md），Agent 通过 edit_file 写入即持久化，无数据库同步

### 插件子系统（src-electron/harness/ + plugins/）

- 默认宿主是 `src-electron/harness/pluginHost.js`：o-hino 主进程内实现 DSH 插件契约的最小子集，不加载 DSH 运行时、不使用 iframe。完整 DSH web 通道仅在 `O_HINO_LEGACY_DSH_WEB=1` 时启用；SDK JSON-RPC 通道需手动开启。
- 插件必须导出 `name` / `inject` / `apply(ctx, config)`。宿主提供 `ctx.on` / `ctx.emit` / `ctx.emitWaterfall` / `ctx.tools` / `ctx.agents`；不要把 Electron / db / zod 依赖带进插件。
- 工具清单只有一处真相：`toolBridge.js` 的 `buildHarnessToolManifest()` 从工具注册表生成 `mcp__o-hino__*` 名称与审批工具列表；不要在其他文件里另行拼接。
- 审批策略插件位于 `plugins/o-hino-tools/`，由本地宿主直接加载；不要再向 DSH home 复制策略文件，也不要把它写进默认 patch。
- 知识库注入插件位于 `plugins/o-hino-knowledge/`；纯逻辑在 `src-electron/harness/knowledgeBridge.js`，本地知识工具在 `harness/index.js` 中直接调用 RAG 检索。
- `agent.inject()` 只排队、不唤醒 driver：同轮生效要靠 `agent/pre-step` waterfall 合并消息，且必须调用 `next()`；两者用 `claimed` 标记互斥，避免重复注入。
- 第三方插件通过 `harness-plugins-*` IPC 管理，注册表与旧 `bundles.json` 共用；启停立即在当前宿主生效，无需重启。
- Harness 会话摘录落盘到 `/memories/HARNESS.md`，只改两个标记之间的段落；新增记忆文件时必须同步五处：默认内容、i18n 两份、`getMemoryPaths()`、记忆管理界面白名单。
- 完整 DSH 通道的历史约束：`@deepseek-ai/dsh 0.2.3-alpha.2` 需 Node >= 24.22.3 与 Electron 43；升级前运行 `npm run harness:migrate -- <dataDir>` 清理 0.1.x patch。默认路径不受这些约束影响。

### RAG 子系统（src-electron/rag/）

流水线：loaders（多格式解析）→ chunkers（父子分块）→ embeddings → vectorstore（Zvec）。多知识库向量统一存储，按 `kb_type` 区分，勿破坏该约定。

### 本地知识图谱（src-electron/knowledge-graph/）

图谱是由本地数据派生的只读索引，不替代向量检索：`model.js` 为纯函数（数据契约/构建/遍历），`service.js` 负责从智能问数元数据与 RAG `parent_docs` 重建并查询。SQLite 表为 `kg_nodes / kg_edges / kg_facts / kg_evidence / kg_aliases / kg_build_state`，写后必须 `saveDb()`；`replaceKgGraph('derived:local', graph)` 按来源整体替换以保证幂等。

- 后端三层：业务术语（`dataquery_terms`）→ 物理表字段（`dataquery_tables/columns`）→ 证据（`parent_docs` / 已验证 SQL 示例）。关系为 `maps_to / contains / fk / supports / mentions`。
- 硬约束：敏感列不建节点；agent 目录不参与构建；图谱证据不保存原始 SQL；不写外部系统，不改变审批门。
- 检索入口：`searchKnowledgeBase` 在结果首条附加 `graphContext`，`retrieve_knowledge` 工具负责回灌 Agent 上下文；另有只读 `query_knowledge_graph` 工具与 `knowledge_graph_status / query / rebuild` IPC。
- 可视化：单一「知识库」入口下，「知识洞察」视图左右并列文档卡片与图谱。图谱由 `document-cards.js` 的 `buildDocumentGraph()` 仅从文档抽取概念生成（文档—概念 / `mentions`），绝不混入问数元数据；用 `layout.js` 的 `radialLayout()` 绘制 SVG，不再引入 3D / WebGL / three.js。旧 `/knowledge-graph` 路径只重定向到 `/knowledge?view=insight`，不再单独占菜单或 Tab。
- 治理：`governance.js`（纯函数）与 `governance-service.js`（本地 CRUD）实现双时态事实（validFrom/validTo/observedAt/supersededBy）、冲突检测、复核队列和决策账本，表为 `kg_conflicts / kg_reviews / kg_decisions`。Agent 侧 `query_kg_governance` 只读；复核、事实写入、实体合并只能由用户在界面确认后经 `kg_governance_*` IPC 执行，绝不回写外部系统。

### 智能问数子系统（src-electron/dataquery/）

把业务数据库以“只读、受限、可审计”的方式接入对话。链路：`drivers/`（各数据库驱动）→ `sqlGuard.js`（SQL 护栏）→ `service.js`（流水线）→ `agent/tools/builtin/dataQueryOps.js`（8 个 `db_*` 工具）。管理页面在 `src/views/dataquery/`。

- **任何 SQL 到达驱动之前必须经过 `sqlGuard.validateSql`**，方言参数取自 `driver.guard`（系统库、受保护对象、禁用表函数）。不得为了“让查询通过”而绕过或放宽护栏
- 表白名单默认是“最近一次扫描到且未被忽略的表”，可在数据源选项里收紧。不带 schema 的表名只在该名字于整个数据源内不重名时放行，重名必须写全名
- 两条执行通道：`db_query` 免审批，只对 `approvalMode = 'auto'` 的数据源开放，行数 / 时限取驱动的严格上限；`db_query_large` 带 `requireApproval: true`，走 HITL。无人值守模式下框架不弹审批，所以它必须自行拒绝“逐条审批”的数据源
- 数据库密码只存 `passwordEnc`（workbench-crypto 加密），明文只存在于 `withConnection` 的调用栈内；对外对象只有 `hasPassword`
- 元数据扫描是增量的：`metadata.planMetadataMerge` 按物理指纹判断结构是否变化，人工标注（业务名 / 说明 / 同义词 / 角色 / 敏感标记）必须保留。`replaceDataquerySchema` 会按最新结构重建全部列，**列级标注靠 `columnManual` 回填**，新增写入路径时别弄丢
- 扫描状态：`never` → `scanning` → `ok` / `error`；连接信息或 schema 白名单变化后置为 `stale`（旧元数据仍可查询，只是提醒重新扫描）。不要用“更新时间晚于扫描时间”判断是否过期——测试连接、切换启用状态也会刷新更新时间
- 影响检索的写入都要走 db.js 的 dataquery 函数——它们会递增 `getDataqueryMetaVersion()`，service 据此让内存索引缓存失效；绕开它们直接写表，检索结果会是旧的
- AI 标注只写入 `aiSuggestion`，经用户点“应用”才进入人工标注字段；样例数据必须经过 `mask.maskSampleRows`
- 新增数据库 = 在 `drivers/` 下新写一个驱动并加入 `drivers/index.js` 的内置列表，service 无需改动。`sqlite` / `clickhouse` 有真实链路测试（`verified: true`）；`mysql` / `postgres` / `mssql` 的 npm 包**不在 package.json 里**（CI 用 `npm ci`，只改 package.json 会导致 lockfile 不一致），按需加载，目前只有用假模块的测试、未经真实实例验证
- 预注入插件 `plugins/o-hino-dataquery/` 只挂在本地 PluginHost，纯逻辑在 `harness/dataQueryBridge.js`；它通过宿主内部工具 `mcp__o-hino__search_data_context` 检索，自己不 import db / Electron
- 问数工具统一标 `meta.group: 'dataquery'`，没有数据源时整组隐藏（`agent/tools/visibility.js`）；新增工具必须带分组标记，否则会在没有数据源时白白占用上下文
- 问数方法论写在内置技能 `public/skills/data-query/SKILL.md`，改工具名或流程时同步更新

### 数据库（src-electron/db.js）

sql.js 内存库 + 防抖落盘。**每条写操作（INSERT/UPDATE/DELETE）之后必须调用 `saveDb()`**，否则数据丢失。表结构在 `initDatabase()` 中以 `CREATE TABLE IF NOT EXISTS` 维护，改表需考虑已有用户的迁移。

## 关键约定

- **注释与日志用中文**（现有代码即如此）；commit message 简洁中文或英文均可
- **所有用户可见文案必须走 i18n**：`src/i18n/locales/` 下 zh-CN 与 en-US 两份都要加，缺一会显示 key
- **Pinia store 按域拆分**在 `src/store/modules/`，新功能新建模块而非塞进 index.js
- **新增 Agent 工具**：在 `tools/builtin/` 新建文件并 registerTool，不要在 ipc.js 里内联定义
- 敏感信息（API Key 等）只存 SQLite 配置表，**严禁写入日志或 send 到渲染进程之外的任何地方**

## 陷阱与红线

1. `resources/office/` 是 `vendor/happyoffice` 子模块的**构建产物**（`npm run office:build` 生成），严禁手改；改 Office 功能去 vendor 子模块
2. `package.json` 的 `build.files` 是显式白名单：新增运行时必需的根目录文件/资源必须同步加入，否则打包含不上
3. `postinstall` 里的修复脚本（fix-langgraph-sdk、fix-dsh-directory-picker-electron、dedupe-nested-deps）是必需的补丁，**不要删除或跳过**
4. 原生模块（sharp、@zvec、@deepseek-ai/*）是平台相关 optionalDependencies，不能跨架构打包；改动后跑 `node scripts/verify-packaged-native-modules.mjs x64`
5. `preload.cjs` 必须保持 CJS（.cjs 后缀），主进程/渲染进程均为 ESM（`"type": "module"`）
6. 不要在渲染进程代码里引用 Node API 或 electron 模块
7. `@deepseek-ai/dsh-invariants`、`/invariant` 子路径、`dsh-experimental-schedule-bundle` 在 0.2.x 已移除，patch 中不得再引用
8. 智能问数的 SQLite 驱动在 worker 线程里执行（`dataquery/drivers/sqliteWorker.js`），**不要改成在主进程同步跑 sql.js**：一条慢查询会卡住整个界面。也不要给这个 Worker 显式传 `execArgv`，会绕过 Node 对可继承参数的过滤

## 完成任务前

1. `npm run build` 确认前端可编译
2. 涉及 scripts/ 或构建流程：跑 `node --test "scripts/tests/*.test.mjs"`（Node 24 下直接传目录会被当成测试文件而报错）
3. 涉及 Agent 工具/IPC：用 `npm run electron:dev` 手动冒烟验证对应功能
4. 新增功能同步更新唯一的中文 README.md（不再维护 README.zh-CN.md / README.en.md）
