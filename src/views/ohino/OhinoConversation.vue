<template>
  <div class="conversation-page">
    <header class="conversation-header" :class="{ 'is-history-collapsed': !isShareMode && historyCollapsed }">
      <div class="header-center">
        <span class="header-title">{{ chatTitle }}</span>
        <span class="header-time">{{ chatTime }}</span>
      </div>

      <button
        v-if="!isShareMode"
        class="header-btn outline-btn"
        :class="{ on: outlineVisible }"
        type="button"
        :title="t('outline.toggle')"
        @click="toggleOutline"
      >
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
          <line x1="8" y1="6" x2="21" y2="6"></line>
          <line x1="8" y1="12" x2="21" y2="12"></line>
          <line x1="8" y1="18" x2="21" y2="18"></line>
          <line x1="3" y1="6" x2="3.01" y2="6"></line>
          <line x1="3" y1="12" x2="3.01" y2="12"></line>
          <line x1="3" y1="18" x2="3.01" y2="18"></line>
        </svg>
        <span class="outline-btn-label">{{ t('outline.shortTitle') }}</span>
        <span class="btn-tooltip hover-tooltip">{{ t('outline.toggle') }}</span>
      </button>
      <button v-if="!isShareMode" class="header-btn knowledge-btn" type="button" @click="handleAddToKnowledge(isStreaming)">
        <SaveNoteIcon :size="18" />
        <span class="btn-tooltip hover-tooltip">{{ t('ohino.saveAsNote') }}</span>
      </button>
    </header>

    <div class="conversation-body">
    <main ref="messagesContainer" class="conversation-messages">
      <div class="messages-inner">
        <template v-for="(msg, index) in displayMessages" :key="msg.id ?? index">
          <UserMessage v-if="msg.role === 'user'" :id="`turn-${index}`" :content="msg.content" class="outline-anchor" />
          <AgentMessageBlock
            v-else-if="msg.segments && msg.segments.length > 0"
            :segments="msg.segments"
            :reasoning="msg.reasoning"
            :show-actions="!isShareMode"
            :show-divider="true"
            :data-outline-msg="index"
            class="outline-anchor"
            @action="(type) => handleAction(type, index)"
            @openui-action="(event) => handleOpenUiAction(event)"
          />
          <AIMessage
            v-else
            :content="msg.content"
            :reasoning="msg.reasoning"
            :sources="msg.sources"
            :display-name="t('ohino.assistantName')"
            :show-divider="true"
            :show-actions="!isShareMode"
            :show-rollback="currentMode === 'chat'"
            :data-outline-msg="index"
            class="outline-anchor"
            @action="(type) => handleAction(type, index)"
            @openui-action="(event) => handleOpenUiAction(event)"
          />
          <FollowUpSuggestions
            v-if="!isShareMode && msg.role === 'assistant' && msg.suggestions && msg.suggestions.length"
            :suggestions="msg.suggestions"
            @select="handleSuggestionSelect"
          />
          <ArenaComparison
            v-if="msg.role === 'user' && msg.arenaRunId && arenaRunByUserMessage[msg.id]"
            :run="arenaRunByUserMessage[msg.id]"
          />
        </template>

        <ArenaComparison
          v-if="activeArenaRun && currentMode === 'arena'"
          :run="activeArenaRun"
        />
        <StreamingAssistantMessage
          v-else
          :state="streamingState"
          :mode="currentMode"
          :display-name="t('ohino.assistantName')"
          :show-rollback="currentMode === 'chat'"
          @openui-action="handleOpenUiAction"
        />
      </div>
    </main>

    <ConversationOutlinePanel
      v-if="outlineVisible && !isShareMode && messages.length"
      :nodes="outlineNodes"
      :active-id="outlineActiveId"
      :count="outlineCount"
      :progress="outlineProgress"
      :is-starred="outlineIsStarred"
      :current-session-id="currentSessionId"
      @close="toggleOutline"
      @navigate="navigateOutline"
      @star="outlineToggleStar"
      @locate="locateOutline"
      @export="exportOutline"
      @top="scrollOutlineTop"
      @bottom="scrollOutlineBottom"
      @anchor="locateOutline"
      @open-session="openSessionFromOutline"
      @use-prompt="usePromptFromLibrary"
    />
    </div>

    <OhinoComposer
      v-if="!isShareMode"
      :model-binding="composerBinding"
      variant="conversation"
      :is-streaming="isStreaming || (!!activeArenaRun && !activeArenaRun.finishedAt)"
      :placeholder="t('ohino.inputPlaceholder')"
      @send="handleComposerSend"
      @stop="handleStop"
    />

    <Transition name="scroll-btn">
      <button v-if="showScrollDownBtn" class="scroll-down-btn" type="button" @click="scrollToBottomForce">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
          <polyline points="6 9 12 15 18 9"></polyline>
        </svg>
      </button>
    </Transition>

    <RollbackConfirmDialog
      :visible="rollbackDialogVisible"
      :preview-content="rollbackPreviewContent"
      @confirm="executeRollback"
      @cancel="rollbackDialogVisible = false"
    />

    <ToolApprovalDialog
      :visible="!!pendingApproval && isConversationVisible"
      :tool-name="pendingApproval?.toolName || ''"
      :arguments="pendingApproval?.arguments || {}"
      :risk-assessment="pendingApproval?.riskAssessment"
      @approve="handleApproveTool"
      @approve-all="handleApproveAll"
      @reject="handleRejectTool"
    />

    <Transition name="toast-fade">
      <div v-if="toastVisible" class="save-toast">{{ toastMessage }}</div>
    </Transition>
  </div>
