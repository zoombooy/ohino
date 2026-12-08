<template>
  <div class="app-container" :class="{ 'is-share-view': isShareView }">
    <TabBar v-if="!isShareView" />
    <div class="main-body">
      <Sidebar v-if="!isShareView" />
      <main class="main-content">
        <div class="content-wrapper">
          <router-view v-slot="{ Component }">
            <keep-alive :max="8">
              <component v-if="!isHarnessRoute" :is="Component" :key="routerViewKey" />
            </keep-alive>
          </router-view>
          <DeepSeekHarness v-if="hasVisitedHarness" v-show="isHarnessRoute" />
        </div>
      </main>
    </div>
    <!-- 启动时处理系统打开文件请求的遮罩：先完成跳转再露出界面，避免首页闪现 -->
    <div v-if="startupOpening" class="startup-open-overlay"></div>
    <!-- 统一任务中枢：全局抽屉，不占菜单与标签页 -->
    <TaskHubDrawer v-if="!isShareView" v-model:open="taskHubOpen" />
  </div>
</template>

<script setup>
import Sidebar from '@/components/layout/Sidebar.vue';
import TabBar from '@/components/layout/TabBar.vue';
import TaskHubDrawer from '@/components/layout/TaskHubDrawer.vue';
import DeepSeekHarness from '@/views/harness/DeepSeekHarness.vue';
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { useAppStore, useTabStore, useOhinoStore } from '@/store';
import { electronService } from '@/services/electron';
import { setI18nLanguage } from '@/i18n';
import { useRoute, useRouter } from 'vue-router';
import { allMenuConfigs, isElectronEnvironment } from '@/config/menu';
import { useTheme } from '@/utils/theme';
import { resolveOhinoTabPath } from '@/utils/ohinoNavigation';
import { MODEL_STORAGE_KEY, SELECTED_MODEL_KEY } from '@/views/ohino/constants';
import { openMarkdownAsNotePage } from '@/utils/markdownImport';
import { restoreSession, scheduleSessionSave, flushSessionSave } from '@/utils/tabSession';
import { useKnowledgeStore } from '@/store';

const appStore = useAppStore();
const tabStore = useTabStore();
const knowledgeStore = useKnowledgeStore();
const ohinoStore = useOhinoStore();
const route = useRoute();
const router = useRouter();
const { currentMode, initTheme, setTheme: applyThemeFromConfig } = useTheme();

// 分享视图：隐藏侧边栏/标签栏，全屏展示对话界面
const isShareView = computed(() => (
  route.meta?.share === true || route.meta?.public === true || !isElectronEnvironment()
));
// 启动时是否有排队的系统打开文件请求待处理（期间显示遮罩避免首页闪现）
const startupOpening = ref(isElectronEnvironment());
const taskHubOpen = ref(false);
const isHarnessRoute = computed(() => route.name === 'harness');
const hasVisitedHarness = ref(false);
const routerViewKey = computed(() => {
  if (route.meta?.share) return route.fullPath;
  if (typeof route.query.__tab === 'string' && route.query.__tab) return route.query.__tab;
  if (route.path.startsWith('/ohino')) return tabStore.activeTabId || 'ohino';
  return route.fullPath;
});

let unlistenConfig = null;
let unlistenOfficeOpened = null;
let unlistenOpenFileRequest = null;
let sessionSaveUnwatch = null;
let unlistenBeforeUnload = null;
let unlistenTaskHub = null;

/** 系统打开文件请求 → 路由到应用内对应查看器/编辑器 */
async function handleOsOpenFile(filePath) {
  const name = filePath.split('/').pop().split('\\').pop();
  const ext = name.includes('.') ? name.split('.').pop().toLowerCase() : '';
  if (['md', 'markdown', 'mdx'].includes(ext)) {
    // Markdown：导入为笔记后进入笔记模块编辑界面（失败回退只读查看器）
    const opened = await openMarkdownAsNotePage(filePath, router);
    if (!opened) {
      const tab = tabStore.addFileTab({ name, path: filePath, type: 'markdown' });
      router.push(tab.fullPath);
    }
    return;
  }
  try {
    const res = await electronService.invoke('office-open-file', { filePath });
    if (res?.success && res.viewId) {
      await router.push(`/office/${String(res.viewId).replace('-', '/')}`);
      return;
    }
  } catch (_e) { /* 落入系统默认程序兜底 */ }
  electronService.invoke('kb-open-file-external', { filePath }).catch(() => {});
}

