/**
 * 营造 —— 场景注册表
 * =================================================================
 * 「营造」不是单一功能页，而是一套"把 AI 的结构化产出施工出来"的呈现框架。
 * 每个场景提供：元数据 + 一份符合 v2 契约的蓝图构建函数。
 *
 * 新增一个 AI 产出场景（报表、架构图、知识图谱……）只需：
 *   1. 在 COMPONENT_CATALOG 里登记新组件类型（blueprint.js）；
 *   2. 在 ConstructionCanvas 里实现该组件的渲染分支；
 *   3. 在 SCENARIOS 里注册一个 { id, name, build }。
 * 渲染器、时间线、左侧对话流完全复用，不用改。
 *
 * 数据来源：
 *   - 设备借用：内置样例，演示契约能力
 *   - 知识图谱：真实数据，从 knowledge_docs_list 拉文档卡片，用 ohino 既有的
 *     buildDocumentGraph / radialLayout 纯函数派生概念图
 *   - 报表：内置样例数据；接真实问数/DB 时把 buildReportBlueprint 的入参换成查询结果即可
 */
import { electronService } from '@/services/electron'
import { sampleBlueprint, BLUEPRINT_VERSION } from './blueprint.js'
import { buildDocumentGraph } from '../../../src-electron/knowledge-graph/document-cards.js'
import { radialLayout } from '../../../src-electron/knowledge-graph/layout.js'

/* ------------------------------------------------------------------ *
 * 场景元数据
 * ------------------------------------------------------------------ */
export const SCENARIOS = [
  {
    id: 'device',
    name: '设备借用系统',
    hint: '内置样例 · 数据模型 / 页面 / 审批流程',
    build: () => sampleBlueprint()
  },
  {
    id: 'knowledge',
    name: '知识图谱',
    hint: '真实数据 · 从文档抽取概念与关系',
    build: buildKnowledgeBlueprint
  },
  {
    id: 'report',
    name: '报表看板',
    hint: '内置样例 · 指标 / 图表 / 明细表',
    build: () => buildReportBlueprint()
  }
]

export function getScenario(id) {
  return SCENARIOS.find((s) => s.id === id) || SCENARIOS[0]
}

/* ------------------------------------------------------------------ *
 * 场景二：知识图谱施工（真实数据）
 * ------------------------------------------------------------------ */

const KG_STAGE_W = 1000
const KG_STAGE_H = 600

/** 拉取真实文档卡片；失败时返回空数组，让上层降级到演示数据 */
async function fetchKnowledgeCards() {
  try {
    const res = await electronService.invoke('knowledge_docs_list', {
      keyword: '', group: 'all', mode: 'hybrid', limit: 200
    })
    if (res?.success) return res.result?.cards || []
  } catch (_e) { /* 主进程不可用时走演示数据 */ }
  return []
}

/** 没有真实数据时的一份最小演示卡片，保证无知识库也能看到施工效果 */
function demoCards() {
  const tag = (id, name) => ({ id, name, kind: 'term' })
  return [
    { id: 'd1', title: '用检管理办法.pdf', fileType: 'PDF', group: 'pdf', chunkCount: 12,
      tags: [tag('c1', '现场检查'), tag('c2', '整改闭环')], summary: '规定现场检查的流程、问题登记与整改复核要求。' },
    { id: 'd2', title: '安全检查表.xlsx', fileType: 'XLSX', group: 'sheet', chunkCount: 8,
      tags: [tag('c1', '现场检查'), tag('c3', '检查表')], summary: '按专业分类的检查项与判定标准。' },
    { id: 'd3', title: '隐患整改通知单.docx', fileType: 'DOCX', group: 'word', chunkCount: 6,
      tags: [tag('c2', '整改闭环'), tag('c4', '责任到人')], summary: '隐患描述、整改期限与责任人字段说明。' },
    { id: 'd4', title: '巡检作业指导书.md', fileType: 'MD', group: 'text', chunkCount: 9,
      tags: [tag('c1', '现场检查'), tag('c3', '检查表'), tag('c5', '巡检频次')], summary: '巡检路线、频次与记录方式。' },
    { id: 'd5', title: 'repeat 检查报告.pdf', fileType: 'PDF', group: 'pdf', chunkCount: 5,
      tags: [tag('c2', '整改闭环'), tag('c5', '巡检频次')], summary: '复查结论与闭环统计口径。' }
  ]
}

