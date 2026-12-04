/**
 * 本地知识图谱纯函数模型
 * ======================
 * 只做数据契约、构建与遍历，不访问 Electron / SQLite / 网络，便于 node:test 离线验证。
 *
 * 分层约定（参考 kgstrata）：
 *   - term / entity：业务概念层（来自 dataquery_terms）
 *   - table / column：物理数据层（来自 dataquery_tables / columns）
 *   - document / example：证据层（来自 RAG 父块与已验证 SQL）
 * 跨层关系：maps_to / contains / fk / supports / mentions。
 *
 * 硬约束：
 *   - agent 目录不参与图谱构建；
 *   - 敏感列不建节点，避免把敏感字段带进图谱上下文；
 *   - 不保存原始 SQL 到图谱节点，证据只保留问题文本与元数据。
 */

import crypto from 'node:crypto'

/** 派生图谱的唯一来源标识：整体重建时按此值替换 */
export const KG_SOURCE = 'derived:local'

export function normalizeLabel(value) {
  return String(value ?? '').trim().toLowerCase().replace(/[\s_\-]+/g, '')
}

/** 稳定 ID：同一来源重复构建得到同一节点/边 ID */
export function kgId(...parts) {
  const input = parts.filter(part => part !== undefined && part !== null && part !== '').join('|')
  return `kg-${crypto.createHash('sha1').update(input).digest('hex').slice(0, 20)}`
}

function toArray(value) {
  return Array.isArray(value) ? value : []
}

function clipText(value, max) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim()
  return text.length > max ? `${text.slice(0, max)}…` : text
}

function basename(filePath) {
  const parts = String(filePath || '').split(/[\\/]/).filter(Boolean)
  return parts.length ? parts[parts.length - 1] : '未命名文档'
}

/** agent 工作区目录不参与图谱（与 RAG 硬约束一致） */
export function isAgentPath(sourcePath) {
  return /(^|[\\/])agent([\\/]|$)/i.test(String(sourcePath || ''))
}

function addAlias(aliases, nodeId, alias, sourceId) {
  const text = String(alias ?? '').trim()
  if (!text) return
  const key = `${nodeId}|${normalizeLabel(text)}`
  if (aliases.some(item => `${item.nodeId}|${normalizeLabel(item.alias)}` === key)) return
  aliases.push({
    id: kgId('alias', nodeId, text, sourceId),
    nodeId,
    alias: text,
    normalizedAlias: normalizeLabel(text),
    sourceId
  })
}

function addEdge(edges, fromId, relation, toId, sourceId, attrs = {}) {
  if (!fromId || !toId || fromId === toId) return
  if (edges.some(edge => edge.fromId === fromId && edge.relation === relation && edge.toId === toId)) return
  edges.push({ id: kgId('edge', fromId, relation, toId), fromId, relation, toId, sourceId, weight: 1, attrs })
}

function addEvidence(evidence, targetType, targetId, evidenceType, sourceId, snippet, metadata = {}) {
  const text = clipText(snippet, 600)
  if (!text) return
  const key = `${targetType}|${targetId}|${evidenceType}|${sourceId}`
  if (evidence.some(item => `${item.targetType}|${item.targetId}|${item.evidenceType}|${item.sourceId}` === key)) return
  evidence.push({
    id: kgId('evidence', key),
    targetType,
    targetId,
    evidenceType,
    sourceId,
    snippet: text,
    metadata
  })
}

/**
 * 从智能问数元数据构建“概念 → 表字段 → 证据”三层图谱。
 * @param {{datasources?: Array, tables?: Array, columns?: Array, terms?: Array, examples?: Array}} input
 */
