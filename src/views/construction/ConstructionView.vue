<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  validateBlueprint
} from './blueprint.js'
import { SCENARIOS, getScenario } from './scenarios.js'
import ConstructionCanvas from './ConstructionCanvas.vue'
import ConstructionTree from './ConstructionTree.vue'
import { useConstructionStream } from './useConstructionStream.js'
import { electronService } from '@/services/electron'

const { t } = useI18n()

/**
 * 营造：AI 把一份声明式蓝图在画布上逐步施工出来。
 * 两种驱动模式：
 *  - 回放（replay）：本地场景 build 出完整蓝图，定时器逐 op 回放（演示用）；
 *  - 实时（live）：订阅主进程 construction-* 事件，AI 工具边产出边推 op，画布实时生长。
 * 两种模式共用同一套画布渲染、左侧阶段叙事与组件目录。
 */

const scenarios = SCENARIOS
const scenarioId = ref('device')
const scenario = computed(() => getScenario(scenarioId.value))
const loading = ref(false)

// 空蓝图占位：异步加载期间不用访问 surface
const EMPTY_BLUEPRINT = { version: 2, surfaceId: '', plan: { request: '', stages: [] }, views: [], surface: { ops: [] } }
const blueprint = ref(EMPTY_BLUEPRINT)
const validation = computed(() => validateBlueprint(blueprint.value))
const ops = computed(() => blueprint.value.surface?.ops || [])
const views = computed(() => blueprint.value.views || [])
const stages = computed(() => blueprint.value.plan?.stages || [])

// 阶段 → 视图映射：优先读蓝图里 stage 自带的 viewId（场景自描述），
// 兜底用该阶段第一个 op 的 viewId。不再硬编码具体场景的 id。
function stageView(stage) {
  if (stage?.viewId) return stage.viewId
  const first = ops.value.find((op) => op.stageId === stage?.id)
  return first?.viewId || views.value[0]?.id || ''
}

/* ---------------- 实时施工模式（live） ---------------- */
// 由主进程 AI 工具的 construction-* 事件驱动：op 到达一条画一条，无需定时器。
const liveMode = ref(false)
const liveStarted = ref(false)
const liveDone = ref(false)
const liveRequest = ref('')
const liveLastSeq = ref(-1)
const liveActiveStage = ref('')

// 时间线：每个 op 一步；阶段切换时插入一个停顿步（只切视图/状态，不画组件）
const timeline = ref([])
const stepIndex = ref(-1)
const running = ref(false)
const activeViewId = ref('data')
const manualView = ref(false)
const elapsedMs = ref(0)

const activeStageId = computed(() => {
  if (liveMode.value) return liveActiveStage.value
  return timeline.value[stepIndex.value]?.stageId || ''
})
const done = computed(() => {
  if (liveMode.value) return liveDone.value && !liveStarted.value
  return !running.value && stepIndex.value >= timeline.value.length - 1 && stepIndex.value >= 0
})

