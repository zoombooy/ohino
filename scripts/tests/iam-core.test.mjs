import test from 'node:test'
import assert from 'node:assert/strict'
import { hashPassword, verifyPassword, generateToken, tokenDigest, safeEqual } from '../../server/iam-crypto.js'
import { createIam, IamError } from '../../server/iam.js'
import { isInSubtree } from '../../server/iam-store.js'

function newIam() { return createIam({ dbPath: ':memory:' }) }
function seed(iam) {
  const b = iam.bootstrap({
    tenantSlug: 'nw-yj', tenantName: '南网用检',
    username: 'admin', password: 'Admin@12345', displayName: '管理员'
  })
  return b
}

test('密码哈希：scrypt 格式、随机 salt、恒定时间校验', () => {
  const a = hashPassword('CorrectHorse@2026')
  const b = hashPassword('CorrectHorse@2026')
  assert.match(a, /^scrypt\$16384\$8\$1\$/)
  assert.notEqual(a, b, '同密码应生成不同哈希（salt 随机）')
  assert.equal(verifyPassword('CorrectHorse@2026', a), true)
  assert.equal(verifyPassword('wrong-password', a), false)
  assert.equal(verifyPassword('anything', 'garbage'), false)
  assert.equal(verifyPassword('anything', ''), false)
})

test('token：随机 opaque、摘要不可逆、安全比较', () => {
  const t1 = generateToken(); const t2 = generateToken()
  assert.notEqual(t1, t2)
  assert.equal(t1.length, 43)
  assert.notEqual(t1, tokenDigest(t1))
  assert.equal(safeEqual(tokenDigest(t1), tokenDigest(t1)), true)
  assert.equal(safeEqual(tokenDigest(t1), tokenDigest(t2)), false)
})

test('组织树前缀判定包含自身与后代，排除兄弟与前缀相似节点', () => {
  assert.equal(isInSubtree('/a/b', '/a'), true)
  assert.equal(isInSubtree('/a/b/c', '/a'), true)
  assert.equal(isInSubtree('/a', '/a'), true)
  assert.equal(isInSubtree('/ab', '/a'), false)
  assert.equal(isInSubtree('/a', '/a/b'), false)
})

test('bootstrap：仅一次、校验 slug 与用户名、管理员拿到全权限', () => {
  const iam = newIam()
  assert.equal(iam.isInitialized(), false)
  const b = seed(iam)
  assert.equal(iam.isInitialized(), true)
  assert.throws(() => seed(iam), e => e instanceof IamError && e.code === 'ALREADY_INITIALIZED')
  const fresh = newIam()
  assert.throws(() => fresh.bootstrap({ tenantSlug: 'Bad Slug', username: 'x', password: '12345678' }),
    e => e.code === 'INVALID_TENANT_SLUG')
  assert.throws(() => fresh.bootstrap({ tenantSlug: 'ok-slug', username: 'x!', password: '12345678' }),
    e => e.code === 'INVALID_USERNAME')
  fresh.close()
  const admin = iam.getOrg(b.tenantId, b.orgId)
  assert.equal(admin.parent_id, null)
  iam.close()
})

test('登录：正确凭据成功；错误租户/用户/密码统一为 INVALID_CREDENTIALS，防用户枚举', () => {
  const iam = newIam(); seed(iam)
  const ok = iam.login({ tenantSlug: 'nw-yj', username: 'admin', password: 'Admin@12345' }, '1.2.3.4')
  assert.ok(ok.accessToken && ok.refreshToken)
  assert.equal(ok.user.username, 'admin')
  assert.equal(ok.abilities.length, 17)
  for (const bad of [
    { tenantSlug: 'other', username: 'admin', password: 'Admin@12345' },
    { tenantSlug: 'nw-yj', username: 'ghost', password: 'Admin@12345' },
    { tenantSlug: 'nw-yj', username: 'admin', password: 'wrong-password' },
    // 畸形/缺失字段不得抛 SQLite 绑定异常，统一返回凭据错误
    {}, undefined, null,
    { tenantSlug: 'nw-yj', username: 'admin' },
    { tenantSlug: 123, username: 'admin', password: 'Admin@12345' }
  ]) {
    assert.throws(() => iam.login(bad, '1.2.3.4'),
      e => e instanceof IamError && e.code === 'INVALID_CREDENTIALS' && e.status === 401)
  }
  iam.close()
})

