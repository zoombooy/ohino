import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildResumeCommand } from '../../src-electron/agent/humanInTheLoop.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

test('HITL 恢复：单工具审批仍只回传一个 decision', () => {
  const cmd = buildResumeCommand({ type: 'approve' })
  const decisions = cmd.resume?.decisions
  assert.equal(decisions?.length, 1)
  assert.deepEqual(decisions[0], { type: 'approve' })
})

test('HITL 恢复：同一轮多个 hanging tool calls 必须回传等量 decisions', () => {
  const cmd = buildResumeCommand({ type: 'approve' }, 3)
  assert.equal(cmd.resume.decisions.length, 3)
  assert.ok(cmd.resume.decisions.every(d => d.type === 'approve'))
})

test('HITL 恢复：批量拒绝时每个 decision 都带原因', () => {
  const cmd = buildResumeCommand({ type: 'reject', reason: '不允许' }, 2)
  assert.equal(cmd.resume.decisions.length, 2)
  assert.ok(cmd.resume.decisions.every(d => d.type === 'reject' && d.reason === '不允许'))
})

test('Agent IPC 使用 actionRequests 数量构造恢复命令', () => {
  const src = fs.readFileSync(path.join(root, 'src-electron/agent/ipc.js'), 'utf8')
  assert.match(src, /const actionCount = Math\.max\(1, actionRequests\.length\)/)
  assert.match(src, /buildResumeCommand\(decision, actionCount\)/)
  assert.match(src, /buildResumeCommand\(\{[\s\S]*?\}, actionCount\)/)
})
