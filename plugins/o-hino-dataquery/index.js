/**
 * o-hino 智能问数上下文注入插件
 * ==============================
 *
 * 挂载在插件宿主内，在用户输入进入模型之前，把与问题相关的
 * “候选表结构 / 指标口径 / 已验证示例”并入本轮输入，省掉一轮工具调用：
 *   1. session/event 收到用户输入时，经宿主内部工具检索问数上下文；
 *   2. agent/pre-step 里把已完成的检索结果并入当前批次；检索太慢没赶上，
 *      就交给 agent.inject() 落到下一次请求（它只排队、不唤醒 driver）。
 *
 * 是否值得注入由宿主工具判断（只有命中表名 / 业务名 / 同义词这类强字段才返回内容），
 * 所以无关的闲聊不会带上任何数据库结构。
 *
 * 纯逻辑在 src-electron/harness/dataQueryBridge.js，本文件只负责插件生命周期。
 * 与知识库注入插件相互独立：插件页可以单独启停其中一个。
 */
import {
  normalizeConfig,
  shouldTryInjection,
  hasQueryContext,
  buildInjectedMessage
} from '../../src-electron/harness/dataQueryBridge.js'
import { extractToolResultText, isUserInputEvent, queryFromEvent } from '../../src-electron/harness/knowledgeBridge.js'

export const name = 'o-hino-dataquery'
export const inject = ['agents', 'tools']

function withTimeout(promise, timeoutMs) {
  let timer
  const guard = new Promise(resolve => {
    timer = setTimeout(() => resolve(null), timeoutMs)
  })
  return Promise.race([promise, guard]).finally(() => clearTimeout(timer))
}

export function apply(ctx, config = {}) {
  const cfg = normalizeConfig(config)
  const pending = new Map()
  const processed = new Set()

  ctx.on('session/event', (session, event) => {
    if (!isUserInputEvent(event)) return

    const sessionId = session?.id
    const agent = ctx.agents?.get?.(sessionId)
    if (!agent) return

    const key = `${sessionId}:${event.seq}`
    if (processed.has(key)) return
    processed.add(key)
    if (processed.size > 1000) processed.clear()

    const query = queryFromEvent(event, { maxChars: cfg.maxQueryChars })
    if (!shouldTryInjection(query)) return

    const task = (async () => {
      // 经 ctx.tools.execute 调用宿主注册的内部检索工具
      const definition = ctx.tools?.get?.(cfg.toolName, agent?.ctx)
      if (!definition) return ''
      const result = await ctx.tools.execute({
        calls: [{
          type: 'tool-call',
          id: `oh-dataquery-${key}`,
          name: cfg.toolName,
          arguments: JSON.stringify({ query })
        }],
        signal: new AbortController().signal,
        agent
      })
      const text = extractToolResultText(result)
      return hasQueryContext(text) ? text : ''
    })()

    const item = { sessionId, seq: event.seq, promise: task, claimed: false }
    pending.set(sessionId, item)

    task.then(text => {
      if (pending.get(sessionId) !== item || item.claimed) return
      // pre-step 没有消费到（检索完成得太晚）：交给 agent.inject()
      if (text && typeof agent.inject === 'function') {
        agent.inject(buildInjectedMessage(text))
      }
      pending.delete(sessionId)
    }).catch(error => {
      ctx.logger?.warn?.(`[DataQuery] 上下文检索失败: ${error.message}`)
      if (pending.get(sessionId) === item) pending.delete(sessionId)
    })
  })

  // waterfall：必须调用 next() 才能让后续监听器（含默认的 runtime-context 投影）继续执行
  ctx.on('agent/pre-step', async (payload, next) => {
    const agent = payload?.agent || ctx.agents?.currentInitiator?.()
    const sessionId = agent?.id
    const item = sessionId ? pending.get(sessionId) : null
    // 同步占位：检索 promise 可能在 await next() 期间就结算，
    // 先 claimed 才能让 .then 放弃 agent.inject()，避免同轮重复注入
    if (item) item.claimed = true

    let decision
    try {
      decision = await next()
    } catch (error) {
      if (pending.get(sessionId) === item) pending.delete(sessionId)
      throw error
    }
    if (!item || decision?.kind !== 'enter' || !Array.isArray(decision.messages)) {
      if (item && pending.get(sessionId) === item) pending.delete(sessionId)
      return decision
    }

    let text = null
    try {
      text = await withTimeout(item.promise, cfg.preStepTimeoutMs)
    } catch (error) {
      ctx.logger?.warn?.(`[DataQuery] pre-step 注入失败: ${error.message}`)
    }
    if (pending.get(sessionId) === item) pending.delete(sessionId)
    // 检索没赶上本轮就不再补：留给 agent.inject() 在下一轮生效
    if (!text) return decision

    return { ...decision, messages: [...decision.messages, buildInjectedMessage(text)] }
  })
}
