<template>
  <div ref="host" class="star-map-host">
    <div v-if="!nodes.length" class="star-empty">
      <slot name="empty" />
    </div>
    <div v-show="nodes.length" ref="viewport" class="star-viewport" @click="onCanvasClick"></div>
    <div v-if="activeNode" class="star-tooltip" :style="tooltipStyle">
      <span class="star-tooltip-badge" :style="{ background: colorOf(activeNode.type) }">{{ activeNode.fileType || 'DOC' }}</span>
      <strong>{{ activeNode.label }}</strong>
      <small>{{ activeNode.chunkCount || 0 }} {{ unitLabel }} · {{ neighborCount(activeNode.id) }} {{ relationLabel }}</small>
    </div>
    <div class="star-controls">
      <button class="star-ctrl" :title="t('knowledgeGraph.star.resetView')" @click="resetView"><Crosshair :size="13" /></button>
      <button class="star-ctrl" :class="{ on: autoRotate }" :title="t('knowledgeGraph.star.autoRotate')" @click="toggleAutoRotate"><RotateCw :size="13" /></button>
    </div>
    <div class="star-legend">
      <span v-for="item in types" :key="item.id" class="star-legend-item">
        <i :style="{ background: colorOf(item.id) }"></i>{{ item.label }}
      </span>
    </div>
  </div>
</template>

<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { Crosshair, RotateCw } from 'lucide-vue-next'

const props = defineProps({
  nodes: { type: Array, default: () => [] },
  edges: { type: Array, default: () => [] },
  positions: { type: Object, default: () => ({}) },
  radius: { type: Number, default: 60 },
  colorOf: { type: Function, required: true },
  selectionColor: { type: String, default: '#FFC53D' },
  colorVersion: { type: Number, default: 0 },
  cohesion: { type: Number, default: 0 }
})
const emit = defineEmits(['node-click'])
const { t } = useI18n()

const types = [
  { id: 'pdf', label: 'PDF' }, { id: 'word', label: 'Word' },
  { id: 'sheet', label: '表格' }, { id: 'slide', label: '演示' },
  { id: 'text', label: '文本' }, { id: 'other', label: '其他' }
]
const unitLabel = computed(() => t('knowledgeGraph.card.chunks', { count: 0 }).replace(/^\d+\s*/, ''))
const relationLabel = computed(() => t('knowledgeGraph.map.relations'))

const host = ref(null)
const viewport = ref(null)
const activeNode = ref(null)
const tooltipStyle = ref({})
const autoRotate = ref(true)

let renderer, scene, camera, controls, labelRenderer
let nodeGroup, edgeGroup
let raf = 0
let resizeObserver = null
let raycaster, pointer
let disposables = []
const sprites = new Map() // id -> sprite
const labelEls = new Map() // id -> HTMLElement
const nodeById = new Map()
const adjacency = new Map()

function neighborCount(id) {
  return (adjacency.get(id)?.size) || 0
}

/** 生成一个径向渐变的发光圆点纹理（中心亮、边缘透明），按类型色染色。 */
function makeGlowTexture() {
  const size = 128
  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size
  const ctx = canvas.getContext('2d')
  const grad = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2)
  grad.addColorStop(0, 'rgba(255,255,255,1)')
  grad.addColorStop(0.18, 'rgba(255,255,255,0.95)')
  grad.addColorStop(0.42, 'rgba(255,255,255,0.35)')
  grad.addColorStop(1, 'rgba(255,255,255,0)')
  ctx.fillStyle = grad
  ctx.fillRect(0, 0, size, size)
  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.SRGBColorSpace
  return texture
}

function nodeSize(node) {
  const n = Number(node.chunkCount) || 1
  return 3.2 + Math.min(4.2, Math.log2(n + 1) * 1.1)
}

function buildAdjacency() {
  adjacency.clear()
  for (const node of props.nodes) adjacency.set(node.id, new Set())
  for (const edge of props.edges) {
    if (adjacency.has(edge.source)) adjacency.get(edge.source).add(edge.target)
    if (adjacency.has(edge.target)) adjacency.get(edge.target).add(edge.source)
  }
}

