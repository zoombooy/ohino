import { inject } from 'vue'

export const SETTINGS_DRAWER_NAV = 'settingsDrawerNav'

/**
 * 设置页在弹窗内嵌入时使用：优先由弹窗接管跳转，
 * 独立页面打开时回退到 router.push，保持两种入口都可用。
 */
export function useSettingsNav(router, fallbackPath = '/settings') {
  const drawerNav = inject(SETTINGS_DRAWER_NAV, null)
  return (path = fallbackPath) => {
    if (drawerNav && drawerNav(path)) return true
    router.push(path)
    return false
  }
}
