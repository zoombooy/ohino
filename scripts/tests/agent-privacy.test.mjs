import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

import {
  PRIVACY_SCOPES,
  PRIVACY_LABELS,
  PRIVACY_POLICY_VERSION,
  isPrivateHost,
  operationOf,
  classifyToolCall,
  evaluatePrivacy,
  guardToolCall,
  effectiveApproval,
  requiresPrivacyApproval,
  buildPrivacyInterruptNames,
  describePrivacyPolicy
} from '../../src-electron/agent/privacy.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const read = p => readFileSync(path.join(root, p), 'utf8')

const def = (name, extra = {}) => ({ name, meta: { requireApproval: false, ...extra } })

test('三级分级：本地 / 内网 / 外部工具各归其位', () => {
  assert.equal(classifyToolCall(def('calculator')).scope, PRIVACY_SCOPES.LOCAL)
  assert.equal(classifyToolCall(def('query_knowledge_graph')).scope, PRIVACY_SCOPES.LOCAL)
  assert.equal(classifyToolCall(def('db_query')).scope, PRIVACY_SCOPES.INTRANET)
  assert.equal(classifyToolCall(def('get_workbench_tasks')).scope, PRIVACY_SCOPES.INTRANET)
  assert.equal(classifyToolCall(def('requests_get')).scope, PRIVACY_SCOPES.EXTERNAL)
  assert.equal(classifyToolCall(def('fetch_webpage_text')).scope, PRIVACY_SCOPES.EXTERNAL)
  assert.equal(classifyToolCall(def('pip_install')).scope, PRIVACY_SCOPES.EXTERNAL)
  assert.equal(PRIVACY_LABELS[PRIVACY_SCOPES.EXTERNAL], '外部')
  assert.equal(PRIVACY_POLICY_VERSION, '1.0')
})

test('meta.privacyScope 可显式覆盖分级', () => {
  const d = { name: 'custom_tool', meta: { privacyScope: 'external' } }
  assert.equal(classifyToolCall(d).scope, PRIVACY_SCOPES.EXTERNAL)
  assert.equal(classifyToolCall({ name: 'custom_tool', meta: { privacyScope: 'bogus' } }).scope, PRIVACY_SCOPES.LOCAL)
})

test('私网主机识别与公网 URL 动态升级', () => {
  for (const h of ['localhost', '127.0.0.1', '10.1.2.3', '172.20.32.67', '192.168.1.5', '169.254.1.1', 'oa.internal']) {
    assert.equal(isPrivateHost(h), true, `${h} 应判为内网`)
  }
  for (const h of ['github.com', 'api.openai.com', '8.8.8.8', '172.32.0.1']) {
    assert.equal(isPrivateHost(h), false, `${h} 应判为公网`)
  }
  // 内网 URL 不降级；公网 URL 会把本地工具升级为外部级
  assert.equal(classifyToolCall(def('calculator'), { url: 'http://172.20.32.67/api' }).scope, PRIVACY_SCOPES.LOCAL)
  assert.equal(classifyToolCall(def('calculator'), { url: 'https://example.com/data' }).scope, PRIVACY_SCOPES.EXTERNAL)
})

test('读写判定：GET/查询为只读，提交/安装为写', () => {
  assert.equal(operationOf('requests_get'), 'read')
  assert.equal(operationOf('get_note'), 'read')
  assert.equal(operationOf('requests_post'), 'write')
  assert.equal(operationOf('submit_workbench_report'), 'write')
  assert.equal(operationOf('custom', { method: 'DELETE' }), 'write')
})