</template>

<script setup>
import { computed, inject, nextTick, onActivated, onDeactivated, onMounted, onUnmounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useI18n } from 'vue-i18n';
import SaveNoteIcon from '@/components/icons/SaveNoteIcon.vue';
import ConversationOutlinePanel from '@/views/ohino/components/ConversationOutlinePanel.vue';
import { useConversationOutline, extractOutlineHeadings } from '@/views/ohino/composables/useConversationOutline';
import { electronService } from '@/services/electron';
import { useOhinoStore, useTabStore } from '@/store';
import { useNoteStore } from '@/store/modules/note';
import { handleCodeCopyClick, renderMarkdown, stripMarkdown } from '@/utils/markdown';
import { syncChatMessageToOffice } from '@/utils/chatToOffice';
import { ohinoChatLocation, getOhinoTabId, isNewSessionId } from '@/utils/ohinoNavigation';
import UserMessage from '@/components/chat/UserMessage.vue';
import AIMessage from '@/components/chat/AIMessage.vue';
import RollbackConfirmDialog from '@/components/chat/RollbackConfirmDialog.vue';
import ToolApprovalDialog from '@/components/chat/ToolApprovalDialog.vue';
import AgentMessageBlock from '@/views/ohino/components/AgentMessageBlock.vue';
import StreamingAssistantMessage from '@/components/chat/StreamingAssistantMessage.vue';
import ArenaComparison from '@/views/ohino/components/ArenaComparison.vue';
import FollowUpSuggestions from '@/views/ohino/components/FollowUpSuggestions.vue';
import OhinoComposer from '@/views/ohino/components/OhinoComposer.vue';
import { useChatStream } from '@/views/ohino/composables/useChatStream';
import { refreshHistorySessions } from '@/views/ohino/composables/useConversationHistory';
import { useConversationSummary } from '@/views/ohino/composables/useConversationSummary';
import { useToast } from '@/views/ohino/composables/useToast';
import { findTurnStartUserIndex, formatClock, getAssistantContent, mapHistoryMessage } from '@/views/ohino/utils/messages';

const injectedRoute = inject('ohinoRoute', null);
const injectedNavigate = inject('ohinoNavigate', null);
const route = injectedRoute || useRoute();
const router = useRouter();
const navigate = injectedNavigate || ((location, { replace = false } = {}) => (
  replace ? router.replace(location) : router.push(location)
));
const { t } = useI18n();
const ohinoStore = useOhinoStore();
const tabStore = useTabStore();
const noteStore = useNoteStore();
const injectedHistoryCollapsed = inject('ohinoHistoryCollapsed', ref(false));
// 本 Tab 的稳定标识（路由为 Tab 级快照，不会读到其它 Tab 的 __tab）
const ownTabKey = getOhinoTabId(route, tabStore);

const isShareMode = computed(() => route.meta?.share === true || !electronService.isElectron);
const historyCollapsed = computed(() => !!injectedHistoryCollapsed.value);
const inputText = ref('');
// 记录上一次发送的上下文，供回答下方的建议提示词点击后复用（工作区/模型/工作台系统等）
const lastSendContext = ref({});
// 输入文本通过稳定对象交给输入框组件承载，模板不读取其值，避免逐字符触发整页重渲染
const composerBinding = { ref: inputText };
const messagesContainer = ref(null);
const isAtBottom = ref(true);
const showScrollDownBtn = ref(false);
const chatTime = ref(formatClock());
const isRollingBack = ref(false);
const rollbackDialogVisible = ref(false);
const rollbackPreviewContent = ref('');
let pendingRollbackUserMsgId = null;
let pendingRollbackUserMsgIndex = null;
let loadedRouteKey = '';
let initSeq = 0;
let scrollFrame = null;
let forceScrollPending = false;

const { toastVisible, toastMessage, showToast } = useToast();
const {
  tabKey,
  messages,
  activeArenaRun,
  currentSessionId,
  currentMode,
  isStreaming,
  streamingContent,
  streamingReasoning,
  isReasoningStreaming,
  streamingSources,
  agentSegments,
  pendingApproval,
  isThinking,
  sessionTitle,
  startNewConversation,
  attachRequest,
  sendChatMessage,
  handleStop,
  stopAllStreams,
  handleApproveTool,
  handleApproveAll,
  handleRejectTool
} = useChatStream({
  onHistoryRefresh: () => {
    if (!isShareMode.value) refreshHistorySessions();
  },
  t,
  tabKey: ownTabKey
});
const { handleAddToKnowledge } = useConversationSummary({ messages, showToast, t });

