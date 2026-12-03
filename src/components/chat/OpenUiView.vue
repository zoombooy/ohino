<template>
  <div v-if="fallback" class="openui-fallback" data-openui-fallback="1">
    <div class="markdown-body" v-html="renderedFallback"></div>
    <!-- 疑似 OpenUI 但校验失败时，源码默认折叠，绝不让 root = Stack(...) 裸奔在对话里 -->
    <details v-if="collapseSource" class="openui-source-fold">
      <summary>查看原始内容</summary>
      <pre>{{ normalizedContent }}</pre>
    </details>
  </div>
  <div v-else class="openui-view">
    <Renderer
      :response="normalizedContent"
      :library="ohinoOpenUiLibrary"
      :is-streaming="!!streaming"
      :on-action="handleAction"
      :initial-state="uiState"
      :on-state-update="handleStateUpdate"
      :on-error="handleRenderErrors"
    />
  </div>
</template>

<script setup>
import { computed, onErrorCaptured, ref } from 'vue';
import { Renderer } from '@openuidev/vue-lang';
import { ohinoOpenUiLibrary } from '@/ai/openui-library';
import { looksLikeOpenUi, normalizeOpenUiContent, repairOpenUiContent } from '@/ai/openUiContent';
import { renderMarkdown } from '@/utils/markdown';

const props = defineProps({
  content: { type: String, default: '' },
  streaming: { type: Boolean, default: false }
});

const emit = defineEmits(['action']);

// Renderer 自身抛错（未知组件、异常 props 等）时兜底，绝不让半截 UI 或异常冒泡到会话。
const runtimeFailed = ref(false);
onErrorCaptured((error) => {
  runtimeFailed.value = true;
  console.warn('[OpenUI] render failed, falling back to Markdown:', error);
  return false;
});

// $state 写回后由 Renderer 重新计算 @Filter/@Sort 派生数据。这里只保留本地快照，
// 不改动消息持久化结构；历史消息重载后状态回到模型给的默认值，交互仍可用。
const uiState = ref({});
function handleStateUpdate(state) {
  uiState.value = state || {};
}

// 结构化解析错误只记日志：官方 Renderer 本身是宽容渲染，不因单个字段错误整块降级。
function handleRenderErrors(errors) {
  if (!errors?.length) return;
  console.warn('[OpenUI] parse errors:', errors.map(e => e.code || e.type || e.message).join(', '));
}

// 流式阶段内容天然不完整，跳过校验；结束后再判一次合法性，
// 并尝试救回「只差一个括号」这类可安全修复的输出。
const resolved = computed(() => (props.streaming
  ? { content: normalizeOpenUiContent(props.content), ok: true, repaired: false, reason: '' }
  : repairOpenUiContent(props.content)));

const normalizedContent = computed(() => stripPreambleForDisplay(resolved.value.content));

// 降级展示时把前缀+OpenUI 源码折叠：先剥离前缀，再把 remaining 源码放进 details。
function stripPreambleForDisplay(content) {
  return normalizeOpenUiContent(content);
}

const fallback = computed(() => runtimeFailed.value || !resolved.value.ok);
// 只有「疑似 OpenUI 且校验失败」才折叠源码；纯 Markdown 的正常回答保持原样展示。
const collapseSource = computed(() => !props.streaming && looksLikeOpenUi(resolved.value.content) && !resolved.value.ok);

const renderedFallback = computed(() => {
  if (!fallback.value) return '';
  if (!resolved.value.ok) {
    console.warn('[OpenUI] output rejected, falling back to Markdown:', resolved.value.reason);
  }
  if (collapseSource.value) {
    return '<p>这条回复包含的结构化内容格式有误，已按原文折叠，可展开查看。</p>';
  }
  return renderMarkdown(normalizedContent.value);
});

function handleAction(event) {
  const prompt = event?.params?.prompt || event?.humanFriendlyMessage || '';
  emit('action', { ...(event || {}), prompt });
}
</script>

<style scoped>
.openui-view {
  width: 100%;
  min-width: 0;
}

.openui-fallback {
  width: 100%;
  min-width: 0;
}

.openui-source-fold {
  margin-top: 8px;
  font-size: 12.5px;
  color: var(--text-tertiary);
}

.openui-source-fold summary {
  cursor: pointer;
  user-select: none;
}

.openui-source-fold pre {
  margin: 6px 0 0;
  padding: 10px;
  max-height: 240px;
  overflow: auto;
  white-space: pre-wrap;
  word-break: break-word;
  background: var(--bg-hover, rgba(0, 0, 0, 0.03));
  border-radius: 8px;
  font-size: 11.5px;
  line-height: 1.5;
}
</style>
