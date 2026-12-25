<template>
  <aside class="outline-panel" :aria-label="t('outline.title')">
    <div class="outline-head">
      <span class="outline-heading">{{ t('outline.title') }}</span>
      <span class="outline-count">{{ t('outline.turns', { n: count }) }}</span>
      <button class="icon-btn" type="button" :title="t('outline.collapse')" @click="$emit('close')">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <rect x="3" y="4" width="18" height="16" rx="2"></rect>
          <line x1="15" y1="4" x2="15" y2="20"></line>
        </svg>
      </button>
    </div>

    <div class="outline-tabs">
      <button
        v-for="tab in tabs"
        :key="tab.key"
        class="outline-tab"
        :class="{ active: activeTab === tab.key }"
        type="button"
        @click="activeTab = tab.key"
      >
        {{ t(`outline.tab${tab.labelKey}`) }}
      </button>
    </div>
    <div class="outline-progress" :aria-label="t('outline.progress')">
      <span :style="{ width: `${Math.max(0, Math.min(100, progress))}%` }"></span>
    </div>

    <template v-if="activeTab === 'outline'">
      <div class="outline-toolbar">
        <button
          class="tool-btn"
          :class="{ on: starOnly }"
          type="button"
          :title="t('outline.starOnly')"
          @click="starOnly = !starOnly"
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <polygon points="12 2 15.1 8.3 22 9.3 17 14.2 18.2 21 12 17.8 5.8 21 7 14.2 2 9.3 8.9 8.3"></polygon>
          </svg>
        </button>
        <button class="tool-btn" type="button" :title="t('outline.locate')" @click="$emit('locate')">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <circle cx="12" cy="12" r="8"></circle>
            <circle cx="12" cy="12" r="3"></circle>
            <line x1="12" y1="2" x2="12" y2="5"></line>
            <line x1="12" y1="19" x2="12" y2="22"></line>
            <line x1="2" y1="12" x2="5" y2="12"></line>
            <line x1="19" y1="12" x2="22" y2="12"></line>
          </svg>
        </button>
        <button class="tool-btn" type="button" :title="t('outline.export')" @click="$emit('export')">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path>
            <polyline points="7 10 12 15 17 10"></polyline>
            <line x1="12" y1="15" x2="12" y2="3"></line>
          </svg>
        </button>
        <label class="outline-search">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <circle cx="11" cy="11" r="6.5"></circle>
            <path d="m16 16 4 4"></path>
          </svg>
          <input v-model="keyword" type="search" :placeholder="t('outline.search')" />
        </label>
        <button
          class="level-chip"
          type="button"
          :title="t('outline.level')"
          @click="level = level >= 3 ? 1 : level + 1"
        >H{{ level }}</button>
      </div>

      <div class="outline-list" ref="outlineListRef">
        <div v-if="!visibleNodes.length" class="outline-empty">{{ t('outline.empty') }}</div>
        <template v-for="node in visibleNodes" :key="node.id">
          <div class="outline-row turn" :class="{ active: activeId === node.id }">
            <button
              v-if="node.children && node.children.length"
              class="row-fold"
              type="button"
              @click="toggleFold(node.id)"
            >
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" :class="{ open: !isFolded(node.id) }">
                <polyline points="9 18 15 12 9 6"></polyline>
              </svg>
            </button>
            <span v-else class="row-fold placeholder"></span>
            <button class="row-main" type="button" :title="node.fullLabel || node.label" @click="$emit('navigate', node)">
              <span class="row-index">{{ node.turnIndex >= 0 ? node.turnIndex + 1 : '·' }}</span>
              <span class="row-text">{{ node.label }}</span>
            </button>
            <button
              class="row-star"
              :class="{ on: isStarred(node.id) }"
              type="button"
              :title="t('outline.star')"
              @click="$emit('star', node.id)"
            >
              <svg width="14" height="14" viewBox="0 0 24 24" :fill="isStarred(node.id) ? 'currentColor' : 'none'" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
                <polygon points="12 2 15.1 8.3 22 9.3 17 14.2 18.2 21 12 17.8 5.8 21 7 14.2 2 9.3 8.9 8.3"></polygon>
              </svg>
            </button>
          </div>
          <template v-if="!isFolded(node.id)">
            <div
              v-for="child in visibleChildren(node)"
              :key="child.id"
              class="outline-row child"
              :class="[{ active: activeId === child.id }, `level-${child.level}`]"
              :style="{ paddingLeft: `${14 + (child.level - 2) * 14}px` }"
            >
              <span class="child-bar"></span>
              <button class="row-main" type="button" :title="child.label" @click="$emit('navigate', child)">
                <span class="row-text">{{ child.label }}</span>
              </button>
              <button
                class="row-star"
                :class="{ on: isStarred(child.id) }"
                type="button"
                :title="t('outline.star')"
                @click="$emit('star', child.id)"
              >
                <svg width="13" height="13" viewBox="0 0 24 24" :fill="isStarred(child.id) ? 'currentColor' : 'none'" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
                  <polygon points="12 2 15.1 8.3 22 9.3 17 14.2 18.2 21 12 17.8 5.8 21 7 14.2 2 9.3 8.9 8.3"></polygon>
                </svg>
              </button>
            </div>
          </template>
        </template>
      </div>

      <div class="outline-footer">
        <button class="footer-btn" type="button" @click="$emit('top')">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <line x1="12" y1="19" x2="12" y2="5"></line>
            <polyline points="5 12 12 5 19 12"></polyline>
          </svg>
          {{ t('outline.top') }}
        </button>
        <button class="footer-btn" type="button" @click="$emit('anchor')">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <circle cx="12" cy="5" r="3"></circle>
            <line x1="12" y1="8" x2="12" y2="21"></line>
            <path d="M8 12h8"></path>
          </svg>
          {{ t('outline.anchor') }}
        </button>
        <button class="footer-btn" type="button" @click="$emit('bottom')">
          {{ t('outline.bottom') }}
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <line x1="12" y1="5" x2="12" y2="19"></line>
            <polyline points="5 12 12 19 19 12"></polyline>
          </svg>
        </button>
      </div>
    </template>

    <!-- 对话归档：全局搜索 + 会话列表 -->
    <template v-else-if="activeTab === 'chats'">
      <div class="panel-toolbar">
        <label class="outline-search">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <circle cx="11" cy="11" r="6.5"></circle>
            <path d="m16 16 4 4"></path>
          </svg>
          <input v-model="chatKeyword" type="search" :placeholder="t('outline.searchChats')" />
        </label>
      </div>
      <div class="panel-hint">{{ t('outline.chatsHint') }}</div>
      <div class="panel-list">
        <div v-if="chatLoading" class="outline-empty">{{ t('outline.searching') }}</div>
        <div v-else-if="!chatResults.length" class="outline-empty">{{ chatKeyword ? t('outline.noChatsFound') : t('outline.noChats') }}</div>
        <button
          v-for="session in chatResults"
          :key="session.id"
          class="chat-item"
          :class="{ current: session.id === currentSessionId }"
          type="button"
          @click="$emit('openSession', session)"
        >
          <span class="chat-icon">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
              <path d="M21 11.5a8.4 8.4 0 0 1-9 8.4 9 9 0 0 1-4-.9L3 21l1.9-4.9A8.4 8.4 0 0 1 12 3a8.4 8.4 0 0 1 9 8.5z"></path>
            </svg>
          </span>
          <span class="chat-item-body">
            <span class="chat-item-title">{{ session.title }}</span>
            <span v-if="session.snippet" class="chat-item-snippet">{{ session.snippet }}</span>
            <span class="chat-item-time">{{ formatChatTime(session.updatedAt) }}</span>
          </span>
        </button>
      </div>
    </template>

    <!-- 提示词模板库 -->
    <template v-else>
      <div class="panel-toolbar">
        <label class="outline-search">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <circle cx="11" cy="11" r="6.5"></circle>
            <path d="m16 16 4 4"></path>
          </svg>
          <input v-model="promptKeyword" type="search" :placeholder="t('outline.searchPrompts')" />
        </label>
      </div>
      <div class="prompt-cats">
        <button
          v-for="cat in promptCategories"
          :key="cat.key"
          class="prompt-cat"
          :class="{ on: promptCategory === cat.key }"
          type="button"
          @click="promptCategory = cat.key"
        >{{ t(`outline.${cat.labelKey}`) }}</button>
      </div>
      <div class="panel-list">
        <div v-if="!promptFiltered.length" class="outline-empty">{{ t('outline.noPrompts') }}</div>
        <div v-for="item in promptFiltered" :key="item.id" class="prompt-item">
          <button class="prompt-item-main" type="button" :title="item.content" @click="$emit('usePrompt', item.content)">
            <span class="prompt-item-name">{{ item.name }}</span>
            <span class="prompt-item-preview">{{ item.content.replace(/\s+/g, ' ').slice(0, 60) }}</span>
          </button>
          <button
            v-if="item.category === 'custom'"
            class="prompt-item-del"
            type="button"
            :title="t('outline.deletePrompt')"
            @click="removePrompt(item.id)"
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
              <polyline points="3 6 5 6 21 6"></polyline>
              <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path>
            </svg>
          </button>
        </div>
      </div>
      <div class="prompt-add">
        <button class="prompt-add-toggle" type="button" @click="showAddPrompt = !showAddPrompt">
          <span>{{ showAddPrompt ? '−' : '+' }}</span> {{ t('outline.addPrompt') }}
        </button>
        <div v-if="showAddPrompt" class="prompt-add-form">
          <input v-model="newPromptName" type="text" :placeholder="t('outline.promptName')" />
          <textarea v-model="newPromptContent" rows="3" :placeholder="t('outline.promptContent')"></textarea>
          <button type="button" :disabled="!newPromptName.trim() || !newPromptContent.trim()" @click="submitPrompt">{{ t('outline.savePrompt') }}</button>
        </div>
      </div>
    </template>
  </aside>
