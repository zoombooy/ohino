/**
 * Agent 创建入口
 * ===============
 * 设计参考：Agent智能体设计.md 2.1 / 2.10 / 阶段 2.7
 *
 * 使用 DeepAgent SDK 的 createDeepAgent API 装配 Agent。
 *
 * 关键装配点：
 *   - model: 通过 modelAdapter.js 把项目模型配置适配为 LangChain ChatOpenAI
 *   - backend: 通过 backend.js 装配 CompositeBackend（FilesystemBackend，/memories/ 亦落盘）
 *   - memory: 通过 memoryFiles.js 确保 SOUL/USER/MEMORY/Agent.md 存在，并在每次 invoke 时
 *            从磁盘实时读取注入系统提示词（不使用 SDK memory: 参数，避免 checkpointer
 *            缓存 memoryContents 导致同一会话内 Agent 看到过期内容、edit_file 失败）
 *   - permissions: 通过 permissions.js 配置文件系统权限规则
 *   - tools: 通过 tools/registry.js 构建已注册的 LangChain 工具集
 *   - interruptOn: 通过 tools/registry.js 自动收集 requireApproval=true 的工具
 *   - skills: 通过 skills.js 加载 SKILL 目录
 *   - subagents: 通过 subagents.js 装配预置子 Agent
 *   - checkpointer: MemorySaver，支持 HITL 暂停/恢复
 *   - store: InMemoryStore，跨会话记忆
 */

import { createDeepAgent } from 'deepagents'
import { MemorySaver } from '@langchain/langgraph'
import path from 'path'
import { buildGenerativeUiPrompt } from '../../src/ai/openui-definitions.js'
import { createLogger } from './logger.js'
import { createLangChainModel } from './modelAdapter.js'
import { buildBackend, getAgentRootDir, getSharedStore } from './backend.js'
import { buildPermissions } from './permissions.js'
import { ensureSkillDir, listSkills } from './skills.js'
import { buildSubagents } from './subagents.js'
import { buildLangChainTools, buildInterruptConfig, listRegisteredTools } from './tools/registry.js'
import { createTurnTaint } from './taint.js'
import { filterVisibleTools, visibilityStateFrom } from './tools/visibility.js'
import { loadAgentMcpTools } from './mcp.js'
import { ensureMemoryFiles, listMemoryFiles } from './memoryFiles.js'
// 触发 builtin 工具注册
import './tools/index.js'

const log = createLogger('Core')

// 单例 checkpointer：每个 thread_id 独立，但复用同一个 MemorySaver 实例
let sharedCheckpointer = null

/**
 * 获取共享 MemorySaver 实例
 * @returns {MemorySaver}
 */
export function getCheckpointer() {
  if (!sharedCheckpointer) {
    sharedCheckpointer = new MemorySaver()
    log.info('已创建共享 MemorySaver (checkpointer)')
  }
  return sharedCheckpointer
}

/**
 * 创建 DeepAgent 实例
 *
 * @param {Object} modelConfig 项目模型配置（provider/baseUrl/apiKey/modelName/enableThinking）
 * @param {Object} [options] 额外选项
 * @param {string} [options.folderPath] 用户当前所在的工作区虚拟路径（相对于 Agent 根目录）
 * @param {string} [options.createTarget] 创造模式目标：skill/tool/plugin/other/auto
 * @returns {Promise<Object>} DeepAgent 实例
 */
