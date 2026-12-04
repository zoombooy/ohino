/**
 * 本地知识图谱服务层
 * ==================
 * 负责把 SQLite 中的问数元数据与 RAG 父块构建为派生图谱，并提供只读查询。
 * 所有写入只落在本地 ohino.db；不访问外部系统，不改变向量检索与审批链路。
 */

import * as db from '../db.js'
import {
  KG_SOURCE,
  normalizeLabel,
  buildDataqueryGraph,
  buildRagGraph,
  mergeGraphs,
  buildAliasIndex,
  expandNeighbors,
  formatGraphContext
} from './model.js'
import { buildConceptOverview, buildFocusGraph, decorateVisualNode, relationLabel } from './view-model.js'
import { buildDocumentCards, countByGroup, filterCards } from './document-cards.js'
import { exportDocumentGraphMarkdown } from './markdown-export.js'

/** 从本地元数据整体重建图谱切片（幂等） */
export function rebuildKnowledgeGraph({ maxDocs = 300, onProgress = null } = {}) {
  try {
    if (onProgress) onProgress({ phase: 'metadata' })
    const datasources = db.listDataqueryDatasources()
    const schema = db.listDataquerySchemaForIndex([], { includeIgnored: true })
    const tables = schema.map(({ columns, ...rest }) => rest)
    const columns = schema.flatMap(table => (table.columns || []).map(column => ({ ...column, tableId: table.id })))
    const terms = db.listDataqueryTerms({})
    const examples = db.listDataqueryExamples({ verified: true, limit: 500 })

    const dataqueryGraph = buildDataqueryGraph({ datasources, tables, columns, terms, examples })

    if (onProgress) onProgress({ phase: 'documents' })
    const parentDocs = db.listParentDocs({ limit: Math.max(1, Number(maxDocs) || 300) })
    const aliasIndex = buildAliasIndex(dataqueryGraph.nodes, dataqueryGraph.aliases)
    const ragGraph = buildRagGraph({ parentDocs, aliasIndex, maxDocs })

    const graph = mergeGraphs(dataqueryGraph, ragGraph)
    const stats = db.replaceKgGraph(KG_SOURCE, graph)
    if (onProgress) onProgress({ phase: 'done', ...stats })
    return stats
  } catch (e) {
    db.setKgBuildState(KG_SOURCE, { status: 'error', error: e.message })
    throw e
  }
}

/** 从种子节点出发按跳数加载局部子图，避免把整张图谱读进内存 */
function loadSubgraphAroundSeeds(seedIds = [], hops = 1, maxNodes = 200) {
  const nodes = new Map()
  const edges = new Map()
  let frontier = []

  for (const id of seedIds) {
    if (nodes.has(id)) continue
    const node = db.getKgNode(id)
    if (node) { nodes.set(id, node); frontier.push(id) }
  }

  for (let depth = 0; depth < hops && frontier.length && nodes.size < maxNodes; depth += 1) {
    const next = []
    for (const id of frontier) {
      const adjacent = [
        ...db.listKgEdges({ fromId: id, limit: 200 }),
        ...db.listKgEdges({ toId: id, limit: 200 })
      ]
      for (const edge of adjacent) {
        if (!edges.has(edge.id)) edges.set(edge.id, edge)
        const other = edge.fromId === id ? edge.toId : edge.fromId
        if (nodes.has(other)) continue
        const node = db.getKgNode(other)
        if (node) { nodes.set(other, node); next.push(other) }
      }
    }
    frontier = next
  }

  return { nodes: [...nodes.values()], edges: [...edges.values()] }
}

/** 按命中节点就近取证据，避免扫描全表 */
function collectEvidence(nodeIds = [], limit = 100) {
  const result = []
  const seen = new Set()
  for (const id of nodeIds.slice(0, Math.max(limit, 20))) {
    for (const item of db.listKgEvidence({ targetId: id, limit: 2 })) {
      if (seen.has(item.id)) continue
      seen.add(item.id)
      result.push(item)
      if (result.length >= limit) return result
    }
  }
  return result
}

function findSeeds(text, limit = 12) {
  return db.findKgNodesByText(normalizeLabel(text), limit).map(node => node.id)
}

/**
 * 只读图谱查询：按文本或节点 ID 找种子，再扩展一跳/两跳。
 * 返回结构化路径与证据，供 IPC / Agent 工具使用。
 */
export function queryKnowledgeGraph({ query = '', nodeId = '', hops = 1, limit = 50 } = {}) {
  const seedIds = nodeId ? [String(nodeId)] : findSeeds(query, 12)
  const subgraph = loadSubgraphAroundSeeds(seedIds, hops, Math.max(limit * 2, 100))
  const expanded = expandNeighbors(subgraph, seedIds, { hops, limit })
  const evidence = collectEvidence(expanded.nodes.map(item => item.id))

  return {
    query: String(query || ''),
    nodeId: String(nodeId || ''),
    seeds: seedIds,
    nodes: expanded.nodes.map(item => ({ ...item.node, depth: item.depth, path: item.path, relationPath: item.relationPath })),
    edges: expanded.edges,
    paths: expanded.paths,
    evidence,
    context: formatGraphContext(expanded, evidence),
    stats: db.getKgStats(),
    build: db.getKgBuildState(KG_SOURCE)
  }
}

