/**
 * 收件箱业务服务：状态读写、快照导入、画像更新、反馈闭环。
 * 全部操作都只落在本地应用数据目录；不连接 IM、不发送消息、不写回任何外部系统。
 */
import { readState, writeState, defaultState } from './store.js'
import { rankConversations, summarizeRoutes, ROUTES } from './model.js'

function listify(value) {
  return Array.isArray(value) ? [...value] : []
}

function unique(list) {
  return [...new Set(list.filter((v) => typeof v === 'string' && v.trim()))]
}

function rescore(state, now = new Date()) {
  const context = { profile: state.profile, feedback: state.feedback, now }
  const ranked = rankConversations(state.items, context)
  const opened = state.feedback.openedChats || []
  const ignored = state.feedback.ignoredChats || []
  const later = state.feedback.laterChats || []
  state.items = ranked.map((item) => ({
    ...item,
    userAction: ignored.includes(item.name) ? 'ignore' : later.includes(item.name) ? 'later' : opened.includes(item.name) ? 'read' : null
  }))
  return ranked
}

function view(state) {
  return {
    profile: state.profile,
    feedback: state.feedback,
    items: state.items,
    stats: summarizeRoutes(state.items),
    lastCollectedAt: state.lastCollectedAt
  }
}

export function inboxGet() {
  return view(readState())
}

/** 导入一份只读快照（会话数组）。按 msgId 去重，并只通知本次新增的高分项。 */
export function inboxIngest(conversations, options = {}) {
  if (!Array.isArray(conversations)) throw new Error('快照必须是会话数组')
  const state = readState()
  const known = new Set(state.items.map((i) => i.msgId))
  const incoming = rankConversations(conversations, {
    profile: state.profile,
    feedback: state.feedback,
    now: options.now || new Date()
  })
  const added = incoming.filter((item) => !known.has(item.msgId))
  state.items = [...state.items, ...added]
  state.lastCollectedAt = new Date().toISOString()
  rescore(state, options.now || new Date())
  writeState(state)
  return {
    ...view(state),
    added: added.length,
    newHigh: added.filter((i) => i.route === ROUTES.PUSH).map((i) => ({ name: i.name, lastText: i.lastText, score: i.score, reasons: i.reasons }))
  }
}

/** 更新显式画像规则；任何变更后整表重新打分。 */
export function inboxSetProfile(patch = {}) {
  const state = readState()
  const fields = ['importantPeople', 'importantGroups', 'keywords', 'mutedChats', 'quietHours']
  for (const field of fields) {
    if (patch[field] === undefined) continue
    if (!Array.isArray(patch[field])) throw new Error(`${field} 必须是数组`)
    state.profile[field] = field === 'quietHours' ? patch[field].filter((r) => r && Number.isFinite(Number(r.start)) && Number.isFinite(Number(r.end))) : unique(listify(patch[field]))
  }
  rescore(state)
  writeState(state)
  return view(state)
}

/** 反馈闭环：read / ignore / later 三选一，写入历史信号后重新打分。 */
export function inboxFeedback(msgId, action) {
  if (!['read', 'ignore', 'later', 'clear'].includes(action)) throw new Error('不支持的反馈动作')
  const state = readState()
  const item = state.items.find((i) => i.msgId === msgId || i.id === msgId)
  if (!item) throw new Error('未找到该消息')
  const name = item.name
  const buckets = {
    read: ['openedChats', 'ignoredChats', 'laterChats'],
    ignore: ['ignoredChats', 'openedChats', 'laterChats'],
    later: ['laterChats', 'openedChats', 'ignoredChats'],
    clear: []
  }
  for (const key of buckets[action]) {
    state.feedback[key] = unique(listify(state.feedback[key]).filter((v) => v !== name))
  }
  if (action !== 'clear') state.feedback[buckets[action][0]].push(name)
  rescore(state)
  writeState(state)
  return view(state)
}

/** 仅供验证用：写入一份初始行为反馈，便于演示冷启动后的打分差异。 */
export function inboxSeedFeedback(seed = {}) {
  const state = readState()
  for (const field of ['ignoredChats', 'openedChats', 'laterChats']) {
    state.feedback[field] = unique(listify(seed[field]))
  }
  rescore(state)
  writeState(state)
  return view(state)
}

export function inboxClear() {
  const state = defaultState()
  state.profile = readState().profile
  writeState(state)
  return view(state)
}
