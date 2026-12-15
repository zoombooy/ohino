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
 * 营造原型页：AI 把一份声明式蓝图在画布上逐步"施工"出来。
 * 左侧执行树 + 右侧声明式画布；一份样例蓝图驱动完整搭建动画。
 * 后续接真实 Agent 时，把 blueprint 换成 Agent 产出的 JSON 即可。
 */
const blueprint = ref(sampleBlueprint())
const ops = computed(() => blueprint.value.surface.ops)
const plan = computed(() => blueprint.value.plan)

const playIndex = ref(-1)
const running = ref(false)
const activeStageId = computed(() => ops.value[playIndex.value]?.stageId || '')
let playTimer = null

const validation = validateBlueprint(blueprint.value)

function startPlay() {
  stopPlay()
  playIndex.value = -1
  running.value = true
  const step = () => {
    if (playIndex.value >= ops.value.length - 1) {
      running.value = false
      blueprint.value.plan.status = 'done'
      return
    }
    playIndex.value += 1
    // 当前 op 的阶段设为 active，之前阶段设为 done
    const currentStage = ops.value[playIndex.value]?.stageId
    const stages = blueprint.value.plan.stages
    let hit = false
    stages.forEach((s) => {
      if (s.id === currentStage) {
        s.status = 'active'
        hit = true
      } else if (!hit) {
        s.status = 'done'
      }
    })
    playTimer = setTimeout(step, 700)
  }
  playTimer = setTimeout(step, 500)
}

function stopPlay() {
  if (playTimer) clearTimeout(playTimer)
  playTimer = null
}

function replay() {
  blueprint.value = sampleBlueprint()
  startPlay()
}

function focusStage(stageId) {
  // 找到该阶段最后一个 op 的索引，跳到那里（高亮对应画布成果）
  const idx = ops.value.map((o) => o.stageId).lastIndexOf(stageId)
  if (idx >= 0) {
    stopPlay()
    playIndex.value = idx
    running.value = false
  }
}

onMounted(startPlay)
onBeforeUnmount(stopPlay)
</script>

<template>
  <div class="exec-page">
    <header class="exec-header">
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

    <div class="exec-body">
      <ConstructionTree :plan="plan" :active-stage-id="activeStageId" @focus-stage="focusStage" />
      <ConstructionCanvas :ops="ops" :play-index="playIndex" :running="running" @replay="replay" />
    </div>

    <footer class="exec-footer">
      <div class="composer">
        <input
          type="text"
          :placeholder="t('construction.placeholder', '继续说要改什么，或者直接在画布上改…')"
        />
        <button class="send-btn" aria-label="发送">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M5 12h14m-6-6 6 6-6 6"/></svg>
        </button>
      </div>
    </footer>
  </div>
</template>

<style scoped>
.exec-page {
  display: flex;
  flex-direction: column;
  height: 100%;
  background: var(--bg-primary, #fff);
}
:global([data-theme='dark']) .exec-page { --bg-primary: #18181b; }

.exec-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  height: 46px;
  flex-shrink: 0;
  padding: 0 16px;
  border-bottom: 1px solid var(--border-color, #e7e5e4);
}
.header-left { display: flex; align-items: center; gap: 8px; }
.header-title { font-size: 13px; font-weight: 600; color: var(--text-primary, #1c1917); }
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

.exec-body { flex: 1; display: flex; min-height: 0; }

.exec-footer {
  flex-shrink: 0;
  padding: 10px 16px;
  border-top: 1px solid var(--border-color, #e7e5e4);
}
.composer {
  display: flex;
  align-items: center;
  gap: 8px;
  border: 1px solid var(--border-color, #e7e5e4);
  border-radius: 8px;
  padding: 5px 6px 5px 12px;
}
.composer input {
  flex: 1;
  border: none;
  outline: none;
  background: transparent;
  font-size: 12.5px;
  color: var(--text-primary, #1c1917);
}
.composer input::placeholder { color: var(--text-tertiary, #a8a29e); }
.send-btn {
  display: grid;
  place-items: center;
  width: 28px;
  height: 28px;
  border: none;
  border-radius: 6px;
  background: var(--accent, #2563eb);
  color: #fff;
  cursor: pointer;
}
.send-btn svg { width: 16px; height: 16px; }
</style>
