/**
 * 工作台能力画像执行入口
 * =====================
 * 把 confirmed 画像里的能力调用，路由到真实执行链路：
 *   - 只读能力（access=read）：按 intent 走适配器查询；未命中适配器时明确 available:false，绝不编造。
 *   - 写入能力（access=write）：一律先生成本地待审批动作（requestAction），绝不直接执行。
 *
 * 安全边界（不可弱化）：
 *   1. 能力必须来自该连接器 confirmed 画像，调用方传入的 capabilityId 必须能精确匹配，不接受临时构造的能力。
 *   2. 写操作即使被画像标记为 write，也只能落到 requestAction 的待审批状态，由工作台审批链路决定是否执行。
 *   3. 返回给前端 / Agent 的结果只含业务数据，不含任何凭据。
 */

import * as db from './db.js'
import { requestAction } from './workbench.js'
import { queryReports } from './workbench.js'

const READ_INTENTS = new Set(['inspect', 'checkin', 'report', 'claim'])

/** 从 confirmed 画像里取能力；画像未确认或能力 ID 不匹配时返回 null */
function resolveConfirmedCapability(connectorId, capabilityId) {
  if (!connectorId || !capabilityId) return null
  const profile = db.getWorkbenchProfile(connectorId)
  if (!profile || profile.status !== 'confirmed') return null
  const cap = (profile.capabilities || []).find(c => c && c.id === capabilityId)
  return cap || null
}

/**
 * 从 confirmed 画像里列出可执行能力（只读元信息，不含凭据）。
 */
export function listExecutableCapabilities(connectorId) {
  const profile = db.getWorkbenchProfile(connectorId)
  if (!profile || profile.status !== 'confirmed') return { ok: false, error: '没有已确认的能力画像' }
  return {
    ok: true,
    connectorId,
    systemType: profile.systemType,
    capabilities: (profile.capabilities || []).map(c => ({
      id: c.id,
      name: c.name,
      description: c.description,
      access: c.access,
      intent: c.intent
    }))
  }
}

/**
 * 调用一个已确认能力。
 * @param {{ connectorId: string, capabilityId: string, days?: number }} args
 * @returns {Promise<{ok:boolean, ...}>}
 */
export async function invokeCapability(args = {}) {
  const { connectorId, capabilityId } = args
  const connector = connectorId ? db.getWorkbenchConnector(connectorId) : null
  if (!connector) return { ok: false, error: '连接器不存在' }

  const cap = resolveConfirmedCapability(connectorId, capabilityId)
  if (!cap) {
    // 区分「画像未确认」与「能力 ID 不匹配」：后者常见于把 intent 当成 capabilityId。
    // 给出真实 ID 列表，避免模型再次猜测并误导用户去点「确认画像」。
    const profile = db.getWorkbenchProfile(connectorId)
    if (!profile || profile.status !== 'confirmed') {
      return { ok: false, error: '该系统还没有已确认的能力画像。请到工作台为该系统的能力画像点「确认画像」后再试。' }
    }
    const ids = (profile.capabilities || []).map(c => c && c.id).filter(Boolean)
    return {
      ok: false,
      error: `能力 ID「${capabilityId}」不存在（不可用 intent 代替 ID）。该系统已确认的能力 ID：${ids.join('、') || '无'}。请先用 get_workbench_capabilities 获取真实 ID 再调用。`
    }
  }

  // 写入能力：只生成待审批动作，绝不执行
  if (cap.access === 'write') {
    const type = ['checkin', 'report', 'claim', 'develop'].includes(cap.intent) ? cap.intent : 'custom'
    const action = requestAction({
      connectorId,
      type: type === 'custom' ? 'develop' : type,
      title: connector.name,
      payload: {
        source: 'capability_ui',
        capabilityId: cap.id,
        capabilityName: cap.name,
        prompt: cap.suggestedPrompt,
        note: '由能力画像的生成式 UI 按钮生成，仅待审批，未写入第三方系统。'
      }
    })
    return {
      ok: true,
      submitted: false,
      access: 'write',
      capabilityId: cap.id,
      actionId: action.id,
      message: `「${cap.name}」是写操作，已生成待审批动作（ID: ${action.id}），尚未写入 ${connector.name}。请到工作台审批。`
    }
  }

  // 只读能力：按 intent 路由到真实适配器查询
  if (!READ_INTENTS.has(cap.intent)) {
    return {
      ok: false,
      available: false,
      capabilityId: cap.id,
      reason: `能力「${cap.name}」的意图 ${cap.intent} 没有只读执行器，无法获取真实数据，请勿编造。`
    }
  }

  // 报工查询：走已有适配器真实查询链路
  if (cap.intent === 'report') {
    const days = Math.min(31, Math.max(1, Number(args.days) || 7))
    const result = await queryReports({ connectorId, days })
    if (!result.available) {
      return { ok: false, available: false, capabilityId: cap.id, reason: result.reason }
    }
    return {
      ok: true,
      available: true,
      access: 'read',
      capabilityId: cap.id,
      kind: 'report',
      source: result.source,
      window: result.window,
      records: result.records,
      totalPending: result.totalPending,
      hint: result.hint
    }
  }

  // 任务 / 签到 / 签收类只读查询：走适配器同步后的本地真实缓存，不编造。
  // 适配器登录失败（未配置账号密码等）属于「取不到真实数据」，明确返回失败，不抛异常给 UI。
  const workbench = await import('./workbench.js')
  let sync
  try {
    sync = await workbench.syncTasks({ connectorId })
  } catch (e) {
    return {
      ok: false,
      available: false,
      capabilityId: cap.id,
      reason: `能力「${cap.name}」无法获取真实数据：${e.message}。请到工作台确认账号凭据与登录状态，不要编造数据。`
    }
  }
  const tasks = db.listWorkbenchTasks({ connectorId })
  return {
    ok: true,
    available: true,
    access: 'read',
    capabilityId: cap.id,
    kind: 'tasks',
    source: sync.stub ? 'local_cache' : `adapter:${sync.adapterId}`,
    stub: !!sync.stub,
    message: sync.stub ? sync.message : undefined,
    tasks
  }
}
