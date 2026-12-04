/**
 * 图谱可视化视图模型（纯函数）
 * ============================
 * 把 SQLite 里的原始节点/边转换成适合人类阅读的探索结构：
 * - 显示名优先取中文业务注释（comment / businessName），技术名降为副标签
 * - overview：概念 + 相关表构成的二部网络，突出业务概念
 * - focus：以概念为中心的「概念 → 字段 → 表」三环结构
 * 不访问数据库、不修改图谱语义，便于单测。
 */

const CAP_OVERVIEW_TABLES = 12
const CAP_FOCUS_COLUMNS = 18
const CAP_FOCUS_TABLES = 10
const SNIPPET_LENGTH = 46

function asText(value) {
  return value == null ? '' : String(value).trim()
}

function snippet(text, length = SNIPPET_LENGTH) {
  const clean = asText(text).replace(/\s+/g, ' ')
  return clean.length > length ? `${clean.slice(0, length)}…` : clean
}

/**
 * 为节点补充人类可读的显示信息。
 * term 用自身 label（现场就是高质量中文名）；column/table 优先用 comment。
 */
export function decorateVisualNode(node) {
  const attrs = node.attrs || {}
  const kind = asText(node.kind).toLowerCase()
  let displayName = asText(node.label)
  let subtitle = ''
  let description = ''

  if (kind === 'term' || kind === 'entity') {
    displayName = asText(node.label)
    description = asText(attrs.definition)
    subtitle = snippet(description) || asText(attrs.termKind)
  } else if (kind === 'column') {
    displayName = asText(attrs.comment) || asText(attrs.businessName) || asText(node.label)
    subtitle = asText(attrs.columnName || node.label)
    if (attrs.dataType) subtitle += ` · ${attrs.dataType}`
    description = asText(attrs.description) || asText(attrs.comment)
  } else if (kind === 'table') {
    displayName = asText(attrs.comment) || asText(attrs.businessName) || asText(node.label)
    subtitle = asText(attrs.tableName || node.label)
    if (attrs.schemaName) subtitle = `${attrs.schemaName}.${subtitle}`
    description = asText(attrs.description)
  } else if (kind === 'example') {
    displayName = asText(node.label)
    subtitle = '已验证 SQL 样例'
  } else if (kind === 'document') {
    displayName = asText(node.label)
    subtitle = '知识库文档'
  }

  return {
    ...node,
    displayName: displayName || asText(node.label),
    subtitle,
    description,
    summary: snippet(description || subtitle)
  }
}

export function relationLabel(relation) {
  return {
    maps_to: '映射字段',
    contains: '包含字段',
    mentions: '文档提及',
    co_occurs: '共同表',
    fk: '外键关联'
  }[asText(relation)] || asText(relation) || '关联'
}

/**
 * 从概念出发构造概览二部网络：概念 → 相关表。
 * 表名取中文注释，概念取自身中文名；表按被多少概念引用排序。
 */
export function buildConceptOverview({ concepts = [], mapsTo = [], contains = [] }) {
  const termNodes = concepts.filter(node => ['term', 'entity'].includes(asText(node.kind).toLowerCase()))
  const columnById = new Map(contains.map(edge => [edge.toId, edge.fromId]))
  const conceptsByTable = new Map()
  const columnHits = new Map()

  for (const edge of mapsTo) {
    const tableId = columnById.get(edge.toId)
    if (!tableId) continue
    if (!conceptsByTable.has(tableId)) conceptsByTable.set(tableId, new Set())
    conceptsByTable.get(tableId).add(edge.fromId)
    columnHits.set(edge.fromId, (columnHits.get(edge.fromId) || 0) + 1)
  }

  const tableNodes = [...conceptsByTable.entries()]
    .sort((a, b) => b[1].size - a[1].size)
    .slice(0, CAP_OVERVIEW_TABLES)

  const nodes = termNodes.map(node => decorateVisualNode({
    ...node,
    conceptStats: { columns: columnHits.get(node.id) || 0, tables: [...conceptsByTable.values()].filter(set => set.has(node.id)).length }
  }))

  const edges = []
  const nodeIds = new Set(nodes.map(node => node.id))
  for (const [tableId, conceptIds] of tableNodes) {
    edges.push({ id: `overview-table-${tableId}`, kind: 'table', tableId })
    for (const conceptId of conceptIds) {
      if (!nodeIds.has(conceptId)) continue
      edges.push({ id: `overview-${conceptId}-${tableId}`, fromId: conceptId, toId: tableId, relation: 'maps_to', kind: 'link' })
    }
  }
  return { nodes, tableRefs: tableNodes, edges }
}

/**
 * 概念聚焦视图：中心概念 + 一跳字段 + 字段所属表。
 * 返回按环层分组的节点，供径向布局使用。
 */
export function buildFocusGraph({ seedIds = [], mapsTo = [], contains = [], nodeLookup = new Map() }) {
  const nodes = []
  const edges = []
  const seen = new Map()

  const addNode = (id, ring) => {
    const node = nodeLookup.get(id)
    if (!node) return null
    const existing = seen.get(id)
    if (existing) {
      existing.ring = Math.min(existing.ring, ring)
      return existing
    }
    const path = ring === 0 ? [id] : [seedIds[0], id]
    const decorated = decorateVisualNode({ ...node, ring, depth: ring, path })
    seen.set(id, decorated)
    nodes.push(decorated)
    return decorated
  }

  const seedSet = new Set(seedIds)
  for (const id of seedIds) addNode(id, 0)

  const columns = mapsTo
    .filter(edge => seedSet.has(edge.fromId))
    .slice(0, CAP_FOCUS_COLUMNS)
  for (const edge of columns) {
    addNode(edge.fromId, 0)
    addNode(edge.toId, 1)
    edges.push({ ...edge, relation: 'maps_to' })
  }

  const columnIds = new Set(columns.map(edge => edge.toId))
  const tables = contains
    .filter(edge => columnIds.has(edge.toId))
    .slice(0, CAP_FOCUS_TABLES)
  for (const edge of tables) {
    addNode(edge.toId, 1)
    addNode(edge.fromId, 2)
    edges.push({ ...edge, relation: 'contains' })
  }

  return { nodes, edges }
}