/**
 * 为一段检索文本生成图谱上下文（RAG 增强用）。
 * 图谱未构建或无命中时返回空串，不影响原检索结果。
 */
export function graphContextForText(text, { hops = 1, limit = 12, maxItems = 8 } = {}) {
  const stats = db.getKgStats()
  if (!stats.nodes || !stats.edges) return ''
  const seedIds = findSeeds(text, 12)
  if (!seedIds.length) return ''
  const subgraph = loadSubgraphAroundSeeds(seedIds, hops, Math.max(limit * 2, 60))
  const expanded = expandNeighbors(subgraph, seedIds, { hops, limit })
  const evidence = collectEvidence(expanded.nodes.map(item => item.id))
  return formatGraphContext(expanded, evidence, { maxItems })
}

/** 只读取图谱概览，供界面状态展示 */
export function getKnowledgeGraphStatus() {
  return {
    source: KG_SOURCE,
    stats: db.getKgStats(),
    build: db.getKgBuildState(KG_SOURCE)
  }
}

/** 单个节点的只读别名列表（详情面板用） */
export function getKnowledgeGraphAliases(nodeId = '') {
  return db.listKgAliases({ nodeId: String(nodeId || ''), limit: 100 })
}

/**
 * 图谱可视化数据（只读）
 * 概念优先：overview 展示「业务概念 → 关联表」网络；focus 展示以概念为中心的
 * 「概念 → 字段 → 表」三环结构。字段中文名取自 comment，不再渲染 5000+ 个散点。
 */
export function getKnowledgeGraphVisual({
  query = '', nodeId = '', hops = 2, limit = 80, perKind = 18, mode = 'auto'
} = {}) {
  const stats = db.getKgStats()
  const useFocus = mode === 'focus' || (mode !== 'overview' && (query || nodeId))
  const seedIds = nodeId ? [String(nodeId)] : (useFocus ? findSeeds(query, 12) : [])

  // 只读取关系边：maps_to 承载概念语义，contains 承载表→字段结构
  const mapsTo = db.listKgEdgesByRelation('maps_to')
  const contains = db.listKgEdgesByRelation('contains')

  let nodes = []
  let edges = []
  let groups = []

  if (useFocus) {
    const lookup = new Map()
    for (const id of seedIds) {
      const node = db.getKgNode(id)
      if (node) lookup.set(id, node)
    }
    // 概念名命中时优先聚焦概念节点，避免落到同名字段
    const conceptSeeds = [...lookup.values()].filter(node => ['term', 'entity'].includes(node.kind))
    const focusedSeeds = (conceptSeeds.length ? conceptSeeds : [...lookup.values()]).map(node => node.id).slice(0, 3)
    for (const edge of mapsTo) {
      if (!focusedSeeds.includes(edge.fromId)) continue
      for (const id of [edge.toId]) if (!lookup.has(id)) { const n = db.getKgNode(id); if (n) lookup.set(id, n) }
    }
    for (const edge of contains) {
      if (![...lookup.keys()].includes(edge.toId)) continue
      if (!lookup.has(edge.fromId)) { const n = db.getKgNode(edge.fromId); if (n) lookup.set(edge.fromId, n) }
    }
    const built = buildFocusGraph({ seedIds: focusedSeeds, mapsTo, contains, nodeLookup: lookup })
    nodes = built.nodes.slice(0, Math.max(20, Math.min(limit * 2, 180)))
    const ids = new Set(nodes.map(node => node.id))
    edges = built.edges.filter(edge => ids.has(edge.fromId) && ids.has(edge.toId))
    groups = [
      { ring: 0, kinds: ['term', 'entity'], label: '业务概念' },
      { ring: 1, kinds: ['column'], label: '关联字段' },
      { ring: 2, kinds: ['table'], label: '物理表' }
    ]
  } else {
    const concepts = db.listKgNodes({ kind: 'term', limit: 60 })
    concepts.push(...db.listKgNodes({ kind: 'entity', limit: 20 }))
    const built = buildConceptOverview({ concepts, mapsTo, contains })
    const tableNodes = built.tableRefs.map(([id, conceptIds]) => {
      const node = db.getKgNode(id)
      return node ? decorateVisualNode({ ...node, ring: 1, conceptCount: conceptIds.size }) : null
    }).filter(Boolean)
    nodes = [...built.nodes.map(node => ({ ...node, ring: 0 })), ...tableNodes]
    // 概念—表二部图边数会爆炸（10 概念 × 12 表），按每个概念最多保留 4 条最强关联
    edges = built.edges.filter(edge => edge.kind === 'link')
    const perConcept = new Map()
    edges = edges.filter(edge => {
      const count = perConcept.get(edge.fromId) || 0
      if (count >= 4) return false
      perConcept.set(edge.fromId, count + 1)
      return true
    })
    groups = [
      { ring: 0, kinds: ['term', 'entity'], label: '业务概念' },
      { ring: 1, kinds: ['table'], label: '关联表' }
    ]
  }

  const evidence = collectEvidence(nodes.filter(node => ['term', 'entity', 'table'].includes(node.kind)).slice(0, 30).map(node => node.id), 40)
  return {
    mode: useFocus ? 'focus' : 'overview',
    query: String(query || ''),
    nodeId: String(nodeId || ''),
    seeds: seedIds,
    nodes,
    edges: edges.map(edge => ({ ...edge, relationText: relationLabel(edge.relation) })),
    evidence,
    groups,
    stats,
    build: db.getKgBuildState(KG_SOURCE)
  }
}