watch(
  () => route.name,
  (name) => {
    if (name === 'harness') hasVisitedHarness.value = true;
  },
  { immediate: true }
);

watch(
  () => route.fullPath,
  (newPath) => {
    if (!newPath || newPath === '/') return;

    const rootPath = '/' + newPath.split('/')[1];
    const menu = allMenuConfigs.find(m => m.path === rootPath);
    if (!menu) {
      // 处理文件查看器路由
      if (rootPath === '/file-viewer') {
        const params = new URLSearchParams(newPath.split('?')[1] || '');
        const filePath = params.get('path') || '';
        const fileName = params.get('name') || '文件';
        const fileType = params.get('type') || 'unknown';
        const existingTab = tabStore.openedTabs.find(t => t.id === `file-${filePath}`);
        if (!existingTab) {
          tabStore.addFileTab({ path: filePath, name: fileName, type: fileType });
        } else {
          tabStore.setActiveTab(existingTab.id);
          tabStore.updateTabFullPath(existingTab.id, newPath);
        }
      }
      return;
    }

    // Office 工作区：/office 为首页 Tab；/office/<type>/<instId> 为编辑器独立 Tab
    // （每个打开的文件/新建文档对应主进程一个视图实例，Tab id 与其 viewId 一一对应）
    if (rootPath === '/office') {
      const segs = newPath.split('/');
      const editorType = ['docs', 'sheets', 'slides', 'pdf'].includes(segs[2]) ? segs[2] : null;
      if (editorType && segs[3]) {
        const id = `office-${editorType}-${segs[3]}`;
        const existing = tabStore.openedTabs.find(t => t.id === id);
        if (existing) {
          tabStore.setActiveTab(id);
          if (existing.fullPath !== newPath) tabStore.updateTabFullPath(id, newPath);
        } else {
          tabStore.addTab({
            id,
            path: `/office/${editorType}`,
            fullPath: newPath,
            i18nKey: `office.${editorType}`,
            icon: 'OfficeIcon'
          });
        }
        return;
      }
      const homeTab = tabStore.openedTabs.find(t => t.id === '/office');
      if (homeTab) {
        tabStore.setActiveTab('/office');
      } else {
        tabStore.addTab({
          id: '/office',
          path: '/office',
          fullPath: '/office',
          i18nKey: menu.i18nKey,
          icon: menu.icon
        });
      }
      return;
    }

    const activeTab = tabStore.openedTabs.find(t => t.id === tabStore.activeTabId);
    if (activeTab) {
      const activeRootPath = '/' + activeTab.path.split('/')[1];
      if (activeRootPath === rootPath) {
        const nextPath = rootPath === '/ohino' ? resolveOhinoTabPath(newPath, activeTab.id) : newPath;
        tabStore.updateTabFullPath(activeTab.id, nextPath);
        if (nextPath !== newPath) router.replace(nextPath);
        return;
      }
    }

    if (rootPath === '/ohino') {
      const tab = tabStore.addOhinoTab();
      const nextPath = resolveOhinoTabPath(newPath, tab.id);
      tabStore.updateTabFullPath(tab.id, nextPath);
      if (nextPath !== newPath) router.replace(nextPath);
    } else {
      tabStore.addTab({
        id: newPath,
        path: newPath,
        fullPath: newPath,
        i18nKey: menu.i18nKey,
        icon: menu.icon
      });
    }
  },
  { immediate: true }
);

