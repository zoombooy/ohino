/**
 * 系统能力画像生成：让每个工作台卡片按第三方系统特征定制
 * ========================================================
 * 用户只填固定基础信息（名称 / 地址 / 账号 / 描述 / 提示词），
 * LLM 据此生成这个系统的「能力画像」：系统类型、摘要、能力清单。
 *
 * 安全边界：
 *  - 能力画像只是「描述 + 意图」，不是可执行代码；真正执行仍由适配器/工具负责。
 *  - 写操作能力一律标注 access='write'，点击后走待审批，绝不直接执行。
 *  - 生成的 JSON 必须经过 normalizeProfile 严格校验才落库；失败明确报错，不编造。
 *  - 能力数量设上限，按钮文案/提示词有长度限制，防止 LLM 跑飞。
 */

import { buildChatCompletionsUrl } from './openaiUrl.js'

const SYSTEM_TYPES = ['oa', 'rd-platform', 'database', 'file-service', 'custom']
const INTENTS = ['inspect', 'checkin', 'report', 'claim', 'develop', 'custom']
const MAX_CAPABILITIES = 8
const MAX_TEXT = 400
// 硅基流动 / 通义等推理模型完成一次画像可能要 70~90 秒，60 秒会稳定超时
const LLM_TIMEOUT_MS = 180000

const SYSTEM_PROMPT = `你是 o-hino 工作台的系统能力分析器。根据一个第三方系统的基础信息，推断它最可能提供哪些能力，输出严格的 JSON。

规则：
- 只输出 JSON，不要任何解释文字、不要 markdown 代码块。
- systemType 只能是：oa（OA/办公/报工）、rd-platform（研发/项目/缺陷管理）、database（数据库）、file-service（文件/网盘）、custom（其它）。
- summary 用一句中文概括这个系统的用途，不超过 80 字。
- capabilities 是最多 ${MAX_CAPABILITIES} 个能力，每个包含：
  - id：英文短标识（如 inspect_tasks / query_bugs / submit_report），全局唯一
  - name：中文能力名，不超过 12 字
  - description：一句话说明能做什么，不超过 60 字
  - access：read（只查询、不改动）或 write（会新增/修改数据）
  - intent：inspect（查看/查询）、checkin（签到）、report（报工）、claim（签收）、develop（开发）、custom（其它）
  - suggestedPrompt：点击该能力时发给 Agent 的完整中文指令
- 优先给只读能力；只有信息明确显示会写入时才标 write，且 description 必须写清副作用。
- 严禁编造这个系统没有的能力；不确定就少给，宁可只给 inspect。
- 输出格式：{"systemType":"...","summary":"...","capabilities":[{"id":"...","name":"...","description":"...","access":"read","intent":"inspect","suggestedPrompt":"..."}]}`

function clean(value, max = MAX_TEXT) {
  return String(value ?? '').trim().slice(0, max)
}

/**
 * 严格校验并归一化 LLM 输出。纯函数，便于单测。
 * 返回 { ok:true, profile } 或 { ok:false, error }，绝不静默吞掉非法能力。
 */
export function normalizeProfile(raw = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: '画像输出不是 JSON 对象' }
  }
  const systemType = SYSTEM_TYPES.includes(raw.systemType) ? raw.systemType : 'custom'
  const summary = clean(raw.summary, 120)
  const rawCaps = Array.isArray(raw.capabilities) ? raw.capabilities : []
  if (!rawCaps.length) return { ok: false, error: '画像没有生成任何能力' }
  if (rawCaps.length > MAX_CAPABILITIES) {
    return { ok: false, error: `画像能力超过上限 ${MAX_CAPABILITIES}` }
  }

  const seen = new Set()
  const capabilities = []
  for (const item of rawCaps) {
    if (!item || typeof item !== 'object') {
      return { ok: false, error: '存在非对象格式的能力条目' }
    }
    const id = clean(item.id, 60).replace(/[^A-Za-z0-9_-]/g, '_')
    if (!id) return { ok: false, error: '能力缺少 id' }
    if (seen.has(id)) return { ok: false, error: `能力 id 重复：${id}` }
    seen.add(id)
    const access = item.access === 'write' ? 'write' : 'read'
    const intent = INTENTS.includes(item.intent) ? item.intent : 'custom'
    const description = clean(item.description, 120)
    if (!description) return { ok: false, error: `能力 ${id} 缺少描述` }
    const suggestedPrompt = clean(item.suggestedPrompt, MAX_TEXT)
    if (!suggestedPrompt) return { ok: false, error: `能力 ${id} 缺少建议提示词` }
    capabilities.push({
      id,
      name: clean(item.name, 24) || id,
      description,
      access,
      intent,
      suggestedPrompt
    })
  }

  return { ok: true, profile: { systemType, summary, capabilities } }
}