// ===== 对话大纲（右侧目录）=====
const OUTLINE_VISIBLE_KEY = 'ohino:outline:visible';
const outlineVisible = ref(true);
const outlineProgress = ref(0);
let outlineNavigateLockUntil = 0;
let outlineScrollFrame = null;
try {
  const saved = localStorage.getItem(OUTLINE_VISIBLE_KEY);
  if (saved === '0') outlineVisible.value = false;
} catch (_e) { /* 忽略本地存储不可用 */ }
const outlineSessionKey = computed(() => currentSessionId.value || '_');
// 注：useConversationOutline 在 displayMessages 定义之后调用（见下方），避免 TDZ 报错。

function toggleOutline() {
  outlineVisible.value = !outlineVisible.value;
  try { localStorage.setItem(OUTLINE_VISIBLE_KEY, outlineVisible.value ? '1' : '0'); } catch (_e) { /* noop */ }
}

// 渲染后给回答正文里的 h1/h2/h3 注入 id，和大纲的 h-<消息index>-<标题序号> 对齐。
// 只在各消息的正文区域注入，避开 thinking 思考过程里的标题。
function injectHeadingAnchors() {
  if (!messagesContainer.value) return;
  const roots = messagesContainer.value.querySelectorAll('[data-outline-msg]');
  roots.forEach((root) => {
    const msgIndex = root.getAttribute('data-outline-msg');
    const bodies = root.querySelectorAll('.markdown-body');
    let hi = 0;
    bodies.forEach((body) => {
      if (body.closest('.thinking-body') || body.closest('.thinking-section')) return;
      body.querySelectorAll('h1, h2, h3').forEach((heading) => {
        heading.id = `h-${msgIndex}-${hi}`;
        hi += 1;
      });
    });
  });
}

// 用视口矩形换算锚点相对滚动容器内容顶部的距离，避免 offsetParent 不一致导致定位偏移。
function anchorTopInContainer(el, container) {
  return el.getBoundingClientRect().top - container.getBoundingClientRect().top + container.scrollTop;
}

function navigateOutline(node) {
  if (!node.anchor || node.streaming) {
    scrollToBottomForce();
    return;
  }
  const target = messagesContainer.value?.querySelector(`#${CSS.escape(node.anchor)}`);
  if (!target || !messagesContainer.value) return;
  const container = messagesContainer.value;
  const top = anchorTopInContainer(target, container) - 24;
  outlineNavigateLockUntil = Date.now() + 700;
  outlineActiveId.value = node.id;
  container.scrollTo({ top, behavior: 'smooth' });
}

function locateOutline() {
  if (!messagesContainer.value) return;
  const container = messagesContainer.value;
  const visibleTop = container.scrollTop + 28;
  let best = null;
  const anchors = container.querySelectorAll('.outline-anchor[id], [data-outline-msg] h1[id], [data-outline-msg] h2[id], [data-outline-msg] h3[id]');
  anchors.forEach((el) => {
    const top = anchorTopInContainer(el, container);
    if (top <= visibleTop && (!best || top > best.top)) {
      best = { top, id: el.id };
    }
  });
  if (best) {
    outlineActiveId.value = best.id;
    const target = container.querySelector(`#${CSS.escape(best.id)}`);
    target?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }
}

async function exportOutline() {
  const md = outlineToMarkdown();
  if (!md.trim()) {
    showToast(t('outline.empty'));
    return;
  }
  try {
    await navigator.clipboard.writeText(md);
    showToast(t('outline.exported'));
  } catch (_e) {
    console.error('outline export failed');
  }
}

function scrollOutlineTop() {
  messagesContainer.value?.scrollTo({ top: 0, behavior: 'smooth' });
}
function scrollOutlineBottom() {
  scrollToBottomForce();
}

// 从「对话」Tab 打开一个会话（复用本页导航逻辑，保持当前 tab 上下文）。
function openSessionFromOutline(session) {
  if (!session?.id || session.id === currentSessionId.value) return;
  navigate(ohinoChatLocation(route, {
    sessionId: session.id,
    query: { mode: session.mode || 'chat', title: session.title || '' }
  }, tabStore));
}

// 从「提示词」Tab 把模板填入输入框并聚焦。
function usePromptFromLibrary(text) {
  if (!text) return;
  inputText.value = text;
  nextTick(() => {
    const el = document.querySelector('.chat-input textarea, .chat-input [contenteditable="true"], textarea.chat-input');
    el?.focus?.();
  });
}

// 流式状态用稳定对象整体下传，本组件模板不再直接读取流式文本，避免每个 token 重渲染整页
const streamingState = {
  streaming: isStreaming,
  content: streamingContent,
  reasoning: streamingReasoning,
  reasoningStreaming: isReasoningStreaming,
  sources: streamingSources,
  segments: agentSegments,
  thinking: isThinking
};
const isConversationVisible = computed(() => {
  if (isShareMode.value) return true;
  return tabStore.activeTabId === tabKey && (route.name === 'ohino-chat' || route.name === 'share');
});

// 竞技消息历史回看：assistant 消息带 metadata.arena，按 arenaRunId 聚合回对比卡片，
// 同时从普通消息列表中剔除，避免在历史记录里既是多个 AI 气泡又是对比卡片。
const displayMessages = computed(() => messages.value.filter(msg => !(msg.role === 'assistant' && msg.arena)));

