import test from 'node:test'
import assert from 'node:assert/strict'
import { createIam, IamError } from '../../server/iam.js'

function setup() {
  const iam = createIam({ dbPath: ':memory:' })
  const seed = iam.bootstrap({
    tenantSlug: 'acme', tenantName: 'Acme', username: 'admin',
    password: 'Admin@12345', displayName: '管理员'
  })
  const me = iam.store.get('SELECT * FROM users WHERE id=?', seed.userId)
  return { iam, seed, me }
}

test('用户管理：创建、改资料、停用、重置密码、删除安全检查', () => {
  const { iam, seed, me } = setup()
  const user = iam.createUser(me, {
    username: 'alice', password: 'Alice@12345', displayName: 'Alice',
    orgUnitId: seed.orgId, roleKeys: ['member']
  })
  assert.equal(user.username, 'alice')
  assert.equal(user.lastLoginAt, null)

  const updated = iam.updateUser(me, user.id, { displayName: '爱丽丝', email: 'a@x.com' })
  assert.equal(updated.displayName, '爱丽丝')
  assert.equal(updated.email, 'a@x.com')

  assert.equal(iam.resetUserPassword(me, user.id, 'NewPass@123').ok, true)
  const login = iam.login({ tenantSlug: 'acme', username: 'alice', password: 'NewPass@123' }, '127.0.0.1')
  assert.ok(login.accessToken)
  assert.ok(iam.listUsers(seed.tenantId).find(u => u.id === user.id).lastLoginAt)

  iam.updateUser(me, user.id, { status: 'disabled' })
  assert.equal(iam.store.get('SELECT COUNT(*) c FROM sessions WHERE user_id=?', user.id).c, 0)
  assert.throws(() => iam.login({ tenantSlug: 'acme', username: 'alice', password: 'NewPass@123' }, '127.0.0.1'),
    e => e.code === 'ACCOUNT_DISABLED')
  assert.equal(iam.deleteUser(me, user.id).ok, true)

  assert.throws(() => iam.deleteUser(me, seed.userId), e => e.code === 'CANNOT_DELETE_SELF')
  assert.throws(() => iam.updateUser(me, 'nope', { displayName: 'x' }), e => e.code === 'NOT_FOUND')
  iam.close()
})

test('部门管理：创建、改名、非空/根部门删除保护', () => {
  const { iam, seed, me } = setup()
  const child = iam.createOrg(seed.tenantId, { parentId: seed.orgId, name: '技术部' })
  const renamed = iam.updateOrg(me, child.id, { name: '研发部' })
  assert.equal(renamed.name, '研发部')

  assert.throws(() => iam.deleteOrg(me, seed.orgId), e => e.code === 'ROOT_ORG')
  iam.createUser(me, { username: 'bob', password: 'Bob@12345', orgUnitId: child.id })
  assert.throws(() => iam.deleteOrg(me, child.id), e => e.code === 'HAS_USERS')

  const empty = iam.createOrg(seed.tenantId, { parentId: seed.orgId, name: '空部门' })
  assert.equal(iam.deleteOrg(me, empty.id).ok, true)
  iam.close()
})

test('API Key：明文仅返回一次、哈希落库、权限隔离、启停与删除', () => {
  const { iam, seed, me } = setup()
  const created = iam.createApiKey(me, {
    name: '外部集成', permissions: [{ key: 'org:read', scope: 'all' }]
  })
  assert.match(created.secret, /^ohkey_/)
  assert.equal(created.prefix, created.secret.slice(0, 14))
  assert.equal(iam.store.get('SELECT key_hash FROM api_keys WHERE id=?', created.id).key_hash.length, 64)
  assert.equal(JSON.stringify(iam.store.get('SELECT key_hash FROM api_keys WHERE id=?', created.id)).includes(created.secret), false)

  const resolved = iam.resolveApiKey(created.secret)
  assert.ok(resolved)
  assert.equal(resolved.user.is_api_key, true)
  assert.equal(iam.can(resolved.user, 'org:read'), true)
  assert.equal(iam.can(resolved.user, 'user:manage'), false)
  assert.equal(iam.can(resolved.user, 'org:manage'), false)
  assert.ok(iam.listApiKeys(me).find(k => k.id === created.id).lastUsedAt)

  iam.setApiKeyStatus(me, created.id, false)
  assert.equal(iam.resolveApiKey(created.secret), null)

  const expired = iam.createApiKey(me, { name: '过期', permissions: ['chat:use'], expiresAt: 1 })
  assert.equal(iam.resolveApiKey(expired.secret), null)

  assert.throws(() => iam.createApiKey(me, { name: 'bad', permissions: ['unknown:perm'] }),
    e => e.code === 'INVALID_PERMISSION')
  assert.throws(() => iam.createApiKey(me, { name: 'bad', permissions: [] }), e => e.code === 'NO_PERMISSIONS')
  assert.equal(iam.deleteApiKey(me, created.id).ok, true)
  assert.equal(iam.resolveApiKey(created.secret), null)
  iam.close()
})
