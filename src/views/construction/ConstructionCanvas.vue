<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'

/**
 * 营造画布：消费声明式 surface ops，按 playIndex 逐个"施工"出组件。
 * 视觉机制借鉴 Swarm Cursors 的施工剧场感（独立实现、零依赖）：
 *  - 节点先拉 ghost 框 + 等宽 W×H 尺寸标记，再由 clip-path 揭示真实内容；
 *  - 光标用 requestAnimationFrame + translate3d 驱动，叠加分离力 / 鼠标避让 /
 *    自然抖动三股力，指数趋近目标，到达时放一圈 press 波纹；
 *  - 顶部刻度尺、完成时副光标飞出画布，营造设计工具的现场感。
 * 这里只做视觉渲染，不含业务逻辑；组件类型受 blueprint.js 的目录约束。
 */
const props = defineProps({
  ops: { type: Array, default: () => [] },
  playIndex: { type: Number, default: -1 },
  running: { type: Boolean, default: false }
})
const emit = defineEmits(['replay'])

const surfaceRef = ref(null)

// 已"画出"的节点：playIndex 之前的 op 全部可见
const visibleNodes = computed(() =>
  props.ops.slice(0, props.playIndex + 1).map((op) => ({
    ...op.props,
    kind: op.component,
    opId: op.id
  }))
)

function nodeStyle(node) {
  return {
    left: `${node.x || 0}px`,
    top: `${node.y || 0}px`,
    width: `${node.width || 160}px`,
    height: `${node.height || 56}px`
  }
}

/* ---------------- 光标：rAF 物理系统 ---------------- */

// 静态定义（模板渲染用）；物理状态放普通数组，rAF 直接改 DOM，避免每帧重渲染
const cursorDefs = [
  { id: 'c0', name: '营造师', color: '#6366f1', main: true },
  { id: 'c1', name: '结构', color: '#0ea5e9', main: false },
  { id: 'c2', name: '校验', color: '#10b981', main: false }
]
const cursorEls = {}
function setCursorEl(id, el) {
  if (el) cursorEls[id] = el
  else delete cursorEls[id]
}

const states = cursorDefs.map((c, i) => ({
  ...c,
  x: 70 + i * 190,
  y: 300 + i * 18,
  tx: 70 + i * 190,
  ty: 300 + i * 18,
  wobble: Math.random() * Math.PI * 2,
  task: false,
  arrived: false
}))

const actionLabel = ref('')
const prefersReduced = ref(false)

function actionText(op) {
  const p = op.props || {}
  if (op.component === 'FlowCard') return `排布 → ${p.title || ''}`
  if (op.component === 'KanbanColumn') return `搭框架 → ${p.title || ''}`
  if (op.component === 'GhostCard') return '留占位'
  if (op.component === 'TextNote') return '标注说明'
  return ''
}

// 鼠标在画布内的位置（用于避让）
const mouse = { x: -999, y: -999, inside: false }
function onMouseMove(e) {
  const rect = surfaceRef.value?.getBoundingClientRect()
  if (!rect) return
  mouse.x = e.clientX - rect.left
  mouse.y = e.clientY - rect.top
  mouse.inside = true
}
function onMouseLeave() {
  mouse.inside = false
}

function pressRing(c) {
  const el = cursorEls[c.id]
  if (!el) return
  const r = document.createElement('span')
  r.className = 'press-ring'
  r.style.setProperty('--ring-color', c.color)
  el.appendChild(r)
  setTimeout(() => r.remove(), 540)
}

