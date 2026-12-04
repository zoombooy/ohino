/**
 * 轻量力导向布局（纯函数 + 可变状态，供前端逐帧推进）
 * ==========================================================
 * 不引入 d3 等依赖：斥力 + 弹簧引力 + 环形重力 + 阻尼。
 * 环形重力保留"概念 → 表/字段 → 证据"的分层语义，
 * 其余由物理力自然收敛，避免机械圆环的呆板感。
 */

const clamp = (value, min, max) => Math.max(min, Math.min(max, value))

/**
 * 创建可逐步推进的力导向状态。
 * @param nodes 图谱节点（含可选 ring）
 * @param edges 图谱边（fromId / toId）
 * @param seedPositions 初始坐标 Map，一般取径向布局结果，保证收敛稳定
 */
export function createForceLayout(nodes = [], edges = [], seedPositions = new Map(), options = {}) {
  const config = {
    width: 980,
    height: 620,
    padding: 46,
    repulsion: 4200,
    spring: 0.026,
    ringGravity: 0.025,
    centerGravity: 0.0018,
    damping: 0.84,
    alphaDecay: 0.965,
    linkDistance: 168,
    ...options
  }
  const { width, height } = config
  const cx = width / 2
  const cy = height / 2
  const maxRadius = Math.min(width, height) / 2 - config.padding
  const maxRing = Math.max(0, ...nodes.map(node => (Number.isFinite(node.ring) ? node.ring : 0)))

  const states = nodes.map((node, index) => {
    const seed = seedPositions.get(node.id)
    const ring = Number.isFinite(node.ring) ? node.ring : 0
    const angle = seed
      ? Math.atan2(seed.y - cy, seed.x - cx)
      : -Math.PI / 2 + (index / Math.max(1, nodes.length)) * Math.PI * 2
    const radius = seed
      ? Math.hypot(seed.x - cx, seed.y - cy)
      : maxRadius * (maxRing === 0 ? 0 : 0.36 + 0.52 * (ring / Math.max(1, maxRing)))
    return {
      id: node.id,
      ring,
      x: seed ? seed.x : cx + Math.cos(angle) * radius,
      y: seed ? seed.y : cy + Math.sin(angle) * radius,
      vx: 0,
      vy: 0,
      phase: index * 1.37 + ring * 0.41,
      fixed: false
    }
  })
  const indexById = new Map(states.map((state, index) => [state.id, index]))
  const links = edges
    .map(edge => ({ a: indexById.get(edge.fromId), b: indexById.get(edge.toId) }))
    .filter(link => link.a !== undefined && link.b !== undefined && link.a !== link.b)

  const targetRadius = ring => (maxRing === 0 ? 0 : maxRadius * (0.36 + 0.52 * (ring / maxRing)))

  return { states, links, config, cx, cy, maxRadius, targetRadius, alpha: 1 }
}

/** 推进一帧物理模拟，返回当前 alpha */
export function stepForceLayout(layout) {
  if (!layout || !layout.states?.length) return 0
  const { states, links, config, cx, cy, maxRadius, targetRadius } = layout
  const alpha = layout.alpha
  const n = states.length

  // 斥力：所有节点两两排斥，近距离时加强，避免标签重叠
  for (let i = 0; i < n; i += 1) {
    const a = states[i]
    for (let j = i + 1; j < n; j += 1) {
      const b = states[j]
      let dx = a.x - b.x
      let dy = a.y - b.y
      let dist2 = dx * dx + dy * dy
      if (dist2 < 1) {
        dx = (i % 2 ? 1 : -1) * 0.7
        dy = (j % 2 ? 1 : -1) * 0.7
        dist2 = dx * dx + dy * dy
      }
      const distance = Math.sqrt(dist2)
      const force = config.repulsion / Math.max(900, dist2)
      const fx = (dx / distance) * force
      const fy = (dy / distance) * force
      if (!a.fixed) { a.vx += fx; a.vy += fy }
      if (!b.fixed) { b.vx -= fx; b.vy -= fy }
    }
  }

  // 弹簧：相连节点互相牵引，跨层距离稍长
  for (const link of links) {
    const a = states[link.a]
    const b = states[link.b]
    const dx = b.x - a.x
    const dy = b.y - a.y
    const distance = Math.max(1, Math.hypot(dx, dy))
    const target = config.linkDistance * (1 + 0.22 * Math.abs(a.ring - b.ring))
    const force = (distance - target) * config.spring
    const fx = (dx / distance) * force
    const fy = (dy / distance) * force
    if (!a.fixed) { a.vx += fx; a.vy += fy }
    if (!b.fixed) { b.vx -= fx; b.vy -= fy }
  }

  // 环形重力 + 弱向心力：维持分层结构并防止整体漂移
  for (const state of states) {
    if (state.fixed) continue
    const radius = Math.max(1, Math.hypot(state.x - cx, state.y - cy))
    const desired = targetRadius(state.ring)
    const pull = (desired - radius) * config.ringGravity
    state.vx += ((state.x - cx) / radius) * pull - (state.x - cx) * config.centerGravity
    state.vy += ((state.y - cy) / radius) * pull - (state.y - cy) * config.centerGravity
  }

  for (const state of states) {
    if (state.fixed) { state.vx = 0; state.vy = 0; continue }
    state.vx *= config.damping
    state.vy *= config.damping
    state.x = clamp(state.x + state.vx * alpha, config.padding, config.width - config.padding)
    state.y = clamp(state.y + state.vy * alpha, config.padding, config.height - config.padding)
    if (state.x <= config.padding || state.x >= config.width - config.padding) state.vx = 0
    if (state.y <= config.padding || state.y >= config.height - config.padding) state.vy = 0
  }

  layout.alpha = Math.max(0, alpha * config.alphaDecay)
  return layout.alpha
}

/** 同步收敛到稳定状态，供测试或无需动画的场景使用 */
export function settleForceLayout(layout, iterations = 160) {
  for (let i = 0; i < iterations && layout.alpha > 0.02; i += 1) stepForceLayout(layout)
  return layout
}

/**
 * 生成当前帧的展示坐标：基础物理位置 + 轻微呼吸浮动。
 * 呼吸不参与物理计算，因此不会破坏收敛结果。
 */
export function forcePositions(layout, { time = 0, breathing = true, amplitude = 2.6 } = {}) {
  const result = new Map()
  if (!layout) return result
  for (const state of layout.states) {
    const wave = breathing
      ? Math.sin(time / 1150 + state.phase) * amplitude
      : 0
    const swell = breathing
      ? Math.cos(time / 1490 + state.phase * 0.73) * amplitude * 0.6
      : 0
    result.set(state.id, {
      x: state.x + wave,
      y: state.y + swell,
      ring: state.ring
    })
  }
  return result
}

/** 拖动开始/移动/结束：固定节点坐标，松手后恢复物理 */
export function pinNode(layout, id, x, y) {
  const state = layout?.states?.find(item => item.id === id)
  if (!state) return
  state.fixed = true
  state.x = x
  state.y = y
  state.vx = 0
  state.vy = 0
}

export function releaseNode(layout, id, { reheat = 0.45 } = {}) {
  const state = layout?.states?.find(item => item.id === id)
  if (!state) return
  state.fixed = false
  layout.alpha = Math.max(layout.alpha, reheat)
}

/** 数据变化时整体回温，让新图重新散开 */
export function reheatLayout(layout, alpha = 1) {
  if (layout) layout.alpha = Math.max(0, Math.min(1, alpha))
}
