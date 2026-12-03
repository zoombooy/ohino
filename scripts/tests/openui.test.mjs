import test from 'node:test'
import assert from 'node:assert/strict'
import { createParser } from '@openuidev/lang-core'
import { looksLikeOpenUi, normalizeOpenUiContent } from '../../src/ai/openUiContent.js'
import { OPENUI_SYSTEM_PROMPT, buildGenerativeUiPrompt, openUiLibrarySpec } from '../../src/ai/openui-definitions.js'

test('识别标准 OpenUI Lang 输出', () => {
  const text = 'root = Stack([\n  TextContent("你好")\n])'
  assert.equal(looksLikeOpenUi(text), true)
})

test('识别带代码围栏的 OpenUI Lang 并去掉围栏', () => {
  const text = '```openui\nroot = Stack([\n  StatCard("待办", "5 天")\n])\n```'
  assert.equal(looksLikeOpenUi(text), true)
  assert.match(normalizeOpenUiContent(text), /^root\s*=\s*Stack\(/)
  assert.equal(normalizeOpenUiContent(text).includes('```'), false)
})

test('普通 Markdown 回答不会被误判', () => {
  assert.equal(looksLikeOpenUi('这是一段普通回答，包含 **Markdown** 格式。'), false)
  assert.equal(looksLikeOpenUi('```js\nconst root = 1\n```'), false)
  assert.equal(looksLikeOpenUi(''), false)
})

test('组件库白名单包含渲染器需要的全部组件', () => {
  const names = Object.keys(openUiLibrarySpec.components).sort()
  assert.deepEqual(names, [
    'ActionList', 'BadgeRow', 'Callout', 'Chart', 'DataTable', 'FilterChips',
    'Heading', 'KeyValueList', 'ProgressBar', 'Stack', 'StatCard', 'StatGrid',
    'TextContent', 'Timeline'
  ])
  assert.equal(openUiLibrarySpec.root, 'Stack')
  assert.match(openUiLibrarySpec.components.FilterChips.signature, /selected\?: string/)
})

test('系统提示词包含输出协议与组件签名', () => {
  assert.match(OPENUI_SYSTEM_PROMPT, /root = Stack/)
  assert.match(OPENUI_SYSTEM_PROMPT, /DataTable/)
  assert.match(OPENUI_SYSTEM_PROMPT, /ActionList/)
  assert.match(OPENUI_SYSTEM_PROMPT, /只输出 OpenUI Lang/)
})

test('生成式 UI 开关只在开启时注入提示词', () => {
  assert.equal(buildGenerativeUiPrompt(false), '')
  assert.match(buildGenerativeUiPrompt(true), /OpenUI Lang/)
})

test('典型回答能被官方解析器无错误解析', () => {
  const sample = [
    'root = Stack([heading, stats, table, actions])',
    'heading = Heading("本周待报工", "h2")',
    'stats = StatCard("待报工天数", "5 天", "截止 2026-12-07")',
    'cols = [{ key: "date", title: "日期" }, { key: "status", title: "状态" }]',
    'rows = [{ date: "2026-12-07", status: "待报工" }]',
    'table = DataTable("明细", cols, rows)',
    'actions = ActionList("下一步", [{ label: "查看明细", prompt: "列出这 5 天的报工明细" }])'
  ].join('\n')

  const result = createParser(openUiLibrarySpec.schema, 'Stack').parse(sample)
  assert.deepEqual(result.meta?.errors || [], [])
  assert.deepEqual(result.meta?.unresolved || [], [])
})
