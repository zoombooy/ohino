import { normalizeOpenAIBaseUrl } from '../openaiUrl.js'

/**
 * Office AI 桥接的模型归一化。
 * 与 harness/index.js selectedModel() 保持同一份契约：
 * apiKey / modelName / baseUrl 三者齐全才算可用，baseUrl 统一去掉
 * /chat/completions 后缀，避免桥接层再次拼接时重复。
 */
export function normalizeOfficeAiModel(model) {
  if (!model || !model.apiKey || !model.modelName || !model.baseUrl) return null
  return {
    provider: String(model.provider || model.providerLabel || 'other'),
    providerLabel: model.providerLabel || model.provider || 'Custom',
    apiKey: String(model.apiKey),
    modelName: String(model.modelName),
    baseUrl: normalizeOpenAIBaseUrl(model.baseUrl),
  }
}

/**
 * 解析桥接层生效模型：前端推送（office-set-ai-model）优先；
 * 未推送/推送不完整时，从 config.json 的 customModels + selectedModelId 兜底。
 *
 * 背景：从对话「同步到 Office」直接打开编辑器视图时 OfficeWorkspace.vue 未挂载，
 * 不会推送模型；若只依赖推送，state.model 为空会让 ai:stream 静默拒绝，
 * 编辑器把 errorCode:'network' 误报为「网络有问题，无法连接 AI 服务」。
 */
export function resolveOfficeAiModel(config, pushedModel) {
  const pushed = normalizeOfficeAiModel(pushedModel)
  if (pushed) return pushed

  const models = Array.isArray(config?.customModels) ? config.customModels : []
  const selected = models.find((item) => item?.id === config.selectedModelId) || models[0]
  return normalizeOfficeAiModel(selected)
}

/** 是否 Qwen3 系列（默认带 thinking 思考链，Office 短轮次场景应关闭） */
export function isThinkingHeavyModel(modelName) {
  return /qwen3|qwen-3/i.test(String(modelName || ''))
}

/**
 * 是否轻量快速模型（实测 deepseek-flash 约 1.25s 且简单统计算对，
 * Qwen3.8-27B 5.5~7.1s 且简单统计算错）。用于把推荐生成这类轻任务路由到快模型。
 * 仅按 modelName 关键字判断，不改用户的模型配置，也不影响主对话。
 */
export function isFastOfficeModel(modelName) {
  const name = String(modelName || '').toLowerCase()
  if (!name) return false
  return /flash|turbo|haiku|mini|lite|instant|fast/.test(name)
}

/**
 * 按任务层级选择模型。
 * - tier === 'fast'：优先返回配置里第一个「快模型」，没有则退回当前模型。
 * - 其余：始终返回当前模型（用户显式选择优先，绝不悄悄替换主对话模型）。
 *
 * @param {Object} config config.json（含 customModels / selectedModelId）
 * @param {Object|null} pushedModel 前端推送的当前模型
 * @param {'fast'|'normal'|undefined} tier 任务层级
 * @returns {Object|null} 归一化后的模型
 */
export function routeOfficeModel(config, pushedModel, tier) {
  const current = resolveOfficeAiModel(config, pushedModel)
  if (tier !== 'fast') return current
  const models = Array.isArray(config?.customModels) ? config.customModels : []
  const fast = models
    .map((m) => normalizeOfficeAiModel(m))
    .find((m) => m && isFastOfficeModel(m.modelName))
  return fast || current
}

/**
 * 构造 chat/completions 请求体的可测部分。
 * Office 是短轮次工具循环，输出预算不宜过大；Qwen3 关闭 thinking 以避免
 * 简单统计也生成长推理拖慢响应。
 */
export function buildOfficeRequestBody({ model, messages, tools = [], maxTokens }) {
  const cap = Number.isFinite(maxTokens) && maxTokens > 0 ? maxTokens : (tools.length ? 2048 : 4096)
  const body = {
    model: model.modelName,
    messages,
    stream: true,
    max_tokens: cap,
    stream_options: { include_usage: true },
  }
  if (isThinkingHeavyModel(model.modelName)) body.enable_thinking = false
  if (tools.length) {
    body.tools = tools
    body.tool_choice = 'auto'
  }
  return body
}

/** 设置面板里每个可选模型的 provider key（与 config.json 的 model id 对应） */
export function officeProviderKey(modelId) {
  return `ohino:${modelId}`
}

/**
 * 构造编辑器 AI 设置面板读到的 aiSettings。
 * 把 config.json 的全部模型暴露为 providers，让用户能在面板里自行切换；
 * current provider 指向 config.selectedModelId 对应的模型。
 * 保留 genspark 条目以兼容面板内“已登录”的托管态文案。
 */
export function buildOfficeAiSettings(config) {
  const models = Array.isArray(config?.customModels) ? config.customModels : []
  const providers = {
    genspark: { apiKey: 'ohino-managed', model: 'o-hino' },
  }
  for (const m of models) {
    if (!m?.id || !m.modelName || !m.apiKey) continue
    providers[officeProviderKey(m.id)] = {
      apiKey: String(m.apiKey),
      model: String(m.modelName),
      ...(m.baseUrl ? { baseUrl: normalizeOpenAIBaseUrl(m.baseUrl) } : {}),
    }
  }
  const current = models.find((m) => m?.id === config.selectedModelId)
    || models.find((m) => m?.apiKey && m.modelName && m.baseUrl)
  return {
    provider: current ? officeProviderKey(current.id) : 'genspark',
    providers,
    gskToolsEnabled: true,
    // 面板会按此值 clamp 每次请求；与桥接层 buildOfficeRequestBody 的预算一致
    maxOutputTokens: 4096,
  }
}

/**
 * 从设置面板保存的 aiSettings 中解析用户选中的模型 id。
 * 面板把 provider 写回 settings.provider；ohino:* 前缀即模型 id。
 * genspark 是托管占位，不代表具体模型，返回 null 表示保持当前选择。
 */
export function selectedModelIdFromSettings(settings) {
  const provider = String(settings?.provider || '')
  if (!provider.startsWith('ohino:')) return null
  const id = provider.slice('ohino:'.length)
  return id || null
}
