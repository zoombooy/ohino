import { app, ipcMain, shell, dialog } from 'electron'
import fs from 'fs'
import path from 'path'
import TurndownService from 'turndown'
import { CancellationTokens } from './cancellation.js'
import { loadConfig, saveConfig, getDataDir } from './config.js'
import { resolveSessionForMessage } from './session-recovery.js'
import { buildGenerativeUiPrompt } from '../src/ai/openui-definitions.js'
import { shouldInjectGenerativeUiPrompt } from '../src/ai/openUiIntent.js'
import { emitFollowUpSuggestions } from './suggestion-emitter.js'
import * as db from './db.js'
import { streamChat, streamChatWithRagAgent, generateTitle, streamNoteAI, fimCompletion } from './llm.js'
import { exportHtmlToPdf, exportMarkdown } from './pdf.js'
import { runPython, runPythonStreaming, checkPython, getPythonPath } from './python.js'
import {
  getPythonStatus,
  autoDetectPythonSync,
  setPythonPath,
  checkPythonPath,
  verifyPythonDeps,
  invalidatePythonCache
} from './python-env.js'
import { CONFIG_CHANGED, CHAT_DONE, CHAT_ERROR, CHAT_SESSION_CREATED, SESSION_TITLE_UPDATED, NOTE_AI_DONE, NOTE_FIM_RESULT, BACKUP_PROGRESS } from './events.js'
import { createBackup, restoreBackup } from './backup.js'
import { cleanHistoryNow } from './historyClean.js'
import { clearEmbeddingsCache } from './rag/embeddings.js'
import { buildLlmMessage } from './attachmentContext.js'
import { getUsageStats, clearUsage } from './usage.js'
import { queryBalance } from './balance.js'
import { getFileAssocStatus, setFileAssoc, clearFileAssoc } from './file-assoc.js'
import { resolveDataDir, setDataDirPointer, clearDataDirPointer } from './data-dir.js'
import { listProviderModels } from './modelCatalog.js'
import { testChatModel, testEmbeddingModel } from './modelTest.js'
import { registerAgentCommands } from './agent/ipc.js'
import { listToolLogs, getToolHealth } from './agent/memory.js'
import { diagnose as flywheelDiagnose, runOptimization, promoteRun, rollbackRun } from './flywheel.js'
import * as workbench from './workbench.js'
import * as workbenchAutopilot from './workbench-autopilot.js'
import * as dataquery from './dataquery/service.js'
import * as knowledgeGraph from './knowledge-graph/service.js'
import * as knowledgeGovernance from './knowledge-graph/governance-service.js'
import * as taskHub from './task-hub/service.js'
import { getEmbeddingIndexStatus } from './rag/index-status.js'
import * as jdbcJars from './dataquery/jdbcJars.js'
import { sanitizeReportUiAction } from './report-ui-actions.js'
import { sanitizeCapabilityUiAction } from './workbench-capability-ui.js'
import { invokeCapability, listExecutableCapabilities } from './workbench-capability.js'
import { saveCredentialFromUi, getCredentialStatus, listTokenRefreshers } from './workbench-credentials.js'
import {
  registerHarnessCommands,
  syncHarnessConfigurationIfRunning
} from './harness/index.js'
import { getLogDir, setLoggingEnabled } from './logger.js'
import { getShareUrl, getNoteShareUrl, getDrawingShareUrl } from './shareServer.js'
import {
  createAutomationTask,
  getActiveAutomationRun,
  isAutomationRunActive,
  isAutomationTaskRunning,
  updateAutomationTask,
  runAutomationTaskNow
} from './automation.js'
import { registerObsidianCommands } from './obsidian/ipc.js'
import { registerInboxCommands } from './inbox/ipc.js'

const cancelTokens = new CancellationTokens()

function noteFileName(title, usedNames, exportDir) {
  const baseName = String(title || '未命名笔记')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .replace(/[. ]+$/g, '')
    .trim()
    .slice(0, 120) || '未命名笔记'

  let index = 1
  let fileName = `${baseName}.md`
  while (usedNames.has(fileName.toLowerCase()) || fs.existsSync(path.join(exportDir, fileName))) {
    index += 1
    fileName = `${baseName} (${index}).md`
  }
  usedNames.add(fileName.toLowerCase())
  return fileName
}

function noteHtmlToMarkdown(html) {
  const turndown = new TurndownService({
    headingStyle: 'atx',
    codeBlockStyle: 'fenced',
    bulletListMarker: '-'
  })
  turndown.addRule('taskListItems', {
    filter: node => node.nodeName === 'LI' && node.getAttribute('data-type') === 'taskItem',
    replacement: (content, node) => {
      const checkbox = node.querySelector('input[type="checkbox"]')
      return `- [${checkbox?.hasAttribute('checked') ? 'x' : ' '}] ${content.trim()}\n`
    }
  })
  return turndown.turndown(html || '')
}

/**
 * 校验模型配置：确保用户已配置自己的大模型
 * 若未配置或配置不完整，抛出错误提示用户前往设置
 * @param {Object} model 前端传入的模型配置
 * @returns {Object} 可用于 LLM 调用的模型配置
 */
function validateModelConfig(model) {
  if (!model || !model.apiKey || !model.modelName || !model.baseUrl) {
    throw new Error('未配置大模型，请在设置中添加自己的模型')
  }
  return model
}

// 扫描 KB 根目录下所有 .note 文件，返回匹配 noteId 的文件路径列表
function findNoteRefFiles(noteId) {
  const dataDir = getDataDir()
  if (!dataDir) return []
  const kbRoot = path.join(dataDir, 'knowledge')
  if (!fs.existsSync(kbRoot)) return []

  const results = []
  function walk(dir) {
    let entries
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch (e) {
      return
    }
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        walk(fullPath)
      } else if (entry.name.endsWith('.note')) {
        try {
          const raw = fs.readFileSync(fullPath, 'utf-8')
          const meta = JSON.parse(raw)
          if (meta.noteId === noteId) {
            results.push({ path: fullPath, meta })
          }
        } catch (e) {
          // 损坏的 .note 文件，跳过
        }
      }
    }
  }
  walk(kbRoot)
  return results
}

// 笔记标题变更时，同步更新关联 .note 文件内 JSON 的 title 字段
// 文件名使用 noteId 永不变，只需更新内容
function syncNoteRefOnRename(noteId, newTitle) {
  const refs = findNoteRefFiles(noteId)
  for (const ref of refs) {
    try {
      const updatedMeta = { ...ref.meta, title: newTitle || '未命名笔记' }
      fs.writeFileSync(ref.path, JSON.stringify(updatedMeta, null, 2), 'utf-8')
    } catch (e) {
      console.error('[Commands] syncNoteRefOnRename error:', e)
    }
  }
}

// 笔记删除时，同步删除关联的 .note 文件
function syncNoteRefOnDelete(noteId) {
  const refs = findNoteRefFiles(noteId)
  for (const ref of refs) {
    try {
      fs.unlinkSync(ref.path)
    } catch (e) {
      console.error('[Commands] syncNoteRefOnDelete error:', e)
    }
  }
}

