<template>
  <div class="empty-folder">
    <component
      :is="variant === 'search' ? Search : FolderOpen"
      :size="48"
      :stroke-width="1.2"
      class="empty-icon"
      aria-hidden="true"
    />
    <p class="empty-title">{{ message }}</p>
    <p v-if="hint" class="empty-hint">{{ hint }}</p>
  </div>
</template>

<script setup>
import { Search, FolderOpen } from 'lucide-vue-next'

defineProps({
  /**
   * 空状态类型：
   * - 'search' 搜索无结果（放大镜图标）
   * - 'empty'  文件夹为空（文件夹图标）
   * 图标与全站统一为 lucide 线性体系。
   */
  variant: {
    type: String,
    default: 'empty',
    validator: v => ['search', 'empty'].includes(v)
  },
  message: {
    type: String,
    default: '此文件夹为空'
  },
  hint: {
    type: String,
    default: ''
  }
});
</script>

<style scoped lang="scss">
.empty-folder {
  grid-column: 1 / -1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 60px 20px;
  color: var(--text-secondary);
  user-select: none;

  .empty-icon {
    margin-bottom: var(--sp-3);
    color: var(--border-strong);
    opacity: 0.75;
  }

  .empty-title {
    margin: 0;
    font-size: var(--fs-md);
    font-weight: var(--fw-medium);
  }

  .empty-hint {
    margin: 6px 0 0;
    font-size: var(--fs-sm);
    color: var(--text-tertiary);
    text-align: center;
    line-height: 1.6;
  }
}
</style>
