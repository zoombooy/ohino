import test from 'node:test'
import assert from 'node:assert/strict'
import { createIam } from '../../server/iam.js'
import { createIamServer } from '../../server/http.js'

/** 在随机端口启动真实 HTTP 服务，跑完整认证闭环 */
async function withServer(fn) {
  const iam = createIam({ dbPath: ':memory:' })
  const server = createIamServer(iam)
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  const base = `http://127.0.0.1:${port}`
  try { await fn(base, iam) }
  finally {
    await new Promise(resolve => server.close(resolve))
    iam.close()
  }
}

async function call(base, path, { method = 'GET', token, body } = {}) {
  const headers = {}
  if (token) headers.Authorization = `Bearer ${token}`
  if (body) headers['Content-Type'] = 'application/json'
  const res = await fetch(`${base}${path}`, {
    method, headers, body: body ? JSON.stringify(body) : undefined
  })
  return { status: res.status, data: await res.json() }
}

test('HTTP：health 显示未初始化，bootstrap 后变为已初始化', async () => {
  await withServer(async (base) => {
    let r = await call(base, '/api/health')
    assert.equal(r.data.initialized, false)
    r = await call(base, '/api/auth/bootstrap', {
      method: 'POST',
      body: { tenantSlug: 'nw-yj', tenantName: '南网用检', username: 'admin', password: 'Admin@12345' }
    })
    assert.equal(r.status, 201)
    assert.ok(r.data.userId)
    r = await call(base, '/api/health')
    assert.equal(r.data.initialized, true)
  })
})

test('HTTP：未授权访问管理接口返回 401，登录后可读 me 与组织树', async () => {
  await withServer(async (base) => {
    await call(base, '/api/auth/bootstrap', {
      method: 'POST',
      body: { tenantSlug: 'nw-yj', username: 'admin', password: 'Admin@12345' }
    })
    let r = await call(base, '/api/auth/me')
    assert.equal(r.status, 401)
    assert.equal(r.data.error.code, 'UNAUTHORIZED')

    r = await call(base, '/api/auth/login', {
      method: 'POST',
      body: { tenantSlug: 'nw-yj', username: 'admin', password: 'Admin@12345' }
    })
    assert.equal(r.status, 200)
    const token = r.data.accessToken
    assert.ok(token)

    r = await call(base, '/api/auth/me', { token })
    assert.equal(r.status, 200)
    assert.equal(r.data.user.username, 'admin')
    assert.equal(r.data.abilities.length, 17)

    r = await call(base, '/api/orgs', { token })
    assert.equal(r.status, 200)
    assert.equal(r.data.items.length, 1)

    r = await call(base, '/api/tenants', { token })
    assert.equal(r.status, 200)
    assert.equal(r.data.items.length, 1)
  })
})

test('HTTP：错误凭据返回统一错误码，不暴露用户是否存在', async () => {
  await withServer(async (base) => {
    await call(base, '/api/auth/bootstrap', {
      method: 'POST',
      body: { tenantSlug: 'nw-yj', username: 'admin', password: 'Admin@12345' }
    })
    for (const body of [
      { tenantSlug: 'nope', username: 'admin', password: 'x' },
      { tenantSlug: 'nw-yj', username: 'ghost', password: 'x' }
    ]) {
      const r = await call(base, '/api/auth/login', { method: 'POST', body })
      assert.equal(r.status, 401)
      assert.equal(r.data.error.code, 'INVALID_CREDENTIALS')
    }
  })
})

test('HTTP：无权限角色访问管理接口返回 403', async () => {
  await withServer(async (base) => {
    await call(base, '/api/auth/bootstrap', {
      method: 'POST',
      body: { tenantSlug: 'nw-yj', username: 'admin', password: 'Admin@12345' }
    })
    const login = await call(base, '/api/auth/login', {
      method: 'POST',
      body: { tenantSlug: 'nw-yj', username: 'admin', password: 'Admin@12345' }
    })
    const token = login.data.accessToken
    // 建只读角色并赋给新用户
    await call(base, '/api/roles', {
      method: 'POST', token,
      body: { key: 'viewer2', name: '只读', permissions: [{ key: 'note:read', scope: 'department' }] }
    })
    await call(base, '/api/users', {
      method: 'POST', token,
      body: { username: 'viewer', password: 'Viewer@12345', roleKeys: ['viewer2'] }
    })
    const vlogin = await call(base, '/api/auth/login', {
      method: 'POST',
      body: { tenantSlug: 'nw-yj', username: 'viewer', password: 'Viewer@12345' }
    })
    assert.equal(vlogin.status, 200)
    const r = await call(base, '/api/users', { token: vlogin.data.accessToken })
    assert.equal(r.status, 403)
    assert.equal(r.data.error.code, 'FORBIDDEN')
  })
})

test('HTTP：登出后 token 失效', async () => {
  await withServer(async (base) => {
    await call(base, '/api/auth/bootstrap', {
      method: 'POST',
      body: { tenantSlug: 'nw-yj', username: 'admin', password: 'Admin@12345' }
    })
    const login = await call(base, '/api/auth/login', {
      method: 'POST',
      body: { tenantSlug: 'nw-yj', username: 'admin', password: 'Admin@12345' }
    })
    const token = login.data.accessToken
    const out = await call(base, '/api/auth/logout', { method: 'POST', token })
    assert.equal(out.status, 200)
    const me = await call(base, '/api/auth/me', { token })
    assert.equal(me.status, 401)
  })
})
