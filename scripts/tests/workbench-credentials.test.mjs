import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { setDataDir, initDb, closeDb } from '../../src-electron/db.js'
import { setDataDir as setConfigDataDir } from '../../src-electron/config.js'

function makeTmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'workbench-credentials-'))
}

async function setup() {
  const dir = makeTmpDir()
  setDataDir(dir)
  setConfigDataDir(dir)
  await initDb()
  const db = await import('../../src-electron/db.js')
  const workbench = await import('../../src-electron/workbench.js')
  const connector = workbench.saveConnector({
    name: '公司一体化平台',
    loginUrl: 'http://oa.example.com/wui/index.html',
    prompt: '查看待办并报工'
  })
  return { dir, db, connector }
}

function teardown(ctx) {
  closeDb()
  try { fs.rmSync(ctx.dir, { recursive: true, force: true }) } catch (_e) { /* 忽略 */ }
}

test('凭据写入加密落库：状态接口不含任何明文或密文', async () => {
  const ctx = await setup()
  try {
    const creds = await import('../../src-electron/workbench-credentials.js')
    const status = creds.saveCredentialFromUi({
      connectorId: ctx.connector.id,
      accessToken: 'secret-access-token',
      refreshToken: 'secret-refresh-token',
      expiresAt: new Date(Date.now() + 3600_000).toISOString(),
      scope: 'task:read'
    })
    assert.equal(status.hasAccessToken, true)
    assert.ok(!JSON.stringify(status).includes('secret'), '状态对象不得含 token 明文')
    assert.ok(!('accessTokenEnc' in status), '状态对象不得含密文字段')
    assert.ok(!('refreshTokenEnc' in status), '状态对象不得含密文字段')

    const raw = ctx.db.getWorkbenchCredentialRaw(ctx.connector.id)
    assert.notEqual(raw.accessTokenEnc, 'secret-access-token')
    assert.match(raw.accessTokenEnc, /^(safe:|aes:)/)

    const queried = creds.getCredentialStatus(ctx.connector.id)
    assert.equal(queried.configured, true)
    assert.equal(queried.expired, false)
    assert.equal(queried.scope, 'task:read')
  } finally {
    teardown(ctx)
  }
})

test('未过期 token 直接取用；明文只在主进程内部返回', async () => {
  const ctx = await setup()
  try {
    const creds = await import('../../src-electron/workbench-credentials.js')
    creds.saveCredentialFromUi({
      connectorId: ctx.connector.id,
      accessToken: 'fresh-token',
      expiresAt: new Date(Date.now() + 3600_000).toISOString()
    })
    const token = await creds.getAccessToken(ctx.connector.id)
    assert.equal(token, 'fresh-token')
  } finally {
    teardown(ctx)
  }
})

test('过期 token 无刷新器：明确失败，绝不编造新 token', async () => {
  const ctx = await setup()
  try {
    const creds = await import('../../src-electron/workbench-credentials.js')
    creds.saveCredentialFromUi({
      connectorId: ctx.connector.id,
      accessToken: 'expired-token',
      refreshToken: 'refresh-token',
      expiresAt: new Date(Date.now() - 1000).toISOString()
    })
    await assert.rejects(() => creds.getAccessToken(ctx.connector.id), /没有注册刷新器/)
  } finally {
    teardown(ctx)
  }
})

test('已注册刷新器：过期时刷新并加密落库，返回新 token', async () => {
  const ctx = await setup()
  try {
    const creds = await import('../../src-electron/workbench-credentials.js')
    creds.saveCredentialFromUi({
      connectorId: ctx.connector.id,
      accessToken: 'old-token',
      refreshToken: 'old-refresh',
      expiresAt: new Date(Date.now() - 1000).toISOString()
    })
    creds.registerTokenRefresher('weaver-ecology', async ({ credential }) => {
      assert.equal(credential.refreshToken, 'old-refresh')
      return {
        accessToken: 'new-token',
        refreshToken: 'new-refresh',
        expiresAt: new Date(Date.now() + 3600_000).toISOString()
      }
    })
    // 连接器需带 providerId 才能匹配刷新器
    ctx.db.updateWorkbenchConnector(ctx.connector.id, { adapterId: 'weaver-ecology' })

    const token = await creds.getAccessToken(ctx.connector.id)
    assert.equal(token, 'new-token')
    const status = creds.getCredentialStatus(ctx.connector.id)
    assert.equal(status.expired, false)
    assert.ok(!JSON.stringify(status).includes('new-token'))
  } finally {
    teardown(ctx)
  }
})

test('留空字段表示不修改：只更新 refresh token 不覆盖 access token', async () => {
  const ctx = await setup()
  try {
    const creds = await import('../../src-electron/workbench-credentials.js')
    creds.saveCredentialFromUi({
      connectorId: ctx.connector.id,
      accessToken: 'original-access',
      refreshToken: 'original-refresh',
      expiresAt: new Date(Date.now() + 3600_000).toISOString(),
      scope: 'task:read'
    })
    const before = ctx.db.getWorkbenchCredentialRaw(ctx.connector.id)

    creds.saveCredentialFromUi({
      connectorId: ctx.connector.id,
      refreshToken: 'rotated-refresh'
    })
    const after = ctx.db.getWorkbenchCredentialRaw(ctx.connector.id)
    assert.equal(after.accessTokenEnc, before.accessTokenEnc, 'access token 密文应保留')
    assert.notEqual(after.refreshTokenEnc, before.refreshTokenEnc, 'refresh token 应被替换')
    assert.equal(after.scope, 'task:read', 'scope 留空应保留')
    assert.equal(after.expiresAt, before.expiresAt, '过期时间留空应保留')
    assert.equal(await creds.getAccessToken(ctx.connector.id), 'original-access')
  } finally {
    teardown(ctx)
  }
})

test('删除连接器级联清理集中凭据', async () => {
  const ctx = await setup()
  try {
    const creds = await import('../../src-electron/workbench-credentials.js')
    creds.saveCredentialFromUi({ connectorId: ctx.connector.id, accessToken: 'token' })
    assert.equal(creds.getCredentialStatus(ctx.connector.id).configured, true)
    ctx.db.deleteWorkbenchConnector(ctx.connector.id)
    assert.equal(creds.getCredentialStatus(ctx.connector.id).configured, false)
  } finally {
    teardown(ctx)
  }
})
