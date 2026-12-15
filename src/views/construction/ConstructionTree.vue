<script setup>
import { computed } from 'vue'

/**
 * 左侧执行计划树：渲染 plan.stages（阶段 + 状态 + 耗时 + 子项 + 查看），
 * 与画布联动：点阶段/查看高亮对应画布区域。纯展示组件。
 */
const props = defineProps({
  plan: { type: Object, required: true },
  activeStageId: { type: String, default: '' }
})
const emit = defineEmits(['focus-stage'])

const stages = computed(() => props.plan?.stages || [])

function elapsedText(ms) {
  if (!ms) return ''
  if (ms < 60000) return `${Math.round(ms / 1000)} 秒`
  return `${Math.floor(ms / 60000)} 分 ${Math.round((ms % 60000) / 1000)} 秒`
}

function statusIcon(status) {
  return status === 'done' ? '✓' : status === 'active' ? '◐' : '○'
}
</script>

<template>
  <aside class="exec-tree">
    <div class="request-bubble">{{ plan.request }}</div>

    <div class="running-line">
      <span class="pulse-dot"></span>
      <span v-if="plan.status !== 'done'">AI 助手 正在{{ plan.currentLabel }}</span>
      <span v-else>AI 助手 已完成</span>
      <span class="elapsed">· {{ elapsedText(plan.elapsedMs) }}</span>
    </div>

    <div class="stage-list">
      <div
        v-for="stage in stages"
        :key="stage.id"
        class="stage-item"
        :class="[`status-${stage.status}`, { focused: activeStageId === stage.id }]"
      >
        <div class="stage-head" @click="emit('focus-stage', stage.id)">
          <span class="stage-icon">{{ statusIcon(stage.status) }}</span>
          <span class="stage-title">{{ stage.title }}</span>
          <button v-if="stage.items.length" class="view-btn" @click.stop="emit('focus-stage', stage.id)">
            查看
          </button>
        </div>
        <div v-if="stage.detail" class="stage-detail-line">{{ stage.detail }}</div>
        <div v-if="stage.items.length" class="stage-children">
          <span
            v-for="item in stage.items"
            :key="item.id"
            class="child-chip"
            :class="`status-${item.status}`"
          >
            <span class="child-icon">{{ statusIcon(item.status) }}</span>{{ item.label }}
          </span>
        </div>
      </div>
    </div>

    <div v-if="plan.summary" class="summary-block">
      <p>{{ plan.summary }}</p>
    </div>
  </aside>
</template>

<style scoped>
.exec-tree {
  width: 300px;
  flex-shrink: 0;
  height: 100%;
  overflow-y: auto;
  padding: 16px 14px 20px;
  border-right: 1px solid var(--border-color, #e7e5e4);
  background: var(--bg-panel, #fff);
  box-sizing: border-box;
}
:global([data-theme='dark']) .exec-tree { --bg-panel: #1f1f22; }

.request-bubble {
  font-size: 12.5px;
  line-height: 1.55;
  color: var(--text-primary, #1c1917);
  background: var(--bubble-bg, #eff6ff);
  border: 1px solid var(--bubble-border, #dbeafe);
  border-radius: 8px;
  padding: 9px 11px;
}
:global([data-theme='dark']) .request-bubble { --bubble-bg: #17263d; --bubble-border: #1e3a5f; }

.running-line {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 14px 0 12px;
  font-size: 12px;
  font-weight: 500;
  color: var(--text-secondary, #57534e);
}
.pulse-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--accent, #2563eb);
  animation: breathe 1.4s ease-in-out infinite;
}
@keyframes breathe { 50% { opacity: 0.35; transform: scale(0.8); } }
.elapsed { color: var(--text-tertiary, #a8a29e); font-weight: 400; }

.stage-list { display: flex; flex-direction: column; gap: 3px; }
.stage-item {
  border-radius: 7px;
  padding: 6px 7px;
  transition: background 0.15s;
}
.stage-item.focused { background: var(--bg-hover, rgba(0,0,0,0.035)); }
.stage-head {
  display: flex;
  align-items: center;
  gap: 6px;
  cursor: pointer;
}
.stage-icon {
  width: 14px;
  text-align: center;
  font-size: 12px;
  font-weight: 600;
}
.status-done .stage-icon, .status-done .child-icon { color: #16a34a; }
.status-active .stage-icon, .status-active .child-icon { color: var(--accent, #2563eb); }
.status-pending .stage-icon, .status-pending .child-icon { color: var(--text-tertiary, #a8a29e); }
.stage-title { font-size: 12.5px; font-weight: 500; color: var(--text-primary, #1c1917); }
.stage-detail-line {
  margin: 2px 0 0 20px;
  font-size: 10.5px;
  color: var(--text-tertiary, #a8a29e);
  line-height: 1.4;
}
.view-btn {
  margin-left: auto;
  border: none;
  background: transparent;
  color: var(--accent, #2563eb);
  font-size: 11px;
  cursor: pointer;
  padding: 1px 3px;
}
.view-btn:hover { text-decoration: underline; }

.stage-children {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 8px;
  margin: 6px 0 2px 20px;
}
.child-chip {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  font-size: 11px;
  color: var(--text-secondary, #57534e);
}
.child-icon { font-size: 10px; }
.child-chip.status-pending { color: var(--text-tertiary, #a8a29e); }

.summary-block {
  margin-top: 16px;
  padding: 9px 11px;
  border-top: 1px solid var(--border-color, #e7e5e4);
}
.summary-block p {
  margin: 0;
  font-size: 11.5px;
  line-height: 1.6;
  color: var(--text-secondary, #57534e);
}
</style>