export async function createAgent(modelConfig, options = {}) {
  const { folderPath = '', unattended = false, createTarget = '', workbenchConnectorId = '', workbenchConnector = null, uiMode = false } = options
  log.info('====== 开始创建 DeepAgent ======')
  if (folderPath) {
    log.info(`用户当前工作目录（虚拟路径）: ${folderPath}`)
  }

  // 1. 确保 SKILL 目录和沙箱目录存在
  ensureSkillDir()
  // 确保四份记忆文件存在（SOUL.md / USER.md / MEMORY.md / Agent.md），供 memory: 参数加载
  ensureMemoryFiles()

  // 2. 创建模型
  const model = createLangChainModel(modelConfig)
  log.info(`模型创建完成: ${modelConfig.modelName}`)

  // 3. 装配后端
  const backend = buildBackend()
  const rootDir = getAgentRootDir()
  log.info(`后端装配完成: rootDir=${rootDir}`)

  // 4. 装配权限规则
  const permissions = buildPermissions()

  // 5. 构建工具集（注册的 builtin + 自定义工具）
  // 工具上下文（ctx）会通过闭包传递给每个 tool handler
  // 注：requestId/threadId/mainWindow 在每次 invoke 时动态注入（见 ipc.js）
  // 这里先用空值构建，运行时通过 ctx 注入
  const toolCtx = {
    db: null, // 将在 ipc.js 中动态填充
    dataDir: null,
    agentRootDir: rootDir,
    mainWindow: null,
    threadId: null,
    requestId: null,
    unattended: false,
    // turn 级污染状态：toolCtx 每次 createAgent 新建，天然按轮隔离，不跨会话残留
    turnTaint: createTurnTaint(),
    logger: createLogger('Tool'),
    emit: () => {} // 占位，运行时覆盖
  }
  // 把用户在插件页添加的第三方插件工具镜像注册进工具集，
  // 这样 LLM 能在对话里像调用内置工具一样选择它们。
  // 失败时降级为无插件，不影响 builtin 工具。
  let bridgedToolCount = 0
  let bridgedToolNames = []
  try {
    const bridge = await import('./pluginBridge.js')
    bridgedToolCount = await bridge.syncPluginTools()
    bridgedToolNames = bridge.getBridgedToolNames()
  } catch (error) {
    log.warn(`插件工具同步跳过: ${error.message}`)
  }

  // 5.1 按当前配置过滤工具组：没有配置任何系统时不注入工作台工具，没有数据源时不注入问数工具，
  //     减少上下文占用。每次 createAgent 都重新读取数据库，因此保存连接器 / 数据源后下次对话自动生效（热重载）。
  let visibleDefinitions = listRegisteredTools()
  try {
    const db = await import('../db.js')
    visibleDefinitions = filterVisibleTools(visibleDefinitions, visibilityStateFrom(db))
  } catch (error) {
    log.warn(`工具组可见性判定失败，按全量工具装配: ${error.message}`)
  }
  const builtinTools = buildLangChainTools(toolCtx, { definitions: visibleDefinitions })
  // 加载已添加的 MCP 服务器工具（外部工具，跨 invoke 复用连接）
  const mcpTools = await loadAgentMcpTools()
  const tools = [...builtinTools, ...mcpTools]
  if (bridgedToolCount > 0) {
    log.info(`已桥接 ${bridgedToolCount} 个插件工具到对话工具集`)
  }
  log.info(`工具集构建完成: ${builtinTools.length} 内置 + ${mcpTools.length} MCP = ${tools.length} 个工具`)

  // 6. 构建 interruptOn 配置（需审批的工具）
  const interruptOn = unattended ? {} : buildInterruptConfig({ definitions: visibleDefinitions })
  log.info(`interruptOn 配置: ${Object.keys(interruptOn).join(', ') || '无'}`)

  // 7. 加载 SKILL
  // SkillsMiddleware 会通过 backend.ls('/SKILL/') 自动加载 Skill 元信息并注入系统提示词
  // 这里仅用于日志统计
  const skills = listSkills()
  log.info(`SKILL 加载完成: ${skills.length} 个技能`)

  // 8. 装配子 Agent
  const subagents = buildSubagents()

  // 9. 实时加载记忆文件内容（filesystem-backed memory）
  //    不使用 createDeepAgent 的 memory: 参数：该参数背后的 createMemoryMiddleware 会把
  //    四份文件内容缓存进 checkpointer state（state.memoryContents），同一会话内仅首次
  //    invoke 从磁盘读取，之后一直复用缓存。后果是 Agent 用 edit_file 更新记忆文件后，
  //    系统提示词仍展示旧内容——后续 edit_file 的 old_string 与磁盘实际内容不符而失败，
  //    磁盘未被写入，重启后看似"丢失"。改为每次创建 Agent（即每次 invoke）时从磁盘实时
  //    读取注入系统提示词，确保 Agent 始终看到最新内容，edit_file 也能正确匹配。
  //    - SOUL.md   定义 o-hino 的人格与说话做事风格
  //    - USER.md   记录用户的习惯与爱好
  //    - MEMORY.md 跨会话长期记忆
  //    - Agent.md  经验与技巧
  const memoryFilesList = listMemoryFiles()
  const memoryContentsBlock = memoryFilesList
    .map((f) => `### /memories/${f.fileName}\n${f.content || '(空)'}`)
    .join('\n\n')

  // 10. 创建 DeepAgent
  const agent = await createDeepAgent({
    model,
    tools,
    backend,
    permissions,
    interruptOn,
    subagents,
    checkpointer: getCheckpointer(),
    store: getSharedStore(),
    skills: ['/SKILL/'],
    systemPrompt:
      '你是 o-hino，这个知识库应用里的智能助手。\n\n' +
      '## 核心能力\n' +
      '- 检索用户的个人/本地知识库（retrieve_knowledge）\n' +
      '- 管理笔记（search_notes / get_note / create_note / update_note）\n' +
      '- 管理日程（list_events / create_event / update_event / delete_event）\n' +
      '- 获取当前系统时间（get_current_time，当用户消息中未包含当前时间时可用）\n' +
      '- 操作 Agent 工作区文件（list_agent_files / read_agent_file / write_agent_file）\n' +
      '- 执行受限 shell 命令（execute_command）\n' +
      '- 执行 Python 代码（python_repl，预装库：pandas/numpy/scipy/matplotlib/seaborn/plotly/openpyxl/xlrd/xlwt/xlsxwriter/requests/beautifulsoup4/lxml/python-dateutil/pytz/PyYAML/jieba/sympy/rich/tabulate/markitdown[all] + 标准库；脚本统一存于 SANDBOX/tmpscript/，输出文件须存于 SANDBOX/ 自建子目录）\n' +
      '- 安装 Python 依赖库（pip_install，当 python_repl 因缺少库失败时可调用本工具通过 pip/pip3 安装缺失的包后重试）\n' +
      '- 调用 REST API（requests_get / requests_post / requests_put / requests_patch / requests_delete）\n' +
      '- 处理 JSON 数据（json_parse / json_extract / json_format）\n' +
      '- 抓取网页正文（fetch_webpage_text，自动去除导航/广告等非正文内容）\n' +
      (mcpTools.length > 0
        ? `## 外部 MCP 工具\n用户已连接 ${mcpTools.length} 个外部 MCP 工具（工具名以 \`mcp__\` 开头，格式为 \`mcp__服务器名__工具名\`）。这些工具来自用户添加的 MCP 服务器，可直接调用。调用前请阅读工具描述确认参数与用途。\n\n`
        : '') +
      (bridgedToolCount > 0
        ? '## 用户插件工具（优先使用）\n' +
          `用户安装了 ${bridgedToolCount} 个插件工具，完整名单：${bridgedToolNames.join('、')}。\n` +
          '这些是用户为特定任务安装的专用能力。**当任务涉及读取/查看/检查 Office 文档（.docx/.xlsx）时，必须只调用上面名单中列出的工具（如 office_docs_read / office_sheet_read / office_check），禁止用 python_repl 手工解压 XML 或 zip 代替**。\n' +
          '**不要调用名称不在名单中的 office_* 工具（例如 office_inspect）：那些是内置 CLI 工具，当前环境未安装 CLI，调用必然失败。**\n' +
          '只读工具可直接调用，写操作会要求用户审批。\n\n'
        : '') +
      '## 文件存放约束（强制）\n' +
      `Agent 工作区根目录绝对路径：${rootDir}\n` +
      `SANDBOX 绝对路径：${path.join(rootDir, 'SANDBOX')}（python_repl 脚本目录与输出目录均在此之下）\n\n` +
      'Agent 工作区根目录下只有以下子目录有特殊用途，**严禁**在其他位置创建文件：\n' +
      '- `/SKILL/`：技能文件（Agent 可读写，支持创建/修改技能；每个技能为子目录，内含 SKILL.md）\n' +
      '- `/memories/`：跨会话记忆（Agent 可读写，用于长期记忆）\n' +
      '- `/SANDBOX/`：**Agent 工作区，所有 LLM 生成的文件（write_file、Python 输出、shell 重定向等）必须存放于此**\n\n' +
      '权限规则已强制约束：写入根目录其他位置（非 /SKILL/、/memories/、/SANDBOX/）会被拒绝。\n' +
      '在 `/SANDBOX/` 下按任务组织子目录，例如：\n' +
      '  - `/SANDBOX/tmpscript/`（python_repl 脚本文件统一存放处，由工具自动保存为 .py，执行后保留不删除，禁止在此目录产生输出文件）\n' +
      '  - `/SANDBOX/data/process/input.json`\n' +
      '  - `/SANDBOX/exports/sheet.xlsx`\n' +
      '注意：python_repl 产生任何输出文件（xlsx/csv/png/json 等）时，必须通过 workDir 参数指定 SANDBOX/ 下的自建子目录作为输出目录；无输出文件的纯计算执行 cwd 落在 `/SANDBOX/tmpscript/`。\n\n' +
      '调用 write_file / edit_file 时，路径必须以 `/SANDBOX/`、`/SKILL/` 或 `/memories/` 开头；其他路径会被权限层拒绝。\n\n' +
      (folderPath
        ? `## 用户当前工作目录\n用户正在 Agent 工作区的以下位置浏览：\`${folderPath === '/' ? '/' : folderPath}\`（相对于 Agent 根目录的虚拟路径）\n\n` +
          '用户在此目录下打开了对话窗口，可能希望对当前目录或其中的文件/文件夹执行操作。\n' +
          '当用户的请求涉及"当前目录"、"这个文件夹"、"这里的文件"等指代时，应理解为指此目录。\n' +
          '若用户在消息中通过 @ 附件指定了具体文件或文件夹，则以 @ 指定的路径为准。\n\n'
        : '') +
      buildWorkbenchPrompt(workbenchConnectorId, workbenchConnector) +
      '## 行为准则\n' +
      '1. 优先使用工具获取信息，避免凭空回答\n' +
      '2. 写操作（创建笔记/日程/文件、执行 Python 代码、POST/PUT/PATCH/DELETE 请求）需用户审批后执行\n' +
      '2.1 调用任何需要审批的工具时，必须填写 riskAssessment。evaluation 必须结合本次实际参数说明具体影响对象、范围或潜在危害，禁止使用泛化的固定句式。\n' +
      '2.2 如果工具需要审批但未填写 riskAssessment，必须先补充风险等级和具体评价，不能省略、留空或使用“请用户确认”等占位文本。\n' +
      '3. 涉及用户隐私的信息不得外泄\n' +
      '4. 用中文回答用户问题\n' +
      '5. 所有文件操作路径必须位于 `/SANDBOX/` 下（/SKILL/、/memories/ 除外）\n\n' +
      '## 记忆系统\n' +
      '以下四份记忆文件已从磁盘实时加载（每次对话前刷新，反映最新内容）：\n\n' +
      memoryContentsBlock + '\n\n' +
      '**更新规则**：当你在对话中学到新的用户偏好、重要事实或经验时，应立即用 `edit_file` 更新对应记忆文件' +
      '（以当前内容片段作为 `old_string`，新内容作为 `new_string`）。更新会立即落盘并在下次对话生效。' +
      '更新应精炼、去重，避免冗长。\n' +
      '注意：`write_file` 无法覆盖已存在的文件，修改记忆文件请务必使用 `edit_file`。\n' +
      buildCreateTargetPrompt(createTarget) +
      buildGenerativeUiPrompt(uiMode)
  })

  log.info('====== DeepAgent 创建完成 ======')
  return { agent, toolCtx, rootDir }
}