let raf = null
let lastTime = 0
function tick(now) {
  const dt = Math.min(0.033, lastTime ? (now - lastTime) / 1000 : 0.016)
  lastTime = now
  for (let i = 0; i < states.length; i++) {
    const c = states[i]

    // 1) 分离力：近邻 <120px 时按线性衰减推开，避免光标叠在一起
    let pushX = 0
    let pushY = 0
    for (let j = 0; j < states.length; j++) {
      if (i === j) continue
      const o = states[j]
      const dx = c.x - o.x
      const dy = c.y - o.y
      const d = Math.hypot(dx, dy)
      if (d < 120 && d > 0.001) {
        const f = (120 - d) / 120
        pushX += (dx / d) * f * 46
        pushY += (dy / d) * f * 46
      }
    }

    // 2) 鼠标避让：像真实协作者一样绕开指针
    if (mouse.inside) {
      const dx = c.x - mouse.x
      const dy = c.y - mouse.y
      const d = Math.hypot(dx, dy)
      if (d < 90 && d > 0.001) {
        pushX += (dx / d) * (90 - d) * 0.8
        pushY += (dy / d) * (90 - d) * 0.8
      }
    }

    // 3) 自然抖动：wx / wy 用不同频率，避免机械直线
    c.wobble += dt * (c.task ? 1.4 : 2.2)
    const wx = Math.cos(c.wobble) * (c.task ? 0.6 : 2.4)
    const wy = Math.sin(c.wobble * 1.3) * (c.task ? 0.6 : 2.2)

    const goalX = c.tx + pushX + wx
    const goalY = c.ty + pushY + wy
    const k = 1 - Math.exp(-dt * (c.task ? 9 : 5))
    c.x += (goalX - c.x) * k
    c.y += (goalY - c.y) * k

    const el = cursorEls[c.id]
    if (el) el.style.transform = `translate3d(${c.x.toFixed(2)}px,${c.y.toFixed(2)}px,0)`

    // 到达锚点触发一次波纹
    if (c.task && !c.arrived && Math.hypot(c.x - c.tx, c.y - c.ty) < 16) {
      c.arrived = true
      pressRing(c)
    }
  }
  raf = requestAnimationFrame(tick)
}

// 副光标空闲游走
let wanderTimer = null
function startWander() {
  stopWander()
  wanderTimer = setInterval(() => {
    states.slice(1).forEach((c) => {
      c.tx = 30 + Math.random() * 470
      c.ty = 290 + Math.random() * 80
    })
  }, 2200)
}
function stopWander() {
  if (wanderTimer) clearInterval(wanderTimer)
  wanderTimer = null
}

// 主光标跟随当前施工节点锚点
watch(
  () => props.playIndex,
  (idx) => {
    const op = props.ops[idx]
    const main = states[0]
    if (op) {
      const p = op.props || {}
      main.tx = (p.x || 0) + Math.min(24, (p.width || 160) * 0.3)
      main.ty = (p.y || 0) + Math.min(18, (p.height || 56) * 0.4)
      main.task = true
      main.arrived = false
      actionLabel.value = actionText(op)
    } else {
      main.tx = 360
      main.ty = 40
      main.task = false
      actionLabel.value = ''
    }
  },
  { immediate: true }
)

// 播放结束：副光标飞出画布顶部（Swarm 的 finale）
watch(
  () => props.running,
  (v) => {
    if (v) {
      startWander()
    } else {
      stopWander()
      if (props.playIndex >= props.ops.length - 1) {
        states.slice(1).forEach((c, i) => {
          c.tx = 90 + i * 210
          c.ty = -80
        })
      }
    }
  }
)

onMounted(() => {
  prefersReduced.value =
    typeof window !== 'undefined' &&
    window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  if (prefersReduced.value) return
  states.forEach((c) => {
    const el = cursorEls[c.id]
    if (el) el.style.transform = `translate3d(${c.x}px,${c.y}px,0)`
  })
  raf = requestAnimationFrame(tick)
  startWander()
})

onBeforeUnmount(() => {
  if (raf) cancelAnimationFrame(raf)
  raf = null
  lastTime = 0
  stopWander()
})

function replay() {
  emit('replay')
}
</script>

