/**
 * 知识治理纯函数模型
 * ==================
 * 参考 utopia 的双时态事实模型，但不引入其 Rust/Postgres 服务：
 *   - validFrom / validTo：事实在世界中的有效期
 *   - observedAt：系统首次认知到该事实的时间
 *   - supersededBy：替代事实 ID，形成版本链
 * 冲突检测、实体合并计划全部是纯函数，不访问数据库 / 网络 / 外部系统。
 */

import { normalizeLabel } from './model.js'

/** 稳定事实 ID：同一 subject + predicate + object + 来源只生成一条事实 */
export function factId(fact = {}) {
  const parts = ['fact', fact.subjectId, fact.predicate, fact.object, fact.source || 'local', fact.sourceId || '']
    .filter(part => part !== undefined && part !== null && part !== '')
    .map(String)
  // 使用与图谱一致的确定性散列，避免依赖 crypto 在渲染进程可用
  let hash = 2166136261
  const input = parts.join('|')
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return `kgfact-${(hash >>> 0).toString(16).padStart(8, '0')}`
}

export function isActiveFact(fact = {}, now = new Date().toISOString()) {
  if (!fact || fact.validTo || fact.supersededBy) return false
  if (fact.validFrom && String(fact.validFrom) > String(now)) return false
  return true
}

/** 创建一个事实版本；observedAt 默认取当前时间，显式给出以支持回放 */
export function buildFactVersion({
  subjectId, predicate, object, objectId = null,
  validFrom = null, validTo = null, observedAt = null,
  confidence = 1, source = 'governance:local', sourceId = '', attrs = {}
} = {}) {
  if (!subjectId || !predicate || !object) throw new Error('事实缺少 subjectId/predicate/object')
  return {
    id: factId({ subjectId, predicate, object, source, sourceId }),
    subjectId: String(subjectId),
    predicate: String(predicate),
    object: String(object),
    objectId: objectId ? String(objectId) : null,
    validFrom: validFrom || null,
    validTo: validTo || null,
    observedAt: observedAt || new Date().toISOString(),
    supersededBy: null,
    confidence: Number.isFinite(confidence) ? confidence : 1,
    source: String(source),
    sourceId: String(sourceId),
    attrs: { ...attrs }
  }
}

/**
 * 冲突检测：同一主体 + 谓词存在多条当前有效且值不同的事实。
 * 这是 utopia 式"事实不可同时为真"的本地简化版，不做外部仲裁。
 */
export function detectFactConflicts(facts = [], { limit = 100 } = {}) {
  const groups = new Map()
  const now = new Date().toISOString()
  for (const fact of facts) {
    if (!isActiveFact(fact, now)) continue
    const key = `${fact.subjectId}|${fact.predicate}`
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(fact)
  }
  const conflicts = []
  for (const [key, group] of groups) {
    const values = new Map()
    for (const fact of group) {
      const existing = values.get(fact.object)
      if (!existing || String(fact.observedAt || '') > String(existing.observedAt || '')) {
        values.set(fact.object, fact)
      }
    }
    if (values.size < 2) continue
    const candidates = [...values.values()]
    for (let i = 0; i < candidates.length && conflicts.length < limit; i += 1) {
      for (let j = i + 1; j < candidates.length && conflicts.length < limit; j += 1) {
        const a = candidates[i]
        const b = candidates[j]
        conflicts.push({
          id: `conflict-${factId(a).slice(6)}-${factId(b).slice(6)}`,
          subjectId: a.subjectId,
          predicate: a.predicate,
          candidateA: a.id,
          candidateB: b.id,
          conflictType: 'fact',
          severity: a.predicate === 'maps_to' ? 'high' : 'medium',
          summary: `${a.object} ↔ ${b.object}`,
          detection: {
            observedA: a.observedAt,
            observedB: b.observedAt,
            sources: [a.source, b.source]
          },
          status: 'open'
        })
      }
    }
  }
  return conflicts
}

