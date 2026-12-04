/**
 * 统一任务中枢（只读聚合层）
 * ==========================
 * Wow 式「一个入口跟进所有任务」在 ohino 的落地：不新建表、不在各模块埋点，
 * 直接把已经落在本地 SQLite / 内存里的运行态聚合成统一条目，并给出可回到
 * 原模块续做的 resume 目标（路径 + 上下文标识）。
 *
 * 硬约束：只读；不访问外部系统；不写消息；不改变任何业务状态。
 */

import * as db from '../db.js'
import { inboxGet } from '../inbox/service.js'

export const TASK_MODULES = [
  { id: 'dataquery', label: '智能问数', path: '/dataquery' },
  { id: 'report', label: '报工 / 工作台', path: '/workbench' },
  { id: 'inbox', label: '消息待阅', path: '/workbench' },
  { id: 'automation', label: '定时任务', path: '/automation' },
  { id: 'knowledge', label: '知识洞察', path: '/knowledge' }
]

const MODULE_LABEL = new Map(TASK_MODULES.map(item => [item.id, item.label]))

function safe(fn, fallback) {
  try {
    const value = fn()
    return value == null ? fallback : value
  } catch (_e) {
    return fallback
  }
}

function clip(text, max = 72) {
  const clean = String(text == null ? '' : text).replace(/\s+/g, ' ').trim()
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean
}

function normalizeStatus(raw = '') {
  const value = String(raw || '').toLowerCase()
  if (['error', 'failed', 'failure', '异常', '失败'].some(k => value.includes(k))) return 'error'
  if (['running', 'processing', 'pending_approval', 'pending', 'queued', '待审批', '执行中'].some(k => value.includes(k))) return 'pending'
  if (['success', 'done', 'completed', 'approved', '完成', '成功'].some(k => value.includes(k))) return 'done'
  return 'info'
}

function makeEntry({ id, module, title, status, at, summary = '', resume = {} }) {
  return {
    id: String(id),
    module,
    moduleLabel: MODULE_LABEL.get(module) || module,
    title: clip(title, 90) || '（无标题）',
    status: normalizeStatus(status),
    statusRaw: String(status || ''),
    at: String(at || ''),
    summary: clip(summary, 140),
    resume: {
      path: String(resume.path || '/knowledge'),
      query: resume.query || {}
    }
  }
}

/** 智能问数：查询审计日志（含 threadId，可回到原 Agent 会话） */
function dataqueryEntries() {
  const rows = safe(() => db.queryAllRaw(
    `SELECT id, sql, status, error, rowCount, durationMs, createdAt, threadId, requestId
     FROM dataquery_query_logs ORDER BY createdAt DESC LIMIT 40`
  ), [])
  return rows.map(row => makeEntry({
    id: `dq:${row.id}`,
    module: 'dataquery',
    title: `问数 · ${clip(row.sql || 'SQL 查询', 60)}`,
    status: row.error ? 'error' : (row.status || 'success'),
    at: row.createdAt,
    summary: [row.error ? `失败：${row.error}` : `返回 ${row.rowCount ?? 0} 行`, `耗时 ${row.durationMs ?? 0}ms`].join(' · '),
    resume: {
      path: '/dataquery',
      query: { logId: row.id, ...(row.threadId ? { threadId: row.threadId } : {}) }
    }
  }))
}

/** 报工 / 工作台动作：审批、提交、签收等运行态 */
function reportEntries() {
  const rows = safe(() => db.queryAllRaw(
    `SELECT id, type, title, status, createdAt, completedAt, error, connectorId
     FROM workbench_actions ORDER BY createdAt DESC LIMIT 40`
  ), [])
  return rows.map(row => makeEntry({
    id: `wb:${row.id}`,
    module: 'report',
    title: row.title || row.type || '工作台动作',
    status: row.error ? 'error' : (row.status || 'pending_approval'),
    at: row.completedAt || row.createdAt,
    summary: [row.type, row.error ? `失败：${row.error}` : row.status].filter(Boolean).join(' · '),
    resume: { path: '/workbench', query: { actionId: row.id } }
  }))
}

