/**
 * 文档知识卡片视图模型（纯函数）
 * =================================
 * 知识库主体是文档，不是数据库表。本模块把 RAG 父块与图谱证据
 * 聚合成「文档卡片」：文件类型、标题、摘要、抽取概念、原文证据、关联文档。
 * 不访问数据库、不修改任何数据，便于单测。
 */

const CAP_SUMMARY = 72
const CAP_TAGS = 6
const CAP_EVIDENCE = 3
const CAP_RELATED = 5

export function asText(value) {
  return value == null ? '' : String(value).trim()
}

function basename(filePath) {
  const clean = asText(filePath).replace(/\\/g, '/')
  return clean.split('/').filter(Boolean).pop() || clean
}

function cleanSnippet(text, length = CAP_SUMMARY) {
  const clean = asText(text).replace(/\s+/g, ' ')
  return clean.length > length ? `${clean.slice(0, length)}…` : clean
}

/** 由文件扩展名归一化出展示用类型标签 */
export function fileTypeLabel(fileType = '', filePath = '') {
  const ext = asText(fileType || basename(filePath).split('.').pop()).toLowerCase()
  const map = {
    pdf: 'PDF', doc: 'DOC', docx: 'DOCX', xls: 'XLS', xlsx: 'XLSX',
    ppt: 'PPT', pptx: 'PPTX', md: 'MD', markdown: 'MD', mdx: 'MD',
    txt: 'TXT', text: 'TXT', log: 'LOG', csv: 'CSV', xml: 'XML',
    html: 'HTML', htm: 'HTML', json: 'JSON', epub: 'EPUB', note: 'NOTE'
  }
  return map[ext] || (ext ? ext.toUpperCase().slice(0, 5) : 'FILE')
}

/** 大类型分组，用于顶部筛选条 */
export function fileTypeGroup(fileType = '', filePath = '') {
  const label = fileTypeLabel(fileType, filePath).toLowerCase()
  if (label === 'pdf') return 'pdf'
  if (['doc', 'docx'].includes(label)) return 'word'
  if (['xls', 'xlsx', 'csv'].includes(label)) return 'sheet'
  if (['ppt', 'pptx'].includes(label)) return 'slide'
  if (['md', 'txt', 'log', 'xml', 'json', 'epub', 'note'].includes(label)) return 'text'
  return 'other'
}

export const TYPE_GROUPS = [
  { id: 'all', label: '全部' },
  { id: 'pdf', label: 'PDF' },
  { id: 'word', label: 'Word' },
  { id: 'sheet', label: '表格' },
  { id: 'slide', label: '演示' },
  { id: 'text', label: '文本' },
  { id: 'other', label: '其他' }
]

/**
 * 把 RAG 父块按 sourcePath 聚合成文档卡片。
 * @param parentDocs 父块列表（含 source_path / content / file_type / file_modified_at）
 * @param nodeIndex  document 节点 Map<sourcePath, node>，用于取 id
 * @param conceptEdges mentions 边列表（fromId=文档节点, toId=概念节点）
 * @param nodesById   全部节点 Map<id, node>
 * @param evidenceByNode 证据 Map<nodeId, evidence[]>
 */
export function buildDocumentCards({
  parentDocs = [],
  nodeIndex = new Map(),
  conceptEdges = [],
  nodesById = new Map(),
  evidenceByNode = new Map(),
  cardLimit = 200
} = {}) {
  const grouped = new Map()
  for (const doc of parentDocs) {
    const sourcePath = asText(doc.source_path)
    if (!sourcePath) continue
    if (!grouped.has(sourcePath)) grouped.set(sourcePath, [])
    grouped.get(sourcePath).push(doc)
  }

  // 文档节点 → 抽取概念
  const tagsByNode = new Map()
  for (const edge of conceptEdges) {
    const concept = nodesById.get(edge.toId)
    if (!concept) continue
    if (!tagsByNode.has(edge.fromId)) tagsByNode.set(edge.fromId, [])
    const list = tagsByNode.get(edge.fromId)
    if (!list.some(item => item.id === concept.id)) {
      list.push({ id: concept.id, name: concept.displayName || concept.label || concept.id, kind: concept.kind })
    }
  }

  const cards = []
  for (const [sourcePath, docs] of grouped.entries()) {
    const first = docs[0] || {}
    const node = nodeIndex.get(sourcePath)
    const title = basename(sourcePath)
    const snippets = docs.map(doc => cleanSnippet(doc.content, CAP_SUMMARY)).filter(Boolean)
    const summary = snippets[0] || ''
    const tags = node ? (tagsByNode.get(node.id) || []).slice(0, CAP_TAGS) : []
    const evidence = node ? (evidenceByNode.get(node.id) || []).slice(0, CAP_EVIDENCE) : []
    cards.push({
      id: node?.id || `doc:${sourcePath}`,
      nodeId: node?.id || '',
      title,
      sourcePath,
      fileType: fileTypeLabel(first.file_type, sourcePath),
      group: fileTypeGroup(first.file_type, sourcePath),
      summary,
      chunkCount: docs.length,
      modifiedAt: asText(first.file_modified_at),
      fileSize: first.file_size ?? null,
      tags,
      evidence,
      relatedIds: []
    })
    if (cards.length >= cardLimit) break
  }

  // 关联文档：共享同一概念标签的其他文档
  const docsByTag = new Map()
  for (const card of cards) {
    for (const tag of card.tags) {
      if (!docsByTag.has(tag.id)) docsByTag.set(tag.id, [])
      docsByTag.get(tag.id).push(card.id)
    }
  }
  for (const card of cards) {
    const related = new Set()
    for (const tag of card.tags) {
      for (const id of docsByTag.get(tag.id) || []) {
        if (id !== card.id) related.add(id)
      }
    }
    card.relatedIds = [...related].slice(0, CAP_RELATED)
  }

  cards.sort((a, b) => (b.modifiedAt || '').localeCompare(a.modifiedAt || '') || a.title.localeCompare(b.title))
  return cards
}

