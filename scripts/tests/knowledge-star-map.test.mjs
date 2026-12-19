import assert from 'node:assert/strict'
import test from 'node:test'
import {
  layoutSphere, buildLattice, buildAdjacency, orderByConnectivity, round3
} from '../../src-electron/knowledge-graph/sphereLayout.js'
import {
  buildStarGraph, groupEdges, analyzeDensity, MIN_VISIBLE_DEGREE
} from '../../src-electron/knowledge-graph/graph-density.js'

// ---------- 球面布局 ----------

test('黄金螺旋点阵：数量正确、单位长度、两极无点', () => {
  const points = buildLattice(50)
  assert.equal(points.length, 50)
  for (const p of points) {
    assert.ok(Math.abs(Math.hypot(...p) - 1) < 1e-6)
    assert.ok(Math.abs(p[1]) < 1) // 不落在两极
  }
  // 无重复
  const keys = new Set(points.map(p => p.map(round3).join(',')))
  assert.equal(keys.size, 50)
})

test('球面布局：坐标在球面上、半径随节点数增长、结果可复现', () => {
  const nodes = [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }]
  const edges = [
    { source: 'a', target: 'b' }, { source: 'b', target: 'c' },
    { source: 'c', target: 'd' }, { source: 'd', target: 'a' }
  ]
  const result = layoutSphere({ nodes, edges })
  assert.equal(Object.keys(result.positions).length, 4)
  assert.ok(result.radius > 0)
  for (const coord of Object.values(result.positions)) {
    const r = Math.hypot(...coord)
    assert.ok(Math.abs(r - result.radius) < 0.01, `半径 ${r} 应接近 ${result.radius}`)
  }
  const again = layoutSphere({ nodes, edges })
  assert.deepEqual(result.positions, again.positions)
})

test('球面布局：节点越多半径越大，空输入安全', () => {
  const small = layoutSphere({ nodes: Array.from({ length: 8 }, (_, i) => ({ id: `n${i}` })) })
  const large = layoutSphere({ nodes: Array.from({ length: 64 }, (_, i) => ({ id: `n${i}` })) })
  assert.ok(large.radius > small.radius)
  assert.deepEqual(layoutSphere({ nodes: [] }).positions, {})
})

test('连通性顺序：度数大的节点排前面', () => {
  const ids = ['a', 'b', 'c', 'd']
  const adjacency = buildAdjacency(ids, [
    { source: 'a', target: 'b' }, { source: 'a', target: 'c' }, { source: 'a', target: 'd' },
    { source: 'b', target: 'c' }
  ])
  const order = [...orderByConnectivity(ids, adjacency)]
  assert.equal(ids[order[0]], 'a') // a 度数最大
})

test('类型吸附开启时仍能产出合法坐标', () => {
  const nodes = [
    { id: 'a', type: 'pdf' }, { id: 'b', type: 'pdf' },
    { id: 'c', type: 'sheet' }, { id: 'd', type: 'sheet' }
  ]
  const edges = [{ source: 'a', target: 'c' }, { source: 'b', target: 'd' }, { source: 'a', target: 'b' }]
  const result = layoutSphere({ nodes, edges, cohesion: 1.5 })
  assert.equal(Object.keys(result.positions).length, 4)
  for (const coord of Object.values(result.positions)) assert.ok(coord.every(Number.isFinite))
})

// ---------- 连线降密 ----------

function cardsFixture() {
  return [
    { id: 'd1', title: 'A.pdf', sourcePath: 'A.pdf', group: 'pdf', fileType: 'PDF', chunkCount: 2, tags: [{ id: 't1' }, { id: 't2' }], relatedIds: ['d2', 'd3'] },
    { id: 'd2', title: 'B.docx', sourcePath: 'B.docx', group: 'word', fileType: 'DOCX', chunkCount: 1, tags: [{ id: 't1' }], relatedIds: ['d1'] },
    { id: 'd3', title: 'C.xlsx', sourcePath: 'C.xlsx', group: 'sheet', fileType: 'XLSX', chunkCount: 1, tags: [{ id: 't2' }], relatedIds: ['d1'] }
  ]
}