export function registerCommands(mainWindow) {
  console.log('[Commands] Starting to register all IPC handlers...')

  // 营造「实时施工」演示入口：以一段示例报表蓝图驱动 construction-* 事件流，
  // 让渲染层画布随事件实时生长（用于验证实时通道 + 直观体验，不写任何业务数据）。
  ipcMain.handle('construction-demo', async () => {
    const { createConstructionSink } = await import('./agent/constructionBridge.js')
    const sink = createConstructionSink({
      emit: (event, payload) => mainWindow?.webContents?.send(event, payload),
      requestId: 'demo'
    })
    const views = [
      { id: 'rp-dashboard', title: '看板', count: 4 },
      { id: 'rp-detail', title: '明细' }
    ]
    const stages = [
      { id: 'rp-understand', title: '理解需求', viewId: 'rp-dashboard', detail: '统计检查与整改情况', items: [] },
      { id: 'rp-metrics', title: '核心指标', viewId: 'rp-dashboard', items: [{ id: 'i1', label: '本期检查' }, { id: 'i2', label: '待整改' }, { id: 'i3', label: '完成率' }, { id: 'i4', label: '逾期项' }] },
      { id: 'rp-chart', title: '图表', viewId: 'rp-dashboard', items: [{ id: 'c1', label: '月度趋势' }, { id: 'c2', label: '状态占比' }] },
      { id: 'rp-table', title: '明细表', viewId: 'rp-detail', items: [{ id: 't1', label: '待整改明细' }] },
      { id: 'rp-verify', title: '校验报表', viewId: 'rp-detail', detail: '通过', items: [] }
    ]
    sink.begin('统计本期检查与整改情况，生成一份看板', views)
    sink.op({ op: 'setPlan', plan: { request: '统计本期检查与整改情况，生成一份看板', stages }, views })
    const pace = 260
    const wait = (ms) => new Promise((r) => setTimeout(r, ms))
    const metrics = [
      { label: '本期检查', value: '128', delta: '+12.6%', trend: 'up', x: 40, y: 50, width: 220, height: 104 },
      { label: '待整改', value: '23', delta: '-8.2%', trend: 'down', x: 286, y: 50, width: 220, height: 104 },
      { label: '整改完成率', value: '86.4%', delta: '+5.1%', trend: 'up', x: 532, y: 50, width: 220, height: 104 },
      { label: '逾期项', value: '6', delta: '+2', trend: 'warn', x: 778, y: 50, width: 180, height: 104 }
    ]
    for (let i = 0; i < metrics.length; i++) {
      sink.op({ op: 'addComponent', id: `demo-m-${i}`, stageId: 'rp-metrics', viewId: 'rp-dashboard', component: 'MetricCard', props: { id: `demo-m-${i}`, ...metrics[i] }, action: i === 0 ? '写指标「本期检查」' : '写指标' })
      await wait(pace)
    }
    sink.op({ op: 'addComponent', id: 'demo-bar', stageId: 'rp-chart', viewId: 'rp-dashboard', component: 'ChartCard', props: { id: 'demo-bar', kind: 'bar', title: '检查数量月度趋势', subtitle: '单位：项', bars: [{ label: '1月', value: 62 }, { label: '2月', value: 48 }, { label: '3月', value: 75 }, { label: '4月', value: 58 }, { label: '5月', value: 88 }, { label: '6月', value: 70 }], x: 40, y: 182, width: 600, height: 360 }, action: '画趋势图' })
    await wait(pace)
    sink.op({ op: 'addComponent', id: 'demo-table', stageId: 'rp-table', viewId: 'rp-detail', component: 'ReportTable', props: { id: 'demo-table', title: '待整改明细', columns: ['问题编号', '来源文档', '责任人', '期限', '状态'], rows: [['YH-0081', '现场检查记录 6月', '张伟', '2026-12-20', '整改中'], ['YH-0078', '安全检查表 Q2', '李娜', '2026-12-18', '整改中'], ['YH-0074', '巡检报告 5月', '王强', '2026-12-10', '逾期']], x: 40, y: 50, width: 918, height: 480 }, action: '生成明细表' })
    sink.ok('演示看板已实时画出 6 个组件。')
    return { ok: true, message: 'demo construction stream sent' }
  })

  ipcMain.handle('get-config', () => {
    return loadConfig()
  })

  ipcMain.handle('save-config', (_event, config) => {
    const previousConfig = loadConfig()
    const result = saveConfig(config)
    if (previousConfig.runtimeLogsEnabled !== config.runtimeLogsEnabled) {
      const enabled = setLoggingEnabled(config.runtimeLogsEnabled !== false)
      if (!enabled && config.runtimeLogsEnabled !== false) {
        return { success: false, error: 'Failed to enable runtime logs' }
      }
    }
    // 模型配置变更时清除 Embedding 缓存
    clearEmbeddingsCache()
    mainWindow.webContents.send(CONFIG_CHANGED, config)
    syncHarnessConfigurationIfRunning().catch(error => {
      console.warn('[Commands] Failed to sync Harness model config:', error.message)
    })
    return result
  })

  // 系统文件关联：查询/设置/取消本客户端作为系统默认打开程序
  ipcMain.handle('file-assoc-get-status', () => {
    return getFileAssocStatus()
  })

  ipcMain.handle('file-assoc-set', (_event, args) => {
    return setFileAssoc(args?.groups || [])
  })

  ipcMain.handle('file-assoc-clear', (_event, args) => {
    return clearFileAssoc(args?.groups || [])
  })

  // ===== 数据存储目录设置 =====

  // 当前数据目录信息
  ipcMain.handle('data-dir-get', () => {
    const resolved = resolveDataDir()
    return {
      current: getDataDir() || resolved.dataDir,
      isCustom: resolved.isCustom,
      defaultDir: resolved.defaultDir
    }
  })

  // 选择数据目录（原生目录对话框 + 可写性校验）
  ipcMain.handle('data-dir-select', async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: '选择数据存储目录',
      properties: ['openDirectory', 'createDirectory']
    })
    if (result.canceled || !result.filePaths || result.filePaths.length === 0) {
      return { success: false, canceled: true }
    }
    const dir = result.filePaths[0]
    try {
      const probe = path.join(dir, '.data-dir-probe')
      fs.writeFileSync(probe, 'ok')
      fs.unlinkSync(probe)
    } catch {
      return { success: false, error: 'Directory is not writable' }
    }
    return { success: true, path: dir }
  })

  // 设置数据目录（写指针文件，下次启动迁移并生效）
  ipcMain.handle('data-dir-set', (_event, args) => {
    const dir = args?.dir
    if (!dir || !path.isAbsolute(dir)) {
      return { success: false, error: 'Invalid directory' }
    }
    const resolved = resolveDataDir()
    if (dir === resolved.dataDir) {
      return { success: true, needRestart: false }
    }
    try {
      setDataDirPointer(dir)
      return { success: true, needRestart: true }
    } catch (e) {
      return { success: false, error: e.message }
    }
  })

  // 恢复默认数据目录（删除指针文件，下次启动生效）
  ipcMain.handle('data-dir-reset', () => {
    try {
      const resolved = resolveDataDir()
      if (!resolved.isCustom) {
        return { success: true, needRestart: false }
      }
      clearDataDirPointer()
      return { success: true, needRestart: true }
    } catch (e) {
      return { success: false, error: e.message }
    }
  })

  // 应用重启（用于数据目录切换后立即生效）
  ipcMain.handle('app-relaunch', () => {
    app.relaunch()
    app.exit(0)
  })

  ipcMain.handle('get-platform', () => {
    return process.platform
  })

  ipcMain.handle('save-file-dialog', async (_event, options) => {
    const result = await dialog.showSaveDialog(mainWindow, {
      defaultPath: options?.defaultPath,
      filters: options?.filters || []
    })
    return result.filePath || null
  })

  ipcMain.handle('open-file-dialog', async (_event, options) => {
    const properties = options?.properties || ['openFile']
    const result = await dialog.showOpenDialog(mainWindow, {
      properties,
      filters: options?.filters || []
    })
    if (result.canceled) return null
    return properties.includes('multiSelections') ? result.filePaths : result.filePaths[0]
  })

  ipcMain.handle('get_sessions', () => {
    return db.getSessions()
  })

  // 全局搜索会话（只读）：按标题或消息内容检索
  ipcMain.handle('search_sessions', (_event, args) => {
    return db.searchSessions(args?.keyword, args?.limit)
  })

  ipcMain.handle('get_sessions_with_stats', (_event, args) => {
    return db.getSessionsWithStats(args?.startDate, args?.endDate)
  })

  ipcMain.handle('get_session', (_event, args) => {
    return db.getSession(args.sessionId)
  })

  ipcMain.handle('create_session', (_event, args) => {
    return db.createSession(args?.title)
  })

  ipcMain.handle('update_session_title', (_event, args) => {
    const result = db.updateSessionTitle(args.sessionId, args.title)
    mainWindow.webContents.send(SESSION_TITLE_UPDATED, {
      sessionId: args.sessionId,
      title: args.title
    })
    return result
  })

  ipcMain.handle('delete_session', (_event, args) => {
    const result = db.deleteSession(args.sessionId)
    if (result.automationRunsDeleted > 0) {
      mainWindow.webContents.send('automation-updated')
    }
    return true
  })

  ipcMain.handle('get_session_messages', (_event, args) => {
    return db.getMessages(args.sessionId)
  })

  // 生成内网分享链接：返回只读对话查看页面的 URL
  ipcMain.handle('get-share-link', (_event, args) => {
    const url = getShareUrl(args.sessionId)
    if (!url) {
      return { success: false, error: '分享服务未启动' }
    }
    return { success: true, url }
  })

  // 生成笔记内网分享链接
  ipcMain.handle('get-note-share-link', (_event, args) => {
    const url = getNoteShareUrl(args.noteId)
    if (!url) {
      return { success: false, error: '分享服务未启动' }
    }
    return { success: true, url }
  })

  // 生成画布内网分享链接（只读查看）
  ipcMain.handle('get-drawing-share-link', (_event, args) => {
    const url = getDrawingShareUrl(args.canvasId)
    if (!url) {
      return { success: false, error: '分享服务未启动' }
    }
    return { success: true, url }
  })

  ipcMain.handle('save_message', (_event, args) => {
    return db.saveMessage(args.sessionId, args.role, args.content)
  })

  ipcMain.handle('rollback_session', (_event, args) => {
    db.rollbackSession(args.sessionId, args.messageId)
    return true
  })

  ipcMain.handle('chat_with_memory', async (_event, args) => {
    const { requestId, sessionId, model, message, enableThinking, systemPrompt, useKnowledgeBase, kbName, kbCategoryId, folderPath, topK, attachments, uiMode } = args

    let currentSessionId = sessionId
    let isNewSession = false
    let userMessageId = null

    // 校验模型配置：确保用户已配置自己的大模型
    const effectiveModel = validateModelConfig(model)

    try {
      // 标签页里带着已删除的 sessionId 时自动建新会话并换绑，避免 Session not found
      const resolved = resolveSessionForMessage(db, sessionId, message, 'chat', folderPath)
      currentSessionId = resolved.sessionId
      isNewSession = resolved.isNewSession

      // 保存用户消息到数据库（简洁引用格式）
      const userMsg = db.saveMessage(currentSessionId, 'user', message)
      userMessageId = userMsg.id
      db.updateSessionTimestamp(currentSessionId)

      if (isNewSession) {
        // 立即通知前端绑定真实 sessionId，避免侧边栏出现该会话后切回时找不到正在输出的流
        mainWindow.webContents.send(CHAT_SESSION_CREATED, {
          requestId,
          sessionId: currentSessionId
        })
        const modelClone = { ...effectiveModel }
        const sessionIdClone = currentSessionId
        const userMsgClone = message
        setImmediate(async () => {
          try {
            const title = await generateTitle(modelClone, userMsgClone)
            db.updateSessionTitle(sessionIdClone, title)
            mainWindow.webContents.send(SESSION_TITLE_UPDATED, {
              sessionId: sessionIdClone,
              title
            })
          } catch (_e) {
          }
        })
      }

      const dbMessages = db.getMessages(currentSessionId)
      let historyMessages = dbMessages.map(m => ({
        role: m.role,
        content: m.content
      }))

      // 如果有 @ 引用附件，将最后一条用户消息替换为 LLM 完整格式（含引用内容）
      // 数据库仍存储简洁格式，仅 LLM 输入使用完整格式
      if (attachments && attachments.length > 0) {
        const llmContent = buildLlmMessage(message, attachments, 'chat')
        historyMessages = historyMessages.slice(0, -1)
        historyMessages.push({ role: 'user', content: llmContent })
      }

      const appConfig = loadConfig()
      const effectiveSystemPrompt = (systemPrompt || appConfig.systemPrompt) + buildGenerativeUiPrompt(shouldInjectGenerativeUiPrompt(uiMode, message))
      const allMessages = [
        { role: 'system', content: effectiveSystemPrompt },
        ...historyMessages
      ]

      const cancelToken = cancelTokens.insert(requestId)

      // 选择了知识库时走 RAG Agent：由 LLM 通过 Function Calling 自主决定是否检索
      // 工作区(agent)不参与向量化与检索，跳过 RAG 配置
      const isAgentKb = kbCategoryId === 'agent'
      const ragConfig = (!isAgentKb && (useKnowledgeBase || kbName || kbCategoryId || folderPath))
        ? { kbName: kbName || '', kbCategoryId: kbCategoryId || '', folderPath: folderPath || '', topK: topK || 3 }
        : null

      let fullContent = ''
      let fullReasoning = ''
      let ragSources = []

      try {
        const result = ragConfig
          ? await streamChatWithRagAgent(mainWindow, allMessages, effectiveModel, requestId, currentSessionId, enableThinking || false, cancelToken, ragConfig)
          : await streamChat(mainWindow, allMessages, effectiveModel, requestId, currentSessionId, enableThinking || false, cancelToken)
        fullContent = result.fullContent
        fullReasoning = result.fullReasoning
        ragSources = Array.isArray(result.sources) ? result.sources : []
      } catch (e) {
        cancelTokens.remove(requestId)
        throw e
      }

      cancelTokens.remove(requestId)

      const assistantMetadata = {
        ...db.buildAssistantMetadata({ reasoning: fullReasoning }),
        ...(ragSources.length > 0 ? { sources: ragSources } : {})
      }
      const assistantMsg = db.saveMessage(currentSessionId, 'assistant', fullContent, assistantMetadata)
      db.updateSessionTimestamp(currentSessionId)

      mainWindow.webContents.send(CHAT_DONE, {
        requestId,
        sessionId: currentSessionId,
        fullContent,
        reasoningContent: fullReasoning,
        sources: ragSources,
        messageId: assistantMsg.id,
        userMessageId
      })

      emitFollowUpSuggestions({
        mainWindow,
        requestId,
        sessionId: currentSessionId,
        messageId: assistantMsg.id,
        model: effectiveModel,
        userMessage: message,
        assistantContent: fullContent
      })

      return { sessionId: currentSessionId }
    } catch (e) {
      // 将异常也作为助手消息保存，历史记录再次打开时不会出现用户消息后空白。
      if (currentSessionId && userMessageId) {
        const errorContent = `请求失败：${e?.message || String(e)}`
        db.saveMessage(currentSessionId, 'assistant', errorContent, { error: true })
        db.updateSessionTimestamp(currentSessionId)
      }
      // 任何阶段出错都通知前端，避免前端一直处于 streaming 状态
      mainWindow.webContents.send(CHAT_ERROR, {
        requestId,
        sessionId: currentSessionId || null,
        error: e?.message || String(e)
      })
      throw e
    }
  })

  ipcMain.handle('chat_without_memory', async (_event, args) => {
    const { requestId, model, message, enableThinking, useKnowledgeBase, kbName, kbCategoryId, folderPath, topK, attachments, skipSuggestions, uiMode } = args

    // 校验模型配置：确保用户已配置自己的大模型
    const effectiveModel = validateModelConfig(model)

    try {
      const appConfig = loadConfig()
      // 如果有 @ 引用附件，将用户消息替换为 LLM 完整格式（含引用内容）
      const userContent = (attachments && attachments.length > 0)
        ? buildLlmMessage(message, attachments, 'memoryless')
        : message
      const messages = [
        { role: 'system', content: appConfig.systemPrompt + buildGenerativeUiPrompt(shouldInjectGenerativeUiPrompt(uiMode, message)) },
        { role: 'user', content: userContent }
      ]

      const cancelToken = cancelTokens.insert(requestId)

      // 选择了知识库时走 RAG Agent：由 LLM 通过 Function Calling 自主决定是否检索
      // 工作区(agent)不参与向量化与检索，跳过 RAG 配置
      const isAgentKb = kbCategoryId === 'agent'
      const ragConfig = (!isAgentKb && (useKnowledgeBase || kbName || kbCategoryId || folderPath))
        ? { kbName: kbName || '', kbCategoryId: kbCategoryId || '', folderPath: folderPath || '', topK: topK || 3 }
        : null

      let fullContent = ''
      let fullReasoning = ''
      let ragSources = []

      try {
        const result = ragConfig
          ? await streamChatWithRagAgent(mainWindow, messages, effectiveModel, requestId, null, enableThinking || false, cancelToken, ragConfig)
          : await streamChat(mainWindow, messages, effectiveModel, requestId, null, enableThinking || false, cancelToken)
        fullContent = result.fullContent
        fullReasoning = result.fullReasoning
        ragSources = Array.isArray(result.sources) ? result.sources : []
      } catch (e) {
        cancelTokens.remove(requestId)
        throw e
      }

      cancelTokens.remove(requestId)

      mainWindow.webContents.send(CHAT_DONE, {
        requestId,
        sessionId: null,
        fullContent,
        reasoningContent: fullReasoning,
        sources: ragSources,
        messageId: null,
        userMessageId: null
      })

      if (!skipSuggestions) {
        emitFollowUpSuggestions({
          mainWindow,
          requestId,
          sessionId: null,
          messageId: null,
          model: effectiveModel,
          userMessage: message,
          assistantContent: fullContent
        })
      }

      return {}
    } catch (e) {
      // 无记忆模式没有 session，错误由前端展示即可。
      // 任何阶段出错都通知前端，避免前端一直处于 streaming 状态
      mainWindow.webContents.send(CHAT_ERROR, {
        requestId,
        sessionId: null,
        error: e?.message || String(e)
      })
      throw e
    }
  })

  // 竞技模式落库：一次提问对应一个 session（mode=arena），先保存用户消息，
  // 各模型完成后再以独立 assistant 消息落库，metadata 携带模型标识用于历史回看重建对比卡片。
  ipcMain.handle('arena_start', async (_event, args) => {
    const { sessionId, message, folderPath, arenaRunId, model } = args || {}
    let currentSessionId = sessionId || ''
    let isNewSession = false
    try {
      if (!currentSessionId || !db.getSession(currentSessionId)) {
        const session = db.createSession(message.slice(0, 20) || '竞技对话', 'arena', folderPath || '')
        currentSessionId = session.id
        isNewSession = true
      } else {
        db.updateSessionFolderPath(currentSessionId, folderPath || '')
      }

      const userMsg = db.saveMessage(currentSessionId, 'user', message, { arenaRunId })
      db.updateSessionTimestamp(currentSessionId)

      if (isNewSession && model) {
        const modelClone = { ...model }
        const sessionIdClone = currentSessionId
        setImmediate(async () => {
          try {
            const title = await generateTitle(modelClone, message)
            db.updateSessionTitle(sessionIdClone, title)
            mainWindow.webContents.send(SESSION_TITLE_UPDATED, {
              sessionId: sessionIdClone,
              title
            })
          } catch (_e) {
          }
        })
      }

      return { sessionId: currentSessionId, userMessageId: userMsg.id, arenaRunId }
    } catch (e) {
      mainWindow.webContents.send(CHAT_ERROR, {
        requestId: arenaRunId || '',
        sessionId: currentSessionId || null,
        error: e?.message || String(e)
      })
      throw e
    }
  })

  ipcMain.handle('arena_save_result', (_event, args) => {
    const { sessionId, arenaRunId, modelId, modelName, provider, providerLabel, content, reasoning, elapsedMs, error } = args || {}
    if (!sessionId || !db.getSession(sessionId)) return { success: false, error: 'Session not found' }

    const metadata = {
      arena: true,
      arenaRunId: arenaRunId || '',
      modelId: modelId || '',
      modelName: modelName || modelId || '',
      provider: provider || '',
      providerLabel: providerLabel || '',
      elapsedMs: Number(elapsedMs) || 0,
      ...(error ? { error: String(error) } : {})
    }
    const assistantMsg = db.saveMessage(
      sessionId,
      'assistant',
      content || '',
      { ...metadata, ...db.buildAssistantMetadata({ reasoning }) }
    )
    db.updateSessionTimestamp(sessionId)
    return { success: true, messageId: assistantMsg.id }
  })

  ipcMain.handle('stop_chat', (_event, args) => {
    cancelTokens.cancel(args.requestId)
    return true
  })

  // ===== 数据飞轮：工具观测与反馈信号 =====
  ipcMain.handle('list_tool_logs', (_event, args) => {
    return listToolLogs(args || {})
  })

  ipcMain.handle('get_tool_health', (_event, args) => {
    return getToolHealth(args || {})
  })

  ipcMain.handle('log_feedback', (_event, args) => {
    return db.logFeedback(args || {})
  })

  ipcMain.handle('list_feedback', (_event, args) => {
    return db.listFeedback(args || {})
  })

  ipcMain.handle('delete_feedback', (_event, args) => {
    return db.deleteFeedback(args.id)
  })

  // ===== 数据飞轮：诊断 → 候选 → 评测 → 晋升 =====
  ipcMain.handle('flywheel_diagnose', () => {
    try { return { success: true, data: flywheelDiagnose() } }
    catch (e) { return { success: false, error: e.message } }
  })

  ipcMain.handle('flywheel_list_runs', (_event, args) => {
    try { return { success: true, runs: db.listFlywheelRuns({ limit: args?.limit || 50 }) } }
    catch (e) { return { success: false, error: e.message } }
  })

  ipcMain.handle('flywheel_get_run', (_event, args) => {
    try {
      const run = db.getFlywheelRun(args?.runId)
      return run ? { success: true, run } : { success: false, error: '运行记录不存在' }
    } catch (e) { return { success: false, error: e.message } }
  })

  ipcMain.handle('flywheel_optimize', async (_event, args) => {
    try { return { success: true, result: await runOptimization(args || {}) } }
    catch (e) { return { success: false, error: e.message } }
  })

  ipcMain.handle('flywheel_promote', (_event, args) => {
    try { return { success: true, promotion: promoteRun(args?.runId) } }
    catch (e) { return { success: false, error: e.message } }
  })

  ipcMain.handle('flywheel_rollback', (_event, args) => {
    try { return { success: true, rollback: rollbackRun(args?.runId) } }
    catch (e) { return { success: false, error: e.message } }
  })

  // ===== 工作台：第三方系统连接器骨架 =====
  ipcMain.handle('workbench_overview', () => {
    try { return { success: true, data: workbench.overview() } }
    catch (e) { return { success: false, error: e.message } }
  })

  ipcMain.handle('workbench_list_connectors', () => {
    try { return { success: true, connectors: workbench.listConnectors() } }
    catch (e) { return { success: false, error: e.message } }
  })

  ipcMain.handle('workbench_list_adapters', () => {
    try { return { success: true, adapters: workbench.listSystemAdapters() } }
    catch (e) { return { success: false, error: e.message } }
  })

  ipcMain.handle('workbench_get_connector', (_event, args) => {
    try { return { success: true, connector: workbench.getConnector(args?.id) } }
    catch (e) { return { success: false, error: e.message } }
  })

  ipcMain.handle('workbench_get_profile', (_event, args) => {
    try { return { success: true, profile: workbench.getProfile(args?.connectorId) } }
    catch (e) { return { success: false, error: e.message } }
  })

  ipcMain.handle('workbench_generate_profile', async (_event, args) => {
    try { return await workbench.generateConnectorProfile(args || {}) }
    catch (e) { return { ok: false, error: e.message } }
  })

  ipcMain.handle('workbench_confirm_profile', (_event, args) => {
    try { return workbench.confirmProfile(args || {}) }
    catch (e) { return { ok: false, error: e.message } }
  })

  // 工作台配置变化会改变工具组可见性，触发 Harness 按新签名重建工具清单。
  const syncHarnessAfterWorkbenchChange = () => {
    syncHarnessConfigurationIfRunning().catch(error => {
      console.warn('[Commands] Failed to sync Harness after workbench change:', error.message)
    })
  }

  ipcMain.handle('workbench_save_connector', (_event, args) => {
    try {
      const connector = workbench.saveConnector(args || {})
      syncHarnessAfterWorkbenchChange()
      return { success: true, connector }
    }
    catch (e) { return { success: false, error: e.message } }
  })

  ipcMain.handle('workbench_delete_connector', (_event, args) => {
    try {
      const result = workbench.deleteConnector(args?.id)
      syncHarnessAfterWorkbenchChange()
      return { success: true, result }
    }
    catch (e) { return { success: false, error: e.message } }
  })

  ipcMain.handle('workbench_set_login_status', (_event, args) => {
    try { return { success: true, connector: workbench.setLoginStatus(args?.id, args?.status) } }
    catch (e) { return { success: false, error: e.message } }
  })

  ipcMain.handle('workbench_list_tasks', (_event, args) => {
    try { return { success: true, tasks: workbench.listTasks(args || {}) } }
    catch (e) { return { success: false, error: e.message } }
  })

  ipcMain.handle('workbench_sync_tasks', async (_event, args) => {
    try { return { success: true, result: await workbench.syncTasks(args || {}) } }
    catch (e) { return { success: false, error: e.message } }
  })

  ipcMain.handle('workbench_query_reports', async (_event, args) => {
    try { return { success: true, result: await workbench.queryReports(args || {}) } }
    catch (e) { return { success: false, error: e.message } }
  })

  // 只读：查询历史已报工记录，用于参考最近报工表单取字段模板
  ipcMain.handle('workbench_query_report_history', async (_event, args) => {
    try { return { success: true, result: await workbenchAutopilot.queryHistoricalReports(args?.connectorId, args?.limit || 10) } }
    catch (e) { return { success: false, error: e.message } }
  })

  // 只读诊断：探测真实报工卡片的字段元数据（不触碰 doSubmit 等写接口）
  ipcMain.handle('workbench_probe_report_card', async (_event, args) => {
    try { return { success: true, result: await workbenchAutopilot.probeReportCard(args?.connectorId, args?.options || {}) } }
    catch (e) { return { success: false, error: e.message } }
  })

  // 只读诊断：checkCardDataChange 提交前校验（不写入生产数据）
  ipcMain.handle('workbench_verify_report', async (_event, args) => {
    try { return { success: true, result: await workbenchAutopilot.verifyReportPayload(args?.connectorId, args?.options || {}) } }
    catch (e) { return { success: false, error: e.message } }
  })

  // 只读预演：按历史表单映射出完整 payload，但不调用 doSubmit、不写生产数据
  ipcMain.handle('workbench_dryrun_report', async (_event, args) => {
    try {
      const record = sanitizeReportUiAction({ connectorId: args?.connectorId, records: [args?.record || {}] })
      if (!record.ok) return { success: false, error: record.error }
      const result = await workbenchAutopilot.executeReportSubmit(args?.connectorId, record.records[0], { dryRun: true })
      return { success: true, result }
    } catch (e) { return { success: false, error: e.message } }
  })

  ipcMain.handle('workbench_list_actions', (_event, args) => {
    try { return { success: true, actions: workbench.listActions(args || {}) } }
    catch (e) { return { success: false, error: e.message } }
  })

  ipcMain.handle('workbench_list_changes', (_event, args) => {
    try { return { success: true, changes: workbench.listChanges(args || {}) } }
    catch (e) { return { success: false, error: e.message } }
  })

  ipcMain.handle('workbench_request_undo', (_event, args) => {
    try {
      const action = workbench.requestUndo(args?.actionId, args?.reason)
      return { success: true, action }
    } catch (e) { return { success: false, error: e.message } }
  })

  ipcMain.handle('workbench_request_action', (_event, args) => {
    try { return { success: true, action: workbench.requestAction(args || {}) } }
    catch (e) { return { success: false, error: e.message } }
  })

  // 生成式 UI 的「生成报工审批」按钮：只生成本地待审批动作，不写第三方系统。
  ipcMain.handle('workbench_submit_report_from_ui', async (_event, args) => {
    try {
      const parsed = sanitizeReportUiAction(args || {})
      if (!parsed.ok) return { success: false, error: parsed.error }
      const result = await workbenchAutopilot.submitReport(parsed.connectorId, parsed.records)
      return {
        success: true,
        actionId: result.actionId,
        submitted: false,
        message: result.message
      }
    } catch (e) {
      return { success: false, error: e.message }
    }
  })

  // 对话内「确认报工」：用户在对话弹窗里逐条确认后调用，创建动作→批准→真实写入一步到位。
  // 仅在用户明确点击确认后由前端触发；参数同样走白名单清洗，字段仍由服务端映射与校验。
  ipcMain.handle('workbench_submit_report_direct', async (_event, args) => {
    try {
      const parsed = sanitizeReportUiAction(args || {})
      if (!parsed.ok) return { success: false, error: parsed.error }
      const result = await workbenchAutopilot.submitReportDirect(parsed.connectorId, parsed.records)
      return { success: true, ...result }
    } catch (e) {
      return { success: false, error: e.message }
    }
  })

  // 生成式 UI 的能力按钮：服务端从 confirmed 画像重新判定能力与读写属性，前端参数仅作定位。
  // 凭据：只允许写入 token 与查询状态；明文 token 绝不通过 IPC 回流到渲染进程。
  ipcMain.handle('workbench_save_credential', (_event, args) => {
    try {
      const status = saveCredentialFromUi({
        connectorId: args?.connectorId,
        type: args?.type || 'oauth',
        accessToken: args?.accessToken,
        refreshToken: args?.refreshToken,
        expiresAt: args?.expiresAt,
        scope: args?.scope
      })
      return { success: true, credential: status }
    } catch (e) {
      return { success: false, error: e.message }
    }
  })

  ipcMain.handle('workbench_get_credential_status', (_event, args) => {
    try { return { success: true, status: getCredentialStatus(args?.connectorId, args?.type || 'oauth') } }
    catch (e) { return { success: false, error: e.message } }
  })

  ipcMain.handle('workbench_list_token_refreshers', () => {
    try { return { success: true, providers: listTokenRefreshers() } }
    catch (e) { return { success: false, error: e.message } }
  })

  ipcMain.handle('workbench_invoke_capability', async (_event, args) => {
    try {
      const parsed = sanitizeCapabilityUiAction(args || {})
      if (!parsed.ok) return { ok: false, error: parsed.error }
      return await invokeCapability(parsed)
    } catch (e) {
      return { ok: false, error: e.message }
    }
  })

  ipcMain.handle('workbench_list_capabilities', (_event, args) => {
    try { return listExecutableCapabilities(args?.connectorId) }
    catch (e) { return { ok: false, error: e.message } }
  })

  ipcMain.handle('workbench_approve_action', async (_event, args) => {
    try {
      // 先走状态机批准，再派发给对应适配器执行；执行失败只落到动作记录，不影响批准结果
      const approved = workbench.approveAction(args?.id)
      const executed = await workbench.executeApprovedAction(args?.id)
      return { success: true, action: executed || approved }
    } catch (e) {
      return { success: false, error: e.message }
    }
  })

  ipcMain.handle('workbench_reject_action', (_event, args) => {
    try { return { success: true, action: workbench.rejectAction(args?.id) } }
    catch (e) { return { success: false, error: e.message } }
  })

  ipcMain.handle('workbench_delete_action', (_event, args) => {
    try { return { success: true, result: workbench.deleteAction(args?.id) } }
    catch (e) { return { success: false, error: e.message } }
  })

  // 自动化：按连接器保存的账号密码与提示词登录并执行
  ipcMain.handle('workbench_run_agent', async (_event, args) => {
    try {
      const result = await workbenchAutopilot.run(args?.connectorId, {
        prompt: args?.prompt,
        capabilityId: args?.capabilityId
      })
      return { success: true, result }
    } catch (e) {
      return { success: false, error: e.message }
    }
  })

  // ===== 智能问数：数据源、元数据、口径、示例与受控查询 =====
  // 数据源增删会改变 Agent 工具组的可见性，需要让运行中的 Harness 按新签名重建工具清单
  const syncHarnessAfterDataqueryChange = () => {
    syncHarnessConfigurationIfRunning().catch(error => {
      console.warn('[Commands] Failed to sync Harness after dataquery change:', error.message)
    })
  }
  // 统一包装：service 层以带 code 的 Error 表示失败，这里转成 { success, error, code }，不向前端抛异常。
  // pick 指定成功结果的字段名，让前端按语义取值（datasource / page / detail …）。
  const dq = (fn, pick = 'result') => async (_event, args) => {
    try {
      return { success: true, [pick]: await fn(args || {}) }
    } catch (e) {
      return { success: false, error: e.message, code: e.code || null }
    }
  }
  // 数据源增删后同步 Harness；放在包装之外，避免其它命令也触发重建
  const dqWithHarnessSync = (fn, pick) => async (_event, args) => {
    const response = await dq(fn, pick)(_event, args)
    if (response.success) syncHarnessAfterDataqueryChange()
    return response
  }

  ipcMain.handle('dataquery_list', dq(() => dataquery.listDatasourcesWithDrivers(), 'data'))
  ipcMain.handle('dataquery_save', dqWithHarnessSync(input => dataquery.saveDatasource(input), 'datasource'))
  ipcMain.handle('dataquery_delete', dqWithHarnessSync(input => dataquery.deleteDatasource(input.id)))
  ipcMain.handle('dataquery_test', dq(input => dataquery.testDatasource(input.id)))
  ipcMain.handle('dataquery_test_config', dq(input => dataquery.testConnectionConfig(input)))
  ipcMain.handle('dataquery_scan', dq(input => dataquery.scanDatasource(input.id)))

  ipcMain.handle('dataquery_list_tables', dq(input => dataquery.listTables(input), 'page'))
  ipcMain.handle('dataquery_get_table', dq(input => dataquery.getTableDetail(input.tableId), 'detail'))
  ipcMain.handle('dataquery_update_table', dq(input => dataquery.updateTableAnnotation(input.tableId, input.patch), 'detail'))
  ipcMain.handle('dataquery_update_column', dq(input => dataquery.updateColumnAnnotation(input.columnId, input.patch), 'detail'))
  ipcMain.handle('dataquery_annotate_table', dq(input => dataquery.suggestAnnotation(input.tableId, input.model)))
  ipcMain.handle('dataquery_apply_annotation', dq(
    input => dataquery.applyAnnotation(input.tableId, { fillEmpty: input.fillEmpty !== false })))
  ipcMain.handle('dataquery_sample_table', dq(
    input => dataquery.getTableSample(
      { datasourceId: input.datasourceId, schemaName: input.schemaName, tableName: input.tableName },
      { rows: input.rows }),
    'sample'))

  ipcMain.handle('dataquery_list_terms', dq(input => dataquery.listTerms(input), 'terms'))
  ipcMain.handle('dataquery_save_term', dq(input => dataquery.saveTerm(input), 'term'))
  ipcMain.handle('dataquery_delete_term', dq(input => dataquery.deleteTerm(input.id)))
  ipcMain.handle('dataquery_list_examples', dq(input => dataquery.listExamples(input), 'examples'))
  ipcMain.handle('dataquery_save_example', dq(input => dataquery.saveExample(input), 'example'))
  ipcMain.handle('dataquery_delete_example', dq(input => dataquery.deleteExample(input.id)))
  ipcMain.handle('dataquery_search', dq(input => dataquery.search(input)))

  // 界面控制台里的 SQL 由用户自己输入并点击执行，按“已确认”处理（channel = ui）
  ipcMain.handle('dataquery_run_query', dq(
    input => dataquery.runQuery({
      datasourceId: input.datasourceId,
      sql: input.sql,
      maxRows: input.maxRows,
      timeoutMs: input.timeoutMs,
      channel: 'ui'
    })))
  ipcMain.handle('dataquery_explain_sql', dq(input => dataquery.explainSql(input)))
  ipcMain.handle('dataquery_list_query_logs', dq(input => dataquery.listQueryLogs(input), 'logs'))
  ipcMain.handle('dataquery_list_adoptable', dq(input => dataquery.listAdoptableQueries(input), 'queries'))
  ipcMain.handle('dataquery_adopt_query', dq(input => dataquery.adoptQuery(input), 'example'))

  // JDBC 驱动 JAR 管理：导入到应用数据目录，数据源只保存 jar id，换机器仍可用
  ipcMain.handle('dataquery_list_jdbc_jars', dq(() => jdbcJars.listJdbcJars(), 'jars'))
  ipcMain.handle('dataquery_import_jdbc_jar', dq(args => jdbcJars.importJdbcJar(args?.file, args?.label), 'jar'))
  ipcMain.handle('dataquery_delete_jdbc_jar', dq(args => jdbcJars.deleteJdbcJar(args?.id)))
  // 选择本机 JAR 文件：走系统文件对话框，路径交给 importJdbcJar
  ipcMain.handle('dataquery_choose_jdbc_jar', dq(async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      properties: ['openFile'],
      filters: [{ name: 'JDBC 驱动', extensions: ['jar'] }]
    })
    return result.canceled || !result.filePaths?.length ? null : result.filePaths[0]
  }, 'file'))

  ipcMain.handle('get_notes', (_event, args) => {
    return db.getNotes(args?.knowledgeBaseId, args?.notebookId)
  })

  ipcMain.handle('get_note', (_event, args) => {
    return db.getNote(args.noteId)
  })

  ipcMain.handle('create_note', (_event, args) => {
    return db.createNote(args?.knowledgeBaseId, args?.notebookId, args?.title)
  })

  ipcMain.handle('import_note', (_event, args) => {
    return db.importNote(args?.knowledgeBaseId, args?.notebookId, args?.title, args?.content, args?.contentText)
  })

  ipcMain.handle('update_note', (_event, args) => {
    const oldNote = db.getNote(args.noteId)
    const updated = db.updateNote(args.noteId, args.title, args.content, args.contentText, args.notebookId, args.marpContent)
    // 标题变更时同步重命名关联的 .note 文件
    if (updated && oldNote && oldNote.title !== updated.title) {
      syncNoteRefOnRename(args.noteId, updated.title)
    }
    return updated
  })

  ipcMain.handle('delete_note', (_event, args) => {
    const result = db.softDeleteNote(args.noteId)
    // 笔记删除时同步删除关联的 .note 文件
    if (result) {
      syncNoteRefOnDelete(args.noteId)
    }
    return result
  })

  ipcMain.handle('search_notes', (_event, args) => {
    return db.searchNotes(args.query)
  })

  ipcMain.handle('get_schedule_events', () => {
    return db.getScheduleEvents()
  })

  ipcMain.handle('get_schedule_events_by_date_range', (_event, args) => {
    return db.getScheduleEventsByDateRange(args.start, args.end)
  })

  ipcMain.handle('get_schedule_event', (_event, args) => {
    return db.getScheduleEvent(args.eventId)
  })

  ipcMain.handle('create_schedule_event', (_event, args) => {
    return db.createScheduleEvent(args)
  })

  ipcMain.handle('update_schedule_event', (_event, args) => {
    return db.updateScheduleEvent(args.eventId, args)
  })

  ipcMain.handle('delete_schedule_event', (_event, args) => {
    db.deleteScheduleEvent(args.eventId)
    return true
  })

  ipcMain.handle('get_drawing_state', () => {
    return db.getDrawingState()
  })

  ipcMain.handle('get_drawing_canvas', (_event, args) => {
    return db.getDrawingCanvas(args?.canvasId)
  })

  ipcMain.handle('save_drawing_canvas', (_event, args) => {
    return db.saveDrawingCanvas(args)
  })

  ipcMain.handle('delete_drawing_canvas', (_event, args) => {
    return db.deleteDrawingCanvas(args.canvasId)
  })

  ipcMain.handle('save_drawing_category', (_event, args) => {
    return db.saveDrawingCategory(args)
  })

  ipcMain.handle('delete_drawing_category', (_event, args) => {
    return db.deleteDrawingCategory(args.categoryId)
  })

  ipcMain.handle('save_drawing_selected_canvas', (_event, args) => {
    db.saveDrawingSelectedCanvas(args?.canvasId)
    return true
  })

  ipcMain.handle('get_notebooks', () => {
    console.log('[Commands] get_notebooks called')
    return db.getNotebooks()
  })

  ipcMain.handle('get_notebook', (_event, args) => {
    return db.getNotebook(args.notebookId)
  })

  ipcMain.handle('create_notebook', (_event, args) => {
    console.log('[Commands] create_notebook called with:', args)
    return db.createNotebook(args?.name, args?.description)
  })

  ipcMain.handle('update_notebook', (_event, args) => {
    return db.updateNotebook(args.notebookId, args.name, args.description)
  })

  ipcMain.handle('delete_notebook', (_event, args) => {
    return db.deleteNotebook(args.notebookId)
  })

  ipcMain.handle('export_html_to_pdf', async (_event, args) => {
    await exportHtmlToPdf(args.html, args.savePath)
    return true
  })

  ipcMain.handle('export_markdown', async (_event, args) => {
    await exportMarkdown(args.markdown, args.savePath)
    return true
  })

  ipcMain.handle('export_all_notes', async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: '选择笔记导出目录',
      properties: ['openDirectory', 'createDirectory']
    })
    if (result.canceled || !result.filePaths[0]) return { success: false, canceled: true }

    const exportDir = result.filePaths[0]
    const notes = db.getNotes()
    const usedNames = new Set()
    const errors = []
    let exported = 0

    for (const note of notes) {
      try {
        const fileName = noteFileName(note.title, usedNames, exportDir)
        fs.writeFileSync(path.join(exportDir, fileName), noteHtmlToMarkdown(note.content), 'utf-8')
        exported += 1
      } catch (error) {
        errors.push({ title: note.title || '未命名笔记', error: error.message })
      }
    }

    return { success: errors.length === 0, exported, total: notes.length, errors, exportDir }
  })

  ipcMain.handle('open-external', (_event, url) => {
    shell.openExternal(url)
    return true
  })

  ipcMain.handle('note_ai_action', async (_event, args) => {
    const { requestId, action, noteContent, selectedText, model, userInstruction } = args

    const validActions = ['interpret', 'refine', 'polish', 'expand', 'translate', 'summarize', 'continue_write', 'fix_grammar', 'generate_plan', 'generate_table', 'custom']
    if (!validActions.includes(action)) {
      throw new Error(`Invalid note AI action: ${action}`)
    }

    // 校验模型配置：确保用户已配置自己的大模型
    const effectiveModel = validateModelConfig(model)

    const cancelToken = cancelTokens.insert(requestId)

    let fullContent = ''

    try {
      const result = await streamNoteAI(
        mainWindow,
        action,
        noteContent,
        selectedText,
        effectiveModel,
        requestId,
        cancelToken,
        userInstruction
      )
      fullContent = result.fullContent
    } catch (e) {
      cancelTokens.remove(requestId)
      throw e
    }

    cancelTokens.remove(requestId)

    mainWindow.webContents.send(NOTE_AI_DONE, {
      requestId,
      fullContent
    })

    return {}
  })

  ipcMain.handle('stop_note_ai', (_event, args) => {
    cancelTokens.cancel(args.requestId)
    return true
  })

  ipcMain.handle('note_fim_completion', async (_event, args) => {
    const { requestId, model, prefix, suffix } = args

    // 校验模型配置：确保用户已配置自己的大模型
    const effectiveModel = validateModelConfig(model)

    const cancelToken = cancelTokens.insert(requestId)

    try {
      const result = await fimCompletion(effectiveModel, prefix, suffix, cancelToken)
      cancelTokens.remove(requestId)

      mainWindow.webContents.send(NOTE_FIM_RESULT, {
        requestId,
        completion: result.completion
      })

      return {}
    } catch (e) {
      cancelTokens.remove(requestId)
      throw e
    }
  })

  ipcMain.handle('stop_note_fim_completion', (_event, args) => {
    // cancel() 现在会自动调用 token.abort()（即 controller.abort()），无需手动查找 _abortController
    cancelTokens.cancel(args.requestId)
    return true
  })

  // ========== 知识库文件系统命令 ==========

  ipcMain.handle('kb-get-data-dir', () => {
    return getDataDir()
  })

  ipcMain.handle('kb-read-dir', async (_event, args) => {
    const dirPath = args.dirPath
    if (!dirPath || !fs.existsSync(dirPath)) {
      return []
    }
    try {
      const entries = fs.readdirSync(dirPath, { withFileTypes: true })
      return entries
        .filter(entry => !entry.name.startsWith('.'))
        .map(entry => {
          const fullPath = path.join(dirPath, entry.name)
          const stat = fs.statSync(fullPath)
          const result = {
            name: entry.name,
            path: fullPath,
            isDirectory: entry.isDirectory(),
            size: stat.size,
            modifiedTime: stat.mtime.toISOString()
          }
          // .note 文件：用 JSON 内的 title 作为显示名，path 保持真实路径
          if (!entry.isDirectory() && entry.name.endsWith('.note')) {
            try {
              const meta = JSON.parse(fs.readFileSync(fullPath, 'utf-8'))
              if (meta.title) {
                result.name = `${meta.title}.note`
              }
            } catch (e) {
              // 损坏的 .note 文件，保留原文件名
            }
          }
          return result
        })
        .sort((a, b) => {
          if (a.isDirectory && !b.isDirectory) return -1
          if (!a.isDirectory && b.isDirectory) return 1
          return a.name.localeCompare(b.name, 'zh-CN')
        })
    } catch (e) {
      console.error('[Commands] kb-read-dir error:', e)
      return []
    }
  })

  ipcMain.handle('kb-create-dir', async (_event, args) => {
    const dirPath = args.dirPath
    if (!dirPath) return { success: false, error: 'No path provided' }
    try {
      if (!fs.existsSync(dirPath)) {
        fs.mkdirSync(dirPath, { recursive: true })
      }
      return { success: true }
    } catch (e) {
      return { success: false, error: e.message }
    }
  })

  // 递归搜索目录下匹配的文件和文件夹
  ipcMain.handle('kb-search-files', async (_event, args) => {
    const { dirPath, query, allowedExtensions } = args
    if (!dirPath || !query) return []
    const lowerQuery = String(query).toLowerCase()
    const results = []

    function walk(currentPath, relativePath) {
      if (!fs.existsSync(currentPath)) return
      let entries
      try {
        entries = fs.readdirSync(currentPath, { withFileTypes: true })
      } catch (e) {
        return
      }
      for (const entry of entries) {
        if (entry.name.startsWith('.')) continue
        const fullPath = path.join(currentPath, entry.name)
        const relPath = relativePath ? relativePath + '/' + entry.name : entry.name
        const nameLower = entry.name.toLowerCase()

        if (entry.isDirectory()) {
          if (nameLower.includes(lowerQuery)) {
            results.push({
              name: entry.name,
              path: fullPath,
              relativePath: relPath,
              isDirectory: true,
              size: 0,
              modifiedTime: fs.statSync(fullPath).mtime.toISOString()
            })
          }
          walk(fullPath, relPath)
        } else {
          const ext = entry.name.split('.').pop().toLowerCase()
          if (allowedExtensions && allowedExtensions.length > 0 && !allowedExtensions.includes(ext)) {
            continue
          }
          let stat
          try { stat = fs.statSync(fullPath) } catch (e) { continue }

          // .note 文件：读取 JSON 内 title 参与搜索匹配，并用 title 作为显示名
          if (entry.name.endsWith('.note')) {
            let displayTitle = ''
            try {
              const meta = JSON.parse(fs.readFileSync(fullPath, 'utf-8'))
              displayTitle = meta.title || ''
            } catch (e) {
              // 损坏的 .note 文件
            }
            const titleLower = displayTitle.toLowerCase()
            if (nameLower.includes(lowerQuery) || titleLower.includes(lowerQuery)) {
              results.push({
                name: displayTitle ? `${displayTitle}.note` : entry.name,
                path: fullPath,
                relativePath: relPath,
                isDirectory: false,
                size: stat.size,
                modifiedTime: stat.mtime.toISOString()
              })
            }
          } else if (nameLower.includes(lowerQuery)) {
            results.push({
              name: entry.name,
              path: fullPath,
              relativePath: relPath,
              isDirectory: false,
              size: stat.size,
              modifiedTime: stat.mtime.toISOString()
            })
          }
        }
      }
    }

    walk(dirPath, '')
    return results
  })

  ipcMain.handle('kb-mkdir', async (_event, args) => {
    const parentPath = args.parentPath
    const dirName = args.dirName
    if (!parentPath || !dirName) return { success: false, error: 'Missing parameters' }
    try {
      const fullPath = path.join(parentPath, dirName)
      if (!fs.existsSync(fullPath)) {
        fs.mkdirSync(fullPath, { recursive: true })
      }
      return { success: true, path: fullPath }
    } catch (e) {
      return { success: false, error: e.message }
    }
  })

  ipcMain.handle('kb-path-exists', async (_event, args) => {
    return fs.existsSync(args.path)
  })

  ipcMain.handle('kb-copy-file', async (_event, args) => {
    const { srcPath, destDir } = args
    if (!srcPath || !destDir) return { success: false, error: 'Missing parameters' }
    try {
      const fileName = path.basename(srcPath)
      const destPath = path.join(destDir, fileName)
      fs.copyFileSync(srcPath, destPath)
      return { success: true, path: destPath }
    } catch (e) {
      return { success: false, error: e.message }
    }
  })

  function copyDirectoryRecursive(src, dest, allowedExtensions) {
    fs.mkdirSync(dest, { recursive: true })
    const entries = fs.readdirSync(src, { withFileTypes: true })
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue
      const srcPath = path.join(src, entry.name)
      const destPath = path.join(dest, entry.name)
      if (entry.isDirectory()) {
        copyDirectoryRecursive(srcPath, destPath, allowedExtensions)
      } else {
        // 过滤非法格式文件
        if (allowedExtensions && allowedExtensions.length > 0) {
          const ext = entry.name.split('.').pop().toLowerCase()
          if (!allowedExtensions.includes(ext)) continue
        }
        fs.copyFileSync(srcPath, destPath)
      }
    }
  }

  ipcMain.handle('kb-copy-folder', async (_event, args) => {
    const { srcPath, destDir, allowedExtensions } = args
    if (!srcPath || !destDir) return { success: false, error: 'Missing parameters' }
    try {
      const folderName = path.basename(srcPath)
      const destPath = path.join(destDir, folderName)
      copyDirectoryRecursive(srcPath, destPath, allowedExtensions)
      return { success: true, path: destPath }
    } catch (e) {
      return { success: false, error: e.message }
    }
  })

  // 桌面拖放同时支持文件和文件夹，并在主进程按实际文件类型执行格式过滤。
  ipcMain.handle('kb-copy-drop-items', async (_event, args) => {
    const { srcPaths, destDir, allowedExtensions } = args
    if (!Array.isArray(srcPaths) || !destDir) return { success: false, error: 'Missing parameters' }
    const copied = []
    const failed = []
    for (const srcPath of srcPaths) {
      try {
        const stat = fs.statSync(srcPath)
        if (stat.isDirectory()) {
          const destPath = path.join(destDir, path.basename(srcPath))
          copyDirectoryRecursive(srcPath, destPath, allowedExtensions)
          copied.push(destPath)
        } else {
          const ext = path.extname(srcPath).slice(1).toLowerCase()
          if (allowedExtensions && allowedExtensions.length && !allowedExtensions.includes(ext)) {
            failed.push({ path: srcPath, error: 'Unsupported file type' })
            continue
          }
          const destPath = path.join(destDir, path.basename(srcPath))
          fs.copyFileSync(srcPath, destPath)
          copied.push(destPath)
        }
      } catch (e) {
        failed.push({ path: srcPath, error: e.message })
      }
    }
    return { success: failed.length === 0, copied, failed }
  })

  // 抓取网页原始 HTML（在主进程执行以规避渲染进程跨域限制）
  // 正文清洗交由渲染进程的 @mozilla/readability 完成，这里只负责抓取
  ipcMain.handle('kb-fetch-webpage', async (_event, args) => {
    const { url } = args
    if (!url) return { success: false, error: 'Missing url' }
    try {
      // 规范化 URL
      let fetchUrl = url.trim()
      if (!/^https?:\/\//i.test(fetchUrl)) {
        fetchUrl = 'https://' + fetchUrl
      }

      const response = await fetch(fetchUrl, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
        },
        redirect: 'follow'
      })

      if (!response.ok) {
        return { success: false, error: `请求失败，状态码：${response.status}` }
      }

      const html = await response.text()
      // response.url 为跟随重定向后的最终地址，用于解析相对链接
      return { success: true, html, finalUrl: response.url || fetchUrl }
    } catch (e) {
      return { success: false, error: e.message }
    }
  })

  // 保存经 Readability 清洗后的网页正文 HTML 到指定目录
  ipcMain.handle('kb-save-webpage', async (_event, args) => {
    const { content, destDir, sourceUrl } = args
    if (!content || !destDir) return { success: false, error: 'Missing parameters' }
    try {
      // 从来源 URL 提取文件名
      let baseName
      try {
        const urlObj = new URL(sourceUrl || 'webpage')
        baseName = urlObj.pathname.split('/').filter(Boolean).pop() || urlObj.hostname
        // 移除可能的查询参数
        baseName = baseName.split('?')[0].split('#')[0]
        // 移除扩展名（后续统一加 .html）
        baseName = baseName.replace(/\.[^/.]+$/, '')
      } catch (e) {
        baseName = 'webpage'
      }
      // 清理非法文件名字符
      baseName = baseName.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim() || 'webpage'
      // 限制文件名长度
      if (baseName.length > 80) baseName = baseName.substring(0, 80)

      let fileName = baseName + '.html'
      let filePath = path.join(destDir, fileName)

      // 处理文件名冲突
      if (fs.existsSync(filePath)) {
        let counter = 1
        while (fs.existsSync(filePath)) {
          fileName = `${baseName} 副本${counter > 1 ? ' ' + counter : ''}.html`
          filePath = path.join(destDir, fileName)
          counter++
        }
      }

      fs.writeFileSync(filePath, content, 'utf-8')
      return { success: true, path: filePath, fileName }
    } catch (e) {
      return { success: false, error: e.message }
    }
  })

  // 将笔记作为 .note 元数据文件保存到指定目录（实时引用，非快照）
  // 文件名使用 noteId（永不变），显示名从 JSON 的 title 读取
  ipcMain.handle('kb-save-note', async (_event, args) => {
    const { noteId, title, destDir } = args
    if (!destDir) return { success: false, error: 'Missing destDir' }
    if (!noteId) return { success: false, error: 'Missing noteId' }
    try {
      const fileName = `${noteId}.note`
      const filePath = path.join(destDir, fileName)

      const meta = {
        type: 'note-ref',
        noteId,
        title: title || '未命名笔记',
        exportedAt: new Date().toISOString()
      }
      fs.writeFileSync(filePath, JSON.stringify(meta, null, 2), 'utf-8')
      return { success: true, path: filePath, fileName }
    } catch (e) {
      return { success: false, error: e.message }
    }
  })

  ipcMain.handle('kb-delete-dir', async (_event, args) => {
    const dirPath = args.dirPath
    if (!dirPath) return { success: false, error: 'No path provided' }
    try {
      if (fs.existsSync(dirPath)) {
        fs.rmSync(dirPath, { recursive: true, force: true })
      }
      return { success: true }
    } catch (e) {
      return { success: false, error: e.message }
    }
  })

  ipcMain.handle('kb-rename-dir', async (_event, args) => {
    const { oldPath, newPath } = args
    if (!oldPath || !newPath) return { success: false, error: 'Missing parameters' }
    try {
      if (fs.existsSync(oldPath)) {
        fs.renameSync(oldPath, newPath)
      }
      return { success: true }
    } catch (e) {
      return { success: false, error: e.message }
    }
  })

  ipcMain.handle('kb-open-in-explorer', async (_event, args) => {
    if (args.path) {
      await shell.openPath(args.path)
    }
  })

  // 打开日志目录（系统文件管理器），供安装后用户查看运行日志
  ipcMain.handle('logs-open-dir', async () => {
    const dir = getLogDir()
    if (!dir) return { success: false, error: 'Logger not initialized' }
    try {
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true })
      }
      await shell.openPath(dir)
      return { success: true, logDir: dir }
    } catch (e) {
      return { success: false, error: e.message, logDir: dir }
    }
  })

  ipcMain.handle('kb-read-file', async (_event, args) => {
    const filePath = args.filePath
    if (!filePath || !fs.existsSync(filePath)) {
      return { success: false, error: 'File not found' }
    }
    try {
      const content = fs.readFileSync(filePath, 'utf-8')
      return { success: true, content }
    } catch (e) {
      return { success: false, error: e.message }
    }
  })

  ipcMain.handle('kb-read-file-buffer', async (_event, args) => {
    const filePath = args.filePath
    if (!filePath || !fs.existsSync(filePath)) {
      return { success: false, error: 'File not found' }
    }
    try {
      const buffer = fs.readFileSync(filePath)
      // 转为 ArrayBuffer 以确保 IPC 序列化正确
      const arrayBuffer = buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength)
      return { success: true, data: arrayBuffer }
    } catch (e) {
      return { success: false, error: e.message }
    }
  })

  ipcMain.handle('kb-open-file-external', async (_event, args) => {
    if (args.filePath) {
      await shell.openPath(args.filePath)
    }
    return true
  })

  // ========== Python 相关命令 ==========

  ipcMain.handle('python-check', async () => {
    return await checkPython()
  })

  ipcMain.handle('python-run', async (_event, args) => {
    const { scriptPath, scriptArgs, env, cwd } = args
    return await runPython(scriptPath, scriptArgs || [], env || {}, cwd)
  })

  ipcMain.handle('python-run-streaming', async (_event, args) => {
    const { scriptPath, scriptArgs, env, cwd } = args
    const result = await runPythonStreaming(scriptPath, scriptArgs || [], {
      env: env || {},
      cwd,
      onStdout: (data) => {
        mainWindow.webContents.send('python-stdout', data)
      },
      onStderr: (data) => {
        mainWindow.webContents.send('python-stderr', data)
      }
    })
    return result
  })

  ipcMain.handle('python-get-path', () => {
    return getPythonPath()
  })

  // 获取 Python 环境状态（配置路径 / 解析路径 / 版本 / 是否可用）
  ipcMain.handle('python-status', async () => {
    return await getPythonStatus()
  })

  // 自动检测系统 Python，不写回配置，仅返回检测结果
  ipcMain.handle('python-autodetect', async () => {
    const detected = autoDetectPythonSync()
    if (!detected) {
      return { ok: false, path: null, version: null }
    }
    const check = checkPythonPath(detected)
    return { ok: check.ok, path: detected, version: check.version, reason: check.reason }
  })

  // 设置 Python 路径（写回配置并刷新缓存）；传 null/空串清除配置
  ipcMain.handle('python-set-path', async (_event, args) => {
    const target = (args && typeof args === 'object') ? args.path : args
    await setPythonPath(target || null)
    return { success: true, path: target || null }
  })

  // 弹出文件选择对话框，让用户选择 Python 可执行文件
  ipcMain.handle('python-select-file', async () => {
    const isWin = process.platform === 'win32'
    const result = await dialog.showOpenDialog(mainWindow, {
      title: '选择 Python 可执行文件',
      properties: ['openFile'],
      filters: isWin
        ? [{ name: 'Python 可执行文件', extensions: ['exe'] }]
        : [{ name: '所有文件', extensions: ['*'] }]
    })
    if (result.canceled || !result.filePaths || result.filePaths.length === 0) {
      return { success: false, canceled: true }
    }
    const selected = result.filePaths[0]
    const check = checkPythonPath(selected)
    return { success: true, path: selected, ok: check.ok, version: check.version, reason: check.reason }
  })

  // 校验依赖库是否齐全
  ipcMain.handle('python-verify', async (_event, args) => {
    const target = args && args.path ? args.path : undefined
    return await verifyPythonDeps(target)
  })

  // 清除 Python 路径缓存（设置页面在切换路径后可调用以强制重新解析）
  ipcMain.handle('python-invalidate-cache', async () => {
    invalidatePythonCache()
    return { success: true }
  })

  // ========== 数据备份 ==========

  // 手动备份：弹出保存对话框，选择保存位置
  ipcMain.handle('backup-create', async () => {
    const d = new Date()
    const pad = (n) => String(n).padStart(2, '0')
    const defaultName = `ohino-backup-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}.zip`

    const result = await dialog.showSaveDialog(mainWindow, {
      defaultPath: defaultName,
      filters: [{ name: 'ZIP 压缩包', extensions: ['zip'] }]
    })
    if (result.canceled || !result.filePath) {
      return { success: false, canceled: true }
    }

    // 压缩在 worker 线程中执行，主进程将进度推送给渲染进程
    const backupResult = await createBackup(result.filePath, false, (p) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send(BACKUP_PROGRESS, p)
      }
    })
    // 手动备份成功后也更新 lastBackupAt
    if (backupResult.success) {
      try {
        const config = loadConfig()
        if (config.backup) {
          config.backup.lastBackupAt = new Date().toISOString()
          saveConfig(config)
        }
      } catch (e) {}
    }
    return backupResult
  })

  // 恢复备份：弹出打开对话框，选择 zip 文件
  ipcMain.handle('backup-restore', async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      properties: ['openFile'],
      filters: [{ name: 'ZIP 压缩包', extensions: ['zip'] }]
    })
    if (result.canceled || result.filePaths.length === 0) {
      return { success: false, canceled: true }
    }
    return await restoreBackup(result.filePaths[0])
  })

  // 获取备份配置
  ipcMain.handle('backup-get-config', async () => {
    const config = loadConfig()
    return config.backup || null
  })

  // 设置备份配置
  ipcMain.handle('backup-set-config', async (_event, args) => {
    const config = loadConfig()
    config.backup = { ...config.backup, ...args }
    saveConfig(config)
    return { success: true, backup: config.backup }
  })

  // 选择自动备份目录
  ipcMain.handle('backup-select-dir', async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      properties: ['openDirectory', 'createDirectory']
    })
    if (result.canceled || result.filePaths.length === 0) {
      return { success: false, canceled: true }
    }
    return { success: true, dir: result.filePaths[0] }
  })

  // ========== 对话历史自动清理相关命令 ==========
  // 获取对话历史清理配置
  ipcMain.handle('history-get-config', async () => {
    const config = loadConfig()
    return config.history || null
  })

  // 设置对话历史清理配置
  ipcMain.handle('history-set-config', async (_event, args) => {
    const config = loadConfig()
    config.history = { ...config.history, ...args }
    saveConfig(config)
    return { success: true, history: config.history }
  })

  // 立即执行一次对话历史清理（用户开启功能时触发，属用户主动操作）
  ipcMain.handle('history-clean-now', async () => {
    try {
      const result = await cleanHistoryNow()
      return { success: true, ...result }
    } catch (e) {
      return { success: false, error: e.message }
    }
  })

  // ========== RAG 知识检索相关命令 ==========

  // 手动构建单个文件的向量索引（右键"构建索引"）
  // 强制重新索引，即使已索引过也会重新构建
  // 进度通过 rag-build-progress 事件实时推送，完成/取消通过 rag-task-complete 通知
  ipcMain.handle('rag-build-index', async (_event, args) => {
    const { filePath } = args
    if (!filePath) {
      return { success: false, error: 'filePath required' }
    }
    try {
      const { triggerOnFileUpload } = await import('./rag/triggers.js')
      const enqueued = triggerOnFileUpload(filePath)
      return { success: true, enqueued }
    } catch (e) {
      console.error('[RAG] build-index error:', e)
      return { success: false, error: e.message }
    }
  })

  // 停止当前正在进行的索引任务（用户点击"停止"按钮）
  // 取消后队列会清理已插入的向量和状态记录
  ipcMain.handle('rag-stop-build-index', async () => {
    try {
      const { stopBuildIndex } = await import('./rag/triggers.js')
      stopBuildIndex()
      return { success: true }
    } catch (e) {
      console.error('[RAG] stop-build-index error:', e)
      return { success: false, error: e.message }
    }
  })

  // 手动触发知识库检索更新（设置页"更新索引"按钮）
  // 批量重建：清理已删除文件向量 + 重新索引未索引/已变更文件
  ipcMain.handle('rag-manual-update', async (_event, args) => {
    const { kbType } = args || {}
    try {
      const { triggerManualUpdate } = await import('./rag/triggers.js')
      const results = await triggerManualUpdate(kbType, (progress) => {
        mainWindow.webContents.send('rag-update-progress', progress)
      })
      mainWindow.webContents.send('rag-update-done', { results })
      return { success: true, results }
    } catch (e) {
      console.error('[RAG] manual-update error:', e)
      mainWindow.webContents.send('rag-update-done', { error: e.message })
      return { success: false, error: e.message }
    }
  })

  // 获取单个文件的索引状态
  // 返回值：'pending'/'processing'/'success'/'failed'（已入队或已索引）
  //         'not-indexed'（可索引但尚未建立索引）
  //         'excluded'（工作区/不可索引，不显示状态指示器）
  ipcMain.handle('rag-get-file-status', async (_event, args) => {
    const { filePath } = args
    if (!filePath) return { success: false, error: 'filePath required' }
    try {
      const { getFileIndexStatus, inferKbType } = await import('./rag/index.js')
      const kbType = inferKbType(filePath)
      if (!kbType) return { success: true, status: 'excluded' }
      const status = getFileIndexStatus(filePath)
      return { success: true, status: status ? status.index_status : 'not-indexed' }
    } catch (e) {
      return { success: false, error: e.message }
    }
  })

  // 批量获取文件索引状态
  ipcMain.handle('rag-get-batch-status', async (_event, args) => {
    const { filePaths } = args
    if (!filePaths || !Array.isArray(filePaths)) {
      return { success: false, error: 'filePaths required' }
    }
    try {
      const { getBatchFileIndexStatus } = await import('./rag/index.js')
      const statusMap = getBatchFileIndexStatus(filePaths)
      return { success: true, statusMap }
    } catch (e) {
      return { success: false, error: e.message }
    }
  })

  // 获取知识库索引摘要
  ipcMain.handle('rag-get-kb-summary', async (_event, args) => {
    const { kbType } = args || {}
    try {
      const { getKbIndexSummary } = await import('./rag/index.js')
      if (kbType) {
        const summary = await getKbIndexSummary(kbType)
        return { success: true, summary: { [kbType]: summary } }
      }
      // 返回所有知识库摘要
      const { KB_TYPES } = await import('./rag/vectorstore.js')
      const allSummary = {}
      for (const type of KB_TYPES) {
        allSummary[type] = await getKbIndexSummary(type)
      }
      return { success: true, summary: allSummary }
    } catch (e) {
      return { success: false, error: e.message }
    }
  })

  // 获取队列状态
  ipcMain.handle('rag-get-queue-stats', async (_event, args) => {
    const { kbType } = args || {}
    try {
      const { getQueueStats } = await import('./rag/queue.js')
      const stats = getQueueStats(kbType)
      return { success: true, stats }
    } catch (e) {
      return { success: false, error: e.message }
    }
  })

  // 重试失败任务
  ipcMain.handle('rag-retry-failed', async (_event, args) => {
    const { kbType } = args || {}
    try {
      const { retryFailed } = await import('./rag/queue.js')
      retryFailed(kbType)
      return { success: true }
    } catch (e) {
      return { success: false, error: e.message }
    }
  })

  // 清空指定知识库索引
  ipcMain.handle('rag-clear-kb-index', async (_event, args) => {
    const { kbType } = args
    if (!kbType) return { success: false, error: 'kbType required' }
    try {
      const { clearKbIndex } = await import('./rag/index.js')
      await clearKbIndex(kbType)
      return { success: true }
    } catch (e) {
      return { success: false, error: e.message }
    }
  })

  // RAG 知识检索：根据用户查询在知识库中检索相关内容
  // 流程：Zvec 向量检索 → 置信度过滤 → TOP 10 → 知识库/文件夹路径过滤 → 父块查表
  ipcMain.handle('rag-search', async (_event, args) => {
    const { query, kbName, kbCategoryId, topK, scoreThreshold, folderPath } = args || {}
    console.log(`[IPC] rag-search 收到请求: query="${query}", kbName="${kbName}", kbCategoryId="${kbCategoryId}", folderPath="${folderPath || ''}"`)
    if (!query) {
      console.warn(`[IPC] rag-search 缺少 query 参数`)
      return { success: false, error: 'query required', results: [] }
    }
    try {
      const { searchKnowledgeBase } = await import('./rag/index.js')
      const results = await searchKnowledgeBase(
        query,
        kbName || '',
        kbCategoryId || '',
        topK || 10,
        scoreThreshold || 0.5,
        folderPath || ''
      )
      console.log(`[IPC] rag-search 返回 ${results.length} 条结果`)
      return { success: true, results }
    } catch (e) {
      console.error('[IPC] rag-search 错误:', e)
      return { success: false, error: e.message, results: [] }
    }
  })

  // RAG 判断已移除：现在由 RAG Agent 通过 Function Calling 自主决定是否检索，
  // 不再需要单独的预判断请求。详见 llm.js 中的 streamChatWithRagAgent。

  // ========== 用量统计与余额查询 ==========
  // 获取 Token 用量统计：按时间范围（today/7d/30d/all）聚合
  ipcMain.handle('usage-get-stats', (_event, args) => {
    const range = (args && args.range) || 'all'
    try {
      return { success: true, data: getUsageStats(range) }
    } catch (e) {
      console.error('[IPC] usage-get-stats 错误:', e)
      return { success: false, error: e.message, data: null }
    }
  })

  // 清空所有用量记录
  ipcMain.handle('usage-clear', () => {
    try {
      clearUsage()
      return { success: true }
    } catch (e) {
      return { success: false, error: e.message }
    }
  })

  // 查询单个模型的账户余额（仅支持部分厂商）
  ipcMain.handle('model-query-balance', async (_event, args) => {
    const model = args && args.model
    if (!model) {
      return { success: false, error: '缺少 model 参数' }
    }
    try {
      const data = await queryBalance(model)
      return { success: true, data }
    } catch (e) {
      console.error('[IPC] model-query-balance 错误:', e)
      return { success: false, error: e.message, data: null }
    }
  })

  ipcMain.handle('model-list-available', async (_event, args) => {
    try {
      const models = await listProviderModels(args?.provider, args?.apiKey)
      return { success: true, models }
    } catch (e) {
      console.warn('[IPC] model-list-available error:', e.message)
      return { success: false, error: e.message, models: [] }
    }
  })

  // 测试对话模型连通性（设置→模型 弹窗中点击「测试」）
  ipcMain.handle('model-test-chat', async (_event, args) => {
    try {
      const data = await testChatModel(args || {})
      return { success: true, data }
    } catch (e) {
      console.warn('[IPC] model-test-chat error:', e.message)
      return { success: false, error: e.message }
    }
  })

  // 测试 Embedding 模型连通性
  ipcMain.handle('model-test-embedding', async (_event, args) => {
    try {
      const data = await testEmbeddingModel(args || {})
      return { success: true, data }
    } catch (e) {
      console.warn('[IPC] model-test-embedding error:', e.message)
      return { success: false, error: e.message }
    }
  })

  // ========== Local DeepAgent automation ==========
  ipcMain.handle('automation-list-tasks', () => db.getAutomationTasks())
  ipcMain.handle('automation-list-runs', (_event, filters) => db.getAutomationRuns(filters || {}))
  ipcMain.handle('automation-get-active-run', (_event, args) => {
    if (!args?.runId) throw new Error('缺少执行记录 ID')
    return getActiveAutomationRun(args.runId)
  })
  ipcMain.handle('automation-create-task', (_event, args) => createAutomationTask(args || {}))
  ipcMain.handle('automation-update-task', (_event, args) => {
    if (!args?.taskId) throw new Error('缺少任务 ID')
    return updateAutomationTask(args.taskId, args)
  })
  ipcMain.handle('automation-delete-task', (_event, args) => {
    if (!args?.taskId) throw new Error('缺少任务 ID')
    db.deleteAutomationTask(args.taskId)
    return { ok: true }
  })
  ipcMain.handle('automation-delete-run', (_event, args) => {
    if (!args?.runId) throw new Error('缺少执行记录 ID')
    if (isAutomationRunActive(args.runId)) return { ok: false, error: '任务正在执行，无法删除执行记录' }
    const deleted = db.deleteAutomationRun(args.runId)
    if (deleted) mainWindow.webContents.send('automation-updated')
    return { ok: deleted }
  })
  ipcMain.handle('automation-run-task', async (_event, args) => {
    if (!args?.taskId) throw new Error('缺少任务 ID')
    if (!db.getAutomationTask(args.taskId)) throw new Error('自动化任务不存在')
    if (isAutomationTaskRunning(args.taskId)) return { ok: false, error: '任务正在执行' }
    runAutomationTaskNow(args.taskId).catch(error => {
      console.error('[Automation] 手动执行任务失败:', error)
    })
    return { ok: true }
  })

  // ========== 本地知识图谱（派生索引，只读查询 + 显式重建） ==========
  ipcMain.handle('knowledge_graph_status', () => {
    try { return { success: true, ...knowledgeGraph.getKnowledgeGraphStatus() } }
    catch (e) { return { success: false, error: e.message } }
  })

  ipcMain.handle('knowledge_graph_query', (_event, args) => {
    try { return { success: true, result: knowledgeGraph.queryKnowledgeGraph(args || {}) } }
    catch (e) { return { success: false, error: e.message } }
  })

  ipcMain.handle('knowledge_graph_visual', (_event, args) => {
    try { return { success: true, result: knowledgeGraph.getKnowledgeGraphVisual(args || {}) } }
    catch (e) { return { success: false, error: e.message } }
  })

  ipcMain.handle('knowledge_graph_aliases', (_event, args) => {
    try { return { success: true, result: knowledgeGraph.getKnowledgeGraphAliases(args?.nodeId || '') } }
    catch (e) { return { success: false, error: e.message } }
  })

  ipcMain.handle('knowledge_graph_rebuild', async (_event, args) => {
    try {
      const result = knowledgeGraph.rebuildKnowledgeGraph({ maxDocs: args?.maxDocs || 300 })
      return { success: true, ...result }
    } catch (e) { return { success: false, error: e.message } }
  })

  // ========== 文档知识库（只读浏览） ==========
  ipcMain.handle('knowledge_docs_list', (_event, args) => {
    try { return { success: true, result: knowledgeGraph.getDocumentLibrary(args || {}) } }
    catch (e) { return { success: false, error: e.message } }
  })

  ipcMain.handle('knowledge_docs_detail', (_event, args) => {
    try { return { success: true, result: knowledgeGraph.getDocumentDetail(args || {}) } }
    catch (e) { return { success: false, error: e.message } }
  })

  // 导出为 Obsidian 风格双链 Markdown：内容本地生成，落盘位置由用户选择
  ipcMain.handle('knowledge_docs_export', async (_event, args) => {
    try {
      const exported = knowledgeGraph.exportDocumentGraph({ generatedAt: args?.generatedAt || '' })
      const result = await dialog.showSaveDialog({
        title: '导出知识图谱 Markdown',
        defaultPath: exported.filename,
        filters: [{ name: 'Markdown', extensions: ['md'] }]
      })
      if (result.canceled || !result.filePath) return { success: true, canceled: true, stats: exported.stats }
      fs.writeFileSync(result.filePath, exported.content, 'utf-8')
      return { success: true, canceled: false, filePath: result.filePath, stats: exported.stats }
    } catch (e) { return { success: false, error: e.message } }
  })

  // Embedding 索引状态：把原本静默的模型变更清理行为摊开给界面
  ipcMain.handle('rag_index_status', () => {
    try { return { success: true, result: getEmbeddingIndexStatus() } }
    catch (e) { return { success: false, error: e.message } }
  })

  // 统一任务中枢：只读聚合各模块运行态，不新建表、不写业务状态
  ipcMain.handle('task_hub_list', (_event, args) => {
    try { return { success: true, result: taskHub.listTaskHub(args || {}) } }
    catch (e) { return { success: false, error: e.message } }
  })

  // ========== 知识治理（本地写入需界面显式确认，Agent 工具只读） ==========
  ipcMain.handle('kg_governance_status', () => {
    try { return { success: true, result: knowledgeGovernance.getGovernanceStatus() } }
    catch (e) { return { success: false, error: e.message } }
  })

  ipcMain.handle('kg_governance_query', (_event, args) => {
    try { return { success: true, result: knowledgeGovernance.queryGovernance(args || {}) } }
    catch (e) { return { success: false, error: e.message } }
  })

  ipcMain.handle('kg_governance_detect', (_event, args) => {
    try { return { success: true, result: knowledgeGovernance.detectGovernanceConflicts(args || {}) } }
    catch (e) { return { success: false, error: e.message } }
  })

  ipcMain.handle('kg_governance_record_fact', (_event, args) => {
    try { return { success: true, result: knowledgeGovernance.recordFactVersion(args || {}) } }
    catch (e) { return { success: false, error: e.message } }
  })

  ipcMain.handle('kg_governance_review', (_event, args) => {
    try { return { success: true, result: knowledgeGovernance.reviewConflict(args || {}) } }
    catch (e) { return { success: false, error: e.message } }
  })

  ipcMain.handle('kg_governance_merge', (_event, args) => {
    try { return { success: true, result: knowledgeGovernance.mergeEntities(args || {}) } }
    catch (e) { return { success: false, error: e.message } }
  })

  // ========== Agent 智能体相关命令 ==========
  // 设计参考：src/views/knowledge/agent/Agent智能体设计.md
  // Agent 模式提供工具调用能力（知识检索、笔记/日程操作、文件操作），
  // 支持 HITL 审批。会话复用 sessions 表，与普通对话历史一致。
  registerAgentCommands(mainWindow)
  registerHarnessCommands(mainWindow)
  registerObsidianCommands(mainWindow)
  registerInboxCommands()

  console.log('[Commands] ✅ All IPC handlers registered successfully')
}
