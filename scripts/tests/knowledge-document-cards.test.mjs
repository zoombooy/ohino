import assert from 'node:assert/strict'
import test from 'node:test'
import {
  buildDocumentCards, buildDocumentGraph, countByGroup, filterCards,
  fileTypeLabel, fileTypeGroup, TYPE_GROUPS
} from '../../src-electron/knowledge-graph/document-cards.js'

const docs = [
  { source_path: 'data/knowledge/personal/检查计划管理规范.pdf', content: '专项检查按计划分类代码 = 2 识别。', file_type: 'pdf', file_modified_at: '2026-12-01', file_size: 100 },
  { source_path: 'data/knowledge/personal/检查计划管理规范.pdf', content: '计划分类代码写入 plan_sort_code。', file_type: 'pdf', file_modified_at: '2026-12-01', file_size: 100 },
  { source_path: 'data/knowledge/local/作业手册.docx', content: '现场检查作业流程。', file_type: 'docx', file_modified_at: '2026-11-20', file_size: 200 },
  { source_path: 'data/knowledge/local/数据字典.xlsx', content: '计划年度 plan_year。', file_type: 'xlsx', file_modified_at: '2026-11-18', file_size: 300 }
]

function makeLibrary() {
  const nodes = new Map([
    ['doc1', { id: 'doc1', kind: 'document', label: '检查计划管理规范.pdf' }],
    ['doc2', { id: 'doc2', kind: 'document', label: '作业手册.docx' }],
    ['t1', { id: 't1', kind: 'term', label: '专项检查', displayName: '专项检查' }],
    ['t2', { id: 't2', kind: 'term', label: '计划年度', displayName: '计划年度' }]
  ])
  return buildDocumentCards({
    parentDocs: docs,
    nodeIndex: new Map([
      ['data/knowledge/personal/检查计划管理规范.pdf', nodes.get('doc1')],
      ['data/knowledge/local/作业手册.docx', nodes.get('doc2')]
    ]),
    conceptEdges: [
      { fromId: 'doc1', toId: 't1' },
      { fromId: 'doc1', toId: 't2' },
      { fromId: 'doc2', toId: 't1' }
    ],
    nodesById: nodes,
    evidenceByNode: new Map([['doc1', [{ id: 'e1', snippet: '专项检查按计划分类代码 = 2 识别。' }]]])
  })
}

test('父块按来源路径聚合为文档卡片，保留类型与证据', () => {
  const cards = makeLibrary()
  assert.equal(cards.length, 3)
  const pdf = cards.find(card => card.fileType === 'PDF')
  assert.equal(pdf.title, '检查计划管理规范.pdf')
  assert.equal(pdf.chunkCount, 2)
  assert.equal(pdf.evidence.length, 1)
  assert.deepEqual(pdf.tags.map(tag => tag.name), ['专项检查', '计划年度'])
  assert.ok(pdf.summary.includes('专项检查'))
})

test('共享概念生成关联文档', () => {
  const cards = makeLibrary()
  const pdf = cards.find(card => card.fileType === 'PDF')
  const docx = cards.find(card => card.fileType === 'DOCX')
  assert.ok(pdf.relatedIds.includes(docx.id))
})

test('类型分组与关键词过滤', () => {
  const cards = makeLibrary()
  const counts = countByGroup(cards)
  assert.equal(counts.all, 3)
  assert.equal(counts.pdf, 1)
  assert.equal(counts.word, 1)
  assert.equal(counts.sheet, 1)
  assert.equal(filterCards(cards, { group: 'pdf' }).length, 1)
  assert.equal(filterCards(cards, { keyword: '专项检查' }).length, 2)
  assert.equal(filterCards(cards, { keyword: 'plan_sort_code' }).length, 0)
  assert.equal(TYPE_GROUPS[0].id, 'all')
})

test('文档图谱只包含文档与抽取概念，不混入元数据节点', () => {
  const graph = buildDocumentGraph(makeLibrary())
  assert.equal(graph.nodes.filter(node => node.kind === 'concept').length, 2)
  assert.equal(graph.nodes.filter(node => node.kind === 'document').length, 3)
  assert.ok(graph.nodes.every(node => !['table', 'column'].includes(node.kind)))
  assert.equal(graph.edges.length, 3)
  assert.ok(graph.edges.every(edge => edge.kind === 'mentions'))
})

test('文件类型标签与分组覆盖知识库支持格式', () => {
  assert.equal(fileTypeLabel('markdown'), 'MD')
  assert.equal(fileTypeGroup('docx'), 'word')
  assert.equal(fileTypeGroup('csv'), 'sheet')
  assert.equal(fileTypeGroup('pptx'), 'slide')
  assert.equal(fileTypeGroup('epub'), 'text')
  assert.equal(fileTypeLabel('', '报告.UNKNOWN'), 'UNKNO')
})

test('检索模式：局部只匹配文档文本、全局按概念扩展、混合取并集', () => {
  const demo = [
    { id: 'a', title: 'A.pdf', summary: '年度巡检安排', sourcePath: 'a.pdf', group: 'pdf', tags: [{ id: 'c1', name: '缺陷' }] },
    { id: 'b', title: 'B.pdf', summary: '缺陷处理流程', sourcePath: 'b.pdf', group: 'pdf', tags: [] },
    { id: 'c', title: 'C.pdf', summary: '其他内容', sourcePath: 'c.pdf', group: 'pdf', tags: [{ id: 'c1', name: '缺陷' }] }
  ]
  const ids = items => items.map(item => item.id).sort()
  assert.deepEqual(ids(filterCards(demo, { keyword: '缺陷', mode: 'local' })), ['b'])
  assert.deepEqual(ids(filterCards(demo, { keyword: '缺陷', mode: 'global' })), ['a', 'c'])
  assert.deepEqual(ids(filterCards(demo, { keyword: '缺陷', mode: 'hybrid' })), ['a', 'b', 'c'])
  // 默认仍是混合，保持旧调用兼容
  assert.deepEqual(ids(filterCards(demo, { keyword: '缺陷' })), ['a', 'b', 'c'])
  // 类型筛选在三种模式下都生效
  assert.equal(filterCards(demo, { keyword: '缺陷', mode: 'hybrid', group: 'word' }).length, 0)
})
