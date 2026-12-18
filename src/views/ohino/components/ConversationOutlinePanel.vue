<template>
  <aside class="outline-panel" :aria-label="t('outline.title')">
    <div class="outline-head">
      <span class="outline-heading">{{ t('outline.title') }}</span>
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
      </div>

      <div class="outline-levels">
        <span class="level-label">H{{ level }}</span>
        <div class="level-dots">
          <button
            v-for="n in 3"
            :key="n"
            class="level-dot"
            :class="{ on: n <= level }"
            type="button"
            :title="`${t('outline.level')} ${n}`"
            @click="level = n"
          ></button>
        </div>
        <span class="outline-count">{{ t('outline.turns', { n: count }) }}</span>
      </div>

      <div class="outline-list">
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
              :class="{ active: activeId === child.id }"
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

    <div v-else-if="activeTab === 'chats'" class="outline-placeholder">
      <p>{{ t('outline.chatsHint') }}</p>
    </div>
    <div v-else class="outline-placeholder">
      <p>{{ t('outline.promptsHint') }}</p>
    </div>
  </aside>
</template>

<script setup>
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';

const props = defineProps({
  nodes: { type: Array, default: () => [] },
  activeId: { type: String, default: '' },
  count: { type: Number, default: 0 },
  isStarred: { type: Function, default: () => false }
});

defineEmits(['close', 'navigate', 'star', 'locate', 'export', 'top', 'bottom', 'anchor']);

const { t } = useI18n();
const tabs = [
  { key: 'outline', labelKey: 'Outline' },
  { key: 'chats', labelKey: 'Chats' },
  { key: 'prompts', labelKey: 'Prompts' }
];
const activeTab = ref('outline');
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
  font-weight: 500;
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

.outline-levels {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 2px 14px 10px;
  flex-shrink: 0;
}
.level-label {
  font-size: 11px;
  color: var(--text-secondary);
  font-weight: 500;
}
.level-dots { display: flex; align-items: center; gap: 5px; }
.level-dot {
  width: 9px;
  height: 9px;
  padding: 0;
  border: 1px solid var(--border-color);
  border-radius: 50%;
  background: transparent;
  cursor: pointer;
}
.level-dot.on { background: var(--accent, #2563eb); border-color: var(--accent, #2563eb); }
.outline-count { margin-left: auto; font-size: 11px; color: var(--text-tertiary); }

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
  min-height: 32px;
  border-radius: 6px;
}
.outline-row:hover { background: var(--bg-hover); }
.outline-row.active { background: color-mix(in srgb, var(--accent, #2563eb) 10%, transparent); }
.outline-row.turn.active { box-shadow: inset 2px 0 0 var(--accent, #2563eb); }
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
  align-items: center;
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
.outline-row.turn.active .row-main, .outline-row.child.active .row-main { color: var(--text-primary); }
.row-index { font-size: 10px; color: var(--text-tertiary); flex: 0 0 auto; }
.row-text {
  font-size: 12.5px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.outline-row.turn .row-text { font-weight: 500; }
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
.child-bar { width: 2px; height: 14px; flex: 0 0 2px; background: var(--border-color); border-radius: 2px; }
.outline-row.child.active .child-bar { background: var(--accent, #2563eb); }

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
</style>
