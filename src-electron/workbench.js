/**
 * 工作台：第三方系统连接器骨架
 * =================================
 * 本阶段只提供数据模型、会话标识和审批状态机，不执行任何第三方真实请求。
 * 后续接入“操作录制适配器”时，只需在 executeAction 中替换执行实现。
 */

import * as db from './db.js'
import { encryptSecret, decryptSecret } from './workbench-crypto.js'
import { resolveAdapter, listAdapters } from './workbench-adapters/index.js'
import { generateProfile as llmGenerateProfile } from './workbench-profile.js'
import { buildChangeEntries, buildUndoPayload, undoStateOf } from './workbench-change-log.js'

const ACTION_TYPES = ['checkin', 'report', 'claim', 'develop', 'report_undo']
const LOGIN_STATUSES = ['disconnected', 'connected', 'expired']

export function overview() {
  const connectors = db.listWorkbenchConnectors()
  const actions = db.listWorkbenchActions({ limit: 500 })
  return {
    connectors: connectors.length,
    loggedIn: connectors.filter(c => c.status === 'connected').length,
    tasks: db.listWorkbenchTasks({ limit: 1000 }).length,
    pendingApprovals: actions.filter(a => a.status === 'pending_approval').length
  }
}

export function listConnectors() {
  return db.listWorkbenchConnectors()
}

export function getConnector(id) {
  return db.getWorkbenchConnector(id)
}

export function saveConnector(input = {}) {
  const name = String(input.name || '').trim()
  const loginUrl = String(input.loginUrl || '').trim()
  if (!name) throw new Error('连接器名称不能为空')
  if (!/^https?:\/\//i.test(loginUrl)) throw new Error('登录地址必须以 http:// 或 https:// 开头')

  const patch = {
    name,
    loginUrl,
    kind: input.kind === 'external' ? 'external' : 'internal',
    username: String(input.username || '').trim(),
    prompt: String(input.prompt || '').trim(),
    description: String(input.description || '').trim(),
    icon: String(input.icon || 'link').trim() || 'link',
    adapterId: String(input.adapterId || '').trim(),
    providerId: String(input.providerId || '').trim(),
    credentialType: input.credentialType === 'password' ? 'password' : 'oauth',
    autoCheckin: !!input.autoCheckin,
    checkinTime: /^\d{2}:\d{2}$/.test(input.checkinTime) ? input.checkinTime : '09:00',
    autoReport: !!input.autoReport
  }

  // 密码留空表示「不修改」已有凭据；新密码才加密覆盖
  const password = String(input.password || '')
  if (password) {
    patch.passwordEnc = encryptSecret(password)
  } else if (input.id) {
    const current = db.getWorkbenchConnector(input.id)
    if (current?.passwordEnc) patch.passwordEnc = current.passwordEnc
  }

  if (input.id) return db.updateWorkbenchConnector(input.id, patch)
  return db.createWorkbenchConnector(patch)
}

/**
 * 仅供主进程自动化引擎内部使用：解密出账号密码，绝不通过 IPC 暴露给渲染进程。
 */
export function getCredentials(id) {
  const connector = db.getWorkbenchConnector(id)
  if (!connector) throw new Error('连接器不存在')
  const raw = db.getWorkbenchConnectorCredential(id)
  return {
    username: connector.username || '',
    password: decryptSecret(raw?.passwordEnc || '')
  }
}

export function deleteConnector(id) {
  if (!id) throw new Error('缺少连接器 ID')
  return db.deleteWorkbenchConnector(id)
}

export function setLoginStatus(id, status) {
  if (!LOGIN_STATUSES.includes(status)) throw new Error('无效的登录状态')
  const connector = db.getWorkbenchConnector(id)
  if (!connector) throw new Error('连接器不存在')
  const patch = { status }
  if (status === 'connected') patch.lastLoginAt = new Date().toISOString()
  return db.updateWorkbenchConnector(id, patch)
}

export function listTasks(args = {}) {
  return db.listWorkbenchTasks(args)
}

/** 列出已注册的系统适配器（供 UI / Agent 展示当前支持哪些系统） */
export function listSystemAdapters() {
  return listAdapters()
}

/** 读取一个连接器的能力画像（含草稿） */
export function getProfile(connectorId) {
  return db.getWorkbenchProfile(connectorId)
}

/**
 * 生成能力画像草稿：只落 draft，不影响已确认画像的生效内容由 UI 决定。
 * 生成结果不编造：失败时返回 error，调用方如实展示。
 */
export async function generateConnectorProfile({ connectorId, model } = {}) {
  const connector = db.getWorkbenchConnector(connectorId)
  if (!connector) return { ok: false, error: '连接器不存在' }
  const result = await llmGenerateProfile(connector, model)
  if (!result.ok) return result
  const profile = db.saveWorkbenchProfile({
    connectorId,
    systemType: result.profile.systemType,
    summary: result.profile.summary,
    capabilities: result.profile.capabilities,
    status: 'draft',
    generatedBy: 'llm',
    modelName: String(model?.modelName || '').slice(0, 120),
    generatedAt: new Date().toISOString()
  })
  return { ok: true, profile }
}

/**
 * 确认画像：用户可编辑后再确认，只有 confirmed 状态才驱动卡片能力按钮。
 * capabilities 仍走严格校验，避免前端被篡改后写入非法能力。
 */
export function confirmProfile({ connectorId, capabilities } = {}) {
  const current = db.getWorkbenchProfile(connectorId)
  if (!current) return { ok: false, error: '没有可确认的画像，请先生成' }
  const raw = Array.isArray(capabilities) ? capabilities : current.capabilities
  const normalized = normalizeCapabilities(raw)
  if (!normalized.ok) return normalized
  const profile = db.saveWorkbenchProfile({
    connectorId,
    systemType: current.systemType,
    summary: current.summary,
    capabilities: normalized.capabilities,
    status: 'confirmed',
    generatedBy: current.generatedBy,
    modelName: current.modelName,
    generatedAt: current.generatedAt,
    confirmedAt: new Date().toISOString()
  })
  return { ok: true, profile }
}

/** 校验用户编辑后的能力清单（确认路径复用，避免让校验逻辑只服务 LLM） */
function normalizeCapabilities(raw = []) {
  if (!Array.isArray(raw) || !raw.length) return { ok: false, error: '能力清单不能为空' }
  if (raw.length > 8) return { ok: false, error: '能力最多 8 个' }
  const seen = new Set()
  const capabilities = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') return { ok: false, error: '存在非法能力条目' }
    const id = String(item.id || '').trim().replace(/[^A-Za-z0-9_-]/g, '_')
    if (!id || seen.has(id)) return { ok: false, error: `能力 id 非法或重复：${id}` }
    seen.add(id)
    const description = String(item.description || '').trim().slice(0, 120)
    const suggestedPrompt = String(item.suggestedPrompt || '').trim().slice(0, 400)
    if (!description || !suggestedPrompt) return { ok: false, error: `能力 ${id} 缺少描述或建议提示词` }
    capabilities.push({
      id,
      name: String(item.name || id).trim().slice(0, 24),
      description,
      access: item.access === 'write' ? 'write' : 'read',
      intent: ['inspect', 'checkin', 'report', 'claim', 'develop', 'custom'].includes(item.intent) ? item.intent : 'custom',
      suggestedPrompt
    })
  }
  return { ok: true, capabilities }
}