onMounted(async () => {
  initTheme();

  // 任务中枢：顶栏按钮派发自定义事件，Alt+Space 为全局快捷键；不新增路由
  const openTaskHub = () => { taskHubOpen.value = true };
  const onTaskHubKeydown = (event) => {
    if (event.altKey && event.code === 'Space') {
      event.preventDefault();
      taskHubOpen.value = !taskHubOpen.value;
    }
  };
  window.addEventListener('ohino:open-task-hub', openTaskHub);
  window.addEventListener('keydown', onTaskHubKeydown);
  unlistenTaskHub = () => {
    window.removeEventListener('ohino:open-task-hub', openTaskHub);
    window.removeEventListener('keydown', onTaskHubKeydown);
  };

  if (isElectronEnvironment()) {
    let config = null;
    try {
      config = await electronService.invoke('get-config');
      if (config) {
        if (config.language) {
          appStore.setLanguage(config.language);
          setI18nLanguage(config.language);
        }
        // 主题以本地 localStorage（useTheme）为权威源。
        // 旧版本未将 theme 持久化到 config，config.theme 可能停留在默认 'light'；
        // 若直接采用，后续 config-changed 广播会用过期值覆盖当前主题。
        // 因此以本地主题为准同步 appStore，并在 config 不同步时回写纠正。
        if (config.theme !== currentMode.value) {
          config.theme = currentMode.value;
          try {
            await electronService.invoke('save-config', config);
          } catch (_e) {}
        }
        appStore.setTheme(currentMode.value);

        // 选中模型以 config.json 为权威源同步到本地：
        // 设置页切换模型时会同时写 localStorage 与 config；但主进程侧
        // （Agent harness / Office AI 桥接）只读 config，若两处不一致会导致
        // 对话用 A 模型、Office 表格 AI 用 B 模型。启动时以 config 为准纠正。
        try {
          const configModelId = config.selectedModelId;
          const localModels = JSON.parse(localStorage.getItem(MODEL_STORAGE_KEY) || '[]');
          const modelExists = Array.isArray(localModels)
            && localModels.some((m) => m && m.id === configModelId);
          if (modelExists && configModelId !== localStorage.getItem(SELECTED_MODEL_KEY)) {
            localStorage.setItem(SELECTED_MODEL_KEY, configModelId);
            ohinoStore.setModelId(configModelId);
          }
        } catch (_e) { /* localStorage 不可用时保持现状 */ }

        if (config.noteFimCompletion !== undefined) {
          appStore.setNoteFimCompletion(config.noteFimCompletion);
        }
        if (config.scheduleDefaultView) {
          appStore.setScheduleDefaultView(config.scheduleDefaultView);
        }
        if (config.docOpenModes) {
          appStore.setDocOpenModes(config.docOpenModes);
        }
        appStore.setSidebarModules(config.sidebarModules);
        // 启动时默认收起侧边栏
        if (config.collapseSidebarOnLaunch) {
          appStore.setSidebarVisible(false);
        }
      }
    } catch (error) {
      console.error('Failed to load config:', error);
    }

    // 会话恢复：还原上次打开的标签页、激活项与知识库目录（优先于首页跳转）
    let sessionRestored = false;
    try {
      sessionRestored = await restoreSession(router);
    } catch (_e) { /* 恢复失败按无会话处理 */ }

    // 标签页/激活项/知识库目录变化时防抖保存会话；窗口关闭前兜底同步保存
    sessionSaveUnwatch = watch(
      () => [tabStore.openedTabs, tabStore.activeTabId, knowledgeStore.sessionState],
      scheduleSessionSave,
      { deep: true }
    );
    window.addEventListener('beforeunload', flushSessionSave);
    unlistenBeforeUnload = () => window.removeEventListener('beforeunload', flushSessionSave);

    // 启动首页：仅在无会话恢复且仍停留在初始 o-hino 页面时跳转，避免打断恢复结果
    if (!sessionRestored) {
      await router.isReady();
      const homePage = typeof config?.homePage === 'string' && config.homePage ? config.homePage : '/ohino';
      if (homePage !== '/ohino' && route.path.startsWith('/ohino')) {
        const homeKey = homePage.split('/')[1];
        const moduleEnabled = homeKey === 'ohino' || appStore.sidebarModules[homeKey] !== false;
        const initialOhinoTab = tabStore.openedTabs.find(t => t.path === '/ohino');
        if (moduleEnabled && initialOhinoTab) {
          try {
            await router.replace(homePage);
            if (tabStore.activeTabId !== initialOhinoTab.id) {
              tabStore.openedTabs = tabStore.openedTabs.filter(t => t.id !== initialOhinoTab.id);
            }
          } catch (_e) {}
        }
      }
    }

    // 系统打开文件请求（如双击 doc/ppt 用本应用打开）：在会话恢复之后处理，
    // 避免恢复时整体替换标签列表把排队打开的文件标签冲掉
    try {
      const pending = await electronService.invoke('open-file-get-pending');
      if (pending && pending.length > 0) {
        for (const p of pending) {
          await handleOsOpenFile(p);
        }
      }
    } catch (_e) { /* 拉取失败按无待处理文件 */ }

    // 恢复与跳转全部完成后移除遮罩露出界面
    startupOpening.value = false;

    // 主进程内部发起的 Office 打开（如编辑器导出/转换生成的文件）：
    // 视图已在主进程创建，这里跳转到对应编辑器 Tab（Tab 由上方 office 分支自动创建）
    unlistenOfficeOpened = electronService.listen('office-opened', (event) => {
      const viewId = event.payload?.viewId;
      if (typeof viewId === 'string' && viewId.includes('-')) {
        router.push(`/office/${viewId.replace('-', '/')}`);
      }
    });

    // 操作系统打开文件请求（系统文件关联双击/open-file 事件）：
    // Markdown 进文件查看器，Office 类型进内置编辑器，其余兜底系统默认程序
    unlistenOpenFileRequest = electronService.listen('open-file-request', (event) => {
      const filePath = event.payload?.filePath;
      if (filePath) handleOsOpenFile(filePath);
    });

    unlistenConfig = electronService.listen('config-changed', (event) => {
      const data = event.payload;
      if (data.language) {
        appStore.setLanguage(data.language);
        setI18nLanguage(data.language);
      }
      if (data.theme) {
        appStore.setTheme(data.theme);
        applyThemeFromConfig(data.theme);
      }
      if (data.noteFimCompletion !== undefined) {
        appStore.setNoteFimCompletion(data.noteFimCompletion);
      }
      if (data.scheduleDefaultView) {
        appStore.setScheduleDefaultView(data.scheduleDefaultView);
      }
      if (data.docOpenModes) {
        appStore.setDocOpenModes(data.docOpenModes);
      }
      if (data.sidebarModules !== undefined) {
        appStore.setSidebarModules(data.sidebarModules);
      }
      // Office AI 设置面板切换模型时由主进程广播，同步前端选中态与 localStorage，
      // 避免主对话仍用旧模型（config.json 已是新值）。
      if (data.selectedModelId) {
        const localModels = JSON.parse(localStorage.getItem(MODEL_STORAGE_KEY) || '[]');
        if (Array.isArray(localModels) && localModels.some(m => m && m.id === data.selectedModelId)) {
          localStorage.setItem(SELECTED_MODEL_KEY, data.selectedModelId);
          ohinoStore.setModelId(data.selectedModelId);
        }
      }
    });
  } else {
    console.log('Running in browser mode, Electron APIs are disabled.');
  }
});

