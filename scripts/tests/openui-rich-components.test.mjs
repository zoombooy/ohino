import test from 'node:test'
import assert from 'node:assert/strict'
import { createParser } from '@openuidev/lang-core'
import { openUiLibrarySpec, openUiPromptSpec } from '../../src/ai/openui-definitions.js'
import { validateOpenUiContent, repairOpenUiContent, countOpenUiComponentCalls } from '../../src/ai/openUiContent.js'
import { normalizeChartData, donutSegments, CHART_COLORS } from '../../src/ai/openui-library.js'

const parse = (text) => createParser(openUiLibrarySpec.schema, 'Stack').parse(text)

test('新组件被纳入白名单且 signature 正确', () => {
  const c = openUiLibrarySpec.components
  assert.match(c.ProgressBar.signature, /value: number/)
  assert.match(c.Chart.signature, /type:/)
  assert.match(c.StatGrid.signature, /cards:/)
  assert.match(c.Timeline.signature, /items:/)
  assert.match(c.KeyValueList.signature, /items:/)
  assert.match(c.BadgeRow.signature, /badges:/)
  assert.match(c.FilterChips.signature, /selected/)
  // 当前 vue-lang 不支持界面写回 $state，不能把 selected 声明成 $binding 误导模型
  assert.ok(!c.FilterChips.signature.includes('$binding'))
})

test('进度条、图表、指标网格样例可被官方解析器接受', () => {
  const samples = {
    progress: 'root = Stack([p])\np = ProgressBar("本月派工率", 85, 100, "目标 90%", "success")',
    chart: 'root = Stack([c])\nc = Chart("各班组派工率", "bar", ["禅城", "南海", "顺德"], [{ name: "派工率", values: [94, 88, 73] }], "%")',
    grid: 'root = Stack([g])\ng = StatGrid([{ label: "计划", value: "1284" }, { label: "已派工", value: "1102" }])',
    timeline: 'root = Stack([t])\nt = Timeline("进度", [{ time: "12-01", title: "派工" }, { time: "12-03", title: "核查" }])',
    kv: 'root = Stack([k])\nk = KeyValueList("结论", [{ label: "口径", value: "按 wo_no 去重", tone: "warning" }])',
    badges: 'root = Stack([b])\nb = BadgeRow("状态", [{ text: "逾期", tone: "warning" }, { text: "正常", tone: "success" }])'
  }
  for (const [name, text] of Object.entries(samples)) {
    const r = parse(text)
    assert.deepEqual(r.meta?.errors || [], [], `${name} 解析错误`)
    assert.deepEqual(r.meta?.unresolved || [], [], `${name} 有未解析引用`)
    assert.equal(validateOpenUiContent(text).ok, true, `${name} 应通过校验`)
  }
})

test('StatGrid 用 plain object 而不是组件引用', () => {
  const plain = 'root = Stack([g])\ng = StatGrid([{ label: "计划", value: "1" }])'
  assert.equal(parse(plain).meta?.errors?.length || 0, 0)
  const compRef = 'root = Stack([g])\nc = StatCard("计划", "1")\ng = StatGrid([c])'
  assert.ok(parse(compRef).meta?.errors?.length > 0, '传组件引用应判为类型不匹配')
})

test('内置函数语法：@Filter/@Sort/@Sum 派生数据可解析', () => {
  const program = [
    'rows = [{ type: "专项检查", n: 3 }, { type: "周期检查", n: 5 }]',
    'view = @Filter(rows, "type", "==", "专项检查")',
    'sorted = @Sort(view, "n", "desc")',
    'total = @Sum(sorted.n)',
    'chips = FilterChips("当前口径", [{ label: "专项检查", value: "专项检查" }], "专项检查")',
    't = DataTable("结果", [{ key: "type", title: "类型" }, { key: "n", title: "数量" }], sorted)',
    's = StatCard("合计", "" + total)',
    'root = Stack([chips, t, s])'
  ].join('\n')
  const result = parse(program)
  assert.deepEqual(result.meta?.errors || [], [])
  assert.deepEqual(result.meta?.unresolved || [], [])
  assert.equal(validateOpenUiContent(program).ok, true)
  assert.equal(repairOpenUiContent(program).ok, true)
})

test('安全：只开 bindings 不开 toolCalls，提示词没有 Query 章节', async () => {
  const { OPENUI_SYSTEM_PROMPT } = await import('../../src/ai/openui-definitions.js')
  assert.equal(openUiPromptSpec.bindings, true)
  assert.equal(openUiPromptSpec.toolCalls, false)
  assert.match(OPENUI_SYSTEM_PROMPT, /禁止输出 Query/)
  assert.ok(!/^## Query —/m.test(OPENUI_SYSTEM_PROMPT), '不应出现官方 Query 工具调用章节')
  assert.ok(!/^## Mutations? —/m.test(OPENUI_SYSTEM_PROMPT), '不应出现官方 Mutation 工具调用章节')
  // 禁止说明里出现关键字是允许的，但不能出现带有工具参数的调用示例
  assert.ok(!OPENUI_SYSTEM_PROMPT.includes('Query("'))
  assert.ok(!OPENUI_SYSTEM_PROMPT.includes('Mutation("'))
})

test('图表数据归一化：截断到 8 类、非法数字归零、系列补齐', () => {
  const r = normalizeChartData(
    ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j'],
    [{ name: 's', values: [1, 2, '3', 'x', null, 6] }]
  )
  assert.equal(r.categories.length, 8)
  assert.deepEqual(r.series[0].values, [1, 2, 3, 0, 0, 6, 0, 0])
  assert.equal(r.series.length, 1)
  assert.ok(CHART_COLORS.length >= 2)
})

test('环形图分段百分比合计 100，空数据不除零', () => {
  const segs = donutSegments([1, 1, 2])
  assert.equal(segs.length, 3)
  assert.ok(Math.abs(segs.reduce((a, s) => a + s.percent, 0) - 100) < 1e-9)
  assert.equal(segs[1].start, segs[0].end)
  assert.deepEqual(donutSegments([0, 0]), [])
  assert.deepEqual(donutSegments([]), [])
})

test('组件计数上限能统计新增组件，防止富组件堆砌绕过护栏', () => {
  const blocks = Array.from({ length: 60 }, (_, i) => `p${i}`)
  const lines = blocks.map((b, i) => `${b} = ProgressBar("进度 ${i}", ${i})`)
  const bloated = `root = Stack([${blocks.join(', ')}])\n${lines.join('\n')}`
  assert.ok(countOpenUiComponentCalls(bloated) > 40)
  assert.equal(validateOpenUiContent(bloated).reason, 'too-many-components')
})