export function buildDataqueryGraph(input = {}) {
  const datasources = toArray(input.datasources)
  const tables = toArray(input.tables)
  const columns = toArray(input.columns)
  const terms = toArray(input.terms)
  const examples = toArray(input.examples)

  const nodes = []
  const edges = []
  const aliases = []
  const evidence = []

  const datasourceNames = new Map(datasources.map(ds => [ds.id, ds.name || ds.database || ds.id]))
  const tableByRef = new Map()
  const tableNodeByTableId = new Map()
  const columnNodeByRef = new Map()
  const columnNodeById = new Map()

  for (const table of tables) {
    const tableId = String(table.id || '')
    if (!tableId) continue
    const id = kgId('dataquery_table', tableId)
    const schema = String(table.schemaName || '')
    const name = String(table.tableName || '')
    const label = String(table.businessName || name || tableId)
    const datasourceId = String(table.datasourceId || '')
    nodes.push({
      id,
      kind: 'table',
      label,
      normalizedLabel: normalizeLabel(name),
      source: 'dataquery_table',
      sourceId: tableId,
      datasourceId,
      enabled: table.ignored !== true,
      attrs: {
        schemaName: schema,
        tableName: name,
        kind: table.kind || 'table',
        rowCount: table.rowCount ?? null,
        comment: String(table.comment || ''),
        businessName: String(table.businessName || ''),
        description: String(table.description || ''),
        tags: toArray(table.tags),
        datasourceName: datasourceNames.get(datasourceId) || ''
      }
    })
    tableNodeByTableId.set(tableId, id)
    tableByRef.set(normalizeLabel(name), id)
    if (schema) tableByRef.set(normalizeLabel(`${schema}.${name}`), id)
    addAlias(aliases, id, name, tableId)
    if (schema) addAlias(aliases, id, `${schema}.${name}`, tableId)
    if (table.businessName) addAlias(aliases, id, table.businessName, tableId)
    for (const alias of toArray(table.synonyms)) addAlias(aliases, id, alias, tableId)
    if (table.comment) {
      addEvidence(evidence, 'node', id, 'table_comment', tableId, table.comment, { schemaName: schema, tableName: name })
    }
  }

  for (const column of columns) {
    // 敏感字段不进图谱，避免通过问答上下文回流
    if (column.sensitive === true || column.sensitive === 1) continue
    const columnId = String(column.id || '')
    const tableId = String(column.tableId || '')
    const tableNodeId = tableNodeByTableId.get(tableId)
    if (!columnId || !tableNodeId) continue
    const name = String(column.columnName || '')
    const label = String(column.businessName || name || columnId)
    const id = kgId('dataquery_column', columnId)
    nodes.push({
      id,
      kind: 'column',
      label,
      normalizedLabel: normalizeLabel(name),
      source: 'dataquery_column',
      sourceId: columnId,
      datasourceId: String(column.datasourceId || ''),
      enabled: true,
      attrs: {
        columnName: name,
        tableId,
        dataType: String(column.dataType || ''),
        comment: String(column.comment || ''),
        role: String(column.role || column.inferredRole || ''),
        isPrimaryKey: !!column.isPrimaryKey,
        businessName: String(column.businessName || ''),
        description: String(column.description || '')
      }
    })
    columnNodeById.set(id, nodes[nodes.length - 1])
    const refKey = normalizeLabel(name)
    if (!columnNodeByRef.has(refKey)) columnNodeByRef.set(refKey, [])
    columnNodeByRef.get(refKey).push(id)
    addAlias(aliases, id, name, columnId)
    if (column.businessName) addAlias(aliases, id, column.businessName, columnId)
    for (const alias of toArray(column.synonyms)) addAlias(aliases, id, alias, columnId)
    addEdge(edges, tableNodeId, 'contains', id, columnId, { columnName: name })
    if (column.comment) {
      addEvidence(evidence, 'node', id, 'column_comment', columnId, column.comment, { tableId, columnName: name })
    }
  }

  for (const term of terms) {
    if (term.enabled === false || term.enabled === 0) continue
    const termId = String(term.id || '')
    if (!termId) continue
    const name = String(term.name || '')
    const id = kgId('dataquery_term', termId)
    const datasourceId = String(term.datasourceId || '')
    nodes.push({
      id,
      kind: 'term',
      label: name,
      normalizedLabel: normalizeLabel(name),
      source: 'dataquery_term',
      sourceId: termId,
      datasourceId,
      enabled: true,
      attrs: {
        termKind: String(term.kind || 'term'),
        definition: String(term.definition || ''),
        unit: String(term.unit || ''),
        notes: String(term.notes || ''),
        datasourceName: datasourceNames.get(datasourceId) || ''
      }
    })
    for (const alias of toArray(term.aliases)) addAlias(aliases, id, alias, termId)
    for (const ref of toArray(term.tables)) {
      const refText = String(ref)
      const refKey = normalizeLabel(refText)
      const tableNodeId = tableByRef.get(refKey) || tableNodeByTableId.get(refText)
      if (tableNodeId) {
        addEdge(edges, id, 'maps_to', tableNodeId, termId, { ref: refText })
        continue
      }
      // dataquery_terms.tables 也常填列名（如 plan_sort_code），此时连到列及其所属表
      for (const columnNodeId of columnNodeByRef.get(refKey) || []) {
        addEdge(edges, id, 'maps_to', columnNodeId, termId, { ref: refText, via: 'column' })
        const parentTableId = columnNodeById.get(columnNodeId)?.attrs?.tableId
        const parentNodeId = tableNodeByTableId.get(parentTableId)
        if (parentNodeId) addEdge(edges, id, 'maps_to', parentNodeId, termId, { ref: refText, via: 'column_table' })
      }
    }
    if (term.definition) {
      addEvidence(evidence, 'node', id, 'term_definition', termId, term.definition, { termKind: term.kind || 'term' })
    }
  }

  for (const table of tables) {
    const tableNodeId = tableNodeByTableId.get(String(table.id || ''))
    if (!tableNodeId) continue
    for (const fk of toArray(table.foreignKeys)) {
      if (!fk || typeof fk !== 'object') continue
      const refTable = String(fk.refTable || '')
      const refKey = fk.refSchema ? `${fk.refSchema}.${refTable}` : refTable
      const refNodeId = tableByRef.get(normalizeLabel(refKey)) || tableByRef.get(normalizeLabel(refTable))
      if (!refNodeId) continue
      addEdge(edges, tableNodeId, 'fk', refNodeId, String(table.id), {
        name: String(fk.name || ''),
        columns: toArray(fk.columns),
        refColumns: toArray(fk.refColumns)
      })
    }
  }

  for (const example of examples) {
    if (example.verified === false || example.verified === 0) continue
    const exampleId = String(example.id || '')
    if (!exampleId) continue
    const question = clipText(example.question, 80)
    const id = kgId('dataquery_example', exampleId)
    nodes.push({
      id,
      kind: 'example',
      label: question,
      normalizedLabel: normalizeLabel(question),
      source: 'dataquery_example',
      sourceId: exampleId,
      datasourceId: String(example.datasourceId || ''),
      enabled: true,
      attrs: {
        source: String(example.source || 'manual'),
        tables: toArray(example.tables),
        threadId: example.threadId || null
      }
    })
    for (const ref of toArray(example.tables)) {
      const tableNodeId = tableByRef.get(normalizeLabel(ref)) || tableNodeByTableId.get(String(ref))
      if (tableNodeId) addEdge(edges, id, 'supports', tableNodeId, exampleId, { ref: String(ref) })
    }
    // 只存问题文本，不把原始 SQL 落进图谱证据
    addEvidence(evidence, 'node', id, 'verified_sql', exampleId, example.question, {
      tables: toArray(example.tables),
      sqlLength: String(example.sql || '').length
    })
  }

  return { nodes, edges, aliases, evidence, facts: [] }
}

