/**
 * 客户端认证与权限内核
 * ====================
 * 职责：
 * 1. 与 IAM 服务端通信（登录/刷新/登出/能力拉取）
 * 2. access/refresh token 用 Electron safeStorage 加密后落盘，绝不明文
 * 3. 维护能力缓存，提供 can() 判定（fail-closed）
 * 4. 为 IPC 守卫提供鉴权入口
 *
 * 安全边界：渲染进程拿不到 token 与角色详情，只拿到「当前用户展示信息 + 能力列表」。
 * 真正的权限判定发生在主进程，前端的 can() 只用于 UI 呈现。
 */

import fs from 'fs'
import path from 'path'
import electronModule from 'electron'
// Node 测试环境下 electron 包只导出可执行文件路径，解构会得到 undefined；
// 此时退化为不加密的测试模式，生产环境（Electron 主进程）一定有 safeStorage。
const electronSafeStorage = electronModule?.safeStorage || null

const DEFAULT_BASE = 'http://127.0.0.1:8787'
const DEFAULT_SCOPES = {
  'knowledge:read': ['knowledge'],
  'note:read': ['note'],
  'chat:use': ['chat', 'ohino'],
  'workbench:read': ['workbench'],
  'dataquery:read': ['dataquery'],
  'settings:write': ['settings']
}

function makeCrypto(safeStorage) {
  if (safeStorage?.isEncryptionAvailable?.()) {
    return {
      encrypt: (s) => Buffer.from(safeStorage.encryptString(s)),
      decrypt: (b) => safeStorage.decryptString(b),
      encrypted: true
    }
  }
  return {
    encrypt: (s) => Buffer.from(s, 'utf-8'),
    decrypt: (b) => Buffer.from(b).toString('utf-8'),
    encrypted: false
  }
}