const {
  nodes: outlineNodes,
  count: outlineCount,
  activeId: outlineActiveId,
  isStarred: outlineIsStarred,
  toggleStar: outlineToggleStar,
  toMarkdown: outlineToMarkdown
} = useConversationOutline({
  displayMessages,
  streamingContent,
  isStreaming,
  sessionKey: outlineSessionKey
});

const arenaRunByUserMessage = computed(() => {
  const result = {};
  const resultsByRun = new Map();
  for (const msg of messages.value) {
    if (msg.role !== 'assistant' || !msg.arena?.arenaRunId) continue;
    if (!resultsByRun.has(msg.arena.arenaRunId)) resultsByRun.set(msg.arena.arenaRunId, []);
    resultsByRun.get(msg.arena.arenaRunId).push(msg);
  }
  for (const msg of messages.value) {
    if (msg.role !== 'user' || !msg.arenaRunId) continue;
    const answers = resultsByRun.get(msg.arenaRunId) || [];
    if (!answers.length) continue;
    result[msg.id] = {
      id: msg.arenaRunId,
      userMessage: msg.content,
      finishedAt: 1,
      participants: answers.map(answer => ({
        modelId: answer.arena.modelId,
        modelName: answer.arena.modelName || answer.arena.modelId,
        provider: answer.arena.provider,
        providerLabel: answer.arena.providerLabel,
        content: answer.content,
        done: !answer.arena.error,
        error: answer.arena.error,
        elapsedMs: answer.arena.elapsedMs
      }))
    };
  }
  return result;
});

const chatTitle = computed(() => {
  if (sessionTitle.value) return sessionTitle.value;
  const session = ohinoStore.historySessions.find(item => item.id === currentSessionId.value);
  return session?.title || route.query.title || t('ohino.defaultTitle');
});

function routeSessionKey() {
  return `${route.params.sessionId || ''}::${route.query.automationRun || ''}`;
}

function scrollToBottom(force = false) {
  forceScrollPending = forceScrollPending || force;
  if (scrollFrame !== null) return;
  scrollFrame = window.requestAnimationFrame(() => {
    scrollFrame = null;
    const shouldScroll = forceScrollPending || isAtBottom.value;
    forceScrollPending = false;
    if (!shouldScroll) return;
    nextTick(() => {
      if (messagesContainer.value) {
        messagesContainer.value.scrollTop = messagesContainer.value.scrollHeight;
      }
    });
  });
}

function updateOutlineActive() {
  if (!outlineVisible.value || !messagesContainer.value) return;
  const container = messagesContainer.value;
  const maxScroll = Math.max(0, container.scrollHeight - container.clientHeight);
  outlineProgress.value = maxScroll <= 1 ? 100 : Math.min(100, Math.round((container.scrollTop / maxScroll) * 100));
  // 点击大纲跳转后短暂锁定高亮，避免平滑滚动途中经过的中间节点闪烁
  if (Date.now() < outlineNavigateLockUntil) return;
  const visibleTop = container.scrollTop + 40;
  const atBottom = maxScroll - container.scrollTop < 80;
  let best = null;
  const anchors = container.querySelectorAll('.outline-anchor[id], [data-outline-msg] h1[id], [data-outline-msg] h2[id], [data-outline-msg] h3[id]');
  anchors.forEach((el) => {
    const top = anchorTopInContainer(el, container);
    if (top <= visibleTop && (!best || top > best.top)) best = { top, id: el.id };
    if (atBottom && (!best || top >= best.top)) best = { top, id: el.id };
  });
  if (best) outlineActiveId.value = best.id;
}

function checkScrollPosition() {
  const el = messagesContainer.value;
  if (!el) return;
  const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
  isAtBottom.value = distanceFromBottom < 80;
  showScrollDownBtn.value = !isAtBottom.value && messages.value.length > 0;
  if (outlineScrollFrame !== null) return;
  outlineScrollFrame = window.requestAnimationFrame(() => {
    outlineScrollFrame = null;
    updateOutlineActive();
  });
}

function scrollToBottomForce() {
  if (!messagesContainer.value) return;
  if (scrollFrame !== null) {
    window.cancelAnimationFrame(scrollFrame);
    scrollFrame = null;
  }
  forceScrollPending = false;
  messagesContainer.value.scrollTo({ top: messagesContainer.value.scrollHeight, behavior: 'smooth' });
  showScrollDownBtn.value = false;
  isAtBottom.value = true;
}

async function loadSessionHistory(sessionId) {
  try {
    const history = await electronService.invoke('get_session_messages', { sessionId });
    return (history || []).map(mapHistoryMessage);
  } catch (err) {
    console.error('Failed to load session history:', err);
    return [];
  }
}

async function loadShareData(sessionId) {
  try {
    const res = await fetch(`/api/share/${encodeURIComponent(sessionId)}`);
    const data = await res.json();
    if (data?.success && data.session) return data;
  } catch (err) {
    console.error('Failed to load share data:', err);
  }
  return null;
}

function isActiveConversationRoute() {
  return route.name === 'ohino-chat' || route.name === 'share';
}

function syncSessionRoute() {
  const param = route.params.sessionId;
  if (
    currentSessionId.value &&
    !isNewSessionId(currentSessionId.value) &&
    isNewSessionId(param) &&
    route.name === 'ohino-chat'
  ) {
    // Tab 级导航：激活 Tab 更新全局路由，后台 Tab 只更新自身路径，避免抢占其它 Tab
    navigate(ohinoChatLocation(route, { sessionId: currentSessionId.value }, tabStore), { replace: true });
  }
}

