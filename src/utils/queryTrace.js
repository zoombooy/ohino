/**
 * 智能问数「数据来源」证据链的编解码工具。
 *
 * 主进程把本轮命中的口径 / 示例 / 表 / SQL 以 HTML 注释形式附在 db_query 输出末尾：
 *   <!--OHINO_TRACE:{...}-->
 * LLM 会忽略 HTML 注释，前端则解析它，在工具结果块里渲染成可折叠的证据链。
 * 因为输出随 tool segment 持久化，历史消息也能还原溯源。
 */

const PREFIX = '<!--OHINO_TRACE:'
const SUFFIX = '-->'

/**
 * 从工具输出里提取溯源证据，并把它从展示文本中剥离。
 * @param {string} output 工具输出文本
 * @returns {{ text: string, trace: object|null }}
 */
export function extractQueryTrace(output) {
  if (typeof output !== 'string' || !output.includes(PREFIX)) {
    return { text: typeof output === 'string' ? output : '', trace: null }
  }
  const start = output.lastIndexOf(PREFIX)
  const end = output.indexOf(SUFFIX, start + PREFIX.length)
  if (start < 0 || end < 0) {
    return { text: output, trace: null }
  }
  let trace = null
  try {
    const parsed = JSON.parse(output.slice(start + PREFIX.length, end))
    if (parsed && typeof parsed === 'object' && parsed.v === 1) trace = parsed
  } catch {
    trace = null
  }
  // 剥离标记（含其前导换行），保留给模型看的可读文本
  let text = output.slice(0, start) + output.slice(end + SUFFIX.length)
  text = text.replace(/\n+$/, '')
  return { text, trace }
}

/**
 * 判断一条证据是否含有可展示的内容。
 * @param {object|null} trace
 * @returns {boolean}
 */
export function hasTraceEvidence(trace) {
  if (!trace || typeof trace !== 'object') return false
  return Boolean(
    (Array.isArray(trace.tables) && trace.tables.length) ||
    (Array.isArray(trace.terms) && trace.terms.length) ||
    (Array.isArray(trace.examples) && trace.examples.length) ||
    (typeof trace.sql === 'string' && trace.sql.trim())
  )
}

/**
 * 把证据归一化为展示用的分组，过滤空值、去重、限长。
 * @param {object} trace
 * @returns {{ tables: string[], terms: string[], examples: string[], sql: string, question: string, warnings: string[] }}
 */
export function normalizeTrace(trace) {
  const strList = (value, limit) => {
    if (!Array.isArray(value)) return []
    const seen = new Set()
    const out = []
    for (const item of value) {
      const text = typeof item === 'string' ? item : String(item?.name || item?.table || item?.question || '')
      const clean = text.trim()
      if (!clean || seen.has(clean)) continue
      seen.add(clean)
      out.push(clean.length > 240 ? `${clean.slice(0, 240)}…` : clean)
      if (out.length >= limit) break
    }
    return out
  }
  return {
    question: String(trace?.question || '').slice(0, 300),
    tables: strList(trace?.tables, 12),
    terms: strList(trace?.terms, 12),
    examples: strList(trace?.examples, 8),
    warnings: strList(trace?.warnings, 8),
    sql: String(trace?.sql || '').slice(0, 2000)
  }
}
