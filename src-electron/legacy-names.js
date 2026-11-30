/**
 * 历史命名兼容层（只读）
 *
 * 本应用早期版本使用 "Friday" 作为对话模块的命名，现在统一为 o-hino。
 * 用户磁盘上可能仍留有旧命名的数据（数据库文件、备份 zip、标签页会话记录），
 * 本模块集中存放这些旧名字面量，只用于「读取 / 迁移」，不参与任何新逻辑命名。
 *
 * 如果要彻底删除这些常量，必须先确认线上用户数据已全部迁移完毕。
 */

import fs from 'fs'
import path from 'path'

/** 旧版数据库文件名 */
export const LEGACY_DB_FILE = 'friday.db'

/** 旧版备份 zip 前缀（如 friday-backup-20261130-101500.zip） */
export const LEGACY_BACKUP_PREFIX = 'friday-backup-'

/** 旧版标签页 id 形如 friday-1 */
export const LEGACY_TAB_ID_RE = /^friday-(\d+)$/

/** 旧版对话模块路由前缀 */
export const LEGACY_ROUTE = '/friday'

/**
 * 数据库文件改名迁移：ohino.db 不存在而旧文件存在时，就地重命名。
 * 重命名失败（被占用/权限）时退化为复制，保证不丢数据。
 *
 * @param {string} dataDir 数据目录
 * @returns {{ migrated: boolean, from?: string, to?: string }}
 */
export function migrateLegacyDbFile(dataDir) {
  const legacy = path.join(dataDir, LEGACY_DB_FILE)
  const current = path.join(dataDir, 'ohino.db')
  if (fs.existsSync(current) || !fs.existsSync(legacy)) {
    return { migrated: false }
  }
  try {
    fs.renameSync(legacy, current)
    console.log(`[LegacyNames] Renamed ${LEGACY_DB_FILE} -> ohino.db`)
    return { migrated: true, from: legacy, to: current }
  } catch (e) {
    try {
      fs.copyFileSync(legacy, current)
      console.warn(`[LegacyNames] Copied ${LEGACY_DB_FILE} -> ohino.db (rename failed: ${e.message})`)
      return { migrated: true, from: legacy, to: current }
    } catch (copyErr) {
      console.error('[LegacyNames] Failed to migrate legacy db file:', copyErr.message)
      return { migrated: false }
    }
  }
}

/**
 * 把旧版标签页会话（id / path / fullPath）规整为新命名。
 * 纯函数，便于单测；不修改入参。
 *
 * @param {{ id?: string, path?: string, fullPath?: string }} tab
 */
export function normalizeLegacyTab(tab) {
  if (!tab || typeof tab !== 'object') return tab
  const out = { ...tab }
  const m = typeof out.id === 'string' ? out.id.match(LEGACY_TAB_ID_RE) : null
  if (m) out.id = `ohino-${m[1]}`
  for (const key of ['path', 'fullPath']) {
    const value = out[key]
    if (typeof value === 'string' && (value === LEGACY_ROUTE || value.startsWith(`${LEGACY_ROUTE}/`) || value.startsWith(`${LEGACY_ROUTE}?`))) {
      out[key] = `/ohino${value.slice(LEGACY_ROUTE.length)}`
    }
  }
  // 标签 id 也会出现在 __tab 查询参数里，一并换掉，否则标签定位会失效
  if (typeof out.fullPath === 'string') {
    out.fullPath = out.fullPath.replace(/([?&]__tab=)friday-(\d+)/g, '$1ohino-$2')
  }
  // 持久化的 i18n 键前缀同样带旧命名
  if (typeof out.i18nKey === 'string' && out.i18nKey.startsWith('friday.')) {
    out.i18nKey = `ohino.${out.i18nKey.slice('friday.'.length)}`
  }
  return out
}

/** 旧版会话里的标签计数器字段名；取新旧字段的较大值，避免 id 冲突 */
export function readLegacyTabCounter(session) {
  if (!session || typeof session !== 'object') return 0
  const toCount = (v) => {
    const n = Number(v)
    return Number.isFinite(n) && n > 0 ? n : 0
  }
  return Math.max(toCount(session.ohinoCounter), toCount(session[`fridayCounter`]))
}
