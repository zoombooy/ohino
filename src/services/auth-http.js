/**
 * 认证 HTTP 兜底通道
 * =====================================
 * 仅在渲染层拿不到 Electron IPC 时使用（浏览器预览、或主进程尚未升级的场景）。
 * 正式 Electron 环境仍以「主进程加密 vault + IPC」为主链路，token 不进入渲染层。
 * 兜底模式下 token 只保存在当前页面内存中，刷新后需要重新登录。
 */
const BASE = 'http://127.0.0.1:8787'
let accessToken = null
let refreshToken = null

async function request(pathname, { method = 'GET', body } = {}) {
  const headers = {}
  if (body) headers['Content-Type'] = 'application/json'
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`

  let response
  try {
    response = await fetch(`${BASE}${pathname}`, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15000)
    })
  } catch (err) {
    throw new Error(`无法连接认证服务 (${BASE})：${err.message}`)
  }

  const data = await response.json().catch(() => ({}))
  if (!response.ok) {
    throw new Error(data?.error?.message || `认证服务请求失败 (${response.status})`)
  }
  return data
}

function toPublicState(data) {
  return {
    enabled: true,
    authenticated: true,
    user: data.user || null,
    tenant: data.tenant || null,
    org: data.org || null,
    abilities: (data.abilities || []).map(a => (typeof a === 'string' ? a : a.key))
  }
}

export async function httpHealth() {
  return request('/api/health')
}

export async function httpLogin(payload) {
  const data = await request('/api/auth/login', { method: 'POST', body: payload })
  accessToken = data.accessToken
  refreshToken = data.refreshToken
  return toPublicState(data)
}

export async function httpBootstrap(payload) {
  await request('/api/auth/bootstrap', { method: 'POST', body: payload })
  return httpLogin({
    tenantSlug: payload.tenantSlug,
    username: payload.username,
    password: payload.password
  })
}

export async function httpMe() {
  return toPublicState(await request('/api/auth/me'))
}

export async function httpLogout() {
  try { await request('/api/auth/logout', { method: 'POST' }) } catch { /* 本地登出即可 */ }
  accessToken = null
  refreshToken = null
  return { ok: true }
}

/** 带当前 token 的管理 API 请求（IPC 不可用时走此通道） */
export async function httpAdmin(pathname, options = {}) {
  return request(pathname, options)
}
