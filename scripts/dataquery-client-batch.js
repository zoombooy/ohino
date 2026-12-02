/**
 * 智能问数「客户端内」批量验收入口
 * =================================
 * 以 Electron 主进程方式运行，复用客户端真实链路：
 *   safeStorage/配置 → sql.js 数据库 → Agent → 问数工具 → JDBC 只读查询 → 审批 → 消息落库
 *
 * 用法：
 *   node scripts/launch-electron.mjs scripts/dataquery-client-batch.js \
 *     --out C:/path/result.json --limit 8 --case Q1,Q2
 */
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { app } from 'electron'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const projectRoot = path.resolve(__dirname, '..')

const argv = process.argv.slice(2)
function arg(name, fallback = '') {
  const i = argv.indexOf(`--${name}`)
  return i >= 0 ? (argv[i + 1] || '') : fallback
}
const outPath = path.resolve(arg('out', path.join(projectRoot, 'app-data', 'dataquery-client-batch.json')))
const caseIds = arg('case', '').split(',').map(s => s.trim()).filter(Boolean)
const limit = Number(arg('limit', '8')) || 8
const timeoutMs = Number(arg('timeout', '480000')) || 480000
const modelId = arg('model', '')

function writeOut(payload) {
  fs.mkdirSync(path.dirname(outPath), { recursive: true })
  fs.writeFileSync(outPath, JSON.stringify(payload, null, 2), 'utf8')
}

