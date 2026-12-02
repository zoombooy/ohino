/**
 * 智能问数上下文注入桥接层
 * =========================
 * 供 DeepSeek Harness 一等插件 plugins/o-hino-dataquery 使用。
 * 本文件不依赖 Electron / db / zod，全部为纯函数，便于 node:test 离线验证。
 *
 * 数据通路：用户输入 → 经宿主的内部工具检索问数上下文 → agent.inject() / pre-step 合并 → 模型可见上下文
 *
 * 与知识库注入（knowledgeBridge.js）是两条独立通路：
 *   - 知识库注入的是文档片段；这里注入的是候选表结构、指标口径和已验证示例。
 *   - 宿主内部工具已经做了“强命中才返回”的判断，这里只负责判断结果是否可用与装配消息。
 */

export const INJECTION_SOURCE_KIND = 'o-hino-dataquery'

/** 宿主注册的内部工具名；插件通过 ctx.tools.execute 调用它，自己不接触数据库 */
export const DEFAULT_TOOL_NAME = 'mcp__o-hino__search_data_context'

/** 工具返回这些内容时视为“没有可用上下文”，不注入 */
const NO_RESULT_MARKERS = ['未检索到相关的表', '没有可用的数据源', '问数上下文检索失败']

export function normalizeConfig(config = {}) {
  const source = config && typeof config === 'object' ? config : {}
  const positive = (value, fallback) => (Number.isFinite(value) && value > 0 ? value : fallback)
  return {
    toolName: typeof source.toolName === 'string' && source.toolName ? source.toolName : DEFAULT_TOOL_NAME,
    // 关键词检索在内存索引上完成，通常只需几毫秒；超时则改为下一轮注入
    preStepTimeoutMs: positive(source.preStepTimeoutMs, 800),
    maxQueryChars: positive(source.maxQueryChars, 500)
  }
}

/** 太短的输入（“好”“嗯”、单个字符）不值得检索 */
export function shouldTryInjection(text) {
  const value = String(text || '').trim()
  return value.length >= 2
}

/** 判断工具输出是否包含可注入的上下文 */
export function hasQueryContext(text) {
  if (typeof text !== 'string' || !text.trim()) return false
  return !NO_RESULT_MARKERS.some(marker => text.includes(marker))
}

/**
 * 构造注入消息。优先用宿主提供的消息构造器（保证 id / source 等不变量），
 * 缺失时退化为普通对象，并标明来源，避免再次触发检索。
 */
export function buildInjectedMessage(text, createUserMessage) {
  const content = [{ type: 'text', text }]
  const source = { kind: INJECTION_SOURCE_KIND }
  if (typeof createUserMessage === 'function') return createUserMessage({ content, source })
  return { id: `dq-${Math.random().toString(36).slice(2)}-${Date.now().toString(36)}`, role: 'user', content, source }
}
