/**
 * 把对话回答抽取成可落盘到 Office 工作区的结构。
 * - OpenUI：用官方 parser 读 AST，抽出 DataTable 的 columns/rows。
 * - Markdown：解析标准 | 表格。
 * - 没有表格时整段作为 Markdown 交给 Office CLI 生成 docx。
 */
import { createParser } from '@openuidev/lang-core'
import { openUiLibrarySpec } from '../ai/openui-definitions.js'
import { looksLikeOpenUi, normalizeOpenUiContent, repairOpenUiContent } from '../ai/openUiContent.js'

function cellText(value) {
  if (value === null || value === undefined) return ''
  if (typeof value === 'object') return JSON.stringify(value)
  return String(value).replace(/\|/g, '\\|')
}

/** 深度遍历 OpenUI AST，收集 DataTable 组件 */
function collectDataTables(node, out = []) {
  if (!node || typeof node !== 'object') return out
  if (node.typeName === 'DataTable' && node.props) {
    const columns = Array.isArray(node.props.columns) ? node.props.columns : []
    const rows = Array.isArray(node.props.rows) ? node.props.rows : []
    if (columns.length && rows.length) {
      out.push({
        title: node.props.title || `表格${out.length + 1}`,
        columns: columns.map(col => ({ key: String(col?.key ?? ''), title: String(col?.title ?? col?.key ?? '') })),
        // 模型生成的 OpenUI 单元格也可能是字符串数字；与 Markdown 路径保持一致，
        // 避免同步到 xlsx 后出现「以文本形式存储的数字」而无法求和排序。
        rows: rows.map(row => Object.fromEntries(
          columns.map(col => [String(col?.key ?? ''), coerceCell(row?.[col?.key])])
        ))
      })
    }
  }
  for (const value of Object.values(node.props || {})) {
    if (Array.isArray(value)) value.forEach(item => collectDataTables(item, out))
    else if (value && typeof value === 'object') collectDataTables(value, out)
  }
  return out
}

/** OpenUI 节点转成可读 Markdown，便于生成 docx 时保留文字结论 */
function openUiNodeToMarkdown(node) {
  if (!node || typeof node !== 'object') return ''
  if (node.typeName === 'Heading') {
    const level = node.props?.level === 'h2' ? '##' : '###'
    return `${level} ${cellText(node.props?.text)}`
  }
  if (node.typeName === 'TextContent') return cellText(node.props?.text)
  if (node.typeName === 'StatCard') {
    return `- **${cellText(node.props?.label)}**：${cellText(node.props?.value)}${node.props?.note ? `（${cellText(node.props.note)}）` : ''}`
  }
  if (node.typeName === 'Callout') {
    return `> ${node.props?.title ? `**${cellText(node.props.title)}**：` : ''}${cellText(node.props?.text)}`
  }
  if (node.typeName === 'DataTable') {
    const columns = node.props?.columns || []
    const rows = node.props?.rows || []
    if (!columns.length) return ''
    const lines = [
      node.props?.title ? `**${cellText(node.props.title)}**` : '',
      `| ${columns.map(col => cellText(col?.title || col?.key)).join(' | ')} |`,
      `| ${columns.map(() => '---').join(' | ')} |`,
      ...rows.map(row => `| ${columns.map(col => cellText(row?.[col?.key])).join(' | ')} |`)
    ]
    return lines.filter(Boolean).join('\n')
  }
  const parts = []
  for (const value of Object.values(node.props || {})) {
    if (Array.isArray(value)) parts.push(value.map(openUiNodeToMarkdown).filter(Boolean).join('\n\n'))
    else if (value && typeof value === 'object') parts.push(openUiNodeToMarkdown(value))
  }
  return parts.filter(Boolean).join('\n\n')
}

/** 保守地把纯数字单元格恢复成 number；带单位/前导零/日期的仍按文本处理。
 *  问数结果以 Markdown 表格进入对话，抽取时若全是字符串，同步到 Office 后
 *  数字列无法求和排序；OpenUI AST 抽取本身带类型，不受此影响。 */
function coerceCell(value) {
  const s = String(value ?? '').trim()
  if (/^-?(0|[1-9]\d*)(\.\d+)?$/.test(s)) {
    const n = Number(s)
    if (Number.isFinite(n)) return n
  }
  return value
}

/** 解析 Markdown 里的标准表格 */
export function parseMarkdownTables(text) {
  const lines = String(text || '').split(/\r?\n/)
  const tables = []
  let i = 0
  while (i < lines.length - 1) {
    const header = lines[i].trim()
    const sep = lines[i + 1].trim()
    const isHeader = header.startsWith('|') && header.endsWith('|')
    const isSep = /^\|\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|$/.test(sep)
    if (!isHeader || !isSep) { i += 1; continue }
    const columns = header.slice(1, -1).split('|').map(x => x.trim()).filter(Boolean)
    const rows = []
    i += 2
    while (i < lines.length) {
      const line = lines[i].trim()
      if (!line.startsWith('|') || !line.endsWith('|')) break
      const cells = line.slice(1, -1).split('|').map(x => x.trim())
      const row = {}
      columns.forEach((title, idx) => { row[title] = coerceCell(cells[idx] ?? '') })
      rows.push(row)
      i += 1
    }
    if (columns.length && rows.length) {
      tables.push({
        title: `表格${tables.length + 1}`,
        columns: columns.map(title => ({ key: title, title })),
        rows
      })
    }
  }
  return tables
}

function pickName(text, fallback) {
  const heading = String(text || '').match(/^#{1,3}\s+(.+)$/m)
  const raw = heading?.[1] || String(text || '').split(/\r?\n/).find(x => x.trim()) || fallback
  return raw.replace(/[*`_#[\]()<>]/g, '').trim().slice(0, 40) || fallback
}

/** 抽取对话内容；返回主进程写入所需的精简 payload */
export function extractChatOfficePayload(content) {
  const text = String(content || '').trim()
  const normalized = normalizeOpenUiContent(text)
  const repaired = looksLikeOpenUi(normalized) ? repairOpenUiContent(normalized) : null
  const finalText = repaired?.ok ? repaired.content : normalized
  let tables = []
  let markdown = finalText

  if (looksLikeOpenUi(finalText)) {
    try {
      const parsed = createParser(openUiLibrarySpec.schema, 'Stack').parse(finalText)
      if (parsed?.root && !parsed.meta?.errors?.length && !parsed.meta?.unresolved?.length) {
        tables = collectDataTables(parsed.root)
        markdown = openUiNodeToMarkdown(parsed.root) || finalText
      }
    } catch { /* 解析失败退回 Markdown 文档 */ }
  }
  if (!tables.length) tables = parseMarkdownTables(markdown)

  return {
    name: pickName(markdown, '对话结果'),
    tables,
    markdown,
    kind: tables.length ? 'sheet' : 'doc'
  }
}

/** 一键同步：抽取 → 调用主进程写入并打开编辑器 */
export async function syncChatMessageToOffice(content, { name } = {}) {
  const payload = extractChatOfficePayload(content)
  if (name) payload.name = name
  if (!payload.tables.length && !payload.markdown.trim()) {
    return { success: false, error: '当前回答没有可同步的内容' }
  }
  return window.electronAPI.invoke('office-sync-chat', {
    name: payload.name,
    tables: payload.tables,
    markdown: payload.markdown
  })
}
