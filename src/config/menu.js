import {
  Bot,
  Database,
  LayoutDashboard,
  NotebookPen,
  BookOpen,
  Files,
  Workflow,
  Puzzle,
  History,
  Sparkles
} from 'lucide-vue-next'

// 全站界面图标统一为 lucide-vue-next 的线性描边体系。
// 日程 / 绘图暂时屏蔽：恢复菜单项时取消注释即可，图标同样取自 lucide。
// import { CalendarDays, PenTool } from 'lucide-vue-next'

export const sidebarMenuConfig = [
  { key: 'note', path: '/note', icon: 'NoteIcon', iconComponent: NotebookPen, i18nKey: 'note.title' },
  // 绘图暂时屏蔽：保留路由与代码，只从侧边栏/设置页菜单移除，后续需要时取消注释即可。
  // { key: 'drawing', path: '/drawing', icon: 'DrawingIcon', iconComponent: PenTool, i18nKey: 'drawing.title' },
  { key: 'knowledge', path: '/knowledge', icon: 'KnowledgeIcon', iconComponent: BookOpen, i18nKey: 'knowledge.title' },
  { key: 'office', path: '/office', icon: 'OfficeIcon', iconComponent: Files, i18nKey: 'office.title' },
  // 日程安排暂时屏蔽：保留路由与代码，只从侧边栏/设置页菜单移除，后续需要时取消注释即可。
  // { key: 'schedule', path: '/schedule', icon: 'CalendarIcon', iconComponent: CalendarDays, i18nKey: 'schedule.title' },
  { key: 'automation', path: '/automation', icon: 'AutomationIcon', iconComponent: Workflow, i18nKey: 'automation.title' },
  { key: 'construction', path: '/construction', icon: 'ConstructionIcon', iconComponent: Sparkles, i18nKey: 'construction.title' },
  { key: 'workbench', path: '/workbench', icon: 'LayoutDashboard', iconComponent: LayoutDashboard, i18nKey: 'workbench.title' },
  { key: 'dataquery', path: '/dataquery', icon: 'Database', iconComponent: Database, i18nKey: 'dataquery.title' },
  { key: 'harness', path: '/harness', icon: 'PluginIcon', iconComponent: Puzzle, i18nKey: 'harness.title' }
]

// 设置入口已统一收进头像弹窗，侧栏只保留历史记录
export const sidebarBottomMenuConfig = [
  { key: 'history', path: '/history', icon: 'HistoryIcon', iconComponent: History, i18nKey: 'history.title' }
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
