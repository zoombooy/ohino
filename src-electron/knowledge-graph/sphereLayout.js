/**
 * 球面星图布局（纯函数，无 DOM / Node 依赖，前端与测试共用）
 * =============================================================
 * 思路参考 dsh-WikiBrain 的 layout-core.js（MIT）：不再按类型分球冠，而是把
 * 节点铺满整个球面（黄金螺旋点阵，均匀无空洞），再按「链接连通性」分配位置——
 * 相连的节点挨得近，颜色（文档类型）自然打散。最后做固定 seed 的局部交换，
 * 让相关边总长进一步缩短。节点多时球面自动撑大（R = 系数 · ∛N）。
 *
 * 这里是 ohino 风格重写，只保留 ohino 星图需要的能力：
 * - 全量布局（ohino 每次换库/换筛选都重建，不做增量锚点）；
 * - 可选「类型吸附」：同类型节点更容易抱团（滑杆控制，0 = 纯按连通性）。
 */

/** 布局算法版本：算法/参数改动就 +1，用于缓存失效判断。 */
export const LAYOUT_VERSION = 1

/** 球半径系数：R = RADIUS_FACTOR · ∛N。 */
export const RADIUS_FACTOR = 15
/** 默认固定 seed，保证同一输入逐位一致。 */
export const DEFAULT_SEED = 20261209
/** 局部交换轮数 / 每轮尝试次数。 */
const SWAP_ROUNDS = 3
const SWAP_TRIES = 4000
/** 挑空闲点时最多比较的候选数（其余按步长抽样）。 */
const CANDIDATE_SAMPLES = 600
/** 边长比较的浮点余量：严格变小才接受。 */
const EPSILON = 1e-12
/** 黄金角。 */
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5))

/** 坐标保留 3 位小数并消掉 -0。 */
export function round3(value) {
  const rounded = Math.round(value * 1000) / 1000
  return rounded === 0 ? 0 : rounded
}

/** 固定 seed 的线性同余 PRNG（只用于局部交换，保证可复现）。 */
export function createRandom(seed) {
  let state = (Number(seed) >>> 0) || 1
  return function random() {
    state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff
    return state / 0x7fffffff
  }
}

/** 单位球面上的 count 个黄金螺旋点（近似均匀、互不重复）。 */
export function buildLattice(count) {
  const points = []
  for (let i = 0; i < count; i += 1) {
    // 取带偏移的纬度，避免正好落在两极；count=1 时落在赤道上
    const y = count === 1 ? 0 : 1 - (2 * (i + 0.5)) / count
    const ring = Math.sqrt(Math.max(0, 1 - y * y))
    const theta = GOLDEN_ANGLE * i
    points.push([Math.cos(theta) * ring, y, Math.sin(theta) * ring])
  }
  return points
}

function nodeId(value) {
  if (typeof value === 'string') return value
  if (value && typeof value === 'object' && typeof value.id === 'string') return value.id
  return ''
}

/**
 * 无向邻接表（a→b 与 b→a 只产生一个邻居）。
 * 指向不存在节点的边、自环、重复边都忽略。
 * edges 形如 { source, target } 或 { fromId, toId }。
 */
export function buildAdjacency(ids, edges = []) {
  const index = new Map(ids.map((id, i) => [id, i]))
  const sets = Array.from({ length: ids.length }, () => new Set())
  for (const edge of edges) {
    const rawA = edge?.source ?? edge?.fromId
    const rawB = edge?.target ?? edge?.toId
    const a = index.get(nodeId(rawA))
    const b = index.get(nodeId(rawB))
    if (a === undefined || b === undefined || a === b) continue
    sets[a].add(b)
    sets[b].add(a)
  }
  return sets.map(neighbors => [...neighbors])
}

/**
 * BFS 放置顺序：从度数最大的节点出发（并列取 id 字典序最小），
 * 邻居按度数降序、id 升序入队；不连通分量依次处理。
 */
