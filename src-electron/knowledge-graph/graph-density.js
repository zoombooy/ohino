/**
 * 星图连线降密（纯函数，无 DOM / Node 依赖）
 * ==========================================
 * 思路参考 dsh-WikiBrain 的 graph-density.js（MIT），按 ohino 的文档互链数据裁剪重写。
 *
 * 文档互链来自「共享概念」：A、B 都提到同一概念就有一条关联。全量画会糊成毛球，
 * 所以默认只画「降密主干」：
 *   1. 无向化：A→B 与 B→A 合并成一条可视线（数据层两条边原样保留，这里只算可视层）。
 *   2. 边权：共享概念数越多越重要（mutual 边额外加权）。
 *   3. 按边权降序贪心构造 2 跳骨架：互链必留；其余边若两端在已保留图里 ≤2 跳可达就隐藏，
 *      保证每条被隐藏的边都有一条 ≤2 跳的可见替代路径。
 *   4. 保底：原始度 ≥ minVisibleDegree 的节点至少保留 minVisibleDegree 条可见边，避免孤点。
 *
 * 输出边带 weight（数值）与 backbone（是否属于默认主干）字段。
 */

/** 保底可见度数。 */
export const MIN_VISIBLE_DEGREE = 2
const SEP = '\u0000'

function pairKey(a, b) {
  return a < b ? `${a}${SEP}${b}` : `${b}${SEP}${a}`
}

function edgeEnds(edge) {
  const rawA = edge?.source ?? edge?.fromId
  const rawB = edge?.target ?? edge?.toId
  return [typeof rawA === 'string' ? rawA : '', typeof rawB === 'string' ? rawB : '']
}

/**
 * 把有向边聚成无向对，识别互链并计算边权。
 * 每对输出：{ key, source, target, mutual, weight, edgeCount }。
 */
export function groupEdges(edges = []) {
  const map = new Map()
  for (const edge of edges) {
    const [rawA, rawB] = edgeEnds(edge)
    if (!rawA || !rawB || rawA === rawB) continue
    const [source, target] = rawA < rawB ? [rawA, rawB] : [rawB, rawA]
    const key = pairKey(source, target)
    let group = map.get(key)
    if (!group) {
      group = { key, source, target, forward: false, backward: false, weight: 0, edgeCount: 0 }
      map.set(key, group)
    }
    if (rawA === source) group.forward = true
    else group.backward = true
    group.edgeCount += 1
    // 调用方可在 edge.weight 里直接给边权（如共享概念数）；缺省按出现次数累加
    const w = Number.isFinite(edge?.weight) ? edge.weight : 1
    group.weight += w
  }
  return [...map.values()]
    .map(group => ({
      key: group.key,
      source: group.source,
      target: group.target,
      mutual: group.forward && group.backward,
      weight: group.weight,
      edgeCount: group.edgeCount
    }))
    .sort((a, b) => b.weight - a.weight || (a.source < b.source ? -1 : a.source > b.source ? 1 : a.target < b.target ? -1 : a.target > b.target ? 1 : 0))
}

/** 判断在已有的保留边集合里，a 与 b 是否在 ≤hops 跳内可达。 */
function reachableWithin(adjacency, a, b, hops = 2) {
  if (a === b) return true
  const visited = new Set([a])
  let frontier = [a]
  let remaining = hops
  while (remaining > 0 && frontier.length) {
    const next = []
    for (const node of frontier) {
      for (const neighbor of adjacency.get(node) || []) {
        if (neighbor === b) return true
        if (visited.has(neighbor)) continue
        visited.add(neighbor)
        next.push(neighbor)
      }
    }
    frontier = next
    remaining -= 1
  }
  return false
}

/**
 * 计算默认主干（backbone）。
 * @param {Array} pairs groupEdges 的输出
 * @param {{minVisibleDegree?: number}} options
 * @returns {{ pairs: Array, stats: { pairs:number, mutualPairs:number, backbonePairs:number, hiddenPairs:number } }}
 */
