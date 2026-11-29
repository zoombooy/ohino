/**
 * 工作台：第三方系统连接器骨架
 * =================================
 * 本阶段只提供数据模型、会话标识和审批状态机，不执行任何第三方真实请求。
 * 后续接入“操作录制适配器”时，只需在 executeAction 中替换执行实现。
 */

import * as db from './db.js'
import { encryptSecret, decryptSecret } from './workbench-crypto.js'

const ACTION_TYPES = ['checkin', 'report', 'claim', 'develop']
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

/**
 * 只读自动同步。骨架阶段不访问第三方系统，仅返回本地缓存并标注 stub。
 */
export function syncTasks({ connectorId } = {}) {
  const tasks = db.listWorkbenchTasks({ connectorId })
  return {
    success: true,
    stub: true,
    message: '连接器适配器尚未配置，当前仅展示本地缓存',
    tasks
  }
}

export function listActions(args = {}) {
  return db.listWorkbenchActions(args)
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
  return db.updateWorkbenchAction(id, {
    status: 'approved',
    result: {
      stub: true,
      message: '已批准，等待连接器适配器执行（骨架阶段未调用真实系统）',
      approvedAt: new Date().toISOString()
    }
  })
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