test('buildStarGraph：节点来自文档卡片，边来自共享概念关联', () => {
  const graph = buildStarGraph(cardsFixture())
  assert.equal(graph.nodes.length, 3)
  assert.equal(graph.nodes[0].type, 'pdf')
  assert.equal(graph.nodes[0].label, 'A.pdf')
  assert.ok(graph.edges.length >= 2)
  assert.ok(graph.edges.every(edge => edge.kind === 'related'))
})

test('边权按共享概念数计算', () => {
  const graph = buildStarGraph(cardsFixture())
  const d1d2 = graph.edges.find(e => [e.source, e.target].includes('d2') && [e.source, e.target].includes('d1'))
  assert.equal(d1d2.weight, 1) // d1 与 d2 只共享 t1
})

test('无效关联（指向不存在卡片）被忽略', () => {
  const cards = cardsFixture()
  cards[1].relatedIds = ['d1', 'ghost']
  const graph = buildStarGraph(cards)
  assert.ok(!graph.edges.some(edge => edge.source === 'ghost' || edge.target === 'ghost'))
})

test('降密：互链保留为 backbone，统计字段齐全', () => {
  const edges = [
    { source: 'a', target: 'b' }, { source: 'b', target: 'a' }, // 互链
    { source: 'b', target: 'c' }, { source: 'c', target: 'd' }, { source: 'a', target: 'd' }
  ]
  const pairs = groupEdges(edges)
  const { stats } = analyzeDensity(pairs)
  assert.equal(stats.mutualPairs, 1)
  assert.equal(stats.pairs, 4)
  assert.ok(stats.backbonePairs + stats.hiddenPairs === stats.pairs)
})

test('关闭降密时所有边可见', () => {
  const graph = buildStarGraph(cardsFixture(), { withDensity: false })
  assert.equal(graph.visibleEdges.length, graph.edges.length)
  assert.equal(graph.stats.hiddenPairs, 0)
})

test('保底度数：高度数节点至少保留 MIN_VISIBLE_DEGREE 条边', () => {
  const cards = [
    { id: 'h', title: 'H', group: 'pdf', tags: [{ id: 't1' }, { id: 't2' }, { id: 't3' }], relatedIds: ['a', 'b', 'c'] },
    { id: 'a', title: 'A', group: 'text', tags: [{ id: 't1' }], relatedIds: [] },
    { id: 'b', title: 'B', group: 'text', tags: [{ id: 't2' }], relatedIds: [] },
    { id: 'c', title: 'C', group: 'text', tags: [{ id: 't3' }], relatedIds: [] }
  ]
  const graph = buildStarGraph(cards)
  const visibleDegree = graph.visibleEdges.filter(e => e.source === 'h' || e.target === 'h').length
  assert.ok(visibleDegree >= MIN_VISIBLE_DEGREE)
})

// ---------- 配色纯函数（不加载 Vue 响应式，单独导入会触发 vue，故用动态 import 断言常量）----------

test('配色模块常量齐全', async () => {
  const mod = await import('../../src/views/knowledge/composables/useStarPalette.js')
  assert.deepEqual(mod.BUILTIN_IDS, ['a', 'b', 'c'])
  assert.deepEqual(mod.TYPE_ORDER, ['pdf', 'word', 'sheet', 'slide', 'text', 'other'])
  assert.equal(mod.normalizeColor('#ffffff'), '#ffffff')
  assert.equal(mod.normalizeColor('red'), null)
  const palette = mod.resolvePalette('a')
  assert.equal(Object.keys(palette.colors).length, 6)
  assert.equal(mod.colorForType('a', null, 'unknown'), palette.colors.other)
})
