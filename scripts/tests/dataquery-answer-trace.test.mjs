import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8')

const EVIDENCE = {
  v: 1,
  question: '各用户命中计划数',
  tables: ['yxyth_yj.t_check_plan', 'yxyth_yj.t_dispatch'],
  terms: ['命中数 = 状态为命中的计划条数'],
  examples: ['按用户统计命中计划数'],
  sql: 'SELECT user_id, COUNT(*) FROM t_check_plan GROUP BY user_id',
  warnings: [],
  semantic: true,
  rowCount: 3,
  truncated: false
}
const wrap = (evidence) => `结果表格\n\n请核对口径。\n<!--OHINO_TRACE:${JSON.stringify(evidence)}-->`

test('queryTrace 纯函数：提取并剥离证据标记', async () => {
  const { extractQueryTrace, hasTraceEvidence, normalizeTrace } = await import(
    pathToFileURL(path.join(root, 'src/utils/queryTrace.js')).href
  )
  const out = wrap(EVIDENCE)
  const { text, trace } = extractQueryTrace(out)
  assert.ok(!text.includes('OHINO_TRACE'), '展示文本应剥离证据标记')
  assert.ok(text.includes('结果表格'), '展示文本应保留正文')
  assert.deepEqual(trace, EVIDENCE, '应解析出完整证据')
  assert.equal(hasTraceEvidence(trace), true)
  const norm = normalizeTrace(trace)
  assert.deepEqual(norm.tables, EVIDENCE.tables)
  assert.equal(norm.sql, EVIDENCE.sql)
})

test('queryTrace 纯函数：无标记 / 坏 JSON 安全降级', async () => {
  const { extractQueryTrace, hasTraceEvidence, normalizeTrace } = await import(
    pathToFileURL(path.join(root, 'src/utils/queryTrace.js')).href
  )
  assert.deepEqual(extractQueryTrace('普通工具输出'), { text: '普通工具输出', trace: null })
  assert.deepEqual(extractQueryTrace('坏标记 <!--OHINO_TRACE:{bad}-->'), {
    text: '坏标记 ', trace: null
  })
  assert.equal(hasTraceEvidence(null), false)
  assert.equal(hasTraceEvidence({ v: 1, tables: [], terms: [], examples: [], sql: '' }), false)
  assert.deepEqual(normalizeTrace(null).tables, [])
})

test('queryTrace 纯函数：去重、限长与对象字段兜底', async () => {
  const { normalizeTrace } = await import(
    pathToFileURL(path.join(root, 'src/utils/queryTrace.js')).href
  )
  const norm = normalizeTrace({
    tables: ['a', 'a', { table: 'b' }, '', null],
    terms: [{ name: '口径甲' }, '口径甲', '口径乙'],
    examples: ['x'.repeat(300)],
    warnings: ['w1']
  })
  assert.deepEqual(norm.tables, ['a', 'b'])
  assert.deepEqual(norm.terms, ['口径甲', '口径乙'])
  assert.equal(norm.examples[0].endsWith('…'), true, '过长文本应截断')
})

test('主进程：formatTraceMark 生成证据标记且无证据时为空', async () => {
  const mod = await import(
    pathToFileURL(path.join(root, 'src-electron/agent/tools/builtin/dataQueryOps.js')).href
  )
  assert.equal(typeof mod.formatTraceMark, 'function')
  const ctx = { threadId: 't-trace-test' }
  const mark = mod.formatTraceMark({
    ctx,
    sql: 'SELECT 1 FROM t',
    result: { rows: [{ a: 1 }], truncated: false, warnings: ['w'] }
  })
  assert.ok(mark.includes('<!--OHINO_TRACE:'), '应输出证据标记')
  const json = mark.trim().slice('<!--OHINO_TRACE:'.length, -'-->'.length)
  const parsed = JSON.parse(json)
  assert.equal(parsed.v, 1)
  assert.equal(parsed.sql, 'SELECT 1 FROM t')
  assert.deepEqual(parsed.warnings, ['w'])
  assert.equal(parsed.rowCount, 1)

  const empty = mod.formatTraceMark({ ctx: { threadId: 't-empty' }, sql: '', result: {} })
  assert.equal(empty, '', '无证据时应返回空串，不污染输出')
})

test('主进程：两个查询工具都附加了溯源标记', () => {
  const src = read('src-electron/agent/tools/builtin/dataQueryOps.js')
  const occurrences = src.split('formatTraceMark({ ctx, sql: args.sql, result })').length - 1
  assert.ok(occurrences >= 2, 'db_query 与 db_query_large 都应附加证据标记')
})

test('前端：ToolCallSection 接入证据链解析与渲染', () => {
  const comp = read('src/components/chat/ToolCallSection.vue')
  assert.ok(comp.includes('extractQueryTrace'), '应引入证据解析工具')
  assert.ok(comp.includes('queryTrace'), '应有证据链计算属性')
  assert.ok(comp.includes('trace-toggle'), '应有可折叠的证据链入口')
  assert.ok(comp.includes("dataquery.trace.title"), '标题应走 i18n')
  assert.ok(comp.includes('v-if="queryTrace"'), '仅在有证据时展示')
})

test('i18n：中英文均有溯源文案', () => {
  for (const p of ['src/i18n/locales/zh-CN/dataquery.json', 'src/i18n/locales/en-US/dataquery.json']) {
    const d = JSON.parse(read(p))
    assert.ok(d.trace, `${p} 应有 trace 段`)
    for (const key of ['title', 'tables', 'terms', 'examples', 'warnings', 'sql']) {
      assert.ok(d.trace[key], `${p} 缺少 trace.${key}`)
    }
  }
})
