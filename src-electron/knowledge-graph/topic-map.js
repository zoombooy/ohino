/**
 * 主题知识地图（纯函数）
 * =====================
 * 参考 Tau 的「所有笔记自动聚成主题」：不引入外部服务，只用文档卡片上已有的抽取概念。
 * 概念共现越密，越可能被并入同一主题；文档按命中的概念归入主题，连线表示主题间的共现关系。
 * 本模块不访问数据库、不发网络请求，便于单测与在渲染进程直接调用。
 */

const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5))
const TOPIC_HUES = [212, 268, 330, 18, 46, 152, 188, 292]

function asText(value) {
  return value == null ? '' : String(value).trim()
}

function pairKey(a, b) {
  return a < b ? `${a}::${b}` : `${b}::${a}`
}

/**
 * 由文档卡片构造主题地图。
 * @param cards 文档卡片数组，需含 id / tags[{id,name}] / modifiedAt
 * @returns {{topics:Array, links:Array, stats:Object}}
 */
export function buildTopicMap(cards = [], options = {}) {
  const {
    maxConcepts = 32,
    mergeThreshold = 0.25,
    maxTagsPerDoc = 8
  } = options

  const usable = (Array.isArray(cards) ? cards : []).filter(card => card && asText(card.id))
  const conceptDocs = new Map()
  const conceptNames = new Map()

  for (const card of usable) {
    const seen = new Set()
    for (const tag of (card.tags || []).slice(0, maxTagsPerDoc)) {
      const id = asText(tag?.id)
      if (!id || seen.has(id)) continue
      seen.add(id)
      if (!conceptDocs.has(id)) conceptDocs.set(id, new Set())
      conceptDocs.get(id).add(card.id)
      if (!conceptNames.has(id)) conceptNames.set(id, asText(tag.name) || id)
    }
  }

  // 高频概念优先，保证主题标签稳定；同频按 id 排序避免对象顺序抖动
  const conceptIds = [...conceptDocs.entries()]
    .sort((a, b) => b[1].size - a[1].size || a[0].localeCompare(b[0]))
    .slice(0, maxConcepts)
    .map(([id]) => id)
  const conceptSet = new Set(conceptIds)

  // 共现权重：同一文档里的任意两个概念各记一次
  const pairWeight = new Map()
  for (const card of usable) {
    const ids = []
    const seen = new Set()
    for (const tag of (card.tags || []).slice(0, maxTagsPerDoc)) {
      const id = asText(tag?.id)
      if (!id || !conceptSet.has(id) || seen.has(id)) continue
      seen.add(id)
      ids.push(id)
    }
    for (let i = 0; i < ids.length; i += 1) {
      for (let j = i + 1; j < ids.length; j += 1) {
        const key = pairKey(ids[i], ids[j])
        pairWeight.set(key, (pairWeight.get(key) || 0) + 1)
      }
    }
  }

  const clusters = conceptIds.map(id => ({
    conceptIds: [id],
    docs: new Set(conceptDocs.get(id))
  }))

  const weightBetween = (left, right) => {
    let total = 0
    for (const a of left.conceptIds) {
      for (const b of right.conceptIds) {
        if (a === b) continue
        total += pairWeight.get(pairKey(a, b)) || 0
      }
    }
    return total
  }

  // 贪心凝聚：选余弦相似度最高的一对合并；低于阈值就停止，避免把无关概念硬揉在一起
  for (;;) {
    let best = null
    for (let i = 0; i < clusters.length; i += 1) {
      for (let j = i + 1; j < clusters.length; j += 1) {
        const shared = weightBetween(clusters[i], clusters[j])
        if (!shared) continue
        const score = shared / Math.sqrt(clusters[i].docs.size * clusters[j].docs.size)
        if (!best || score > best.score) best = { i, j, score }
      }
    }
    if (!best || best.score < mergeThreshold) break
    const [left, right] = [clusters[best.i], clusters[best.j]]
    clusters[best.i] = {
      conceptIds: [...left.conceptIds, ...right.conceptIds],
      docs: new Set([...left.docs, ...right.docs])
    }
    clusters.splice(best.j, 1)
  }

  const topicOfConcept = new Map()
  clusters.forEach((cluster, index) => {
    for (const id of cluster.conceptIds) topicOfConcept.set(id, index)
  })

  // 文档归主题：命中概念最多的主题胜出；平票时选已有成员更多的主题
  const docsByTopic = clusters.map(() => [])
  const miscDocs = []
  for (const card of usable) {
    const votes = new Map()
    for (const tag of (card.tags || []).slice(0, maxTagsPerDoc)) {
      const index = topicOfConcept.get(asText(tag?.id))
      if (index == null) continue
      votes.set(index, (votes.get(index) || 0) + 1)
    }
    if (!votes.size) {
      miscDocs.push(card)
      continue
    }
    const bestIndex = [...votes.entries()].sort((a, b) =>
      b[1] - a[1] || docsByTopic[b[0]].length - docsByTopic[a[0]].length || a[0] - b[0]
    )[0][0]
    docsByTopic[bestIndex].push(card)
  }

  const toDocRef = card => ({
    id: card.id,
    title: asText(card.title) || card.id,
    sourcePath: asText(card.sourcePath),
    modifiedAt: asText(card.modifiedAt)
  })

  const topics = clusters.map((cluster, index) => {
    const concepts = cluster.conceptIds
      .map(id => ({ id, name: conceptNames.get(id) || id, docCount: conceptDocs.get(id)?.size || 0 }))
      .sort((a, b) => b.docCount - a.docCount || a.name.localeCompare(b.name))
    return {
      id: `topic:${index}`,
      label: concepts[0]?.name || `主题 ${index + 1}`,
      subtitle: concepts.slice(1, 3).map(item => item.name).join(' · '),
      hue: TOPIC_HUES[index % TOPIC_HUES.length],
      concepts,
      docs: docsByTopic[index].map(toDocRef)
    }
  }).filter(topic => topic.concepts.length || topic.docs.length)

  if (miscDocs.length) {
    topics.push({
      id: 'topic:misc',
      label: '未归类',
      subtitle: '尚未抽取到概念',
      hue: 210,
      concepts: [],
      docs: miscDocs.map(toDocRef),
      misc: true
    })
  }

  // 主题连线：跨主题的概念共现次数，滤掉弱关联
  const topicIndexByConcept = new Map()
  topics.forEach((topic, index) => {
    for (const concept of topic.concepts) topicIndexByConcept.set(concept.id, index)
  })
  const linkWeights = new Map()
  for (const [key, weight] of pairWeight.entries()) {
    const [a, b] = key.split('::')
    const from = topicIndexByConcept.get(a)
    const to = topicIndexByConcept.get(b)
    if (from == null || to == null || from === to) continue
    const linkKey = from < to ? `${from}:${to}` : `${to}:${from}`
    linkWeights.set(linkKey, (linkWeights.get(linkKey) || 0) + weight)
  }
  const links = [...linkWeights.entries()]
    .map(([key, weight]) => {
      const [from, to] = key.split(':').map(Number)
      return { id: key, fromId: topics[from]?.id, toId: topics[to]?.id, weight }
    })
    .filter(link => link.fromId && link.toId && link.weight >= 1)
    .sort((a, b) => b.weight - a.weight || a.id.localeCompare(b.id))

  return {
    topics,
    links,
    stats: {
      topicCount: topics.length,
      conceptCount: conceptIds.length,
      docCount: usable.length,
      classifiedCount: usable.length - miscDocs.length
    }
  }
}