/**
 * 由文档卡片构造「文档—概念」小图。
 * 只使用文档自身抽取出的概念，绝不混入问数元数据（表/字段），
 * 保证知识洞察里的图谱始终以文档为主体。
 */
export function buildDocumentGraph(cards = [], { maxConcepts = 14, maxDocs = 24 } = {}) {
  const conceptMap = new Map()
  for (const card of cards) {
    for (const tag of card.tags || []) {
      if (!tag?.id) continue
      if (!conceptMap.has(tag.id)) {
        conceptMap.set(tag.id, {
          id: tag.id,
          kind: 'concept',
          label: tag.name || tag.id,
          ring: 0
        })
      }
    }
  }
  const concepts = [...conceptMap.values()].slice(0, maxConcepts)
  const conceptIds = new Set(concepts.map(node => node.id))
  const documents = cards.slice(0, maxDocs).map(card => ({
    id: card.id,
    kind: 'document',
    label: card.title,
    fileType: card.fileType,
    ring: 1
  }))
  const edges = []
  for (const doc of documents) {
    const card = cards.find(item => item.id === doc.id)
    for (const tag of card?.tags || []) {
      if (!conceptIds.has(tag.id)) continue
      edges.push({
        id: `${doc.id}->${tag.id}`,
        fromId: doc.id,
        toId: tag.id,
        kind: 'mentions'
      })
    }
  }
  return { nodes: [...concepts, ...documents], edges }
}

/** 顶部按大类型统计卡片数量 */
export function countByGroup(cards = []) {
  const counts = {}
  for (const group of TYPE_GROUPS) counts[group.id] = 0
  for (const card of cards) counts[card.group] = (counts[card.group] || 0) + 1
  counts.all = cards.length
  return counts
}

/**
 * 关键词过滤，支持三种检索模式（对齐 LightRAG 的 local/global/hybrid 理念）。
 * - local  ：只按文档自身文本（标题 / 摘要 / 路径 / 标签）匹配
 * - global ：只按图谱扩展——关键词命中概念后，返回所有挂该概念的文档
 * - hybrid ：两者取并集（默认，保持原有行为）
 */
export function filterCards(cards = [], { keyword = '', group = 'all', mode = 'hybrid' } = {}) {
  const text = asText(keyword).toLowerCase()
  const inGroup = card => !group || group === 'all' || card.group === group
  if (!text) return cards.filter(inGroup)

  const localMatch = card => {
    if (!inGroup(card)) return false
    // local 只看文档自身文本；概念标签交给 global，避免两种模式退化成同一结果
    const haystack = [card.title, card.summary, card.sourcePath].join(' ').toLowerCase()
    return haystack.includes(text)
  }

  const hitConcepts = new Set()
  for (const card of cards) {
    for (const tag of card.tags || []) {
      if (String(tag.name || '').toLowerCase().includes(text)) hitConcepts.add(tag.id)
    }
  }
  const globalMatch = card => inGroup(card) && (card.tags || []).some(tag => hitConcepts.has(tag.id))

  if (mode === 'local') return cards.filter(localMatch)
  if (mode === 'global') return cards.filter(globalMatch)
  const ids = new Set([...cards.filter(localMatch), ...cards.filter(globalMatch)].map(card => card.id))
  return cards.filter(card => ids.has(card.id))
}
