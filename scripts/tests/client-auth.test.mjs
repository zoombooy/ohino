import test from 'node:test'
import assert from 'node:assert/strict'
import { CHANNEL_CAPABILITIES, PUBLIC_CHANNELS } from '../../src-electron/auth/ipc-guard.js'

// auth/service.js 依赖 electron.safeStorage，Node 测试环境需提供最小 stub
const electronStub = {
  safeStorage: {
    isEncryptionAvailable: () => false,
    encryptString: (s) => Buffer.from(s),
    decryptString: (b) => Buffer.from(b).toString('utf-8')
  }
}

async function loadService() {
  return import('../../src-electron/auth/service.js')
}

test('IPC 策略：敏感通道映射存在，认证与窗口通道在豁免清单', () => {
  assert.equal(CHANNEL_CAPABILITIES['create_note'], 'note:write')
  assert.equal(CHANNEL_CAPABILITIES['delete_note'], 'note:delete')
  assert.equal(CHANNEL_CAPABILITIES['dataquery_execute'], 'dataquery:run')
  assert.equal(CHANNEL_CAPABILITIES['workbench_confirm_profile'], 'workbench:write')
  assert.equal(CHANNEL_CAPABILITIES['kb-rebuild-index'], 'knowledge:index')
  assert.ok(PUBLIC_CHANNELS.has('auth-login'))
  assert.ok(PUBLIC_CHANNELS.has('get-config'))
  // 任何映射的能力都必须是已知权限 key
  const known = new Set([
    'note:read', 'note:write', 'note:delete', 'knowledge:read', 'knowledge:write',
    'knowledge:index', 'chat:use', 'workbench:read', 'workbench:write',
    'dataquery:read', 'dataquery:run', 'org:read', 'org:manage', 'user:manage',
    'role:manage', 'tenant:manage', 'settings:write'
  ])
  for (const cap of Object.values(CHANNEL_CAPABILITIES)) {
    assert.ok(known.has(cap), `未知能力 ${cap}`)
  }
})

test('客户端 service 模块可加载且导出完整接口', async () => {
  const { createAuthService } = await loadService()
  const service = createAuthService({
    dataDir: 'C:/Users/张博艺/WorkBuddy/spaces/2026_11_26_19-36-51',
    getConfig: () => ({ iam: { enabled: false } }),
    saveConfig: () => {},
    safeStorage: electronStub.safeStorage
  })
  for (const key of ['init', 'status', 'login', 'bootstrap', 'logout', 'can', 'requirePermission']) {
    assert.equal(typeof service[key], 'function', `${key} 应为函数`)
  }
  await service.init()
  assert.equal(service.enabled, false)
  assert.equal(service.can('note:write'), true, '本地模式默认放行')
})