/**
 * 根据创造模式的目标生成追加提示词。
 * 只在 createTarget 有值时注入；不同目标给出明确的产出格式与落地路径，
 * 避免模型在工具/插件这类当前无法自动生效的目标上给出无效承诺。
 */
function buildCreateTargetPrompt(createTarget) {
  if (!createTarget || createTarget === 'auto') return ''
  const common = '\n\n## 本次创造目标（用户已指定）\n'
  const guides = {
    skill:
      '用户希望创建一个 Skill。请按以下要求执行：\n' +
      '- 优先调用 `skill-creator` 技能（位于 `/SKILL/skill-creator/`）来设计、编写与验证。\n' +
      '- 每个技能是一个独立子目录 `/SKILL/<技能名>/`，目录内含 `SKILL.md`，可选 references/scripts/assets 子目录。\n' +
      '- `SKILL.md` 必须包含 YAML front matter（name、description），description 要写清触发场景。\n' +
      '- 写入 `/SKILL/<技能名>/` 后会在下次对话自动加载，请在结论中明确告知用户这一点。\n',
    tool:
      '用户希望创建一个工具（Tool）。请按以下要求执行：\n' +
      '- 先说明当前应用的工具是 JS 源码，注册在 `src-electron/agent/tools/registry.js` 与 `tools/builtin/`，需要改源码并重启应用才能生效。\n' +
      '- 不要声称写入 `/SKILL/` 或 `/SANDBOX/` 就能变成可调用工具；那只会产生草稿。\n' +
      '- 在 `/SANDBOX/` 下产出完整草稿：工具实现代码、参数校验、风险等级（是否需要审批）、在 registry 中的注册片段、以及一段给开发者的集成说明。\n' +
      '- 结论中列出用户/开发者还需完成的手动步骤。\n',
    plugin:
      '用户希望创建一个插件（Plugin）。请按以下要求执行：\n' +
      '- 先说明插件需在应用插件页安装（第三方 tgz bundle）后才会出现在对话工具集。\n' +
      '- 在 `/SANDBOX/` 下产出插件包骨架：package.json、manifest（工具名、参数 schema、只读/写操作标记）、工具实现、README 安装说明。\n' +
      '- 不要声称写入 `/SKILL/` 或 `/SANDBOX/` 就能直接生效，必须提示用户在插件页手动安装。\n',
    other:
      '用户希望创造一个未指定类型的产物（文档、脚本、数据文件等）。\n' +
      '- 先确认产物的格式与用途，再到 `/SANDBOX/` 下按任务建子目录存放。\n' +
      '- 若产物其实更适合做成 Skill / Tool / Plugin，请提示用户可以切换对应创建目标重做。\n'
  }
  const guide = guides[createTarget]
  return guide ? common + guide : ''
}

