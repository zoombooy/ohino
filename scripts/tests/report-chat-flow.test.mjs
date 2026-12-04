import test from 'node:test'
import assert from 'node:assert/strict'

const { describeReportWindow } = await import('../../src-electron/agent/tools/builtin/workbenchOps.js')
const { isSameReportBatch } = await import('../../src-electron/workbench-autopilot.js')

test('报工查询文案明确区分「今天」与「未来查询上限」', () => {
  const lines = describeReportWindow({ from: '2026-12-04', to: '2026-12-11', days: 7 }, 7)
  const text = lines.join('\n')
  assert.match(text, /今天是 2026-12-04/)
  assert.match(text, /未来查询范围到 2026-12-11/)
  // 关键：明确说明 to 不是今天，防止模型把 12-11 误报成今天
  assert.match(text, /不是今天/)
  assert.match(text, /查询 7 天内/)
})

test('报工查询文案在 days=1 时同样不歧义', () => {
  const text = describeReportWindow({ from: '2026-12-04', to: '2026-12-05', days: 1 }, 1).join('\n')
  assert.match(text, /今天是 2026-12-04/)
  assert.match(text, /未来查询范围到 2026-12-05/)
  assert.match(text, /不是今天/)
})

test('isSameReportBatch 按日期+单据集合识别重复批次', () => {
  const action = {
    status: 'pending_approval',
    type: 'report',
    payload: { records: [{ date: '2026-12-04', billId: '16021031', hours: '8' }] }
  }
  assert.equal(isSameReportBatch(action, [{ date: '2026-12-04', billId: '16021031' }]), true)
  // 顺序不同也算同批
  assert.equal(isSameReportBatch(
    { ...action, payload: { records: [{ date: '2026-12-07', billId: 'A' }, { date: '2026-12-04', billId: 'B' }] } },
    [{ date: '2026-12-04', billId: 'B' }, { date: '2026-12-07', billId: 'A' }]
  ), true)
  // 不同日期不算同批
  assert.equal(isSameReportBatch(action, [{ date: '2026-12-05', billId: '16021031' }]), false)
  // 不同单据不算同批
  assert.equal(isSameReportBatch(action, [{ date: '2026-12-04', billId: '999' }]), false)
  // 非待审批状态不算
  assert.equal(isSameReportBatch({ ...action, status: 'success' }, [{ date: '2026-12-04', billId: '16021031' }]), false)
})