</template>

<script setup>
import { computed, nextTick, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { electronService } from '@/services/electron';
import { usePromptLibrary } from '@/views/ohino/composables/usePromptLibrary';

const props = defineProps({
  nodes: { type: Array, default: () => [] },
  activeId: { type: String, default: '' },
  count: { type: Number, default: 0 },
  progress: { type: Number, default: 0 },
  isStarred: { type: Function, default: () => false },
  currentSessionId: { type: String, default: '' }
});

const emit = defineEmits(['close', 'navigate', 'star', 'locate', 'export', 'top', 'bottom', 'anchor', 'openSession', 'usePrompt']);

const { t } = useI18n();
const activeTab = ref('outline');
const outlineListRef = ref(null);

// 正文滚动时同步把当前高亮的大纲项带入可视区，长会话不会「高亮了却看不见」。
watch(() => props.activeId, (id) => {
  if (!id || activeTab.value !== 'outline') return;
  nextTick(() => {
    const list = outlineListRef.value;
    const row = list?.querySelector('.outline-row.active');
    if (!list || !row) return;
    const listRect = list.getBoundingClientRect();
    const rowRect = row.getBoundingClientRect();
    if (rowRect.top >= listRect.top + 8 && rowRect.bottom <= listRect.bottom - 8) return;
    list.scrollTo({
      top: Math.max(0, list.scrollTop + rowRect.top - listRect.top - list.clientHeight / 3),
      behavior: 'smooth'
    });
  });
});

// ===== 对话归档 + 全局搜索（只读）=====
const chatKeyword = ref('');
const chatResults = ref([]);
const chatLoading = ref(false);
let chatTimer = null;

async function runChatSearch() {
  const kw = chatKeyword.value.trim();
  if (!kw) {
    // 无关键词：展示可打开的会话列表（当前会话之外按更新时间排）
    try {
      const sessions = await electronService.invoke('get_sessions');
      chatResults.value = (sessions || []).slice(0, 30).map((s) => ({ ...s, snippet: '' }));
    } catch {
      chatResults.value = [];
    }
    chatLoading.value = false;
    return;
  }
  chatLoading.value = true;
  try {
    chatResults.value = await electronService.invoke('search_sessions', { keyword: kw, limit: 40 });
  } catch {
    chatResults.value = [];
  } finally {
    chatLoading.value = false;
  }
}

watch(chatKeyword, () => {
  if (chatTimer) clearTimeout(chatTimer);
  chatTimer = setTimeout(runChatSearch, 220);
});

// 首次切到对话 Tab 时拉取会话列表。
watch(() => props.currentSessionId, () => { if (activeTab.value === 'chats') runChatSearch(); });

function formatChatTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  if (sameDay) return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return d.toLocaleDateString([], { month: 'numeric', day: 'numeric' });
}

