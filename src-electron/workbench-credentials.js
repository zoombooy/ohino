/**
 * 工作台集中凭据服务
 * =================
 * 把 token / refresh_token 集中加密存储，完成三件事：
 *   1. 主进程内部安全取用（明文只存在于本模块调用栈，绝不进 IPC / Agent 参数 / 日志）
 *   2. 过期判断（默认提前 60 秒视为过期）
 *   3. 可注册的刷新器框架：provider 没注册刷新器时明确报"无法自动刷新"，绝不编造 OAuth 端点
 *
 * 安全约定：
 *   - 本模块导出的 getAccessToken / getCredentialForAutomation 只供主进程自动化链路内部调用。
 *   - IPC 层只能调用 saveCredentialFromUi / getCredentialStatus，拿不到明文。
 *   - 密码凭据仍沿用 workbench_connectors.passwordEnc（由 workbench.js 管理），本模块负责 token 类。
 */

import * as db from './db.js'
import { encryptSecret, decryptSecret } from './workbench-crypto.js'

const REFRESH_SKEW_MS = 60 * 1000

// providerId -> async ({ connector, credential }) => { accessToken, refreshToken?, expiresAt?, scope? }
const refreshers = new Map()

/** 注册一个 token 刷新器。未注册的 provider 一律不做自动刷新。 */
export function registerTokenRefresher(providerId, refresher) {
  if (!providerId || typeof refresher !== 'function') throw new Error('刷新器注册参数非法')
  refreshers.set(String(providerId), refresher)
}

export function listTokenRefreshers() {
  return [...refreshers.keys()]
}

/**
 * UI / OAuth 回调写入凭据：只接收明文 token，落库即加密，返回的状态对象不含明文。
 * 留空字段表示「不修改」：直接复用原密文，不解密、不回显，避免只更新 refresh token 时清掉 access token。
 */
export function saveCredentialFromUi({ connectorId, type = 'oauth', accessToken = '', refreshToken = '', expiresAt = null, scope = '' } = {}) {
  if (!connectorId) throw new Error('缺少连接器 ID')
  const connector = db.getWorkbenchConnector(connectorId)
  if (!connector) throw new Error('连接器不存在')
  const existing = db.getWorkbenchCredentialRaw(connectorId, type)
  const encryptOrKeep = (plain, previous) => {
    const value = String(plain ?? '')
    return value ? encryptSecret(value) : (previous || '')
  }
  return db.saveWorkbenchCredential({
    connectorId,
    type,
    accessTokenEnc: encryptOrKeep(accessToken, existing?.accessTokenEnc),
    refreshTokenEnc: encryptOrKeep(refreshToken, existing?.refreshTokenEnc),
    expiresAt: expiresAt ? String(expiresAt) : (existing?.expiresAt || null),
    scope: String(scope || '').slice(0, 500) || existing?.scope || ''
  })
}

/** 纯状态查询：用于 UI 显示"已配置 / 已过期"，不含任何 token */
export function getCredentialStatus(connectorId, type = 'oauth') {
  const row = db.getWorkbenchCredential(connectorId, type)
  if (!row || !row.hasAccessToken) return { configured: false, expired: true }
  const expired = isExpired(row.expiresAt)
  return {
    configured: true,
    expired,
    hasRefreshToken: row.hasRefreshToken,
    expiresAt: row.expiresAt || null,
    scope: row.scope || ''
  }
}

function isExpired(expiresAt) {
  if (!expiresAt) return false // 未声明过期时间的 token 视为长期有效（由 provider 负责失效）
  const ms = Date.parse(expiresAt)
  if (!Number.isFinite(ms)) return true // 时间格式非法时保守判为过期
  return ms - REFRESH_SKEW_MS <= Date.now()
}

/**
 * 主进程内部取用 access token。过期且有刷新器时尝试刷新并落库。
 * 返回明文字符串，仅供自动化链路内部使用；调用方不得写入日志或回传前端。
 */
export async function getAccessToken(connectorId, type = 'oauth') {
  const connector = db.getWorkbenchConnector(connectorId)
  if (!connector) throw new Error('连接器不存在')
  const raw = db.getWorkbenchCredentialRaw(connectorId, type)
  if (!raw || !raw.accessTokenEnc) throw new Error('该连接器未配置 token 凭据')

  if (!isExpired(raw.expiresAt)) return decryptSecret(raw.accessTokenEnc)

  // 过期：没有 refresh token 或没有注册刷新器，明确失败
  const providerId = connector.providerId || connector.adapterId || ''
  if (!raw.refreshTokenEnc) throw new Error('token 已过期且没有 refresh token，请重新授权')
  if (!providerId || !refreshers.has(providerId)) {
    throw new Error(`token 已过期，provider「${providerId || '未指定'}」没有注册刷新器，无法自动刷新，请重新授权`)
  }

  const refresher = refreshers.get(providerId)
  const current = {
    accessToken: decryptSecret(raw.accessTokenEnc),
    refreshToken: decryptSecret(raw.refreshTokenEnc),
    expiresAt: raw.expiresAt,
    scope: raw.scope
  }
  let next
  try {
    next = await refresher({ connector, credential: current })
  } catch (e) {
    throw new Error(`token 刷新失败：${e.message}`)
  }
  if (!next || !next.accessToken) throw new Error('token 刷新器没有返回新的 access token')

  // 刷新成功：只更新凭据，不记录任何 token 值到日志
  db.saveWorkbenchCredential({
    connectorId,
    type,
    accessTokenEnc: encryptSecret(next.accessToken),
    refreshTokenEnc: encryptSecret(next.refreshToken || current.refreshToken),
    expiresAt: next.expiresAt || null,
    scope: next.scope || raw.scope
  })
  return next.accessToken
}

/**
 * 供自动化引擎取用的完整凭据包（密码 + token），仅主进程内部。
 * 任何字段都不得通过 IPC 或 Agent 工具参数传递。
 */
export async function getCredentialForAutomation(connectorId) {
  const connector = db.getWorkbenchConnector(connectorId)
  if (!connector) throw new Error('连接器不存在')
  const credentialRow = db.getWorkbenchCredentialRaw(connectorId, connector.credentialType || 'oauth')
  let accessToken = ''
  if (credentialRow?.accessTokenEnc) {
    accessToken = await getAccessToken(connectorId, connector.credentialType || 'oauth')
  }
  const rawPassword = db.getWorkbenchConnectorCredential(connectorId)
  return {
    username: connector.username || '',
    password: decryptSecret(rawPassword?.passwordEnc || ''),
    accessToken
  }
}
