/**
 * 样例数据脱敏
 * ============
 * 样例行只用于帮助理解枚举值与数据形态，不应该把个人敏感信息带进模型上下文。
 * 规则：
 *   - 列名命中敏感词（密码、手机号、身份证、工资……）整列打码；
 *   - 其余单元格按 PII 形态打码（手机号、身份证、邮箱、16~19 位连续数字）；
 *   - 单元格限长，避免长文本撑爆上下文。
 */

// 既覆盖常见英文缩写，也覆盖中文命名；匹配的是列名整体，不做分词
const SENSITIVE_NAME = /(pass(word|wd)?|pwd|secret|token|credential|api_?key|access_?key|private_?key|secret_?key|salt|id_?card|idcard|identity|ssn|passport|bank_?card|card_?no|cvc|cvn|salary|wage|payroll|bonus|密码|口令|身份证|工资|薪水|薪资|奖金|银行卡|卡号)/i
// 手机、电话、邮箱类列默认也打码：可按数据源需要再放开
const CONTACT_NAME = /(mobile|phone|tel(eophone)?|email|e_?mail|手机|电话|邮箱)/i

const PII_PATTERNS = [
  { kind: '手机号', re: /(?<![\dA-Za-z])1[3-9]\d{9}(?![\dA-Za-z])/g },
  { kind: '身份证', re: /(?<![\dA-Za-z])\d{17}[\dXx](?![\dA-Za-z])/g },
  { kind: '邮箱', re: /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g },
  { kind: '银行卡', re: /(?<![\dA-Za-z])\d{16,19}(?![\dA-Za-z])/g }
]

/** 保留首尾各两位，能看出数据形态但无法还原 */
function maskKeepEnds(text) {
  if (text.length <= 4) return '****'
  return `${text.slice(0, 2)}***${text.slice(-2)}`
}

export function isSensitiveColumn(name) {
  return SENSITIVE_NAME.test(String(name || ''))
}

export function isContactColumn(name) {
  return CONTACT_NAME.test(String(name || ''))
}

/** 按 PII 形态打码并限长；非字符串值先转成文本 */
export function maskText(value, { maxChars = 120 } = {}) {
  if (value === null || value === undefined) return null
  let text = typeof value === 'object' ? JSON.stringify(value) : String(value)
  for (const { re } of PII_PATTERNS) {
    text = text.replace(re, match => maskKeepEnds(match))
  }
  if (text.length > maxChars) text = `${text.slice(0, maxChars)}…`
  return text
}

/**
 * 给一组样例行打码。
 * @param {{ columns: string[], rows: Array<Array> }} result
 * @param {{ sensitiveColumns?: Iterable<string>, maskContacts?: boolean, maxCellChars?: number }} options
 */
export function maskSampleRows(result, { sensitiveColumns = [], maskContacts = false, maxCellChars = 120 } = {}) {
  const sensitive = new Set([...sensitiveColumns].map(name => String(name).toLowerCase()))
  const columns = (result?.columns || []).map(String)
  const rows = (result?.rows || []).map(row => columns.map((column, index) => {
    const value = row[index]
    if (value === null || value === undefined) return null
    const lower = column.toLowerCase()
    if (sensitive.has(lower) || isSensitiveColumn(column)) return '***'
    if (maskContacts && isContactColumn(column)) return maskKeepEnds(String(value))
    // 短数字、布尔值不可能是手机号 / 证件号，保留原始类型
    if ((typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') && String(value).length < 11) return value
    return maskText(value, { maxChars: maxCellChars })
  }))
  return { columns, rows }
}
