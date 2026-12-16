<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'

/**
 * 营造画布：把声明式 ops 渲染成三种真实视图（数据模型 / 页面 / 审批流程）。
 * 视觉机制借鉴 Swarm Cursors：ghost 施工框 + clip-path 揭示 + rAF 物理光标。
 * 画布逻辑坐标固定 1000×600，通过 zoom 缩放适配容器。
 */
const props = defineProps({
  ops: { type: Array, default: () => [] },
  activeViewId: { type: String, default: 'data' },
  activeOp: { type: Object, default: null },
  running: { type: Boolean, default: false },
  done: { type: Boolean, default: false }
})
const emit = defineEmits(['change-view', 'replay'])

const STAGE_W = 1000
const STAGE_H = 600

const surfaceRef = ref(null)
const zoom = ref(0.78)
const pageTabs = ['设备列表', '设备表单', '借用单列表', '借用单表单', '归还登记列表', '归还登记表单']
const activePageTab = ref('借用单列表')

/* ---------------- 节点与连线几何 ---------------- */

function nodeHeight(node) {
  if (node.componentType === 'DataModelCard') return 34 + (node.fields?.length || 0) * 24
  if (node.componentType === 'GraphNode') return node.size || 24
  return node.height || 56
}

const EDGE_COMPONENTS = ['RelationEdge', 'FlowEdge', 'GraphEdge']
const currentOps = computed(() => props.ops.filter((op) => op.viewId === props.activeViewId))
const nodes = computed(() =>
  currentOps.value
    .filter((op) => !EDGE_COMPONENTS.includes(op.component))
    .map((op) => ({ ...op.props, componentType: op.component, opId: op.id, action: op.action }))
)
const edges = computed(() =>
  currentOps.value
    .filter((op) => EDGE_COMPONENTS.includes(op.component))
    .map((op) => ({
      ...op.props,
      // GraphEdge 的 kind 是 'mentions'（语义），明确标记渲染类型
      edgeType: op.component,
      kind: op.component === 'GraphEdge' ? 'graph' : op.props.kind || op.component,
      opId: op.id
    }))
)

const rectMap = computed(() => {
  const map = {}
  nodes.value.forEach((n) => {
    // 图谱节点用中心点定位（x,y 是圆心/方块中心），其余组件左上角定位
    if (n.componentType === 'GraphNode') {
      const size = n.size || 24
      map[n.id] = { x: n.x - size / 2, y: n.y - size / 2, w: size, h: size, cx: n.x, cy: n.y }
    } else {
      map[n.id] = { x: n.x || 0, y: n.y || 0, w: n.width || 160, h: nodeHeight(n) }
    }
  })
  return map
})

function anchor(rect, side) {
  if (!rect) return { x: 0, y: 0 }
  if (side === 'center') return { x: rect.cx ?? (rect.x + rect.w / 2), y: rect.cy ?? (rect.y + rect.h / 2) }
  if (side === 'left') return { x: rect.x, y: rect.y + rect.h / 2 }
  if (side === 'right') return { x: rect.x + rect.w, y: rect.y + rect.h / 2 }
  if (side === 'top') return { x: rect.x + rect.w / 2, y: rect.y }
  if (side === 'bottom') return { x: rect.x + rect.w / 2, y: rect.y + rect.h }
  return { x: rect.x + rect.w / 2, y: rect.y + rect.h / 2 }
}

function edgeGeometry(edge) {
  let a = anchor(rectMap.value[edge.from], edge.fromSide)
  let b = anchor(rectMap.value[edge.to], edge.toSide)
  if (edge.reverse) [a, b] = [b, a]
  if (edge.offsetY) { a = { ...a, y: a.y + edge.offsetY }; b = { ...b, y: b.y + edge.offsetY } }

  let d
  if (edge.bend) {
    const mx = (a.x + b.x) / 2
    d = `M ${a.x} ${a.y} C ${mx} ${a.y}, ${mx} ${b.y}, ${b.x} ${b.y}`
  } else if (edge.fromSide === 'bottom' || edge.fromSide === 'top') {
    const my = (a.y + b.y) / 2
    d = `M ${a.x} ${a.y} C ${a.x} ${my}, ${b.x} ${my}, ${b.x} ${b.y}`
  } else {
    const mx = (a.x + b.x) / 2
    d = `M ${a.x} ${a.y} C ${mx} ${a.y}, ${mx} ${b.y}, ${b.x} ${b.y}`
  }
  return { d, labelX: (a.x + b.x) / 2, labelY: (a.y + b.y) / 2, kind: edge.kind }
}

function nodeStyle(node) {
  if (node.componentType === 'GraphNode') {
    const size = node.size || 24
    return {
      left: `${node.x - size / 2}px`,
      top: `${node.y - size / 2}px`,
      width: `${size}px`,
      height: `${size}px`
    }
  }
  return {
    left: `${node.x || 0}px`,
    top: `${node.y || 0}px`,
    width: `${node.width || 160}px`,
    height: `${nodeHeight(node)}px`
  }
}

function statusClass(status) {
  if (status === '待审批') return 'tag-pending'
  if (status === '已借出') return 'tag-out'
  if (status === '已归还') return 'tag-return'
  if (status === '已驳回') return 'tag-reject'
  return ''
}

function cellStatusClass(cell) {
  if (cell === '逾期') return 'cell-overdue'
  if (cell === '整改中' || cell === '待复核') return 'cell-doing'
  return ''
}

/** 环形图：按 slices 比例生成 conic-gradient */
function donutStyle(slices = []) {
  const total = slices.reduce((s, item) => s + Number(item.value || 0), 0) || 1
  let acc = 0
  const stops = slices.map((item) => {
    const from = acc / total * 100
    acc += Number(item.value || 0)
    const to = acc / total * 100
    return `${item.color || '#94a3b8'} ${from}% ${to}%`
  })
  return { background: `conic-gradient(${stops.join(', ')})` }
}

/* ---------------- 缩放适配 ---------------- */

