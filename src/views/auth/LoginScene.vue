<template>
  <canvas ref="canvasRef" class="auth-scene" aria-hidden="true"></canvas>
</template>

<script setup>
import { onBeforeUnmount, onMounted, ref } from 'vue'

const canvasRef = ref(null)
let rafId = 0
let resizeObserver = null
let themeObserver = null
let onWindowResize = null

onMounted(() => {
  const canvas = canvasRef.value
  if (!canvas) return
  const ctx = canvas.getContext('2d')
  if (!ctx) return

  // 巨构轮播：球面 → 环面 → 起伏平面 → 竖直巨碑。
  // 几何只在切换形态时重算，帧内只做投影与绘制；切换靠整体淡出/淡入，
  // 不做逐点插值，避免把背景变成一场卡顿的变形动画。
  const U = 48
  const V = 26
  const N = U * V
  const HOLD_MS = 7000
  const FADE_MS = 1400
  const ROT_SPEED = 0.000024
  const BUCKETS = 12
  const PULSES = 7
  const dpr = Math.min(window.devicePixelRatio || 1, 1.5)
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches

  const FORMS = [
    // 星球：球面
    (u, v) => {
      const lon = u * Math.PI * 2
      const lat = (v - 0.5) * Math.PI * 0.92
      return [Math.cos(lat) * Math.cos(lon), Math.sin(lat) * 0.95, Math.cos(lat) * Math.sin(lon)]
    },
    // 环形都市：环面
    (u, v) => {
      const a = u * Math.PI * 2
      const b = v * Math.PI * 2
      const R = 0.74
      const r = 0.32
      return [
        (R + r * Math.cos(b)) * Math.cos(a),
        r * Math.sin(b) * 1.05,
        (R + r * Math.cos(b)) * Math.sin(a)
      ]
    },
    // 城市平原：起伏网格
    (u, v) => {
      const x = (u - 0.5) * 2.5
      const z = (v - 0.5) * 2.5
      const y = Math.sin(x * 2.3) * 0.14 + Math.cos(z * 2.1 + x * 1.2) * 0.12 - 0.15
      return [x, y, z]
    },
    // 波动巨碑：竖直巨墙
    (u, v) => {
      const x = (u - 0.5) * 2.3
      const y = (v - 0.5) * 1.5
      const z = Math.sin(x * 2.8 + y * 1.6) * 0.22
      return [x, y, z]
    }
  ]
  const CLOSED = [true, true, false, false]

  let dark = document.documentElement.dataset.theme === 'dark'
  let w = 0
  let h = 0
  let last = -1
  let cachedForm = -1

  const pu = new Float32Array(N)
  const pv = new Float32Array(N)
  for (let j = 0; j < V; j++) {
    for (let i = 0; i < U; i++) {
      const k = j * U + i
      pu[k] = i / U
      pv[k] = j / (V - 1)
    }
  }

  // 邻接边：平面/曲面共享的网格关系。
  const edgeList = []
  for (let j = 0; j < V; j++) {
    for (let i = 0; i < U; i++) {
      const a = j * U + i
      if (i < U - 1) edgeList.push(a, a + 1)
      if (j < V - 1) edgeList.push(a, a + U)
    }
  }
  const edges = new Int32Array(edgeList)

  // u 方向首尾回绕：球面与环面需要，摊平形态画它会横穿画面。
  const wrapList = []
  for (let j = 0; j < V; j++) wrapList.push(j * U + U - 1, j * U)
  const wrapEdges = new Int32Array(wrapList)

  const adj = Array.from({ length: N }, () => [])
  for (let e = 0; e < edges.length; e += 2) {
    const a = edges[e]
    const b = edges[e + 1]
    adj[a].push(b)
    adj[b].push(a)
  }

  const fx = new Float32Array(N)
  const fy = new Float32Array(N)
  const fz = new Float32Array(N)
  const px = new Float32Array(N)
  const py = new Float32Array(N)
  const depth = new Float32Array(N)
  const buckets = Array.from({ length: BUCKETS }, () => [])

  function fillForm(index) {
    const map = FORMS[index]
    for (let k = 0; k < N; k++) {
      const point = map(pu[k], pv[k])
      fx[k] = point[0]
      fy[k] = point[1]
      fz[k] = point[2]
    }
    cachedForm = index
  }

  function smoothstep(t) {
    return t * t * (3 - 2 * t)
  }

  // 确定性伪随机：同一台机器每次看到的脉冲节奏一致，不闪烁。
  let seed = 20261208
  const rnd = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed / 4294967296
  }

  function spawn(pulse, initial) {
    const from = (rnd() * N) | 0
    const list = adj[from]
    pulse.from = from
    pulse.to = list[(rnd() * list.length) | 0]
    pulse.t = 0
    pulse.speed = 0.00042 + rnd() * 0.00048
    pulse.delay = initial ? rnd() * 2800 : 800 + rnd() * 4200
    pulse.fade = 0
    pulse.dying = false
  }

  const pulses = []
  for (let i = 0; i < PULSES; i++) {
    const pulse = {}
    spawn(pulse, true)
    pulses.push(pulse)
  }

  function advancePulse(pulse, dt) {
    if (pulse.delay > 0) {
      pulse.delay -= dt
      return
    }
    if (pulse.dying) {
      pulse.fade -= dt / 340
      if (pulse.fade <= 0) spawn(pulse, false)
      return
    }

    pulse.fade = Math.min(1, pulse.fade + dt / 300)
    pulse.t += pulse.speed * dt
    while (pulse.t >= 1) {
      pulse.t -= 1
      const prev = pulse.from
      const cur = pulse.to
      const straight = cur + (cur - prev)
      const list = adj[cur]
      let next
      if (list.includes(straight) && rnd() < 0.72) {
        next = straight
      } else {
        const candidates = list.filter((n) => n !== prev)
        next = candidates.length ? candidates[(rnd() * candidates.length) | 0] : cur
      }
      pulse.from = cur
      pulse.to = next
      if (rnd() < 0.05) {
        pulse.dying = true
        break
      }
    }
  }

  function ink(alpha) {
    return dark ? `rgba(255,255,255,${alpha})` : `rgba(23,28,39,${alpha})`
  }

  function draw(now) {
    const dt = last < 0 ? 16 : Math.min(50, now - last)
    last = now

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, w, h)
    if (!w || !h) {
      if (!reduced) rafId = requestAnimationFrame(draw)
      return
    }

    // 淡出期间脉冲仍在走，切换回来时不会像刚重生。
    if (!reduced) {
      for (let i = 0; i < pulses.length; i++) advancePulse(pulses[i], dt)
    }

    const cycle = HOLD_MS + FADE_MS * 2
    const total = FORMS.length * cycle
    const tt = reduced ? FADE_MS + HOLD_MS / 2 : now % total
    const slot = Math.floor(tt / cycle)
    const tc = tt - slot * cycle
    if (slot !== cachedForm) fillForm(slot)

    let vis
    if (tc < FADE_MS) vis = smoothstep(tc / FADE_MS)
    else if (tc < FADE_MS + HOLD_MS) vis = 1
    else vis = 1 - smoothstep((tc - FADE_MS - HOLD_MS) / FADE_MS)

    if (vis <= 0.004) {
      if (!reduced) rafId = requestAnimationFrame(draw)
      return
    }

    const ry = reduced ? 0.6 : now * ROT_SPEED
    const sinY = Math.sin(ry)
    const cosY = Math.cos(ry)
    const sinX = Math.sin(0.4)
    const cosX = Math.cos(0.4)

    // 巨物应当出画；浮现时带一点由小到大的生长感。
    const scale = Math.max(w, h) * 0.62 * (0.96 + 0.04 * vis)
    const cx = w * 0.5
    const cy = h * 0.66

    for (let k = 0; k < N; k++) {
      let x = fx[k]
      let y = fy[k]
      let z = fz[k]
      const x1 = x * cosY + z * sinY
      const z1 = -x * sinY + z * cosY
      const y1 = y * cosX - z1 * sinX
      const z2 = y * sinX + z1 * cosX
      x = x1
      y = y1
      z = z2
      const persp = 2.6 / (2.6 - z * 0.9)
      px[k] = cx + x * scale * persp
      py[k] = cy - y * scale * persp
      depth[k] = Math.min(1, Math.max(0, (z + 1.15) / 2.1))
    }

    ctx.globalAlpha = vis

    // 线：极淡的墨色，一次描边。
    ctx.lineWidth = 1
    ctx.strokeStyle = ink(0.045)
    ctx.beginPath()
    for (let e = 0; e < edges.length; e += 2) {
      const a = edges[e]
      const b = edges[e + 1]
      ctx.moveTo(px[a], py[a])
      ctx.lineTo(px[b], py[b])
    }
    if (CLOSED[slot]) {
      for (let e = 0; e < wrapEdges.length; e += 2) {
        const a = wrapEdges[e]
        const b = wrapEdges[e + 1]
        ctx.moveTo(px[a], py[a])
        ctx.lineTo(px[b], py[b])
      }
    }
    ctx.stroke()

    // 点：按深度分桶，近处更深、更大。
    for (let b = 0; b < BUCKETS; b++) buckets[b].length = 0
    for (let k = 0; k < N; k++) {
      buckets[Math.min(BUCKETS - 1, (depth[k] * BUCKETS) | 0)].push(k)
    }
    for (let b = 0; b < BUCKETS; b++) {
      const list = buckets[b]
      if (!list.length) continue
      const t = b / (BUCKETS - 1)
      ctx.fillStyle = ink(0.1 + t * 0.34)
      ctx.beginPath()
      for (let n = 0; n < list.length; n++) {
        const k = list[n]
        const r = 0.8 + depth[k] * 1.1
        ctx.rect(px[k] - r, py[k] - r, r * 2, r * 2)
      }
      ctx.fill()
    }

    // 光脉冲：沿网格边缓慢传导，保持低亮度，不与前景抢注意力。
    if (!reduced) {
      ctx.strokeStyle = ink(0.5)
      ctx.fillStyle = ink(0.85)
      ctx.lineWidth = 1.2
      for (let i = 0; i < pulses.length; i++) {
        const pulse = pulses[i]
        if (pulse.delay > 0 || pulse.fade <= 0) continue
        const cur = pulse.from
        const hx = px[cur] + (px[pulse.to] - px[cur]) * pulse.t
        const hy = py[cur] + (py[pulse.to] - py[cur]) * pulse.t
        const base = vis * pulse.fade * (0.35 + depth[cur] * 0.65)
        ctx.globalAlpha = base * 0.24
        ctx.beginPath()
        ctx.moveTo(px[cur], py[cur])
        ctx.lineTo(hx, hy)
        ctx.stroke()
        ctx.globalAlpha = base * 0.8
        ctx.beginPath()
        ctx.arc(hx, hy, 1.4, 0, Math.PI * 2)
        ctx.fill()
      }
    }

    ctx.globalAlpha = 1
    if (!reduced) rafId = requestAnimationFrame(draw)
  }

  function resize() {
    w = canvas.clientWidth || window.innerWidth
    h = canvas.clientHeight || window.innerHeight
    canvas.width = Math.max(1, Math.round(w * dpr))
    canvas.height = Math.max(1, Math.round(h * dpr))
    if (reduced) draw(0)
  }

  resize()
  if (typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(resize)
    resizeObserver.observe(canvas)
  } else {
    onWindowResize = resize
    window.addEventListener('resize', onWindowResize)
  }

  themeObserver = new MutationObserver(() => {
    dark = document.documentElement.dataset.theme === 'dark'
    if (reduced) draw(0)
  })
  themeObserver.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-theme']
  })

  if (!reduced) rafId = requestAnimationFrame(draw)
})

onBeforeUnmount(() => {
  if (rafId) cancelAnimationFrame(rafId)
  resizeObserver?.disconnect()
  themeObserver?.disconnect()
  if (onWindowResize) window.removeEventListener('resize', onWindowResize)
})
</script>

<style scoped>
.auth-scene {
  position: absolute;
  inset: 0;
  display: block;
  width: 100%;
  height: 100%;
  pointer-events: none;
}
</style>