/** 消息待阅：内网只读快照里被判定为需关注 / 未读的条目 */
function inboxEntries() {
  const view = safe(() => inboxGet(), { items: [] })
  const items = Array.isArray(view.items) ? view.items : []
  return items
    .filter(item => item && (item.unread || item.route === 'push' || (Number(item.score) || 0) >= 60))
    .slice(0, 30)
    .map(item => makeEntry({
      id: `inbox:${item.msgId || item.id || item.name}`,
      module: 'inbox',
      title: item.name || '会话消息',
      status: item.unread ? 'pending' : 'info',
      at: item.time || item.lastCollectedAt || view.lastCollectedAt || '',
      summary: clip(item.lastText || item.last || (item.reasons || []).join('、'), 140),
      resume: {
        path: '/workbench',
        query: { inboxMsgId: item.msgId || item.id || '' }
      }
    }))
}

/** 定时任务：自动化运行记录，带 sessionId 时可真正回到原 Agent 会话 */
function automationEntries() {
  const rows = safe(() => db.queryAllRaw(
    `SELECT id, taskId, taskName, sessionId, trigger, status, startedAt, completedAt, error
     FROM automation_runs ORDER BY startedAt DESC LIMIT 40`
  ), [])
  return rows.map(row => {
    const hasSession = Boolean(row.sessionId)
    return makeEntry({
      id: `auto:${row.id}`,
      module: 'automation',
      title: row.taskName || row.taskId || '定时任务',
      status: row.error ? 'error' : (row.status || 'done'),
      at: row.completedAt || row.startedAt,
      summary: [row.trigger, row.error ? `失败：${row.error}` : row.status].filter(Boolean).join(' · '),
      resume: hasSession
        ? { path: `/ohino/chat/${row.sessionId}`, query: { runId: row.id } }
        : { path: '/automation', query: { runId: row.id } }
    })
  })
}

/** 知识洞察：图谱构建状态与已索引文档数（始终给一条，便于一个入口看到全貌） */
function knowledgeEntries() {
  const build = safe(() => db.queryAllRaw('SELECT * FROM kg_build_state LIMIT 1'), [])[0] || null
  const indexed = safe(() => db.queryAllRaw('SELECT COUNT(*) AS n FROM file_status'), [{ n: 0 }])[0]?.n || 0
  const parents = safe(() => db.queryAllRaw('SELECT COUNT(*) AS n FROM parent_docs'), [{ n: 0 }])[0]?.n || 0
  const status = build?.status || 'never'
  return [makeEntry({
    id: 'kg:build',
    module: 'knowledge',
    title: status === 'never' ? '知识图谱尚未构建' : `知识图谱 · ${build?.nodeCount || 0} 节点 / ${build?.edgeCount || 0} 关系`,
    status: status === 'error' ? 'error' : (status === 'never' ? 'info' : 'done'),
    at: build?.lastBuiltAt || '',
    summary: `已索引 ${indexed} 个文件 · ${parents} 个父块${build?.error ? ` · ${build.error}` : ''}`,
    resume: { path: '/knowledge', query: { view: 'insight' } }
  })]
}

/**
 * 统一任务列表。按时间倒序，模块内不重复埋点，全部来自现有运行态。
 * @returns {{ items: object[], counts: object, total: number, generatedAt: string }}
 */
export function listTaskHub({ keyword = '', module = 'all', limit = 80 } = {}) {
  const all = [
    ...knowledgeEntries(),
    ...dataqueryEntries(),
    ...reportEntries(),
    ...inboxEntries(),
    ...automationEntries()
  ].sort((a, b) => (b.at || '').localeCompare(a.at || ''))

  const counts = { all: all.length }
  for (const item of TASK_MODULES) counts[item.id] = 0
  for (const entry of all) counts[entry.module] = (counts[entry.module] || 0) + 1

  const text = String(keyword || '').trim().toLowerCase()
  const filtered = all.filter(entry => {
    if (module && module !== 'all' && entry.module !== module) return false
    if (!text) return true
    return `${entry.title} ${entry.summary} ${entry.moduleLabel}`.toLowerCase().includes(text)
  })

  const max = Math.max(1, Math.min(Number(limit) || 80, 300))
  return {
    items: filtered.slice(0, max),
    counts,
    total: all.length,
    generatedAt: new Date().toISOString()
  }
}
