<script setup>
import { computed } from 'vue'

/**
 * 左侧对话流：用户请求气泡 + AI 助手状态 + 阶段树 + AI 说明 + 底部输入框。
 * 纯展示组件；阶段/子项状态由父级按播放进度计算后传入。
 */
const props = defineProps({
  plan: { type: Object, required: true },
  activeStageId: { type: String, default: '' },
  done: { type: Boolean, default: false }
})
const emit = defineEmits(['focus-stage'])

const stages = computed(() => props.plan?.stages || [])
const activeStage = computed(() => stages.value.find((s) => s.id === props.activeStageId))

function elapsedText(ms) {
  if (!ms) return '0 秒'
  if (ms < 60000) return `${Math.round(ms / 1000)} 秒`
  return `${Math.floor(ms / 60000)} 分 ${Math.round((ms % 60000) / 1000)} 秒`
}

function statusIcon(status) {
  return status === 'done' ? '✓' : status === 'active' ? '◐' : '○'
}
</script>

<template>
  <aside class="exec-tree">
    <div class="tree-scroll">
      <!-- 用户请求 -->
      <div class="request-row">
        <div class="request-bubble">{{ plan.request }}</div>
      </div>

      <!-- AI 助手状态 -->
      <div class="ai-status">
        <span class="ai-avatar">✦</span>
        <span class="status-text">
          <template v-if="done">AI 助手 已完成营造</template>
          <template v-else>AI 助手 正在{{ plan.currentLabel }}</template>
        </span>
        <span class="elapsed">· {{ elapsedText(plan.elapsedMs) }}</span>
      </div>

      <!-- 阶段树 -->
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

      <!-- AI 当前说明 -->
      <div v-if="activeStage?.message" class="ai-message">
        <span class="message-text">{{ activeStage.message }}</span>
        <span v-if="!done" class="typing-caret" aria-hidden="true"></span>
      </div>

      <div v-if="done && plan.summary" class="summary-block">
        <p>{{ plan.summary }}</p>
      </div>
    </div>

    <!-- 底部输入栏 -->
    <div class="composer">
      <div class="composer-row">
        <input
          type="text"
          :placeholder="$t('construction.placeholder', '继续说要改什么，或者直接在画布上改…')"
        />
        <button class="send-btn" aria-label="发送">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 19V5m-6 6 6-6 6 6"/></svg>
        </button>
      </div>
      <div class="composer-meta">
        <span class="model-label">
          {{ $t('construction.model', '模型') }}
          <span class="model-name">deepseek-v4.1</span>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="m6 9 6 6 6-6"/></svg>
        </span>
      </div>
    </div>
  </aside>
</template>

