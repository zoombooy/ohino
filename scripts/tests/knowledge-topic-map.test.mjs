import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

import {
  buildTopicMap,
  topicTimeline,
  topicSnapshot,
  layoutTopicMap
} from '../../src-electron/knowledge-graph/topic-map.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const read = p => readFileSync(path.join(root, p), 'utf8')

const card = (id, tags, modifiedAt = '2026-11-20') => ({
  id,
  title: id,
  tags: tags.map(name => ({ id: `c:${name}`, name })),
  modifiedAt
})

test('共现密集的概念聚成同一主题，文档归入该主题', () => {
  const cards = [
    card('d1', ['南网', '派工', '现场'], '2026-11-01'),
    card('d2', ['南网', '派工', '计划'], '2026-11-03'),
    card('d3', ['南网', '计划', '巡检'], '2026-11-05'),
    card('d4', ['报销', '发票', '流程'], '2026-11-07')
  ]
  const map = buildTopicMap(cards)
  assert.equal(map.stats.docCount, 4)
  assert.equal(map.stats.classifiedCount, 4)
  assert.ok(map.topics.length >= 2)

  const fieldTopic = map.topics.find(topic => topic.label === '南网')
  assert.ok(fieldTopic, '高频概念应成为主题标签')
  const docIds = fieldTopic.docs.map(doc => doc.id)
  assert.ok(docIds.includes('d1') && docIds.includes('d2'), '共现文档应归入主题')

  const expenseTopic = map.topics.find(topic => topic.docs.some(doc => doc.id === 'd4'))
  assert.ok(expenseTopic && expenseTopic.id !== fieldTopic.id, '另一组概念不应混入同一主题')
})

test('没有抽取概念的文档进入未归类，不影响已归类文档', () => {
  const cards = [card('d1', ['概念A', '概念B']), { id: 'd2', title: 'd2', tags: [], modifiedAt: '' }]
  const map = buildTopicMap(cards)
  const misc = map.topics.find(topic => topic.misc)
  assert.ok(misc)
  assert.deepEqual(misc.docs.map(doc => doc.id), ['d2'])
  assert.equal(map.stats.classifiedCount, 1)
  assert.ok(map.topics.every(topic => !topic.docs.some(doc => doc.id === 'd2' && !topic.misc)))
})

test('主题连线只统计跨主题共现，并按权重排序', () => {
  const cards = [
    card('d1', ['A1', 'A2', 'B1']),
    card('d2', ['A1', 'A2', 'B1']),
    card('d3', ['A1', 'A2', 'B1'])
  ]
  const map = buildTopicMap(cards, { mergeThreshold: 3 })
  const topicOf = new Map()
  map.topics.forEach(topic => topic.concepts.forEach(concept => topicOf.set(concept.id, topic.id)))
  assert.ok(map.links.length >= 1)
  for (const link of map.links) {
    assert.notEqual(link.fromId, link.toId)
    assert.ok(link.weight >= 1)
    assert.ok(map.topics.some(topic => topic.id === link.fromId))
    assert.ok(map.topics.some(topic => topic.id === link.toId))
  }
  assert.ok(topicOf.size >= 3)
})

test('成长回放按修改日期截断，最后一档回到完整地图', () => {
  const map = buildTopicMap([
    card('d1', ['A', 'B'], '2026-11-01'),
    card('d2', ['A', 'B'], '2026-11-05')
  ])
  const steps = topicTimeline(map)
  assert.equal(steps.length, 3)
  assert.equal(steps[0].until, '2026-11-01')
  assert.equal(steps[steps.length - 1].until, null)

  const early = topicSnapshot(map, '2026-11-01')
  const earlyIds = early.topics.flatMap(topic => topic.docs.map(doc => doc.id))
  assert.deepEqual(earlyIds, ['d1'])

  const all = topicSnapshot(map, null)
  assert.equal(all, map, '未指定日期时直接返回原地图引用')
})

test('布局错落放置主题标签，文档散在画布内且位置确定', () => {
  const map = buildTopicMap([
    card('d1', ['A', 'B']),
    card('d2', ['C', 'D']),
    card('d3', ['E', 'F'])
  ], { mergeThreshold: 2 })
  const { topics, docs } = layoutTopicMap(map, { width: 600, height: 420 })
  assert.equal(topics.size, map.topics.length)
  assert.equal(docs.size, 3)
  for (const pos of topics.values()) {
    assert.ok(pos.x >= 0 && pos.x <= 600)
    assert.ok(pos.y >= 0 && pos.y <= 420)
    assert.ok(pos.labelY < pos.y, '主题标签浮在节点上方')
  }
  for (const pos of docs.values()) {
    assert.ok(pos.x >= 12 && pos.x <= 588)
    assert.ok(pos.y >= 12 && pos.y <= 408)
  }
  const centers = [...topics.values()].map(pos => `${Math.round(pos.x)},${Math.round(pos.y)}`)
  assert.equal(new Set(centers).size, centers.length, '主题锚点不重叠')

  const again = layoutTopicMap(map, { width: 600, height: 420 })
  assert.deepEqual([...again.docs.values()], [...docs.values()], '同一文档每次布局位置一致')
})

test('文案与导入路径保持完整', () => {
  for (const locale of ['zh-CN', 'en-US']) {
    const json = JSON.parse(read(`src/i18n/locales/${locale}/knowledgeGraph.json`))
    assert.equal(json.map.title, locale === 'zh-CN' ? '主题地图' : 'Topic map')
    assert.equal(json.tab.map, json.map.title)
  }
  const view = read('src/views/knowledge/KnowledgeGraphView.vue')
  assert.match(view, /buildTopicMap/)
  assert.match(view, /layoutTopicMap/)
  assert.match(view, /tab = ref\('map'\)/)
  // 对齐 Tau 知识地图画法：连续纸面 + 淡墨主题标签 + 悬停预览，不再是格子/大气泡
  assert.doesNotMatch(view, /topic-bubble|topic-bg|map-topic/)
  assert.match(view, /class="map-area"/)
  assert.match(view, /class="map-cluster-label"/)
  assert.match(view, /class="map-preview"/)
  assert.match(view, /onNodeHover/)
  assert.match(view, /hoverNode/)
  assert.match(view, /mapKind/)
  assert.match(view, /knowledgeGraph\.map\.relations/)
})

test('主题地图文案包含关联数标签', () => {
  for (const locale of ['zh-CN', 'en-US']) {
    const json = JSON.parse(read(`src/i18n/locales/${locale}/knowledgeGraph.json`))
    assert.ok(json.map.relations)
  }
})