async function main() {
const resolvedDataDirModule = await import('../src-electron/data-dir.js')
const configModule = await import('../src-electron/config.js')
const dbModule = await import('../src-electron/db.js')
const { createAgentWithContext } = await import('../src-electron/agent/index.js')
const { streamAgentWithHITL } = await import('../src-electron/agent/ipc.js')
const { createThread, touchThread } = await import('../src-electron/agent/memory.js')
const { hasPendingApproval, resolveApprove } = await import('../src-electron/agent/humanInTheLoop.js')
const {
  AGENT_TOOL_APPROVAL,
  AGENT_TOOL_CALL,
  AGENT_TOOL_RESULT,
  CHAT_CHUNK,
  CHAT_REASONING_CHUNK
} = await import('../src-electron/events.js')
const { shouldInjectGenerativeUiPrompt } = await import('../src/ai/openUiIntent.js')

console.log('[batch] modules loaded, waiting app ready')
// 与主进程 main.js 保持一致：userData / appId 会影响 safeStorage 密钥，
// 不一致时数据库里的 safe: 凭据无法解密，JDBC 会报用户名密码错误。
app.setAppUserModelId('com.ohino.lite')
if (!app.isPackaged) app.setPath('userData', path.join(projectRoot, 'app-data', 'electron-user-data'))
// 无窗口批处理进程不需要 GPU；某些集成环境里 GPU 子进程会反复崩溃并拖垮主进程。
app.disableHardwareAcceleration()
app.commandLine.appendSwitch('disable-gpu')
app.commandLine.appendSwitch('disable-gpu-sandbox')
app.commandLine.appendSwitch('disable-software-rasterizer')
if (process.platform === 'win32') app.commandLine.appendSwitch('no-sandbox')
await app.whenReady()
console.log('[batch] app ready')

const resolved = resolvedDataDirModule.resolveDataDir()
console.log('[batch] data dir:', resolved.dataDir)
resolvedDataDirModule.applyUserDataRedirect(resolved.dataDir, resolved.isCustom)
configModule.setDataDir(resolved.dataDir)
dbModule.setDataDir(resolved.dataDir)
resolvedDataDirModule.migrateDataIfNeeded(resolved)
console.log('[batch] init db')
await dbModule.initDb()
console.log('[batch] db ready')
const cryptoModule = await import('../src-electron/workbench-crypto.js')
const encrypted = dbModule.queryAllRaw('select passwordEnc from dataquery_datasources limit 1')[0]?.passwordEnc
console.log('[batch] credential decryptable:', !!cryptoModule.decryptSecret(encrypted))

const config = configModule.loadConfig()
const model = (config.customModels || []).find(m => (modelId ? m.id === modelId : m.id === config.selectedModelId) && m.apiKey)
if (!model) throw new Error('未找到可用的模型，请先在客户端配置模型')
const modelConfig = { ...model, enableThinking: false }

const casesPath = path.join(__dirname, 'dataquery-complex-cases', 'cases.json')
const allCases = JSON.parse(fs.readFileSync(casesPath, 'utf8')).cases
const cases = allCases
  .filter(c => !caseIds.length || caseIds.includes(c.id))
  .slice(0, limit)

const output = {
  startedAt: new Date().toISOString(),
  dataDir: resolved.dataDir,
  model: model.modelName,
  results: []
}
writeOut(output)
console.log(`[batch] start ${cases.length} cases: ${cases.map(c => c.id).join(',')}`)

for (const item of cases) {
  const requestId = `batch-${item.id}-${Date.now()}`
  const started = Date.now()
  const record = {
    id: item.id,
    title: item.title,
    question: item.question,
    sessionId: null,
    answer: '',
    reasoningChars: 0,
    tools: [],
    approvals: 0,
    queryLogs: [],
    error: '',
    elapsedMs: 0
  }

  let latestApprovalTool = ''
  let partialAnswer = ''
  let partialReasoning = ''
  const approvalEvents = []
  const toolEvents = new Map()
  const mainWindow = {
    webContents: {
      send(event, payload) {
        if (event === AGENT_TOOL_APPROVAL) {
          latestApprovalTool = payload?.toolName || ''
          approvalEvents.push({ toolName: latestApprovalTool, at: new Date().toISOString() })
        } else if (event === CHAT_CHUNK) {
          partialAnswer += String(payload?.content || '')
        } else if (event === CHAT_REASONING_CHUNK) {
          partialReasoning += String(payload?.content || '')
        } else if (event === AGENT_TOOL_CALL) {
          toolEvents.set(payload?.toolCallId, {
            toolName: payload?.toolName,
            arguments: payload?.arguments,
            status: 'started',
            output: ''
          })
        } else if (event === AGENT_TOOL_RESULT) {
          const prev = toolEvents.get(payload?.toolCallId) || {}
          toolEvents.set(payload?.toolCallId, {
            ...prev,
            toolName: prev.toolName || payload?.toolName,
            arguments: prev.arguments || payload?.arguments,
            status: payload?.status || 'done',
            output: String(payload?.output || '').slice(0, 4000)
          })
        }
      }
    }
  }

  // 客户端正常审批由用户在弹窗里点确认；批量验收只对问数工具自动批准，
  // 其他高风险工具保持不批准，避免批量任务执行意外操作。
  const approver = setInterval(() => {
    if (hasPendingApproval(requestId) && /^db_/.test(latestApprovalTool)) {
      resolveApprove(requestId)
    }
  }, 100)

  const cancelToken = { cancelled: false, abort() {} }
  try {
    const session = dbModule.createSession(`[批量验收] ${item.title}`, 'agent')
    record.sessionId = session.id
    createThread(`${item.title}`.slice(0, 20))
    touchThread(session.id)
    dbModule.saveMessage(session.id, 'user', item.question)
    dbModule.updateSessionTimestamp(session.id)

    console.log(`[batch] ${item.id} agent creating`)
    const { agent } = await createAgentWithContext(modelConfig, {
      mainWindow,
      requestId,
      threadId: session.id,
      dataDir: resolved.dataDir,
      folderPath: '',
      createTarget: '',
      workbenchConnectorId: '',
      uiMode: shouldInjectGenerativeUiPrompt(undefined, item.question)
    })

    console.log(`[batch] ${item.id} agent invoking`)
    const task = streamAgentWithHITL({
      agent,
      input: { messages: [{ role: 'user', content: item.question }] },
      config: { configurable: { thread_id: session.id } },
      requestId,
      mainWindow,
      cancelToken
    })
    const timeout = new Promise((_, reject) => {
      const timer = setTimeout(() => {
        cancelToken.cancelled = true
        cancelToken.abort()
        reject(new Error(`单题超时 ${timeoutMs}ms`))
      }, timeoutMs)
      task.finally(() => clearTimeout(timer))
    })

    const result = await Promise.race([task, timeout])
    record.answer = result.fullContent || ''
    record.reasoningChars = (result.fullReasoning || '').length
    record.tools = (result.segments || [])
      .filter(s => s.type === 'tool')
      .map(s => ({
        toolName: s.toolName,
        arguments: s.arguments,
        status: s.status,
        output: String(s.output || '').slice(0, 4000)
      }))
    record.approvals = approvalEvents.length
    dbModule.saveMessage(
      session.id,
      'assistant',
      record.answer,
      dbModule.buildAssistantMetadata({ reasoning: result.fullReasoning || '', segments: result.segments || [] })
    )
  } catch (error) {
    record.error = String(error?.message || error).slice(0, 2000)
    if (record.sessionId) {
      dbModule.saveMessage(record.sessionId, 'assistant', `批量验收失败：${record.error}`, { error: true })
    }
  } finally {
    clearInterval(approver)
    record.elapsedMs = Date.now() - started
    if (!record.answer && partialAnswer) record.answer = partialAnswer
    if (!record.reasoningChars && partialReasoning) record.reasoningChars = partialReasoning.length
    if (!record.tools.length && toolEvents.size) record.tools = [...toolEvents.values()]
    try {
      record.queryLogs = dbModule.queryAllRaw(
        'select sql, rowCount, durationMs, status, source, createdAt from dataquery_query_logs where threadId = ? order by createdAt',
        [record.sessionId]
      ).map(r => ({
        sql: String(r.sql || '').slice(0, 3000),
        rowCount: r.rowCount,
        durationMs: r.durationMs,
        status: r.status,
        source: r.source
      }))
    } catch (_e) { /* 日志表查询失败不影响验收 */ }
    output.results.push(record)
    writeOut(output)
    console.log(`[batch] ${item.id} done: ${record.elapsedMs}ms, tools=${record.tools.length}, error=${record.error || '-'}`)
  }
}

output.finishedAt = new Date().toISOString()
writeOut(output)
dbModule.closeDb()
app.exit(0)
}

main().catch(error => {
  console.error('[batch] fatal:', error?.stack || error)
  app.exit(1)
})