async function initConversation() {
  if (!isActiveConversationRoute()) return;
  const seq = ++initSeq;
  const launch = isShareMode.value ? null : ohinoStore.takePendingLaunch(ownTabKey);
  const key = routeSessionKey();
  if (loadedRouteKey === key && !launch) return;
  loadedRouteKey = key;

  const sessionParam = route.params.sessionId || '';
  const launchText = (launch?.userMessage || launch?.text || '').trim();

  if (launchText) {
    // 新对话使用独立状态，不打断其它会话仍在进行的输出
    startNewConversation();
    inputText.value = '';
    chatTime.value = formatClock();
    isAtBottom.value = true;
    showScrollDownBtn.value = false;
    if (launch.mode) {
      currentMode.value = launch.mode;
      ohinoStore.setMode(launch.mode);
    }
    messages.value.push({ role: 'user', content: launch.userMessage || launch.text });
    await sendChatMessage(launch, { skipUserPush: true });
    if (seq !== initSeq) return;
    scrollToBottom(true);
    return;
  }

  // 选择目标会话：每个会话各自保存消息与流式状态，切换不会影响其它会话
  currentSessionId.value = isNewSessionId(sessionParam) ? '' : sessionParam;

  // 目标会话已有内容或仍在后台输出：直接展示，不重新加载也不终止
  if (messages.value.length || isStreaming.value) {
    scrollToBottom(true);
    return;
  }

  chatTime.value = formatClock();
  currentMode.value = ohinoStore.mode || 'chat';
  isAtBottom.value = true;
  showScrollDownBtn.value = false;

  if (isShareMode.value) {
    if (sessionParam) {
      const data = await loadShareData(sessionParam);
      if (seq !== initSeq) return;
      if (data?.success && data.session) {
        sessionTitle.value = data.session.title || t('ohino.defaultTitle');
        currentMode.value = data.session.mode || 'chat';
        messages.value = (data.messages || []).map(mapHistoryMessage);
      }
    }
    scrollToBottom(true);
    return;
  }

  refreshHistorySessions();

  if (!isNewSessionId(sessionParam)) {
    const queryTitle = route.query.title;
    if (queryTitle) sessionTitle.value = queryTitle;
    const loadedMessages = await loadSessionHistory(sessionParam);
    if (seq !== initSeq) return;
    messages.value = loadedMessages;
    try {
      const sessionInfo = await electronService.invoke('get_session', { sessionId: sessionParam });
      if (seq !== initSeq) return;
      if (sessionInfo) {
        if (sessionInfo.title) sessionTitle.value = sessionInfo.title;
        if (sessionInfo.mode) {
          currentMode.value = sessionInfo.mode;
          ohinoStore.setMode(sessionInfo.mode);
        }
      }
    } catch {}
  }

  const automationRunId = route.query.automationRun;
  if (automationRunId) {
    currentMode.value = 'agent';
    const requestId = `automation_${automationRunId}`;
    const activeRun = await electronService.invoke('automation-get-active-run', { runId: automationRunId });
    if (seq !== initSeq) return;
    if (activeRun?.requestId === requestId) {
      attachRequest(requestId, {
        output: activeRun.output || '',
        segments: activeRun.segments || []
      });
    } else if (currentSessionId.value) {
      const loadedMessages = await loadSessionHistory(currentSessionId.value);
      if (seq !== initSeq) return;
      messages.value = loadedMessages;
    }
  }

  scrollToBottom(true);
}

async function handleComposerSend(payload) {
  if (isRollingBack.value) return;
  lastSendContext.value = { ...(payload || {}) };
  const sent = await sendChatMessage(payload);
  if (sent) {
    inputText.value = '';
    isAtBottom.value = true;
    showScrollDownBtn.value = false;
    scrollToBottom(true);
  }
}

function handleSuggestionSelect(text) {
  if (isStreaming.value || !text) return;
  const base = lastSendContext.value || {};
  // 不复用上一轮的附件/知识库引用，避免重复注入；其余上下文保持原样
  handleComposerSend({
    text,
    userMessage: text,
    mode: base.mode || currentMode.value,
    modelId: base.modelId || ohinoStore.modelId,
    thinkMode: base.thinkMode || ohinoStore.thinkMode,
    folderPath: base.folderPath || '',
    workspaceId: base.workspaceId,
    workspaceName: base.workspaceName,
    workbenchConnectorId: base.workbenchConnectorId,
    createTarget: base.createTarget,
    uiMode: base.uiMode
  });
}

