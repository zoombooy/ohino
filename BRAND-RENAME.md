# 品牌重命名：Happy Friday Lite → o-hino

本分支将平台名称从 **Happy Friday Lite** 改为 **o-hino**，助手人格名（Friday / 周五）同步改为 o-hino。

## 一、改名范围

### 用户可见
- 窗口标题、启动页：`index.html` 的 `<title>` 与 splash
- 安装包信息：`package.json` 的 `name` / `description` / `productName` / `appId`（`com.happyfriday.lite` → `com.ohino.lite`）
- Windows 通知标识：`main.js` 的 `setAppUserModelId`
- 全部 i18n 文案（zh-CN / en-US）：首页、助手、笔记、日程、设置、MCP、Harness、历史
- 系统提示词：`src/config/prompts.js`、笔记 AI 提示词
- 会话导出、消息默认显示名：`AIMessage.vue` / `StreamingAssistantMessage.vue` / `ChatHistoryDrawer.vue` / `HistoryList.vue`
- Logo：`src/assets/images/HPTEXT-b.png` / `HPTEXT-w.png` 重制为 "o-hino" 像素字（1221×333，与原版一致）

### 内部标识符
- MCP server 名 `happy-friday` → `o-hino`，工具前缀 `mcp__happy-friday__*` → `mcp__o-hino__*`
- DSH 插件目录：`plugins/happy-friday-tools` → `plugins/o-hino-tools`，`plugins/happy-friday-knowledge` → `plugins/o-hino-knowledge`
- 插件 name / 包名：`@happy-friday/dsh-*` → `@o-hino/dsh-*`
- patch 文件名：`happy-friday.patch.yml` → `o-hino.patch.yml`，patch id 同步
- Headless CLI：`happyfriday-office` → `ohino-office`
- 凭证 key：`HAPPY_FRIDAY_HARNESS_API_KEY` → `O_HINO_HARNESS_API_KEY`
- 数据目录环境变量：`HAPPY_FRIDAY_DATA_DIR` → `O_HINO_DATA_DIR`

### localStorage 数据键（含迁移）
全部 `happy-friday-*` → `o-hino-*`。`src/main.js` 加入一次性迁移层 `migrateLegacyStorageKeys()`：仅在目标键不存在时把旧键的值搬到新键，**旧键保留不删除**，因此：
- 升级后用户已有的模型配置、主题、聊天模式、会话历史、知识库视图偏好等**不会丢失**
- 回退到旧版本时仍能读取（旧键还在）

## 二、刻意保留的旧名（兼容用途）

以下 4 处保留旧品牌名是**升级兼容逻辑**，不是遗漏：

| 位置 | 用途 |
|---|---|
| `scripts/migrate-harness-config.mjs` 读 `happy-friday.patch.yml` | 清理旧版本升级上来的 patch 文件 |
| `scripts/migrate-harness-config.mjs` 读 `HAPPY_FRIDAY_DATA_DIR` | 旧环境变量名回退 |
| `src-electron/harness/index.js` `delete refs.HAPPY_FRIDAY_HARNESS_API_KEY` | 清理旧凭证 key，避免残留 |
| `src/main.js` `migrateLegacyStorageKeys()` 里的 `happy-friday-*` | 旧 localStorage 键迁移（搬值不删键） |

## 二之二、代码标识符已全量改为 ohino（第二批）

第一批只改了品牌与 UI 文案，组件文件名、路由名、store 模块、i18n 键名仍是旧命名。第二批已全部改掉：

- 目录/文件：`src/views/friday/` → `src/views/ohino/`，`FridayComposer.vue` / `FridayHome.vue` / `FridayConversation.vue` / `FridayLayout.vue` / `FridayAssistant.vue` → `Ohino*`；`store/modules/friday.js` → `ohino.js`；`utils/fridayNavigation.js` → `ohinoNavigation.js`；`i18n/locales/*/friday.json` → `ohino.json`
- 标识符：组件名 / `useFridayStore` → `useOhinoStore` / `addFridayTab` / `fridayNavigation` 系列 / CSS 类 `.friday-*` → `.ohino-*` / i18n 命名空间 `friday.*` → `ohino.*`
- 路由：`/friday` → `/ohino`，路由名 `friday` / `friday-chat` → `ohino` / `ohino-chat`；`/friday` 保留为 `alias`，旧书签仍可打开
- 数据：数据库文件 `friday.db` → `ohino.db`（首次启动就地改名，见 `src-electron/legacy-names.js`）
- 标签页：id 前缀 `friday-N` → `ohino-N`，恢复会话时自动转换（含 `__tab` 查询参数与 `i18nKey`）
- 备份：`friday-backup-*.zip` 仍可识别与恢复；Office CLI `happyfriday-office.cjs` → `ohino-office.cjs`

旧命名的迁移字面量集中在两个文件：`src-electron/legacy-names.js`（主进程）、`src/utils/legacyNames.js`（渲染层）。确认线上用户数据迁移完成前不要删除。

## 三、验证

- 全量测试：`node --test scripts/tests/*.test.mjs` → **69/69 通过**
- 构建：`npm run build` 通过
- 启动：窗口标题显示 `o-hino`，路由自动落到 `/ohino`，旧标签页 `friday-3` 恢复为 `ohino-3`
- 库文件：启动后 `app-data/friday.db` 自动改名为 `app-data/ohino.db`

## 四、启动方式（提醒）

未打包时 `main.js` 走 dev 模式，窗口加载 Vite 的 `http://localhost:5173`。**必须用 `npm run electron:dev` 一条命令同时拉起 Vite 和 Electron**，单独起 Electron 会白屏。详见 `INSTALL-AND-RUN.md`。