/**
 * 只读报工查询：按连接器解析适配器并调用其真实查询链路。
 * 未命中适配器时返回 available:false，明确告知不支持，绝不编造记录。
 */
export async function queryReports({ connectorId, days = 7 } = {}) {
  const connector = connectorId ? db.getWorkbenchConnector(connectorId) : null
  if (!connector) return { available: false, reason: '连接器不存在' }
  const adapter = resolveAdapter(connector)
  if (!adapter || typeof adapter.fetchReports !== 'function') {
    return {
      available: false,
      connectorId,
      reason: `连接器「${connector.name}」没有支持报工查询的适配器，无法获取真实数据，请勿编造记录。`
    }
  }
  return adapter.fetchReports(connector, days)
}

/**
 * 只读自动同步：按连接器解析适配器，命中则调用其真实只读链路；未命中退回本地缓存 stub。
 * 任何情况下都不会执行写操作。
 */
export async function syncTasks({ connectorId } = {}) {
  const connector = connectorId ? db.getWorkbenchConnector(connectorId) : null
  const adapter = connector ? resolveAdapter(connector) : null
  if (adapter && typeof adapter.fetchTasks === 'function') {
    const result = await adapter.fetchTasks(connector)
    return {
      success: true,
      stub: false,
      adapterId: adapter.id,
      message: `已通过「${adapter.name}」适配器同步 ${result.count ?? 0} 条任务`,
      tasks: db.listWorkbenchTasks({ connectorId })
    }
  }
  const tasks = db.listWorkbenchTasks({ connectorId })
  return {
    success: true,
    stub: true,
    message: connector
      ? `连接器「${connector.name}」没有匹配的适配器，当前仅展示本地缓存`
      : '未指定连接器，当前仅展示本地缓存',
    tasks
  }
}

export function listActions(args = {}) {
  return db.listWorkbenchActions(args)
}

/** 最近变更：只展示真正执行成功的报工，附带撤销状态 */
export function listChanges(args = {}) {
  const actions = db.listWorkbenchActions({ limit: 500 })
  const connectors = db.listWorkbenchConnectors()
  const entries = buildChangeEntries(actions, connectors)
  return entries.filter((entry) => !args.connectorId || entry.connectorId === args.connectorId)
    .slice(0, Math.max(1, Math.min(Number(args.limit) || 30, 100)))
}

