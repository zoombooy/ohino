/**
 * 创造产物归类（纯函数，无 Electron / Agent 运行时依赖）
 * ======================================================
 * 只做读取与归类，不执行工具、不写外部系统、不修改任何产物。
 * 重依赖的数据源组装放在 creations.js，本文件便于单测直接覆盖。
 */

import fs from 'fs'
import path from 'path'

export const CREATION_TYPES = ['skill', 'plugin', 'mcp', 'tool', 'draft']

const DRAFT_MARKER = 'ohino-creation.json'
const IGNORED_SANDBOX_DIRS = new Set(['tmpscript', 'tmp', 'temp', 'data', 'exports', 'logs', 'node_modules'])
const DRAFT_DIR_RE = /(?:^|[-_])(?:tool|plugin|skill|工具|插件|技能)(?:[-_]|$)/i

/** 判断草稿目录名暗示的产物类型；拿不准时归为 tool，由 marker 优先覆盖 */
export function inferDraftType(name = '') {
  const value = String(name || '').toLowerCase()
  if (/plugin|插件/.test(value)) return 'plugin'
  if (/skill|技能/.test(value)) return 'skill'
  return 'tool'
}

/** 读取草稿标记文件；不存在或格式错误时返回 null，不影响其它产物展示 */
export function readDraftMarker(dir) {
  const markerPath = path.join(dir, DRAFT_MARKER)
  try {
    if (!fs.existsSync(markerPath)) return null
    const parsed = JSON.parse(fs.readFileSync(markerPath, 'utf-8'))
    return parsed && typeof parsed === 'object' ? parsed : null
  } catch (_e) {
    return null
  }
}

/** 目录中是否有可识别的产物文件，避免把普通数据目录误判成草稿 */
function hasDraftFiles(dir) {
  try {
    return fs.readdirSync(dir).some(name => {
      if (/^(package\.json|manifest\.json|SKILL\.md|README\.md)$/i.test(name)) return true
      return /\.(js|ts|mjs|cjs|py)$/i.test(name)
    })
  } catch (_e) {
    return false
  }
}

/**
 * 扫描 SANDBOX 顶层目录里的工具 / 插件草稿。
 * 命中条件：有 `ohino-creation.json` 标记且类型合法；或目录名带 tool/plugin/skill 且含产物文件。
 */
export function listSandboxDrafts(sandboxDir) {
  let entries = []
  try {
    entries = fs.readdirSync(sandboxDir, { withFileTypes: true })
  } catch (_e) {
    return []
  }

  const drafts = []
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith('.') || IGNORED_SANDBOX_DIRS.has(entry.name)) continue
    const dir = path.join(sandboxDir, entry.name)
    const marker = readDraftMarker(dir)
    const markerType = marker && String(marker.type || '').toLowerCase()
    const byMarker = CREATION_TYPES.includes(markerType) && markerType !== 'mcp'
    const byName = DRAFT_DIR_RE.test(entry.name) && hasDraftFiles(dir)
    if (!byMarker && !byName) continue

    const type = byMarker ? markerType : inferDraftType(entry.name)
    const name = String((marker && marker.name) || entry.name || '').trim() || entry.name
    drafts.push({
      id: `draft:${entry.name}`,
      type,
      name,
      description: String((marker && marker.description) || '').slice(0, 240),
      path: `/SANDBOX/${entry.name}`,
      status: 'draft',
      // 草稿不可直接调用：插入对话时给出明确路径，让 Agent 继续完善而不是假装已生效
      insertText: `继续完善 /SANDBOX/${entry.name} 的草稿：`
    })
  }
  return drafts
}

/**
 * 纯函数：把各数据源归并成图标条需要的统一结构。
 * builtinIds 由调用方传入，避免本模块依赖 Agent 运行时。
 */
export function buildCreationLibrary({ skills = [], bridgedNames = [], mcpServers = [], drafts = [], builtinIds = [] } = {}) {
  const builtinSet = new Set(builtinIds.map(id => String(id)))
  const items = []
  const seen = new Set()

  const push = (item) => {
    const key = `${item.type}:${item.name}`.toLowerCase()
    if (seen.has(key)) return
    seen.add(key)
    items.push(item)
  }

  for (const skill of skills) {
    if (!skill || skill.builtin === true || builtinSet.has(String(skill.id))) continue
    const name = String(skill.name || skill.id || '').trim()
    if (!name) continue
    push({
      id: `skill:${skill.id || name}`,
      type: 'skill',
      name,
      description: String(skill.description || '').slice(0, 240),
      path: String(skill.path || ''),
      status: 'ready',
      insertText: `@${name} `
    })
  }

  for (const rawName of bridgedNames) {
    const name = String(rawName || '').trim()
    if (!name) continue
    push({
      id: `plugin:${name}`,
      type: 'plugin',
      name: name.startsWith('plugin__') ? name.slice('plugin__'.length) : name,
      description: '已安装插件提供的工具',
      path: '',
      status: 'ready',
      insertText: `@${name} `
    })
  }

  for (const server of mcpServers) {
    const name = String((server && (server.name || server.id)) || '').trim()
    if (!name) continue
    push({
      id: `mcp:${name}`,
      type: 'mcp',
      name,
      description: '已连接的 MCP 服务',
      path: '',
      status: 'ready',
      insertText: `@${name} `
    })
  }

  for (const draft of drafts) {
    if (!draft || !draft.name) continue
    push(draft)
  }

  const order = new Map(CREATION_TYPES.map((type, index) => [type, index]))
  return items.sort((a, b) => {
    const byType = (order.get(a.type) ?? 99) - (order.get(b.type) ?? 99)
    return byType || String(a.name).localeCompare(String(b.name), 'zh-CN')
  })
}