async function handleOpenUiAction(event) {
  const params = event?.params || {};
  const intent = params.intent || event?.intent || 'followup';
  // 报工动作按钮：对话内确认后直接写入 OA 并进入审批流程。
  // 确认门保留——必须先弹出逐条清单让用户核对，明确点确定才真正提交，绝不自作主张写入。
  if (intent === 'submit_report' && params.connectorId) {
    const records = Array.isArray(params.records) ? params.records : [];
    if (!records.length) {
      showToast(t('ohino.reportActionFailed'));
      return;
    }
    const lines = records.map((r, i) =>
      `${i + 1}. ${r.date}｜${r.hours || 8} ${t('ohino.reportConfirmHours')}｜${r.content || '日常开发'}`
    );
    const confirmed = window.confirm(
      `${t('ohino.reportConfirmTitle')}\n\n${t('ohino.reportConfirmBody')}\n${lines.join('\n')}`
    );
    if (!confirmed) {
      showToast(t('ohino.reportDirectFailed'));
      return;
    }
    try {
      const res = await electronService.invoke('workbench_submit_report_direct', {
        connectorId: params.connectorId,
        records
      });
      if (!res?.success) {
        showToast(res?.error || t('ohino.reportDirectFailed'));
        return;
      }
      const ok = (res.results || []).filter((r) => r.ok).length;
      const total = records.length;
      if (res.executed && ok === total) {
        showToast(t('ohino.reportDirectSuccess', { ok, total }));
      } else if (ok > 0) {
        showToast(t('ohino.reportDirectPartial', { ok, total, fail: total - ok }));
      } else {
        showToast(t('ohino.reportDirectFailed'));
      }
      // 把真实提交结果回灌对话，让用户看到每条的写入状态与单据 ID。
      const detail = (res.results || []).map((r) =>
        `- ${r.date}｜${r.billId || ''}｜${r.ok ? '成功' : `失败：${r.error || '未知原因'}`}`
      ).join('\n');
      if (detail) {
        const followup = `报工已实际执行：${ok}/${total} 条成功（写入公司一体化平台，进入审批流程）。\n${detail}`;
        handleSuggestionSelect(followup);
      }
    } catch (err) {
      console.error('[OpenUI] direct report submit failed:', err);
      showToast(t('ohino.reportDirectFailed'));
    }
    return;
  }

  // 能力画像按钮：服务端从 confirmed 画像重新判定读写属性，读走真实适配器、写只生成待审批。
  if (intent === 'workbench_capability' && params.connectorId && params.capabilityId) {
    try {
      const res = await electronService.invoke('workbench_invoke_capability', {
        connectorId: params.connectorId,
        capabilityId: params.capabilityId
      });
      if (!res?.ok) {
        showToast(res?.error || res?.reason || t('ohino.capabilityInvokeFailed'));
        return;
      }
      if (res.access === 'write') {
        showToast(res.message || t('ohino.capabilityActionCreated'));
        return;
      }
      // 只读能力：只把"能力已真实执行、查到多少条"回灌对话，并要求 Agent 重新调用真实查询工具取明细。
      // 绝不把条数当成数据本身，避免 Agent 据此编造明细。
      const verified = t('ohino.capabilityVerified', {
        system: params.connectorId,
        count: res.kind === 'report' ? (res.records || []).length : (res.tasks || []).length
      });
      const instruction = res.kind === 'report'
        ? t('ohino.capabilityUseReportTool', { system: params.connectorId })
        : t('ohino.capabilityUseTasksTool', { system: params.connectorId });
      const followup = [verified, instruction, event?.prompt].filter(Boolean).join('\n');
      handleSuggestionSelect(followup);
    } catch (err) {
      console.error('[OpenUI] invoke capability failed:', err);
      showToast(t('ohino.capabilityInvokeFailed'));
    }
    return;
  }

  handleSuggestionSelect(event?.prompt || event?.humanFriendlyMessage || '');
}

async function handleSyncToOffice(index) {
  const content = getAssistantContent(messages.value[index]);
  if (!content.trim()) {
    showToast(t('ohino.messageEmpty'));
    return;
  }
  try {
    const res = await syncChatMessageToOffice(content);
    showToast(res?.success
      ? t('ohino.syncToOfficeSuccess')
      : `${t('ohino.syncToOfficeFailed')}: ${res?.error || ''}`);
  } catch (error) {
    console.error('[Office] sync chat content failed:', error);
    showToast(t('ohino.syncToOfficeFailed'));
  }
}

function handleAction(action, index) {
  if (action === 'rollback') handleRollback(index);
  else if (action === 'add') saveMessageToNote(index);
  else if (action === 'copy') handleCopyMessage(index);
  else if (action === 'office') handleSyncToOffice(index);
}

async function handleCopyMessage(index) {
  const content = getAssistantContent(messages.value[index]);
  if (!content.trim()) return;
  try {
    const clipboardItem = new ClipboardItem({
      'text/html': new Blob([renderMarkdown(content)], { type: 'text/html' }),
      'text/plain': new Blob([stripMarkdown(content)], { type: 'text/plain' })
    });
    await navigator.clipboard.write([clipboardItem]);
    showToast(t('ohino.copySuccess'));
    // 反馈信号：复制答案视为正向信号，供数据飞轮归因
    try {
      await electronService.invoke('log_feedback', {
        sessionId: currentSessionId.value || null,
        type: 'answer_copied',
        metadata: { messageId: messages.value[index]?.id ?? null, mode: currentMode.value }
      });
    } catch (_e) { /* 反馈记录失败不影响复制 */ }
  } catch (err) {
    console.error('Failed to copy message:', err);
    showToast(t('ohino.copyFailed'));
  }
}

