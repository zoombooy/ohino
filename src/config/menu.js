import {
  Bot,
  Database,
  LayoutDashboard
} from 'lucide-vue-next'
import OfficeIcon from '@/components/icons/OfficeIcon.vue'
// import CalendarIcon from '@/components/icons/CalendarIcon.vue' // 日程暂时屏蔽，恢复菜单项时一并取消注释
import KnowledgeIcon from '@/components/icons/KnowledgeIcon.vue'
import NoteIcon from '@/components/icons/NoteIcon.vue'
// import DrawingIcon from '@/components/icons/DrawingIcon.vue' // 绘图暂时屏蔽，恢复菜单项时一并取消注释
import PluginIcon from '@/components/icons/PluginIcon.vue'
import AutomationIcon from '@/components/icons/AutomationIcon.vue'
import HistoryIcon from '@/components/icons/HistoryIcon.vue'
import SettingsIcon from '@/components/icons/SettingsIcon.vue'

export const sidebarMenuConfig = [
  { key: 'note', path: '/note', icon: 'NoteIcon', iconComponent: NoteIcon, i18nKey: 'note.title' },
  // 绘图暂时屏蔽：保留路由与代码，只从侧边栏/设置页菜单移除，后续需要时取消注释即可。
  // { key: 'drawing', path: '/drawing', icon: 'DrawingIcon', iconComponent: DrawingIcon, i18nKey: 'drawing.title' },
  { key: 'knowledge', path: '/knowledge', icon: 'KnowledgeIcon', iconComponent: KnowledgeIcon, i18nKey: 'knowledge.title' },
  { key: 'office', path: '/office', icon: 'OfficeIcon', iconComponent: OfficeIcon, i18nKey: 'office.title' },
  // 日程安排暂时屏蔽：保留路由与代码，只从侧边栏/设置页菜单移除，后续需要时取消注释即可。
  // { key: 'schedule', path: '/schedule', icon: 'CalendarIcon', iconComponent: CalendarIcon, i18nKey: 'schedule.title' },
  { key: 'automation', path: '/automation', icon: 'AutomationIcon', iconComponent: AutomationIcon, i18nKey: 'automation.title' },
  { key: 'workbench', path: '/workbench', icon: 'LayoutDashboard', iconComponent: LayoutDashboard, i18nKey: 'workbench.title' },
  { key: 'dataquery', path: '/dataquery', icon: 'Database', iconComponent: Database, i18nKey: 'dataquery.title' },
  { key: 'harness', path: '/harness', icon: 'PluginIcon', iconComponent: PluginIcon, i18nKey: 'harness.title' }
]

export const sidebarBottomMenuConfig = [
  { key: 'history', path: '/history', icon: 'HistoryIcon', iconComponent: HistoryIcon, i18nKey: 'history.title' },
  { key: 'settings', path: '/settings', icon: 'SettingsIcon', iconComponent: SettingsIcon, i18nKey: 'settings.title' }
]

// Settings stays available so a hidden module can always be restored.
export const sidebarModuleConfig = [
  ...sidebarMenuConfig,
  ...sidebarBottomMenuConfig.filter((item) => item.key !== 'settings')
]

export const ohinoMenuConfig = {
  key: 'ohino',
  path: '/ohino',
  icon: 'Bot',
  iconComponent: Bot,
  i18nKey: 'ohino.title'
}

export const allMenuConfigs = [
  ...sidebarMenuConfig,
  ...sidebarBottomMenuConfig,
  ohinoMenuConfig
]

export const isElectronEnvironment = () => {
  return !!window.electronAPI
}
