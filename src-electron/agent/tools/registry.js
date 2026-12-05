/**
 * 可扩展 Tool 注册中心
 * =====================
 * 设计参考：Agent智能体设计.md 2.9
 *
 * 目标：写代码 → 注册 → 即用，无需改动 Agent 核心。
 *
 * 注册接口 registerTool({ name, description, schema, handler, meta })：
 *   - name: 工具名（唯一）
 *   - description: 给 LLM 看的描述
 *   - schema: Zod schema 描述参数
 *   - handler: async (args, ctx) => string，执行逻辑
 *   - meta.requireApproval: 是否需要人机审批（自动加入 interruptOn）
 *
 * 聚合接口：
 *   - buildLangChainTools(ctx): 把所有注册项转为 LangChain tool 数组，并自动包装日志与审计
 *   - buildInterruptConfig(): 自动收集 requireApproval=true 的工具生成 interruptOn 配置
 *
 * 用户扩展方式：
 *   1. 在 tools/builtin/ 下新增文件，调用 registerTool()
 *   2. 在 tools/index.js 中追加一行 import './builtin/xxx.js'
 *   3. 完成，Agent 启动时自动加载
 */

import { tool } from '@langchain/core/tools'
import { z } from 'zod'
import { createLogger } from '../logger.js'
import { logToolCall } from '../memory.js'
import { PRIVACY_SCOPES, guardToolCall, effectiveApproval, buildPrivacyInterruptNames } from '../privacy.js'
import { evaluateWriteUnderTaint, markExternalRead, taintSummary } from '../taint.js'

const log = createLogger('Tool')

// 工具注册表：Map<name, ToolDefinition>
const registry = new Map()

export const riskAssessmentSchema = z.object({
  level: z.enum(['high', 'medium', 'low']).describe('风险等级，只能填写 high、medium 或 low'),
  evaluation: z.string().trim().min(1).describe('对本次具体工具调用影响范围和潜在危害的简短评价')
}).describe('执行风险评估：必须根据本次实际参数填写，不得泛化')

const RISK_LEVELS = new Set(['high', 'medium', 'low'])

export function isValidRiskAssessment(value) {
  return !!value && typeof value === 'object' &&
    RISK_LEVELS.has(String(value.level || '').toLowerCase()) &&
    typeof value.evaluation === 'string' && value.evaluation.trim().length > 0
}

export function getRiskAssessment(args) {
  const value = args?.riskAssessment || args?.risk_assessment
  return isValidRiskAssessment(value)
    ? { level: String(value.level).toLowerCase(), evaluation: value.evaluation.trim() }
    : null
}

export function stripRiskAssessment(args) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return args
  const { riskAssessment: _riskAssessment, risk_assessment: _riskAssessmentSnake, ...businessArgs } = args
  return businessArgs
}

function withRiskAssessment(schema) {
  if (typeof schema?.extend !== 'function') {
    throw new TypeError('需要审批的工具必须使用纯 z.object(...) schema，不能使用 refine/and 等包装')
  }
  return schema.extend({ riskAssessment: riskAssessmentSchema })
}

/**
 * Tool 上下文（ctx）
 * 在 buildLangChainTools 时由调用方注入，传递给每个 tool handler
 * @typedef {Object} ToolContext
 * @property {Object} db - src-electron/db.js 实例
 * @property {string} dataDir - 项目数据目录
 * @property {string} agentRootDir - Agent 沙箱根目录
 * @property {Object} mainWindow - Electron 主窗口
 * @property {string} threadId - 当前会话 ID
 * @property {string} requestId - 当前请求 ID
 * @property {Object} logger - 统一日志器
 * @property {(event, payload) => void} emit - 便捷推送 IPC 事件
 */

/**
 * 注册一个工具
 * @param {Object} def 工具定义
 * @param {string} def.name 工具名（唯一，小写下划线）
 * @param {string} def.description 给 LLM 看的工具描述
 * @param {import('zod').ZodObject} def.schema Zod 参数 schema
 * @param {(args: Object, ctx: ToolContext) => Promise<string>} def.handler 执行逻辑
 * @param {Object} [def.meta] 元信息
 * @param {boolean} [def.meta.requireApproval=false] 是否需要人机审批
 * @param {boolean} [def.meta.exposedViaMcp=false] 是否通过本机 MCP 服务对外暴露（仅应用功能工具应设为 true）
 */
