/**
 * 回答后的「接下来可以…」快捷提示词：解析与清洗。
 *
 * 模型输出只要求是一个 JSON 字符串数组；这里做容错，避免模型偶发的
 * Markdown 代码块、编号列表、重复项或超长文本污染界面。
 */

const MAX_SUGGESTIONS = 3
const MIN_LENGTH = 4
const MAX_LENGTH = 40

function stripCodeFence(text) {
  const trimmed = String(text || '').trim()
  if (!trimmed.startsWith('```')) return trimmed
  const withoutFence = trimmed.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '')
  return withoutFence.trim()
}

function parseJsonArray(text) {
  const cleaned = stripCodeFence(text)
  try {
    const parsed = JSON.parse(cleaned)
    return Array.isArray(parsed) ? parsed : null
  } catch (_e) {
    // 模型有时会在 JSON 前后带一句话，截取第一个数组再试
    const start = cleaned.indexOf('[')
    const end = cleaned.lastIndexOf(']')
    if (start < 0 || end <= start) return null
    try {
      const parsed = JSON.parse(cleaned.slice(start, end + 1))
      return Array.isArray(parsed) ? parsed : null
    } catch (_e2) {
      return null
    }
  }
}

function parseLineList(text) {
  const cleaned = stripCodeFence(text)
  // 明显是 JSON 对象/数组但解析失败的内容，不再当普通行文本兜底
  if (/^[\[{]/.test(cleaned)) return null
  const lines = cleaned
    .split('\n')
    .map(line => line.replace(/^\s*(?:[-*•]|\d+[.)、])\s*/, '').trim())
    .filter(Boolean)
  return lines.length ? lines : null
}

/**
 * 把模型原始输出清洗成最多 3 条可点击提示词。
 * @param {unknown} raw
 * @returns {string[]}
 */
export function parseSuggestions(raw) {
  if (typeof raw !== 'string') return []
  const items = parseJsonArray(raw) || parseLineList(raw)
  if (!items) return []

  const seen = new Set()
  const result = []
  for (const item of items) {
    if (typeof item !== 'string') continue
    let text = item
      .replace(/^\s*["'`]|[ "'`]\s*$/g, '')
      .replace(/\s+/g, ' ')
      .trim()
    if (text.length < MIN_LENGTH || text.length > MAX_LENGTH) continue
    const key = text.replace(/[，。！？、\s]/g, '').toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    result.push(text)
    if (result.length >= MAX_SUGGESTIONS) break
  }
  return result
}