/** 由节点与别名构建 归一化文本 → 节点 ID 列表 的索引 */
export function buildAliasIndex(nodes = [], aliases = []) {
  const index = new Map()
  const add = (key, nodeId) => {
    const normalized = normalizeLabel(key)
    if (!normalized || !nodeId) return
    if (!index.has(normalized)) index.set(normalized, new Set())
    index.get(normalized).add(nodeId)
  }
  for (const node of nodes) {
    add(node.label, node.id)
    add(node.normalizedLabel, node.id)
  }
  for (const alias of aliases) {
    add(alias.alias, alias.nodeId)
    add(alias.normalizedAlias, alias.nodeId)
  }
  return new Map([...index].map(([key, ids]) => [key, [...ids]]))
}

/**
 * 从 RAG 父块构建文档节点与“提及”边。
 * 纯规则匹配，不调用模型；命中词典来自问数图谱的别名索引。
 */
export function buildRagGraph(input = {}) {
  const parentDocs = toArray(input.parentDocs)
  const aliasIndex = input.aliasIndex instanceof Map ? input.aliasIndex : buildAliasIndex(input.nodes, input.aliases)
  const maxDocs = Number.isFinite(input.maxDocs) ? Math.max(0, input.maxDocs) : 300
  const snippetChars = Number.isFinite(input.snippetChars) ? Math.max(80, input.snippetChars) : 360
  const mentionLimit = Number.isFinite(input.mentionLimit) ? Math.max(1, input.mentionLimit) : 20

  const nodes = []
  const edges = []
  const evidence = []
  const orderedAliases = [...aliasIndex.entries()]
    .filter(([alias, ids]) => alias.length >= 2 && ids.length)
    .sort((a, b) => b[0].length - a[0].length)

  for (const doc of parentDocs.slice(0, maxDocs)) {
    const sourcePath = String(doc.source_path || '')
    if (isAgentPath(sourcePath)) continue
    const uuid = String(doc.uuid || sourcePath)
    if (!uuid) continue
    const id = kgId('rag_parent_doc', uuid)
    const label = basename(sourcePath)
    const content = String(doc.content || '')
    nodes.push({
      id,
      kind: 'document',
      label,
      normalizedLabel: normalizeLabel(label),
      source: 'rag_parent_doc',
      sourceId: uuid,
      sourcePath,
      datasourceId: null,
      enabled: true,
      attrs: {
        docId: String(doc.doc_id || ''),
        fileType: String(doc.file_type || ''),
        fileSize: doc.file_size ?? null,
        fileModifiedAt: String(doc.file_modified_at || '')
      }
    })
    addEvidence(evidence, 'node', id, 'parent_doc', uuid, content.slice(0, snippetChars), {
      docId: String(doc.doc_id || ''),
      sourcePath,
      fileType: String(doc.file_type || '')
    })

    if (!content || !orderedAliases.length) continue
    const lower = content.toLowerCase()
    const matched = new Set()
    for (const [alias, ids] of orderedAliases) {
      if (!lower.includes(alias)) continue
      for (const nodeId of ids) {
        matched.add(nodeId)
        if (matched.size >= mentionLimit) break
      }
      if (matched.size >= mentionLimit) break
    }
    for (const nodeId of matched) {
      addEdge(edges, id, 'mentions', nodeId, uuid, { via: 'alias_match' })
    }
  }

  return { nodes, edges, aliases: [], evidence, facts: [] }
}