/**
 * 为一次已执行的报工生成撤销审批单。
 * 只落本地审计记录，不自动回写外部系统。
 */
export function requestUndo(actionId, reason = '') {
  const actions = db.listWorkbenchActions({ limit: 500 })
  const target = actions.find((action) => action.id === actionId)
  if (!target) throw new Error('原动作记录不存在')

  const existing = undoStateOf(actions, actionId)
  if (existing?.active) throw new Error('该报工已有有效撤销单，请勿重复提交')

  const payload = buildUndoPayload(target, reason)
  return db.createWorkbenchAction({
    connectorId: target.connectorId,
    type: 'report_undo',
    targetId: actionId,
    title: `撤销报工 · ${target.title || target.id}`,
    payload
  })
}

/**
 * 写操作统一先进入待审批，绝不直接执行。
 */
export function requestAction(input = {}) {
  const type = input.type
  if (!ACTION_TYPES.includes(type)) throw new Error('不支持的动作类型')
  const connector = db.getWorkbenchConnector(input.connectorId)
  if (!connector) throw new Error('连接器不存在')
  return db.createWorkbenchAction({
    connectorId: input.connectorId,
    type,
    targetId: input.targetId,
    title: input.title || '',
    payload: input.payload || {}
  })
}

export function approveAction(id) {
  const action = db.listWorkbenchActions({ limit: 1000 }).find(a => a.id === id)
  if (!action) throw new Error('动作记录不存在')
  if (action.status !== 'pending_approval') throw new Error(`当前状态 ${action.status} 不允许审批`)
  const isUndo = action.type === 'report_undo'
  return db.updateWorkbenchAction(id, {
    status: 'approved',
    result: {
      stub: true,
      message: isUndo
        ? '撤销请求已批准；当前不自动回写外部系统，请按变更快照人工处理'
        : '已批准，等待连接器适配器执行（骨架阶段未调用真实系统）',
      approvedAt: new Date().toISOString()
    }
  })
}

/**
 * 审批通过后的写入派发：仅处理 status=approved 的动作，按连接器解析适配器执行。
 * 未命中适配器或适配器未实现 executeAction 时保持 stub，不改动生产数据。
 * 执行异常只落到动作的 error 字段，绝不抛出打断 UI。
 */
export async function executeApprovedAction(id) {
  const action = db.listWorkbenchActions({ limit: 1000 }).find(a => a.id === id)
  if (!action) throw new Error('动作记录不存在')
  if (action.status !== 'approved') throw new Error(`当前状态 ${action.status} 不允许执行`)

  // 撤销单只做本地审计与人工处理入口，绝不派发给适配器回写外部系统。
  if (action.type === 'report_undo') {
    return db.updateWorkbenchAction(id, {
      result: {
        stub: true,
        executed: false,
        message: '撤销请求已批准；当前不自动回写外部系统，请按变更快照人工处理',
        processedAt: new Date().toISOString()
      }
    })
  }

  const connector = db.getWorkbenchConnector(action.connectorId)
  const adapter = connector ? resolveAdapter(connector) : null
  if (!adapter || typeof adapter.executeAction !== 'function') {
    return db.updateWorkbenchAction(id, {
      result: {
        stub: true,
        executed: false,
        message: connector
          ? `连接器「${connector.name}」没有支持写入的适配器，已批准但未执行`
          : '连接器不存在，已批准但未执行',
        records: (action.payload?.records || []).length,
        executedAt: new Date().toISOString()
      }
    })
  }

  try {
    const result = await adapter.executeAction(connector, action)
    const patch = {
      result: { ...(result || {}), adapterId: adapter.id, executedAt: new Date().toISOString() }
    }
    // 只有适配器明确回报 executed=true 才标记完成；stub 结果停留在「已批准」
    if (result?.executed === true) patch.status = 'success'
    return db.updateWorkbenchAction(id, patch)
  } catch (e) {
    return db.updateWorkbenchAction(id, {
      status: 'failed',
      error: `执行失败：${e.message}`,
      completedAt: new Date().toISOString()
    })
  }
}

export function rejectAction(id) {
  const action = db.listWorkbenchActions({ limit: 1000 }).find(a => a.id === id)
  if (!action) throw new Error('动作记录不存在')
  if (action.status !== 'pending_approval') throw new Error(`当前状态 ${action.status} 不允许审批`)
  return db.updateWorkbenchAction(id, {
    status: 'rejected',
    error: '用户拒绝执行',
    completedAt: new Date().toISOString()
  })
}

export function deleteAction(id) {
  if (!id) throw new Error('缺少动作 ID')
  return db.deleteWorkbenchAction(id)
}
