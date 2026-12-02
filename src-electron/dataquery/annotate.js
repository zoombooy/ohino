/**
 * 表元数据的 AI 语义标注
 * =====================
 * 让模型根据表名、注释和字段结构推断业务含义，产出
 * “业务名 / 说明 / 同义词 / 字段业务名与角色”的建议。
 *
 * 建议只存到 aiSuggestion，不直接生效：必须由人确认（应用）后才写入人工标注字段。
 * 这与工作台能力画像的 draft → confirm 一致——AI 的推断不是业务事实，
 * 口径错了比答不出来更危险，所以“似是而非”的建议不能悄悄进入检索上下文。
 */

import { buildChatCompletionsUrl } from '../openaiUrl.js'
import { buildLlmRequestBody, extractJson } from '../workbench-profile.js'

const LLM_TIMEOUT_MS = 90000
const ROLES = ['id', 'dimension', 'measure', 'time']

const SYSTEM_PROMPT = `你是企业数据模型的业务语义标注器。输入是一张表的物理结构（表名、注释、字段），请推断它的业务含义，输出严格的 JSON。

输出格式：
{"businessName":"中文业务名，不超过20字","description":"一两句话说明这张表存什么、典型用途，不超过80字","synonyms":["业务同义词，最多3个"],"columns":[{"name":"字段名，必须原样来自输入","businessName":"中文字段业务名，不超过16字","description":"字段含义，不超过40字","role":"id|dimension|measure|time"}]}

规则：
- 只输出 JSON，不要解释，不要 markdown 代码块。
- columns 只覆盖你有把握的字段，不确定的可以省略；严禁编造输入里不存在的字段。
- role：id=标识或关联键，dimension=可分组的分类或描述字段，measure=可聚合的数值，time=日期时间。
- 不确定的业务含义留空字符串，不要臆测具体数值、状态码或枚举值。
- 表名是拼音缩写或编号（如 formtable_main_35、t_ord_dtl）时，按命名规律和字段类型谨慎推断，并在 description 开头写“（推测）”。`

function clip(value, max) {
  return String(value ?? '').trim().slice(0, max)
}

/** 构造给模型的用户提示词。纯函数便于单测。 */
export function buildAnnotationUserPrompt({ datasource, table, columns }) {
  const lines = [
    '请标注下面这张表：',
    `数据源：${clip(datasource?.name, 60)}（${clip(datasource?.driverId, 30)}）`,
    `表名：${[table.schemaName, table.tableName].filter(Boolean).join('.')}`,
    `类型：${table.kind === 'view' ? '视图' : '表'}`,
    `表注释：${clip(table.comment, 200) || '（无）'}`,
    `行数：${Number.isSafeInteger(table.rowCount) ? table.rowCount : '未知'}`,
    `主键：${(table.primaryKey || []).join(', ') || '（无）'}`,
    '字段：'
  ]
  for (const column of (columns || []).slice(0, 200)) {
    const notes = [column.dataType, column.isPrimaryKey ? '主键' : '', column.nullable === false ? '非空' : '', column.comment ? `注释:${clip(column.comment, 60)}` : ''].filter(Boolean)
    lines.push(`- ${column.columnName}${notes.length ? `（${notes.join('，')}）` : ''}`)
  }
  if ((columns || []).length > 200) lines.push(`（另有 ${columns.length - 200} 个字段未列出）`)
  return lines.join('\n')
}

/**
 * 严格校验并归一化模型输出。只保留输入里真实存在的字段，长度一律截断。
 * @returns {{ ok: true, suggestion: Object } | { ok: false, error: string }}
 */
