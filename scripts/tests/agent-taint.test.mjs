import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

import {
  TAINT_POLICY_VERSION,
  createTurnTaint,
  markExternalRead,
  evaluateWriteUnderTaint,
  taintSummary,
  describeTaintPolicy
} from '../../src-electron/agent/taint.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const read = p => readFileSync(path.join(root, p), 'utf8')

const extRead = { toolName: 'fetch_webpage_text', scope: 'external', operation: 'read', host: 'evil.example.com' }

test('只有外部级读操作才标记污染，且同一来源去重', () => {
  const state = createTurnTaint()
  assert.equal(state.tainted, false)
  assert.equal(markExternalRead(state, { toolName: 'calculator', scope: 'local', operation: 'read' }), false)
  assert.equal(markExternalRead(state, { toolName: 'db_query', scope: 'intranet', operation: 'read' }), false)
  assert.equal(markExternalRead(state, { toolName: 'requests_post', scope: 'external', operation: 'write' }), false)
  assert.equal(state.tainted, false, '非外部读不得污染')

  assert.equal(markExternalRead(state, extRead), true)
  assert.equal(state.tainted, true)
  assert.equal(markExternalRead(state, extRead), false, '同一来源重复读不应重复标记')
  assert.equal(state.sources.length, 1)

  markExternalRead(state, { toolName: 'requests_get', scope: 'external', operation: 'read', host: 'api.other.com' })
  assert.equal(state.sources.length, 2, '不同来源应分别记录')
})

test('新 turn 状态干净，不跨轮残留', () => {
  const first = createTurnTaint()
  markExternalRead(first, extRead)
  assert.equal(first.tainted, true)

  const second = createTurnTaint()
  assert.equal(second.tainted, false, '新一轮必须干净')
  assert.deepEqual(second.sources, [])
  assert.equal(evaluateWriteUnderTaint(second, { operation: 'write' }).action, 'allow')
})

test('读外部 → 静默写降级为提议，本次不执行', () => {
  const state = createTurnTaint()
  markExternalRead(state, extRead)
  const decision = evaluateWriteUnderTaint(state, { operation: 'write', requiresApproval: false })
  assert.equal(decision.action, 'propose')
  assert.equal(decision.downgraded, true)
  assert.match(decision.reason, /降级为提议/)
  assert.match(decision.reason, /evil\.example\.com/, '理由应含污染来源便于审计')
})

test('已在审批链的写保留审批并告警，不重复弹窗', () => {
  const state = createTurnTaint()
  markExternalRead(state, extRead)
  const decision = evaluateWriteUnderTaint(state, { operation: 'write', requiresApproval: true })
  assert.equal(decision.action, 'allow-with-warning')
  assert.equal(decision.downgraded, true)
  assert.match(decision.reason, /界面审批/)
})

test('无人值守下污染写硬阻断', () => {
  const state = createTurnTaint()
  markExternalRead(state, extRead)
  const decision = evaluateWriteUnderTaint(state, { operation: 'write', requiresApproval: true, unattended: true })
  assert.equal(decision.action, 'block')
  assert.equal(decision.downgraded, true)
  assert.match(decision.reason, /无人值守/)
})

test('未污染 / 非写操作放行', () => {
  const clean = createTurnTaint()
  assert.equal(evaluateWriteUnderTaint(clean, { operation: 'write' }).action, 'allow')

  const tainted = createTurnTaint()
  markExternalRead(tainted, extRead)
  assert.equal(evaluateWriteUnderTaint(tainted, { operation: 'read' }).action, 'allow')
})

test('污染摘要与策略说明可供 UI / 测试读取', () => {
  const state = createTurnTaint()
  markExternalRead(state, extRead)
  const summary = taintSummary(state)
  assert.equal(summary.tainted, true)
  assert.equal(summary.sources[0].toolName, 'fetch_webpage_text')
  assert.equal(summary.policyVersion, TAINT_POLICY_VERSION)

  const policy = describeTaintPolicy()
  assert.deepEqual(policy.writeDecisions.map(d => d.action).sort(), ['allow', 'allow-with-warning', 'block', 'propose'])
  assert.match(policy.note, /MCP/)
})

test('接线：toolCtx 新建污染状态，registry 在 handler 前后接入', () => {
  const indexSrc = read('src-electron/agent/index.js')
  assert.match(indexSrc, /createTurnTaint\(\)/, 'toolCtx 应新建 turn 污染状态')

  const registry = read('src-electron/agent/tools/registry.js')
  assert.match(registry, /evaluateWriteUnderTaint\(/, 'handler 前应有写操作污染决策')
  assert.match(registry, /markExternalRead\(ctx\.turnTaint/, '外部读成功后应标记污染')
  assert.match(registry, /taintDecision\.action === 'block' \|\| taintDecision\.action === 'propose'/, '污染写应阻断或降级')
  assert.match(registry, /privacy\.scope === PRIVACY_SCOPES\.EXTERNAL && privacy\.operation === 'read'/, '仅外部读标记污染')
  // 标记必须发生在 handler 成功之后，失败 / 被拦截的外呼不得污染
  assert.match(registry, /status === 'success' && privacy\.scope === PRIVACY_SCOPES\.EXTERNAL/, '标记须以成功执行为前提')
})
