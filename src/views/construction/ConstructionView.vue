<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  sampleBlueprint,
  validateBlueprint
} from './blueprint.js'
import ConstructionCanvas from './ConstructionCanvas.vue'
import ConstructionTree from './ConstructionTree.vue'

const { t } = useI18n()

/**
 * 营造：AI 把一份声明式蓝图在画布上逐步施工出来。
 * 左侧对话流讲述进度，右侧画布在 数据模型 / 页面 / 审批流程 / 预览 间切换，
 * 每个阶段把该视图的真实组件逐个画出来。接真实 Agent 时，把蓝图换成 Agent 产出的 JSON 即可。
 */

const blueprint = ref(sampleBlueprint())
const validation = validateBlueprint(blueprint.value)
const ops = computed(() => blueprint.value.surface.ops)
const views = computed(() => blueprint.value.views || [])
const stages = computed(() => blueprint.value.plan.stages)

// 阶段顺序与对应视图，用于"播放到某阶段时画布自动切到该视图"
const STAGE_VIEW = {
  understand: 'data',
  data: 'data',
  page: 'page',
  approve: 'approve',
  verify: 'approve'
}

// 时间线：每个 op 一步；阶段切换时插入一个停顿步（只切视图/状态，不画组件）
const timeline = ref([])
const stepIndex = ref(-1)
const running = ref(false)
const activeViewId = ref('data')
const manualView = ref(false)
const elapsedMs = ref(0)

const activeStageId = computed(() => timeline.value[stepIndex.value]?.stageId || '')
const done = computed(() => !running.value && stepIndex.value >= timeline.value.length - 1 && stepIndex.value >= 0)

// 当前视口内可见的 op：时间线走到第 i 步，就把 timeline[0..i] 里提到的 op 全画出来
const visibleOps = computed(() => {
  const ids = new Set()
  for (let i = 0; i <= stepIndex.value; i++) {
    const id = timeline.value[i]?.opId
    if (id) ids.add(id)
  }
  return ops.value.filter((op) => ids.has(op.id))
})

// 当前正在施工的 op（用于光标气泡动作标签）
const activeOpId = computed(() => timeline.value[stepIndex.value]?.opId || '')
const activeOp = computed(() => ops.value.find((op) => op.id === activeOpId.value) || null)

const displayPlan = computed(() => {
  const stageIds = stages.value.map((s) => s.id)
  const activeIdx = stageIds.indexOf(activeStageId.value)
  const revealedByStage = {}
  visibleOps.value.forEach((op) => {
    revealedByStage[op.stageId] = (revealedByStage[op.stageId] || 0) + 1
  })

  const resultStages = stages.value.map((stage, idx) => {
    let status = 'pending'
    if (done.value) status = 'done'
    else if (idx < activeIdx) status = 'done'
    else if (idx === activeIdx) status = 'active'

    const totalOps = ops.value.filter((op) => op.stageId === stage.id).length
    const revealed = revealedByStage[stage.id] || 0
    const ratio = totalOps ? revealed / totalOps : 1
    const cut = Math.max(0, Math.min(stage.items.length, Math.round(stage.items.length * ratio)))
    const items = stage.items.map((item, i) => ({
      ...item,
      status: status === 'pending' ? 'pending' : status === 'done' ? 'done' : i < cut ? 'done' : 'pending'
    }))

    return { ...stage, status, items }
  })

  return {
    ...blueprint.value.plan,
    status: done.value ? 'done' : 'active',
    currentLabel: labelForStage(activeStageId.value),
    elapsedMs: elapsedMs.value,
    stages: resultStages
  }
})

function labelForStage(id) {
  return {
    understand: '理解需求',
    data: '画数据模型',
    page: '画页面',
    approve: '画审批流程',
    verify: '校验方案'
  }[id] || ''
}

function buildTimeline() {
  const list = [{ stageId: 'understand', viewId: 'data', opId: null }]
  for (const stage of stages.value) {
    if (stage.id === 'understand' || stage.id === 'verify') continue
    const stageOps = ops.value.filter((op) => op.stageId === stage.id)
    stageOps.forEach((op, i) => {
      // 每个视图的第一个 op 前插入切换步，让画布先切视图再逐个施工
      if (i === 0) list.push({ stageId: stage.id, viewId: op.viewId, opId: null })
      list.push({ stageId: stage.id, viewId: op.viewId, opId: op.id })
    })
  }
  list.push({ stageId: 'verify', viewId: 'approve', opId: null })
  return list
}