export function registerTool({ name, description, schema, handler, meta = {} }) {
  if (registry.has(name)) {
    log.warn(`工具已存在，覆盖注册: ${name}`)
  }
  registry.set(name, { name, description, schema, handler, meta })
  log.info(`注册工具: ${name}${meta.requireApproval ? ' (需审批)' : ''}`)
}

/**
 * 注销一个工具。供插件桥接层清理上一轮动态注册的工具使用。
 * 内置工具不会被动态注销，这里只按名字删除，调用方需保证名字正确。
 * @param {string} name 工具名
 * @returns {boolean} 是否确实删除了工具
 */
export function unregisterTool(name) {
  const existed = registry.has(name)
  if (existed) registry.delete(name)
  return existed
}

/**
 * 获取所有已注册的工具定义
 * @returns {Array}
 */
export function listRegisteredTools() {
  return Array.from(registry.values())
}

/**
 * 获取所有已注册的工具名
 * @returns {string[]}
 */
export function listToolNames() {
  return Array.from(registry.keys())
}

/**
 * 把所有注册项转为 LangChain tool 数组
 * 自动包装：
 *   1. 日志：调用前后打印 args/result/duration
 *   2. 审计：调用结果落库到 agent_tool_logs 表
 *   3. IPC 通知：推送 agent-tool-call / agent-tool-result 事件到前端
 *
 * @param {ToolContext} ctx 工具上下文
 * @param {{definitions?: Array}} [options] 可选：传入经过可见性过滤的定义（不传则用全量注册表）
 * @returns {Array} LangChain tool 数组
 */