/**
 * 文档知识库（只读）：把 RAG 父块聚合成文档卡片，附带图谱抽取的概念与证据。
 * 这是知识库的主视图——文档是一等公民，数据库元数据只是其中一种证据来源。
 */
export function getDocumentLibrary({ keyword = '', group = 'all', mode = 'hybrid', limit = 200 } = {}) {
  const parentDocs = db.listParentDocs({ limit: 1000 })

  // document 节点及其 mentions 边（文档 → 概念）
  const documentNodes = db.listKgNodes({ kind: 'document', limit: 500 })
  const nodeIndex = new Map(documentNodes.map(node => [String(node.sourcePath || ''), node]))
  const mentions = db.listKgEdges({ relation: 'mentions', limit: 1000 })

  const nodesById = new Map(documentNodes.map(node => [node.id, node]))
  for (const edge of mentions) {
    if (!nodesById.has(edge.toId)) {
      const node = db.getKgNode(edge.toId)
      if (node) nodesById.set(edge.toId, decorateVisualNode(node))
    }
  }

  const evidenceByNode = new Map()
  for (const node of documentNodes) {
    const rows = db.listKgEvidence({ targetId: node.id, limit: 20 })
    if (rows.length) evidenceByNode.set(node.id, rows)
  }

  const cards = buildDocumentCards({
    parentDocs,
    nodeIndex,
    conceptEdges: mentions,
    nodesById,
    evidenceByNode,
    cardLimit: Math.max(1, Math.min(limit, 500))
  })
  return {
    cards: filterCards(cards, { keyword, group, mode }),
    counts: countByGroup(cards),
    total: cards.length,
    indexedDocs: db.getFileStatusByKbType('personal').length + db.getFileStatusByKbType('local').length
  }
}

/**
 * 事实的失效 / 替代历史（只读）。
 * kg_facts 本身是双时态：validFrom/validTo 表达「何时为真」，observedAt 表达
 * 「何时得知」，supersededBy 指向替代事实。这里沿时间线摊开，供详情抽屉回溯。
 */
function buildFactHistory(subjectId = '') {
  if (!subjectId) return []
  const rows = db.listKgFacts({ subjectId, activeOnly: false, limit: 100 }) || []
  return rows
    .map(fact => ({
      id: fact.id,
      predicate: fact.predicate,
      object: fact.object,
      validFrom: fact.validFrom || '',
      validTo: fact.validTo || '',
      observedAt: fact.observedAt || '',
      supersededBy: fact.supersededBy || '',
      state: (fact.validTo || fact.supersededBy) ? 'superseded' : 'active',
      createdAt: fact.createdAt || ''
    }))
    .sort((a, b) => (b.observedAt || b.createdAt || '').localeCompare(a.observedAt || a.createdAt || ''))
}

/** 单篇文档详情（只读）：卡片 + 全部证据 + 关联文档 + 事实失效历史 */
export function getDocumentDetail({ nodeId = '', sourcePath = '' } = {}) {
  const library = getDocumentLibrary({ limit: 500 })
  const card = library.cards.find(item => item.nodeId === nodeId && nodeId)
    || library.cards.find(item => item.sourcePath === sourcePath && sourcePath)
    || null
  if (!card) return null
  const evidence = card.nodeId ? db.listKgEvidence({ targetId: card.nodeId, limit: 40 }) : []
  // 证据没有单独保存路径时，回退到所属文档路径，保证「点回原文」始终可用
  const evidenceWithPath = evidence.map(item => ({
    ...item,
    sourcePath: item.sourcePath || card.sourcePath
  }))
  const related = library.cards.filter(item => card.relatedIds.includes(item.id))
  return {
    ...card,
    evidence: evidenceWithPath,
    related,
    factHistory: buildFactHistory(card.nodeId)
  }
}

/** 导出为 Obsidian 风格双链 Markdown（纯本地明文，无外部依赖） */
export function exportDocumentGraph({ generatedAt = '' } = {}) {
  const library = getDocumentLibrary({ limit: 500 })
  const exported = exportDocumentGraphMarkdown(library.cards, { generatedAt })
  return {
    ...exported,
    stats: { ...exported.stats, indexedDocs: library.indexedDocs }
  }
}
