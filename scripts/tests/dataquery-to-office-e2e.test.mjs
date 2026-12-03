/**
 * 问数 → Office 端到端验收（确定性部分）
 *
 * 真实链路：agent 的 db_query 用 formatResultTable 输出 Markdown 表格 → 模型回答里带表格
 * → OhinoConversation 的同步按钮用 extractChatOfficePayload 抽取 → syncChatToOffice 写 xlsx
 * → sheets renderer 的 __genofficeControl({cmd:'context'}) 读表头/样本 → AI 动态推荐。
 *
 * 这里用「真实格式的问数回答」（与 formatResultTable 输出一致）覆盖除真机 DB 外的全链路，
 * 确保表格内容、中文列名、口径说明在每一环都不丢失。真机 DB 查询此前已单独验收。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import XLSX from 'xlsx'
import { formatResultTable } from '../../src-electron/dataquery/format.js'
import { extractChatOfficePayload } from '../../src/utils/chatToOffice.js'
import { buildChatWorkbook } from '../../src-electron/office/chat-office-format.js'

// 模拟一次真实问数结果（中文列名 / 派工率，与检查业务口径一致）
const QUERY_RESULT = {
  columns: ['供电单位', '计划类型', '计划户数', '已派工户数', '派工率'],
  rows: [
    ['佛山供电局', '周期检查', 214, 18, '8.41%'],
    ['广州供电局', '专项检查', 88, 40, '45.45%'],
    ['东莞供电局', '周期检查', 132, 12, '9.09%'],
  ],
  durationMs: 820,
  truncated: false,
  warnings: [],
}

test('端到端：问数结果表格 → 抽取 → xlsx → 读回，中文列名与数值零丢失', () => {
  const tableText = formatResultTable(QUERY_RESULT).text
  const answer = `## 2026 年 11 月派工率对比\n\n${tableText}\n\n口径：派工率以计划明细总数为分母，已派工以 wo_no 非空判定。confidence：高。`

  const payload = extractChatOfficePayload(answer)
  assert.equal(payload.kind, 'sheet', '带表格的问数回答应识别为 sheet')
  assert.equal(payload.tables.length, 1)
  assert.deepEqual(payload.tables[0].columns.map((c) => c.title), QUERY_RESULT.columns, '中文列名应完整保留')
  assert.equal(payload.tables[0].rows.length, 3)

  const buffer = buildChatWorkbook(payload.tables)
  const wb = XLSX.read(buffer, { type: 'buffer' })
  assert.ok(wb.SheetNames.length >= 1)
  const sheet = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1 })
  assert.deepEqual(sheet[0], QUERY_RESULT.columns, 'xlsx 表头应与问数结果一致')
  // 数字列应从 Markdown 文本恢复为 number，带 % 的比率保持文本（避免后续求和/排序失效）
  assert.deepEqual(sheet[1], ['佛山供电局', '周期检查', 214, 18, '8.41%'], '数字列应为数值型')
  assert.deepEqual(sheet[3], ['东莞供电局', '周期检查', 132, 12, '9.09%'])
})

test('端到端：写入的 xlsx 表头能被 sheets context 采集为推荐输入', () => {
  const buffer = buildChatWorkbook([{
    title: '派工率对比',
    columns: QUERY_RESULT.columns.map((title) => ({ key: title, title })),
    rows: QUERY_RESULT.rows.map((row) => Object.fromEntries(QUERY_RESULT.columns.map((c, i) => [c, row[i]]))),
  }])
  const wb = XLSX.read(buffer, { type: 'buffer' })
  const sheet = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1 })

  // 复刻 patch-sheets-context.mjs 的采样逻辑：getValues() 的前 8 行 × 12 列
  const values = sheet.slice(0, 8).map((row) => row.slice(0, 12).map((cell) => (cell === undefined ? '' : String(cell))))
  const header = (values[0] || []).join(' | ')
  const sample = values.slice(1, 6).map((r) => r.join(' | ')).join('\n')

  assert.ok(header.includes('供电单位') && header.includes('派工率'), '表头应含真实业务列名，供模型生成针对性推荐')
  assert.ok(sample.includes('佛山供电局') && sample.includes('8.41%'), '样本行应含真实数值')
  // 证明推荐 prompt 能据此生成贴合内容的建议（而非泛泛套话）
  assert.ok(header.split(' | ').length === 5, '5 列应全部采集')
})

test('端到端：截断与告警随问数结果保留，同步时不丢失口径提示', () => {
  const truncated = { ...QUERY_RESULT, truncated: true, warnings: [{ type: 'large_detail', message: '结果行数较多' }] }
  const text = formatResultTable(truncated).text
  assert.ok(text.includes('截断'), '格式化文本应标注截断')
  const payload = extractChatOfficePayload(`## 核查结果\n${text}`)
  assert.equal(payload.kind, 'sheet')
  assert.ok(payload.markdown.includes('截断'), '同步载荷的 markdown 应保留截断提示，避免误用完整结论')
})