test('决策：本地与内网放行，外部需确认，无人值守硬阻断', () => {
  assert.deepEqual(
    evaluatePrivacy({ scope: PRIVACY_SCOPES.LOCAL }).decision, 'allow'
  )
  assert.deepEqual(
    evaluatePrivacy({ scope: PRIVACY_SCOPES.INTRANET }).decision, 'allow'
  )
  assert.equal(evaluatePrivacy({ scope: PRIVACY_SCOPES.EXTERNAL, approvalAvailable: true }).decision, 'confirm')
  assert.equal(evaluatePrivacy({ scope: PRIVACY_SCOPES.EXTERNAL, approvalAvailable: true }).allowed, true)
  assert.equal(evaluatePrivacy({ scope: PRIVACY_SCOPES.EXTERNAL, unattended: true }).decision, 'block')
  assert.equal(evaluatePrivacy({ scope: PRIVACY_SCOPES.EXTERNAL, unattended: true }).allowed, false)
  assert.equal(evaluatePrivacy({ scope: PRIVACY_SCOPES.EXTERNAL, approvalAvailable: false }).decision, 'block')
})

test('守卫：公网 GET 正常会话需确认、无人值守被阻断、本地计算放行', () => {
  const normal = guardToolCall(def('requests_get'), { url: 'https://api.github.com/' }, { unattended: false })
  assert.equal(normal.scope, PRIVACY_SCOPES.EXTERNAL)
  assert.equal(normal.decision, 'confirm')
  assert.equal(normal.allowed, true)

  const unattended = guardToolCall(def('requests_get'), { url: 'https://api.github.com/' }, { unattended: true })
  assert.equal(unattended.decision, 'block')
  assert.equal(unattended.allowed, false)
  assert.match(unattended.reason, /无人值守/)

  const local = guardToolCall(def('calculator'), {}, { unattended: true })
  assert.equal(local.decision, 'allow')
  assert.equal(local.allowed, true)
})

test('外部级工具自动提升为需审批，并纳入 interruptOn', () => {
  assert.equal(effectiveApproval(def('requests_get')), true)
  assert.equal(effectiveApproval(def('calculator')), false)
  assert.equal(requiresPrivacyApproval(def('fetch_webpage_text')), true)
  const defs = [
    def('requests_get'), def('calculator'),
    { name: 'requests_post', meta: { requireApproval: true } }
  ]
  assert.deepEqual(buildPrivacyInterruptNames(defs), ['requests_get'])
})

test('策略说明包含完整三级', () => {
  const policy = describePrivacyPolicy()
  assert.equal(policy.version, '1.0')
  assert.deepEqual(policy.scopes.map(s => s.id), ['local', 'intranet', 'external'])
  assert.ok(policy.externalTools.includes('requests_get'))
})

test('registry.js：隐私守卫位于 handler 之前，且阻断时不执行 handler', () => {
  const src = read('src-electron/agent/tools/registry.js')
  const guardAt = src.indexOf('const privacy = guardToolCall(def, handlerArgs, ctx)')
  const handlerAt = src.indexOf('output = await handler(handlerArgs, ctx)')
  assert.ok(guardAt > 0, '必须调用 guardToolCall')
  assert.ok(handlerAt > guardAt, '分级必须早于 handler 执行')
  assert.match(src, /privacy\.decision === 'block'/)
  assert.match(src, /status = 'blocked'/)
  assert.match(src, /agent-tool-privacy-block/)
  assert.match(src, /privacy: \{/)
  assert.match(src, /requireApproval: effectiveApproval\(def\)/)
})

test('registry.js：buildInterruptConfig 纳入隐私外部级工具', () => {
  const src = read('src-electron/agent/tools/registry.js')
  assert.match(src, /effectiveApproval\(def\)/)
  assert.match(src, /buildPrivacyInterruptNames\(definitions\)/)
})

test('ipc.js：工具列表对外暴露 privacyScope', () => {
  const src = read('src-electron/agent/ipc.js')
  assert.match(src, /privacyScope: classifyToolCall\(t, \{\}\)\.scope/)
})

test('index.js：无人值守时 interruptOn 仍为空（由守卫兜底阻断）', () => {
  const src = read('src-electron/agent/index.js')
  assert.match(src, /const interruptOn = unattended \? \{\} : buildInterruptConfig/)
})