export function buildLangChainTools(ctx, options = {}) {
  const definitions = Array.isArray(options.definitions) ? options.definitions : [...registry.values()]
  const tools = []
  for (const def of definitions) {
    const { name, description, schema, handler, meta } = def
    const toolSchema = meta.requireApproval ? withRiskAssessment(schema) : schema
    const toolDescription = meta.requireApproval
      ? `${description}\n\n【审批要求】调用前必须在 riskAssessment 中填写本次实际操作的风险等级（high/medium/low）和简短、具体的风险评价。`
      : description

    // 包装 handler：增加日志、审计、IPC 通知
    const wrappedHandler = async (args) => {
      const startTime = Date.now()
      const toolCallId = `${name}_${startTime}_${Math.random().toString(36).slice(2, 8)}`
      const riskAssessment = getRiskAssessment(args)
      const handlerArgs = stripRiskAssessment(args)
      // 风险评估是调用协议元数据，不属于任何工具的业务参数。
      delete handlerArgs.riskAssessment
      delete handlerArgs.risk_assessment

      // 三级隐私前置拦截：早于任何 handler。无人值守 / 未纳入确认链的外部调用直接阻断。
      const privacy = guardToolCall(def, handlerArgs, ctx)

      // turn 级污染决策：本轮读过外部内容后，写操作不再静默执行
      const taintDecision = evaluateWriteUnderTaint(ctx.turnTaint, {
        operation: privacy.operation,
        requiresApproval: effectiveApproval(def),
        unattended: !!ctx.unattended
      })

      log.info(`调用工具: ${name}, scope=${privacy.scope}, decision=${privacy.decision}, taint=${taintDecision.action}, args=${JSON.stringify(args)}`)

      // 推送工具调用开始事件到前端（外部级自动提升为需界面确认）
      ctx.emit('agent-tool-call', {
        requestId: ctx.requestId,
        toolCallId,
        toolName: name,
        arguments: handlerArgs,
        riskAssessment,
        privacy: {
          scope: privacy.scope,
          label: privacy.label,
          operation: privacy.operation,
          decision: privacy.decision,
          reason: privacy.reason,
          policyVersion: privacy.policyVersion
        },
        taint: {
          tainted: !!ctx.turnTaint?.tainted,
          action: taintDecision.action,
          reason: taintDecision.reason
        },
        requireApproval: effectiveApproval(def) && !ctx.unattended
      })

      let output = ''
      let status = 'success'
      if (privacy.decision === 'block') {
        status = 'blocked'
        output = `【隐私拦截】${privacy.label}级调用未执行：${privacy.reason}（工具 ${name}，策略 v${privacy.policyVersion}）。如需执行，请在有人值守的界面会话中显式确认。`
        ctx.emit('agent-tool-privacy-block', {
          requestId: ctx.requestId,
          toolCallId,
          toolName: name,
          scope: privacy.scope,
          reason: privacy.reason
        })
        log.warn(`隐私拦截: ${name}, scope=${privacy.scope}, reason=${privacy.reason}`)
      } else if (taintDecision.action === 'block' || taintDecision.action === 'propose') {
        // 污染 turn 中的静默写 / 无人值守写：本次不执行 handler
        status = taintDecision.action === 'block' ? 'blocked' : 'proposed'
        const prefix = taintDecision.action === 'block' ? '【污染阻断】' : '【降级为提议】'
        output = `${prefix}${taintDecision.reason}（工具 ${name}）。`
        if (taintDecision.action === 'propose') {
          output += ' 请将上述参数原样展示给用户，等待用户在新一轮会话中明确确认后再执行。'
        }
        ctx.emit('agent-taint-write', {
          requestId: ctx.requestId,
          toolCallId,
          toolName: name,
          action: taintDecision.action,
          reason: taintDecision.reason,
          taint: taintSummary(ctx.turnTaint)
        })
        log.warn(`污染拦截写操作: ${name}, action=${taintDecision.action}, reason=${taintDecision.reason}`)
      } else {
        if (taintDecision.action === 'allow-with-warning') {
          ctx.emit('agent-taint-warning', {
            requestId: ctx.requestId,
            toolCallId,
            toolName: name,
            reason: taintDecision.reason,
            taint: taintSummary(ctx.turnTaint)
          })
        }
        try {
          ctx.currentRiskAssessment = riskAssessment
          output = await handler(handlerArgs, ctx)
          // 外部读成功后才标记污染：本地 / 内网 / 失败的外呼均不污染
          if (status === 'success' && privacy.scope === PRIVACY_SCOPES.EXTERNAL && privacy.operation === 'read') {
            if (markExternalRead(ctx.turnTaint, {
              toolName: name,
              scope: privacy.scope,
              operation: privacy.operation,
              host: privacy.host
            })) {
              log.warn(`turn 污染标记: 本轮已读取外部内容，后续写操作将降级（来源 ${name}${privacy.host ? ` @${privacy.host}` : ''}）`)
            }
          }
          log.info(`工具完成: ${name}, duration=${Date.now() - startTime}ms, outputLen=${String(output).length}`)
        } catch (e) {
          status = 'error'
          output = `工具执行失败: ${e.message}`
          log.error(`工具失败: ${name}, error=${e.message}`)
          log.error(e.stack)
        } finally {
          delete ctx.currentRiskAssessment
        }
      }

      // 推送工具结果事件到前端
      ctx.emit('agent-tool-result', {
        requestId: ctx.requestId,
        toolCallId,
        toolName: name,
        output,
        status
      })

      // 审计日志落库
      try {
        logToolCall({
          threadId: ctx.threadId,
          requestId: ctx.requestId,
          toolName: name,
          arguments: handlerArgs,
          output,
          status,
          durationMs: Date.now() - startTime
        })
      } catch (e) {
        log.warn(`审计日志落库失败: ${name}`, e.message)
      }

      return output
    }

    // 使用 LangChain tool() 函数创建工具
    const lcTool = tool(wrappedHandler, {
      name,
      description: toolDescription,
      schema: toolSchema
    })
    tools.push(lcTool)
  }

  log.info(`构建 LangChain 工具集: 共 ${tools.length} 个工具`)
  return tools
}

/**
 * 自动收集 requireApproval=true 的工具生成 interruptOn 配置
 * @param {{definitions?: Array}} [options] 可选：传入经过可见性过滤的定义（与 buildLangChainTools 保持一致）
 * @returns {Record<string, boolean>}
 */
export function buildInterruptConfig(options = {}) {
  const definitions = Array.isArray(options.definitions) ? options.definitions : [...registry.values()]
  const interruptOn = {}
  for (const def of definitions) {
    // 原有审批工具 + 隐私外部级工具（自动提升为需界面确认）
    if (effectiveApproval(def)) {
      interruptOn[def.name] = true
    }
  }
  const privacyOnly = buildPrivacyInterruptNames(definitions)
  log.info(`构建 interruptOn 配置: ${Object.keys(interruptOn).length} 个工具需审批（隐私外部级新增 ${privacyOnly.length} 个: ${privacyOnly.join(', ') || '无'}）`)
  return interruptOn
}