/** 按修改日期生成回放档位；最后一档「全部」用于回到完整地图 */
export function topicTimeline(topicMap = {}) {
  const dates = new Set()
  for (const topic of topicMap.topics || []) {
    for (const doc of topic.docs || []) {
      const date = asText(doc.modifiedAt).slice(0, 10)
      if (date) dates.add(date)
    }
  }
  const steps = [...dates].sort().map(date => ({ key: date, label: date, until: date }))
  steps.push({ key: 'all', label: '全部', until: null })
  return steps
}

/** 截到某个日期为止的主题地图；不改变主题聚类本身，只过滤其中的文档 */
export function topicSnapshot(topicMap = {}, until = null) {
  if (!until) return topicMap
  return {
    ...topicMap,
    topics: (topicMap.topics || []).map(topic => ({
      ...topic,
      docs: (topic.docs || []).filter(doc => !asText(doc.modifiedAt) || asText(doc.modifiedAt) <= until)
    }))
  }
}

// 主题锚点：错落分布而非网格，避免「每格一卡」的瓷砖感
const TOPIC_ANCHORS = [
  [0.26, 0.34], [0.71, 0.30], [0.32, 0.72], [0.70, 0.70],
  [0.50, 0.16], [0.14, 0.54], [0.86, 0.55], [0.50, 0.86]
]

/** 确定性伪随机：同一文档每次渲染位置一致，不用 Math.random */
function seededRandom(seed) {
  let state = seed >>> 0
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0
    return state / 4294967296
  }
}

function hashId(id) {
  let h = 2166136261
  for (let i = 0; i < id.length; i += 1) {
    h ^= id.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

/**
 * 知识地图布局：主题文字标签浮在错落锚点上，文档按主题中心自然散开。
 * 不画气泡、不画格子——贴合 Tau「一张连续的纸」的画法。
 * @returns {{topics:Map<string,{x,y,r,labelY}>, docs:Map<string,{x,y,topicId}>}}
 */
export function layoutTopicMap(topicMap = {}, { width = 640, height = 460 } = {}) {
  const topics = topicMap.topics || []
  const topicsPos = new Map()
  const docsPos = new Map()
  if (!topics.length) return { topics: topicsPos, docs: docsPos }

  topics.forEach((topic, index) => {
    const anchor = TOPIC_ANCHORS[index % TOPIC_ANCHORS.length]
    const cx = anchor[0] * width
    const cy = anchor[1] * height
    topicsPos.set(topic.id, { x: cx, y: cy, r: 0, labelY: cy - height * 0.16 })
    const rand = seededRandom(hashId(topic.id))
    const docs = topic.docs || []
    docs.forEach(doc => {
      const angle = rand() * Math.PI * 2
      const spread = height * (0.06 + rand() * 0.09)
      docsPos.set(doc.id, {
        x: Math.max(12, Math.min(width - 12, cx + Math.cos(angle) * spread * 1.25)),
        y: Math.max(12, Math.min(height - 12, cy + Math.sin(angle) * spread)),
        topicId: topic.id
      })
    })
  })

  return { topics: topicsPos, docs: docsPos }
}