function clearGraph() {
  for (const group of [nodeGroup, edgeGroup]) {
    if (!group) continue
    while (group.children.length) {
      const child = group.children.pop()
      child.geometry?.dispose?.()
      if (Array.isArray(child.material)) child.material.forEach(m => m.dispose?.())
      else child.material?.dispose?.()
      if (child.element?.parentNode) child.element.parentNode.removeChild(child.element)
    }
  }
  for (const el of labelEls.values()) {
    if (el.parentNode) el.parentNode.removeChild(el)
  }
  sprites.clear()
  labelEls.clear()
  nodeById.clear()
}

function buildGraph() {
  clearGraph()
  buildAdjacency()
  for (const node of props.nodes) nodeById.set(node.id, node)

  const glow = makeGlowTexture()
  disposables.push(glow)

  // 节点：发光 sprite + CSS2D 标签
  for (const node of props.nodes) {
    const coord = props.positions[node.id]
    if (!coord) continue
    const color = new THREE.Color(props.colorOf(node.type))
    const material = new THREE.SpriteMaterial({
      map: glow,
      color,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      opacity: 0.95
    })
    const sprite = new THREE.Sprite(material)
    sprite.position.set(coord[0], coord[1], coord[2])
    const size = nodeSize(node)
    sprite.scale.set(size, size, 1)
    sprite.userData = { id: node.id, baseColor: color.clone(), baseSize: size, labelOffsetY: size * 0.62 }
    nodeGroup.add(sprite)
    sprites.set(node.id, sprite)

    // 标签用独立 DOM 层 + 手动投影，避免引入 CSS2DRenderer 依赖面。
    // labelOffsetY 让标签落在节点下方，不与发光点重叠。
    const label = document.createElement('div')
    label.className = 'star-node-label'
    label.textContent = node.label
    label.dataset.nodeId = node.id
    if (labelRenderer) labelRenderer.appendChild(label)
    labelEls.set(node.id, label)
  }

  // 连线：降密后的可见边，统一淡色、低透明
  const linePositions = []
  for (const edge of props.edges) {
    const a = props.positions[edge.source]
    const b = props.positions[edge.target]
    if (!a || !b) continue
    linePositions.push(a[0], a[1], a[2], b[0], b[1], b[2])
  }
  if (linePositions.length) {
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(linePositions, 3))
    const material = new THREE.LineBasicMaterial({
      color: new THREE.Color('#3c5a72'),
      transparent: true,
      opacity: 0.34,
      depthWrite: false
    })
    edgeGroup.add(new THREE.LineSegments(geometry, material))
  }

  // 相机距离随球半径自适应
  const dist = Math.max(70, props.radius * 3.2)
  camera.position.set(0, 0, dist)
  camera.near = 0.1
  camera.far = dist * 8
  camera.updateProjectionMatrix()
  controls.target.set(0, 0, 0)
  controls.minDistance = Math.max(12, props.radius * 0.6)
  controls.maxDistance = dist * 3
  controls.update()
}

function initScene() {
  if (!viewport.value) return
  const width = viewport.value.clientWidth || 480
  const height = viewport.value.clientHeight || 420
  scene = new THREE.Scene()
  scene.background = new THREE.Color('#070C13')
  camera = new THREE.PerspectiveCamera(52, width / height, 0.1, 2000)

  renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false })
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1))
  renderer.setSize(width, height)
  viewport.value.appendChild(renderer.domElement)

  labelRenderer = document.createElement('div')
  labelRenderer.className = 'star-label-layer'
  viewport.value.appendChild(labelRenderer)

  controls = new OrbitControls(camera, renderer.domElement)
  controls.enableDamping = true
  controls.dampingFactor = 0.08
  controls.rotateSpeed = 0.7
  controls.zoomSpeed = 0.8
  controls.autoRotate = autoRotate.value
  controls.autoRotateSpeed = 0.45
  controls.enablePan = false

  nodeGroup = new THREE.Group()
  edgeGroup = new THREE.Group()
  scene.add(edgeGroup)
  scene.add(nodeGroup)

  raycaster = new THREE.Raycaster()
  pointer = new THREE.Vector2()
  buildGraph()
  animate()
}