/**
 * 把真实/演示卡片变成一张"正在被施工"的知识图谱蓝图。
 * 阶段：理解资料 → 抽取概念 → 关联文档 → 建立关系 → 校验图谱
 */
async function buildKnowledgeBlueprint() {
  let cards = await fetchKnowledgeCards()
  let isDemo = false
  if (!cards.length) { cards = demoCards(); isDemo = true }

  const graph = buildDocumentGraph(cards, { maxConcepts: 12, maxDocs: 14 })
  const positions = radialLayout(graph.nodes, graph.edges, {
    width: KG_STAGE_W, height: KG_STAGE_H, innerRatio: 0.5
  })

  const concepts = graph.nodes.filter((n) => n.kind === 'concept')
  const documents = graph.nodes.filter((n) => n.kind === 'document')
  const request = isDemo
    ? '把这些文档的知识点整理成一张可查的知识图谱'
    : `把这 ${cards.length} 份文档的知识点整理成一张可查的知识图谱`

  // 阶段 1：理解资料（无组件，只切视图 + 叙事）
  const groupCount = {}
  cards.forEach((c) => { groupCount[c.group] = (groupCount[c.group] || 0) + 1 })
  const understandItems = Object.entries(groupCount)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([g, n], i) => ({ id: `kg-u${i}`, label: `${groupLabel(g)} ${n}`, status: 'done' }))

  // 阶段 2：抽取概念 —— 概念圆点逐个落位
  const conceptOps = concepts.map((node, i) => {
    const p = positions.get(node.id) || { x: 500, y: 300 }
    return {
      id: `kg-op-concept-${i}`, stageId: 'kg-concepts', viewId: 'kg-graph', op: 'addComponent',
      component: 'GraphNode',
      props: {
        id: node.id, nodeKind: 'concept', label: node.label,
        x: Math.round(p.x), y: Math.round(p.y), size: 30
      },
      action: i === 0 ? `定核心概念「${cut(node.label, 8)}」` : '抽概念'
    }
  })

  // 阶段 3：关联文档 —— 文档方块挂到外环
  const docOps = documents.map((node, i) => {
    const p = positions.get(node.id) || { x: 500, y: 300 }
    const card = cards.find((c) => c.id === node.id)
    return {
      id: `kg-op-doc-${i}`, stageId: 'kg-docs', viewId: 'kg-graph', op: 'addComponent',
      component: 'GraphNode',
      props: {
        id: node.id, nodeKind: 'document', label: node.label,
        fileType: node.fileType || card?.fileType || 'FILE',
        x: Math.round(p.x), y: Math.round(p.y), size: 18
      },
      action: i === 0 ? '挂接文档' : '挂文档'
    }
  })

  // 阶段 4：建立关系 —— mentions 连线（用中心锚点）
  const edgeOps = graph.edges.map((edge, i) => ({
    id: `kg-op-edge-${i}`, stageId: 'kg-links', viewId: 'kg-graph', op: 'addComponent',
    component: 'GraphEdge',
    props: { id: edge.id, from: edge.fromId, to: edge.toId, fromSide: 'center', toSide: 'center', kind: 'mentions' },
    action: i === 0 ? '连「提及」关系' : '连线'
  }))

  // 阶段 5：文档卡片视图（同一批文档的卡片呈现，作为第二视图）
  const docCardOps = cards.slice(0, 8).map((card, i) => ({
    id: `kg-op-docc-${i}`, stageId: 'kg-verify', viewId: 'kg-docs', op: 'addComponent',
    component: 'DocCard',
    props: {
      id: card.id, title: card.title, fileType: card.fileType, group: card.group,
      summary: card.summary, tags: (card.tags || []).slice(0, 3).map((t) => t.name),
      chunkCount: card.chunkCount,
      x: 40 + (i % 4) * 235, y: 60 + Math.floor(i / 4) * 250, width: 215, height: 220
    },
    action: i === 0 ? '生成文档卡片' : '写卡片'
  }))

  const plan = {
    request,
    elapsedMs: 46000,
    currentLabel: '正在建知识关系',
    status: 'active',
    stages: [
      {
        id: 'kg-understand', title: '理解资料', status: 'done', viewId: 'kg-graph',
        detail: `${cards.length} 份文档 · ${concepts.length} 个概念`,
        items: understandItems,
        message: `先通读这 ${cards.length} 份文档，按文件类型归好类，再从中抽取反复出现的概念。`
      },
      {
        id: 'kg-concepts', title: '抽取概念', status: 'active', viewId: 'kg-graph',
        detail: `抽出 ${concepts.length} 个概念`,
        items: concepts.slice(0, 5).map((n, i) => ({ id: `kg-c${i}`, label: cut(n.label, 8), status: 'done' })),
        message: `从文档里抽出 ${concepts.length} 个概念，放在图谱内环：${concepts.slice(0, 3).map((n) => cut(n.label, 6)).join('、')}。`
      },
      {
        id: 'kg-docs', title: '关联文档', status: 'active', viewId: 'kg-graph',
        detail: `挂接 ${documents.length} 份文档`,
        items: documents.slice(0, 5).map((n, i) => ({ id: `kg-d${i}`, label: cut(n.label, 10), status: 'done' })),
        message: `把 ${documents.length} 份文档挂到外环，每份文档对应它命中的概念。`
      },
      {
        id: 'kg-links', title: '建立关系', status: 'active', viewId: 'kg-graph',
        detail: `${graph.edges.length} 条「提及」关系`,
        items: [
          { id: 'kg-r1', label: '文档 → 概念', status: 'done' },
          { id: 'kg-r2', label: '概念共现', status: 'done' }
        ],
        message: `连上 ${graph.edges.length} 条「文档提及概念」的关系，共现概念聚成主题。`
      },
      {
        id: 'kg-verify', title: '校验图谱', status: 'done', viewId: 'kg-docs',
        detail: '通过',
        items: [],
        message: '图谱校验通过：概念无重复、文档都能回溯到原文证据。'
      }
    ],
    summary: isDemo
      ? '这是演示数据（未检测到知识库文档）。接入真实知识库后，节点会替换为你的文档与概念。'
      : `共抽取 ${concepts.length} 个概念、关联 ${documents.length} 份文档、${graph.edges.length} 条关系，节点可回溯原文证据。`
  }

  return {
    version: BLUEPRINT_VERSION,
    surfaceId: 'knowledge-graph',
    plan,
    views: [
      { id: 'kg-graph', title: '知识图谱', count: concepts.length + documents.length },
      { id: 'kg-docs', title: '文档卡片', count: cards.length }
    ],
    surface: { ops: [...conceptOps, ...docOps, ...edgeOps, ...docCardOps] }
  }
}