/** 合并多份图谱切片，按稳定 ID 去重 */
export function mergeGraphs(...graphs) {
  const merged = { nodes: [], edges: [], aliases: [], evidence: [], facts: [] }
  const seen = new Map()
  for (const graph of graphs) {
    if (!graph) continue
    for (const key of Object.keys(merged)) {
      const list = toArray(graph[key])
      const set = seen.get(key) || new Set()
      for (const item of list) {
        const id = String(item?.id ?? `${key}:${JSON.stringify(item)}`)
        if (set.has(id)) continue
        set.add(id)
        merged[key].push(item)
      }
      seen.set(key, set)
    }
  }
  return merged
}

/** 从自由文本中找出图谱种子节点 */
export function findSeedIdsFromText(text, aliasIndex, limit = 12) {
  const lower = String(text || '').toLowerCase()
  if (!lower || !(aliasIndex instanceof Map)) return []
  const result = []
  const seen = new Set()
  const entries = [...aliasIndex.entries()].sort((a, b) => b[0].length - a[0].length)
  for (const [alias, ids] of entries) {
    if (alias.length < 2 || !lower.includes(alias)) continue
    for (const id of ids) {
      if (seen.has(id)) continue
      seen.add(id)
      result.push(id)
      if (result.length >= limit) return result
    }
  }
  return result
}