/**
 * 工作台系统上下文提示词。
 * 用户在对话框加号菜单选择了某个第三方系统后，消息会携带 workbenchConnectorId，
 * 这里注入该系统信息与对话驱动的操作指引（报工/签到/任务浏览等）。
 */
function buildWorkbenchPrompt(connectorId, connector) {
  const toolsIntro =
    '## 工作台第三方系统操作\n' +
    '工作台允许用户配置第三方系统（含账号密码与自动化提示词）。相关工具：\n' +
    '- `list_workbench_systems`（只读）：列出已配置的系统\n' +
    '- `get_workbench_tasks`（只读）：查看某系统的缓存任务\n' +
    '- `query_workbench_report`（只读）：查询某系统真实的待报工日清单（含单据 ID、日期、项目、报工表单地址）\n' +
    '- `submit_workbench_report`（写操作，需审批）：提交报工\n' +
    '\n' +
    '### 报工流程（用户说「进行报工」「最近一周没报工」等时必须遵守）\n' +
    '1. 先调用 `query_workbench_report` 取得真实待报工清单；查询失败时如实说明原因，绝不编造报工记录。\n' +
    '2. 把清单逐条列给用户（日期、单据 ID、项目、状态），让用户选择要报哪几天，并询问每条的工作内容与工时。\n' +
    '3. 等用户明确确认后，把选中的 billId、date、hours、content、project 原样传给 `submit_workbench_report`。\n' +
    '4. 该工具是写操作，只会生成待审批动作；如实告知用户「已提交审批、尚未真正写入系统」，不要声称报工已完成。\n'
  if (!connectorId) {
    return toolsIntro +
      '本条消息未指定系统。当用户提到报工、签到、任务等第三方系统操作时，先调用 `list_workbench_systems` 确定目标系统。\n'
  }
  const info = connector
    ? [
        `  名称: ${connector.name}`,
        `  登录地址: ${connector.loginUrl}`,
        connector.username ? `  账号: ${connector.username}` : '',
        connector.description ? `  描述: ${connector.description}` : '',
        connector.prompt ? `  自动化提示词: ${connector.prompt}` : ''
      ].filter(Boolean).join('\n')
    : `  （ID ${connectorId} 未找到配置，请先调用 list_workbench_systems 核实）`
  return toolsIntro +
    `## 用户当前选中的系统\n本条消息通过工作台菜单指定了系统：\n${info}\n系统 ID: \`${connectorId}\`\n` +
    '用户消息中的"报工/签到/查看任务"等操作默认针对该系统执行（工具的 connectorId 传此 ID）。\n' +
    '报工必须先查询真实待报工清单、逐条列给用户选择并确认内容，再调用需审批的写工具。\n'
}

