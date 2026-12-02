import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { apply, name, inject } from '../../plugins/o-hino-dataquery/index.js'
import {
  normalizeConfig, shouldTryInjection, hasQueryContext, buildInjectedMessage,
  INJECTION_SOURCE_KIND, DEFAULT_TOOL_NAME
} from '../../src-electron/harness/dataQueryBridge.js'
import { parseSkillMetadata, isBuiltinSkill } from '../../src-electron/agent/skills.js'

function createHarness({ toolText, toolError = null } = {}) {
  const listeners = {}
  const injected = []
  const calls = []
  const agent = { id: 'session-1', inject(message) { injected.push(message) } }
  const ctx = {
    on(eventName, listener) {
      (listeners[eventName] ||= []).push(listener)
    },
    agents: { get: () => agent, currentInitiator: () => agent },
    tools: {
      get: toolName => ({ name: toolName }),
      execute: async (input) => {
        calls.push(input)
        if (toolError) throw toolError
        return { results: [{ result: { isError: false, content: [{ type: 'text', text: toolText }] } }] }
      }
    },
    logger: { warn() {} }
  }
  // 同步派发，避免 await 把检索 promise 的 then 提前冲洗掉
  const fire = (eventName, ...args) => (listeners[eventName] || []).map(fn => fn(...args))
  return { ctx, fire, injected, calls, agent, listeners }
}

function userEvent(seq, text) {
  return {
    type: 'agent/inbox/spliced',
    seq,
    time: Date.now(),
    data: {
      target: 'next-turn',
      inserted: [{ role: 'user', content: [{ type: 'text', text }], source: { kind: 'user' } }]
    }
  }
}

const claimed = text => ({ role: 'user', content: [{ type: 'text', text }], source: { kind: 'user' } })

const CONTEXT = '【智能问数上下文】用户问题：销售订单\n\n可能相关的表（按相关度排序）：\n- sales.orders（订单）'

test('问数注入插件：导出符合插件契约，配置归一化', () => {
  assert.equal(name, 'o-hino-dataquery')
  assert.deepEqual(inject, ['agents', 'tools'])

  assert.deepEqual(normalizeConfig(), { toolName: DEFAULT_TOOL_NAME, preStepTimeoutMs: 800, maxQueryChars: 500 })
  assert.deepEqual(normalizeConfig({ toolName: 'x', preStepTimeoutMs: 0, maxQueryChars: -3, extra: 1 }), { toolName: 'x', preStepTimeoutMs: 800, maxQueryChars: 500 })
  assert.deepEqual(normalizeConfig(null), normalizeConfig())

  assert.equal(shouldTryInjection('销售订单'), true)
  assert.equal(shouldTryInjection(' 好 '), false, '太短的输入不值得检索')
  assert.equal(shouldTryInjection(''), false)
  assert.equal(shouldTryInjection(null), false)

  assert.equal(hasQueryContext(CONTEXT), true)
  assert.equal(hasQueryContext('未检索到相关的表、口径或示例。'), false)
  assert.equal(hasQueryContext('问数上下文检索失败: x'), false)
  assert.equal(hasQueryContext(''), false)
  assert.equal(hasQueryContext(null), false)

  const viaFactory = buildInjectedMessage('abc', input => ({ ...input, id: 'from-factory' }))
  assert.equal(viaFactory.id, 'from-factory')
  assert.equal(viaFactory.source.kind, INJECTION_SOURCE_KIND)
  assert.equal(viaFactory.content[0].text, 'abc')
  const fallback = buildInjectedMessage('abc')
  assert.equal(fallback.role, 'user')
  assert.equal(fallback.source.kind, 'o-hino-dataquery', '退化路径同样要标明来源，避免再次触发检索')
  assert.ok(fallback.id)
})

test('用户输入触发检索，pre-step 未消费时走 agent.inject()', async () => {
  const { ctx, fire, injected, calls } = createHarness({ toolText: CONTEXT })
  apply(ctx, {})

  fire('session/event', { id: 'session-1' }, userEvent(1, '上个月的销售订单'))
  await new Promise(resolve => setTimeout(resolve, 20))

  assert.equal(calls.length, 1)
  assert.equal(calls[0].calls[0].name, DEFAULT_TOOL_NAME)
  assert.equal(JSON.parse(calls[0].calls[0].arguments).query, '上个月的销售订单')
  assert.equal(injected.length, 1)
  assert.equal(injected[0].role, 'user')
  assert.equal(injected[0].source.kind, 'o-hino-dataquery')
  assert.ok(injected[0].content[0].text.includes('sales.orders'))
})