/** 从 LLM 回复里剥出 JSON（容忍代码块与前后说明文字） */
export function extractJson(text) {
  const source = String(text || '').trim()
  const fenced = source.match(/```(?:json)?\s*([\s\S]*?)```/i)
  const candidate = fenced ? fenced[1].trim() : source
  const start = candidate.indexOf('{')
  const end = candidate.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  try {
    return JSON.parse(candidate.slice(start, end + 1))
  } catch (_e) {
    return null
  }
}

/**
 * 构造画像请求体。通义 / 硅基流动的 Qwen 推理模型默认会输出思考链，
 * 这里显式关闭，能显著缩短一次性 JSON 生成的耗时。
 */
export function buildLlmRequestBody(model, systemPrompt, userPrompt, maxTokens = 1600) {
  const body = {
    model: model.modelName,
    messages: [{ role: 'system', content: systemPrompt }, { role: 'user', content: userPrompt }],
    stream: false,
    max_tokens: maxTokens
  }
  if (['qwen', 'tongyi', 'siliconflow'].includes(model.provider)) {
    body.enable_thinking = false
  }
  return body
}

/** 把底层网络异常转成用户能看懂的中文提示（不泄露密钥） */
export function describeLlmError(error) {
  const name = error?.name || ''
  const message = String(error?.message || '未知错误')
  if (name === 'AbortError' || /aborted/i.test(message)) {
    return `大模型请求超时（${LLM_TIMEOUT_MS / 1000} 秒），请检查网络后重试`
  }
  return message
}

async function callLlm(model, systemPrompt, userPrompt) {
  const url = buildChatCompletionsUrl(model?.baseUrl)
  if (!url || !model?.apiKey || !model?.modelName) {
    throw new Error('未配置可用的大模型（需要 baseUrl / apiKey / modelName）')
  }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), LLM_TIMEOUT_MS)
  const startedAt = Date.now()
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${model.apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(buildLlmRequestBody(model, systemPrompt, userPrompt)),
      signal: controller.signal
    })
    if (!response.ok) {
      const text = await response.text().catch(() => '')
      throw new Error(`LLM 请求失败 (${response.status}): ${text.slice(0, 200)}`)
    }
    const parsed = await response.json()
    return parsed?.choices?.[0]?.message?.content?.trim() || ''
  } catch (e) {
    // 只记录地址、模型名、耗时和错误类型，绝不记录 apiKey 或响应正文
    console.warn('[WorkbenchProfile] LLM 请求失败', {
      url,
      model: model?.modelName,
      elapsedMs: Date.now() - startedAt,
      name: e?.name,
      message: e?.message
    })
    throw e
  } finally {
    clearTimeout(timer)
  }
}

/** 构造给 LLM 的用户提示词。纯函数便于单测。 */
export function buildUserPrompt(connector = {}) {
  return [
    '请分析以下第三方系统，输出能力画像 JSON：',
    `名称：${clean(connector.name, 120)}`,
    `登录地址：${clean(connector.loginUrl, 300)}`,
    `系统描述：${clean(connector.description, 300)}`,
    `自动化提示词：${clean(connector.prompt, 500)}`,
    `连接类型：${connector.kind === 'external' ? '外部系统' : '内网系统'}`
  ].join('\n')
}

/**
 * 为一个连接器生成能力画像草稿。
 * model 由前端传入（和 flywheel 一致：loadModelConfig(ohinoStore.modelId)）。
 * 返回 { ok, profile | error }，不直接落库，由调用方决定是否保存。
 */
export async function generateProfile(connector, model) {
  if (!connector?.id) return { ok: false, error: '连接器不存在' }
  if (!model?.apiKey || !model?.modelName) return { ok: false, error: '请先在设置里配置 AI 模型' }
  try {
    const text = await callLlm(model, SYSTEM_PROMPT, buildUserPrompt(connector))
    const raw = extractJson(text)
    if (!raw) return { ok: false, error: '模型未返回有效的 JSON 画像，请重试' }
    const result = normalizeProfile(raw)
    if (!result.ok) return result
    return { ok: true, profile: result.profile }
  } catch (e) {
    return { ok: false, error: `能力画像生成失败：${describeLlmError(e)}` }
  }
}
