<template>
  <div v-if="suggestions && suggestions.length" class="follow-up-suggestions">
    <button
      v-for="(item, index) in suggestions"
      :key="index"
      class="follow-up-chip"
      :class="{ 'is-primary': index === 0 }"
      type="button"
      :title="item"
      @click="$emit('select', item)"
    >
      <svg v-if="index === 0" class="chip-icon" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path d="M8 1.5l1.2 3.9L13 6.6l-3.8 1.2L8 11.7 6.8 7.8 3 6.6l3.8-1.2L8 1.5z" fill="currentColor" />
        <path d="M12.8 10.5l.5 1.6 1.6.5-1.6.5-.5 1.6-.5-1.6-1.6-.5 1.6-.5.5-1.6z" fill="currentColor" opacity="0.7" />
      </svg>
      <span class="chip-text">{{ item }}</span>
    </button>
  </div>
</template>

<script setup>
defineProps({
  suggestions: {
    type: Array,
    default: () => []
  }
})
defineEmits(['select'])
</script>

<style scoped>
.follow-up-suggestions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: -10px;
  margin-bottom: 4px;
  padding-left: 42px;
}

.follow-up-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  max-width: 100%;
  padding: 7px 12px;
  border: 1px solid var(--border-color);
  border-radius: 14px;
  background: var(--bg-primary);
  color: var(--text-secondary);
  font-size: 12px;
  line-height: 1.4;
  cursor: pointer;
  transition: background 0.15s ease, border-color 0.15s ease, color 0.15s ease;
}

.follow-up-chip:hover {
  background: var(--bg-hover);
  border-color: var(--accent-color);
  color: var(--text-primary);
}

.follow-up-chip.is-primary {
  background: var(--accent-bg);
  border-color: transparent;
  color: var(--accent-color);
}

.follow-up-chip.is-primary:hover {
  filter: brightness(0.97);
}

.chip-icon {
  width: 13px;
  height: 13px;
  flex: 0 0 auto;
}

.chip-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

@media (max-width: 720px) {
  .follow-up-suggestions {
    padding-left: 0;
  }
}
</style>