// 当前视口内可见的 op：
//  - live：直接展示事件流累积的全部 op（到达即可见，画布自带揭示动画）；
//  - replay：时间线走到第 i 步，就把 timeline[0..i] 里提到的 op 全画出来。
const visibleOps = computed(() => {
  if (liveMode.value) return ops.value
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

// 阶段标签：优先用蓝图自带的 currentLabel；否则从当前阶段标题推导
function labelForStage(id) {
  if (blueprint.value.plan?.currentLabel && id) return blueprint.value.plan.currentLabel
  const stage = stages.value.find((s) => s.id === id)
  return stage ? `画${stage.title}` : ''
}

function buildTimeline() {
  const stagesValue = stages.value
  if (!stagesValue.length) return []
  const first = stagesValue[0]
  const last = stagesValue[stagesValue.length - 1]
  const list = [{ stageId: first.id, viewId: stageView(first), opId: null }]

  // 中间阶段按 op 逐个施工；首尾阶段（理解/校验）通常是纯叙事，不画组件。
  for (let s = 1; s < stagesValue.length - 1; s++) {
    const stage = stagesValue[s]
    const stageOps = ops.value.filter((op) => op.stageId === stage.id)
    if (!stageOps.length) {
      list.push({ stageId: stage.id, viewId: stageView(stage), opId: null })
      continue
    }
    stageOps.forEach((op, i) => {
      // 每个视图的第一个 op 前插入切换步，让画布先切视图再逐个施工
      if (i === 0) list.push({ stageId: stage.id, viewId: stageView(stage), opId: null })
      list.push({ stageId: stage.id, viewId: op.viewId || stageView(stage), opId: op.id })
    })
  }
  // 收尾校验阶段：若它自己的视图里有 op（如知识图谱的文档卡片），也要画出来
  const lastOps = ops.value.filter((op) => op.stageId === last.id)
  if (lastOps.length) {
    lastOps.forEach((op, i) => {
      if (i === 0) list.push({ stageId: last.id, viewId: stageView(last), opId: null })
      list.push({ stageId: last.id, viewId: op.viewId || stageView(last), opId: op.id })
    })
  }
  list.push({ stageId: last.id, viewId: stageView(last), opId: null })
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

/* ---------------- 实时施工：事件处理 ---------------- */

// 进入实时模式：停掉回放定时器，清空为一张空蓝图，等 AI 事件流
function enterLive() {
  stopPlay()
  liveMode.value = true
  liveStarted.value = false
  liveDone.value = false
  liveRequest.value = ''
  liveLastSeq.value = -1
  liveActiveStage.value = ''
  blueprint.value = { version: 2, surfaceId: '', plan: { request: '', stages: [] }, views: [], surface: { ops: [] } }
  activeViewId.value = ''
  manualView.value = false
  elapsedMs.value = 0
  loading.value = false
}

function handleBegin(payload) {
  if (!liveMode.value) return
  liveStarted.value = true
  liveDone.value = false
  liveRequest.value = payload.request || ''
  blueprint.value.plan = blueprint.value.plan || {}
  blueprint.value.plan.request = liveRequest.value
  blueprint.value.plan.stages = []
  if (Array.isArray(payload.views) && payload.views.length) {
    blueprint.value.views = payload.views
    if (!activeViewId.value) activeViewId.value = payload.views[0]?.id || ''
  }
}

function handleOp(payload) {
  if (!liveMode.value) return
  const item = payload.op || payload
  const seq = Number(payload.seq ?? -1)
  if (seq >= 0) {
    if (seq <= liveLastSeq.value) return  // 去重：序号不前进则忽略
    liveLastSeq.value = seq
  }

  // setPlan：一次性铺设阶段叙事（左侧树）
  if (item.op === 'setPlan' || item.type === 'setPlan') {
    const plan = item.plan || {}
    blueprint.value.plan = {
      ...blueprint.value.plan,
      ...plan,
      request: plan.request || liveRequest.value,
      status: 'active'
    }
    if (Array.isArray(item.views) && item.views.length) blueprint.value.views = item.views
    if (item.stageId) liveActiveStage.value = item.stageId
    return
  }

  // switchView：AI 指定画布切到某视图
  if (item.op === 'switchView' || item.type === 'switchView') {
    if (item.viewId && !manualView.value) activeViewId.value = item.viewId
    return
  }

  // addComponent（默认）：追加一个组件 op，画布随到达即时揭示
  if (!item.id) item.id = `live-op-${Date.now()}-${seq}`
  if (!blueprint.value.surface) blueprint.value.surface = { ops: [] }
  if (!Array.isArray(blueprint.value.surface.ops)) blueprint.value.surface.ops = []
  // 同 id 已存在则替换（幂等），否则追加
  const idx = blueprint.value.surface.ops.findIndex((o) => o.id === item.id)
  const cleanOp = { op: 'addComponent', ...item }
  if (idx >= 0) blueprint.value.surface.ops.splice(idx, 1, cleanOp)
  else blueprint.value.surface.ops.push(cleanOp)

  if (item.stageId) liveActiveStage.value = item.stageId
  if (item.viewId && !manualView.value) activeViewId.value = item.viewId
  if (!liveStarted.value) liveStarted.value = true
}

function handleDone(payload) {
  if (!liveMode.value) return
  liveDone.value = true
  liveStarted.value = false
  if (blueprint.value.plan) blueprint.value.plan.status = 'done'
  if (payload?.summary) blueprint.value.plan.summary = payload.summary
}

// 播放内置演示：让主进程推一段示例报表事件流，直观验证实时施工通道
async function runDemo() {
  if (!liveMode.value) enterLive()
  await electronService.invoke('construction-demo')
}

// 订阅主进程施工事件（组件卸载时自动退订）
useConstructionStream({
  onBegin: handleBegin,
  onOp: handleOp,
  onDone: handleDone
})

async function startPlay() {
  stopPlay()
  liveMode.value = false
  liveDone.value = false
  liveStarted.value = false
  loading.value = true
  // 场景 build 可能是异步的（知识图谱要拉真实数据），先放空蓝图
  blueprint.value = EMPTY_BLUEPRINT
  let built
  try {
    built = await scenario.value.build()
  } catch (_e) {
    built = EMPTY_BLUEPRINT
  }
  blueprint.value = built || EMPTY_BLUEPRINT
  timeline.value = buildTimeline()
  stepIndex.value = -1
  elapsedMs.value = 0
  activeViewId.value = views.value[0]?.id || ''
  manualView.value = false
  loading.value = false
  if (!timeline.value.length) return

  running.value = true
  tickTimer = setInterval(() => { elapsedMs.value += 1000 }, 1000)
  playTimer = setTimeout(step, 420)
}

function replay() {
  startPlay()
}

function selectScenario(id) {
  if (id === scenarioId.value) return
  scenarioId.value = id
  startPlay()
}

function focusStage(stageId) {
  const idx = timeline.value.findIndex((s) => s.stageId === stageId)
  if (idx < 0) return
  stopPlay()
  stepIndex.value = idx
  running.value = false
  activeViewId.value = timeline.value[idx]?.viewId || activeViewId.value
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
        <div class="scenario-switch" role="tablist" :aria-label="t('construction.scenario', '场景')">
          <button
            v-for="s in scenarios"
            :key="s.id"
            class="scenario-btn"
            :class="{ active: scenarioId === s.id }"
            :title="s.hint"
            role="tab"
            :aria-selected="scenarioId === s.id"
            @click="selectScenario(s.id)"
          >{{ s.name }}</button>
        </div>
        <button
          class="header-btn live-btn"
          :class="{ active: liveMode }"
          :title="t('construction.liveHint', '等待 AI 工具产出，画布实时施工')"
          @click="enterLive"
        >
          <span class="live-dot"></span>
          {{ liveMode ? t('construction.liveOn', '实时施工中') : t('construction.live', '实时施工') }}
        </button>
        <button class="header-btn" :disabled="loading || liveMode" @click="replay">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M3 12a9 9 0 1 0 3-6.7L3 8m0-5v5h5"/></svg>
          {{ t('construction.replay', '重播搭建') }}
        </button>
      </div>
    </header>

    <div v-if="loading" class="loading-bar">{{ t('construction.loading', '正在准备场景…') }}</div>
    <div v-else-if="liveMode && !liveStarted && !liveDone" class="live-waiting">
      <span class="live-dot"></span>
      {{ t('construction.waitingAI', '等待 AI 产出…在对话中让 AI 构建应用，成果会实时画在这里') }}
      <button class="demo-link" @click="runDemo">{{ t('construction.runDemo', '播放演示') }}</button>
    </div>
    <div v-else-if="!validation.ok" class="validation-error">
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
            <button class="icon-btn" title="适应画布" aria-label="适应画布" @click="activeViewId = views[0]?.id">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5m11-5v5h-5"/></svg>
            </button>
            <button class="build-btn">{{ t('construction.build', '构建应用') }}</button>
          </div>
        </div>

        <ConstructionCanvas
          :key="scenarioId"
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
.header-btn:disabled { opacity: 0.5; cursor: default; }
.header-btn svg { width: 14px; height: 14px; }

.scenario-switch {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 2px;
  border: 1px solid var(--border-color, #e7e5e4);
  border-radius: 7px;
  background: var(--bg-sunken, rgba(0,0,0,0.02));
}
.scenario-btn {
  padding: 4px 10px;
  border: none;
  border-radius: 5px;
  background: transparent;
  color: var(--text-secondary, #57534e);
  font-size: 11.5px;
  cursor: pointer;
  white-space: nowrap;
}
.scenario-btn:hover { color: var(--text-primary, #1c1917); }
.scenario-btn.active {
  color: var(--accent, #2563eb);
  background: var(--bg-panel, #fff);
  box-shadow: 0 1px 3px rgba(0,0,0,0.08);
  font-weight: 600;
}
:global([data-theme='dark']) .scenario-btn.active { background: #2a2a2e; }

.live-btn { gap: 6px; }
.live-btn.active {
  color: #16a34a;
  border-color: #16a34a;
  background: rgba(22,163,74,0.08);
}
.live-dot {
  display: inline-block;
  width: 7px; height: 7px; border-radius: 50%;
  background: currentColor;
  box-shadow: 0 0 0 0 rgba(22,163,74,0.5);
  animation: live-pulse 1.8s ease-out infinite;
}
@keyframes live-pulse {
  0% { box-shadow: 0 0 0 0 rgba(22,163,74,0.45); }
  70% { box-shadow: 0 0 0 8px rgba(22,163,74,0); }
  100% { box-shadow: 0 0 0 0 rgba(22,163,74,0); }
}
.live-waiting {
  display: flex; align-items: center; gap: 8px;
  padding: 8px 16px;
  font-size: 12px;
  color: #16a34a;
  background: rgba(22,163,74,0.08);
  border-bottom: 1px solid var(--border-color, #e7e5e4);
}
.demo-link {
  margin-left: auto;
  border: 1px solid #16a34a;
  border-radius: 5px;
  padding: 3px 9px;
  background: transparent;
  color: #16a34a;
  font-size: 11.5px;
  cursor: pointer;
  white-space: nowrap;
}
.demo-link:hover { background: rgba(22,163,74,0.12); }
.loading-bar {
  padding: 8px 16px;
  font-size: 12px;
  color: var(--accent, #2563eb);
  background: color-mix(in srgb, var(--accent, #2563eb) 8%, transparent);
}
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
