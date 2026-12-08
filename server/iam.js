/**
 * IAM 领域服务：认证 + RBAC + 数据域
 * ==================================
 * 权限模型借鉴 Casbin/Casdoor 的「角色-策略-域」与 Better Auth organization：
 *   - 主体：user（属于某个 tenant、某个 org_unit）
 *   - 角色：tenant 内定义，可系统内置或自定义
 *   - 权限：全局 key（如 note:read），通过 role_permissions 授予，带数据域 scope
 *   - 数据域 scope：
 *       all        —— 全租户
 *       subtree    —— 本部门及下级
 *       department —— 仅本部门
 *       self       —— 仅本人创建
 *
 * 铁律：can() 默认拒绝（fail-closed）；任何异常都返回 false，不 fail-open。
 */

import { createStore, nowIso, nowSec, childPath, isInSubtree } from './iam-store.js'
import { hashPassword, verifyPassword, generateToken, tokenDigest, safeEqual, generateId } from './iam-crypto.js'

export const DEFAULT_PERMISSIONS = [
  ['note:read', '查看笔记', 'note'],
  ['note:write', '编辑笔记', 'note'],
  ['note:delete', '删除笔记', 'note'],
  ['knowledge:read', '查看知识库', 'knowledge'],
  ['knowledge:write', '导入与索引文档', 'knowledge'],
  ['knowledge:index', '重建向量索引', 'knowledge'],
  ['chat:use', '使用对话', 'chat'],
  ['workbench:read', '查看工作台', 'workbench'],
  ['workbench:write', '报工与工作台写入', 'workbench'],
  ['dataquery:read', '查看数据查询', 'dataquery'],
  ['dataquery:run', '执行数据查询', 'dataquery'],
  ['org:read', '查看组织架构', 'admin'],
  ['org:manage', '管理组织架构', 'admin'],
  ['user:manage', '管理用户', 'admin'],
  ['role:manage', '管理角色与授权', 'admin'],
  ['tenant:manage', '管理租户', 'admin'],
  ['settings:write', '修改系统设置', 'admin']
]

export const SYSTEM_ROLES = {
  tenant_admin: { name: '租户管理员', description: '租户内全部权限，数据域为全租户' },
  dept_manager: { name: '部门管理员', description: '本部门及下级的管理权限' },
  member: { name: '普通成员', description: '基础业务权限，数据域为本部门' },
  viewer: { name: '只读成员', description: '只读权限，数据域为本部门' }
}

const SCOPE_RANK = { all: 3, subtree: 2, department: 1, self: 0 }

export class IamError extends Error {
  constructor(code, message, status = 400) {
    super(message)
    this.code = code
    this.status = status
  }
}

const ACCESS_TTL = 15 * 60       // 15 分钟
const REFRESH_TTL = 30 * 24 * 3600 // 30 天
const MAX_FAILED = 5
const LOCK_SECONDS = 15 * 60