async function saveMessageToNote(index) {
  const content = getAssistantContent(messages.value[index]);
  if (!content.trim()) {
    showToast(t('ohino.messageEmpty'));
    return;
  }
  const dateStr = new Date().toLocaleDateString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).replace(/\//g, '-');
  const title = `${chatTitle.value} ${dateStr}`;
  try {
    const htmlContent = renderMarkdown(content);
    const plainText = stripMarkdown(content);
    const note = await noteStore.importNote(null, null, title, htmlContent, plainText);
    showToast(note ? t('history.saveAsNoteSuccess') : t('history.saveAsNoteFailed'));
  } catch (err) {
    console.error('Failed to save message to note:', err);
    showToast(t('history.saveAsNoteFailed'));
  }
}

function handleRollback(aiMsgIndex) {
  if (isStreaming.value || isRollingBack.value) return;
  const userMsgIndex = findTurnStartUserIndex(messages.value, aiMsgIndex);
  if (userMsgIndex < 0) return;
  const userMsg = messages.value[userMsgIndex];
  if (!userMsg.id) return;
  pendingRollbackUserMsgId = userMsg.id;
  pendingRollbackUserMsgIndex = userMsgIndex;
  rollbackPreviewContent.value = userMsg.content;
  rollbackDialogVisible.value = true;
}

async function executeRollback() {
  rollbackDialogVisible.value = false;
  if (pendingRollbackUserMsgId === null || pendingRollbackUserMsgIndex === null || !currentSessionId.value) return;
  isRollingBack.value = true;
  try {
    await electronService.invoke('rollback_session', {
      sessionId: currentSessionId.value,
      messageId: pendingRollbackUserMsgId
    });
    const userMsgContent = messages.value[pendingRollbackUserMsgIndex].content;
    // 反馈信号：回滚代表对已有答案不满意，记为负向信号
    try {
      await electronService.invoke('log_feedback', {
        sessionId: currentSessionId.value,
        type: 'answer_discarded',
        metadata: { messageId: pendingRollbackUserMsgId, mode: currentMode.value }
      });
    } catch (_e) { /* 反馈记录失败不影响回滚 */ }
    messages.value = messages.value.slice(0, pendingRollbackUserMsgIndex);
    inputText.value = userMsgContent;
    scrollToBottom();
  } catch (err) {
    console.error('Rollback failed:', err);
  } finally {
    isRollingBack.value = false;
    pendingRollbackUserMsgId = null;
    pendingRollbackUserMsgIndex = null;
  }
}

function handleTabCloseRequest(event) {
  const tabId = event.detail?.tabId;
  if (!tabKey || tabId !== tabKey || !ohinoStore.isTabStreaming(tabKey)) return;
  if (!window.confirm(t('ohino.closeStreamingConfirm'))) {
    event.preventDefault();
    return;
  }
  event.preventDefault();
  event.detail.promise = stopAllStreams();
}

watch(currentSessionId, () => {
  syncSessionRoute();
});

watch(() => routeSessionKey(), (next, prev) => {
  if (!isActiveConversationRoute() || next === prev) return;
  if (!isConversationVisible.value) return;
  const nextSessionId = String(next).split('::')[0];
  if (nextSessionId && nextSessionId === currentSessionId.value) return;
  // 会话历史切换不再被流式状态阻塞：initConversation 会先终止旧请求再加载新会话
  initConversation();
});

watch(isConversationVisible, (visible) => {
  if (!visible) return;
  syncSessionRoute();
  nextTick(() => scrollToBottom(true));
});

watch(
  [isStreaming, streamingContent, streamingReasoning, () => agentSegments.value.length, () => messages.value.length],
  () => {
    scrollToBottom();
    nextTick(injectHeadingAnchors);
  }
);

watch(outlineVisible, (visible) => {
  if (visible) nextTick(injectHeadingAnchors);
});

onMounted(async () => {
  document.addEventListener('click', handleCodeCopyClick);
  window.addEventListener('ohino-before-tab-close', handleTabCloseRequest);
  await initConversation();
  nextTick(injectHeadingAnchors);
  messagesContainer.value?.addEventListener('scroll', checkScrollPosition);
});

onActivated(() => {
  syncSessionRoute();
  nextTick(injectHeadingAnchors);
  // 待发送的新消息优先，即使当前会话仍在后台输出也必须先切到新会话
  if (ohinoStore.pendingLaunches[ownTabKey] || ohinoStore.pendingLaunches._default) {
    initConversation();
    scrollToBottom(true);
    return;
  }
  if (isStreaming.value) {
    scrollToBottom(true);
    return;
  }
  if (loadedRouteKey !== routeSessionKey()) {
    initConversation();
  }
  scrollToBottom(true);
});

onDeactivated(() => {
  rollbackDialogVisible.value = false;
});

onUnmounted(() => {
  if (scrollFrame !== null) window.cancelAnimationFrame(scrollFrame);
  if (outlineScrollFrame !== null) window.cancelAnimationFrame(outlineScrollFrame);
  document.removeEventListener('click', handleCodeCopyClick);
  window.removeEventListener('ohino-before-tab-close', handleTabCloseRequest);
  messagesContainer.value?.removeEventListener('scroll', checkScrollPosition);
});
</script>