function animate() {
  raf = requestAnimationFrame(animate)
  controls.update()
  renderer.render(scene, camera)
  // CSS2D 标签手动投影（不引入 CSS2DRenderer 的完整实现，减少依赖面）
  projectLabels()
}

function projectLabels() {
  const width = viewport.value?.clientWidth || 1
  const height = viewport.value?.clientHeight || 1
  for (const [id, sprite] of sprites) {
    const el = labelEls.get(id)
    if (!el) continue
    const projected = sprite.position.clone()
    projected.y -= (sprite.userData.labelOffsetY || 0)
    const v = projected.project(camera)
    const visible = v.z < 1 && Math.abs(v.x) < 1.15 && Math.abs(v.y) < 1.15
    if (!visible) {
      el.style.display = 'none'
      continue
    }
    el.style.display = ''
    el.style.transform = `translate(-50%, -50%) translate(${(v.x * 0.5 + 0.5) * width}px, ${(-v.y * 0.5 + 0.5) * height}px)`
    el.style.opacity = String(Math.max(0.25, 1 - (v.z + 1) / 2.6))
  }
}

/** 悬停/选中：高亮相邻节点，其余压暗；边由裁判决定。 */
function applyFocus(id) {
  const neighbors = id ? (adjacency.get(id) || new Set()) : null
  for (const [nodeId, sprite] of sprites) {
    const focus = !neighbors || neighbors.has(nodeId) || nodeId === id
    const material = sprite.material
    material.opacity = focus ? 0.98 : 0.16
    const scale = nodeId === id ? sprite.userData.baseSize * 1.5 : sprite.userData.baseSize
    sprite.scale.set(scale, scale, 1)
    material.color.copy(nodeId === id ? new THREE.Color(props.selectionColor) : sprite.userData.baseColor)
    const el = labelEls.get(nodeId)
    if (el) el.classList.toggle('dim', Boolean(neighbors) && !focus)
  }
}

function pick(event) {
  if (!viewport.value || !sprites.size) return null
  const rect = viewport.value.getBoundingClientRect()
  pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1
  pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1
  raycaster.setFromCamera(pointer, camera)
  const hits = raycaster.intersectObjects([...sprites.values()], false)
  return hits.length ? hits[0].object.userData.id : null
}

function onCanvasClick(event) {
  const id = pick(event)
  if (!id) {
    activeNode.value = null
    applyFocus(null)
    return
  }
  activeNode.value = nodeById.get(id) || null
  applyFocus(id)
  emit('node-click', activeNode.value)
  updateTooltip(event)
}

function updateTooltip(event) {
  if (!activeNode.value || !viewport.value) {
    tooltipStyle.value = {}
    return
  }
  const rect = viewport.value.getBoundingClientRect()
  const hostRect = host.value.getBoundingClientRect()
  const x = Math.min(event.clientX - hostRect.left + 14, rect.width - 200)
  const y = Math.min(event.clientY - hostRect.top + 12, rect.height - 80)
  tooltipStyle.value = { left: `${Math.max(8, x)}px`, top: `${Math.max(8, y)}px` }
}

function resetView() {
  if (!camera || !controls) return
  const dist = Math.max(70, props.radius * 3.2)
  camera.position.set(0, 0, dist)
  controls.target.set(0, 0, 0)
  controls.update()
}

function toggleAutoRotate() {
  autoRotate.value = !autoRotate.value
  if (controls) controls.autoRotate = autoRotate.value
}

function onResize() {
  if (!renderer || !viewport.value) return
  const width = viewport.value.clientWidth
  const height = viewport.value.clientHeight
  if (!width || !height) return
  camera.aspect = width / height
  camera.updateProjectionMatrix()
  renderer.setSize(width, height)
}

/** 配色变化：只更新各 sprite 颜色与选中态，不重建几何体。 */
function applyColors() {
  for (const [id, sprite] of sprites) {
    const node = nodeById.get(id)
    const color = new THREE.Color(props.colorOf(node?.type))
    sprite.userData.baseColor = color.clone()
    if (id !== activeNode.value?.id) sprite.material.color.copy(color)
  }
  applyFocus(activeNode.value?.id || null)
}

