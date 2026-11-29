import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { setDataDir, initDb, closeDb } from '../../src-electron/db.js'
import { setDataDir as setConfigDataDir } from '../../src-electron/config.js'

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
