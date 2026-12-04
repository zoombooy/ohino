/**
 * 内网消息收件箱：归一化与重要性打分（纯函数，无任何 I/O）。
 *
 * 安全约束：本模块只处理已经采集到的只读快照，不访问 IM、不发送请求、
 * 不产生任何写回动作。所有对外副作用都由上层服务显式执行。
 */

export const ROUTES = {
  PUSH: 'push',
  REVIEW: 'review',
  DIGEST: 'digest'
}

export const DEFAULT_THRESHOLDS = { push: 60, review: 25 }

function hash(value) {
  let h = 2166136261
  for (let i = 0; i < value.length; i += 1) {
    h ^= value.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return (h >>> 0).toString(36)
}

export function stableId(channel, chatId, lastText, timeLabel) {
  return hash(`${channel}|${chatId}|${lastText || ''}|${timeLabel || ''}`)
}

/** 把会话列表里的时间标签解析为时间戳；解析不了返回 null，不猜测。 */
export function parseTimeLabel(label, now = new Date()) {
  if (!label || typeof label !== 'string') return null
  const text = label.trim()
  let m = /^(\d{1,2}):(\d{2})$/.exec(text)
  if (m) {
    const d = new Date(now)
    d.setHours(Number(m[1]), Number(m[2]), 0, 0)
    if (d > now) d.setDate(d.getDate() - 1)
    return d.toISOString()
  }
  m = /^(\d{1,2})\/(\d{1,2})$/.exec(text)
  if (m) {
    const d = new Date(now)
    d.setMonth(Number(m[1]) - 1, Number(m[2]))
    d.setHours(0, 0, 0, 0)
    return d.toISOString()
  }
  m = /^(\d{2})\/(\d{1,2})\/(\d{1,2})$/.exec(text)
  if (m) {
    const d = new Date(2000 + Number(m[1]), Number(m[2]) - 1, Number(m[3]), 0, 0, 0, 0)
    return d.toISOString()
  }
  return null
}

/**
 * 把一条会话快照压成统一信封。
 * 输入字段全部来自只读采集，缺失字段留空而不是填充臆测值。
 */
export function normalizeConversation(raw, options = {}) {
  const now = options.now || new Date()
  const channel = raw.channel || 'emobile'
  const chatId = raw.chatId || raw.name || ''
  const lastText = raw.last || raw.lastText || ''
  const timeLabel = raw.time || raw.timeLabel || ''
  const unread = Number.isFinite(Number(raw.unread)) ? Number(raw.unread) : 0
  const flags = Array.isArray(raw.flags) ? [...raw.flags] : []
  return {
    id: stableId(channel, chatId, lastText, timeLabel),
    msgId: stableId(channel, chatId, lastText, timeLabel),
    channel,
    chatId,
    name: raw.name || chatId,
    lastText,
    timeLabel,
    at: parseTimeLabel(timeLabel, now),
    unread,
    flags,
    attachments: Array.isArray(raw.attachments) ? [...raw.attachments] : []
  }
}

export function normalizeConversations(list, options = {}) {
  if (!Array.isArray(list)) return []
  const seen = new Set()
  const result = []
  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue
    const item = normalizeConversation(raw, options)
    if (seen.has(item.msgId)) continue
    seen.add(item.msgId)
    result.push(item)
  }
  return result
}

function isQuietHour(at, quietHours = []) {
  if (!at || !Array.isArray(quietHours) || !quietHours.length) return false
  const hour = new Date(at).getHours()
  return quietHours.some((range) => {
    const start = Number(range.start)
    const end = Number(range.end)
    if (!Number.isFinite(start) || !Number.isFinite(end)) return false
    return start <= end ? hour >= start && hour < end : hour >= start || hour < end
  })
}

/** 计算单条消息的重要性分数与理由；分数永远不低于 0。 */
export function scoreMessage(item, context = {}) {
  const profile = context.profile || {}
  const feedback = context.feedback || {}
  const now = context.now || new Date()
  const importantPeople = Array.isArray(profile.importantPeople) ? profile.importantPeople : []
  const importantGroups = Array.isArray(profile.importantGroups) ? profile.importantGroups : []
  const keywords = Array.isArray(profile.keywords) ? profile.keywords : []
  const mutedChats = Array.isArray(profile.mutedChats) ? profile.mutedChats : []
  const ignoredChats = Array.isArray(feedback.ignoredChats) ? feedback.ignoredChats : []
  const openedChats = Array.isArray(feedback.openedChats) ? feedback.openedChats : []
  const laterChats = Array.isArray(feedback.laterChats) ? feedback.laterChats : []
  const reasons = []
  let score = 0

  const add = (points, reason) => {
    score += points
    reasons.push(reason)
  }

  if ((item.flags || []).includes('hasAt')) add(35, '@我')
  if (importantGroups.includes(item.name)) add(25, '重要群')
  if (importantPeople.some((p) => p && item.lastText.includes(p))) add(20, '重要人')
  if (keywords.some((k) => k && (item.lastText.includes(k) || item.name.includes(k)))) add(15, '关键词')
  if (item.unread >= 5) add(10, '未读≥5')
  if (item.at && (now - new Date(item.at)) <= 3 * 60 * 60 * 1000) add(10, '3小时内')
  if (mutedChats.includes(item.name)) add(-40, '免打扰')
  if (ignoredChats.includes(item.name)) add(-25, '历史忽略')
  if (laterChats.includes(item.name)) add(-10, '稍后再看')
  if (openedChats.includes(item.name)) add(8, '历史打开')

  return { score: Math.max(0, score), reasons }
}

/** 按分数分流；免打扰时段不阻断入收件箱，只降级为不弹系统通知。 */
export function routeMessage(scored, context = {}) {
  const thresholds = { ...DEFAULT_THRESHOLDS, ...(context.thresholds || {}) }
  if (scored.score >= thresholds.push) {
    const at = context.freshAt || new Date().toISOString()
    return isQuietHour(at, (context.profile || {}).quietHours) ? ROUTES.REVIEW : ROUTES.PUSH
  }
  if (scored.score >= thresholds.review) return ROUTES.REVIEW
  return ROUTES.DIGEST
}

/** 归一化 + 打分 + 排序，服务层与测试共用的唯一入口。 */
export function rankConversations(list, context = {}) {
  const now = context.now || new Date()
  return normalizeConversations(list, { now })
    .map((item) => {
      const { score, reasons } = scoreMessage(item, { ...context, now })
      const route = routeMessage({ score }, { ...context, freshAt: item.at || now.toISOString() })
      return { ...item, score, reasons, route }
    })
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name, 'zh-CN'))
}

export function summarizeRoutes(items) {
  const counts = { push: 0, review: 0, digest: 0 }
  for (const item of items || []) {
    if (counts[item.route] !== undefined) counts[item.route] += 1
  }
  const total = items ? items.length : 0
  return {
    ...counts,
    total,
    noiseReduction: total ? Math.round((1 - counts.push / total) * 100) : 0
  }
}
