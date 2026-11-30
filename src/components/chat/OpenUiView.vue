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
import { normalizeOpenUiContent, validateOpenUiContent } from '@/ai/openUiContent';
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

const normalizedContent = computed(() => normalizeOpenUiContent(props.content));

// 流式阶段内容天然不完整，跳过校验；结束后再判一次合法性。
const validation = computed(() => (props.streaming ? null : validateOpenUiContent(props.content)));
const fallback = computed(() => runtimeFailed.value || (validation.value && !validation.value.ok));

const renderedFallback = computed(() => {
  if (!fallback.value) return '';
  if (validation.value && !validation.value.ok) {
    console.warn('[OpenUI] output rejected, falling back to Markdown:', validation.value.reason, validation.value.errors || '');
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
