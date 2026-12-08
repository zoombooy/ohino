/**
 * IAM 管理 API 客户端
 * =====================================
 * Electron 环境走主进程 auth-admin IPC（token 不进渲染层）；
 * 浏览器预览 / 旧主进程则回退到 auth-http 的直连通道。
 */
import { electronService } from './electron'
import { httpAdmin } from './auth-http'

export async function adminRequest(pathname, options = {}) {
  const r = await electronService.invoke('auth-admin', pathname, options)
  if (r !== null && r !== undefined) return r
  return httpAdmin(pathname, options)
}

export const iamApi = {
  listUsers: () => adminRequest('/api/users'),
  createUser: (body) => adminRequest('/api/users', { method: 'POST', body }),
  updateUser: (id, body) => adminRequest(`/api/users/${encodeURIComponent(id)}`, { method: 'PATCH', body }),
  resetPassword: (id, password) => adminRequest(`/api/users/${encodeURIComponent(id)}/password`, { method: 'POST', body: { password } }),
  deleteUser: (id) => adminRequest(`/api/users/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  assignRole: (id, roleKey) => adminRequest(`/api/users/${encodeURIComponent(id)}/roles`, { method: 'POST', body: { roleKey } }),

  listOrgs: () => adminRequest('/api/orgs'),
  createOrg: (body) => adminRequest('/api/orgs', { method: 'POST', body }),
  updateOrg: (id, body) => adminRequest(`/api/orgs/${encodeURIComponent(id)}`, { method: 'PATCH', body }),
  deleteOrg: (id) => adminRequest(`/api/orgs/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  listRoles: () => adminRequest('/api/roles'),
  listPermissions: () => adminRequest('/api/permissions'),
  listApiKeys: () => adminRequest('/api/apikeys'),
  createApiKey: (body) => adminRequest('/api/apikeys', { method: 'POST', body }),
  setApiKeyStatus: (id, enabled) => adminRequest(`/api/apikeys/${encodeURIComponent(id)}`, { method: 'PATCH', body: { enabled } }),
  deleteApiKey: (id) => adminRequest(`/api/apikeys/${encodeURIComponent(id)}`, { method: 'DELETE' })
}