// 节点/边/坐标变化时重建图（ohino 每次换筛选都会整图重建，数据量可控）。
// colorOf 是函数引用，不列入依赖；配色变化走 applyColors。
watch(
  () => [props.nodes, props.edges, props.positions, props.radius],
  () => {
    if (scene) buildGraph()
  },
  { deep: false }
)
// 用一个数值信号触发配色刷新，父组件在方案切换时递增 colorVersion
watch(() => props.colorVersion, () => { if (scene) applyColors() })
watch(() => props.selectionColor, () => applyFocus(activeNode.value?.id || null))

onMounted(() => {
  initScene()
  if (typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(onResize)
    resizeObserver.observe(viewport.value)
  }
})

onBeforeUnmount(() => {
  cancelAnimationFrame(raf)
  resizeObserver?.disconnect?.()
  controls?.dispose?.()
  clearGraph()
  for (const item of disposables) item?.dispose?.()
  renderer?.dispose?.()
  if (renderer?.domElement?.parentNode) renderer.domElement.parentNode.removeChild(renderer.domElement)
  if (labelRenderer?.parentNode) labelRenderer.parentNode.removeChild(labelRenderer)
})
</script>

<style scoped>
.star-map-host { position: relative; width: 100%; height: 100%; min-height: 360px; background: #070c13; border-radius: var(--radius-md); overflow: hidden; }
.star-viewport { position: absolute; inset: 0; cursor: grab; }
.star-viewport:active { cursor: grabbing; }
.star-viewport :deep(canvas) { display: block; }
.star-label-layer { position: absolute; inset: 0; pointer-events: none; overflow: hidden; }
.star-node-label {
  position: absolute; top: 0; left: 0;
  font-size: 11px; line-height: 1.2; color: #dce8f2; white-space: nowrap;
  text-shadow: 0 1px 3px #000, 0 0 6px #000; pointer-events: none;
  max-width: 140px; overflow: hidden; text-overflow: ellipsis;
}
.star-node-label.dim { opacity: .18 !important; }
.star-empty { position: absolute; inset: 0; display: grid; place-items: center; }
.star-tooltip {
  position: absolute; z-index: 6; max-width: 220px; padding: 9px 12px;
  background: rgba(12, 20, 30, .94); border: 1px solid rgba(120, 160, 190, .3);
  border-radius: 8px; color: #e6eef5; pointer-events: none; box-shadow: 0 8px 24px rgba(0,0,0,.5);
  display: flex; flex-direction: column; gap: 3px;
}
.star-tooltip strong { font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.star-tooltip small { font-size: 10px; color: #90a4b5; }
.star-tooltip-badge { align-self: flex-start; font-size: 9px; font-weight: 700; color: #06121c; padding: 1px 6px; border-radius: 4px; }
.star-controls { position: absolute; top: 10px; right: 10px; display: flex; gap: 6px; z-index: 6; }
.star-ctrl {
  width: 28px; height: 28px; display: grid; place-items: center; cursor: pointer;
  border: 1px solid rgba(120, 160, 190, .3); border-radius: 6px;
  background: rgba(12, 20, 30, .8); color: #9fb4c4;
}
.star-ctrl:hover { color: #e6eef5; border-color: rgba(150, 190, 220, .6); }
.star-ctrl.on { color: #1bd0dc; border-color: #1bd0dc; }
.star-legend {
  position: absolute; left: 10px; bottom: 10px; z-index: 6;
  display: flex; flex-wrap: wrap; gap: 4px 12px; max-width: 70%;
  padding: 6px 10px; background: rgba(7, 12, 19, .72); border-radius: 6px;
}
.star-legend-item { display: inline-flex; align-items: center; gap: 5px; font-size: 10px; color: #aebfcd; }
.star-legend-item i { width: 8px; height: 8px; border-radius: 50%; box-shadow: 0 0 6px currentColor; }
</style>