/** 别名冲突：同一归一化别名指向不同节点，提示可能的实体重复 */
export function detectAliasConflicts(aliases = [], nodes = [], { limit = 60 } = {}) {
  const nodeMap = new Map(nodes.map(node => [String(node.id), node]))
  const groups = new Map()
  for (const alias of aliases) {
    const key = String(alias.normalizedAlias || normalizeLabel(alias.alias || '')).trim()
    if (!key || !nodeMap.has(String(alias.nodeId))) continue
    if (!groups.has(key)) groups.set(key, new Set())
    groups.get(key).add(String(alias.nodeId))
  }
  const conflicts = []
  for (const [key, ids] of groups) {
    if (ids.size < 2 || conflicts.length >= limit) continue
    const sorted = [...ids].sort()
    const a = sorted[0]
    const b = sorted[1]
    conflicts.push({
      id: `conflict-alias-${key.slice(0, 24)}`,
      subjectId: a,
      predicate: 'same_alias',
      candidateA: a,
      candidateB: b,
      conflictType: 'alias',
      severity: 'medium',
      summary: `${nodeMap.get(a)?.label || a} ≈ ${nodeMap.get(b)?.label || b}（别名 ${key}）`,
      detection: { alias: key, candidates: sorted },
      status: 'open'
    })
  }
  return conflicts
}

/**
 * 实体合并计划：把 sourceIds 归并到 targetId。
 * 返回需要写入的别名、需要禁用的节点与决策账本条目；由 service 层显式执行。
 */
export function planEntityMerge({ sourceIds = [], targetId = '', rationale = '', actor = 'local-user', nodes = [] } = {}) {
  const target = String(targetId || '')
  if (!target) throw new Error('合并缺少目标实体')
  const labelMap = new Map(nodes.map(node => [String(node.id), node.label]))
  const sources = [...new Set(sourceIds.map(String))].filter(id => id && id !== target)
  if (!sources.length) throw new Error('合并缺少源实体')

  const aliases = []
  for (const id of sources) {
    const label = labelMap.get(id)
    if (label) aliases.push({ nodeId: target, alias: label, sourceId: id })
  }
  return {
    targetId: target,
    sourceIds: sources,
    aliases,
    disableNodeIds: sources,
    decision: {
      id: `merge-${target}-${sources.join('-')}`,
      targetType: 'entity',
      targetId: target,
      action: 'merge',
      rationale: rationale || `合并 ${sources.length} 个重复实体到 ${labelMap.get(target) || target}`,
      actor,
      metadata: { sourceIds: sources }
    }
  }
}

/** 复核决定：把人工裁决转成事实版本与冲突更新 */
export function buildResolution({
  conflict, decision = 'accept_a', note = '', actor = 'local-user', now = new Date().toISOString()
} = {}) {
  if (!conflict?.id) throw new Error('复核缺少冲突 ID')
  const accepted = decision === 'accept_b' ? conflict.candidateB : conflict.candidateA
  const rejected = decision === 'accept_b' ? conflict.candidateA : conflict.candidateB
  return {
    review: {
      id: `review-${conflict.id}-${now}`,
      conflictId: conflict.id,
      decision,
      reviewer: actor,
      note: note || null
    },
    conflictPatch: {
      status: decision === 'dismiss' ? 'dismissed' : 'resolved',
      resolution: decision,
      resolvedAt: now
    },
    supersedeId: rejected,
    decisionRecord: {
      id: `decision-${conflict.id}-${now}`,
      targetType: 'conflict',
      targetId: conflict.id,
      action: decision,
      rationale: note || null,
      actor,
      metadata: { accepted, rejected }
    }
  }
}

/** 输出给 Agent 的治理上下文，避免把整张表塞进提示词 */
export function formatGovernanceContext({ conflicts = [], facts = [], decisions = [], maxItems = 8 } = {}) {
  const lines = []
  if (conflicts.length) {
    lines.push('【待复核冲突】')
    for (const item of conflicts.slice(0, maxItems)) {
      lines.push(`- ${item.id} ${item.summary || ''}（${item.status}）`)
    }
  }
  if (facts.length) {
    lines.push('【当前有效事实】')
    for (const fact of facts.slice(0, maxItems)) {
      lines.push(`- ${fact.subjectId} ${fact.predicate} = ${fact.object}（认知于 ${fact.observedAt || '未知'}）`)
    }
  }
  if (decisions.length) {
    lines.push('【最近决策】')
    for (const item of decisions.slice(0, maxItems)) {
      lines.push(`- ${item.action} ${item.targetId}：${item.rationale || '无说明'}`)
    }
  }
  return lines.join('\n')
}