export function orderByConnectivity(ids, adjacency) {
  const total = ids.length
  const degree = adjacency.map(neighbors => neighbors.length)
  const seen = new Uint8Array(total)
  const order = new Int32Array(total)
  const queue = new Int32Array(total)
  let head = 0
  let tail = 0
  let written = 0
  const compare = (a, b) => degree[b] - degree[a] || (ids[a] < ids[b] ? -1 : ids[a] > ids[b] ? 1 : 0)

  while (written < total) {
    if (head >= tail) {
      let start = -1
      for (let i = 0; i < total; i += 1) {
        if (seen[i]) continue
        if (start < 0 || compare(i, start) < 0) start = i
      }
      if (start < 0) break
      seen[start] = 1
      queue[tail] = start
      tail += 1
    }
    const current = queue[head]
    head += 1
    order[written] = current
    written += 1
    const next = adjacency[current].filter(neighbor => !seen[neighbor])
    next.sort(compare)
    for (const neighbor of next) {
      seen[neighbor] = 1
      queue[tail] = neighbor
      tail += 1
    }
  }
  return order
}

/** 在 free 里按步长抽样取 dot 分最大的点（完全平手时保留序号更小的）。 */
function bestFreePoint(points, free, scoreOf) {
  const step = Math.max(1, Math.floor(free.length / CANDIDATE_SAMPLES))
  let best = free[0]
  let bestScore = -Infinity
  for (let i = 0; i < free.length; i += step) {
    const pointIndex = free[i]
    const score = scoreOf(points[pointIndex])
    if (score > bestScore) {
      bestScore = score
      best = pointIndex
    }
  }
  return best
}

function unitVector(vector) {
  const [x, y, z] = vector
  const length = Math.hypot(x, y, z)
  if (!(length > 1e-9)) return null
  return [x / length, y / length, z / length]
}

/**
 * 给一个节点挑点阵点：有已放邻居 → 取邻居质心方向最近的空闲点；
 * 没有 → 取序号最小的空闲点（保持点阵均匀扫过）。
 */
function pickFreePoint(node, pointOf, adjacency, points, free) {
  let cx = 0
  let cy = 0
  let cz = 0
  let count = 0
  for (const neighbor of adjacency[node]) {
    const index = pointOf[neighbor]
    if (index < 0) continue
    const dir = points[index]
    cx += dir[0]
    cy += dir[1]
    cz += dir[2]
    count += 1
  }
  if (count === 0) return free[0]
  const centroid = unitVector([cx, cy, cz])
  if (!centroid) return free[0]
  const [dx, dy, dz] = centroid
  return bestFreePoint(points, free, point => point[0] * dx + point[1] * dy + point[2] * dz)
}

/** 按 BFS 顺序逐节点分配点阵位。 */
export function assignPoints(order, adjacency, points) {
  const total = order.length
  const pointOf = new Int32Array(total).fill(-1)
  const free = []
  for (let i = 0; i < total; i += 1) free.push(i)
  for (let k = 0; k < total; k += 1) {
    const node = order[k]
    const chosen = pickFreePoint(node, pointOf, adjacency, points, free)
    free.splice(free.indexOf(chosen), 1)
    pointOf[node] = chosen
  }
  return pointOf
}

/** 一个节点放在某个点上的「相邻边长之和」。 */
function nodeLengthAt(node, pointIndex, pointOf, adjacency, points) {
  const p = points[pointIndex]
  let sum = 0
  for (const neighbor of adjacency[node]) {
    const index = pointOf[neighbor]
    if (index < 0) continue
    const q = points[index]
    sum += Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2])
  }
  return sum
}

/** 一对节点相关的边长度之和（只算一次 a-b）。 */
function incidentLength(a, b, pointOf, adjacency, points) {
  let sum = 0
  for (const neighbor of adjacency[a]) {
    const pa = pointOf[a]
    const q = pointOf[neighbor]
    if (q < 0) continue
    const pointA = points[pa]
    const pointQ = points[q]
    sum += Math.hypot(pointA[0] - pointQ[0], pointA[1] - pointQ[1], pointA[2] - pointQ[2])
  }
  for (const neighbor of adjacency[b]) {
    if (neighbor === a) continue
    const pb = pointOf[b]
    const q = pointOf[neighbor]
    if (q < 0) continue
    const pointB = points[pb]
    const pointQ = points[q]
    sum += Math.hypot(pointB[0] - pointQ[0], pointB[1] - pointQ[1], pointB[2] - pointQ[2])
  }
  return sum
}

