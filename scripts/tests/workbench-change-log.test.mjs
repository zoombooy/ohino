import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setDataDir, initDb, closeDb } from '../../src-electron/db.js'
import { setDataDir as setConfigDataDir } from '../../src-electron/config.js'

function makeTmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'workbench-change-log-'))
}

function executedAction() {
  return {
    id: 'act-1',
    connectorId: 'c-1',
    type: 'report',
    title: '示例报工',
    status: 'success',
    createdAt: '2026-12-05T10:00:00.000Z',
    completedAt: '2026-12-05T10:01:00.000Z',
    payload: {
      records: [{ date: '2026-12-01', billId: 'B1', hours: '8', content: '开发' }]
    },
    result: {
      executed: true,
      results: [{
        date: '2026-12-01',
        billId: 'B1',
        ok: true,
        result: {
          beforeState: { bgzt: '0', sfkbg: '0', changeDataTime: '123' },
          afterState: { bgzt: '2', sfkbg: '1', submittedAt: '2026-12-05T10:01:00.000Z' }
        }
      }]
    }
  }
}

test('变更聚合只收录已执行报工，并识别有效撤销单', async () => {
  const { buildChangeEntries, buildUndoPayload, undoStateOf } = await import('../../src-electron/workbench-change-log.js')
  const action = executedAction()
  const pendingUndo = {
    id: 'undo-1',
    connectorId: 'c-1',
    type: 'report_undo',
    status: 'pending_approval',
    payload: { targetActionId: action.id },
    createdAt: '2026-12-05T10:02:00.000Z'
  }

  const entries = buildChangeEntries([
    action,
    { ...action, id: 'act-2', status: 'approved', result: { executed: false } },
    pendingUndo
  ], [{ id: 'c-1', name: 'OA' }])

  assert.equal(entries.length, 1)
  assert.equal(entries[0].connectorName, 'OA')
  assert.equal(entries[0].records.length, 1)
  assert.equal(entries[0].canUndo, false)
  assert.equal(entries[0].undo.actionId, 'undo-1')
  assert.equal(undoStateOf([action], action.id), null)

  const payload = buildUndoPayload(action, '  重复报工  ')
  assert.equal(payload.kind, 'report_undo')
  assert.equal(payload.targetActionId, action.id)
  assert.equal(payload.reason, '重复报工')
  assert.deepEqual(payload.before[0].beforeState, { bgzt: '0', sfkbg: '0', changeDataTime: '123' })
  assert.equal(payload.after[0].afterState.bgzt, '2')
  assert.throws(() => buildUndoPayload({ ...action, status: 'approved' }), /只有执行成功的报工/)
})

test('撤销单：只生成本地待审批记录，审批后不回写外部系统且不可重复提交', async () => {
  const dir = makeTmpDir()
  setDataDir(dir)
  setConfigDataDir(dir)
  await initDb()

  const db = await import('../../src-electron/db.js')
  const workbench = await import('../../src-electron/workbench.js')
  const connector = workbench.saveConnector({ name: '未知研发平台', loginUrl: 'https://rd.example.com' })
  const target = workbench.requestAction({
    connectorId: connector.id,
    type: 'report',
    title: '示例报工',
    payload: { records: [{ date: '2026-12-01', hours: '8', content: '开发' }] }
  })
  workbench.approveAction(target.id)
  db.updateWorkbenchAction(target.id, {
    status: 'success',
    result: {
      executed: true,
      results: [{
        date: '2026-12-01',
        billId: 'B1',
        ok: true,
        result: { beforeState: { bgzt: '0' }, afterState: { bgzt: '2' } }
      }]
    }
  })

  const changes = workbench.listChanges({ connectorId: connector.id })
  assert.equal(changes.length, 1)
  assert.equal(changes[0].canUndo, true)

  const undo = workbench.requestUndo(target.id, '重复报工')
  assert.equal(undo.type, 'report_undo')
  assert.equal(undo.status, 'pending_approval')
  assert.equal(undo.payload.targetActionId, target.id)
  assert.equal(undo.payload.reason, '重复报工')
  assert.throws(() => workbench.requestUndo(target.id), /已有有效撤销单/)

  assert.equal(workbench.listChanges()[0].canUndo, false)
  workbench.approveAction(undo.id)
  const processed = await workbench.executeApprovedAction(undo.id)
  assert.equal(processed.status, 'approved', '撤销单审批后不应变为 success')
  assert.equal(processed.result.executed, false)
  assert.match(processed.result.message, /不自动回写外部系统/)

  closeDb()
  fs.rmSync(dir, { recursive: true, force: true })
})

test('撤销入口：IPC 白名单、界面接线与双语文案齐全', () => {
  const root = process.cwd()
  const read = (relative) => fs.readFileSync(path.join(root, relative), 'utf8')
  const commands = read('src-electron/commands.js')
  const preload = read('preload.cjs')
  const view = read('src/views/workbench/WorkbenchView.vue')
  const zh = read('src/i18n/locales/zh-CN/workbench.json')
  const en = read('src/i18n/locales/en-US/workbench.json')

  assert.match(commands, /ipcMain\.handle\('workbench_list_changes'/)
  assert.match(commands, /ipcMain\.handle\('workbench_request_undo'/)
  assert.match(preload, /'workbench_list_changes'/)
  assert.match(preload, /'workbench_request_undo'/)
  assert.match(view, /workbench_request_undo/)
  assert.match(view, /undoStateOfAction/)
  assert.match(zh, /"undoRequest"/)
  assert.match(zh, /"undoHint"/)
  assert.match(en, /"undoRequest"/)
  assert.match(en, /"undoHint"/)
})
