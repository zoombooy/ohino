/**
 * IAM HTTP API（node:http，零外部依赖）
 * =====================================
 * 所有管理端点默认要求 Bearer token；令牌解析由 IAM 内核完成，服务端无状态。
 * CORS 仅允许本地回环与 Electron file:// 来源，避免任意站点读取会话。
 */

import http from 'node:http'
import { IamError } from './iam.js'

const ALLOWED_ORIGIN = /^(https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?|file:\/\/|null)$/

function json(res, status, payload) {
  const body = Buffer.from(JSON.stringify(payload))
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store'
  })
  res.end(body)
}

function readBody(req, maxBytes = 1_048_576) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on('data', chunk => {
      size += chunk.length
      if (size > maxBytes) {
        reject(new IamError('PAYLOAD_TOO_LARGE', '请求体过大', 413))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (!chunks.length) return resolve({})
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf-8'))) }
      catch { reject(new IamError('INVALID_JSON', '请求体不是合法 JSON')) }
    })
    req.on('error', reject)
  })
}

function parseBearer(req) {
  const header = req.headers.authorization || ''
  const match = /^Bearer\s+(.+)$/i.exec(header)
  return match ? match[1].trim() : null
}

/** 简单内存限流：同一 IP 每分钟登录尝试上限 */
function createRateLimiter(windowMs = 60_000, max = 12) {
  const buckets = new Map()
  return function check(ip) {
    const now = Date.now()
    const entry = buckets.get(ip) || { start: now, count: 0 }
    if (now - entry.start > windowMs) { entry.start = now; entry.count = 0 }
    entry.count += 1
    buckets.set(ip, entry)
    if (buckets.size > 5000) {
      for (const [key, value] of buckets) if (now - value.start > windowMs) buckets.delete(key)
    }
    if (entry.count > max) throw new IamError('TOO_MANY_REQUESTS', '请求过于频繁，请稍后再试', 429)
  }
}

