import test from 'node:test'
import assert from 'node:assert/strict'
import {
  createForceLayout,
  stepForceLayout,
  settleForceLayout,
  forcePositions,
  pinNode,
  releaseNode,
  reheatLayout
} from '../../src-electron/knowledge-graph/forceLayout.js'

test('力导向收敛后节点不重叠、不越界', () => {
  const nodes = Array.from({ length: 14 }, (_, index) => ({ id: `n${index}`, ring: index < 5 ? 0 : 1 }))
  const edges = Array.from({ length: 12 }, (_, index) => ({ fromId: `n${index % 5}`, toId: `n${5 + index}` }))
  const layout = createForceLayout(nodes, edges, new Map(), { width: 900, height: 600 })
  settleForceLayout(layout, 220)

  assert.ok(layout.alpha <= 0.02)
  const positions = forcePositions(layout, { breathing: false })
  assert.equal(positions.size, nodes.length)
  for (const point of positions.values()) {
    assert.ok(point.x >= 52 && point.x <= 848)
    assert.ok(point.y >= 52 && point.y <= 548)
  }
  let minDistance = Infinity
  for (let i = 0; i < nodes.length; i += 1) {
    for (let j = i + 1; j < nodes.length; j += 1) {
      const a = positions.get(nodes[i].id)
      const b = positions.get(nodes[j].id)
      minDistance = Math.min(minDistance, Math.hypot(a.x - b.x, a.y - b.y))
    }
  }
  assert.ok(minDistance >= 40, `节点过近: ${minDistance}`)
})

test('呼吸浮动只影响展示坐标，不改变物理状态', () => {
  const nodes = [{ id: 'a', ring: 0 }, { id: 'b', ring: 1 }]
  const layout = createForceLayout(nodes, [{ fromId: 'a', toId: 'b' }], new Map(), { width: 800, height: 500 })
  settleForceLayout(layout, 120)
  const before = layout.states.map(state => ({ x: state.x, y: state.y }))
  const still = forcePositions(layout, { time: 0, breathing: false })
  const moving = forcePositions(layout, { time: 900, breathing: true, amplitude: 3 })
  assert.deepEqual(still.get('a'), { x: before[0].x, y: before[0].y, ring: 0 })
  assert.notDeepEqual(moving.get('a'), still.get('a'))
  assert.deepEqual(layout.states.map(state => ({ x: state.x, y: state.y })), before)
})

test('拖动固定节点后释放会回温布局', () => {
  const nodes = [{ id: 'a', ring: 0 }, { id: 'b', ring: 1 }]
  const layout = createForceLayout(nodes, [{ fromId: 'a', toId: 'b' }], new Map(), { width: 800, height: 500 })
  settleForceLayout(layout, 200)
  pinNode(layout, 'a', 200, 180)
  assert.equal(layout.states[0].fixed, true)
  stepForceLayout(layout)
  assert.equal(layout.states[0].x, 200)
  releaseNode(layout, 'a', { reheat: 0.6 })
  assert.equal(layout.states[0].fixed, false)
  assert.ok(layout.alpha >= 0.6)
  reheatLayout(layout, 1)
  assert.equal(layout.alpha, 1)
})

test('空图与无 Seed 场景安全', () => {
  assert.equal(createForceLayout([], [], new Map()).states.length, 0)
  const layout = createForceLayout([{ id: 'solo', ring: 0 }], [], new Map(), { width: 600, height: 400 })
  assert.equal(stepForceLayout(layout) > 0, true)
  assert.equal(forcePositions(layout, { breathing: false }).has('solo'), true)
})