export function normalizeAnnotationSuggestion(raw, columns = []) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, error: '标注输出不是 JSON 对象' }
  const known = new Map((columns || []).map(column => [String(column.columnName).toLowerCase(), column.columnName]))
  const suggestion = {
    businessName: clip(raw.businessName, 20),
    description: clip(raw.description, 120),
    synonyms: [],
    columns: []
  }
  for (const item of (Array.isArray(raw.synonyms) ? raw.synonyms : []).slice(0, 5)) {
    const text = clip(item, 20)
    if (text && !suggestion.synonyms.includes(text)) suggestion.synonyms.push(text)
  }
  const seen = new Set()
  for (const item of (Array.isArray(raw.columns) ? raw.columns : [])) {
    if (!item || typeof item !== 'object') continue
    const actualName = known.get(String(item.name ?? '').trim().toLowerCase())
    // 输入里没有的字段直接丢弃，绝不落库
    if (!actualName || seen.has(actualName)) continue
    const role = ROLES.includes(item.role) ? item.role : ''
    const entry = { name: actualName, businessName: clip(item.businessName, 16), description: clip(item.description, 80), role }
    if (!entry.businessName && !entry.description && !entry.role) continue
    seen.add(actualName)
    suggestion.columns.push(entry)
  }
  if (!suggestion.businessName && !suggestion.columns.length) {
    return { ok: false, error: '模型没有给出可用的标注，请人工填写或重试' }
  }
  return { ok: true, suggestion }
}

/**
 * 为一张表生成 AI 标注建议。
 * model 由前端传入（与能力画像、飞轮一致：loadModelConfig(ohinoStore.modelId)）。
 * 返回 { ok, suggestion | error }，不直接落库。
 */
export async function suggestTableAnnotation({ datasource, table, columns, model }) {
  if (!model?.apiKey || !model?.modelName) return { ok: false, error: '请先在设置里配置 AI 模型' }
  const url = buildChatCompletionsUrl(model.baseUrl)
  if (!url) return { ok: false, error: '模型接口地址无效' }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), LLM_TIMEOUT_MS)
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${model.apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(buildLlmRequestBody(model, SYSTEM_PROMPT, buildAnnotationUserPrompt({ datasource, table, columns }), 2000)),
      signal: controller.signal
    })
    if (!response.ok) {
      const text = await response.text().catch(() => '')
      return { ok: false, error: `模型请求失败（${response.status}）${text.slice(0, 120)}` }
    }
    const payload = await response.json()
    const raw = extractJson(payload?.choices?.[0]?.message?.content || '')
    if (!raw) return { ok: false, error: '模型未返回有效的 JSON 标注，请重试' }
    return normalizeAnnotationSuggestion(raw, columns)
  } catch (e) {
    if (e?.name === 'AbortError') return { ok: false, error: `模型请求超时（${LLM_TIMEOUT_MS / 1000} 秒），请检查网络后重试` }
    // 只返回错误类型与消息，不回显请求头
    return { ok: false, error: `标注请求失败：${e?.message || e}` }
  } finally {
    clearTimeout(timer)
  }
}

/**
 * 计算把 AI 建议应用到人工标注字段的补丁。纯函数。
 * @param {{ fillEmpty?: boolean }} options fillEmpty=true 时只填补空着的人工字段，不覆盖已有内容
 */
export function applySuggestionToAnnotation(table, suggestion, { fillEmpty = true } = {}) {
  const tablePatch = {}
  if (suggestion.businessName && (!fillEmpty || !table.businessName)) tablePatch.businessName = suggestion.businessName
  if (suggestion.description && (!fillEmpty || !table.description)) tablePatch.description = suggestion.description
  if (suggestion.synonyms?.length) {
    const merged = [...(table.synonyms || [])]
    for (const item of suggestion.synonyms) {
      if (!merged.includes(item)) merged.push(item)
    }
    tablePatch.synonyms = merged
  }
  const columnPatches = []
  const byName = new Map((table.columns || []).map(column => [column.columnName, column]))
  for (const item of suggestion.columns || []) {
    const column = byName.get(item.name)
    if (!column) continue
    const patch = {}
    if (item.businessName && (!fillEmpty || !column.businessName)) patch.businessName = item.businessName
    if (item.description && (!fillEmpty || !column.description)) patch.description = item.description
    if (item.role && (!fillEmpty || !column.role)) patch.role = item.role
    if (Object.keys(patch).length) columnPatches.push({ columnId: column.id, patch })
  }
  return { tablePatch, columnPatches }
}