<template>
  <div class="exec-canvas">
    <!-- 画布工具条 -->
    <div class="canvas-toolbar">
      <button class="tool-btn" title="选择" aria-label="选择">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M5 3l14 9-6 1.5L9.5 20 5 3z"/></svg>
      </button>
      <button class="tool-btn" title="抓手" aria-label="抓手">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M8 13V5a1.5 1.5 0 0 1 3 0v6m0-5a1.5 1.5 0 0 1 3 0v5m0-4a1.5 1.5 0 0 1 3 0v6m0-3a1.5 1.5 0 0 1 3 0v5c0 4-2.5 6-6 6h-2c-2 0-3-1-4-2.5L5 15a1.6 1.6 0 0 1 2.4-2.1L8 13"/></svg>
      </button>
      <span class="tool-sep"></span>
      <button class="tool-btn" title="添加节点" aria-label="添加节点">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M12 5v14M5 12h14"/></svg>
      </button>
    </div>

    <!-- 画布表面 -->
    <div
      ref="surfaceRef"
      class="canvas-surface"
      @mousemove="onMouseMove"
      @mouseleave="onMouseLeave"
    >
      <div class="canvas-stage">
        <!-- 顶部刻度尺：提示"这是画布" -->
        <div class="stage-ruler" aria-hidden="true"></div>

        <!-- 声明式渲染的组件：先施工框，再揭示真实内容 -->
        <div
          v-for="node in visibleNodes"
          :key="node.id"
          class="canvas-node"
          :style="nodeStyle(node)"
        >
          <div class="build-ghost" aria-hidden="true">
            <span class="size-badge">{{ node.width }} × {{ node.height }}</span>
          </div>
          <div class="node-real" :class="`node-${node.kind}`">
            <template v-if="node.kind === 'KanbanColumn'">
              <div class="col-title">{{ node.title }}</div>
              <div class="col-subtitle">{{ node.subtitle }}</div>
            </template>
            <template v-else-if="node.kind === 'FlowCard'">
              <div class="card-title">{{ node.title }}</div>
              <div class="card-subtitle">{{ node.subtitle }}</div>
              <span v-if="node.badge" class="card-badge">{{ node.badge }}</span>
            </template>
            <template v-else-if="node.kind === 'GhostCard'">
              <span class="ghost-label">{{ node.title }}</span>
            </template>
            <template v-else-if="node.kind === 'TextNote'">
              <span class="note-label">{{ node.text }}</span>
            </template>
          </div>
        </div>

        <!-- Swarm 协作光标 -->
        <div
          v-for="c in cursorDefs"
          :key="c.id"
          :ref="(el) => setCursorEl(c.id, el)"
          class="swarm-cursor"
          :class="{ 'is-main': c.main }"
          :style="{ '--cursor-color': c.color }"
        >
          <svg viewBox="0 0 24 24" fill="var(--cursor-color)" stroke="#fff" stroke-width="1.4">
            <path d="M5 3l13 8-6 1.3L9 19 5 3z"/>
          </svg>
          <span class="cursor-name">{{ c.name }}</span>
          <span v-if="c.main && actionLabel" class="cursor-action">{{ actionLabel }}</span>
        </div>
      </div>
    </div>

    <!-- 底部重播 -->
    <button v-if="playIndex >= ops.length - 1" class="replay-btn" @click="replay">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M3 12a9 9 0 1 0 3-6.7L3 8m0-5v5h5"/></svg>
      <span>重播搭建过程</span>
    </button>
  </div>
</template>

