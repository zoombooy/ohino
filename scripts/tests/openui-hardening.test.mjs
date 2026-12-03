import test from 'node:test'
import assert from 'node:assert/strict'
import { createParser } from '@openuidev/lang-core'
import {
  looksLikeOpenUi,
  normalizeOpenUiContent,
  validateOpenUiContent,
  isRenderableOpenUi,
  repairOpenUiContent,
  stripOpenUiPreamble,
  countOpenUiComponentCalls,
  MAX_OPENUI_COMPONENT_CALLS
} from '../../src/ai/openUiContent.js'
import {
  normalizeUiMode,
  detectStructuredIntent,
  resolveUiMode,
  shouldInjectGenerativeUiPrompt,
  isLongFormExcluded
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

test('真实客户端失败样本：同行中文前缀 + billid 笔误可被识别并修复', () => {
  // 逐字复刻 deepseek-flash 在真实客户端的输出，上一轮 E2E 恰好没抽到这个变体而假阳性通过。
  const raw = [
    '我先查一下工作台里配置了哪些系统。root = Stack([h, s, t, c, a])',
    'h = Heading("最近一周待报工日", "h2")',
    's = StatCard("待报工天数", "4 天", "查询窗口 2026-12-01 ~ 2026-12-08")',
    't = DataTable("明细", [{ key: "date", title: "日期" }, { key: "billid", title: "单据 ID" }, { key: "status", title: "状态" }], [{ date: "2026-12-03", billid: "16004794", status: "未报工 / 可报工" }])',
    'c = Callout("提交前需要你确认", "以下按钮只生成待审批动作，不会写入第三方系统。", "warning")',
    'a = ActionList("下一步", [{ label: "生成这 4 天的报工审批", prompt: "生成审批", intent: "submit_report", connectorId: "sys1", records: [{ billid: "16004794", date: "2026-12-03", hours: "8", content: "日常开发" }] }])'
  ].join('\n')

  // 识别层必须放行（前缀与 root 同行），否则源码裸奔。
  assert.equal(looksLikeOpenUi(raw), true)
  // 严格校验仍判非法，不掩盖模型问题。
  assert.equal(validateOpenUiContent(raw).ok, false)
  assert.equal(validateOpenUiContent(raw).reason, 'errors')

  // 剥离工具只砍掉前缀，保留 root 及后续变量定义。
  const stripped = stripOpenUiPreamble(raw)
  assert.ok(stripped.startsWith('root = Stack('), stripped.slice(0, 40))
  assert.ok(!stripped.includes('我先查一下'))
  assert.ok(stripped.includes('h = Heading('))

  // 渲染前修复必须成功，且修复结果能被官方 parser 接受。
  const repaired = repairOpenUiContent(raw)
  assert.equal(repaired.ok, true, JSON.stringify(repaired))
  assert.equal(repaired.repaired, true)
  assert.equal(validateOpenUiContent(repaired.content).ok, true)
  assert.ok(repaired.content.includes('billId:'))
  assert.ok(!repaired.content.includes('我先查一下'))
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
  // force 模式也不能把原理解释硬塞进 UI 协议（实测会生成 248 个变量）
  assert.equal(isLongFormExcluded('解释一下为什么 HTTPS 比 HTTP 更安全，说清楚原理'), true)
  assert.equal(isLongFormExcluded('你好'), false)
  assert.equal(isLongFormExcluded('把三种方案的优缺点做成对比表格，并解释差异'), false)
  assert.equal(resolveUiMode('force', '解释一下为什么 HTTPS 更安全，说清楚原理').enabled, false)
  assert.equal(resolveUiMode('force', '解释一下为什么 HTTPS 更安全，说清楚原理').reason, 'force-guard:long-form')
  assert.equal(resolveUiMode('force', '你好').enabled, true)
  assert.equal(resolveUiMode('auto', '解释一下为什么 HTTPS 更安全，说清楚原理').enabled, false)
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

test('提示词包含语法约束、报工模板与长文逃生舱', () => {
  assert.match(OPENUI_SYSTEM_PROMPT, /禁止命名参数|只用位置参数/)
  assert.match(OPENUI_SYSTEM_PROMPT, /intent="submit_report"/)
  assert.match(OPENUI_SYSTEM_PROMPT, /不得编造|不要输出提交动作/)
  // 逃生舱必须排在输出协议之前，避免「必须只输出 OpenUI Lang」压过降级规则
  assert.ok(OPENUI_SYSTEM_PROMPT.indexOf('最高优先级') < OPENUI_SYSTEM_PROMPT.indexOf('本次回答的输出协议'))
  assert.match(OPENUI_SYSTEM_PROMPT, /直接用中文正常回答/)
  assert.match(OPENUI_SYSTEM_PROMPT, /最多 6 个区块/)
  // 前缀禁令与字段名大小写必须写进提示词，减少模型再犯
  assert.match(OPENUI_SYSTEM_PROMPT, /绝对禁止在 root 前输出任何文字/)
  assert.match(OPENUI_SYSTEM_PROMPT, /billId.*billid/)
  // 富组件与浏览器端交互语法必须写进提示词
  assert.match(OPENUI_SYSTEM_PROMPT, /ProgressBar/)
  assert.match(OPENUI_SYSTEM_PROMPT, /Chart\(/)
  assert.match(OPENUI_SYSTEM_PROMPT, /FilterChips/)
  assert.match(OPENUI_SYSTEM_PROMPT, /@Filter/)
  assert.match(OPENUI_SYSTEM_PROMPT, /@Sort/)
  assert.match(OPENUI_SYSTEM_PROMPT, /不支持界面点击写回/)
  // 安全底线：禁止 Query/Mutation，不能让模型绕过审批直连工具
  assert.match(OPENUI_SYSTEM_PROMPT, /禁止输出 Query/)
  assert.ok(!/^## Query —/m.test(OPENUI_SYSTEM_PROMPT), '提示词不应包含官方 Query 章节')
})

test('保守括号修复能救回 ActionList 少一个右方括号的真实样本', () => {
  const unclosed = [
    'root = Stack([h, a])',
    'h = Heading("最近一周待报工", "h2")',
    'a = ActionList("下一步", [{ label: "生成报工审批", prompt: "生成审批", intent: "submit_report", connectorId: "sys1", records: [{ billId: "16027174", date: "2026-12-07", hours: "8", content: "日常开发" }] })'
  ].join('\n')
  // 严格校验仍判非法（不掩盖模型问题），但渲染前可安全修复
  assert.equal(validateOpenUiContent(unclosed).ok, false)
  const repaired = repairOpenUiContent(unclosed)
  assert.equal(repaired.ok, true, JSON.stringify(repaired))
  assert.equal(repaired.repaired, true)
  assert.equal(repaired.reason, 'incomplete')
  assert.match(repaired.content, /\}\]\)/m)
  assert.equal(validateOpenUiContent(repaired.content).ok, true)
})

test('修复器不会误修其他类型的非法输出', () => {
  const cases = {
    unknownComponent: 'root = Stack([Foo("x")])',
    wrongRoot: 'root = DataTable("x", [], [])',
    namedParams: 'root = Stack([t])\nt = DataTable(title="明细", columns=[], rows=[])',
    plainMarkdown: '这是一段普通回答'
  }
  for (const [name, text] of Object.entries(cases)) {
    const r = repairOpenUiContent(text)
    assert.equal(r.ok, false, `${name} 不应被修复成可渲染: ${JSON.stringify(r)}`)
    assert.equal(r.repaired, false, name)
  }
  // 字符串里的括号不应被当成语法括号，合法内容保持原样
  const withBrackets = 'root = Stack([TextContent("请用 (A) 方案，或 [B] 方案")])'
  const r2 = repairOpenUiContent(withBrackets)
  assert.equal(r2.ok, true, JSON.stringify(r2))
  assert.equal(r2.repaired, false)
  // 合法内容原样返回，不触发修复
  const ok = repairOpenUiContent(VALID)
  assert.equal(ok.ok, true)
  assert.equal(ok.repaired, false)
  assert.equal(ok.content, VALID)
})

test('OpenUI 渲染组件必须声明运行时 props（Renderer 以 { props, renderNode } 传参）', async () => {
  const fs = await import('node:fs')
  const src = fs.readFileSync(new URL('../../src/ai/openui-library.js', import.meta.url), 'utf8')
  const componentCount = src.split('component: {').length - 1
  const declaredCount = src.split("props: ['props', 'renderNode']").length - 1
  assert.equal(componentCount, 14, '应有 14 个渲染组件')
  assert.equal(declaredCount, componentCount, '每个组件都要声明运行时 props，否则 setup 拿不到 props、整块渲染为空')
})

test('病态长输出（248 个组件）被数量上限拦下', () => {
  const rows = Array.from({ length: 60 }, (_, i) => `t${i} = TextContent("第 ${i} 段说明")`).join('\n')
  const bloated = `root = Stack([${Array.from({ length: 60 }, (_, i) => `t${i}`).join(', ')}])\n${rows}`
  assert.ok(countOpenUiComponentCalls(bloated) > MAX_OPENUI_COMPONENT_CALLS)
  assert.equal(validateOpenUiContent(bloated).reason, 'too-many-components')
  const r = repairOpenUiContent(bloated)
  assert.equal(r.ok, false)
  assert.equal(r.repaired, false)
})
