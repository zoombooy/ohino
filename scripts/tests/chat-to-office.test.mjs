import test from 'node:test'
import assert from 'node:assert/strict'
import XLSX from 'xlsx'
import AdmZip from 'adm-zip'
import { extractChatOfficePayload, parseMarkdownTables } from '../../src/utils/chatToOffice.js'
import { buildChatWorkbook, buildChatDocx, sanitizeOfficeName } from '../../src-electron/office/chat-office-format.js'

test('从 OpenUI 回答中抽取 DataTable', () => {
  const answer = `root = Stack([
  Heading("检查计划明细", "h2"),
  DataTable("明细", [
    { key: "area", title: "地区" },
    { key: "count", title: "计划数" }
  ], [
    { area: "佛山", count: 214 },
    { area: "广州", count: 88 }
  ])
])`
  const payload = extractChatOfficePayload(answer)
  assert.equal(payload.kind, 'sheet')
  assert.equal(payload.tables.length, 1)
  assert.deepEqual(payload.tables[0].columns.map(c => c.title), ['地区', '计划数'])
  assert.equal(payload.tables[0].rows[0].area, '佛山')
  assert.ok(payload.markdown.includes('## 检查计划明细'))
  assert.ok(payload.markdown.includes('| 地区 | 计划数 |'))
})

test('OpenUI 表格里的字符串数字同步到 xlsx 后仍是数值型', () => {
  const answer = `root = Stack([
  DataTable("派工汇总", [
    { key: "org", title: "供电单位编码" },
    { key: "total", title: "计划户数" },
    { key: "rate", title: "派工率" }
  ], [
    { org: "030603", total: "124", rate: "0.81%" },
    { org: "0306", total: "72", rate: "13.89%" }
  ])
])`
  const payload = extractChatOfficePayload(answer)
  assert.equal(payload.tables[0].rows[0].total, 124, '纯数字字符串应恢复为 number')
  assert.equal(payload.tables[0].rows[0].org, '030603', '前导零编码必须保持文本')

  const wb = XLSX.read(buildChatWorkbook(payload.tables), { type: 'buffer' })
  const sheet = wb.Sheets[wb.SheetNames[0]]
  assert.equal(sheet.B2.t, 'n', '计划户数单元格应为数值型')
  assert.equal(sheet.B2.v, 124)
  assert.equal(sheet.A2.t, 's', '单位编码应为文本')
  assert.equal(sheet.C2.t, 's', '带 % 的比率应保持文本')
})

test('从 Markdown 回答中抽取表格', () => {
  const answer = `## 派工对比
| 单位 | 已派工 | 未派工 |
| --- | ---: | ---: |
| 佛山 | 18 | 196 |
| 广州 | 40 | 48 |`
  const payload = extractChatOfficePayload(answer)
  assert.equal(payload.kind, 'sheet')
  assert.equal(payload.tables.length, 1)
  assert.equal(payload.tables[0].rows[1].单位, '广州')
  assert.equal(payload.name, '派工对比')
  assert.equal(parseMarkdownTables('普通文本').length, 0)
})

test('无表格的回答生成文档用 Markdown', () => {
  const answer = '## 结论\n本月计划共 302 条，口径见审计详情。'
  const payload = extractChatOfficePayload(answer)
  assert.equal(payload.kind, 'doc')
  assert.equal(payload.tables.length, 0)
  assert.ok(payload.markdown.includes('本月计划共 302 条'))
})

test('表格工作簿可写可读，名称被清理', () => {
  const tables = [
    {
      title: '明细表',
      columns: [{ key: 'area', title: '地区' }, { key: 'cnt', title: '数量' }],
      rows: [{ area: '佛山', cnt: 214 }, { area: '广州', cnt: null }]
    },
    {
      title: '明细表',
      columns: [{ key: 'x', title: 'X' }],
      rows: [{ x: 1 }]
    }
  ]
  const wb = XLSX.read(buildChatWorkbook(tables), { type: 'buffer' })
  assert.equal(wb.SheetNames[0], '明细表')
  assert.equal(wb.SheetNames[1], '明细表 (2)')
  const sheet = XLSX.utils.sheet_to_json(wb.Sheets['明细表'], { header: 1 })
  assert.deepEqual(sheet[0], ['地区', '数量'])
  assert.deepEqual(sheet[2], ['广州', ''])
  assert.equal(sanitizeOfficeName('a/b:c*?'), 'abc')
})

test('无表格回答可生成可打开的 docx', () => {
  const buffer = buildChatDocx('## 结论\n本月计划共 302 条。\n\n| 地区 | 数量 |\n| --- | --- |\n| 佛山 | 214 |')
  assert.equal(buffer.subarray(0, 2).toString(), 'PK')
  const zip = new AdmZip(buffer)
  const names = zip.getEntries().map(entry => entry.entryName)
  assert.ok(names.includes('word/document.xml'))
  assert.ok(names.includes('word/styles.xml'))
  const xml = zip.readAsText('word/document.xml')
  assert.ok(xml.includes('结论'))
  assert.ok(xml.includes('本月计划共 302 条'))
  assert.ok(xml.includes('<w:tbl>'))
  assert.ok(xml.includes('佛山'))
})