<style scoped>
.exec-canvas {
  position: relative;
  flex: 1;
  min-width: 0;
  height: 100%;
  overflow: hidden;
  background: var(--bg-canvas, #fafaf9);
}
:global([data-theme='dark']) .exec-canvas {
  --bg-canvas: #1a1a1c;
}

.canvas-toolbar {
  position: absolute;
  top: 12px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 5;
  display: flex;
  align-items: center;
  gap: 2px;
  padding: 4px;
  background: var(--bg-elevated, rgba(255, 255, 255, 0.92));
  border: 1px solid var(--border-color, #e7e5e4);
  border-radius: 9px;
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.06);
}
:global([data-theme='dark']) .canvas-toolbar {
  background: rgba(40, 40, 44, 0.94);
}
.tool-btn {
  display: grid;
  place-items: center;
  width: 28px;
  height: 28px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--text-secondary, #57534e);
  cursor: pointer;
}
.tool-btn:hover { background: var(--bg-hover, rgba(0,0,0,0.05)); }
.tool-btn svg { width: 16px; height: 16px; }
.tool-sep { width: 1px; height: 16px; background: var(--border-color, #e7e5e4); margin: 0 3px; }

.canvas-surface {
  position: absolute;
  inset: 0;
  overflow: auto;
}
.canvas-stage {
  position: relative;
  width: 585px;
  height: 400px;
  margin: 30px 16px 24px;
  background-image: radial-gradient(circle, var(--dot, #d6d3d1) 1px, transparent 1px);
  background-size: 16px 16px;
  background-position: -8px -8px;
}
:global([data-theme='dark']) .canvas-stage { --dot: #3a3a40; }

/* 顶部刻度尺 */
.stage-ruler {
  position: absolute;
  left: 0;
  right: 0;
  top: -16px;
  height: 11px;
  background: repeating-linear-gradient(
    90deg,
    var(--ruler, #b8b5b0) 0 1px,
    transparent 1px 24px
  );
  opacity: 0.55;
  -webkit-mask-image: linear-gradient(90deg, #000 0 88%, transparent 100%);
  mask-image: linear-gradient(90deg, #000 0 88%, transparent 100%);
}
:global([data-theme='dark']) .stage-ruler { --ruler: #54545a; }

/* 节点容器：只负责定位，施工动画在内部两层完成 */
.canvas-node {
  position: absolute;
  box-sizing: border-box;
}

/* 施工框：从左上锚点拉出 W×H，再淡出 */
.build-ghost {
  position: absolute;
  left: 0;
  top: 0;
  box-sizing: border-box;
  border: 1px solid var(--accent, #2563eb);
  background: color-mix(in srgb, var(--accent, #2563eb) 7%, transparent);
  animation: ghost-grow 0.62s cubic-bezier(0.22, 1, 0.36, 1) both;
  pointer-events: none;
  z-index: 2;
}
@keyframes ghost-grow {
  0%   { width: 10px; height: 10px; opacity: 0; }
  6%   { opacity: 1; }
  42%  { width: 100%; height: 100%; opacity: 1; }
  52%  { width: 100%; height: 100%; opacity: 0; }
  100% { width: 100%; height: 100%; opacity: 0; }
}
.size-badge {
  position: absolute;
  right: -1px;
  bottom: -17px;
  font: 10px/1.2 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  color: var(--accent, #2563eb);
  background: color-mix(in srgb, var(--accent, #2563eb) 12%, #fff);
  padding: 1px 4px;
  border-radius: 3px;
  white-space: nowrap;
}
:global([data-theme='dark']) .size-badge {
  background: color-mix(in srgb, var(--accent, #2563eb) 20%, #1a1a1c);
}

/* 真实内容：施工框完成后从上往下揭示 */
.node-real {
  position: absolute;
  inset: 0;
  box-sizing: border-box;
  animation: real-reveal 0.62s cubic-bezier(0.22, 1, 0.36, 1) both;
}
@keyframes real-reveal {
  0%, 40% { clip-path: inset(0 0 100% 0); opacity: 0; }
  100%    { clip-path: inset(0 0 0 0); opacity: 1; }
}

/* 看板列 */
.node-KanbanColumn {
  border: 1px solid var(--border-color, #e7e5e4);
  border-radius: 10px;
  background: var(--col-bg, rgba(148, 163, 184, 0.07));
}
:global([data-theme='dark']) .node-KanbanColumn { --col-bg: rgba(148,163,184,0.06); }
.col-title {
  padding: 12px 14px 0;
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary, #1c1917);
}
.col-subtitle {
  padding: 3px 14px 0;
  font-size: 11px;
  color: var(--text-tertiary, #a8a29e);
}

/* 流程卡片 */
.node-FlowCard {
  border: 1px solid var(--border-color, #e7e5e4);
  border-radius: 8px;
  background: var(--card-bg, #ffffff);
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.05);
  padding: 11px 12px;
}
:global([data-theme='dark']) .node-FlowCard { --card-bg: #2a2a2e; }
.card-title {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-primary, #1c1917);
  line-height: 1.3;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.card-subtitle {
  margin-top: 4px;
  font-size: 11px;
  color: var(--text-tertiary, #a8a29e);
  line-height: 1.35;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.card-badge {
  position: absolute;
  top: 9px;
  right: 10px;
  font-size: 10px;
  padding: 1px 6px;
  border-radius: 4px;
  color: #b45309;
  background: #fef3c7;
}
:global([data-theme='dark']) .card-badge { background: #422c0d; color: #fbbf24; }

/* 占位卡片 */
.node-GhostCard {
  display: grid;
  place-items: center;
  border: 1px dashed var(--border-strong, #d6d3d1);
  border-radius: 8px;
  color: var(--text-tertiary, #a8a29e);
}
.ghost-label { font-size: 12px; }

/* 文字说明 */
.node-TextNote {
  display: grid;
  place-items: center;
}
.note-label { font-size: 11px; color: var(--text-tertiary, #a8a29e); }

/* 光标：只用 translate3d 定位，走合成层 */
.swarm-cursor {
  position: absolute;
  left: 0;
  top: 0;
  z-index: 8;
  pointer-events: none;
  will-change: transform;
}
.swarm-cursor svg {
  width: 20px;
  height: 20px;
  filter: drop-shadow(0 1px 1px rgba(0,0,0,0.2));
}
.cursor-name {
  position: absolute;
  left: 16px;
  top: 15px;
  white-space: nowrap;
  font-size: 10px;
  font-weight: 600;
  color: #fff;
  padding: 2px 6px;
  border-radius: 4px;
  background: var(--cursor-color);
  letter-spacing: 0.02em;
}
.cursor-action {
  position: absolute;
  left: 16px;
  top: 33px;
  white-space: nowrap;
  font-size: 10px;
  color: var(--cursor-color);
  background: color-mix(in srgb, var(--cursor-color) 12%, transparent);
  padding: 2px 6px;
  border-radius: 4px;
}
.swarm-cursor:not(.is-main) { opacity: 0.9; }
.swarm-cursor.is-main .cursor-name { animation: name-pulse 1.1s ease-in-out infinite; }
@keyframes name-pulse { 50% { transform: translateY(-2px); } }

/* 到达波纹 */
.press-ring {
  position: absolute;
  left: 0;
  top: 0;
  width: 10px;
  height: 10px;
  margin: -5px 0 0 -5px;
  border: 1.5px solid var(--ring-color);
  border-radius: 50%;
  animation: press-ripple 0.52s ease-out forwards;
  pointer-events: none;
}
@keyframes press-ripple {
  from { transform: scale(0.3); opacity: 0.9; }
  to   { transform: scale(2.6); opacity: 0; }
}

.replay-btn {
  position: absolute;
  right: 18px;
  bottom: 18px;
  z-index: 6;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 7px 12px;
  border: 1px solid var(--border-color, #e7e5e4);
  border-radius: 8px;
  background: var(--bg-elevated, #fff);
  color: var(--text-secondary, #57534e);
  font-size: 12px;
  cursor: pointer;
  box-shadow: 0 2px 8px rgba(0,0,0,0.05);
}
.replay-btn:hover { background: var(--bg-hover, rgba(0,0,0,0.04)); }
.replay-btn svg { width: 15px; height: 15px; }

/* 尊重系统减弱动画偏好：直接展示成品，不做施工表演 */
@media (prefers-reduced-motion: reduce) {
  .node-real { animation: none; clip-path: none; opacity: 1; }
  .build-ghost { display: none; }
  .swarm-cursor { display: none; }
}
</style>