let playTimer = null
let tickTimer = null

function stopPlay() {
  if (playTimer) clearTimeout(playTimer)
  if (tickTimer) clearInterval(tickTimer)
  playTimer = null
  tickTimer = null
}

function step() {
  if (stepIndex.value >= timeline.value.length - 1) {
    running.value = false
    blueprint.value.plan.status = 'done'
    return
  }
  stepIndex.value += 1
  const stepData = timeline.value[stepIndex.value]
  if (!manualView.value) activeViewId.value = stepData.viewId
  playTimer = setTimeout(step, stepData.opId ? 560 : 760)
}

function startPlay() {
  stopPlay()
  blueprint.value = sampleBlueprint()
  timeline.value = buildTimeline()
  stepIndex.value = -1
  elapsedMs.value = 0
  activeViewId.value = 'data'
  manualView.value = false
  running.value = true
  tickTimer = setInterval(() => { elapsedMs.value += 1000 }, 1000)
  playTimer = setTimeout(step, 420)
}

function replay() {
  startPlay()
}

function focusStage(stageId) {
  const idx = timeline.value.findIndex((s) => s.stageId === stageId)
  if (idx < 0) return
  stopPlay()
  stepIndex.value = idx
  running.value = false
  activeViewId.value = STAGE_VIEW[stageId] || activeViewId.value
  manualView.value = true
}

function changeView(viewId) {
  manualView.value = true
  activeViewId.value = viewId
}

function elapsedText(ms) {
  if (!ms) return '0 秒'
  if (ms < 60000) return `${Math.round(ms / 1000)} 秒`
  return `${Math.floor(ms / 60000)} 分 ${Math.round((ms % 60000) / 1000)} 秒`
}

onMounted(startPlay)
onBeforeUnmount(stopPlay)
</script>

<template>
  <div class="construction-page">
    <header class="construction-header">
      <div class="header-left">
        <span class="header-title">{{ t('construction.title', '营造') }}</span>
        <span class="header-tag">{{ t('construction.prototype', '原型') }}</span>
      </div>
      <div class="header-right">
        <button class="header-btn" @click="replay">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M3 12a9 9 0 1 0 3-6.7L3 8m0-5v5h5"/></svg>
          {{ t('construction.replay', '重播搭建') }}
        </button>
      </div>
    </header>

    <div v-if="!validation.ok" class="validation-error">
      {{ t('construction.invalidBlueprint', '蓝图校验失败') }}: {{ validation.errors.join('; ') }}
    </div>

    <div class="construction-body">
      <ConstructionTree
        :plan="displayPlan"
        :active-stage-id="activeStageId"
        :done="done"
        @focus-stage="focusStage"
      />

      <div class="workspace">
        <!-- 视图切换条 -->
        <div class="view-bar">
          <div class="view-tabs">
            <button
              v-for="view in views"
              :key="view.id"
              class="view-tab"
              :class="{ active: activeViewId === view.id }"
              @click="changeView(view.id)"
            >
              {{ view.title }}
              <span v-if="view.count" class="view-count">{{ view.count }}</span>
              <span v-if="activeViewId === view.id && running" class="tab-spin" aria-hidden="true"></span>
            </button>
          </div>
          <div class="view-actions">
            <button class="icon-btn" title="适应画布" aria-label="适应画布" @click="activeViewId = 'data'">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5m11-5v5h-5"/></svg>
            </button>
            <button class="build-btn">{{ t('construction.build', '构建应用') }}</button>
          </div>
        </div>

        <ConstructionCanvas
          :ops="visibleOps"
          :active-view-id="activeViewId"
          :active-op="activeOp"
          :running="running"
          :done="done"
          @change-view="changeView"
          @replay="replay"
        />

        <!-- 完成提示条 -->
        <transition name="finish">
          <div v-if="done" class="finish-bar">
            <span class="finish-avatar">✦</span>
            <div class="finish-text">
              <strong>AI 助手 画完了</strong>
              <span class="finish-checks">
                <span v-for="stage in displayPlan.stages" :key="stage.id">✓ {{ stage.title }}</span>
              </span>
            </div>
            <button class="finish-link" @click="replay">{{ t('construction.replay', '重播') }}</button>
          </div>
        </transition>
      </div>
    </div>
  </div>
</template>