// ===== 提示词模板库 =====
const promptLib = usePromptLibrary();
const promptKeyword = promptLib.keyword;
const promptCategory = promptLib.category;
const promptCategories = promptLib.categories;
const promptFiltered = promptLib.filtered;
const removePrompt = promptLib.removePrompt;
const showAddPrompt = ref(false);
const newPromptName = ref('');
const newPromptContent = ref('');

function submitPrompt() {
  if (promptLib.addPrompt(newPromptName.value, newPromptContent.value)) {
    newPromptName.value = '';
    newPromptContent.value = '';
    showAddPrompt.value = false;
    promptCategory.value = 'custom';
  }
}

// Tab 切换时按需加载
watch(activeTab, (tab) => {
  if (tab === 'chats') runChatSearch();
});
const tabs = [
  { key: 'outline', labelKey: 'Outline' },
  { key: 'chats', labelKey: 'Chats' },
  { key: 'prompts', labelKey: 'Prompts' }
];
const keyword = ref('');
const starOnly = ref(false);
const level = ref(3);
const folded = ref({});

function toggleFold(id) {
  folded.value = { ...folded.value, [id]: !folded.value[id] };
}
function isFolded(id) {
  return !!folded.value[id];
}

const visibleNodes = computed(() => {
  const kw = keyword.value.trim().toLowerCase();
  return props.nodes.filter((node) => {
    if (starOnly.value && !props.isStarred(node.id) && !(node.children || []).some((c) => props.isStarred(c.id))) return false;
    if (!kw) return true;
    if (node.label.toLowerCase().includes(kw)) return true;
    return (node.children || []).some((c) => c.label.toLowerCase().includes(kw));
  });
});