export function createIam({ dbPath = ':memory:' } = {}) {
  const store = createStore(dbPath)
  const { run, get, all } = store

  // 首次启动写入权限目录
  for (const [key, description, category] of DEFAULT_PERMISSIONS) {
    run('INSERT OR IGNORE INTO permissions(key, description, category) VALUES(?,?,?)', key, description, category)
  }

  function audit(tenantId, actorId, action, target, detail, ip) {
    run(
      'INSERT INTO audit_logs(tenant_id, actor_id, action, target, detail, ip, created_at) VALUES(?,?,?,?,?,?,?)',
      tenantId || null, actorId || null, action, target || null,
      detail ? JSON.stringify(detail) : null, ip || null, nowIso()
    )
  }

  // ---------- 初始化 ----------

  /** 首启管理员：仅当系统无任何用户时可用，一次性建立租户+根组织+管理员角色+用户 */
  function bootstrap({ tenantSlug, tenantName, username, password, displayName, email }) {
    if (get('SELECT COUNT(*) c FROM users').c > 0) {
      throw new IamError('ALREADY_INITIALIZED', '系统已初始化，不能重复设置管理员', 409)
    }
    if (!/^[a-z0-9][a-z0-9-]{1,31}$/.test(String(tenantSlug || ''))) {
      throw new IamError('INVALID_TENANT_SLUG', '租户标识需为 2-32 位小写字母、数字或连字符')
    }
    if (!/^[A-Za-z0-9_.-]{2,64}$/.test(String(username || ''))) {
      throw new IamError('INVALID_USERNAME', '用户名需为 2-64 位字母、数字、下划线、点或连字符')
    }
    if (get('SELECT 1 FROM tenants WHERE slug=?', tenantSlug)) {
      throw new IamError('TENANT_EXISTS', '租户标识已存在', 409)
    }

    const tenantId = generateId('tnt')
    const orgId = generateId('org')
    const roleId = generateId('rol')
    const userId = generateId('usr')
    const ts = nowIso()

    run('INSERT INTO tenants(id, slug, name, status, created_at) VALUES(?,?,?,?,?)',
      tenantId, tenantSlug, tenantName || tenantSlug, 'active', ts)
    run('INSERT INTO org_units(id, tenant_id, parent_id, name, path, created_at) VALUES(?,?,?,?,?,?)',
      orgId, tenantId, null, tenantName || '根组织', childPath('', orgId), ts)
    run('INSERT INTO roles(id, tenant_id, key, name, description, is_system, created_at) VALUES(?,?,?,?,?,?,?)',
      roleId, tenantId, 'tenant_admin', SYSTEM_ROLES.tenant_admin.name, SYSTEM_ROLES.tenant_admin.description, 1, ts)
    for (const [key] of DEFAULT_PERMISSIONS) {
      run('INSERT INTO role_permissions(role_id, permission_key, scope) VALUES(?,?,?)', roleId, key, 'all')
    }
    run(`INSERT INTO users(id, tenant_id, org_unit_id, username, display_name, email, password_hash, status, created_at)
         VALUES(?,?,?,?,?,?,?,?,?)`,
      userId, tenantId, orgId, username, displayName || username, email || null,
      hashPassword(password), 'active', ts)
    run('INSERT INTO user_roles(user_id, role_id) VALUES(?,?)', userId, roleId)

    audit(tenantId, userId, 'bootstrap', tenantSlug, { username }, null)
    return { tenantId, userId, orgId }
  }

  // ---------- 认证 ----------

  function getTenantBySlug(slug) { return get('SELECT * FROM tenants WHERE slug=?', slug) }

  function findUserForLogin(tenantSlug, username) {
    const tenant = getTenantBySlug(tenantSlug)
    if (!tenant || tenant.status !== 'active') return null
    const user = get('SELECT * FROM users WHERE tenant_id=? AND username=?', tenant.id, username)
    return user ? { tenant, user } : null
  }

  /** 登录成功返回 token 与能力；失败按次数锁定 */
  function login(payload, ip) {
    // 畸形/缺失字段统一按凭据错误处理，避免 undefined 绑定到 SQLite 抛 500
    const { tenantSlug, username, password } = payload || {}
    if (typeof tenantSlug !== 'string' || !tenantSlug ||
        typeof username !== 'string' || !username ||
        typeof password !== 'string' || !password) {
      throw new IamError('INVALID_CREDENTIALS', '租户、用户名或密码不正确', 401)
    }
    const found = findUserForLogin(tenantSlug, username)
    const now = nowSec()

    if (!found) {
      // 不区分「用户不存在」与「密码错误」，避免用户枚举
      throw new IamError('INVALID_CREDENTIALS', '租户、用户名或密码不正确', 401)
    }
    const { tenant, user } = found
    if (user.locked_until && user.locked_until > now) {
      throw new IamError('ACCOUNT_LOCKED', `账号已锁定，请在 ${user.locked_until - now} 秒后重试`, 423)
    }
    if (user.status !== 'active') {
      throw new IamError('ACCOUNT_DISABLED', '账号已停用', 403)
    }
    if (!verifyPassword(password, user.password_hash)) {
      const attempts = (user.failed_attempts || 0) + 1
      const lockedUntil = attempts >= MAX_FAILED ? now + LOCK_SECONDS : null
      run('UPDATE users SET failed_attempts=?, locked_until=? WHERE id=?', attempts, lockedUntil, user.id)
      audit(tenant.id, user.id, 'login_failed', username, { attempts, locked: !!lockedUntil }, ip)
      if (lockedUntil) {
        throw new IamError('ACCOUNT_LOCKED', `连续失败 ${MAX_FAILED} 次，账号锁定 15 分钟`, 423)
      }
      throw new IamError('INVALID_CREDENTIALS', '租户、用户名或密码不正确', 401)
    }

    run('UPDATE users SET failed_attempts=0, locked_until=NULL, last_login_at=? WHERE id=?', nowIso(), user.id)
    user.last_login_at = nowIso()
    const sessionId = generateId('ses')
    const familyId = generateId('fam')
    const accessToken = generateToken()
    const refreshToken = generateToken()
    run(`INSERT INTO sessions(id, tenant_id, user_id, family_id, access_hash, refresh_hash,
         access_expires_at, refresh_expires_at, revoked_at, created_at)
         VALUES(?,?,?,?,?,?,?,?,NULL,?)`,
      sessionId, tenant.id, user.id, familyId, tokenDigest(accessToken), tokenDigest(refreshToken),
      now + ACCESS_TTL, now + REFRESH_TTL, nowIso())

    audit(tenant.id, user.id, 'login', username, null, ip)
    return {
      accessToken, refreshToken,
      expiresIn: ACCESS_TTL,
      user: publicUser(user),
      tenant: publicTenant(tenant),
      abilities: getAbilities(user.id, tenant.id),
      org: user.org_unit_id ? getOrg(tenant.id, user.org_unit_id) : null
    }
  }

  /** 刷新令牌轮换；检测到旧 refresh 重用时吊销整个家族 */
  function refresh({ refreshToken }, ip) {
    const digest = tokenDigest(refreshToken)
    const session = get('SELECT * FROM sessions WHERE refresh_hash=?', digest)
    if (!session) throw new IamError('INVALID_REFRESH', '刷新令牌无效', 401)

    if (session.revoked_at) {
      run('UPDATE sessions SET revoked_at=? WHERE family_id=? AND revoked_at IS NULL', nowSec(), session.family_id)
      audit(session.tenant_id, session.user_id, 'refresh_reuse_detected', session.family_id, null, ip)
      throw new IamError('REFRESH_REUSE', '检测到刷新令牌重用，会话已全部吊销', 401)
    }
    if (session.refresh_expires_at <= nowSec()) {
      throw new IamError('REFRESH_EXPIRED', '刷新令牌已过期，请重新登录', 401)
    }

    const user = get('SELECT * FROM users WHERE id=?', session.user_id)
    if (!user || user.status !== 'active') throw new IamError('ACCOUNT_DISABLED', '账号已停用', 403)

    run('UPDATE sessions SET revoked_at=? WHERE id=?', nowSec(), session.id)
    const accessToken = generateToken()
    const nextRefresh = generateToken()
    run(`INSERT INTO sessions(id, tenant_id, user_id, family_id, access_hash, refresh_hash,
         access_expires_at, refresh_expires_at, revoked_at, created_at)
         VALUES(?,?,?,?,?,?,?,?,NULL,?)`,
      generateId('ses'), session.tenant_id, session.user_id, session.family_id,
      tokenDigest(accessToken), tokenDigest(nextRefresh),
      nowSec() + ACCESS_TTL, nowSec() + REFRESH_TTL, nowIso())

    return {
      accessToken, refreshToken: nextRefresh, expiresIn: ACCESS_TTL,
      user: publicUser(user),
      abilities: getAbilities(user.id, session.tenant_id)
    }
  }

  /** Bearer token 解析，返回 { user, tenant }，任何异常返回 null */
  function resolveAccessToken(token) {
    if (!token) return null
    try {
      const digest = tokenDigest(token)
      const session = get('SELECT * FROM sessions WHERE access_hash=?', digest)
      if (!session || session.revoked_at || session.access_expires_at <= nowSec()) return null
      const user = get('SELECT * FROM users WHERE id=?', session.user_id)
      const tenant = get('SELECT * FROM tenants WHERE id=?', session.tenant_id)
      if (!user || !tenant || user.status !== 'active' || tenant.status !== 'active') return null
      return { user, tenant, session }
    } catch {
      return null
    }
  }

  function logout(token, ip) {
    const resolved = resolveAccessToken(token)
    if (!resolved) return { ok: true }
    run('UPDATE sessions SET revoked_at=? WHERE family_id=? AND revoked_at IS NULL', nowSec(), resolved.session.family_id)
    audit(resolved.tenant.id, resolved.user.id, 'logout', null, null, ip)
    return { ok: true }
  }

  // ---------- 授权 ----------

  /** 返回用户能力列表（前端 UI 控制与客户端内核共用） */
  function getAbilities(userId, tenantId, injected = null) {
    if (Array.isArray(injected)) return injected
    const grants = all(`
      SELECT rp.permission_key, rp.scope
      FROM user_roles ur
      JOIN roles r ON r.id = ur.role_id AND r.tenant_id = ?
      JOIN role_permissions rp ON rp.role_id = r.id
      WHERE ur.user_id = ?
    `, tenantId, userId)
    const byKey = new Map()
    for (const row of grants) {
      const prev = byKey.get(row.permission_key)
      if (!prev || (SCOPE_RANK[row.scope] ?? -1) > (SCOPE_RANK[prev.scope] ?? -1)) {
        byKey.set(row.permission_key, { key: row.permission_key, scope: row.scope })
      }
    }
    return [...byKey.values()]
  }

  function hasPermission(userId, tenantId, permissionKey) {
    return all(`
      SELECT rp.permission_key FROM user_roles ur
      JOIN roles r ON r.id = ur.role_id AND r.tenant_id = ?
      JOIN role_permissions rp ON rp.role_id = r.id
      WHERE ur.user_id = ? AND rp.permission_key = ?
      LIMIT 1
    `, tenantId, userId, permissionKey).length > 0
  }

  /**
   * 权限判定（fail-closed）
   * resource = { tenantId, orgUnitId, ownerId }
   * ownerId 用于 self 域判定；orgUnitId 用于 department/subtree 域判定。
   */
  function can(user, permissionKey, resource = {}) {
    try {
      if (!user || !user.id) return false
      // 租户隔离：资源显式指定租户时，必须一致
      if (resource.tenantId && resource.tenantId !== user.tenant_id) return false
      const abilities = getAbilities(user.id, user.tenant_id, user.__abilities)
      const grant = abilities.find(a => a.key === permissionKey)
      if (!grant) return false
      switch (grant.scope) {
        case 'all': return true
        case 'self': return !!resource.ownerId && resource.ownerId === user.id
        case 'department': return !!resource.orgUnitId && resource.orgUnitId === user.org_unit_id
        case 'subtree': {
          if (!resource.orgUnitId || !user.org_unit_id) return false
          const org = getOrg(user.tenant_id, user.org_unit_id)
          if (!org) return false
          const target = getOrg(user.tenant_id, resource.orgUnitId)
          return !!target && isInSubtree(target.path, org.path)
        }
        default: return false
      }
    } catch {
      return false
    }
  }

  // ---------- 组织 / 用户 / 角色 管理 ----------

  function getOrg(tenantId, orgId) {
    return get('SELECT * FROM org_units WHERE tenant_id=? AND id=?', tenantId, orgId) || null
  }

  function listOrgTree(tenantId) {
    return all('SELECT * FROM org_units WHERE tenant_id=? ORDER BY path', tenantId)
  }

  function createOrg(tenantId, { parentId, name }) {
    if (!get('SELECT 1 FROM tenants WHERE id=?', tenantId)) throw new IamError('TENANT_NOT_FOUND', '租户不存在', 404)
    const parent = parentId ? getOrg(tenantId, parentId) : null
    if (parentId && !parent) throw new IamError('PARENT_NOT_FOUND', '上级组织不存在', 404)
    const id = generateId('org')
    run('INSERT INTO org_units(id, tenant_id, parent_id, name, path, created_at) VALUES(?,?,?,?,?,?)',
      id, tenantId, parent?.id || null, name, childPath(parent?.path || '', id), nowIso())
    return getOrg(tenantId, id)
  }

  function publicUser(user) {
    return {
      id: user.id, tenantId: user.tenant_id, orgUnitId: user.org_unit_id,
      username: user.username, displayName: user.display_name, email: user.email,
      status: user.status, lastLoginAt: user.last_login_at || null, createdAt: user.created_at
    }
  }
  function publicTenant(tenant) {
    return { id: tenant.id, slug: tenant.slug, name: tenant.name, status: tenant.status }
  }

  function listUsers(tenantId) {
    return all('SELECT * FROM users WHERE tenant_id=? ORDER BY created_at', tenantId).map(publicUser)
  }

  function createUser(actor, { username, password, displayName, email, orgUnitId, roleKeys = [] }) {
    if (!actor || !can(actor, 'user:manage')) throw new IamError('FORBIDDEN', '无用户管理权限', 403)
    if (!/^[A-Za-z0-9_.-]{2,64}$/.test(String(username || ''))) throw new IamError('INVALID_USERNAME', '用户名格式不正确')
    if (get('SELECT 1 FROM users WHERE tenant_id=? AND username=?', actor.tenant_id, username)) {
      throw new IamError('USER_EXISTS', '用户名已存在', 409)
    }
    if (orgUnitId && !getOrg(actor.tenant_id, orgUnitId)) throw new IamError('ORG_NOT_FOUND', '组织不存在', 404)
    const id = generateId('usr')
    run(`INSERT INTO users(id, tenant_id, org_unit_id, username, display_name, email, password_hash, status, created_at)
         VALUES(?,?,?,?,?,?,?,?,?)`,
      id, actor.tenant_id, orgUnitId || null, username, displayName || username, email || null,
      hashPassword(password), 'active', nowIso())
    for (const key of roleKeys) {
      const role = get('SELECT id FROM roles WHERE tenant_id=? AND key=?', actor.tenant_id, key)
      if (role) run('INSERT OR IGNORE INTO user_roles(user_id, role_id) VALUES(?,?)', id, role.id)
    }
    audit(actor.tenant_id, actor.id, 'user_created', username, { roleKeys }, null)
    return publicUser(get('SELECT * FROM users WHERE id=?', id))
  }

  function assignRole(actor, userId, roleKey) {
    if (!can(actor, 'role:manage')) throw new IamError('FORBIDDEN', '无角色管理权限', 403)
    const user = get('SELECT * FROM users WHERE id=? AND tenant_id=?', userId, actor.tenant_id)
    const role = get('SELECT * FROM roles WHERE key=? AND tenant_id=?', roleKey, actor.tenant_id)
    if (!user || !role) throw new IamError('NOT_FOUND', '用户或角色不存在', 404)
    run('INSERT OR IGNORE INTO user_roles(user_id, role_id) VALUES(?,?)', userId, role.id)
    audit(actor.tenant_id, actor.id, 'role_assigned', user.username, { roleKey }, null)
    return { ok: true }
  }

  function listRoles(tenantId) {
    return all('SELECT * FROM roles WHERE tenant_id=?', tenantId).map(r => ({
      id: r.id, key: r.key, name: r.name, description: r.description, isSystem: !!r.is_system,
      permissions: all('SELECT permission_key, scope FROM role_permissions WHERE role_id=?', r.id)
    }))
  }

  function createRole(actor, { key, name, description, permissions = [] }) {
    if (!can(actor, 'role:manage')) throw new IamError('FORBIDDEN', '无角色管理权限', 403)
    if (!/^[a-z][a-z0-9_]{1,31}$/.test(String(key || ''))) throw new IamError('INVALID_ROLE_KEY', '角色标识格式不正确')
    if (get('SELECT 1 FROM roles WHERE tenant_id=? AND key=?', actor.tenant_id, key)) {
      throw new IamError('ROLE_EXISTS', '角色已存在', 409)
    }
    const id = generateId('rol')
    run('INSERT INTO roles(id, tenant_id, key, name, description, is_system, created_at) VALUES(?,?,?,?,?,0,?)',
      id, actor.tenant_id, key, name || key, description || null, nowIso())
    for (const p of permissions) {
      if (!get('SELECT 1 FROM permissions WHERE key=?', p.key)) continue
      const scope = SCOPE_RANK[p.scope] !== undefined ? p.scope : 'all'
      run('INSERT OR REPLACE INTO role_permissions(role_id, permission_key, scope) VALUES(?,?,?)', id, p.key, scope)
    }
    audit(actor.tenant_id, actor.id, 'role_created', key, { permissions }, null)
    return listRoles(actor.tenant_id).find(r => r.id === id)
  }

  function listPermissions(actor) {
    if (!can(actor, 'role:manage')) throw new IamError('FORBIDDEN', '无角色管理权限', 403)
    return all('SELECT * FROM permissions ORDER BY category, key')
  }

  function listTenants(actor) {
    if (!can(actor, 'tenant:manage')) throw new IamError('FORBIDDEN', '无租户管理权限', 403)
    return all('SELECT id, slug, name, status, created_at FROM tenants ORDER BY created_at')
  }

  function createTenant(actor, { slug, name }) {
    if (!can(actor, 'tenant:manage')) throw new IamError('FORBIDDEN', '无租户管理权限', 403)
    if (!/^[a-z0-9][a-z0-9-]{1,31}$/.test(String(slug || ''))) throw new IamError('INVALID_TENANT_SLUG', '租户标识格式不正确')
    if (get('SELECT 1 FROM tenants WHERE slug=?', slug)) throw new IamError('TENANT_EXISTS', '租户标识已存在', 409)
    const id = generateId('tnt')
    run('INSERT INTO tenants(id, slug, name, status, created_at) VALUES(?,?,?,?,?)', id, slug, name || slug, 'active', nowIso())
    const orgId = generateId('org')
    run('INSERT INTO org_units(id, tenant_id, parent_id, name, path, created_at) VALUES(?,?,?,?,?,?)',
      orgId, id, null, name || '根组织', childPath('', orgId), nowIso())
    audit(id, actor.id, 'tenant_created', slug, null, null)
    return get('SELECT id, slug, name, status, created_at FROM tenants WHERE id=?', id)
  }

  // ---------- 用户 / 组织 更新与删除 ----------

  function updateUser(actor, userId, { displayName, email, status, orgUnitId } = {}) {
    if (!can(actor, 'user:manage')) throw new IamError('FORBIDDEN', '无用户管理权限', 403)
    const user = get('SELECT * FROM users WHERE id=? AND tenant_id=?', userId, actor.tenant_id)
    if (!user) throw new IamError('NOT_FOUND', '用户不存在', 404)
    if (orgUnitId && !getOrg(actor.tenant_id, orgUnitId)) throw new IamError('ORG_NOT_FOUND', '组织不存在', 404)
    if (status && !['active', 'disabled'].includes(status)) throw new IamError('INVALID_STATUS', '状态不合法')
    run(`UPDATE users SET display_name=?, email=?, status=?, org_unit_id=? WHERE id=? AND tenant_id=?`,
      displayName ?? user.display_name, email === undefined ? user.email : (email || null),
      status || user.status, orgUnitId === undefined ? user.org_unit_id : (orgUnitId || null),
      userId, actor.tenant_id)
    if (status === 'disabled') {
      run('DELETE FROM sessions WHERE user_id=?', userId)
    }
    audit(actor.tenant_id, actor.id, 'user_updated', user.username, { displayName, status, orgUnitId }, null)
    return publicUser(get('SELECT * FROM users WHERE id=?', userId))
  }

  function resetUserPassword(actor, userId, newPassword) {
    if (!can(actor, 'user:manage')) throw new IamError('FORBIDDEN', '无用户管理权限', 403)
    const user = get('SELECT * FROM users WHERE id=? AND tenant_id=?', userId, actor.tenant_id)
    if (!user) throw new IamError('NOT_FOUND', '用户不存在', 404)
    run('UPDATE users SET password_hash=?, failed_attempts=0, locked_until=NULL WHERE id=?', hashPassword(newPassword), userId)
    run('DELETE FROM sessions WHERE user_id=?', userId)
    audit(actor.tenant_id, actor.id, 'user_password_reset', user.username, null, null)
    return { ok: true }
  }

  function deleteUser(actor, userId) {
    if (!can(actor, 'user:manage')) throw new IamError('FORBIDDEN', '无用户管理权限', 403)
    const user = get('SELECT * FROM users WHERE id=? AND tenant_id=?', userId, actor.tenant_id)
    if (!user) throw new IamError('NOT_FOUND', '用户不存在', 404)
    if (userId === actor.id) throw new IamError('CANNOT_DELETE_SELF', '不能删除当前登录用户', 409)
    const adminRole = get('SELECT id FROM roles WHERE tenant_id=? AND key=?', actor.tenant_id, 'tenant_admin')
    if (adminRole) {
      const admins = get(`SELECT COUNT(*) c FROM user_roles ur WHERE ur.role_id=?`, adminRole.id)
      const isAdmin = get('SELECT 1 FROM user_roles WHERE user_id=? AND role_id=?', userId, adminRole.id)
      if (isAdmin && admins.c <= 1) throw new IamError('LAST_ADMIN', '不能删除最后一个超级管理员', 409)
    }
    run('DELETE FROM sessions WHERE user_id=?', userId)
    run('DELETE FROM user_roles WHERE user_id=?', userId)
    run('DELETE FROM api_keys WHERE created_by=? AND tenant_id=?', userId, actor.tenant_id)
    run('DELETE FROM users WHERE id=? AND tenant_id=?', userId, actor.tenant_id)
    audit(actor.tenant_id, actor.id, 'user_deleted', user.username, null, null)
    return { ok: true }
  }

  function updateOrg(actor, orgId, { name } = {}) {
    if (!can(actor, 'org:manage')) throw new IamError('FORBIDDEN', '无组织管理权限', 403)
    const org = getOrg(actor.tenant_id, orgId)
    if (!org) throw new IamError('NOT_FOUND', '部门不存在', 404)
    if (name && !String(name).trim()) throw new IamError('INVALID_NAME', '部门名称不能为空')
    run('UPDATE org_units SET name=? WHERE id=? AND tenant_id=?', name ?? org.name, orgId, actor.tenant_id)
    audit(actor.tenant_id, actor.id, 'org_updated', org.name, { name }, null)
    return getOrg(actor.tenant_id, orgId)
  }

  function deleteOrg(actor, orgId) {
    if (!can(actor, 'org:manage')) throw new IamError('FORBIDDEN', '无组织管理权限', 403)
    const org = getOrg(actor.tenant_id, orgId)
    if (!org) throw new IamError('NOT_FOUND', '部门不存在', 404)
    if (!org.parent_id) throw new IamError('ROOT_ORG', '不能删除根部门', 409)
    const children = get('SELECT COUNT(*) c FROM org_units WHERE tenant_id=? AND parent_id=?', actor.tenant_id, orgId)
    if (children.c > 0) throw new IamError('HAS_CHILDREN', '请先删除下级部门', 409)
    const users = get('SELECT COUNT(*) c FROM users WHERE tenant_id=? AND org_unit_id=?', actor.tenant_id, orgId)
    if (users.c > 0) throw new IamError('HAS_USERS', '部门下还有用户，不能删除', 409)
    run('DELETE FROM org_units WHERE id=? AND tenant_id=?', orgId, actor.tenant_id)
    audit(actor.tenant_id, actor.id, 'org_deleted', org.name, null, null)
    return { ok: true }
  }

  // ---------- API Key ----------

  function publicApiKey(row) {
    return {
      id: row.id, name: row.name, prefix: row.prefix,
      permissions: JSON.parse(row.permissions || '[]'),
      status: row.status, lastUsedAt: row.last_used_at,
      expiresAt: row.expires_at, createdBy: row.created_by, createdAt: row.created_at
    }
  }

  function listApiKeys(actor) {
    if (!can(actor, 'settings:write') && !can(actor, 'user:manage')) {
      throw new IamError('FORBIDDEN', '无 API Key 查看权限', 403)
    }
    return all('SELECT * FROM api_keys WHERE tenant_id=? ORDER BY created_at DESC', actor.tenant_id).map(publicApiKey)
  }

  function createApiKey(actor, { name, permissions = [], expiresAt = null } = {}) {
    if (!can(actor, 'settings:write')) throw new IamError('FORBIDDEN', '无 API Key 管理权限', 403)
    const validKeys = new Set(DEFAULT_PERMISSIONS.map(p => p[0]))
    const grants = (Array.isArray(permissions) ? permissions : []).map(p => {
      const key = typeof p === 'string' ? p : p?.key
      const scope = (typeof p === 'object' && p?.scope) || 'all'
      if (!validKeys.has(key)) throw new IamError('INVALID_PERMISSION', `未知权限：${key}`)
      if (SCOPE_RANK[scope] === undefined) throw new IamError('INVALID_SCOPE', `未知数据域：${scope}`)
      // API Key 是服务身份，不支持 self / department / subtree 这类依赖登录用户的域
      if (scope !== 'all') throw new IamError('INVALID_SCOPE', 'API Key 仅支持 all 数据域')
      return { key, scope }
    })
    if (!grants.length) throw new IamError('NO_PERMISSIONS', '至少选择一项权限')
    const plain = `ohkey_${generateToken()}`
    const prefix = plain.slice(0, 14)
    const id = generateId('key')
    run(`INSERT INTO api_keys(id, tenant_id, name, prefix, key_hash, permissions, status, expires_at, created_by, created_at)
         VALUES(?,?,?,?,?,?,?,?,?,?)`,
      id, actor.tenant_id, String(name || '未命名').slice(0, 64), prefix, tokenDigest(plain),
      JSON.stringify(grants), 'active', expiresAt || null, actor.id, nowIso())
    audit(actor.tenant_id, actor.id, 'apikey_created', name || prefix, { permissions: grants }, null)
    return { ...publicApiKey(get('SELECT * FROM api_keys WHERE id=?', id)), secret: plain }
  }

  function setApiKeyStatus(actor, keyId, enabled) {
    if (!can(actor, 'settings:write')) throw new IamError('FORBIDDEN', '无 API Key 管理权限', 403)
    const row = get('SELECT * FROM api_keys WHERE id=? AND tenant_id=?', keyId, actor.tenant_id)
    if (!row) throw new IamError('NOT_FOUND', 'API Key 不存在', 404)
    run('UPDATE api_keys SET status=? WHERE id=?', enabled ? 'active' : 'disabled', keyId)
    audit(actor.tenant_id, actor.id, enabled ? 'apikey_enabled' : 'apikey_disabled', row.name, null, null)
    return publicApiKey(get('SELECT * FROM api_keys WHERE id=?', keyId))
  }

  function deleteApiKey(actor, keyId) {
    if (!can(actor, 'settings:write')) throw new IamError('FORBIDDEN', '无 API Key 管理权限', 403)
    const row = get('SELECT * FROM api_keys WHERE id=? AND tenant_id=?', keyId, actor.tenant_id)
    if (!row) throw new IamError('NOT_FOUND', 'API Key 不存在', 404)
    run('DELETE FROM api_keys WHERE id=?', keyId)
    audit(actor.tenant_id, actor.id, 'apikey_deleted', row.name, null, null)
    return { ok: true }
  }

  /** 解析 API Key，返回可用于 can() 的主体；失败返回 null。 */
  function resolveApiKey(secret) {
    if (!secret || typeof secret !== 'string') return null
    const digest = tokenDigest(secret)
    const row = get('SELECT * FROM api_keys WHERE key_hash=?', digest)
    if (!row || row.status !== 'active') return null
    if (row.expires_at && nowSec() > row.expires_at) return null
    const tenant = get('SELECT * FROM tenants WHERE id=?', row.tenant_id)
    if (!tenant || tenant.status !== 'active') return null
    run('UPDATE api_keys SET last_used_at=? WHERE id=?', nowIso(), row.id)
    const creator = get('SELECT * FROM users WHERE id=?', row.created_by)
    // 合成主体：API Key 的权限显式写在 key 上，不继承创建者的角色。
    return {
      apiKey: publicApiKey(row),
      user: {
        id: row.created_by || row.id,
        tenant_id: row.tenant_id,
        org_unit_id: creator?.org_unit_id || null,
        username: `apikey:${row.name}`,
        is_api_key: true,
        __abilities: JSON.parse(row.permissions || '[]')
      },
      tenant
    }
  }

  function isInitialized() { return get('SELECT COUNT(*) c FROM users').c > 0 }

  return {
    store, audit, bootstrap, isInitialized, login, refresh, logout,
    resolveAccessToken, getAbilities, hasPermission, can,
    getOrg, listOrgTree, createOrg, updateOrg, deleteOrg,
    listUsers, createUser, updateUser, resetUserPassword, deleteUser, assignRole,
    listRoles, createRole, listPermissions, listTenants, createTenant,
    listApiKeys, createApiKey, setApiKeyStatus, deleteApiKey, resolveApiKey,
    publicUser, publicTenant,
    close: () => store.close()
  }
}
