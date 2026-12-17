/**
 * 内置工具：营造实时施工（build_in_construction）
 * ============================================================
 * AI 把一份结构化成果（报表、看板、数据模型、知识图谱等）在「营造」画布上
 * 一边产出一边画出来——工具把组件逐条以 construction-op 事件推给渲染层，
 * 画布随事件实时生长，而不是等整份蓝图生成后回放。
 *
 * 安全约束（与前端 COMPONENT_CATALOG 对齐）：
 *  - 只接受目录内的 component 类型，白名单外一律拒绝；
 *  - props 只透传白名单字段，坐标/尺寸限有限数值与合理范围；
 *  - 单次组件数量与内容长度设上限，避免一次刷屏。
 *
 * 该工具不改变任何业务数据，只向渲染层推送展示事件；无 mainWindow 时静默降级。
 */

import { z } from 'zod'
import { registerTool } from '../registry.js'

// 与 src/views/construction/blueprint.js 的 COMPONENT_CATALOG 保持一致
const COMPONENT_CATALOG = new Set([
  'DataModelCard', 'RelationEdge',
  'PageCard', 'FlowColumn', 'FlowCard', 'FlowEdge', 'GhostCard',
  'GraphNode', 'GraphEdge', 'DocCard',
  'MetricCard', 'ChartCard', 'ReportTable'
])

const MAX_COMPONENTS = 40
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// props 白名单：只保留渲染器认识的字段，杜绝任意注入
const PROP_KEYS = new Set([
  'id', 'name', 'code', 'type', 'title', 'subtitle', 'label', 'value', 'delta', 'trend',
  'x', 'y', 'width', 'height', 'fields', 'columns', 'rows', 'bars', 'slices',
  'kind', 'from', 'to', 'fromSide', 'toSide', 'edgeKind', 'summary', 'desc', 'content',
  'tags', 'status', 'icon', 'color'
])

function sanitizeProps(raw, component) {
  const out = {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out
  for (const [key, value] of Object.entries(raw)) {
    if (!PROP_KEYS.has(key)) continue
    if (['x', 'y', 'width', 'height'].includes(key)) {
      const n = Number(value)
      out[key] = Number.isFinite(n) ? Math.max(0, Math.min(4000, Math.round(n))) : 0
    } else if (['fields', 'columns', 'rows', 'bars', 'slices', 'tags'].includes(key)) {
      if (Array.isArray(value)) out[key] = value.slice(0, 40)
    } else if (['id', 'name', 'code', 'type', 'title', 'subtitle', 'label', 'value', 'delta', 'trend', 'kind', 'from', 'to', 'fromSide', 'toSide', 'edgeKind', 'summary', 'desc', 'content', 'icon', 'color', 'status'].includes(key)) {
      if (value != null) out[key] = String(value).slice(0, 500)
    }
  }
  if (!out.id) out.id = `${component.toLowerCase()}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
  return out
}

const componentSchema = z.object({
  component: z.string().describe('组件类型，必须是目录内的类型之一'),
  stageId: z.string().optional().describe('所属阶段 id，用于左侧进度叙事'),
  viewId: z.string().optional().describe('画面视图 id，用于切换画布视图'),
  action: z.string().optional().describe('正在做的动作标签，如「写指标」「画趋势图」'),
  props: z.record(z.any()).describe('组件属性：标题、数值、坐标 x/y/width/height、字段/数据等')
})

const schema = z.object({
  request: z.string().optional().describe('本次构建的需求描述，显示在营造页顶部'),
  views: z.array(z.object({
    id: z.string(),
    title: z.string(),
    count: z.number().optional()
  })).optional().describe('画布视图切换条，如数据模型/页面/看板/明细'),
  stages: z.array(z.object({
    id: z.string(),
    title: z.string(),
    viewId: z.string().optional(),
    detail: z.string().optional(),
    items: z.array(z.object({ id: z.string(), label: z.string() })).optional()
  })).optional().describe('左侧阶段叙事树，按施工顺序排列'),
  components: z.array(componentSchema).describe('要画出的组件，按期望的施工顺序排列'),
  paceMs: z.number().optional().describe('每个组件的施工间隔毫秒，默认 220；设为 0 则瞬间全部画出')
})

async function handler(args, ctx) {
  const {
    request = '', views = [], stages = [], components = [], paceMs = 220
  } = args || {}

  const sink = ctx.construction
  if (!sink) return '营造施工通道不可用（当前会话未挂载 construction sink）。'

  // 白名单校验
  const rejected = components.filter((c) => !COMPONENT_CATALOG.has(c.component))
  const accepted = components.filter((c) => COMPONENT_CATALOG.has(c.component)).slice(0, MAX_COMPONENTS)
  if (!accepted.length && rejected.length) {
    return `营造施工失败：组件类型均不在目录内（收到 ${[...new Set(rejected.map((c) => c.component))].join(', ')}）。可用类型：${[...COMPONENT_CATALOG].join(', ')}`
  }

  sink.begin(request || 'AI 正在构建应用', views)

  // 先铺设阶段叙事（左侧树），一次性完成
  if (stages.length) {
    const plan = {
      request: request || '',
      stages: stages.map((s) => ({
        id: s.id,
        title: s.title,
        viewId: s.viewId || views[0]?.id || '',
        detail: s.detail || '',
        status: 'active',
        items: (s.items || []).map((it) => ({ id: it.id, label: it.label, status: 'pending' }))
      }))
    }
    sink.op({ op: 'setPlan', plan, views })
  }

  // 逐组件施工：带节奏地推到画布，画面实时生长
  const pace = Math.max(0, Math.min(2000, Number(paceMs) || 0))
  const built = []
  for (let i = 0; i < accepted.length; i++) {
    const c = accepted[i]
    const props = sanitizeProps(c.props, c.component)
    const opId = `live-${Date.now()}-${i}`
    sink.op({
      op: 'addComponent',
      id: opId,
      stageId: c.stageId || stages[0]?.id || '',
      viewId: c.viewId || views[0]?.id || '',
      component: c.component,
      props,
      action: c.action || `生成${c.component}`
    })
    built.push(c.component)
    if (pace && i < accepted.length - 1) await sleep(pace)
  }

  sink.ok(`已在营造画布实时画出 ${built.length} 个组件。`)

  const skipNote = rejected.length ? `\n（已忽略 ${rejected.length} 个目录外组件：${[...new Set(rejected.map((c) => c.component))].join(', ')}）` : ''
  return `已在「营造」画布实时施工：${built.length} 个组件（${[...new Set(built)].join('、')}）。用户可切到营造页查看画面逐步生长。${skipNote}`
}

registerTool({
  name: 'build_in_construction',
  description:
    '在「营造」画布上把结构化成果实时画出来。当你需要为用户构建一个报表看板、数据模型、页面原型、审批流程或知识图谱，并且希望用户能看到你一边分析一边把成果逐步画出来时，使用本工具。' +
    '传入 views（视图切换条）、stages（左侧阶段叙事）、components（要画的组件数组，按施工顺序），画布会随组件到达实时生长。' +
    '可用组件类型：DataModelCard、RelationEdge、PageCard、FlowColumn、FlowCard、FlowEdge、GhostCard、GraphNode、GraphEdge、DocCard、MetricCard、ChartCard、ReportTable。' +
    '每个组件需给出 component、props（含 x/y/width/height 坐标与业务数据），可选 stageId/viewId/action。' +
    '本工具只做可视化展示，不修改任何业务数据。',
  schema,
  handler,
  meta: { requireApproval: false }
})
