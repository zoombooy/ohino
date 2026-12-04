import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { setDataDir, initDb, closeDb } from '../../src-electron/db.js'
import { setDataDir as setConfigDataDir } from '../../src-electron/config.js'
import { buildReportCardParams, buildDoSubmitPayload, buildCheckCardDataChangePayload } from '../../src-electron/report-submit-payload.js'

function makeTmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'workbench-'))
}

test('工作台骨架：连接器保存、登录状态与写操作审批状态机', async () => {
  const dir = makeTmpDir()
  setDataDir(dir)
  setConfigDataDir(dir)
  await initDb()

  const workbench = await import('../../src-electron/workbench.js')

  assert.throws(() => workbench.saveConnector({ name: 'x', loginUrl: 'ftp://bad' }), /http/)
  const connector = workbench.saveConnector({
    name: '公司研发平台',
    loginUrl: 'https://rd.example.com',
    autoCheckin: true,
    checkinTime: '08:30'
  })
  assert.equal(connector.status, 'disconnected')
  assert.equal(connector.autoCheckin, true)
  assert.equal(connector.checkinTime, '08:30')

  const loggedIn = workbench.setLoginStatus(connector.id, 'connected')
  assert.equal(loggedIn.status, 'connected')
  assert.ok(loggedIn.lastLoginAt)

  const action = workbench.requestAction({
    connectorId: connector.id,
    type: 'claim',
    targetId: 'TASK-1',
    title: '示例任务'
  })
  assert.equal(action.status, 'pending_approval')

  const approved = workbench.approveAction(action.id)
  assert.equal(approved.status, 'approved')
  assert.equal(approved.result.stub, true)
  assert.throws(() => workbench.approveAction(action.id), /不允许审批/)

  const rejectedAction = workbench.requestAction({ connectorId: connector.id, type: 'report' })
  assert.equal(workbench.rejectAction(rejectedAction.id).status, 'rejected')

  const overview = workbench.overview()
  assert.equal(overview.connectors, 1)
  assert.equal(overview.loggedIn, 1)
  assert.equal(overview.pendingApprovals, 0)

  // 凭据与提示词：密码不明文入库、不回传前端，编辑留空保留原密码
  const secured = workbench.saveConnector({
    name: '泛微OA',
    loginUrl: 'http://oa.example.com/wui/index.html',
    username: 'zhangsan',
    password: 's3cr3t',
    prompt: '查看待办任务并签到，完成后报工',
    description: '研发报工平台',
    icon: 'OA'
  })
  assert.equal(secured.username, 'zhangsan')
  assert.equal(secured.prompt, '查看待办任务并签到，完成后报工')
  assert.equal(secured.description, '研发报工平台')
  assert.equal(secured.icon, 'OA')
  assert.equal(secured.hasPassword, true)
  assert.equal(secured.passwordEnc, undefined)
  assert.equal(workbench.getCredentials(secured.id).password, 's3cr3t')

  const kept = workbench.saveConnector({ id: secured.id, name: '泛微OA', loginUrl: 'http://oa.example.com/wui/index.html', password: '' })
  assert.equal(kept.hasPassword, true)
  assert.equal(workbench.getCredentials(kept.id).password, 's3cr3t')
  const changed = workbench.saveConnector({ id: secured.id, name: '泛微OA', loginUrl: 'http://oa.example.com/wui/index.html', password: 'newpass' })
  assert.equal(workbench.getCredentials(changed.id).password, 'newpass')

  closeDb()
  fs.rmSync(dir, { recursive: true, force: true })
})

test('报工查询：单元格清洗与待报工窗口选择', async () => {
  const { cleanCell, selectPendingWindow } = await import('../../src-electron/workbench-autopilot.js')

  // 列表返回的单元格是 HTML 片段，需要清洗成可读文本
  assert.equal(cleanCell('<div class="cube-list-select-tag"><div>未报工</div></div>'), '未报工')
  assert.equal(cleanCell('<a href=javascript:openhrm(1400)>黄凯</a> '), '黄凯')
  assert.equal(cleanCell('<div class=\'empty-columns\'></div>  '), '')
  assert.equal(cleanCell(undefined), '')

  const rows = [
    { billId: 'c', date: '2026-12-03' },
    { billId: 'a', date: '2026-12-01' },
    { billId: 'e', date: '2026-12-20' },
    { billId: 'b', date: '2026-12-02' }
  ]
  const now = new Date('2026-11-30T02:00:00Z')

  // 默认 7 天窗口：升序保留 from~to 内记录，窗口外的不丢（totalPending 保留全量）
  const w = selectPendingWindow(rows, 7, now)
  assert.deepEqual(w.records.map((r) => r.billId), ['a', 'b', 'c'])
  assert.equal(w.sorted.length, 4)
  assert.deepEqual(w.window, { from: '2026-11-30', to: '2026-12-07', days: 7 })

  // 窗口内为空时回退全量，避免把真实待报工日藏起来
  const empty = selectPendingWindow(rows, 1, new Date('2026-11-01T02:00:00Z'))
  assert.equal(empty.records.length, 4)

  // 非法 days 归一化为 1，不会产生空窗口
  assert.equal(selectPendingWindow(rows, 0, now).window.days, 1)

  // 回归：今天之前的未报工日属于待补报待办，不能被窗口起点过滤掉
  const todayRows = [
    { billId: 'past', date: '2026-12-03' },
    { billId: 'today', date: '2026-12-04' },
    { billId: 'far', date: '2026-12-20' }
  ]
  const todayResult = selectPendingWindow(todayRows, 7, new Date('2026-12-04T02:00:00Z'))
  assert.deepEqual(todayResult.records.map((r) => r.billId), ['past', 'today'])
  assert.equal(todayResult.window.from, '2026-12-04')
})

test('doSubmit 参数结构按泛微建模卡片静态逆向结果固化', () => {
  const cardParams = buildReportCardParams({ billId: '16027174' })
  assert.equal(cardParams.billid, '16027174')
  assert.equal(cardParams.modeId, '44005')
  assert.equal(cardParams.customid, '52013')

  const check = buildCheckCardDataChangePayload({ cardParams, changeDataTime: '123' })
  assert.equal(check.changeDataTime, '123')
  assert.equal(check.billid, '16027174')

  const payload = buildDoSubmitPayload({
    cardParams,
    token: 'tk',
    layoutid: '99',
    pageexpandid: '48173',
    formValues: { 'field-1': '2026-12-07' },
    changeDataTime: '123',
    modeDataStatus: '1',
    submitParam: { extra: 'x' }
  })
  assert.equal(payload.billid, '16027174')
  assert.equal(payload.layoutid, '99')
  assert.equal(payload.currentLayoutId, '99')
  assert.equal(payload.pageexpandid, '48173')
  assert.equal(payload.isFormMode, '1')
  assert.equal(payload.iscreate, '2')
  assert.equal(payload.src, 'submit')
  assert.equal(payload.oldmodedatastatus, 1)
  assert.equal(payload.JSONStr, JSON.stringify({ 'field-1': '2026-12-07' }))
  assert.equal(payload.extra, 'x')
})
