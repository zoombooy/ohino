import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { setDataDir, initDb, closeDb } from '../../src-electron/db.js'
import { setDataDir as setConfigDataDir } from '../../src-electron/config.js'

function makeTmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'workbench-adapters-'))
}

test('适配器注册表：显式 ID 优先、URL/名称匹配、未命中返回 null', async () => {
  const { registerAdapter, resolveAdapter, listAdapters, getAdapter } = await import('../../src-electron/workbench-adapters/registry.js')

  registerAdapter({ id: 'alpha', name: 'Alpha', match: c => /alpha/.test(String(c.loginUrl || '')) })
  registerAdapter({ id: 'beta', name: 'Beta', match: c => /beta/.test(String(c.name || '')) })

  assert.equal(resolveAdapter({ loginUrl: 'https://alpha.example.com' }).id, 'alpha')
  assert.equal(resolveAdapter({ name: 'beta 系统' }).id, 'beta')
  // 显式 adapterId 优先于 match
  assert.equal(resolveAdapter({ adapterId: 'beta', loginUrl: 'https://alpha.example.com' }).id, 'beta')
  // 显式 ID 不存在时不猜其它适配器
  assert.equal(resolveAdapter({ adapterId: 'missing', loginUrl: 'https://alpha.example.com' }), null)
  // 完全未命中
  assert.equal(resolveAdapter({ loginUrl: 'https://unknown.example.com', name: 'x' }), null)
  assert.equal(resolveAdapter(null), null)

  assert.equal(getAdapter('alpha').name, 'Alpha')
  const list = listAdapters()
  assert.ok(list.some(a => a.id === 'alpha'))
  assert.ok(list.every(a => typeof a.id === 'string' && Array.isArray(a.capabilities)))
})

test('内置泛微适配器：按地址/名称识别，声明只读与写入 stub 能力', async () => {
  const { getAdapter } = await import('../../src-electron/workbench-adapters/index.js')
  const adapter = getAdapter('weaver-ecology')
  assert.ok(adapter, '应注册泛微适配器')
  assert.equal(adapter.match({ loginUrl: 'http://oa.example.com/wui/index.html' }), true)
  assert.equal(adapter.match({ loginUrl: 'https://oa.example.com/api/hrm/login/checkLogin' }), true)
  assert.equal(adapter.match({ name: '公司泛微OA', loginUrl: 'https://x.example.com' }), true)
  assert.equal(adapter.match({ name: '其它系统', loginUrl: 'https://x.example.com' }), false)
  assert.ok(adapter.capabilities.includes('report:read'))
  assert.ok(adapter.capabilities.includes('report:write:stub'))
})

test('审批后派发：stub 写入保持已批准状态、未命中适配器不写数据、异常落到 error', async () => {
  const dir = makeTmpDir()
  setDataDir(dir)
  setConfigDataDir(dir)
  await initDb()

  const db = await import('../../src-electron/db.js')
  const workbench = await import('../../src-electron/workbench.js')

  // 无适配器系统：批准 → 派发仍为 stub，不写生产数据
  const connector = workbench.saveConnector({
    name: '未知研发平台',
    loginUrl: 'https://rd.example.com'
  })
  const action = workbench.requestAction({
    connectorId: connector.id,
    type: 'report',
    title: '示例报工',
    payload: { records: [{ date: '2026-12-01', hours: '8', content: 'test' }] }
  })
  workbench.approveAction(action.id)
  const executed = await workbench.executeApprovedAction(action.id)
  assert.equal(executed.status, 'approved', 'stub 结果应停留在已批准，不标记完成')
  assert.equal(executed.result.stub, true)
  assert.equal(executed.result.executed, false)
  assert.equal(executed.result.records, 1)

  // 只有 approved 状态才能派发
  const pending = workbench.requestAction({ connectorId: connector.id, type: 'claim' })
  await assert.rejects(() => workbench.executeApprovedAction(pending.id), /不允许执行/)

  // 命中泛微适配器：空记录时不写入，如实回报失败，不标记完成
  const oa = workbench.saveConnector({ name: '泛微OA', loginUrl: 'http://oa.example.com/wui/index.html' })
  const oaAction = workbench.requestAction({ connectorId: oa.id, type: 'report', payload: { records: [] } })
  workbench.approveAction(oaAction.id)
  const oaExecuted = await workbench.executeApprovedAction(oaAction.id)
  assert.equal(oaExecuted.status, 'approved')
  assert.equal(oaExecuted.result.stub, false)
  assert.equal(oaExecuted.result.adapterId, 'weaver-ecology')
  assert.equal(oaExecuted.result.executed, false)
  assert.ok(oaExecuted.result.message.includes('没有可提交'))

  // 适配器列表可读
  const adapters = workbench.listSystemAdapters()
  assert.ok(adapters.some(a => a.id === 'weaver-ecology'))

  closeDb()
  fs.rmSync(dir, { recursive: true, force: true })
})

test('报工查询：未命中适配器的连接器明确拒绝，不编造记录', async () => {
  const dir = makeTmpDir()
  setDataDir(dir)
  setConfigDataDir(dir)
  await initDb()

  const workbench = await import('../../src-electron/workbench.js')
  const connector = workbench.saveConnector({ name: '未知平台', loginUrl: 'https://x.example.com' })
  const result = await workbench.queryReports({ connectorId: connector.id, days: 7 })
  assert.equal(result.available, false)
  assert.match(result.reason, /没有支持报工查询的适配器/)

  const missing = await workbench.queryReports({ connectorId: 'not-exist' })
  assert.equal(missing.available, false)

  closeDb()
  fs.rmSync(dir, { recursive: true, force: true })
})
