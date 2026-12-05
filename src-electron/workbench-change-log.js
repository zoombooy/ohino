/**
 * 工作台写入变更记录（只读聚合 + 撤销单构造）
 * ==========================================
 * 硬约束：
 * - 不访问外部系统，不执行任何写操作；
 * - 「撤销」只生成一条待审批的 report_undo 动作，绝不自动回写 OA；
 * - 对同一次已执行报工，最多保留一张有效撤销单，避免重复提交。
 */

const ACTIVE_UNDO_STATUSES = new Set(['pending_approval', 'approved', 'success'])

function parseRecords(action) {
  const records = action?.payload?.records
  return Array.isArray(records) ? records : []
}

export function isExecutedReport(action) {
  return Boolean(
    action &&
    action.type === 'report' &&
    action.status === 'success' &&
    action.result?.executed === true
  )
}

export function isUndoAction(action) {
  return Boolean(action && action.type === 'report_undo')
}

export function undoStateOf(actions, targetActionId) {
  const list = Array.isArray(actions) ? actions : []
  const undo = list.find((action) => isUndoAction(action) && action.payload?.targetActionId === targetActionId)
  if (!undo) return null
  return {
    actionId: undo.id,
    status: undo.status,
    active: ACTIVE_UNDO_STATUSES.has(undo.status),
    createdAt: undo.createdAt || ''
  }
}

/**
 * 把审批动作投影成用户可读的「最近变更」。
 * 只收录真正执行成功的报工，待审批 / 拒绝 / 失败不混入变更列表。
 */
export function buildChangeEntries(actions = [], connectors = []) {
  const connectorNames = new Map(
    (Array.isArray(connectors) ? connectors : [])
      .filter(Boolean)
      .map((connector) => [connector.id, connector.name || connector.id])
  )
  const source = Array.isArray(actions) ? actions : []

  return source
    .filter(isExecutedReport)
    .map((action) => {
      const undo = undoStateOf(source, action.id)
      const records = parseRecords(action)
      const results = Array.isArray(action.result?.results) ? action.result.results : []
      return {
        id: `change:${action.id}`,
        actionId: action.id,
        connectorId: action.connectorId,
        connectorName: connectorNames.get(action.connectorId) || action.connectorId || '',
        title: action.title || '报工',
        records,
        results,
        at: action.completedAt || action.result?.executedAt || action.createdAt || '',
        canUndo: !undo?.active,
        undo
      }
    })
    .sort((a, b) => String(b.at).localeCompare(String(a.at)))
}

/**
 * 构造撤销单 payload。before/after 只保留结构摘要，不复制凭据或会话 token。
 */
export function buildUndoPayload(action, reason = '') {
  if (!isExecutedReport(action)) throw new Error('只有执行成功的报工才能生成撤销单')
  const records = parseRecords(action)
  if (!records.length) throw new Error('原报工动作没有可撤销的记录')

  const results = Array.isArray(action.result?.results) ? action.result.results : []
  const before = results.map((item) => ({
    billId: item.billId || '',
    date: item.date || '',
    beforeState: item.result?.beforeState || null
  }))
  const after = results.map((item) => ({
    billId: item.billId || '',
    date: item.date || '',
    afterState: item.result?.afterState || null
  }))

  return {
    kind: 'report_undo',
    targetActionId: action.id,
    records,
    before,
    after,
    reason: String(reason || '').trim().slice(0, 200)
  }
}
