<template>
  <span
    class="dot-grid-loader"
    :class="`is-${variant}`"
    :style="{ '--dot-grid-count': grid }"
    aria-hidden="true"
  >
    <i
      v-for="(delay, index) in delays"
      :key="index"
      class="dot-grid-loader__dot"
      :style="{ animationDelay: delay }"
    ></i>
  </span>
</template>

<script setup>
import { computed } from 'vue'

/**
 * 克制的点阵加载：两个对角焦点同时向外脉冲，在中心交汇后循环。
 * 纯 CSS 动画，不使用 JS 定时器；颜色走设计令牌，亮暗主题自动适配。
 */
const props = defineProps({
  // inline：对话框行内小尺寸；stage：演示页居中大尺寸
  variant: { type: String, default: 'inline' }
})

const grid = computed(() => (props.variant === 'stage' ? 8 : 6))

const delays = computed(() => {
  const n = grid.value
  const step = props.variant === 'stage' ? 0.12 : 0.09
  const result = []
  for (let row = 0; row < n; row++) {
    for (let col = 0; col < n; col++) {
      // 到左上 / 右下两个对角焦点的曼哈顿距离，取较小值
      const distance = Math.min(row + col, (n - 1 - row) + (n - 1 - col))
      result.push(`${(distance * step).toFixed(2)}s`)
    }
  }
  return result
})
</script>

<style scoped>
.dot-grid-loader {
  display: inline-grid;
  grid-template-columns: repeat(var(--dot-grid-count), var(--dot-grid-dot));
  gap: var(--dot-grid-gap);
  color: var(--text-tertiary);
  line-height: 0;
  flex-shrink: 0;
}

.dot-grid-loader.is-inline {
  --dot-grid-dot: 2px;
  --dot-grid-gap: 2px;
}

.dot-grid-loader.is-stage {
  --dot-grid-dot: 3px;
  --dot-grid-gap: 4px;
}

.dot-grid-loader__dot {
  display: block;
  width: var(--dot-grid-dot);
  height: var(--dot-grid-dot);
  border-radius: var(--radius-pill, 999px);
  background: currentColor;
  opacity: 0.22;
  animation: dot-grid-pulse 1.6s ease-in-out infinite;
}

@keyframes dot-grid-pulse {
  0%, 100% { opacity: 0.22; transform: scale(0.82); }
  45% { opacity: 1; transform: scale(1); }
}

/* 全局 reduce 规则会把动画压成 0.01ms，这里给出明确的静态终态 */
@media (prefers-reduced-motion: reduce) {
  .dot-grid-loader__dot {
    animation: none !important;
    opacity: 0.6;
    transform: none;
  }
}
</style>
