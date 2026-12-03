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
