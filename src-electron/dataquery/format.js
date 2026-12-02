/**
 * 查询结果的文本格式化
 * =====================
 * 查询结果要进入模型上下文，必须限列、限单元格长度、限总长度：
 * 一张 80 列的宽表、一个 longtext 字段就足以把上下文撑爆。
 * 纯函数，不依赖 db / Electron。
 */

const DEFAULTS = { maxCellChars: 200, maxColumns: 30, maxChars: 12000 }

function clipCell(value, maxCellChars) {
  if (value === null || value === undefined) return ''
  let text = typeof value === 'object' ? JSON.stringify(value) : String(value)
  // Markdown 表格无法容纳换行与竖线
  text = text.replace(/\r?\n/g, ' ').replace(/\|/g, '\\|')
  return text.length > maxCellChars ? `${text.slice(0, maxCellChars)}…` : text
}

/**
 * 把结果集格式化成 Markdown 表格，并在头部说明行数、截断情况。
 * @param {{ columns: string[], rows: Array<Array>, truncated?: boolean, durationMs?: number }} result
 * @param {{ maxCellChars?: number, maxColumns?: number, maxChars?: number }} [options]
 * @returns {{ text: string, shownRows: number, shownColumns: number, truncatedOutput: boolean }}
 */
export function formatResultTable(result = {}, options = {}) {
  const { maxCellChars, maxColumns, maxChars } = { ...DEFAULTS, ...options }
  const columns = (result.columns || []).map(String)
  const rows = result.rows || []
  const shownColumns = columns.slice(0, maxColumns)

  const header = [
    `共 ${rows.length} 行 × ${columns.length} 列${result.truncated ? '（结果已截断，只返回前一部分行）' : ''}` +
    (columns.length > maxColumns ? `，仅显示前 ${maxColumns} 列` : '') +
    (Number.isFinite(result.durationMs) ? `，耗时 ${result.durationMs} ms` : '')
  ]
  if (!rows.length) return { text: `${header[0]}\n（查询成功，但没有返回任何行）`, shownRows: 0, shownColumns: shownColumns.length, truncatedOutput: false }

  const line = cells => `| ${cells.join(' | ')} |`
  const lines = [
    ...header,
    line(shownColumns.map(name => clipCell(name, maxCellChars))),
    line(shownColumns.map(() => '---'))
  ]
  let length = lines.join('\n').length
  let shownRows = 0
  let truncatedOutput = false
  for (const row of rows) {
    const next = line(shownColumns.map((_column, index) => clipCell(row[index], maxCellChars)))
    if (length + next.length + 1 > maxChars) {
      truncatedOutput = true
      break
    }
    lines.push(next)
    length += next.length + 1
    shownRows += 1
  }
  if (truncatedOutput) {
    lines.push(`（输出过长，仅显示前 ${shownRows} 行；需要完整数据请缩小查询范围，或把结果保存成文件后用 python 分析）`)
  }
  return { text: lines.join('\n'), shownRows, shownColumns: shownColumns.length, truncatedOutput }
}

/** CSV（带 BOM，Excel 可直接打开）与 JSON 两种导出格式 */
export function serializeRows(rows, columns, format) {
  const names = (columns || []).map(String)
  const cell = value => {
    if (value === null || value === undefined) return ''
    if (typeof value === 'object') return JSON.stringify(value)
    return String(value)
  }
  if (format === 'json') return JSON.stringify((rows || []).map(row => Object.fromEntries(names.map((name, index) => [name, row[index] ?? null]))), null, 2)
  const quote = value => {
    const text = cell(value)
    return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
  }
  const body = (rows || []).map(row => row.map(quote).join(','))
  return `\uFEFF${[names.map(quote).join(','), ...body].join('\r\n')}`
}
