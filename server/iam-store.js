/**
 * IAM 存储层（node:sqlite，零外部依赖）
 * ====================================
 * 借鉴 Casdoor 的「租户 → 组织 → 用户 → 角色 → 策略」层级与
 * Better Auth organization 插件的成员模型。
 *
 * 多租户铁律：
 * 1. 所有业务表带 tenant_id；跨租户查询只能由显式 tenantId 参数驱动。
 * 2. 组织用 materialized path（/root/tech/backend），子树查询走前缀匹配。
 * 3. 会话只存 token 摘要；refresh 有 family_id 支持整族吊销。
 */

import { DatabaseSync } from 'node:sqlite'

const SCHEMA = `
CREATE TABLE IF NOT EXISTS tenants (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS org_units (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  parent_id TEXT,
  name TEXT NOT NULL,
  path TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_org_tenant_path ON org_units(tenant_id, path);

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  org_unit_id TEXT,
  username TEXT NOT NULL,
  display_name TEXT NOT NULL,
  email TEXT,
  password_hash TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  failed_attempts INTEGER NOT NULL DEFAULT 0,
  locked_until INTEGER,
  last_login_at TEXT,
  created_at TEXT NOT NULL,
  UNIQUE(tenant_id, username)
);
CREATE INDEX IF NOT EXISTS idx_user_tenant ON users(tenant_id);

CREATE TABLE IF NOT EXISTS roles (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  key TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT,
  is_system INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  UNIQUE(tenant_id, key)
);

-- 权限目录：全局定义，租户内通过 role_permissions 授权
CREATE TABLE IF NOT EXISTS permissions (
  key TEXT PRIMARY KEY,
  description TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'general'
);

CREATE TABLE IF NOT EXISTS role_permissions (
  role_id TEXT NOT NULL,
  permission_key TEXT NOT NULL,
  scope TEXT NOT NULL DEFAULT 'all',
  PRIMARY KEY (role_id, permission_key)
);

CREATE TABLE IF NOT EXISTS user_roles (
  user_id TEXT NOT NULL,
  role_id TEXT NOT NULL,
  PRIMARY KEY (user_id, role_id)
);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  family_id TEXT NOT NULL,
  access_hash TEXT NOT NULL,
  refresh_hash TEXT NOT NULL,
  access_expires_at INTEGER NOT NULL,
  refresh_expires_at INTEGER NOT NULL,
  revoked_at INTEGER,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_session_access ON sessions(access_hash);
CREATE INDEX IF NOT EXISTS idx_session_refresh ON sessions(refresh_hash);
CREATE INDEX IF NOT EXISTS idx_session_family ON sessions(family_id);

CREATE TABLE IF NOT EXISTS audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id TEXT,
  actor_id TEXT,
  action TEXT NOT NULL,
  target TEXT,
  detail TEXT,
  ip TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_tenant_time ON audit_logs(tenant_id, created_at);

-- API Key：只存摘要与前缀，明文仅在创建时返回一次
CREATE TABLE IF NOT EXISTS api_keys (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  name TEXT NOT NULL,
  prefix TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,
  permissions TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'active',
  last_used_at TEXT,
  expires_at INTEGER,
  created_by TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_apikey_tenant ON api_keys(tenant_id);
CREATE INDEX IF NOT EXISTS idx_apikey_hash ON api_keys(key_hash);
`

export function createStore(dbPath = ':memory:') {
  const db = new DatabaseSync(dbPath)
  db.exec('PRAGMA journal_mode = WAL')
  db.exec('PRAGMA foreign_keys = ON')
  db.exec(SCHEMA)

  // 轻量迁移：兼容早期 iam.db 缺少的列
  const userColumns = db.prepare('PRAGMA table_info(users)').all().map(c => c.name)
  if (!userColumns.includes('last_login_at')) {
    db.exec('ALTER TABLE users ADD COLUMN last_login_at TEXT')
  }

  function run(sql, ...params) { return db.prepare(sql).run(...params) }
  function get(sql, ...params) { return db.prepare(sql).get(...params) }
  function all(sql, ...params) { return db.prepare(sql).all(...params) }

  function close() { db.close() }

  return { db, run, get, all, close }
}

// ---- 通用 helpers ----

export function nowIso() { return new Date().toISOString() }
export function nowSec() { return Math.floor(Date.now() / 1000) }

/** 计算组织 path：父 path + 自身 id */
export function childPath(parentPath, id) {
  return `${parentPath || ''}/${id}`
}

/** 判断 orgId 是否在 rootPath 子树内（含自身） */
export function isInSubtree(orgPath, rootPath) {
  if (!rootPath) return false
  return orgPath === rootPath || orgPath.startsWith(rootPath + '/')
}
