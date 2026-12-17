/**
 * 营造 · 实时施工桥接（主进程侧）
 * ============================================================
 * 让 AI 工具在执行过程中，把结构化成果以「增量 op 流」推给渲染层的营造画布，
 * 画布随产出实时生长，而不是等一份完整蓝图生成后再用定时器回放。
 *
 * 用法（工具 handler 内，ctx 为 ToolContext）：
 *   const sink = ensureConstructionSink(ctx)
 *   sink.begin('做一个设备借用系统', views)
 *   sink.op({ op: 'setPlan', plan, views })
 *   sink.op({ op: 'addComponent', id, stageId, viewId, component, props, action })
 *   sink.ops([op1, op2, ...])   // 一次产出多个组件
 *   sink.ok()                    // 施工完成
 *
 * 设计约束（与营造蓝图契约一致）：
 *  - 只发纯 JSON，渲染器不执行代码；
 *  - component 必须落在 COMPONENT_CATALOG 目录内（渲染层会校验收窄）；
 *  - 每条 op 带 seq 序号，渲染层据此去重、排序；
 *  - 无 mainWindow / emit 时静默降级，不影响工具本身。
 */

import {
  CONSTRUCTION_BEGIN,
  CONSTRUCTION_OP,
  CONSTRUCTION_DONE
} from '../events.js'

const SINK_KEY = '__constructionSink'

/**
 * 取得（或惰性创建）绑定在该工具上下文上的施工 sink。
 * 复用 ctx.emit，因此自动继承 mainWindow.webContents.send 的转发路径。
 */
export function ensureConstructionSink(ctx) {
  if (!ctx) return noopSink()
  if (ctx[SINK_KEY]) return ctx[SINK_KEY]

  const emit = typeof ctx.emit === 'function'
    ? ctx.emit
    : (event, payload) => ctx.mainWindow?.webContents?.send(event, payload)

  const requestId = ctx.requestId || ''
  const sink = createConstructionSink({ emit, requestId })
  try { Object.defineProperty(ctx, SINK_KEY, { value: sink, configurable: true }) } catch (_e) { /* ignore */ }
  return sink
}

/** 创建一个施工事件发射器 */
export function createConstructionSink({ emit, requestId = '' } = {}) {
  const send = typeof emit === 'function' ? emit : () => {}
  let started = false
  let seq = 0

  function begin(request = '', views = [], meta = {}) {
    started = true
    seq = 0
    send(CONSTRUCTION_BEGIN, {
      requestId,
      request,
      views: Array.isArray(views) ? views : [],
      ...meta,
      ts: Date.now()
    })
  }

  function op(payload) {
    if (!payload || typeof payload !== 'object') return
    // 未显式 begin 时自动开一场，保证工具单独调用也能看到画面
    if (!started) begin(payload.request || '')
    seq += 1
    send(CONSTRUCTION_OP, {
      requestId,
      seq,
      op: payload,
      ts: Date.now()
    })
  }

  function ops(list) {
    if (!Array.isArray(list)) return
    for (const item of list) op(item)
  }

  function ok(summary = '') {
    started = false
    send(CONSTRUCTION_DONE, {
      requestId,
      opCount: seq,
      summary,
      ts: Date.now()
    })
  }

  return { begin, op, ops, ok, get seq() { return seq }, get started() { return started } }
}

function noopSink() {
  return { begin() {}, op() {}, ops() {}, ok() {}, seq: 0, started: false }
}