<style scoped>
.conversation-page {
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
  background: var(--bg-primary);
  overflow: hidden;
  position: relative;
}

.conversation-header {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 12px 16px;
  flex-shrink: 0;
  position: relative;
  -webkit-app-region: drag;
  app-region: drag;
}

.conversation-header.is-history-collapsed {
  padding-left: 56px;
}

.conversation-header.is-history-collapsed::before {
  content: '';
  position: absolute;
  top: 0;
  left: 0;
  width: 56px;
  height: 100%;
  -webkit-app-region: no-drag;
  app-region: no-drag;
}

.header-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 36px;
  height: 36px;
  border: none;
  background: transparent;
  color: var(--text-secondary);
  cursor: pointer;
  border-radius: 10px;
  -webkit-app-region: no-drag;
  app-region: no-drag;
  position: relative;
}

.header-btn.knowledge-btn {
  position: absolute;
  top: 12px;
  right: 16px;
  /* 图标使用主文字色（黑色），避免跟随次要色显得发灰 */
  color: var(--text-primary);
}

.header-btn.outline-btn {
  position: absolute;
  top: 12px;
  right: 56px;
  width: auto;
  height: 34px;
  padding: 0 10px;
  gap: 5px;
  font-size: 12px;
  color: var(--text-secondary);
}
.header-btn.outline-btn.on {
  color: var(--accent, #2563eb);
  background: color-mix(in srgb, var(--accent, #2563eb) 8%, transparent);
}
.outline-btn-label { font-weight: 500; white-space: nowrap; }

/* Reserve the far-right slot for the history expander while the panel is collapsed. */
.conversation-header.is-history-collapsed .header-btn.knowledge-btn {
  right: 60px;
}
.conversation-header.is-history-collapsed .header-btn.outline-btn {
  right: 104px;
}

.conversation-body {
  display: flex;
  flex: 1;
  min-width: 0;
  min-height: 0;
}

.header-btn:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}

.header-btn .hover-tooltip {
  position: absolute;
  top: calc(100% + 8px);
  left: 50%;
  transform: translateX(-50%);
  padding: 5px 10px;
  background: rgba(0, 0, 0, 0.8);
  color: #ffffff;
  font-size: 12px;
  border-radius: 6px;
  white-space: nowrap;
  opacity: 0;
  visibility: hidden;
  pointer-events: none;
  z-index: 10;
}

.header-btn:hover .hover-tooltip {
  opacity: 1;
  visibility: visible;
}

.header-center {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 2px;
  /* 左右各留出两个标题按钮的宽度，长标题不再硬切或顶到窗口边缘 */
  max-width: calc(100% - 170px);
  min-width: 0;
}
.conversation-header.is-history-collapsed .header-center {
  max-width: calc(100% - 220px);
}

.header-title {
  font-size: 15px;
  font-weight: 600;
  color: var(--text-primary);
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.header-time {
  font-size: 12px;
  color: var(--text-tertiary);
}

.conversation-messages {
  flex: 1;
  min-width: 0;
  min-height: 0;
  overflow-y: auto;
  /* 底部多留一段安全距离，窗口较矮时最后一条回复的标题/卡片不会贴住输入区 */
  padding: 20px 0 36px;
  scroll-padding-bottom: 36px;
  /* The app-wide reset disables selection; conversation text must remain copyable. */
  -webkit-user-select: text;
  user-select: text;
  -webkit-app-region: no-drag;
  app-region: no-drag;
}

.conversation-messages .messages-inner,
.conversation-messages .messages-inner :deep(*) {
  -webkit-user-select: text;
  user-select: text;
  -webkit-app-region: no-drag;
  app-region: no-drag;
}

.conversation-messages::-webkit-scrollbar {
  width: 5px;
}

.conversation-messages::-webkit-scrollbar-thumb {
  background: var(--border-color);
  border-radius: 10px;
}

.messages-inner {
  width: calc(100% - 100px);
  max-width: 900px;
  margin: 0 auto;
  display: flex;
  flex-direction: column;
  gap: 24px;
}

.scroll-down-btn {
  position: absolute;
  bottom: 120px;
  left: 50%;
  transform: translateX(-50%);
  display: flex;
  align-items: center;
  justify-content: center;
  width: 36px;
  height: 36px;
  border: none;
  background: var(--bg-primary);
  color: var(--text-secondary);
  cursor: pointer;
  border-radius: 50%;
  box-shadow: 0 2px 12px rgba(0, 0, 0, 0.12);
  z-index: 10;
}

.scroll-down-btn:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}

.scroll-btn-enter-active,
.scroll-btn-leave-active {
  transition: all 0.2s ease;
}

.scroll-btn-enter-from,
.scroll-btn-leave-to {
  opacity: 0;
}

.save-toast {
  position: fixed;
  bottom: 100px;
  left: 50%;
  transform: translateX(-50%);
  padding: 10px 24px;
  background: var(--text-primary);
  color: var(--bg-primary);
  font-size: 14px;
  font-weight: 500;
  border-radius: 10px;
  z-index: 9999;
  pointer-events: none;
}

.toast-fade-enter-active,
.toast-fade-leave-active {
  transition: all 0.2s ease;
}

.toast-fade-enter-from,
.toast-fade-leave-to {
  opacity: 0;
}
</style>
