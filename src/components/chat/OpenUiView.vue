<template>
  <div class="openui-view">
    <Renderer
      :response="content"
      :library="ohinoOpenUiLibrary"
      :is-streaming="!!streaming"
      :on-action="handleAction"
    />
  </div>
</template>

<script setup>
import { Renderer } from '@openuidev/vue-lang';
import { ohinoOpenUiLibrary } from '@/ai/openui-library';

const props = defineProps({
  content: { type: String, default: '' },
  streaming: { type: Boolean, default: false }
});

const emit = defineEmits(['action']);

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
</style>
