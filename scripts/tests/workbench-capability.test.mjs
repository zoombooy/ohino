import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { setDataDir, initDb, closeDb } from '../../src-electron/db.js'
import { setDataDir as setConfigDataDir } from '../../src-electron/config.js'

function makeTmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'workbench-capability-'))
}

const readCap = {
  id: 'inspect_tasks',
  name: '查看待办',
  description: '拉取当前账号待办任务',
  access: 'read',
  intent: 'inspect',
  suggestedPrompt: '查看我的待办'
}

const writeCap = {
  id: 'submit_report',
  name: '提交报工',
  description: '把选中记录提交报工审批',
  access: 'write',
  intent: 'report',
  suggestedPrompt: '提交今天的报工'
}

async function setup(options = {}) {
  const dir = makeTmpDir()
  setDataDir(dir)
  setConfigDataDir(dir)
  await initDb()
  const db = await import('../../src-electron/db.js')
  const workbench = await import('../../src-electron/workbench.js')
  const connector = workbench.saveConnector({
    name: options.name || '公司一体化平台',
    loginUrl: options.loginUrl || 'http://oa.example.com/wui/index.html',
    prompt: '查看待办并报工'
  })
  return { dir, db, workbench, connector }
}

function teardown(ctx) {
  closeDb()
  try { fs.rmSync(ctx.dir, { recursive: true, force: true }) } catch (_e) { /* 忽略 */ }
}

test('UI 参数清洗：拒绝伪造能力 ID、缺字段与超长载荷', async () => {
  const { sanitizeCapabilityUiAction } = await import('../../src-electron/workbench-capability-ui.js')
  assert.equal(sanitizeCapabilityUiAction({}).ok, false)
  assert.equal(sanitizeCapabilityUiAction({ connectorId: 'c1' }).ok, false)
  assert.equal(sanitizeCapabilityUiAction({ connectorId: 'c1', capabilityId: '<script>alert(1)</script>' }).ok, false)
  assert.equal(sanitizeCapabilityUiAction({ connectorId: 'c1', capabilityId: 'a'.repeat(100) }).ok, false)
  const ok = sanitizeCapabilityUiAction({ connectorId: 'c1', capabilityId: 'inspect_tasks', days: 999 })
  assert.equal(ok.ok, true)
  assert.equal(ok.days, 31)
})

test('未确认画像 / 伪造能力 ID：一律拒绝，不执行', async () => {
  const ctx = await setup()
  try {
    const { invokeCapability } = await import('../../src-electron/workbench-capability.js')

    // 没有画像
    let res = await invokeCapability({ connectorId: ctx.connector.id, capabilityId: 'inspect_tasks' })
    assert.equal(res.ok, false)
    assert.match(res.error, /确认/)

    // 草稿画像不能执行
    ctx.db.saveWorkbenchProfile({
      connectorId: ctx.connector.id, systemType: 'oa', summary: 'x',
      capabilities: [readCap, writeCap], status: 'draft'
    })
    res = await invokeCapability({ connectorId: ctx.connector.id, capabilityId: 'inspect_tasks' })
    assert.equal(res.ok, false)

    // 确认后：伪造能力 ID 仍被拒
    ctx.workbench.confirmProfile({ connectorId: ctx.connector.id })
    res = await invokeCapability({ connectorId: ctx.connector.id, capabilityId: 'fake_capability' })
    assert.equal(res.ok, false)
  } finally {
    teardown(ctx)
  }
})

test('写能力只生成待审批动作，绝不执行', async () => {
  const ctx = await setup()
  try {
    ctx.db.saveWorkbenchProfile({
      connectorId: ctx.connector.id, systemType: 'oa', summary: 'x',
      capabilities: [readCap, writeCap], status: 'confirmed'
    })
    const { invokeCapability } = await import('../../src-electron/workbench-capability.js')
    const res = await invokeCapability({ connectorId: ctx.connector.id, capabilityId: 'submit_report' })
    assert.equal(res.ok, true)
    assert.equal(res.access, 'write')
    assert.equal(res.submitted, false)

    const action = ctx.db.listWorkbenchActions({ connectorId: ctx.connector.id })[0]
    assert.equal(action.status, 'pending_approval')
    assert.equal(action.payload.source, 'capability_ui')
    assert.equal(action.payload.capabilityId, 'submit_report')
    assert.equal(action.result, null, '不得有任何执行结果')
  } finally {
    teardown(ctx)
  }
})

test('只读能力未命中适配器：明确 available:false，不编造数据', async () => {
  const ctx = await setup()
  try {
    ctx.db.saveWorkbenchProfile({
      connectorId: ctx.connector.id, systemType: 'custom', summary: 'x',
      capabilities: [readCap], status: 'confirmed'
    })
    const { invokeCapability } = await import('../../src-electron/workbench-capability.js')

    // inspect 走 syncTasks：命中泛微适配器但登录需要凭据，无凭据时明确失败，不抛出也不编造
    const tasks = await invokeCapability({ connectorId: ctx.connector.id, capabilityId: 'inspect_tasks' })
    assert.equal(tasks.ok, false)
    assert.equal(tasks.available, false)
    assert.match(tasks.reason, /不要编造|真实数据/)

    // report 未命中适配器 -> available:false
    ctx.db.saveWorkbenchProfile({
      connectorId: ctx.connector.id, systemType: 'custom', summary: 'x',
      capabilities: [{ ...readCap, id: 'query_report', intent: 'report' }], status: 'confirmed'
    })
    const report = await invokeCapability({ connectorId: ctx.connector.id, capabilityId: 'query_report' })
    assert.equal(report.ok, false)
    assert.equal(report.available, false)
    assert.match(report.reason, /不要编造|请勿编造/)
  } finally {
    teardown(ctx)
  }
})

test('只读能力无适配器：stub 明确标注，不冒充真实查询', async () => {
  const ctx = await setup({ name: '自研系统', loginUrl: 'http://self.example.com/home' })
  try {
    ctx.db.saveWorkbenchProfile({
      connectorId: ctx.connector.id, systemType: 'custom', summary: 'x',
      capabilities: [readCap], status: 'confirmed'
    })
    const { invokeCapability } = await import('../../src-electron/workbench-capability.js')
    const res = await invokeCapability({ connectorId: ctx.connector.id, capabilityId: 'inspect_tasks' })
    assert.equal(res.ok, true)
    assert.equal(res.access, 'read')
    assert.equal(res.stub, true)
    assert.equal(res.source, 'local_cache')
    assert.deepEqual(res.tasks, [])
    assert.match(res.message, /本地缓存/)
  } finally {
    teardown(ctx)
  }
})

test('listExecutableCapabilities：只列 confirmed 画像的只读元信息', async () => {
  const ctx = await setup()
  try {
    const { listExecutableCapabilities } = await import('../../src-electron/workbench-capability.js')
    let res = listExecutableCapabilities(ctx.connector.id)
    assert.equal(res.ok, false)

    ctx.db.saveWorkbenchProfile({
      connectorId: ctx.connector.id, systemType: 'oa', summary: 'x',
      capabilities: [readCap, writeCap], status: 'confirmed'
    })
    res = listExecutableCapabilities(ctx.connector.id)
    assert.equal(res.ok, true)
    assert.equal(res.capabilities.length, 2)
    assert.equal(res.capabilities[0].access, 'read')
    assert.ok(!('suggestedPrompt' in res.capabilities[0]), '不向 UI 暴露提示词载荷')
  } finally {
    teardown(ctx)
  }
})
