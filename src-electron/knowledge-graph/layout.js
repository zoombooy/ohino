/**
 * 图谱可视化分层布局（纯函数，2D / 3D 共用）
 * =========================================
 * 参考 kgstrata 的分层契约：概念层 → 物理层 → 证据层。
 * 布局只决定节点坐标，不改变图谱语义；节点 ID 与边保持原样。
 */

export const LAYERS = [
  { id: 'concept', label: '业务概念层', kinds: ['term', 'entity'], color: '#6366f1' },
  { id: 'physical', label: '物理数据层', kinds: ['table', 'column'], color: '#0ea5e9' },
  { id: 'evidence', label: '证据层', kinds: ['document', 'example'], color: '#f59e0b' }
]

export function layerOf(kind) {
  const normalized = String(kind || '').toLowerCase()
  return LAYERS.find(layer => layer.kinds.includes(normalized)) || LAYERS[1]
}

/**
 * 二维分层布局：每层一列，层内按数量均匀铺开；节点过多时自动换行成子列。
 * @returns {Map<string, {x:number,y:number,layer:string,column:number}>}
 */
export function layout2d(nodes = [], { width = 900, height = 560, subColumnSize = 12 } = {}) {
  const result = new Map()
  const groups = new Map(LAYERS.map(layer => [layer.id, []]))
  for (const node of nodes) {
    const layer = layerOf(node.kind)
    groups.get(layer.id).push(node)
  }
  const layerWidth = width / LAYERS.length
  LAYERS.forEach((layer, layerIndex) => {
    const items = groups.get(layer.id)
    const columns = Math.max(1, Math.ceil(items.length / subColumnSize))
    const colWidth = layerWidth / columns
    items.forEach((node, index) => {
      const column = Math.floor(index / subColumnSize)
      const positionInColumn = index % subColumnSize
      const countInColumn = Math.min(subColumnSize, items.length - column * subColumnSize)
      const x = layerIndex * layerWidth + column * colWidth + colWidth / 2
      const y = countInColumn <= 1
        ? height / 2
        : 48 + (positionInColumn / (countInColumn - 1)) * (height - 96)
      result.set(node.id, { x, y, layer: layer.id, column })
    })
  })
  return result
}

/**
 * 三维分层布局：层沿 X 轴分开，层内用黄金角螺旋铺在 YZ 平面。
 * @returns {Map<string, {x:number,y:number,z:number,layer:string}>}
 */
export function layout3d(nodes = [], { layerGap = 26, spread = 14 } = {}) {
  const result = new Map()
  const groups = new Map(LAYERS.map(layer => [layer.id, []]))
  for (const node of nodes) groups.get(layerOf(node.kind).id).push(node)
  const golden = Math.PI * (3 - Math.sqrt(5))
  LAYERS.forEach((layer, layerIndex) => {
    groups.get(layer.id).forEach((node, index) => {
      const radius = spread * Math.sqrt((index + 0.5) / Math.max(1, groups.get(layer.id).length))
      const angle = index * golden
      result.set(node.id, {
        x: (layerIndex - 1) * layerGap,
        y: radius * Math.cos(angle),
        z: radius * Math.sin(angle),
        layer: layer.id
      })
    })
  })
  return result
}

/**
 * 径向分层布局：概念环居中，关联节点按与内环的连接关系聚类展开。
 * 同锚点的外环节点扇形排布，减少连线交叉与节点重叠。
 * @returns {Map<string,{x,y,ring,angle}>}
 */
export function radialLayout(nodes = [], edges = [], { width = 900, height = 620, innerRatio = 0.52 } = {}) {
  const result = new Map()
  if (!nodes.length) return result
  const cx = width / 2
  const cy = height / 2
  const maxRadius = Math.min(width, height) / 2 - 42
  const byId = new Map(nodes.map(node => [node.id, node]))
  const rings = new Map()
  for (const node of nodes) {
    const ring = Number.isFinite(node.ring) ? node.ring : 0
    if (!rings.has(ring)) rings.set(ring, [])
    rings.get(ring).push(node)
  }
  const ringKeys = [...rings.keys()].sort((a, b) => a - b)
  const maxRing = Math.max(1, ringKeys[ringKeys.length - 1] || 0)
  const place = (id, ring, angle, radius) => {
    result.set(id, { x: cx + Math.cos(angle) * radius, y: cy + Math.sin(angle) * radius, ring, angle })
  }
  const inner = rings.get(0) || []
  // 单概念放圆心；多概念放内圈并按数量调整半径，保证相邻节点间距足够
  const singleFocus = inner.length === 1
  const radiusOf = ring => singleFocus
    ? (ring === 0 ? 0 : maxRadius * (0.55 + 0.4 * (ring - 1) / Math.max(1, maxRing - 1)))
    : maxRadius * (0.42 + 0.5 * (ring / Math.max(1, maxRing)))
  inner.forEach((node, index) => {
    const angle = -Math.PI / 2 + (index / Math.max(1, inner.length)) * Math.PI * 2
    place(node.id, 0, angle, singleFocus ? 0 : radiusOf(0))
  })

  // 外环：先找每个节点在内环的锚点，再按锚点分组扇形展开
  for (let ringIndex = 1; ringIndex < ringKeys.length; ringIndex += 1) {
    const ring = ringKeys[ringIndex]
    const items = rings.get(ring) || []
    const groups = new Map()
    for (const node of items) {
      let anchorId = null
      for (const edge of edges) {
        const other = edge.fromId === node.id ? edge.toId : (edge.toId === node.id ? edge.fromId : null)
        if (!other || other === node.id) continue
        const otherRing = byId.get(other)?.ring
        if (Number.isFinite(otherRing) && otherRing < ring) { anchorId = other; break }
      }
      if (!anchorId || !result.has(anchorId)) anchorId = inner[0]?.id
      if (!groups.has(anchorId)) groups.set(anchorId, [])
      groups.get(anchorId).push(node.id)
    }
    const anchorIds = [...groups.keys()]
    // 单锚点时整圈均分；多锚点时每个锚点占一个扇区，避免节点挤成一条线
    const span = (Math.PI * 2) / Math.max(1, anchorIds.length)
    anchorIds.forEach((anchorId, groupIndex) => {
      const ids = groups.get(anchorId)
      const base = result.get(anchorId)
      const baseAngle = base?.angle ?? (-Math.PI / 2 + groupIndex * span)
      ids.forEach((id, index) => {
        const angle = anchorIds.length === 1
          ? -Math.PI / 2 + (index / ids.length) * Math.PI * 2
          : baseAngle + (index - (ids.length - 1) / 2) * (span / Math.max(1, ids.length))
        place(id, ring, angle, radiusOf(ring))
      })
    })
  }
  return result
}

/** 供路径回放：把节点路径转换成可读标签链 */
export function pathLabels(path = [], nodesById = new Map()) {
  return path.map(id => nodesById.get(id)?.displayName || nodesById.get(id)?.label || id).join(' → ')
}
