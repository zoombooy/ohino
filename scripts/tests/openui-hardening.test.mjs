import test from 'node:test'
import assert from 'node:assert/strict'
import { createParser } from '@openuidev/lang-core'
import {
  looksLikeOpenUi,
  normalizeOpenUiContent,
  validateOpenUiContent,
  isRenderableOpenUi
} from '../../src/ai/openUiContent.js'
import {
  normalizeUiMode,
  detectStructuredIntent,
  resolveUiMode,
  shouldInjectGenerativeUiPrompt
} from '../../src/ai/openUiIntent.js'
import { sanitizeReportUiAction } from '../../src-electron/report-ui-actions.js'
import { openUiLibrarySpec, OPENUI_SYSTEM_PROMPT } from '../../src/ai/openui-definitions.js'

const VALID = [
  'root = Stack([heading, table])',
  'heading = Heading("待报工明细", "h2")',
  'table = DataTable("明细", [{ key: "date", title: "日期" }], [{ date: "2026-12-07" }])'
].join('\n')

test('合法 OpenUI Lang 通过校验', () => {
  const r = validateOpenUiContent(VALID)
  assert.equal(r.ok, true, JSON.stringify(r))
  assert.equal(isRenderableOpenUi(VALID), true)
})

test('疑似但非法的输出会被识别出来并交给降级', () => {
  const cases = {
    unknown: 'root = Stack([Foo("x")])',
    wrongRoot: 'root = DataTable("x", [], [])',
    truncated: 'root = Stack([Heading("待报工", "h2"',
    empty: '',
    markdown: '这是一段普通回答'
  }
  for (const [name, text] of Object.entries(cases)) {
    const r = validateOpenUiContent(text)
    assert.equal(r.ok, false, `${name} 应判为非法: ${JSON.stringify(r)}`)
  }
  // 错误根组件也属于「疑似 OpenUI」，会进入 OpenUiView 后降级，而不是被当 Markdown 渲染
  assert.equal(looksLikeOpenUi(cases.wrongRoot), true)
  assert.equal(looksLikeOpenUi(cases.truncated), true)
  assert.equal(looksLikeOpenUi(cases.markdown), false)
})

test('模型常见的命名参数写法会被判为非法', () => {
  const named = 'root = Stack([t])\nt = DataTable(title="明细", columns=[{key="date"}], rows=[{date="2026-12-07"}])'
  assert.equal(looksLikeOpenUi(named), true)
  assert.equal(validateOpenUiContent(named).ok, false)
})

test('真实模型出现过的括号不闭合会被判为非法并降级', () => {
  // 实测 Qwen3-14B 输出的 ActionList 少了 options 数组的右括号
  const unclosed = [
    'root = Stack([h, a])',
    'h = Heading("最近一周待报工", "h2")',
    'a = ActionList("下一步", [{ label: "生成报工审批", prompt: "生成审批", intent: "submit_report", connectorId: "sys1", records: [{ billId: "16027174", date: "2026-12-07", hours: "8", content: "日常开发" }] })'
  ].join('\n')
  assert.equal(looksLikeOpenUi(unclosed), true)
  const r = validateOpenUiContent(unclosed)
  assert.equal(r.ok, false)
  assert.equal(r.reason, 'incomplete')
  assert.equal(isRenderableOpenUi(unclosed), false)
})

test('带代码围栏的内容规范化后仍可校验', () => {
  const fenced = '```openui\n' + VALID + '\n```'
  assert.equal(normalizeOpenUiContent(fenced).includes('```'), false)
  assert.equal(validateOpenUiContent(fenced).ok, true)
})

test('意图识别：结构化查询命中，闲聊与长文不命中', () => {
  assert.ok(detectStructuredIntent('列出最近一周未报工的日期，做成表格'))
  assert.ok(detectStructuredIntent('把三种方案做成对比表格'))
  assert.ok(detectStructuredIntent('统计一下待办和已完成数量'))
  assert.equal(detectStructuredIntent('你好'), null)
  assert.equal(detectStructuredIntent('谢谢你！'), null)
  assert.equal(detectStructuredIntent('解释一下为什么 HTTPS 更安全，说清楚原理'), null)
  assert.equal(detectStructuredIntent('帮我写一篇关于缓存的文章'), null)
})

test('三态策略与旧 boolean 兼容', () => {
  assert.equal(normalizeUiMode(true), 'force')
  assert.equal(normalizeUiMode(false), 'auto')
  assert.equal(normalizeUiMode('off'), 'off')
  assert.equal(normalizeUiMode(undefined), 'auto')

  assert.equal(resolveUiMode('auto', '你好').enabled, false)
  assert.equal(resolveUiMode('auto', '列成表格').enabled, true)
  assert.equal(resolveUiMode('auto', '列成表格').reason, 'intent:explicit-ui')
  assert.equal(resolveUiMode('force', '你好').enabled, true)
  assert.equal(resolveUiMode('off', '列成表格').enabled, false)
  assert.equal(shouldInjectGenerativeUiPrompt(true, '你好'), true)
  assert.equal(shouldInjectGenerativeUiPrompt(false, '你好'), false)
})

test('报工动作参数只保留白名单字段并过滤无效日期', () => {
  const r = sanitizeReportUiAction({
    connectorId: 'sys-1',
    records: [
      { billId: '16027174', date: '2026-12-07', hours: '8', content: '日常开发', evil: 'DROP TABLE' },
      { billId: 'x', date: '不是日期', hours: '8' }
    ]
  })
  assert.equal(r.ok, true)
  assert.equal(r.records.length, 1)
  assert.equal(r.records[0].billId, '16027174')
  assert.equal(r.records[0].evil, undefined)
  assert.equal(sanitizeReportUiAction({ records: [{ date: '2026-12-07' }] }).ok, false)
  assert.equal(sanitizeReportUiAction({ connectorId: 'c', records: [] }).ok, false)
  assert.equal(sanitizeReportUiAction({ connectorId: 'c', records: Array(11).fill({ date: '2026-12-07' }) }).ok, false)
  // 未带工时按平台默认 8 小时填充
  assert.equal(sanitizeReportUiAction({ connectorId: 'c', records: [{ date: '2026-12-07' }] }).records[0].hours, '8')
})

test('报工模板样例能被官方解析器接受', () => {
  const sample = [
    'root = Stack([h, s, t, a])',
    'h = Heading("最近一周待报工", "h2")',
    's = StatCard("待报工天数", "5 天", "截止 2026-12-07")',
    't = DataTable("明细", [{ key: "date", title: "日期" }, { key: "billId", title: "单据 ID" }], [{ date: "2026-12-07", billId: "16027174" }])',
    'a = ActionList("下一步", [{ label: "生成报工审批", prompt: "生成这 5 天的报工审批", intent: "submit_report", connectorId: "sys-1", records: [{ billId: "16027174", date: "2026-12-07", hours: "8", content: "日常开发" }] }])'
  ].join('\n')
  const result = createParser(openUiLibrarySpec.schema, 'Stack').parse(sample)
  assert.deepEqual(result.meta?.errors || [], [])
  assert.deepEqual(result.meta?.unresolved || [], [])
  assert.equal(validateOpenUiContent(sample).ok, true)
})

test('提示词包含语法约束与报工模板', () => {
  assert.match(OPENUI_SYSTEM_PROMPT, /禁止命名参数|只用位置参数/)
  assert.match(OPENUI_SYSTEM_PROMPT, /intent="submit_report"/)
  assert.match(OPENUI_SYSTEM_PROMPT, /不得编造|不要输出提交动作/)
})