onUnmounted(() => {
  if (unlistenTaskHub) {
    unlistenTaskHub();
    unlistenTaskHub = null;
  }
  if (unlistenConfig) {
    unlistenConfig();
    unlistenConfig = null;
  }
  if (unlistenOfficeOpened) {
    unlistenOfficeOpened();
    unlistenOfficeOpened = null;
  }
  if (unlistenOpenFileRequest) {
    unlistenOpenFileRequest();
    unlistenOpenFileRequest = null;
  }
  if (sessionSaveUnwatch) {
    sessionSaveUnwatch();
    sessionSaveUnwatch = null;
  }
  if (unlistenBeforeUnload) {
    unlistenBeforeUnload();
    unlistenBeforeUnload = null;
  }
});
</script>

<style scoped>
.app-container {
  display: flex;
  flex-direction: column;
  height: 100vh;
  width: 100vw;
  overflow: hidden;
  background-color: var(--bg-secondary);
}

.startup-open-overlay {
  position: fixed;
  inset: 0;
  z-index: 9999;
  background-color: var(--bg-secondary);
}

.main-body {
  display: flex;
  flex: 1;
  overflow: hidden;
  padding: 0 6px 6px 6px;
}

.main-content {
  flex: 1;
  overflow: hidden;
  display: flex;
  flex-direction: column;
}

.content-wrapper {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  background-color: var(--bg-primary);
  border-radius: var(--content-radius);
  margin: 0;
}

/* 分享视图：全屏展示，去除内边距与圆角 */
.app-container.is-share-view .main-body {
  padding: 0;
}

.app-container.is-share-view .content-wrapper {
  border-radius: 0;
}

</style>
