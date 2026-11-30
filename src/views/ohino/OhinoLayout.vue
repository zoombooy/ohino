<template>
  <div class="ohino-layout" :class="{ 'is-immersive-home': immersiveChrome }">
    <ConversationHistorySidebar
      v-if="!historyCollapsed"
      :sessions="historySessions"
      :current-session-id="currentSessionId"
      :loading="historyLoading"
      @select="openSession"
      @create="createNewConversation"
      @deleted="onSessionDeleted"
      @renamed="onSessionRenamed"
      @collapse="collapseHistory"
    />

    <div class="ohino-main">
      <div class="ohino-outlet">
        <keep-alive>
          <component :is="childComponent" :key="childViewKey" />
        </keep-alive>
      </div>

      <button
        v-if="historyCollapsed"
        class="history-expand-btn"
        type="button"
        :title="t('ohino.historyExpand')"
        @click="expandHistory"
      >
        <Clock :size="18" :stroke-width="2" />
      </button>
    </div>
  </div>
</template>

<script setup>
import { computed, provide, reactive, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRoute, useRouter } from 'vue-router';
import { Clock } from 'lucide-vue-next';
import { useTabStore } from '@/store';
import { ohinoChatLocation, ohinoHomeLocation, getOhinoTabId, isNewSessionId } from '@/utils/ohinoNavigation';
import ConversationHistorySidebar from '@/views/ohino/components/ConversationHistorySidebar.vue';
import OhinoHome from '@/views/ohino/OhinoHome.vue';
import OhinoConversation from '@/views/ohino/OhinoConversation.vue';
import { useConversationHistory } from '@/views/ohino/composables/useConversationHistory';

const route = useRoute();
const router = useRouter();
const { t } = useI18n();
const tabStore = useTabStore();
const { historySessions, historyLoading } = useConversationHistory();
const historyCollapsed = ref(true);
provide('ohinoHistoryCollapsed', historyCollapsed);

// 外层 keep-alive 以 __tab 为 key，每个 Tab 对应一个 OhinoLayout 实例。
// 隐藏 Tab 必须使用自己的路由快照，若继续跟随全局路由会与激活 Tab 的视图互相串台。
const ownTabId = getOhinoTabId(route, tabStore) || '';
const isShare = computed(() => route.meta?.share === true);
const ownFullPath = ref(
  tabStore.openedTabs.find(tab => tab.id === ownTabId)?.fullPath || route.fullPath
);

// 本 Tab 自己的路由对象，供子视图（Home / Conversation）读取，避免读到其它 Tab 的路由
const ohinoRoute = reactive({
  name: 'ohino',
  path: '/ohino',
  fullPath: ownFullPath.value,
  params: {},
  query: {},
  meta: {}
});

function applyOhinoRoute(fullPath) {
  const resolved = router.resolve(fullPath);
  ohinoRoute.name = resolved.name || 'ohino';
  ohinoRoute.path = resolved.path;
  ohinoRoute.fullPath = resolved.fullPath;
  ohinoRoute.params = { ...resolved.params };
  ohinoRoute.query = { ...resolved.query };
  ohinoRoute.meta = resolved.meta || {};
}

watch(ownFullPath, applyOhinoRoute, { immediate: true });

// 只有激活 Tab 跟随全局路由；隐藏 Tab 保留自己最后的路径
watch(
  () => route.fullPath,
  (fullPath) => {
    if (isShare.value || !ownTabId || tabStore.activeTabId === ownTabId) {
      ownFullPath.value = fullPath;
    }
  }
);

// Tab 级导航：激活 Tab 走全局路由；隐藏 Tab 只更新自身路径（如后台流式会话完成后对齐 sessionId）
function navigate(location, { replace = false } = {}) {
  const resolved = router.resolve(location);
  if (isShare.value || !ownTabId || tabStore.activeTabId === ownTabId) {
    return replace ? router.replace(location) : router.push(location);
  }
  ownFullPath.value = resolved.fullPath;
  tabStore.updateTabFullPath(ownTabId, resolved.fullPath);
  return Promise.resolve();
}

provide('ohinoRoute', ohinoRoute);
provide('ohinoNavigate', navigate);

const isChatView = computed(() => ohinoRoute.name === 'ohino-chat');
const childComponent = computed(() => (isChatView.value ? OhinoConversation : OhinoHome));
// 同一 Tab 内切换首页/对话时复用组件实例，会话切换由 OhinoConversation 自行处理
const childViewKey = computed(() => (isChatView.value ? 'ohino-chat' : 'ohino'));

const isOhinoHome = computed(() => ohinoRoute.name === 'ohino');
const immersiveChrome = computed(() => isOhinoHome.value && historyCollapsed.value);

const currentSessionId = computed(() => {
  const sessionId = ohinoRoute.params.sessionId;
  return isNewSessionId(sessionId) ? '' : sessionId;
});

function openSession(session) {
  if (!session?.id) return;
  if (session.id === currentSessionId.value && ohinoRoute.name === 'ohino-chat') return;
  navigate(ohinoChatLocation(ohinoRoute, {
    sessionId: session.id,
    query: {
      mode: session.mode || 'chat',
      title: session.title || ''
    }
  }, tabStore));
}

function createNewConversation() {
  goHome();
}

function collapseHistory() {
  historyCollapsed.value = true;
}

function expandHistory() {
  historyCollapsed.value = false;
}

function goHome() {
  // Navigation must not change the history panel state selected by the user.
  const location = ohinoHomeLocation(ohinoRoute, tabStore);

  // Persist the target before navigation so a tab switch cannot restore its old chat URL.
  if (ownTabId) tabStore.updateTabFullPath(ownTabId, router.resolve(location).fullPath);
  if (ohinoRoute.name !== 'ohino') navigate(location);
}

function onSessionDeleted(sessionId) {
  if (sessionId === currentSessionId.value) {
    goHome();
  }
}

function onSessionRenamed({ sessionId, title }) {
  if (sessionId === currentSessionId.value && title) {
    navigate(ohinoChatLocation(ohinoRoute, {
      sessionId,
      query: {
        ...ohinoRoute.query,
        title
      }
    }, tabStore), { replace: true });
  }
}
</script>

<style scoped>
.ohino-layout {
  display: flex;
  width: 100%;
  height: 100%;
  min-height: 0;
  min-width: 0;
  background: var(--bg-primary);
  overflow: hidden;
}

.ohino-layout.is-immersive-home {
  background: var(--bg-secondary);
}

.ohino-layout.is-immersive-home :deep(.ohino-home) {
  background-color: transparent;
}

.ohino-main {
  position: relative;
  display: flex;
  flex-direction: column;
  flex: 1;
  min-width: 0;
  min-height: 0;
  height: 100%;
  overflow: hidden;
}

.ohino-outlet {
  position: relative;
  z-index: 0;
  flex: 1;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.ohino-outlet :deep(.ohino-home),
.ohino-outlet :deep(.conversation-page) {
  flex: 1;
  min-width: 0;
  min-height: 0;
  width: 100%;
  height: 100%;
}

.history-expand-btn {
  position: absolute;
  top: 12px;
  right: 16px;
  z-index: 30;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 36px;
  height: 36px;
  padding: 0;
  border: 0;
  border-radius: 10px;
  background: transparent;
  color: var(--text-secondary);
  cursor: pointer;
  pointer-events: auto;
  -webkit-app-region: no-drag;
  app-region: no-drag;
}

.history-expand-btn:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}
</style>