test('pre-step 消费检索结果后同轮并入，不再 inject', async () => {
  const { ctx, fire, injected } = createHarness({ toolText: CONTEXT })
  apply(ctx, {})

  fire('session/event', { id: 'session-1' }, userEvent(2, '销售订单'))
  const own = claimed('销售订单')
  let nextCalled = 0
  const decision = await Promise.all(fire('agent/pre-step', { messages: [own], turn: 1, step: 1 }, async () => {
    nextCalled += 1
    return { kind: 'enter', messages: [own] }
  }))

  assert.equal(nextCalled, 1, 'waterfall 必须调用 next()，否则后续监听器不会执行')
  assert.equal(decision[0].kind, 'enter')
  assert.equal(decision[0].messages.length, 2)
  assert.ok(decision[0].messages[1].content[0].text.includes('sales.orders'))
  assert.equal(decision[0].messages[1].source.kind, 'o-hino-dataquery')

  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(injected.length, 0, 'pre-step 已消费，不应再走 agent.inject()')
})

test('pre-step 优先使用 payload.agent；没有上下文或检索失败时原样放行', async () => {
  // 模拟真实 DSH：currentInitiator() 不可用，agent 由 payload 直接提供
  const harness = createHarness({ toolText: CONTEXT })
  harness.ctx.agents.currentInitiator = () => undefined
  apply(harness.ctx, {})
  harness.fire('session/event', { id: 'session-1' }, userEvent(3, '销售订单'))
  const own = claimed('销售订单')
  const decision = await Promise.all(harness.fire('agent/pre-step', { agent: { id: 'session-1' }, messages: [own] }, async () => ({ kind: 'enter', messages: [own] })))
  assert.equal(decision[0].messages.length, 2, 'payload.agent 应让同轮合并生效')

  // 宿主工具没有命中强字段：不注入，决策原样返回
  const empty = createHarness({ toolText: '未检索到相关的表、口径或示例。' })
  apply(empty.ctx, {})
  empty.fire('session/event', { id: 'session-1' }, userEvent(4, '写一首诗'))
  const untouched = await Promise.all(empty.fire('agent/pre-step', { messages: [own] }, async () => ({ kind: 'enter', messages: [own] })))
  assert.equal(untouched[0].messages.length, 1)
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(empty.injected.length, 0)

  // 检索工具抛错：记录日志、不注入、不打断对话
  const failing = createHarness({ toolError: new Error('db locked') })
  const warnings = []
  failing.ctx.logger.warn = message => warnings.push(message)
  apply(failing.ctx, {})
  failing.fire('session/event', { id: 'session-1' }, userEvent(5, '销售订单'))
  const resilient = await Promise.all(failing.fire('agent/pre-step', { messages: [own] }, async () => ({ kind: 'enter', messages: [own] })))
  assert.equal(resilient[0].messages.length, 1)
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(failing.injected.length, 0)
  assert.ok(warnings.some(message => message.includes('db locked')))

  // 太短的输入不检索
  const quiet = createHarness({ toolText: CONTEXT })
  apply(quiet.ctx, {})
  quiet.fire('session/event', { id: 'session-1' }, userEvent(6, '好'))
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(quiet.calls.length, 0)

  // next() 抛错时原样抛出，并清掉这条待处理记录
  const broken = createHarness({ toolText: CONTEXT })
  apply(broken.ctx, {})
  broken.fire('session/event', { id: 'session-1' }, userEvent(7, '销售订单'))
  await assert.rejects(Promise.all(broken.fire('agent/pre-step', { messages: [own] }, async () => { throw new Error('boom') })), /boom/)
})

test('内置技能 data-query：能被正确解析，并受内置保护', () => {
  const content = fs.readFileSync('public/skills/data-query/SKILL.md', 'utf8')
  const metadata = parseSkillMetadata(content, 'SKILL.md')
  assert.equal(metadata.name, 'data-query')
  assert.ok(metadata.description.includes('查数'), '描述要能让模型判断何时使用')
  assert.ok(metadata.description.length < 600, `描述过长会占用每次对话的系统提示词: ${metadata.description.length}`)
  assert.equal(isBuiltinSkill('data-query'), true)
  // 技能里引用的工具名引导模型调用，步骤里必须把完整的问数工具链都提到
  for (const toolName of ['db_list_datasources', 'db_search_metadata', 'db_get_table_detail', 'db_lookup_terms', 'db_find_examples', 'db_explain_sql', 'db_query', 'db_query_large']) {
    assert.ok(content.includes(`\`${toolName}\``), `技能正文应提到 ${toolName}`)
  }
  assert.ok(content.includes('绝不编造数字'))
  assert.ok(content.includes('saveToFile'))
})