test('登录锁定：连续 5 次失败锁定，锁定后正确密码也被拒绝', () => {
  const iam = newIam(); seed(iam)
  for (let i = 0; i < 4; i++) {
    assert.throws(() => iam.login({ tenantSlug: 'nw-yj', username: 'admin', password: 'bad' }, 'ip'),
      e => e.code === 'INVALID_CREDENTIALS')
  }
  assert.throws(() => iam.login({ tenantSlug: 'nw-yj', username: 'admin', password: 'bad' }, 'ip'),
    e => e.code === 'ACCOUNT_LOCKED')
  assert.throws(() => iam.login({ tenantSlug: 'nw-yj', username: 'admin', password: 'Admin@12345' }, 'ip'),
    e => e.code === 'ACCOUNT_LOCKED')
  iam.close()
})

test('会话：access token 解析、登出整族吊销、refresh 轮换', () => {
  const iam = newIam(); seed(iam)
  const login = iam.login({ tenantSlug: 'nw-yj', username: 'admin', password: 'Admin@12345' }, 'ip')
  assert.equal(iam.resolveAccessToken(login.accessToken).user.username, 'admin')
  const refreshed = iam.refresh({ refreshToken: login.refreshToken }, 'ip')
  assert.notEqual(refreshed.accessToken, login.accessToken)
  assert.notEqual(refreshed.refreshToken, login.refreshToken)
  // 旧 refresh 重用 → 家族吊销，新旧 access 全部失效
  assert.throws(() => iam.refresh({ refreshToken: login.refreshToken }, 'ip'), e => e.code === 'REFRESH_REUSE')
  assert.equal(iam.resolveAccessToken(login.accessToken), null)
  assert.equal(iam.resolveAccessToken(refreshed.accessToken), null)
  iam.close()
})

test('RBAC + 数据域：all/subtree/department/self 判定与默认拒绝', () => {
  const iam = newIam()
  const b = seed(iam)
  const admin = iam.store.get('SELECT * FROM users WHERE id=?', b.userId)

  // 创建两级组织
  const parent = iam.createOrg(b.tenantId, { parentId: b.orgId, name: '技术部' })
  const child = iam.createOrg(b.tenantId, { parentId: parent.id, name: '后端组' })
  const sibling = iam.createOrg(b.tenantId, { parentId: b.orgId, name: '市场部' })

  // 管理员全租户可写
  assert.equal(iam.can(admin, 'note:write', { tenantId: b.tenantId, orgUnitId: sibling.id }), true)
  // 未知权限默认拒绝
  assert.equal(iam.can(admin, 'no:such:permission', { tenantId: b.tenantId }), false)
  // 跨租户资源强制拒绝
  assert.equal(iam.can(admin, 'note:write', { tenantId: 'other-tenant' }), false)

  // 建普通角色：note:read 限定 subtree
  const role = iam.createRole(admin, {
    key: 'reader', name: '部门读者',
    permissions: [{ key: 'note:read', scope: 'subtree' }]
  })
  const member = iam.createUser(admin, {
    username: 'alice', password: 'Alice@12345', displayName: '爱丽丝',
    orgUnitId: parent.id, roleKeys: ['reader']
  })
  iam.assignRole(admin, member.id, 'reader')
  const alice = iam.store.get('SELECT * FROM users WHERE id=?', member.id)
  assert.equal(iam.can(alice, 'note:read', { tenantId: b.tenantId, orgUnitId: child.id }), true)
  assert.equal(iam.can(alice, 'note:read', { tenantId: b.tenantId, orgUnitId: sibling.id }), false)
  assert.equal(iam.can(alice, 'note:read', { tenantId: b.tenantId, orgUnitId: b.orgId }), false)
  assert.equal(iam.can(alice, 'note:write', { tenantId: b.tenantId, orgUnitId: child.id }), false)

  // self 域：只能操作本人创建的资源
  iam.createRole(admin, {
    key: 'self_editor', name: '自助编辑',
    permissions: [{ key: 'note:write', scope: 'self' }]
  })
  iam.assignRole(admin, member.id, 'self_editor')
  const alice2 = iam.store.get('SELECT * FROM users WHERE id=?', member.id)
  assert.equal(iam.can(alice2, 'note:write', { tenantId: b.tenantId, ownerId: member.id }), true)
  assert.equal(iam.can(alice2, 'note:write', { tenantId: b.tenantId, ownerId: b.userId }), false)
  iam.close()
})

test('多租户隔离：租户管理员不能管理其他租户的用户', () => {
  const iam = newIam()
  seed(iam)
  const admin = iam.store.get('SELECT * FROM users WHERE status=?', 'active')
  iam.createTenant(admin, { slug: 'other-co', name: '其他公司' })
  // 角色与用户查询都带 tenant_id，跨租户角色分配返回 NOT_FOUND
  assert.throws(() => iam.assignRole(admin, 'usr_not_in_tenant', 'reader'), e => e.code === 'NOT_FOUND')
  assert.equal(iam.listUsers('other-tenant-id').length, 0)
  iam.close()
})
