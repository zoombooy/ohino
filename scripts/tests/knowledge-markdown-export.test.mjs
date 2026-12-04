import assert from 'node:assert/strict'
import test from 'node:test'
import { exportDocumentGraphMarkdown } from '../../src-electron/knowledge-graph/markdown-export.js'

const cards = [
  {
    id: 'doc1', nodeId: 'doc1', title: '检查计划管理规范.pdf', sourcePath: 'D:/kb/检查计划管理规范.pdf',
    fileType: 'PDF', group: 'pdf', summary: '专项检查按计划分类识别', chunkCount: 2,
    modifiedAt: '2026-12-01', tags: [{ id: 't1', name: '专项检查' }, { id: 't2', name: '计划年度' }],
    evidence: [{ id: 'e1', snippet: '专项检查按 plan_sort_code = 2 识别。', sourcePath: 'D:/kb/检查计划管理规范.pdf' }],
    relatedIds: ['doc2']
  },
  {
    id: 'doc2', nodeId: 'doc2', title: '作业手册.docx', sourcePath: 'D:/kb/作业手册.docx',
    fileType: 'DOCX', group: 'word', summary: '现场检查作业流程', chunkCount: 1,
    modifiedAt: '2026-11-20', tags: [{ id: 't1', name: '专项检查' }],
    evidence: [], relatedIds: ['doc1']
  }
]

test('导出 Obsidian 双链 Markdown：索引、反向链接、证据与路径完整', () => {
  const result = exportDocumentGraphMarkdown(cards, { generatedAt: '2026-12-04T10:00:00Z' })

  assert.match(result.filename, /^ohino-knowledge-graph-20261204\.md$/)
  assert.deepEqual(result.stats, { documents: 2, concepts: 2, edges: 3 })

  assert.match(result.content, /^---\n/)
  assert.match(result.content, /documents: 2/)
  assert.match(result.content, /concepts: 2/)
  assert.match(result.content, /# 知识图谱/)
  assert.match(result.content, /## 概念索引/)
  assert.match(result.content, /## 文档索引/)

  // 双链：概念段落与文档段落都存在，且相互引用
  assert.match(result.content, /## 专项检查/)
  assert.match(result.content, /## 检查计划管理规范\.pdf/)
  assert.match(result.content, /\[\[专项检查\]\]/)
  assert.match(result.content, /\[\[检查计划管理规范\.pdf\]\]/)
  assert.match(result.content, /\[\[计划年度\]\]/)
  assert.match(result.content, /\[\[作业手册\.docx\]\]/)

  // 证据与关联文档
  assert.match(result.content, /> 专项检查按 plan_sort_code = 2 识别。/)
  assert.match(result.content, /来源：`D:\/kb\/检查计划管理规范\.pdf`/)
  assert.match(result.content, /### 关联文档/)

  // 无专有格式、无外链
  assert.doesNotMatch(result.content, /https?:\/\//)
})

test('空知识库也可导出，且不产生悬空链接', () => {
  const result = exportDocumentGraphMarkdown([], { generatedAt: '2026-12-04T10:00:00Z' })
  assert.equal(result.stats.documents, 0)
  assert.equal(result.stats.concepts, 0)
  assert.match(result.content, /知识库中还没有文档/)
  // 说明文字里保留 `[[双链]]` 用法示例，但索引区不应产生指向不存在节点的链接条目
  assert.doesNotMatch(result.content, /- \[\[/)
  assert.doesNotMatch(result.content, /\[\[专项检查\]\]/)
})
