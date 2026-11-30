/**
 * 历史命名兼容（渲染层，纯函数）
 *
 * 早期版本对话模块名为 Friday，现已统一为 o-hino。用户本地 session.json 里
 * 可能还留着旧命名的标签页（id 形如 friday-1，路径 /friday...），恢复时统一转换。
 *
 * 主进程侧的同类逻辑见 src-electron/legacy-names.js。
 */

/** 旧版标签页 id 形如 friday-1 */
const LEGACY_TAB_ID_RE = /^friday-(\d+)$/

/** 旧版对话模块路由前缀 */
const LEGACY_ROUTE = '/friday'

/**
 * 把旧版标签页对象规整为新命名，返回新对象（不修改入参）。
 * @param {{ id?: string, path?: string, fullPath?: string }} tab
 */
export function normalizeLegacyTab(tab) {
  if (!tab || typeof tab !== 'object') return tab
  const out = { ...tab }
  const m = typeof out.id === 'string' ? out.id.match(LEGACY_TAB_ID_RE) : null
  if (m) out.id = `ohino-${m[1]}`
  for (const key of ['path', 'fullPath']) {
    const value = out[key]
    if (
      typeof value === 'string' &&
      (value === LEGACY_ROUTE || value.startsWith(`${LEGACY_ROUTE}/`) || value.startsWith(`${LEGACY_ROUTE}?`))
    ) {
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

/**
 * 读取旧版会话中的标签计数器（旧字段名为 fridayCounter）。
 * 取新旧字段的较大值，避免新开标签 id 与历史标签冲突。
 * @param {any} session
 */
export function readLegacyTabCounter(session) {
  if (!session || typeof session !== 'object') return 0
  const toCount = (v) => {
    const n = Number(v)
    return Number.isFinite(n) && n > 0 ? n : 0
  }
  return Math.max(toCount(session.ohinoCounter), toCount(session.fridayCounter))
}