export function createIamServer(iam, { corsOrigins = [] } = {}) {
  const limiter = createRateLimiter()

  function serverError(res, error) {
    if (error instanceof IamError) {
      json(res, error.status, { error: { code: error.code, message: error.message } })
      return
    }
    console.error('[IAM] unexpected error:', error)
    json(res, 500, { error: { code: 'INTERNAL', message: '服务内部错误' } })
  }

  function requireAuth(req) {
    const bearer = parseBearer(req)
    const resolved = iam.resolveAccessToken(bearer)
    if (resolved) return resolved
    // API Key 作为服务身份可调用管理 API；权限由 Key 自身携带，不继承创建者角色。
    const apiKey = iam.resolveApiKey(bearer)
    if (apiKey) return apiKey
    throw new IamError('UNAUTHORIZED', '登录状态无效或已过期，请重新登录', 401)
  }

  const server = http.createServer(async (req, res) => {
    const origin = req.headers.origin || ''
    if (origin && (ALLOWED_ORIGIN.test(origin) || corsOrigins.includes(origin))) {
      res.setHeader('Access-Control-Allow-Origin', origin)
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization')
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS')
      res.setHeader('Vary', 'Origin')
    }
    if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return }

    const url = new URL(req.url, 'http://localhost')
    const path = url.pathname
    const ip = req.socket.remoteAddress || ''

    try {
      // 公开端点
      if (path === '/api/health' && req.method === 'GET') {
        return json(res, 200, { ok: true, initialized: iam.isInitialized(), service: 'ohino-iam' })
      }
      if (path === '/api/auth/bootstrap' && req.method === 'POST') {
        const body = await readBody(req)
        const result = iam.bootstrap(body, ip)
        return json(res, 201, { ok: true, ...result })
      }
      if (path === '/api/auth/login' && req.method === 'POST') {
        limiter(ip)
        const body = await readBody(req)
        return json(res, 200, iam.login(body, ip))
      }
      if (path === '/api/auth/refresh' && req.method === 'POST') {
        const body = await readBody(req)
        return json(res, 200, iam.refresh(body, ip))
      }

      // 以下端点需要登录
      if (path === '/api/auth/logout' && req.method === 'POST') {
        iam.logout(parseBearer(req), ip)
        return json(res, 200, { ok: true })
      }
      if (path === '/api/auth/me' && req.method === 'GET') {
        const { user, tenant, session } = requireAuth(req)
        return json(res, 200, {
          user: iam.publicUser(user),
          tenant: iam.publicTenant(tenant),
          abilities: iam.getAbilities(user.id, tenant.id),
          org: user.org_unit_id ? iam.getOrg(tenant.id, user.org_unit_id) : null,
          expiresAt: session.access_expires_at
        })
      }

      if (path === '/api/orgs' && req.method === 'GET') {
        const { user } = requireAuth(req)
        if (!iam.can(user, 'org:read')) throw new IamError('FORBIDDEN', '无组织查看权限', 403)
        return json(res, 200, { items: iam.listOrgTree(user.tenant_id) })
      }
      if (path === '/api/orgs' && req.method === 'POST') {
        const { user } = requireAuth(req)
        if (!iam.can(user, 'org:manage')) throw new IamError('FORBIDDEN', '无组织管理权限', 403)
        return json(res, 201, iam.createOrg(user.tenant_id, await readBody(req)))
      }
      const orgItem = /^\/api\/orgs\/([^/]+)$/.exec(path)
      if (orgItem && req.method === 'PATCH') {
        const { user } = requireAuth(req)
        return json(res, 200, iam.updateOrg(user, orgItem[1], await readBody(req)))
      }
      if (orgItem && req.method === 'DELETE') {
        const { user } = requireAuth(req)
        return json(res, 200, iam.deleteOrg(user, orgItem[1]))
      }

      if (path === '/api/users' && req.method === 'GET') {
        const { user } = requireAuth(req)
        if (!iam.can(user, 'user:manage') && !iam.can(user, 'org:read')) {
          throw new IamError('FORBIDDEN', '无用户查看权限', 403)
        }
        return json(res, 200, { items: iam.listUsers(user.tenant_id) })
      }
      if (path === '/api/users' && req.method === 'POST') {
        const { user } = requireAuth(req)
        return json(res, 201, iam.createUser(user, await readBody(req)))
      }
      const roleAssign = /^\/api\/users\/([^/]+)\/roles$/.exec(path)
      if (roleAssign && req.method === 'POST') {
        const { user } = requireAuth(req)
        const body = await readBody(req)
        return json(res, 200, iam.assignRole(user, roleAssign[1], body.roleKey))
      }
      const passwordReset = /^\/api\/users\/([^/]+)\/password$/.exec(path)
      if (passwordReset && req.method === 'POST') {
        const { user } = requireAuth(req)
        const body = await readBody(req)
        return json(res, 200, iam.resetUserPassword(user, passwordReset[1], body.password))
      }
      const userItem = /^\/api\/users\/([^/]+)$/.exec(path)
      if (userItem && req.method === 'PATCH') {
        const { user } = requireAuth(req)
        return json(res, 200, iam.updateUser(user, userItem[1], await readBody(req)))
      }
      if (userItem && req.method === 'DELETE') {
        const { user } = requireAuth(req)
        return json(res, 200, iam.deleteUser(user, userItem[1]))
      }

      if (path === '/api/apikeys' && req.method === 'GET') {
        const { user } = requireAuth(req)
        return json(res, 200, { items: iam.listApiKeys(user) })
      }
      if (path === '/api/apikeys' && req.method === 'POST') {
        const { user } = requireAuth(req)
        return json(res, 201, iam.createApiKey(user, await readBody(req)))
      }
      const apiKeyItem = /^\/api\/apikeys\/([^/]+)$/.exec(path)
      if (apiKeyItem && req.method === 'PATCH') {
        const { user } = requireAuth(req)
        const body = await readBody(req)
        return json(res, 200, iam.setApiKeyStatus(user, apiKeyItem[1], body.enabled === true))
      }
      if (apiKeyItem && req.method === 'DELETE') {
        const { user } = requireAuth(req)
        return json(res, 200, iam.deleteApiKey(user, apiKeyItem[1]))
      }

      if (path === '/api/roles' && req.method === 'GET') {
        const { user } = requireAuth(req)
        if (!iam.can(user, 'role:manage') && !iam.can(user, 'org:read')) {
          throw new IamError('FORBIDDEN', '无角色查看权限', 403)
        }
        return json(res, 200, { items: iam.listRoles(user.tenant_id) })
      }
      if (path === '/api/roles' && req.method === 'POST') {
        const { user } = requireAuth(req)
        return json(res, 201, iam.createRole(user, await readBody(req)))
      }

      if (path === '/api/permissions' && req.method === 'GET') {
        const { user } = requireAuth(req)
        return json(res, 200, { items: iam.listPermissions(user) })
      }

      if (path === '/api/tenants' && req.method === 'GET') {
        const { user } = requireAuth(req)
        return json(res, 200, { items: iam.listTenants(user) })
      }
      if (path === '/api/tenants' && req.method === 'POST') {
        const { user } = requireAuth(req)
        return json(res, 201, iam.createTenant(user, await readBody(req)))
      }

      return json(res, 404, { error: { code: 'NOT_FOUND', message: '接口不存在' } })
    } catch (error) {
      serverError(res, error)
    }
  })

  return server
}