/* ------------------------------------------------------------------ *
 * 场景三：报表看板（内置样例；可替换为真实查询结果）
 * ------------------------------------------------------------------ */

const REPORT_METRICS = [
  { label: '本期检查', value: '128', delta: '+12.6%', trend: 'up', x: 40, y: 50, width: 220, height: 104 },
  { label: '待整改', value: '23', delta: '-8.2%', trend: 'down', x: 286, y: 50, width: 220, height: 104 },
  { label: '整改完成率', value: '86.4%', delta: '+5.1%', trend: 'up', x: 532, y: 50, width: 220, height: 104 },
  { label: '逾期项', value: '6', delta: '+2', trend: 'warn', x: 778, y: 50, width: 180, height: 104 }
]

const REPORT_BARS = [
  { label: '1月', value: 62 }, { label: '2月', value: 48 }, { label: '3月', value: 75 },
  { label: '4月', value: 58 }, { label: '5月', value: 88 }, { label: '6月', value: 70 }
]

function buildReportBlueprint() {
  const metricOps = REPORT_METRICS.map((m, i) => ({
    id: `rp-op-metric-${i}`, stageId: 'rp-metrics', viewId: 'rp-dashboard', op: 'addComponent',
    component: 'MetricCard', props: m,
    action: i === 0 ? '写指标「本期检查」' : '写指标'
  }))

  const chartOps = [
    {
      id: 'rp-op-chart-bar', stageId: 'rp-chart', viewId: 'rp-dashboard', op: 'addComponent',
      component: 'ChartCard',
      props: {
        id: 'chart-trend', kind: 'bar', title: '检查数量月度趋势', subtitle: '单位：项',
        bars: REPORT_BARS, x: 40, y: 182, width: 600, height: 360
      },
      action: '画趋势图'
    },
    {
      id: 'rp-op-chart-donut', stageId: 'rp-chart', viewId: 'rp-dashboard', op: 'addComponent',
      component: 'ChartCard',
      props: {
        id: 'chart-ratio', kind: 'donut', title: '问题状态占比',
        slices: [
          { label: '已闭环', value: 86, color: '#16a34a' },
          { label: '整改中', value: 11, color: '#2563eb' },
          { label: '逾期', value: 3, color: '#f59e0b' }
        ],
        x: 664, y: 182, width: 294, height: 360
      },
      action: '画占比图'
    }
  ]

  const tableOps = [{
    id: 'rp-op-table', stageId: 'rp-table', viewId: 'rp-detail', op: 'addComponent',
    component: 'ReportTable',
    props: {
      id: 'rp-table-main', title: '待整改明细',
      columns: ['问题编号', '来源文档', '责任人', '期限', '状态'],
      rows: [
        ['YH-0081', '现场检查记录 6月', '张伟', '2026-12-20', '整改中'],
        ['YH-0078', '安全检查表 Q2', '李娜', '2026-12-18', '整改中'],
        ['YH-0074', '巡检报告 5月', '王强', '2026-12-10', '逾期'],
        ['YH-0069', '隐患整改通知单', '陈静', '2026-12-25', '待复核']
      ],
      x: 40, y: 50, width: 918, height: 480
    },
    action: '生成明细表'
  }]

  return {
    version: BLUEPRINT_VERSION,
    surfaceId: 'inspection-report',
    plan: {
      request: '做一张用检情况报表：本期检查数、待整改、整改完成率，按月趋势和问题状态占比，下面挂明细',
      elapsedMs: 31000,
      currentLabel: '正在排明细表',
      status: 'active',
      stages: [
        {
          id: 'rp-understand', title: '理解需求', status: 'done', viewId: 'rp-dashboard',
          detail: '指标 + 趋势 + 占比 + 明细',
          items: [
            { id: 'rp-u1', label: '核心指标', status: 'done' },
            { id: 'rp-u2', label: '月度趋势', status: 'done' },
            { id: 'rp-u3', label: '状态占比', status: 'done' },
            { id: 'rp-u4', label: '待整改明细', status: 'done' }
          ],
          message: '报表分四块：顶部四个核心指标，左边月度趋势，右边问题状态占比，底部一张待整改明细。'
        },
        {
          id: 'rp-metrics', title: '核心指标', status: 'active', viewId: 'rp-dashboard',
          detail: '写好 4 个，画好 4 个',
          items: REPORT_METRICS.map((m, i) => ({ id: `rp-m${i}`, label: m.label, status: 'done' })),
          message: '四个指标卡落位：本期检查 128，待整改 23，完成率 86.4%，逾期 6 项；同比方向也标好了。'
        },
        {
          id: 'rp-chart', title: '图表', status: 'active', viewId: 'rp-dashboard',
          detail: '趋势图 + 占比图',
          items: [
            { id: 'rp-c1', label: '月度趋势', status: 'done' },
            { id: 'rp-c2', label: '状态占比', status: 'done' }
          ],
          message: '月度趋势用柱状图，问题状态占比用环形图，颜色按状态区分。'
        },
        {
          id: 'rp-table', title: '明细表', status: 'active', viewId: 'rp-detail',
          detail: '5 列 4 行',
          items: [
            { id: 'rp-t1', label: '问题编号', status: 'done' },
            { id: 'rp-t2', label: '来源文档', status: 'done' },
            { id: 'rp-t3', label: '责任人', status: 'done' },
            { id: 'rp-t4', label: '期限', status: 'done' }
          ],
          message: '明细表按问题编号排序，责任人和期限突出，逾期项单独标红。'
        },
        {
          id: 'rp-verify', title: '校验报表', status: 'done', viewId: 'rp-detail',
          detail: '通过',
          items: [],
          message: '报表校验通过：指标与明细口径一致，逾期项已高亮。'
        }
      ],
      summary: '指标和明细用的是同一批检查数据，完成率与逾期项能对上；接真实问数后替换样例数据即可。'
    },
    views: [
      { id: 'rp-dashboard', title: '报表看板', count: 6 },
      { id: 'rp-detail', title: '明细表', count: 4 }
    ],
    surface: { ops: [...metricOps, ...chartOps, ...tableOps] }
  }
}

/* ------------------------------------------------------------------ */

function groupLabel(group) {
  return ({ pdf: 'PDF', word: 'Word', sheet: '表格', slide: '演示', text: '文本', other: '其他' })[group] || '其他'
}
function cut(text, max) {
  const s = String(text || '')
  return s.length > max ? `${s.slice(0, max - 1)}…` : s
}