/**
 * 局部交换优化：随机两节点互换点阵位置，代价严格变小才保留。
 * 类型吸附：代价里加 alpha · (1 - cos(节点方向, 该类型质心方向))，
 * 每轮重算质心——相当于给同类型加一点弱引力，连线权重仍占主导。
 */
export function refineSwaps({ pointOf, points, adjacency, rounds = SWAP_ROUNDS, tries = SWAP_TRIES, random, typeOf = null, alpha = 0 }) {
  const total = pointOf.length
  if (total < 2) return 0
  let accepted = 0
  const useCohesion = Array.isArray(typeOf) && alpha > 0

  const members = new Map()
  if (useCohesion) {
    for (let i = 0; i < total; i += 1) {
      const type = typeOf[i]
      if (type == null || type === '') continue
      if (!members.has(type)) members.set(type, [])
      members.get(type).push(i)
    }
  }
  const centroids = new Map()
  const refreshCentroids = () => {
    centroids.clear()
    for (const [type, list] of members) {
      let x = 0
      let y = 0
      let z = 0
      for (const node of list) {
        const point = points[pointOf[node]]
        if (!point) continue
        x += point[0]
        y += point[1]
        z += point[2]
      }
      const length = Math.hypot(x, y, z)
      if (length > 1e-9) centroids.set(type, [x / length, y / length, z / length])
    }
  }
  const typeTerm = (node, pointIndex) => {
    if (!useCohesion) return 0
    const centroid = centroids.get(typeOf[node])
    if (!centroid) return 0
    const point = points[pointIndex]
    return 1 - (point[0] * centroid[0] + point[1] * centroid[1] + point[2] * centroid[2])
  }
  const pairCost = (a, b) =>
    incidentLength(a, b, pointOf, adjacency, points) + alpha * (typeTerm(a, pointOf[a]) + typeTerm(b, pointOf[b]))
  if (useCohesion) refreshCentroids()

  for (let round = 0; round < rounds; round += 1) {
    if (useCohesion && round > 0) refreshCentroids()
    for (let attempt = 0; attempt < tries; attempt += 1) {
      const a = Math.floor(random() * total)
      const b = Math.floor(random() * total)
      if (a === b) continue
      const before = pairCost(a, b)
      if (before === 0) continue
      const pointA = pointOf[a]
      const pointB = pointOf[b]
      pointOf[a] = pointB
      pointOf[b] = pointA
      if (pairCost(a, b) < before - EPSILON) {
        accepted += 1
      } else {
        pointOf[a] = pointA
        pointOf[b] = pointB
      }
    }
  }
  return accepted
}

/**
 * 计算球面坐标（主入口，纯函数）。
 * @param {Object} options
 * @param {{id:string, type?:string}[]} options.nodes
 * @param {{source:unknown,target:unknown}[]|{fromId:unknown,toId:unknown}[]} options.edges
 * @param {number} [options.seed]
 * @param {number} [options.cohesion] 类型吸附系数（0 = 纯按连通性）
 * @param {number} [options.radiusFactor]
 * @returns {{positions: Record<string,[number,number,number]>, radius: number, version: number}}
 */
export function layoutSphere({
  nodes = [],
  edges = [],
  seed = DEFAULT_SEED,
  cohesion = 0,
  radiusFactor = RADIUS_FACTOR
} = {}) {
  const ids = []
  const types = []
  for (const raw of nodes) {
    const id = nodeId(raw)
    if (!id || ids.includes(id)) continue
    ids.push(id)
    const type = raw?.type
    types.push(typeof type === 'string' && type ? type : null)
  }
  const total = ids.length
  if (total === 0) return { positions: {}, radius: 0, version: LAYOUT_VERSION }

  const adjacency = buildAdjacency(ids, edges)
  const order = orderByConnectivity(ids, adjacency)
  const points = buildLattice(total)
  const radius = radiusFactor * Math.cbrt(total)
  const pointOf = assignPoints(order, adjacency, points)
  const random = createRandom(seed)
  refineSwaps({ pointOf, points, adjacency, random, typeOf: types, alpha: Number(cohesion) || 0 })

  const positions = {}
  for (let i = 0; i < total; i += 1) {
    const point = points[pointOf[i]]
    positions[ids[i]] = [round3(point[0] * radius), round3(point[1] * radius), round3(point[2] * radius)]
  }
  return { positions, radius, version: LAYOUT_VERSION }
}