function fit() {
  const surface = surfaceRef.value
  if (!surface) return
  const w = surface.clientWidth - 56
  const h = surface.clientHeight - 56
  if (w <= 0 || h <= 0) return
  zoom.value = Math.max(0.35, Math.min(1, w / STAGE_W, h / STAGE_H))
}
function zoomIn() { zoom.value = Math.min(1.6, +(zoom.value + 0.1).toFixed(2)) }
function zoomOut() { zoom.value = Math.max(0.35, +(zoom.value - 0.1).toFixed(2)) }

/* ---------------- 光标：rAF 物理系统 ---------------- */

const cursorDefs = [
  { id: 'c0', name: 'AI 助手', color: '#4f46e5', main: true },
  { id: 'c1', name: '校验', color: '#0ea5e9', main: false }
]
const cursorEls = {}
function setCursorEl(id, el) {
  if (el) cursorEls[id] = el
  else delete cursorEls[id]
}
const states = cursorDefs.map((c, i) => ({
  ...c,
  x: 120 + i * 240, y: 280 + i * 20,
  tx: 120 + i * 240, ty: 280 + i * 20,
  wobble: Math.random() * Math.PI * 2,
  arrived: false
}))
const actionLabel = ref('')
const prefersReduced = ref(false)

function actionText(op) {
  if (!op) return ''
  return op.action || '施工'
}

const mouse = { x: -999, y: -999, inside: false }
function onMouseMove(e) {
  const rect = surfaceRef.value?.getBoundingClientRect()
  if (!rect) return
  mouse.x = e.clientX - rect.left
  mouse.y = e.clientY - rect.top
  mouse.inside = true
}
function onMouseLeave() { mouse.inside = false }

function pressRing(c) {
  const el = cursorEls[c.id]
  if (!el) return
  const r = document.createElement('span')
  r.className = 'press-ring'
  el.appendChild(r)
  setTimeout(() => r.remove(), 520)
}

let raf = null
let lastTime = 0
function tick(now) {
  const dt = Math.min(0.033, lastTime ? (now - lastTime) / 1000 : 0.016)
  lastTime = now
  for (let i = 0; i < states.length; i++) {
    const c = states[i]
    let pushX = 0
    let pushY = 0
    for (let j = 0; j < states.length; j++) {
      if (i === j) continue
      const o = states[j]
      const dx = c.x - o.x
      const dy = c.y - o.y
      const d = Math.hypot(dx, dy)
      if (d < 130 && d > 0.001) {
        const f = (130 - d) / 130
        pushX += (dx / d) * f * 40
        pushY += (dy / d) * f * 40
      }
    }
    if (mouse.inside) {
      const dx = c.x - mouse.x
      const dy = c.y - mouse.y
      const d = Math.hypot(dx, dy)
      if (d < 80 && d > 0.001) {
        pushX += (dx / d) * (80 - d) * 0.7
        pushY += (dy / d) * (80 - d) * 0.7
      }
    }
    c.wobble += dt * (c.main ? 1.4 : 2.2)
    const wx = Math.cos(c.wobble) * (c.main ? 0.6 : 2.2)
    const wy = Math.sin(c.wobble * 1.3) * (c.main ? 0.6 : 2.0)
    const k = 1 - Math.exp(-dt * (c.main ? 9 : 5))
    c.x += (c.tx + pushX + wx - c.x) * k
    c.y += (c.ty + pushY + wy - c.y) * k
    const el = cursorEls[c.id]
    if (el) el.style.transform = `translate3d(${c.x.toFixed(2)}px,${c.y.toFixed(2)}px,0)`
    if (!c.main && !c.arrived && Math.hypot(c.x - c.tx, c.y - c.ty) < 18) {
      c.arrived = true
      pressRing(c)
    }
  }
  raf = requestAnimationFrame(tick)
}

let wanderTimer = null
function startWander() {
  stopWander()
  wanderTimer = setInterval(() => {
    states.slice(1).forEach((c) => {
      c.tx = 60 + Math.random() * 880
      c.ty = 80 + Math.random() * 440
      c.arrived = false
    })
  }, 2400)
}
function stopWander() {
  if (wanderTimer) clearInterval(wanderTimer)
  wanderTimer = null
}

watch(
  () => props.activeOp,
  (op) => {
    const main = states[0]
    if (op) {
      const p = op.props || {}
      const h = nodeHeight({ componentType: op.component, fields: p.fields, height: p.height })
      main.tx = (p.x || 0) + Math.min(28, (p.width || 160) * 0.32)
      main.ty = (p.y || 0) + Math.min(22, h * 0.45)
      actionLabel.value = actionText(op)
    } else {
      main.tx = 520
      main.ty = 40
      actionLabel.value = ''
    }
  },
  { immediate: true }
)

watch(
  () => props.done,
  (v) => {
    if (!v) return
    stopWander()
    states.slice(1).forEach((c, i) => {
      c.tx = 300 + i * 360
      c.ty = -60
    })
  }
)