<style scoped>
.construction-page {
  display: flex;
  flex-direction: column;
  height: 100%;
  background: var(--bg-primary, #fff);
  color: var(--text-primary, #1c1917);
}
:global([data-theme='dark']) .construction-page { --bg-primary: #18181b; }

.construction-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  height: 46px;
  flex-shrink: 0;
  padding: 0 16px;
  border-bottom: 1px solid var(--border-color, #e7e5e4);
}
.header-left { display: flex; align-items: center; gap: 8px; }
.header-title { font-size: 13px; font-weight: 600; }
.header-tag {
  font-size: 10px;
  padding: 1px 6px;
  border-radius: 4px;
  color: var(--accent, #2563eb);
  background: color-mix(in srgb, var(--accent, #2563eb) 12%, transparent);
}
.header-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 5px 10px;
  border: 1px solid var(--border-color, #e7e5e4);
  border-radius: 6px;
  background: transparent;
  color: var(--text-secondary, #57534e);
  font-size: 12px;
  cursor: pointer;
}
.header-btn:hover { background: var(--bg-hover, rgba(0,0,0,0.04)); }
.header-btn svg { width: 14px; height: 14px; }

.validation-error {
  padding: 8px 16px;
  font-size: 12px;
  color: #b91c1c;
  background: #fef2f2;
}

.construction-body { flex: 1; display: flex; min-height: 0; }

.workspace {
  position: relative;
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  background: var(--bg-canvas, #fafaf9);
}
:global([data-theme='dark']) .workspace { --bg-canvas: #1a1a1c; }

.view-bar {
  height: 46px;
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 14px;
  gap: 10px;
  border-bottom: 1px solid var(--border-color, #e7e5e4);
  background: var(--bg-panel, #fff);
}
:global([data-theme='dark']) .view-bar { --bg-panel: #1f1f22; }
.view-tabs { display: flex; align-items: center; gap: 2px; min-width: 0; overflow-x: auto; }
.view-tab {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 6px 10px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--text-secondary, #57534e);
  font-size: 12.5px;
  white-space: nowrap;
  cursor: pointer;
}
.view-tab:hover { background: var(--bg-hover, rgba(0,0,0,0.04)); }
.view-tab.active {
  color: var(--accent, #2563eb);
  background: color-mix(in srgb, var(--accent, #2563eb) 10%, transparent);
  font-weight: 600;
}
.view-count { font-size: 10px; opacity: 0.7; }
.tab-spin {
  width: 8px; height: 8px; border-radius: 50%;
  border: 1.5px solid currentColor; border-top-color: transparent;
  animation: spin 0.8s linear infinite;
}
@keyframes spin { to { transform: rotate(360deg); } }
.view-actions { display: flex; align-items: center; gap: 8px; flex-shrink: 0; }
.icon-btn {
  display: grid; place-items: center;
  width: 28px; height: 28px;
  border: 1px solid var(--border-color, #e7e5e4);
  border-radius: 6px;
  background: transparent;
  color: var(--text-secondary, #57534e);
  cursor: pointer;
}
.icon-btn svg { width: 15px; height: 15px; }
.build-btn {
  padding: 6px 12px;
  border: none;
  border-radius: 6px;
  background: var(--accent, #2563eb);
  color: #fff;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
}
.build-btn:hover { filter: brightness(1.06); }

.finish-bar {
  position: absolute;
  left: 50%;
  bottom: 16px;
  transform: translateX(-50%);
  z-index: 12;
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 360px;
  padding: 9px 12px;
  border: 1px solid var(--border-color, #e7e5e4);
  border-radius: 10px;
  background: var(--bg-elevated, #fff);
  box-shadow: 0 8px 24px rgba(0,0,0,0.08);
}
.finish-avatar {
  display: grid; place-items: center;
  width: 24px; height: 24px; border-radius: 50%;
  color: #fff; font-size: 12px;
  background: linear-gradient(135deg, #8b5cf6, #4f46e5);
}
.finish-text { display: flex; flex-direction: column; gap: 3px; font-size: 12px; }
.finish-text strong { font-weight: 600; }
.finish-checks { display: flex; flex-wrap: wrap; gap: 8px; color: #16a34a; font-size: 10.5px; }
.finish-link {
  margin-left: auto;
  border: none; background: transparent;
  color: var(--accent, #2563eb); font-size: 11.5px; cursor: pointer;
}
.finish-enter-active, .finish-leave-active { transition: opacity 0.25s, transform 0.25s; }
.finish-enter-from, .finish-leave-to { opacity: 0; transform: translate(-50%, 10px); }
</style>