<style scoped>
.exec-tree {
  width: 340px;
  flex-shrink: 0;
  height: 100%;
  display: flex;
  flex-direction: column;
  border-right: 1px solid var(--border-color, #e7e5e4);
  background: var(--bg-panel, #fff);
  box-sizing: border-box;
  min-width: 0;
}
:global([data-theme='dark']) .exec-tree { --bg-panel: #1f1f22; }

.tree-scroll { flex: 1; overflow-y: auto; padding: 14px 14px 18px; min-height: 0; }

.request-row { display: flex; }
.request-bubble {
  font-size: 12.5px;
  line-height: 1.6;
  color: var(--text-primary, #1c1917);
  background: var(--bubble-bg, #eff6ff);
  border: 1px solid var(--bubble-border, #dbeafe);
  border-radius: 2px 10px 10px 10px;
  padding: 9px 11px;
}
:global([data-theme='dark']) .request-bubble { --bubble-bg: #17263d; --bubble-border: #1e3a5f; }

.ai-status {
  display: flex;
  align-items: center;
  gap: 7px;
  margin: 16px 0 12px;
  font-size: 12px;
  color: var(--text-secondary, #57534e);
}
.ai-avatar {
  display: grid; place-items: center;
  width: 20px; height: 20px; flex-shrink: 0;
  border-radius: 50%;
  color: #fff; font-size: 10px;
  background: linear-gradient(135deg, #8b5cf6, #4f46e5);
  animation: avatar-breathe 1.6s ease-in-out infinite;
}
@keyframes avatar-breathe { 50% { box-shadow: 0 0 0 4px rgba(99,102,241,0.12); } }
.status-text { font-weight: 500; }
.elapsed { color: var(--text-tertiary, #a8a29e); font-weight: 400; }

.stage-list { display: flex; flex-direction: column; gap: 2px; }
.stage-item { border-radius: 7px; padding: 6px 7px; transition: background 0.15s; }
.stage-item.focused { background: var(--bg-hover, rgba(0,0,0,0.035)); }
.stage-head { display: flex; align-items: center; gap: 6px; cursor: pointer; }
.stage-icon { width: 14px; text-align: center; font-size: 12px; font-weight: 600; }
.status-done .stage-icon, .status-done .child-icon { color: #16a34a; }
.status-active .stage-icon, .status-active .child-icon { color: var(--accent, #2563eb); }
.status-pending .stage-icon, .status-pending .child-icon { color: var(--text-tertiary, #a8a29e); }
.stage-title { font-size: 12.5px; font-weight: 500; color: var(--text-primary, #1c1917); }
.status-pending .stage-title { color: var(--text-tertiary, #a8a29e); }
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
.child-chip { display: inline-flex; align-items: center; gap: 3px; font-size: 11px; color: var(--text-secondary, #57534e); }
.child-icon { font-size: 10px; }
.child-chip.status-pending { color: var(--text-tertiary, #a8a29e); }

.ai-message {
  margin: 12px 0 0 20px;
  font-size: 11.5px;
  line-height: 1.65;
  color: var(--text-secondary, #57534e);
}
.typing-caret {
  display: inline-block;
  width: 1.5px; height: 12px;
  margin-left: 2px;
  vertical-align: -2px;
  background: var(--accent, #2563eb);
  animation: caret 0.9s steps(1) infinite;
}
@keyframes caret { 50% { opacity: 0; } }

.summary-block {
  margin-top: 14px;
  padding: 9px 11px;
  border-radius: 7px;
  background: var(--bg-hover, rgba(0,0,0,0.035));
}
.summary-block p { margin: 0; font-size: 11.5px; line-height: 1.6; color: var(--text-secondary, #57534e); }

.composer {
  flex-shrink: 0;
  padding: 10px 14px 12px;
  border-top: 1px solid var(--border-color, #e7e5e4);
}
.composer-row {
  display: flex;
  align-items: center;
  gap: 6px;
  border: 1px solid var(--border-color, #e7e5e4);
  border-radius: 9px;
  padding: 5px 5px 5px 11px;
}
.composer-row:focus-within { border-color: var(--accent, #2563eb); }
.composer input {
  flex: 1; min-width: 0;
  border: none; outline: none;
  background: transparent;
  font-size: 12px;
  color: var(--text-primary, #1c1917);
}
.composer input::placeholder { color: var(--text-tertiary, #a8a29e); }
.send-btn {
  display: grid; place-items: center;
  width: 27px; height: 27px; flex-shrink: 0;
  border: none; border-radius: 50%;
  background: var(--accent, #2563eb);
  color: #fff;
  cursor: pointer;
}
.send-btn svg { width: 15px; height: 15px; }
.composer-meta { display: flex; margin-top: 6px; }
.model-label {
  display: inline-flex; align-items: center; gap: 4px;
  padding: 2px 8px;
  border: 1px solid var(--border-color, #e7e5e4);
  border-radius: 12px;
  font-size: 10.5px;
  color: var(--text-tertiary, #a8a29e);
}
.model-label svg { width: 11px; height: 11px; }
.model-name { color: var(--text-secondary, #57534e); }
</style>
