import { createRouter, createWebHashHistory } from 'vue-router'
import DeepSeekHarness from '@/views/harness/DeepSeekHarness.vue'

export const routes = [
  {
    path: '/',
    redirect: '/home'
  },
  {
    path: '/login',
    name: 'login',
    component: () => import('@/views/auth/LoginView.vue'),
    meta: { public: true }
  },
  {
    path: '/home',
    name: 'home',
    component: () => import('@/views/auth/HomeView.vue')
  },
  {
    path: '/knowledge',
    name: 'knowledge',
    component: () => import('@/views/knowledge/KnowledgeList.vue')
  },
  {
    path: '/file-viewer',
    name: 'file-viewer',
    component: () => import('@/views/knowledge/FileViewerPage.vue')
  },
  {
    path: '/note',
    name: 'note',
    component: () => import('@/views/note/NoteList.vue')
  },
  {
    path: '/note/:id',
    name: 'note-edit',
    component: () => import('@/views/note/NoteEdit.vue')
  },
  {
    // /office 为 Office 首页 Tab
    path: '/office',
    name: 'office',
    component: () => import('@/views/office/OfficeWorkspace.vue')
  },
  {
    // /office/:editor/:instId 为编辑器独立 Tab（每个文件/新建文档一个 Tab，
    // instId 与主进程 office-host 的 viewId <type>-<instId> 一一对应）
    path: '/office/:editor(docs|sheets|slides|pdf)/:instId(\\d+)',
    name: 'office-editor',
    component: () => import('@/views/office/OfficeWorkspace.vue')
  },
  {
    path: '/drawing',
    name: 'drawing',
    component: () => import('@/views/drawing/DrawingView.vue')
  },
  {
    path: '/construction',
    name: 'construction',
    component: () => import('@/views/construction/ConstructionView.vue')
  },
  {
    path: '/schedule',
    name: 'schedule',
    component: () => import('@/views/schedule/ScheduleCalendar.vue')
  },
  {
    path: '/automation',
    name: 'automation',
    component: () => import('@/views/automation/AutomationView.vue')
  },
  {
    path: '/workbench',
    name: 'workbench',
    component: () => import('@/views/workbench/WorkbenchView.vue')
  },
  {
    path: '/dataquery',
    name: 'dataquery',
    component: () => import('@/views/dataquery/DataQueryView.vue')
  },
  {
    // 兼容旧路径：知识洞察已合并进「知识库」页面，不再单独占一个菜单/Tab
    path: '/knowledge-graph',
    redirect: '/knowledge?view=insight'
  },
  {
    path: '/harness',
    name: 'harness',
    component: DeepSeekHarness
  },
  {
    path: '/history',
    name: 'history',
    component: () => import('@/views/history/HistoryList.vue')
  },
  {
    path: '/history/:id',
    name: 'history-diff',
    component: () => import('@/views/history/HistoryDiff.vue')
  },
  {
    path: '/settings',
    name: 'settings',
    component: () => import('@/views/settings/SettingsGeneral.vue')
  },
  {
    path: '/settings/model',
    name: 'settings-model',
    component: () => import('@/views/settings/SettingsModel.vue')
  },
  {
    path: '/settings/modules',
    name: 'settings-modules',
    component: () => import('@/views/settings/SettingsModules.vue')
  },
  {
    path: '/settings/file-open',
    name: 'settings-file-open',
    component: () => import('@/views/settings/SettingsFileOpen.vue')
  },
  {
    path: '/settings/bundles',
    name: 'settings-bundles',
    component: () => import('@/views/settings/SettingsBundles.vue')
  },
  {
    path: '/settings/flywheel',
    name: 'settings-flywheel',
    component: () => import('@/views/settings/SettingsFlywheel.vue')
  },
  {
    path: '/ohino',
    // 兼容旧链接：早期版本对话模块路径为 /friday
    alias: '/friday',
    component: () => import('@/views/ohino/OhinoLayout.vue'),
    children: [
      {
        path: '',
        name: 'ohino',
        component: () => import('@/views/ohino/OhinoHome.vue')
      },
      {
        path: 'chat/:sessionId?',
        name: 'ohino-chat',
        component: () => import('@/views/ohino/OhinoConversation.vue')
      }
    ]
  },
  {
    // 内网分享：复用对话界面，通过 meta.share 标记为分享模式（隐藏输入框）
    path: '/share/:sessionId',
    name: 'share',
    component: () => import('@/views/ohino/OhinoConversation.vue'),
    meta: { share: true, public: true }
  },
  {
    // 笔记内网分享：复用笔记界面（只读）
    path: '/share/note/:id',
    name: 'share-note',
    component: () => import('@/views/note/NoteEdit.vue'),
    meta: { share: true, public: true }
  },
  {
    // 画布内网分享：只读查看绘图
    path: '/share/drawing/:id',
    name: 'share-drawing',
    component: () => import('@/views/drawing/DrawingShareView.vue'),
    meta: { share: true, public: true }
  },
  {
    path: '/:pathMatch(.*)*',
    redirect: '/knowledge'
  }
]

export const router = createRouter({
  history: createWebHashHistory(),
  routes
})

/**
 * 认证守卫：
 * - 公开路由（登录页、内网只读分享）直接放行
 * - 首次导航前先拉取一次认证状态，避免刷新时误跳登录页
 * - 未登录访问业务路由 → /login；已登录访问 /login → /home
 */
let authReady = false
router.beforeEach(async (to) => {
  if (to.meta?.public) return true
  if (!authReady) {
    try {
      const { useAuthStore } = await import('@/store')
      await useAuthStore().init()
    } catch (e) {
      console.warn('[router] auth init failed:', e?.message)
    }
    authReady = true
  }
  const { useAuthStore } = await import('@/store')
  const auth = useAuthStore()
  if (!auth.enabled || auth.authenticated) {
    if (to.name === 'login') return '/home'
    return true
  }
  return { name: 'login', query: { redirect: to.fullPath } }
})

/** 登录成功后由 LoginView 调用，重置守卫缓存 */
export function resetAuthReady() { authReady = false }