/**
 * 从种子节点做双向一跳/两跳扩展。
 * 返回命中节点（含 depth / path / relationPath）与经过的边。
 */
export function expandNeighbors(graph = {}, seedIds = [], options = {}) {
  const nodes = toArray(graph.nodes)
  const edges = toArray(graph.edges)
  const hops = Number.isFinite(options.hops) ? Math.max(0, Math.min(options.hops, 3)) : 1
  const limit = Number.isFinite(options.limit) ? Math.max(1, options.limit) : 50
  const relationFilter = Array.isArray(options.relations) && options.relations.length ? new Set(options.relations) : null

  const nodeById = new Map(nodes.map(node => [node.id, node]))
  const outgoing = new Map()
  const incoming = new Map()
  for (const edge of edges) {
    if (!outgoing.has(edge.fromId)) outgoing.set(edge.fromId, [])
    if (!incoming.has(edge.toId)) incoming.set(edge.toId, [])
    outgoing.get(edge.fromId).push(edge)
    incoming.get(edge.toId).push(edge)
  }

  const visited = new Set()
  const queue = []
  for (const seed of toArray(seedIds)) {
    if (!nodeById.has(seed) || visited.has(seed)) continue
    visited.add(seed)
    queue.push({ id: seed, depth: 0, path: [seed], relationPath: [] })
  }

  const reached = []
  const usedEdges = []
  while (queue.length && reached.length < limit) {
    const current = queue.shift()
    reached.push({ ...current, node: nodeById.get(current.id) })
    if (current.depth >= hops) continue
    const adjacent = [...(outgoing.get(current.id) || []), ...(incoming.get(current.id) || [])]
    for (const edge of adjacent) {
      if (relationFilter && !relationFilter.has(edge.relation)) continue
      const nextId = edge.fromId === current.id ? edge.toId : edge.fromId
      if (visited.has(nextId) || !nodeById.has(nextId)) continue
      visited.add(nextId)
      if (!usedEdges.some(item => item.id === edge.id)) usedEdges.push({ ...edge, depth: current.depth + 1 })
      queue.push({
        id: nextId,
        depth: current.depth + 1,
        path: [...current.path, nextId],
        relationPath: [...current.relationPath, edge.relation]
      })
    }
  }

  return { nodes: reached, edges: usedEdges.slice(0, Math.max(limit * 2, 20)), paths: reached.map(item => item.path) }
}

/** 把图谱扩展结果格式化为可注入 Agent 上下文的纯文本 */
export function formatGraphContext(expanded = {}, evidence = [], options = {}) {
  const maxItems = Number.isFinite(options.maxItems) ? Math.max(1, options.maxItems) : 10
  const items = toArray(expanded.nodes).filter(item => item.depth > 0 && item.node).slice(0, maxItems)
  if (!items.length) return ''

  const nodeById = new Map(toArray(expanded.nodes).map(item => [item.id, item.node]))
  const lines = ['【知识图谱扩展】']
  for (const item of items) {
    const pathLabels = item.path.map(id => nodeById.get(id)?.label || id).join(' → ')
    const relations = item.relationPath.join(' / ')
    lines.push(`- ${pathLabels}（${relations}）`)
    const snippet = toArray(evidence).find(entry => entry.targetId === item.id)?.snippet
    if (snippet) lines.push(`  证据：${clipText(snippet, 120)}`)
  }
  return lines.join('\n')
}
