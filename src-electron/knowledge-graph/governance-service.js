/**
 * 知识治理服务层
 * ==============
 * 所有治理写入只落在本地 ohino.db；Agent 工具只读，写操作需经 UI 显式确认。
 * 不访问 OA / 外部系统，不改变现有审批门。
 */

import * as db from '../db.js'
import {
  buildFactVersion,
  detectFactConflicts,
  detectAliasConflicts,
  planEntityMerge,
  buildResolution,
  formatGovernanceContext
} from './governance.js'

/** 概览：给治理面板显示计数与最近冲突 */
export function getGovernanceStatus() {
  const count = (sql) => (db.queryAllRaw(sql)[0]?.c || 0)
  return {
    facts: count('SELECT COUNT(*) AS c FROM kg_facts'),
    conflicts: count('SELECT COUNT(*) AS c FROM kg_conflicts'),
    openConflicts: count("SELECT COUNT(*) AS c FROM kg_conflicts WHERE status = 'open'"),
    reviews: count('SELECT COUNT(*) AS c FROM kg_reviews'),
    decisions: count('SELECT COUNT(*) AS c FROM kg_decisions'),
    recentConflicts: db.listKgConflicts({ limit: 5 })
  }
}

/** 只读查询：治理面板与 Agent 工具共用 */
export function queryGovernance({ subjectId = '', conflictId = '', status = '', limit = 50 } = {}) {
  const conflicts = db.listKgConflicts({ status: status || undefined, subjectId: subjectId || undefined, limit })
  const facts = subjectId
    ? db.listKgFacts({ subjectId, limit })
    : db.listKgFacts({ activeOnly: true, limit })
  const decisions = db.listKgDecisions({ limit })
  const reviews = conflictId ? db.listKgReviews({ conflictId, limit }) : []
  return {
    conflicts,
    facts,
    decisions,
    reviews,
    context: formatGovernanceContext({ conflicts, facts, decisions })
  }
}

/** 扫描本地事实与别名，生成冲突候选（写本地冲突表，不改事实） */
export function detectGovernanceConflicts({ maxFacts = 500, maxNodes = 500, maxAliases = 2000 } = {}) {
  const facts = db.listKgFacts({ limit: maxFacts })
  const nodes = db.listKgNodes({ limit: maxNodes })
  const aliases = db.listKgAliases({ limit: maxAliases })
  const candidates = [
    ...detectFactConflicts(facts),
    ...detectAliasConflicts(aliases, nodes)
  ]
  let created = 0
  for (const item of candidates) {
    if (db.getKgConflict(item.id)) continue
    db.upsertKgConflict(item)
    created += 1
  }
  return { scanned: { facts: facts.length, nodes: nodes.length, aliases: aliases.length }, candidates: candidates.length, created }
}

/** 显式写入一个事实版本；调用方需先取得用户确认 */
export function recordFactVersion(input = {}) {
  const fact = buildFactVersion(input)
  const existing = db.listKgFacts({ subjectId: fact.subjectId, predicate: fact.predicate, limit: 50 })
  const current = existing.find(item => item.object === fact.object && !item.validTo && !item.supersededBy)
  if (current) return { fact: current, deduped: true }
  const saved = db.upsertKgFact(fact)
  db.upsertKgDecision({
    id: `decision-fact-${saved.id}`,
    targetType: 'fact',
    targetId: saved.id,
    action: 'record',
    rationale: input.rationale || `记录事实 ${fact.predicate} = ${fact.object}`,
    actor: input.actor || 'local-user',
    metadata: { observedAt: saved.observedAt, validFrom: saved.validFrom }
  })
  return { fact: saved, deduped: false }
}

/** 复核冲突：写入复核记录、决策账本，并按裁决把旧事实标记为被替代 */
export function reviewConflict({ conflictId = '', decision = 'accept_a', note = '', actor = 'local-user' } = {}) {
  const conflict = db.getKgConflict(conflictId)
  if (!conflict) throw new Error('冲突不存在')
  if (conflict.status !== 'open') throw new Error('冲突已处理')
  const resolution = buildResolution({ conflict, decision, note, actor })
  const review = db.upsertKgReview(resolution.review)
  const record = db.upsertKgDecision(resolution.decisionRecord)
  if (resolution.supersedeId && ['accept_a', 'accept_b', 'supersede'].includes(decision)) {
    db.supersedeKgFact(resolution.supersedeId, {
      validTo: new Date().toISOString(),
      supersededBy: decision === 'accept_b' ? conflict.candidateA : conflict.candidateB
    })
  }
  const updated = db.upsertKgConflict({ ...conflict, ...resolution.conflictPatch })
  return { conflict: updated, review, decision: record }
}

/** 实体合并：只改本地图谱，写别名、禁用源节点并记入决策账本 */
export function mergeEntities({ sourceIds = [], targetId = '', rationale = '', actor = 'local-user' } = {}) {
  const plan = planEntityMerge({ sourceIds, targetId, rationale, actor, nodes: db.listKgNodes({ limit: 500 }) })
  for (const alias of plan.aliases) {
    db.upsertKgAlias({
      nodeId: alias.nodeId,
      alias: alias.alias,
      source: 'governance_merge',
      sourceId: alias.sourceId
    })
  }
  for (const nodeId of plan.disableNodeIds) {
    const node = db.getKgNode(nodeId)
    if (node) db.upsertKgNode({ ...node, enabled: false })
  }
  const decision = db.upsertKgDecision(plan.decision)
  return { plan, decision }
}