/**
 * 创建带上下文的 Agent（用于每次 invoke）
 * 在 createAgent 基础上，注入运行时 ctx（mainWindow/requestId/threadId 等）
 *
 * @param {Object} modelConfig 项目模型配置
 * @param {Object} runtimeCtx 运行时上下文 { mainWindow, requestId, threadId, dataDir, folderPath }
 * @returns {Promise<{ agent, rootDir }>}
 */
export async function createAgentWithContext(modelConfig, runtimeCtx) {
  let workbenchConnector = null
  if (runtimeCtx?.workbenchConnectorId) {
    try {
      const db = await import('../db.js')
      workbenchConnector = db.getWorkbenchConnector(runtimeCtx.workbenchConnectorId)
    } catch (_e) { /* ignore */ }
  }
  const { agent, toolCtx, rootDir } = await createAgent(modelConfig, {
    folderPath: runtimeCtx?.folderPath || '',
    createTarget: runtimeCtx?.createTarget || '',
    workbenchConnectorId: runtimeCtx?.workbenchConnectorId || '',
    workbenchConnector,
    uiMode: !!runtimeCtx?.uiMode,
    unattended: !!runtimeCtx?.unattended
  })

  // 动态注入运行时上下文
  Object.assign(toolCtx, {
    db: await import('../db.js'),
    dataDir: runtimeCtx.dataDir,
    mainWindow: runtimeCtx.mainWindow,
    threadId: runtimeCtx.threadId,
    requestId: runtimeCtx.requestId,
    unattended: !!runtimeCtx.unattended,
    // 便捷推送 IPC 事件
    emit: runtimeCtx.emit || ((event, payload) => {
      runtimeCtx.mainWindow?.webContents?.send(event, payload)
    })
  })

  // 营造实时施工桥接：工具可通过 ctx.construction.begin/op/ops/ok
  // 把结构化产出逐步推到营造画布，实现「AI 边产出边施工」。
  const { createConstructionSink } = await import('./constructionBridge.js')
  toolCtx.construction = createConstructionSink({
    emit: toolCtx.emit,
    requestId: runtimeCtx.requestId || ''
  })

  return { agent, rootDir }
}