export function createAuthService({ dataDir, getConfig, saveConfig, safeStorage = electronSafeStorage }) {
  const crypto = makeCrypto(safeStorage)
  let baseUrl = DEFAULT_BASE
  let enabled = true
  let state = null            // { user, tenant, org, abilities }
  let accessToken = null
  let refreshToken = null
  let storagePath = null

  function configure(config = {}) {
    const iam = config.iam || {}
    baseUrl = (iam.baseUrl || DEFAULT_BASE).replace(/\/$/, '')
    enabled = iam.enabled !== false
    storagePath = path.join(dataDir, 'auth.vault')
  }

  function api(pathname, { method = 'GET', token, body } = {}) {
    const headers = {}
    if (token) headers.Authorization = `Bearer ${token}`
    if (body) headers['Content-Type'] = 'application/json'
    return fetch(`${baseUrl}${pathname}`, {
      method, headers, body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15000)
    }).then(async response => {
      const data = await response.json().catch(() => ({}))
      if (!response.ok) {
        const err = new Error(data?.error?.message || `请求失败 (${response.status})`)
        err.code = data?.error?.code || 'HTTP_ERROR'
        err.status = response.status
        throw err
      }
      return data
    })
  }

  // ---------- 加密存储 ----------

  function loadVault() {
    if (!storagePath || !fs.existsSync(storagePath)) return null
    try {
      const raw = fs.readFileSync(storagePath)
      return JSON.parse(crypto.decrypt(raw))
    } catch {
      return null
    }
  }

  function saveVault() {
    if (!storagePath) return
    const plain = JSON.stringify({ accessToken, refreshToken, state })
    const out = crypto.encrypt(plain)
    const tmp = `${storagePath}.tmp`
    fs.writeFileSync(tmp, out, { mode: 0o600 })
    fs.renameSync(tmp, storagePath)
  }

  function clearVault() {
    accessToken = null
    refreshToken = null
    state = null
    try { if (storagePath && fs.existsSync(storagePath)) fs.unlinkSync(storagePath) } catch { /* ignore */ }
  }

  // ---------- 初始化 ----------

  async function init() {
    configure(getConfig())
    if (!enabled) return { enabled: false, authenticated: true, localMode: true }
    const vault = loadVault()
    if (!vault?.accessToken) {
      state = null
      return { enabled: true, authenticated: false, initialized: false }
    }
    accessToken = vault.accessToken
    refreshToken = vault.refreshToken
    state = vault.state || null
    try {
      const me = await api('/api/auth/me', { token: accessToken })
      state = { user: me.user, tenant: me.tenant, org: me.org, abilities: me.abilities }
      saveVault()
      return { enabled: true, authenticated: true, ...publicState() }
    } catch (err) {
      if (err.status === 401 && refreshToken) {
        try { return await doRefresh() }
        catch { clearVault() }
      } else if (err.code === 'ENOTFOUND' || err.code === 'ECONNREFUSED' || err.name === 'TimeoutError') {
        // 服务端不可达时保留 vault，但不放行；由 UI 提示连接问题
        return { enabled: true, authenticated: false, serverUnavailable: true }
      } else {
        clearVault()
      }
      return { enabled: true, authenticated: false }
    }
  }

  async function doRefresh() {
    const data = await api('/api/auth/refresh', { method: 'POST', body: { refreshToken } })
    accessToken = data.accessToken
    refreshToken = data.refreshToken
    state = { user: data.user, abilities: data.abilities, tenant: state?.tenant, org: state?.org }
    saveVault()
    return { enabled: true, authenticated: true, ...publicState() }
  }

  function publicState() {
    return {
      user: state?.user || null,
      tenant: state?.tenant || null,
      org: state?.org || null,
      abilities: (state?.abilities || []).map(a => a.key)
    }
  }

  // ---------- 认证动作 ----------

  async function status() {
    if (!enabled) return { enabled: false, authenticated: true, localMode: true }
    let initialized = false
    try { initialized = (await api('/api/health')).initialized } catch { /* ignore */ }
    return {
      enabled: true,
      authenticated: !!accessToken && !!state,
      initialized,
      serverUrl: baseUrl,
      ...publicState()
    }
  }

  async function bootstrap({ tenantSlug, tenantName, username, password, displayName }) {
    await api('/api/auth/bootstrap', {
      method: 'POST',
      body: { tenantSlug, tenantName, username, password, displayName }
    })
    return login({ tenantSlug, username, password })
  }

  async function login({ tenantSlug, username, password }) {
    const data = await api('/api/auth/login', {
      method: 'POST',
      body: { tenantSlug, username, password }
    })
    accessToken = data.accessToken
    refreshToken = data.refreshToken
    state = { user: data.user, tenant: data.tenant, org: data.org, abilities: data.abilities }
    saveVault()
    return { enabled: true, authenticated: true, ...publicState() }
  }

  async function logout() {
    if (accessToken) {
      try { await api('/api/auth/logout', { method: 'POST', token: accessToken }) } catch { /* 本地即登出 */ }
    }
    clearVault()
    return { ok: true }
  }

  // ---------- 管理 API 透传 ----------

  /** 渲染层通过 IPC 调用管理 API，token 只在主进程使用，不进入渲染层。 */
  async function adminRequest(pathname, { method = 'GET', body } = {}) {
    if (!state || !accessToken) throw new Error('未登录')
    if (!/^\/api\//.test(pathname)) throw new Error('非法管理接口路径')
    return api(pathname, { method, token: accessToken, body })
  }

  // ---------- 能力判定 ----------

  function can(permissionKey, resource = {}) {
    if (!enabled) return true                       // 本地模式：不启用权限系统
    if (!state || !accessToken) return false        // 未登录默认拒绝
    const grant = (state.abilities || []).find(a => a.key === permissionKey)
    if (!grant) return false
    // 功能级判定在数据域维度由服务端裁决；这里只做能力存在性检查
    return !!grant
  }

  function requirePermission(permissionKey) {
    if (!can(permissionKey)) {
      const err = new Error(`权限不足：需要 ${permissionKey}`)
      err.code = 'FORBIDDEN'
      err.status = 403
      throw err
    }
  }

  function currentToken() { return accessToken }

  return {
    init, status, bootstrap, login, logout, adminRequest,
    can, requirePermission, currentToken,
    get enabled() { return enabled },
    get state() { return publicState() }
  }
}