export function analyzeDensity(pairs = [], { minVisibleDegree = MIN_VISIBLE_DEGREE } = {}) {
  const result = pairs.map(pair => ({ ...pair, backbone: false }))
  const fullAdjacency = new Map()
  for (const pair of result) {
    if (!fullAdjacency.has(pair.source)) fullAdjacency.set(pair.source, new Set())
    if (!fullAdjacency.has(pair.target)) fullAdjacency.set(pair.target, new Set())
    fullAdjacency.get(pair.source).add(pair.target)
    fullAdjacency.get(pair.target).add(pair.source)
  }

  const kept = new Map()
  const keptAdjacency = new Map()
  const addEdge = pair => {
    pair.backbone = true
    kept.set(pair.key, pair)
    if (!keptAdjacency.has(pair.source)) keptAdjacency.set(pair.source, new Set())
    if (!keptAdjacency.has(pair.target)) keptAdjacency.set(pair.target, new Set())
    keptAdjacency.get(pair.source).add(pair.target)
    keptAdjacency.get(pair.target).add(pair.source)
  }

  // 1) 互链必留（按边权降序，结果已排序）
  for (const pair of result) if (pair.mutual) addEdge(pair)
  // 2) 其余边：两端在已保留图里 ≤2 跳可达就隐藏，否则保留
  for (const pair of result) {
    if (pair.backbone) continue
    if (!reachableWithin(keptAdjacency, pair.source, pair.target, 2)) addEdge(pair)
  }
  // 3) 保底度数：原始度 ≥ minVisibleDegree 的节点至少保留 minVisibleDegree 条边
  const degrees = new Map()
  for (const [node, neighbors] of fullAdjacency) degrees.set(node, neighbors.size)
  const keptDegree = node => (keptAdjacency.get(node)?.size) || 0
  for (const [node, neighbors] of fullAdjacency) {
    let need = Math.min(minVisibleDegree, neighbors.size) - keptDegree(node)
    if (need <= 0) continue
    // 挑权重高、尚未保留的邻接边补上
    const candidates = result
      .filter(pair => !pair.backbone && (pair.source === node || pair.target === node))
      .sort((a, b) => b.weight - a.weight)
    for (const pair of candidates) {
      if (need <= 0) break
      addEdge(pair)
      need -= 1
    }
  }

  return {
    pairs: result,
    stats: {
      pairs: result.length,
      mutualPairs: result.filter(pair => pair.mutual).length,
      backbonePairs: kept.size,
      hiddenPairs: result.length - kept.size
    }
  }
}

/**
 * 主入口：由文档卡片构造互链图并对连线降密。
 * 节点 = 文档卡片；边 = 共享概念的文档关联（relatedIds）。
 * @param {Array} cards document-cards.js 产出的卡片
 * @param {{withDensity?: boolean, minVisibleDegree?: number}} options
 * @returns {{ nodes: Array, edges: Array, pairs: Array, stats: Object }}
 */
export function buildStarGraph(cards = [], { withDensity = true, minVisibleDegree = MIN_VISIBLE_DEGREE } = {}) {
  const byId = new Map(cards.map(card => [card.id, card]))
  const nodes = cards.map(card => ({
    id: card.id,
    label: card.title || card.sourcePath || card.id,
    type: card.group || 'other',
    fileType: card.fileType || '',
    sourcePath: card.sourcePath || '',
    chunkCount: card.chunkCount || 0,
    card
  }))
  const edges = []
  const seen = new Set()
  for (const card of cards) {
    for (const relatedId of card.relatedIds || []) {
      if (!byId.has(relatedId)) continue
      const key = pairKey(card.id, relatedId)
      if (seen.has(key)) continue
      seen.add(key)
      // 边权 = 共享概念数（两张卡片 tags 的交集大小），至少 1
      const mine = new Set((card.tags || []).map(tag => tag.id))
      const shared = (byId.get(relatedId).tags || []).filter(tag => mine.has(tag.id)).length
      edges.push({
        id: key,
        source: card.id,
        target: relatedId,
        kind: 'related',
        weight: Math.max(1, shared),
        mutual: true // 共享概念天然对称，明细里 relatedIds 双向都有
      })
    }
  }
  const pairs = groupEdges(edges)
  const density = withDensity ? analyzeDensity(pairs, { minVisibleDegree }) : null
  const backboneKeys = new Set((density?.pairs || []).filter(pair => pair.backbone).map(pair => pair.key))
  const visibleEdges = withDensity ? edges.filter(edge => backboneKeys.has(pairKey(edge.source, edge.target))) : edges
  return {
    nodes,
    edges,
    visibleEdges,
    pairs: density?.pairs || pairs,
    stats: density?.stats || { pairs: pairs.length, mutualPairs: pairs.length, backbonePairs: pairs.length, hiddenPairs: 0 }
  }
}