function visibleChildren(node) {
  const kw = keyword.value.trim().toLowerCase();
  const children = (node.children || []).filter((child) => child.level <= level.value + 1);
  if (!kw) return children;
  if (node.label.toLowerCase().includes(kw)) return children;
  return children.filter((child) => child.label.toLowerCase().includes(kw));
}
</script>

<style scoped>
.outline-panel {
  display: flex;
  flex-direction: column;
  width: 280px;
  flex: 0 0 280px;
  height: 100%;
  min-height: 0;
  background: var(--bg-secondary);
  border-left: 1px solid var(--border-color);
  overflow: hidden;
}

.outline-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12px 14px 8px;
  flex-shrink: 0;
}
.outline-heading {
  font-size: 14px;
  font-weight: 600;
  color: var(--text-primary);
}
.outline-head .outline-count {
  margin-left: auto;
  margin-right: 4px;
  font-size: 11px;
  color: var(--text-tertiary);
}
.icon-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border: none;
  background: transparent;
  color: var(--text-secondary);
  border-radius: 6px;
  cursor: pointer;
}
.icon-btn:hover { background: var(--bg-hover); color: var(--text-primary); }

.outline-tabs {
  display: flex;
  gap: 2px;
  padding: 0 12px 8px;
  border-bottom: 1px solid var(--border-color);
  flex-shrink: 0;
}
.outline-tab {
  flex: 1;
  padding: 7px 4px;
  border: none;
  border-bottom: 2px solid transparent;
  background: transparent;
  color: var(--text-secondary);
  font-size: 12.5px;
  cursor: pointer;
}
.outline-tab.active {
  color: var(--text-primary);
  border-bottom-color: var(--accent, #2563eb);
  font-weight: 600;
}
.outline-progress {
  height: 2px;
  background: transparent;
  flex-shrink: 0;
}
.outline-progress span {
  display: block;
  height: 100%;
  background: var(--accent, #2563eb);
  opacity: 0.7;
  transition: width 0.12s linear;
}

.outline-toolbar {
  display: flex;
  align-items: center;
  gap: 2px;
  padding: 8px 10px;
  flex-shrink: 0;
}
.tool-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border: none;
  background: transparent;
  color: var(--text-secondary);
  border-radius: 6px;
  cursor: pointer;
}
.tool-btn:hover, .tool-btn.on { background: var(--bg-hover); color: var(--accent, #2563eb); }
.outline-search {
  display: flex;
  align-items: center;
  gap: 5px;
  flex: 1;
  min-width: 0;
  margin-left: 4px;
  padding: 5px 8px;
  background: var(--bg-primary);
  border: 1px solid var(--border-color);
  border-radius: 7px;
  color: var(--text-tertiary);
}
.outline-search input {
  flex: 1;
  min-width: 0;
  border: none;
  outline: none;
  background: transparent;
  color: var(--text-primary);
  font-size: 12px;
}
.level-chip {
  flex: 0 0 auto;
  padding: 3px 6px;
  border: 1px solid var(--border-color);
  border-radius: 6px;
  background: var(--bg-primary);
  color: var(--text-secondary);
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
}
.level-chip:hover { border-color: var(--accent, #2563eb); color: var(--accent, #2563eb); }

.outline-list {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 0 8px 8px;
}
.outline-list::-webkit-scrollbar { width: 4px; }
.outline-list::-webkit-scrollbar-thumb { background: var(--border-color); border-radius: 4px; }
.outline-empty { padding: 20px 8px; text-align: center; color: var(--text-tertiary); font-size: 12px; }

.outline-row {
  display: flex;
  align-items: center;
  gap: 4px;
  min-height: 34px;
  padding: 2px 0;
  border-radius: 6px;
}
.outline-row.turn { margin-top: 4px; }
.outline-row:hover { background: var(--bg-hover); }
.outline-row.active { background: color-mix(in srgb, var(--accent, #2563eb) 10%, transparent); }
.outline-row.turn.active { box-shadow: inset 2px 0 0 var(--accent, #2563eb); }
.outline-row.child.active { box-shadow: inset 1px 0 0 color-mix(in srgb, var(--accent, #2563eb) 45%, transparent); }
.row-fold {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 24px;
  flex: 0 0 16px;
  border: none;
  background: transparent;
  color: var(--text-tertiary);
  cursor: pointer;
}
.row-fold svg { transition: transform 0.15s ease; }
.row-fold svg.open { transform: rotate(90deg); }
.row-fold.placeholder { cursor: default; }
.row-main {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  flex: 1;
  min-width: 0;
  padding: 5px 0;
  border: none;
  background: transparent;
  color: var(--text-secondary);
  text-align: left;
  cursor: pointer;
}
.row-index {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: 0 0 auto;
  min-width: 18px;
  height: 18px;
  margin-top: 1px;
  padding: 0 4px;
  border-radius: 5px;
  background: var(--bg-primary);
  color: var(--text-tertiary);
  font-size: 10px;
  font-weight: 600;
}
.outline-row.turn.active .row-index { background: var(--accent, #2563eb); color: #fff; }
.row-text {
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  font-size: 12.5px;
  line-height: 1.42;
}
.outline-row.turn .row-text { font-size: 13px; font-weight: 600; color: var(--text-primary); }
.outline-row.child.level-2 .row-text { font-size: 12.5px; font-weight: 500; color: var(--text-primary); }
.outline-row.child.level-3 .row-text { font-size: 11.5px; font-weight: 400; color: var(--text-secondary); }
.row-star {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 24px;
  flex: 0 0 22px;
  border: none;
  background: transparent;
  color: var(--text-tertiary);
  cursor: pointer;
  opacity: 0;
}
.outline-row:hover .row-star, .row-star.on { opacity: 1; }
.row-star.on { color: #e0a800; }
.child-bar { width: 2px; height: 16px; flex: 0 0 2px; background: var(--border-color); border-radius: 2px; margin-top: 4px; }
.outline-row.child.level-3 .child-bar { width: 1px; flex-basis: 1px; height: 11px; opacity: 0.7; }
.outline-row.child.active .child-bar { background: var(--accent, #2563eb); opacity: 1; }

.outline-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px 12px;
  border-top: 1px solid var(--border-color);
  flex-shrink: 0;
}
.footer-btn {
  display: flex;
  align-items: center;
  gap: 3px;
  padding: 4px 6px;
  border: none;
  background: transparent;
  color: var(--text-secondary);
  font-size: 11.5px;
  border-radius: 5px;
  cursor: pointer;
}
.footer-btn:hover { background: var(--bg-hover); color: var(--text-primary); }

.outline-placeholder { padding: 24px 18px; color: var(--text-tertiary); font-size: 12px; line-height: 1.7; }

/* ===== 对话归档 / 提示词库 共用 ===== */
.panel-toolbar { padding: 8px 10px 4px; flex-shrink: 0; }
.panel-toolbar .outline-search { width: 100%; }
.panel-hint { padding: 2px 14px 8px; font-size: 11px; color: var(--text-tertiary); line-height: 1.5; }
.panel-list { flex: 1; min-height: 0; overflow-y: auto; padding: 0 8px 8px; }
.panel-list::-webkit-scrollbar { width: 4px; }
.panel-list::-webkit-scrollbar-thumb { background: var(--border-color); border-radius: 4px; }

.chat-item {
  display: flex; align-items: flex-start; gap: 8px;
  width: 100%; padding: 8px; margin-bottom: 2px;
  border: none; border-radius: 7px; background: transparent;
  text-align: left; cursor: pointer;
}
.chat-item:hover { background: var(--bg-hover); }
.chat-item.current { background: color-mix(in srgb, var(--accent, #2563eb) 9%, transparent); }
.chat-icon { display: flex; align-items: center; justify-content: center; width: 24px; height: 24px; flex: 0 0 24px; border-radius: 6px; background: var(--bg-primary); color: var(--text-tertiary); }
.chat-item.current .chat-icon { color: var(--accent, #2563eb); }
.chat-item-body { display: flex; flex-direction: column; gap: 3px; min-width: 0; flex: 1; }
.chat-item-title { font-size: 12.5px; color: var(--text-primary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.chat-item-snippet { font-size: 11px; color: var(--text-secondary); line-height: 1.5; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.chat-item-time { font-size: 10.5px; color: var(--text-tertiary); }

.prompt-cats { display: flex; gap: 4px; padding: 2px 10px 8px; overflow-x: auto; flex-shrink: 0; }
.prompt-cats::-webkit-scrollbar { display: none; }
.prompt-cat { padding: 4px 9px; border: 1px solid var(--border-color); border-radius: 12px; background: transparent; color: var(--text-secondary); font-size: 11px; white-space: nowrap; cursor: pointer; }
.prompt-cat:hover { background: var(--bg-hover); }
.prompt-cat.on { background: var(--accent, #2563eb); border-color: var(--accent, #2563eb); color: #fff; }

.prompt-item { display: flex; align-items: center; gap: 2px; border-radius: 7px; margin-bottom: 2px; }
.prompt-item:hover { background: var(--bg-hover); }
.prompt-item-main { display: flex; flex-direction: column; gap: 2px; flex: 1; min-width: 0; padding: 7px 8px; border: none; background: transparent; text-align: left; cursor: pointer; }
.prompt-item-name { font-size: 12.5px; color: var(--text-primary); }
.prompt-item-preview { font-size: 11px; color: var(--text-tertiary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.prompt-item-del { display: flex; align-items: center; justify-content: center; width: 26px; height: 26px; flex: 0 0 26px; border: none; background: transparent; color: var(--text-tertiary); border-radius: 5px; cursor: pointer; opacity: 0; }
.prompt-item:hover .prompt-item-del { opacity: 1; }
.prompt-item-del:hover { color: #dc2626; background: rgba(220,38,38,0.08); }

.prompt-add { padding: 8px 10px 10px; border-top: 1px solid var(--border-color); flex-shrink: 0; }
.prompt-add-toggle { width: 100%; padding: 6px; border: 1px dashed var(--border-color); border-radius: 7px; background: transparent; color: var(--text-secondary); font-size: 11.5px; cursor: pointer; }
.prompt-add-toggle:hover { border-color: var(--accent, #2563eb); color: var(--accent, #2563eb); }
.prompt-add-form { display: flex; flex-direction: column; gap: 6px; margin-top: 8px; }
.prompt-add-form input, .prompt-add-form textarea { width: 100%; padding: 6px 8px; border: 1px solid var(--border-color); border-radius: 6px; background: var(--bg-primary); color: var(--text-primary); font-size: 12px; outline: none; resize: vertical; }
.prompt-add-form input:focus, .prompt-add-form textarea:focus { border-color: var(--accent, #2563eb); }
.prompt-add-form button { align-self: flex-end; padding: 5px 12px; border: none; border-radius: 6px; background: var(--accent, #2563eb); color: #fff; font-size: 11.5px; cursor: pointer; }
.prompt-add-form button:disabled { opacity: 0.45; cursor: not-allowed; }
</style>
