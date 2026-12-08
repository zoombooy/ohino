/**
 * IPC 权限守卫
 * ============
 * 渲染进程即使绕过 UI 直接 invoke，也必须在主进程通过能力校验。
 *
 * 策略（分级收紧，避免一次性打断 286 个历史通道）：
 * - 敏感写/管理通道：必须命中能力映射且当前用户具备该能力，否则拒绝（fail-closed）
 * - 其余通道：默认放行，但记录为未登记通道，便于逐轮审计后纳入映射
 * - 未登录状态：敏感通道一律拒绝，其余通道放行（保证首启引导可用）
 *
 * 注意：这里只做「功能级」判定；数据域（部门/本人）在业务查询里按 user 上下文过滤，
 *       前端拿不到 token，无法伪造身份。
 */

import electronModule from 'electron'
const { ipcMain } = electronModule || {}

// 无业务数据、认证流程本身必须放行的通道
const PUBLIC_CHANNELS = new Set([
  'auth-status', 'auth-bootstrap', 'auth-login', 'auth-refresh', 'auth-logout',
  'get-platform', 'get-config', 'save-config',
  'window-minimize', 'window-maximize', 'window-close', 'window-hide',
  'open-file-dialog', 'save-file-dialog',
  'get-path-for-file', 'kb-open-file-external',
  'office-open-file', 'office-close-file', 'office-save', 'office-get-status',
  'session-get', 'session-save', 'session-save-sync',
  'log-feedback', 'list-feedback',
  'get-tool-health', 'list-tool-logs'
])

// 敏感通道 → 所需能力
const CHANNEL_CAPABILITIES = {
  // 知识库
  'kb-scan': 'knowledge:read',
  'kb-list-files': 'knowledge:read',
  'kb-get-file': 'knowledge:read',
  'kb-import-file': 'knowledge:write',
  'kb-delete-file': 'knowledge:write',
  'kb-rebuild-index': 'knowledge:index',
  'kb-open-file-external': 'knowledge:read',
  // 笔记
  'get_notes': 'note:read',
  'get_note': 'note:read',
  'search_notes': 'note:read',
  'create_note': 'note:write',
  'import_note': 'note:write',
  'update_note': 'note:write',
  'delete_note': 'note:delete',
  // 工作台 / 报工（写操作单独授权）
  'workbench_overview': 'workbench:read',
  'workbench_list_tasks': 'workbench:read',
  'workbench_sync_tasks': 'workbench:read',
  'workbench_generate_profile': 'workbench:read',
  'workbench_confirm_profile': 'workbench:write',
  'workbench_request_undo': 'workbench:write',
  // 数据查询
  'dataquery_list_datasources': 'dataquery:read',
  'dataquery_test_connection': 'dataquery:run',
  'dataquery_execute': 'dataquery:run',
  // 组织 / 用户 / 角色
  'iam-list-orgs': 'org:read',
  'iam-create-org': 'org:manage',
  'iam-list-users': 'user:manage',
  'iam-create-user': 'user:manage',
  'iam-assign-role': 'role:manage',
  'iam-list-roles': 'role:manage',
  'iam-create-role': 'role:manage',
  'iam-list-permissions': 'role:manage',
  'iam-list-tenants': 'tenant:manage',
  'iam-create-tenant': 'tenant:manage'
}

export function createIpcGuard(auth) {
  const installed = new Map()
  const unaudited = new Set()

  /** 包装一个 handler：认证启用时按白名单/能力映射校验 */
  function guard(channel, handler) {
    if (!auth.enabled) return handler
    if (PUBLIC_CHANNELS.has(channel)) return handler
    const capability = CHANNEL_CAPABILITIES[channel]
    if (!capability) {
      // 未登记通道：本轮放行并记录，下一轮按审计结果纳入映射后改为拒绝
      unaudited.add(channel)
      return handler
    }
    return async (event, ...args) => {
      if (!auth.can(capability)) {
        const err = new Error(`权限不足：${capability}`)
        err.code = 'FORBIDDEN'
        throw err
      }
      return handler(event, ...args)
    }
  }

  /** 覆写 ipcMain.handle，让所有后续注册的 handler 自动经过守卫 */
  function install() {
    const originalHandle = ipcMain.handle.bind(ipcMain)
    ipcMain.handle = (channel, handler) => {
      const wrapped = guard(channel, handler)
      installed.set(channel, wrapped)
      return originalHandle(channel, wrapped)
    }
    return () => { ipcMain.handle = originalHandle }
  }

  return {
    install, guard, installed, unaudited,
    channels: CHANNEL_CAPABILITIES,
    publicChannels: PUBLIC_CHANNELS
  }
}

export { CHANNEL_CAPABILITIES, PUBLIC_CHANNELS }
