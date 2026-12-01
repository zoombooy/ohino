<template>
  <div v-if="fallback" class="openui-fallback" data-openui-fallback="1">
    <div class="markdown-body" v-html="renderedFallback"></div>
  </div>
  <div v-else class="openui-view">
    <Renderer
      :response="normalizedContent"
      :library="ohinoOpenUiLibrary"
      :is-streaming="!!streaming"
      :on-action="handleAction"
    />
  </div>
</template>

<script setup>
import { computed, onErrorCaptured, ref } from 'vue';
import { Renderer } from '@openuidev/vue-lang';
import { ohinoOpenUiLibrary } from '@/ai/openui-library';
import { normalizeOpenUiContent, repairOpenUiContent } from '@/ai/openUiContent';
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

// 流式阶段内容天然不完整，跳过校验；结束后再判一次合法性，
// 并尝试救回「只差一个括号」这类可安全修复的输出。
const resolved = computed(() => (props.streaming
  ? { content: normalizeOpenUiContent(props.content), ok: true, repaired: false, reason: '' }
  : repairOpenUiContent(props.content)));

const normalizedContent = computed(() => resolved.value.content);
const fallback = computed(() => runtimeFailed.value || !resolved.value.ok);

const renderedFallback = computed(() => {
  if (!fallback.value) return '';
  if (!resolved.value.ok) {
    console.warn('[OpenUI] output rejected, falling back to Markdown:', resolved.value.reason);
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
</style>