onMounted(async () => {
  prefersReduced.value =
    typeof window !== 'undefined' &&
    window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  await nextTick()
  fit()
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
</script>

<template>
  <div class="exec-canvas">
    <!-- 页面视图的子标签 -->
    <div v-if="activeViewId === 'page'" class="page-subtabs">
      <button
        v-for="tab in pageTabs"
        :key="tab"
        class="page-subtab"
        :class="{ active: activePageTab === tab }"
        @click="activePageTab = tab"
      >
        <span class="subtab-check" :class="{ ready: tab === '借用单列表' || tab === '借用单表单' }">✓</span>
        {{ tab }}
      </button>
    </div>

    <div class="surface-wrap">
      <!-- 左侧竖排工具条 -->
      <div class="canvas-toolbar">
        <button class="tool-btn" title="添加" aria-label="添加">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M12 5v14M5 12h14"/></svg>
        </button>
        <button class="tool-btn active" title="选择" aria-label="选择">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M5 3l14 9-6 1.5L9.5 20 5 3z"/></svg>
        </button>
        <button class="tool-btn" title="抓手" aria-label="抓手">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M8 13V5a1.5 1.5 0 0 1 3 0v6m0-5a1.5 1.5 0 0 1 3 0v5m0-4a1.5 1.5 0 0 1 3 0v6m0-3a1.5 1.5 0 0 1 3 0v5c0 4-2.5 6-6 6h-2c-2 0-3-1-4-2.5L5 15a1.6 1.6 0 0 1 2.4-2.1L8 13"/></svg>
        </button>
      </div>

      <div
        ref="surfaceRef"
        class="canvas-surface"
        @mousemove="onMouseMove"
        @mouseleave="onMouseLeave"
      >
        <div class="canvas-sizer" :style="{ width: STAGE_W * zoom + 'px', height: STAGE_H * zoom + 'px' }">
          <div class="canvas-stage" :style="{ transform: `scale(${zoom})` }">
            <div class="stage-ruler" aria-hidden="true"></div>

            <!-- 连线层 -->
            <svg class="edges-layer" :width="STAGE_W" :height="STAGE_H" aria-hidden="true">
              <defs>
                <marker id="ct-arrow-blue" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
                  <path d="M0 0L10 5L0 10z" fill="#3b82f6"/>
                </marker>
                <marker id="ct-arrow-orange" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
                  <path d="M0 0L10 5L0 10z" fill="#f59e0b"/>
                </marker>
              </defs>
              <g v-for="edge in edges" :key="edge.opId || edge.id" class="edge-group">
                <path
                  :d="edgeGeometry(edge).d"
                  class="edge-path"
                  :class="{
                    'edge-dashed': edge.dashed || edge.kind === 'reject' || edge.kind === 'graph',
                    'edge-orange': edge.kind === 'reject' || edge.kind === 'condition',
                    'edge-curve': edge.kind === 'curve',
                    'edge-graph': edge.kind === 'graph'
                  }"
                  :marker-end="edge.kind === 'graph' || edge.kind === 'fk'
                    ? undefined
                    : edge.kind === 'reject' ? 'url(#ct-arrow-orange)' : 'url(#ct-arrow-blue)'"
                />
                <g v-if="edge.label" :transform="`translate(${edgeGeometry(edge).labelX}, ${edgeGeometry(edge).labelY})`">
                  <rect class="edge-label-bg" :x="-(edge.label.length * 6 + 10)" y="-10" :width="edge.label.length * 12 + 20" height="20" rx="10" />
                  <text class="edge-label-text" :class="{ 'edge-label-orange': edge.kind === 'reject' || edge.kind === 'condition' }" text-anchor="middle" dominant-baseline="central">{{ edge.label }}</text>
                </g>
              </g>
            </svg>

            <!-- 组件节点 -->
            <div v-for="node in nodes" :key="node.opId" class="canvas-node" :style="nodeStyle(node)">
              <div class="build-ghost" aria-hidden="true">
                <span class="size-badge">{{ node.width || node.size || 24 }} × {{ nodeHeight(node) }}</span>
              </div>
              <div class="node-real" :class="`node-${node.componentType}`">
                <!-- 数据模型卡片 -->
                <template v-if="node.componentType === 'DataModelCard'">
                  <div class="dm-head">
                    <span class="dm-name">{{ node.name }}</span>
                    <span class="dm-type" :class="`type-${node.type}`">{{ node.type }}</span>
                  </div>
                  <div class="dm-code">{{ node.code }}</div>
                  <div class="dm-fields">
                    <div v-for="field in node.fields" :key="field.code" class="dm-field">
                      <span class="dm-field-name">
                        <span v-if="field.mark" class="field-mark" :class="`mark-${field.mark.toLowerCase()}`">{{ field.mark }}</span>
                        {{ field.name }}
                      </span>
                      <span class="dm-field-code">{{ field.code }}</span>
                    </div>
                  </div>
                </template>

                <!-- 页面卡片：列表页 -->
                <template v-else-if="node.componentType === 'PageCard' && node.kind === 'list'">
                  <div class="page-head">
                    <span class="page-title">{{ node.title }}</span>
                    <span class="page-type">{{ node.typeLabel }}</span>
                  </div>
                  <div class="page-breadcrumb">{{ node.breadcrumb }}</div>
                  <div class="page-toolbar">
                    <button class="page-primary">{{ node.primary }}</button>
                  </div>
                  <div class="page-stats">
                    <div v-for="s in node.stats" :key="s.label" class="stat-cell">
                      <span class="stat-label">{{ s.label }}</span>
                      <strong class="stat-value">{{ s.value }}</strong>
                    </div>
                  </div>
                  <div class="page-filters">
                    <span class="page-search">{{ node.search }}</span>
                    <span v-for="f in node.filters" :key="f" class="filter-chip">{{ f }}</span>
                    <span class="page-export">{{ node.exportLabel }}</span>
                  </div>
                  <div class="page-table">
                    <div class="pt-row pt-head">
                      <span v-for="col in node.columns" :key="col">{{ col }}</span>
                    </div>
                    <div v-for="row in node.rows" :key="row[0]" class="pt-row">
                      <span v-for="(cell, i) in row" :key="i" :class="i === 5 ? statusClass(cell) : ''">{{ cell }}</span>
                    </div>
                  </div>
                </template>

                <!-- 页面卡片：表单页 -->
                <template v-else-if="node.componentType === 'PageCard'">
                  <div class="page-head">
                    <span class="page-title">{{ node.title }}</span>
                    <span class="page-type">{{ node.typeLabel }}</span>
                  </div>
                  <div class="page-breadcrumb form-breadcrumb">
                    <span>{{ node.breadcrumb }}</span>
                    <span class="form-actions">
                      <span v-for="(a, i) in node.actions" :key="a" :class="i === 2 ? 'action-primary' : 'action-plain'">{{ a }}</span>
                    </span>
                  </div>
                  <div class="form-section-title">{{ node.sectionTitle }}</div>
                  <div class="form-fields">
                    <div v-for="(pair, i) in node.fields" :key="i" class="form-field-row">
                      <div v-for="f in pair" :key="f.label" class="form-field">
                        <span class="ff-label">{{ f.label }}</span>
                        <span class="ff-value" :class="{ 'ff-placeholder': f.placeholder }">{{ f.value }}</span>
                      </div>
                    </div>
                  </div>
                  <div class="form-detail-head">
                    <span>{{ node.detailTitle }} <span class="detail-count">{{ node.detailCount }}</span></span>
                    <span class="add-row">{{ node.addRow }}</span>
                  </div>
                  <div class="form-detail-table">
                    <div class="fd-row fd-head">
                      <span v-for="col in node.detailColumns" :key="col">{{ col }}</span>
                    </div>
                    <div v-for="row in node.detailRows" :key="row[0]" class="fd-row">
                      <span v-for="(cell, i) in row" :key="i" :class="i === 3 ? 'cell-delete' : ''">{{ cell }}</span>
                    </div>
                  </div>
                </template>

                <!-- 审批泳道列 -->
                <template v-else-if="node.componentType === 'FlowColumn'">
                  <div class="flow-col-head">
                    <span class="flow-col-title">{{ node.title }}</span>
                    <span class="flow-col-subtitle">{{ node.subtitle }}</span>
                  </div>
                </template>

                <!-- 流程节点卡片 -->
                <template v-else-if="node.componentType === 'FlowCard'">
                  <div class="flow-card-title">{{ node.title }}</div>
                  <div class="flow-card-subtitle">{{ node.subtitle }}</div>
                  <span v-if="node.badge" class="flow-card-badge">{{ node.badge }}</span>
                </template>

                <!-- 占位卡片 -->
                <template v-else-if="node.componentType === 'GhostCard'">
                  <span class="ghost-label">{{ node.title }}</span>
                </template>

                <!-- 知识图谱节点：概念圆点 / 文档方块 -->
                <template v-else-if="node.componentType === 'GraphNode'">
                  <div class="graph-node-inner" :class="node.nodeKind">
                    <span v-if="node.nodeKind === 'document'" class="gn-file">{{ node.fileType }}</span>
                    <span v-else class="gn-dot"></span>
                  </div>
                </template>

                <!-- 文档卡片 -->
                <template v-else-if="node.componentType === 'DocCard'">
                  <div class="doc-card-head">
                    <span class="dc-type" :class="`dc-${node.group}`">{{ node.fileType }}</span>
                    <span class="dc-chunks">{{ node.chunkCount }} 块</span>
                  </div>
                  <div class="dc-title" :title="node.title">{{ node.title }}</div>
                  <p class="dc-summary">{{ node.summary }}</p>
                  <div class="dc-tags">
                    <span v-for="tag in node.tags" :key="tag" class="dc-tag">{{ tag }}</span>
                  </div>
                </template>

                <!-- 报表指标卡 -->
                <template v-else-if="node.componentType === 'MetricCard'">
                  <div class="metric-label">{{ node.label }}</div>
                  <div class="metric-value">{{ node.value }}</div>
                  <div class="metric-delta" :class="`delta-${node.trend}`">
                    {{ node.delta }}
                    <span class="delta-arrow">{{ node.trend === 'down' ? '↓' : node.trend === 'warn' ? '!' : '↑' }}</span>
                  </div>
                </template>

                <!-- 报表图表卡：柱状 / 环形 -->
                <template v-else-if="node.componentType === 'ChartCard'">
                  <div class="chart-head">
                    <span class="chart-title">{{ node.title }}</span>
                    <span v-if="node.subtitle" class="chart-subtitle">{{ node.subtitle }}</span>
                  </div>
                  <div v-if="node.kind === 'bar'" class="chart-bars">
                    <div v-for="bar in node.bars" :key="bar.label" class="chart-bar-col">
                      <span class="cb-value">{{ bar.value }}</span>
                      <div class="cb-track"><div class="cb-fill" :style="{ height: `${bar.value}%` }"></div></div>
                      <span class="cb-label">{{ bar.label }}</span>
                    </div>
                  </div>
                  <div v-else-if="node.kind === 'donut'" class="chart-donut-wrap">
                    <div class="donut-ring" :style="donutStyle(node.slices)"></div>
                    <div class="donut-legend">
                      <div v-for="s in node.slices" :key="s.label" class="donut-legend-row">
                        <span class="dl-dot" :style="{ background: s.color }"></span>
                        <span class="dl-label">{{ s.label }}</span>
                        <strong class="dl-value">{{ s.value }}%</strong>
                      </div>
                    </div>
                  </div>
                </template>

                <!-- 报表明细表 -->
                <template v-else-if="node.componentType === 'ReportTable'">
                  <div class="rt-title">{{ node.title }}</div>
                  <div class="rt-table">
                    <div class="rt-row rt-head">
                      <span v-for="col in node.columns" :key="col">{{ col }}</span>
                    </div>
                    <div v-for="row in node.rows" :key="row[0]" class="rt-row">
                      <span v-for="(cell, i) in row" :key="i" :class="cellStatusClass(cell)">{{ cell }}</span>
                    </div>
                  </div>
                </template>
              </div>
              <!-- 图谱标签放在 node-real 之外，避开揭示动画的 clip-path 裁切 -->
              <span
                v-if="node.componentType === 'GraphNode'"
                class="gn-label"
                :class="node.nodeKind"
              >{{ node.label }}</span>
            </div>

            <!-- 协作光标 -->
            <div
              v-for="c in cursorDefs"
              :key="c.id"
              :ref="(el) => setCursorEl(c.id, el)"
              class="swarm-cursor"
              :class="{ 'is-main': c.main }"
              :style="{ '--cursor-color': c.color }"
            >
              <svg viewBox="0 0 24 24" :fill="c.color" stroke="#fff" stroke-width="1.3">
                <path d="M5 3l13 8-6 1.3L9 19 5 3z"/>
              </svg>
              <span v-if="c.main && actionLabel" class="cursor-pill">AI 助手 · {{ actionLabel }}</span>
              <span v-else-if="!c.main" class="cursor-name">{{ c.name }}</span>
            </div>
          </div>
        </div>
      </div>

      <!-- 底部控制 -->
      <div class="canvas-bottom-left">
        <button class="mini-btn" title="撤销" aria-label="撤销">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M9 7L4 12l5 5M4 12h10a6 6 0 0 1 0 12"/></svg>
        </button>
        <button class="mini-btn" title="重做" aria-label="重做">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M15 7l5 5-5 5M20 12H10a6 6 0 0 0 0 12"/></svg>
        </button>
        <button class="mini-btn" title="历史" aria-label="历史">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>
        </button>
      </div>
      <div class="canvas-bottom-right">
        <button class="mini-btn" title="缩小" aria-label="缩小" @click="zoomOut">−</button>
        <span class="zoom-value">{{ Math.round(zoom * 100) }}%</span>
        <button class="mini-btn" title="放大" aria-label="放大" @click="zoomIn">+</button>
        <button class="mini-btn" title="适应画布" aria-label="适应画布" @click="fit">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5m11-5v5h-5"/></svg>
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.exec-canvas {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

/* 页面子标签 */
.page-subtabs {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  gap: 5px;
  padding: 8px 14px;
  overflow-x: auto;
  border-bottom: 1px solid var(--border-color, #e7e5e4);
  background: var(--bg-panel, #fff);
}
:global([data-theme='dark']) .page-subtabs { --bg-panel: #1f1f22; }
.page-subtab {
  display: inline-flex; align-items: center; gap: 4px;
  padding: 4px 10px;
  border: 1px solid var(--border-color, #e7e5e4);
  border-radius: 14px;
  background: transparent;
  color: var(--text-secondary, #57534e);
  font-size: 11px;
  white-space: nowrap;
  cursor: pointer;
}
.page-subtab.active { border-color: var(--accent, #2563eb); color: var(--accent, #2563eb); background: color-mix(in srgb, var(--accent, #2563eb) 8%, transparent); }
.subtab-check { color: var(--text-tertiary, #a8a29e); }
.subtab-check.ready { color: #16a34a; }

.surface-wrap { position: relative; flex: 1; min-height: 0; }

.canvas-toolbar {
  position: absolute;
  top: 12px; left: 12px; z-index: 6;
  display: flex; flex-direction: column; gap: 2px;
  padding: 4px;
  background: var(--bg-elevated, rgba(255,255,255,0.94));
  border: 1px solid var(--border-color, #e7e5e4);
  border-radius: 8px;
  box-shadow: 0 3px 10px rgba(0,0,0,0.05);
}
:global([data-theme='dark']) .canvas-toolbar { background: rgba(40,40,44,0.94); }
.tool-btn {
  display: grid; place-items: center;
  width: 28px; height: 28px;
  border: none; border-radius: 6px;
  background: transparent; color: var(--text-secondary, #57534e);
  cursor: pointer;
}
.tool-btn:hover { background: var(--bg-hover, rgba(0,0,0,0.05)); }
.tool-btn.active { background: color-mix(in srgb, var(--accent, #2563eb) 12%, transparent); color: var(--accent, #2563eb); }
.tool-btn svg { width: 15px; height: 15px; }

.canvas-surface { position: absolute; inset: 0; overflow: auto; }
.canvas-sizer { position: relative; margin: 28px auto; }
.canvas-stage {
  position: absolute;
  left: 0; top: 0;
  width: 1000px; height: 600px;
  transform-origin: 0 0;
  background-image: radial-gradient(circle, var(--dot, #d8d5d1) 1px, transparent 1px);
  background-size: 18px 18px;
  background-position: -9px -9px;
}
:global([data-theme='dark']) .canvas-stage { --dot: #3a3a40; }

.stage-ruler {
  position: absolute;
  left: 0; right: 0; top: -16px; height: 11px;
  background: repeating-linear-gradient(90deg, var(--ruler, #b8b5b0) 0 1px, transparent 1px 24px);
  opacity: 0.45;
  -webkit-mask-image: linear-gradient(90deg, #000 0 88%, transparent 100%);
  mask-image: linear-gradient(90deg, #000 0 88%, transparent 100%);
}
:global([data-theme='dark']) .stage-ruler { --ruler: #54545a; }

.edges-layer { position: absolute; left: 0; top: 0; pointer-events: none; z-index: 1; }
.edge-group { animation: edge-draw 0.5s ease-out both; }
@keyframes edge-draw { from { opacity: 0; } to { opacity: 1; } }
.edge-path { fill: none; stroke: #3b82f6; stroke-width: 1.6; }
.edge-path.edge-dashed { stroke-dasharray: 5 4; stroke: #94a3b8; }
.edge-path.edge-orange { stroke: #f59e0b; }
.edge-path.edge-curve { stroke: #3b82f6; stroke-width: 1.8; }
.edge-label-bg { fill: #eff6ff; stroke: #bfdbfe; stroke-width: 1; }
.edge-label-text { fill: #2563eb; font-size: 11px; font-weight: 600; }
.edge-label-orange { fill: #d97706; }

.canvas-node { position: absolute; box-sizing: border-box; z-index: 2; }
.build-ghost {
  position: absolute; left: 0; top: 0; box-sizing: border-box;
  border: 1px dashed var(--accent, #2563eb);
  background: color-mix(in srgb, var(--accent, #2563eb) 6%, transparent);
  animation: ghost-grow 0.6s cubic-bezier(0.22,1,0.36,1) both;
  pointer-events: none; z-index: 2;
}
@keyframes ghost-grow {
  0% { width: 10px; height: 10px; opacity: 0; }
  8% { opacity: 1; }
  45% { width: 100%; height: 100%; opacity: 1; }
  55% { width: 100%; height: 100%; opacity: 0; }
  100% { width: 100%; height: 100%; opacity: 0; }
}
.size-badge {
  position: absolute; right: -1px; bottom: -16px;
  font: 10px/1.2 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  color: var(--accent, #2563eb);
  background: color-mix(in srgb, var(--accent, #2563eb) 12%, #fff);
  padding: 1px 4px; border-radius: 3px; white-space: nowrap;
}
.node-real {
  position: absolute; inset: 0; box-sizing: border-box;
  animation: real-reveal 0.6s cubic-bezier(0.22,1,0.36,1) both;
}
@keyframes real-reveal {
  0%, 42% { clip-path: inset(0 0 100% 0); opacity: 0; }
  100% { clip-path: inset(0 0 0 0); opacity: 1; }
}

/* 数据模型卡片 */
.node-DataModelCard {
  border: 1px solid var(--border-color, #e5e7eb);
  border-radius: 8px;
  background: var(--card-bg, #fff);
  box-shadow: 0 2px 8px rgba(15,23,42,0.06);
  overflow: hidden;
}
:global([data-theme='dark']) .node-DataModelCard { --card-bg: #2a2a2e; }
.dm-head { display: flex; align-items: center; justify-content: space-between; padding: 6px 9px 2px; }
.dm-name { font-size: 12px; font-weight: 600; color: var(--text-primary, #1c1917); }
.dm-type { font-size: 9.5px; padding: 1px 6px; border-radius: 3px; color: #4f46e5; background: #eef2ff; }
.type-字典 { color: #7c3aed; background: #f5f3ff; }
.type-明细 { color: #0891b2; background: #ecfeff; }
.type-单据 { color: #4f46e5; background: #eef2ff; }
.type-基础资料 { color: #059669; background: #ecfdf5; }
.dm-code { padding: 0 9px 4px; font: 9.5px/1.2 ui-monospace, monospace; color: var(--text-tertiary, #a8a29e); letter-spacing: 0.03em; }
.dm-fields { border-top: 1px solid var(--border-color, #f1f5f9); }
.dm-field { display: flex; align-items: center; justify-content: space-between; height: 24px; padding: 0 9px; font-size: 10.5px; border-bottom: 1px solid var(--border-color, #f8fafc); }
.dm-field:last-child { border-bottom: none; }
.dm-field-name { display: inline-flex; align-items: center; gap: 4px; color: var(--text-secondary, #57534e); }
.field-mark { font: 8.5px/1 ui-monospace, monospace; font-weight: 700; padding: 2px 3px; border-radius: 2px; }
.mark-pk { color: #b45309; background: #fef3c7; }
.mark-fk { color: #2563eb; background: #dbeafe; }
.mark-ai { color: #059669; background: #d1fae5; }
.dm-field-code { font: 9px/1 ui-monospace, monospace; color: var(--text-tertiary, #a8a29e); }

/* 页面卡片 */
.node-PageCard {
  border: 1px solid #bfdbfe;
  border-radius: 8px;
  background: var(--card-bg, #fff);
  box-shadow: 0 2px 10px rgba(59,130,246,0.08);
  padding: 9px 10px;
  overflow: hidden;
}
.page-head { display: flex; align-items: center; justify-content: space-between; }
.page-title { font-size: 12px; font-weight: 600; color: var(--text-primary, #1c1917); }
.page-type { font-size: 9.5px; color: #2563eb; background: #eff6ff; padding: 1px 6px; border-radius: 3px; }
.page-breadcrumb { margin-top: 2px; font-size: 9px; color: var(--text-tertiary, #a8a29e); }
.page-toolbar { display: flex; justify-content: flex-end; margin-top: 4px; }
.page-primary { border: none; border-radius: 4px; padding: 3px 8px; font-size: 9px; color: #fff; background: #2563eb; }
.page-stats { display: flex; gap: 4px; margin-top: 5px; }
.stat-cell { flex: 1; display: flex; flex-direction: column; align-items: center; gap: 1px; padding: 4px 0; border: 1px solid var(--border-color, #eef2f7); border-radius: 4px; background: var(--stat-bg, #fafcff); }
.stat-label { font-size: 8.5px; color: var(--text-tertiary, #a8a29e); }
.stat-value { font-size: 12px; color: var(--text-primary, #1c1917); }
.page-filters { display: flex; align-items: center; gap: 4px; margin-top: 5px; font-size: 8.5px; }
.page-search { padding: 3px 6px; border: 1px solid var(--border-color, #e5e7eb); border-radius: 3px; color: var(--text-tertiary, #a8a29e); }
.filter-chip { padding: 3px 5px; border-radius: 3px; color: var(--text-secondary, #57534e); background: var(--bg-hover, #f1f5f9); }
.page-export { margin-left: auto; color: var(--text-tertiary, #a8a29e); }
.page-table { margin-top: 5px; border: 1px solid var(--border-color, #e5e7eb); border-radius: 4px; overflow: hidden; }
.pt-row { display: grid; grid-template-columns: 1.1fr 0.9fr 0.9fr 1.1fr 1.1fr 0.9fr; gap: 4px; padding: 4px 6px; font-size: 8.5px; border-bottom: 1px solid var(--border-color, #f1f5f9); }
.pt-row:last-child { border-bottom: none; }
.pt-head { color: var(--text-tertiary, #a8a29e); background: var(--bg-hover, #f8fafc); }
.tag-pending { color: #d97706; }
.tag-out { color: #059669; }
.tag-return { color: #2563eb; }
.tag-reject { color: #dc2626; }

.form-breadcrumb { display: flex; align-items: center; justify-content: space-between; }
.form-actions { display: inline-flex; gap: 6px; }
.action-plain { color: var(--text-secondary, #57534e); }
.action-primary { color: #fff; background: #2563eb; border-radius: 4px; padding: 2px 6px; }
.form-section-title { margin-top: 6px; font-size: 9.5px; font-weight: 600; color: var(--text-primary, #1c1917); }
.form-fields { margin-top: 3px; }
.form-field-row { display: flex; gap: 5px; margin-bottom: 3px; }
.form-field { flex: 1; display: flex; align-items: center; gap: 5px; border: 1px solid var(--border-color, #e5e7eb); border-radius: 3px; padding: 3px 6px; font-size: 8.5px; }
.ff-label { color: var(--text-secondary, #57534e); white-space: nowrap; }
.ff-value { color: var(--text-primary, #1c1917); }
.ff-placeholder { color: var(--text-tertiary, #a8a29e); }
.form-detail-head { display: flex; align-items: center; justify-content: space-between; margin-top: 6px; font-size: 9.5px; font-weight: 600; }
.detail-count { color: var(--text-tertiary, #a8a29e); font-weight: 400; }
.add-row { font-size: 9px; font-weight: 400; color: #2563eb; }
.form-detail-table { margin-top: 3px; border: 1px solid var(--border-color, #e5e7eb); border-radius: 4px; overflow: hidden; }
.fd-row { display: grid; grid-template-columns: 1.6fr 0.7fr 1fr 0.6fr; gap: 4px; padding: 4px 6px; font-size: 8.5px; border-bottom: 1px solid var(--border-color, #f1f5f9); }
.fd-row:last-child { border-bottom: none; }
.fd-head { color: var(--text-tertiary, #a8a29e); background: var(--bg-hover, #f8fafc); }
.cell-delete { color: #dc2626; }

/* 审批泳道 */
.node-FlowColumn {
  border: 1px solid var(--border-color, #e5e7eb);
  border-radius: 8px;
  background: var(--col-bg, rgba(148,163,184,0.08));
}
:global([data-theme='dark']) .node-FlowColumn { --col-bg: rgba(148,163,184,0.06); }
.flow-col-head { display: flex; align-items: baseline; justify-content: space-between; padding: 10px 12px 0; }
.flow-col-title { font-size: 12px; font-weight: 600; color: var(--text-primary, #1c1917); }
.flow-col-subtitle { font-size: 10px; color: var(--text-tertiary, #a8a29e); }
.node-FlowCard {
  border: 1px solid var(--border-color, #e5e7eb);
  border-radius: 7px;
  background: var(--card-bg, #fff);
  box-shadow: 0 1px 4px rgba(15,23,42,0.06);
  padding: 11px 12px;
}
.flow-card-title { font-size: 11.5px; font-weight: 600; color: var(--text-primary, #1c1917); }
.flow-card-subtitle { margin-top: 4px; font-size: 10px; color: var(--text-tertiary, #a8a29e); }
.flow-card-badge { position: absolute; top: 9px; right: 10px; font-size: 9px; padding: 1px 5px; border-radius: 3px; color: #b45309; background: #fef3c7; }
.node-GhostCard {
  display: grid; place-items: center;
  border: 1px dashed var(--border-strong, #cbd5e1);
  border-radius: 7px;
  color: var(--text-tertiary, #a8a29e);
}
.ghost-label { font-size: 10.5px; }

/* 图谱连线：淡墨细线，无箭头 */
.edge-path.edge-graph { stroke: #94a3b8; stroke-width: 1.2; opacity: 0.62; }

/* 知识图谱节点：标签在节点外，需放开裁剪；用淡入替代揭示动画 */
.node-GraphNode .node-real { clip-path: none !important; overflow: visible; animation: graph-node-fade 0.5s ease-out both; }
@keyframes graph-node-fade { from { opacity: 0; } to { opacity: 1; } }
.node-GraphNode .build-ghost { border-radius: 50%; }
.node-GraphNode { background: transparent; }
.graph-node-inner { position: relative; display: grid; place-items: center; width: 100%; height: 100%; }
.graph-node-inner.concept { flex-direction: column; }
.graph-node-inner .gn-dot {
  position: absolute; inset: 0;
  border-radius: 50%;
  background: #eef2ff;
  border: 2px solid #6366f1;
  box-shadow: 0 0 0 3px var(--bg-canvas, #fafaf9);
}
.graph-node-inner .gn-file {
  position: absolute; inset: 0;
  border-radius: 4px;
  background: #fff7ed;
  border: 1.5px solid #f59e0b;
  font-size: 7px;
}
.gn-label {
  position: absolute;
  top: 100%; left: 50%; transform: translateX(-50%);
  margin-top: 3px;
  font-size: 9.5px;
  font-weight: 600;
  color: var(--text-secondary, #57534e);
  white-space: nowrap;
  pointer-events: none;
  z-index: 3;
}
.gn-label.document { font-size: 8px; max-width: 88px; overflow: hidden; text-overflow: ellipsis; }

/* 文档卡片 */
.node-DocCard {
  border: 1px solid var(--border-color, #e5e7eb);
  border-radius: 8px;
  background: var(--card-bg, #fff);
  box-shadow: 0 2px 8px rgba(15,23,42,0.06);
  padding: 11px 12px;
  overflow: hidden;
}
:global([data-theme='dark']) .node-DocCard { --card-bg: #2a2a2e; }
.doc-card-head { display: flex; align-items: center; justify-content: space-between; }
.dc-type { font-size: 9px; font-weight: 700; padding: 2px 6px; border-radius: 3px; color: #4f46e5; background: #eef2ff; }
.dc-type.dc-sheet { color: #047857; background: #ecfdf5; }
.dc-type.dc-word { color: #2563eb; background: #eff6ff; }
.dc-type.dc-text { color: #7c3aed; background: #f5f3ff; }
.dc-chunks { font-size: 9px; color: var(--text-tertiary, #a8a29e); }
.dc-title { margin-top: 8px; font-size: 11.5px; font-weight: 600; color: var(--text-primary, #1c1917); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.dc-summary { margin: 5px 0 0; font-size: 9.5px; line-height: 1.5; color: var(--text-secondary, #57534e); display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; }
.dc-tags { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 8px; }
.dc-tag { font-size: 8.5px; padding: 2px 6px; border-radius: 10px; color: var(--text-secondary, #57534e); background: var(--bg-hover, #f1f5f9); }

/* 报表指标卡 */
.node-MetricCard {
  border: 1px solid var(--border-color, #e5e7eb);
  border-radius: 9px;
  background: var(--card-bg, #fff);
  box-shadow: 0 2px 8px rgba(15,23,42,0.05);
  padding: 13px 15px;
  display: flex; flex-direction: column;
}
:global([data-theme='dark']) .node-MetricCard { --card-bg: #2a2a2e; }
.metric-label { font-size: 10.5px; color: var(--text-tertiary, #a8a29e); }
.metric-value { margin-top: 5px; font-size: 25px; font-weight: 600; letter-spacing: -0.02em; color: var(--text-primary, #1c1917); line-height: 1.1; }
.metric-delta { margin-top: auto; font-size: 10px; font-weight: 600; }
.delta-arrow { margin-left: 2px; }
.delta-up { color: #16a34a; }
.delta-down { color: #2563eb; }
.delta-warn { color: #d97706; }

/* 报表图表卡 */
.node-ChartCard {
  border: 1px solid var(--border-color, #e5e7eb);
  border-radius: 9px;
  background: var(--card-bg, #fff);
  box-shadow: 0 2px 10px rgba(15,23,42,0.05);
  padding: 14px 16px;
  overflow: hidden;
}
:global([data-theme='dark']) .node-ChartCard { --card-bg: #2a2a2e; }
.chart-head { display: flex; align-items: baseline; justify-content: space-between; }
.chart-title { font-size: 12px; font-weight: 600; color: var(--text-primary, #1c1917); }
.chart-subtitle { font-size: 9.5px; color: var(--text-tertiary, #a8a29e); }
.chart-bars { position: absolute; left: 16px; right: 16px; top: 46px; bottom: 14px; display: flex; align-items: flex-end; gap: 10px; }
.chart-bar-col { flex: 1; display: flex; flex-direction: column; align-items: center; height: 100%; }
.cb-value { font-size: 9px; color: var(--text-secondary, #57534e); margin-bottom: 3px; }
.cb-track { flex: 1; width: 100%; display: flex; align-items: flex-end; background: var(--bg-hover, #f8fafc); border-radius: 3px; }
.cb-fill { width: 100%; border-radius: 3px 3px 0 0; background: #6366f1; animation: bar-rise 0.6s cubic-bezier(0.22,1,0.36,1) both; }
@keyframes bar-rise { from { height: 0; } }
.chart-bar-col:nth-child(2n) .cb-fill { background: #818cf8; }
.cb-label { margin-top: 5px; font-size: 9px; color: var(--text-tertiary, #a8a29e); }
.chart-donut-wrap { position: absolute; left: 16px; right: 16px; top: 48px; bottom: 14px; display: flex; align-items: center; gap: 16px; }
.donut-ring { width: 96px; height: 96px; flex: none; border-radius: 50%; position: relative; }
.donut-ring::after { content: ''; position: absolute; inset: 22px; border-radius: 50%; background: var(--card-bg, #fff); }
.donut-legend { flex: 1; display: flex; flex-direction: column; gap: 8px; }
.donut-legend-row { display: flex; align-items: center; gap: 6px; font-size: 10px; }
.dl-dot { width: 8px; height: 8px; border-radius: 2px; flex: none; }
.dl-label { color: var(--text-secondary, #57534e); }
.dl-value { margin-left: auto; color: var(--text-primary, #1c1917); }

/* 报表明细表 */
.node-ReportTable {
  border: 1px solid var(--border-color, #e5e7eb);
  border-radius: 9px;
  background: var(--card-bg, #fff);
  box-shadow: 0 2px 10px rgba(15,23,42,0.05);
  padding: 14px 16px;
  overflow: hidden;
}
:global([data-theme='dark']) .node-ReportTable { --card-bg: #2a2a2e; }
.rt-title { font-size: 12px; font-weight: 600; color: var(--text-primary, #1c1917); margin-bottom: 10px; }
.rt-table { border: 1px solid var(--border-color, #eef2f7); border-radius: 5px; overflow: hidden; }
.rt-row { display: grid; grid-template-columns: 1fr 1.6fr 0.9fr 1.1fr 0.9fr; gap: 6px; padding: 9px 12px; font-size: 10px; border-bottom: 1px solid var(--border-color, #f1f5f9); color: var(--text-secondary, #57534e); }
.rt-row:last-child { border-bottom: none; }
.rt-head { color: var(--text-tertiary, #a8a29e); background: var(--bg-hover, #f8fafc); font-weight: 600; }
.cell-overdue { color: #dc2626; font-weight: 600; }
.cell-doing { color: #d97706; }

/* 光标 */
.swarm-cursor { position: absolute; left: 0; top: 0; z-index: 8; pointer-events: none; will-change: transform; }
.swarm-cursor svg { width: 18px; height: 18px; filter: drop-shadow(0 1px 1px rgba(0,0,0,0.25)); }
.cursor-pill {
  position: absolute; left: 15px; top: 16px;
  white-space: nowrap; font-size: 10px; font-weight: 600; color: #fff;
  padding: 4px 8px; border-radius: 12px;
  background: linear-gradient(90deg, #6366f1, #4f46e5);
  box-shadow: 0 4px 12px rgba(79,70,229,0.3);
}
.cursor-name { position: absolute; left: 15px; top: 16px; white-space: nowrap; font-size: 9px; font-weight: 600; color: #fff; padding: 2px 6px; border-radius: 4px; background: var(--cursor-color); }
.swarm-cursor:not(.is-main) { opacity: 0.85; }
.press-ring { position: absolute; left: 0; top: 0; width: 10px; height: 10px; margin: -5px 0 0 -5px; border: 1.5px solid var(--cursor-color); border-radius: 50%; animation: press-ripple 0.5s ease-out forwards; }
@keyframes press-ripple { from { transform: scale(0.3); opacity: 0.9; } to { transform: scale(2.6); opacity: 0; } }

.canvas-bottom-left, .canvas-bottom-right {
  position: absolute; bottom: 12px; z-index: 6;
  display: flex; align-items: center; gap: 2px;
  padding: 3px;
  background: var(--bg-elevated, rgba(255,255,255,0.94));
  border: 1px solid var(--border-color, #e7e5e4);
  border-radius: 8px;
  box-shadow: 0 3px 10px rgba(0,0,0,0.05);
}
:global([data-theme='dark']) .canvas-bottom-left, :global([data-theme='dark']) .canvas-bottom-right { background: rgba(40,40,44,0.94); }
.canvas-bottom-left { left: 12px; }
.canvas-bottom-right { right: 12px; gap: 4px; }
.mini-btn {
  display: grid; place-items: center;
  width: 26px; height: 26px;
  border: none; border-radius: 5px;
  background: transparent; color: var(--text-secondary, #57534e);
  font-size: 14px; cursor: pointer;
}
.mini-btn:hover { background: var(--bg-hover, rgba(0,0,0,0.05)); }
.mini-btn svg { width: 14px; height: 14px; }
.zoom-value { font-size: 10.5px; color: var(--text-secondary, #57534e); min-width: 34px; text-align: center; }

@media (prefers-reduced-motion: reduce) {
  .node-real { animation: none; clip-path: none; opacity: 1; }
  .build-ghost { display: none; }
  .swarm-cursor { display: none; }
  .edge-group { animation: none; }
}
</style>
