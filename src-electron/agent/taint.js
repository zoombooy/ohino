/**
 * Turn 级污染追踪（turn-level taint）
 * ==================================
 * 防止「提示注入」：本轮一旦读取过外部内容，后续写操作不再当作普通请求直接执行。
 *
 * 设计原则（保守默认）：
 *   1. 污染来源：只有「外部级 + 读操作 + 真实执行成功」才会标记。本地内容、内网查询、
 *      被隐私拦截而未执行的外呼，都不会污染本轮。
 *   2. turn 边界：状态对象由调用方每次 invoke 新建（见 index.js 的 toolCtx），
 *      新一轮自动清空，不跨会话残留。
 *   3. 写操作降级：
 *      - 无人值守：硬阻断（没有可确认的人）。
 *      - 已在审批链（requireApproval）：保留 HITL 确认，另发污染告警，不重复弹窗。
 *      - 原本静默执行的写：降级为「提议」，本次不执行 handler。
 *   4. 本模块只做状态与决策，不发起网络请求、不写外部系统、不弹窗。
 *
 * 已知边界：MCP 工具不经 tools/registry.js 包装，其读写沿用自身审批链，
 * 不纳入 turn taint（与 privacy.js 的覆盖范围保持一致）。
 */

import { PRIVACY_SCOPES } from './privacy.js'

export const TAINT_POLICY_VERSION = '1.0'

/** 新建一个 turn 的污染状态（每次 invoke 调用一次） */
export function createTurnTaint() {
  return {
    policyVersion: TAINT_POLICY_VERSION,
    tainted: false,
    sources: []
  }
}

/**
 * 标记一次外部读成功。只有 scope=external 且 operation=read 才污染。
 * @param {Object} state createTurnTaint() 返回的状态
 * @param {Object} info { toolName, scope, operation, host }
 * @returns {boolean} 是否本次新增污染
 */
export function markExternalRead(state, info = {}) {
  if (!state || typeof state !== 'object') return false
  const scope = String(info?.scope || '')
  const operation = String(info?.operation || '')
  if (scope !== PRIVACY_SCOPES.EXTERNAL || operation !== 'read') return false

  const source = {
    toolName: String(info.toolName || ''),
    host: String(info.host || '')
  }
  const duplicate = state.sources.some(
    (s) => s.toolName === source.toolName && s.host === source.host
  )
  if (!duplicate) state.sources.push(source)
  const wasTainted = state.tainted
  state.tainted = true
  return !wasTainted
}

/**
 * 对一次写操作做污染决策。
 * @param {Object} state turn 污染状态
 * @param {Object} opts { operation, requiresApproval, unattended }
 * @returns {{action:string, downgraded:boolean, reason:string}}
 *   action: allow | allow-with-warning | propose | block
 */
export function evaluateWriteUnderTaint(state, opts = {}) {
  const operation = String(opts?.operation || '')
  const requiresApproval = !!opts?.requiresApproval
  const unattended = !!opts?.unattended
  const allow = (reason) => ({ action: 'allow', downgraded: false, reason })

  // 非写操作、未污染：不受影响
  if (operation !== 'write') return allow('非写操作，不受 turn 污染影响')
  if (!state?.tainted) return allow('本轮未读取外部内容，写操作按原策略执行')

  const sourceText = formatSources(state)

  if (unattended) {
    return {
      action: 'block',
      downgraded: true,
      reason: `本轮读取过外部内容（${sourceText}），无人值守场景不得执行写操作`
    }
  }
  if (requiresApproval) {
    return {
      action: 'allow-with-warning',
      downgraded: true,
      reason: `本轮读取过外部内容（${sourceText}），写操作须经界面审批后执行`
    }
  }
  return {
    action: 'propose',
    downgraded: true,
    reason: `本轮读取过外部内容（${sourceText}），该写操作降级为提议，本次未执行`
  }
}

/** 供 UI / 日志 / 测试读取的污染摘要 */
export function taintSummary(state) {
  return {
    policyVersion: TAINT_POLICY_VERSION,
    tainted: !!state?.tainted,
    sources: Array.isArray(state?.sources) ? state.sources.map((s) => ({ ...s })) : []
  }
}

function formatSources(state) {
  const sources = Array.isArray(state?.sources) ? state.sources : []
  if (!sources.length) return '外部内容'
  return sources
    .map((s) => (s.host ? `${s.toolName}(${s.host})` : s.toolName))
    .filter(Boolean)
    .join('、')
}

/** 策略说明，供 UI / 文档 / 测试读取 */
export function describeTaintPolicy() {
  return {
    version: TAINT_POLICY_VERSION,
    sourceRule: '仅外部级读操作执行成功后标记；本地 / 内网 / 被拦截的外呼不污染',
    turnBoundary: '每次 invoke 新建状态，新一轮自动清空',
    writeDecisions: [
      { action: 'block', condition: '已污染 + 写操作 + 无人值守', effect: '硬阻断，不执行' },
      { action: 'allow-with-warning', condition: '已污染 + 写操作 + 已在审批链', effect: '保留 HITL 确认并告警' },
      { action: 'propose', condition: '已污染 + 写操作 + 原本静默', effect: '降级为提议，本次不执行' },
      { action: 'allow', condition: '未污染或非写操作', effect: '按原策略执行' }
    ],
    note: '仅覆盖经 tools/registry.js 包装的工具；MCP 工具沿用其自身审批链。'
  }
}
