/**
 * 营造 —— 声明式蓝图契约 v2
 *
 * 一份蓝图 = plan（左侧执行叙事）+ surface.opLogs（右侧画布的分阶段施工日志）+ views（画布顶部的视图切换）。
 * 目标：AI 逐步"画"出一个设备借用管理系统，画布在 数据模型 / 页面 / 审批流程 / 预览 之间切换，
 * 每个阶段都能看到真实结构的生长（卡片、字段、连线），而不只是文字进度。
 *
 * 契约要点：
 *  - Agent 只产出纯 JSON，渲染器不执行代码；
 *  - opLogs 按 stageId 分组，播放器按 stage 顺序推进，stage 内并行播完；
 *  - surface 的组件目录固定（COMPONENT_CATALOG），渲染器只认目录内的类型；
 *  - 所有坐标是画布逻辑坐标（1000×600 的舞台），渲染器负责缩放适配。
 */

export const BLUEPRINT_VERSION = 2

/** 组件目录：安全边界，渲染器只认这些类型 */
export const COMPONENT_CATALOG = {
  DataModelCard: '数据模型表卡片（表名 + 字段列表）',
  RelationEdge: '表关系连线',
  PageCard: '页面原型卡片（列表页 / 表单页）',
  FlowColumn: '审批泳道列',
  FlowCard: '流程节点卡片',
  FlowEdge: '流程连线',
  GhostCard: '虚线占位卡片',
  GraphNode: '知识图谱节点（概念圆点 / 文档方块）',
  GraphEdge: '知识图谱连线',
  DocCard: '文档卡片（标题 / 摘要 / 标签）',
  MetricCard: '报表指标卡（数值 + 同比）',
  ChartCard: '报表图表卡（柱状 / 折线 / 占比）',
  ReportTable: '报表明细表'
}

export const STEP_STATUS = ['done', 'active', 'pending']

/** 左侧阶段叙事：把"正在做什么"和画布里的 opLog 用 stageId 绑定 */
function samplePlan() {
  return {
    request: '做一个设备借用管理：设备台账、借用单带明细、归还登记，借用要部门经理审批',
    elapsedMs: 38000,
    currentLabel: '正在画审批流程',
    status: 'active',
    stages: [
      {
        id: 'understand', title: '理解需求', status: 'done', viewId: 'data',
        detail: '设备、借用、归还三块，借用要审批',
        items: [
          { id: 'u1', label: '设备', status: 'done' },
          { id: 'u2', label: '借用单', status: 'done' },
          { id: 'u3', label: '借用明细', status: 'done' },
          { id: 'u4', label: '部门', status: 'done' },
          { id: 'u5', label: '归还登记', status: 'done' }
        ],
        message: '需求拆成三块：设备台账、借用单（带明细）、归还登记；借用单要部门经理审批。'
      },
      {
        id: 'data', title: '数据模型', status: 'active', viewId: 'data',
        detail: '写好 5 张，画好 5 张',
        items: [
          { id: 't1', label: '设备', status: 'done' },
          { id: 't2', label: '借用单', status: 'done' },
          { id: 't3', label: '借用明细', status: 'done' },
          { id: 't4', label: '部门', status: 'done' },
          { id: 't5', label: '归还登记', status: 'done' }
        ],
        message: '5 张表已经画好了，借用单和借用明细是主从关系，部门字典关联到借用单。'
      },
      {
        id: 'page', title: '设计页面', status: 'active', viewId: 'page',
        detail: '写好 6 个，画好 2 个',
        items: [
          { id: 'p1', label: '设备列表', status: 'done' },
          { id: 'p2', label: '设备表单', status: 'done' },
          { id: 'p3', label: '借用单列表', status: 'done' },
          { id: 'p4', label: '借用单表单', status: 'done' },
          { id: 'p5', label: '归还登记列表', status: 'done' },
          { id: 'p6', label: '归还登记表单', status: 'done' }
        ],
        message: '每张表配一个列表页、一个表单页；借用明细放在借用单表单里编辑。'
      },
      {
        id: 'approve', title: '审批流程', status: 'active', viewId: 'approve',
        detail: '发起 → 审批 → 完成 三栏',
        items: [
          { id: 'f1', label: '发起', status: 'done' },
          { id: 'f2', label: '审批', status: 'done' },
          { id: 'f3', label: '完成', status: 'done' }
        ],
        message: '借用人提交 → 部门经理审批 → 系统登记借出；一次借 5 件以上才加设备主管审批。'
      },
      {
        id: 'verify', title: '校验方案', status: 'done', viewId: 'approve',
        detail: '通过',
        items: [],
        message: '方案校验通过，字段、关系和审批条件都能对上。'
      }
    ],
    summary:
      '审批：借用人提交，部门经理审批；一次借 5 件以上再加设备主管审批，驳回退回重填。'
  }
}

/** 画布顶部视图切换：与截图一致 */
function sampleViews() {
  return [
    { id: 'data', title: '数据模型', count: 5 },
    { id: 'page', title: '页面', count: 6 },
    { id: 'approve', title: '审批流程', count: 0 },
    { id: 'preview', title: '预览', count: 0 }
  ]
}

/**
 * 数据模型：5 张表 + 关系连线
 * 坐标基于 1000×600 舞台，卡片高约 28 + 字段数 × 24
 */
function dataStageOps() {
  const cards = [
    {
      id: 'tb-dept', name: '部门', code: 'CPX_DEPT', type: '字典',
      x: 40, y: 60, width: 176,
      fields: [
        { mark: 'PK', name: '编号', code: 'ID' },
        { name: '部门名称', code: 'NAME' }
      ]
    },
    {
      id: 'tb-order', name: '借用单', code: 'EB_ORDER', type: '单据',
      x: 350, y: 30, width: 210,
      fields: [
        { mark: 'PK', name: '编号', code: 'ID' },
        { name: '借用人', code: 'BORROWER' },
        { mark: 'FK', name: '部门', code: 'DEPT_ID' },
        { name: '借用日期', code: 'BORROW_DATE' },
        { name: '应还日期', code: 'DUE_DATE' },
        { name: '状态', code: 'STATUS' },
        { mark: 'AI', name: '预计归还日期', code: 'EXPECTED_DATE' }
      ]
    },
    {
      id: 'tb-line', name: '借用明细', code: 'EB_ORDER_LINE', type: '明细',
      x: 700, y: 30, width: 210,
      fields: [
        { mark: 'PK', name: '编号', code: 'ID' },
        { mark: 'FK', name: '借用单', code: 'ORDER_ID' },
        { mark: 'FK', name: '设备', code: 'EQUIP_ID' },
        { name: '数量', code: 'QTY' },
        { name: '应还日期', code: 'DUE_DATE' }
      ]
    },
    {
      id: 'tb-return', name: '归还登记', code: 'EB_RETURN', type: '单据',
      x: 350, y: 390, width: 210,
      fields: [
        { mark: 'PK', name: '编号', code: 'ID' },
        { mark: 'FK', name: '借用单', code: 'ORDER_ID' },
        { name: '归还日期', code: 'RETURN_DATE' },
        { name: '设备状况', code: 'CONDITION' },
        { mark: 'AI', name: '现场照片', code: 'PHOTO' }
      ]
    },
    {
      id: 'tb-equip', name: '设备', code: 'EB_EQUIPMENT', type: '基础资料',
      x: 700, y: 390, width: 210,
      fields: [
        { mark: 'PK', name: '编号', code: 'ID' },
        { name: '设备名称', code: 'NAME' },
        { name: '型号', code: 'MODEL' },
        { name: '状态', code: 'STATUS' },
        { name: '存放位置', code: 'LOCATION' }
      ]
    }
  ]

  const cardOps = cards.map((card, i) => ({
    id: `op-data-card-${i}`,
    stageId: 'data', viewId: 'data', op: 'addComponent',
    component: 'DataModelCard', props: card,
    action: i === 0 ? '写表「部门」' : '写表'
  }))

  const edges = [
    {
      id: 'edge-dept-order',
      from: 'tb-dept', to: 'tb-order', fromSide: 'right', toSide: 'left',
      label: '', dashed: true, kind: 'fk'
    },
    {
      id: 'edge-order-line',
      from: 'tb-order', to: 'tb-line', fromSide: 'right', toSide: 'left',
      label: '主从 1:N', dashed: false, kind: 'master'
    },
    {
      id: 'edge-order-return',
      from: 'tb-order', to: 'tb-return', fromSide: 'bottom', toSide: 'top',
      label: '', dashed: true, kind: 'fk'
    },
    {
      id: 'edge-line-equip',
      from: 'tb-line', to: 'tb-equip', fromSide: 'bottom', toSide: 'top',
      label: '', dashed: true, kind: 'fk'
    }
  ]

  const edgeOps = edges.map((edge, i) => ({
    id: `op-data-edge-${i}`,
    stageId: 'data', viewId: 'data', op: 'addComponent',
    component: 'RelationEdge', props: edge,
    action: '连线'
  }))

  return [...cardOps, ...edgeOps]
}

/** 页面原型：列表页 + 表单页（截图中第二阶段的成果） */
function pageStageOps() {
  const listCard = {
    id: 'page-borrow-list',
    kind: 'list',
    breadcrumb: '借用管理 / 借用单',
    title: '借用单',
    typeLabel: '列表页',
    primary: '新建借用单',
    stats: [
      { label: '待审批', value: '3' },
      { label: '已借出', value: '8' },
      { label: '已归还', value: '11' },
      { label: '已驳回', value: '2' }
    ],
    search: '搜索借用人、设备',
    filters: ['全部 24', '待审批 3', '已借出 8', '已归还 11'],
    exportLabel: '导出',
    columns: ['单号', '借用人', '部门', '借用日期', '应还日期', '状态'],
    rows: [
      ['JY-0024', '张伟', '行政部', '2026-12-05', '2026-12-12', '待审批'],
      ['JY-0023', '李娜', '研发部', '2026-12-03', '2026-12-17', '已借出'],
      ['JY-0022', '王强', '市场部', '2026-12-01', '2026-12-08', '已归还'],
      ['JY-0021', '陈静', '研发部', '2026-11-28', '2026-12-05', '已驳回']
    ],
    x: 60, y: 120, width: 420, height: 310
  }
  const formCard = {
    id: 'page-borrow-form',
    kind: 'form',
    breadcrumb: '借用管理 / 借用单 / 新建',
    title: '新建借用单',
    typeLabel: '表单页',
    actions: ['返回', '保存草稿', '提交审批'],
    sectionTitle: '基本信息',
    fields: [
      [{ label: '单号', value: '保存后自动生成', placeholder: true }, { label: '借用日期', value: '2026-12-07' }],
      [{ label: '借用人', value: '张伟' }, { label: '部门', value: '行政部' }]
    ],
    detailTitle: '借用明细',
    detailCount: '2',
    addRow: '+ 添加一行',
    detailColumns: ['设备', '数量', '应还日期', ''],
    detailRows: [
      ['投影仪 EP-500', '1', '2026-12-14', '删除'],
      ['笔记本 T14', '2', '2026-12-21', '删除']
    ],
    x: 510, y: 120, width: 420, height: 310
  }
  return [
    {
      id: 'op-page-list', stageId: 'page', viewId: 'page', op: 'addComponent',
      component: 'PageCard', props: listCard, action: '搭「借用单列表」'
    },
    {
      id: 'op-page-form', stageId: 'page', viewId: 'page', op: 'addComponent',
      component: 'PageCard', props: formCard, action: '搭「借用单表单」'
    }
  ]
}

/** 审批流程：三栏泳道 + 节点 + 条件连线（截图第一张与第七张） */
function approveStageOps() {
  const columns = [
    { id: 'col-start', title: '发起', subtitle: '借用人', x: 40, y: 40, width: 280, height: 480 },
    { id: 'col-approve', title: '审批', subtitle: '部门经理 · 设备主管', x: 350, y: 40, width: 280, height: 480 },
    { id: 'col-done', title: '完成', subtitle: '系统', x: 660, y: 40, width: 280, height: 480 }
  ]
  const colOps = columns.map((col, i) => ({
    id: `op-approve-col-${i}`, stageId: 'approve', viewId: 'approve', op: 'addComponent',
    component: 'FlowColumn', props: col, action: '搭泳道'
  }))

  const cards = [
    { id: 'flow-submit', title: '提交借用单', subtitle: '填单和明细 · 审批前可撤回', x: 56, y: 110, width: 248, height: 70 },
    { id: 'flow-mgr', title: '部门经理审批', subtitle: '按借用人所在部门 · 1 人同意', x: 366, y: 110, width: 248, height: 70 },
    {
      id: 'flow-leader', title: '设备主管审批', subtitle: '一次借 5 件以上才走', badge: '有条件',
      x: 366, y: 230, width: 248, height: 70
    },
    { id: 'flow-register', title: '登记借出', subtitle: '状态改为已借出 · 通知借用人', x: 676, y: 110, width: 248, height: 70 }
  ]
  const cardOps = cards.map((card, i) => ({
    id: `op-approve-card-${i}`, stageId: 'approve', viewId: 'approve', op: 'addComponent',
    component: 'FlowCard', props: card,
    action: i === 0 ? '写节点「提交借用单」' : i === 3 ? '写节点「登记借出」' : '写节点'
  }))

  const ghostOps = [
    { id: 'op-approve-ghost-1', stageId: 'approve', viewId: 'approve', op: 'addComponent', component: 'GhostCard',
      props: { id: 'ghost-approve', title: '+ 审批节点', x: 366, y: 330, width: 248, height: 44 }, action: '留占位' },
    { id: 'op-approve-ghost-2', stageId: 'approve', viewId: 'approve', op: 'addComponent', component: 'GhostCard',
      props: { id: 'ghost-done', title: '+ 审批节点', x: 676, y: 210, width: 248, height: 44 }, action: '留占位' }
  ]

  const edges = [
    { id: 'edge-approve-ok', from: 'flow-mgr', to: 'flow-register', fromSide: 'right', toSide: 'left',
      label: '同意', kind: 'ok' },
    { id: 'edge-approve-reject', from: 'flow-submit', to: 'flow-mgr', fromSide: 'right', toSide: 'left',
      label: '驳回', kind: 'reject', reverse: true, offsetY: 46 },
    { id: 'edge-approve-condition', from: 'flow-mgr', to: 'flow-leader', fromSide: 'bottom', toSide: 'top',
      label: '5 件以上', kind: 'condition' },
    { id: 'edge-approve-leader', from: 'flow-leader', to: 'flow-register', fromSide: 'right', toSide: 'left',
      label: '', kind: 'curve', bend: 70 }
  ]
  const edgeOps = edges.map((edge, i) => ({
    id: `op-approve-edge-${i}`, stageId: 'approve', viewId: 'approve', op: 'addComponent',
    component: 'FlowEdge', props: edge, action: i === 0 ? '连线「同意」' : '连线'
  }))

  return [...colOps, ...cardOps, ...ghostOps, ...edgeOps]
}

/** 完整样例蓝图 */
export function sampleBlueprint() {
  return {
    version: BLUEPRINT_VERSION,
    surfaceId: 'device-borrow-system',
    plan: samplePlan(),
    views: sampleViews(),
    surface: {
      ops: [
        ...dataStageOps(),
        ...pageStageOps(),
        ...approveStageOps()
      ]
    }
  }
}

/**
 * 校验器：只做结构校验，不执行代码。
 */
export function validateBlueprint(blueprint) {
  const errors = []
  if (!blueprint || typeof blueprint !== 'object') {
    return { ok: false, errors: ['blueprint 不是对象'] }
  }
  if (blueprint.version !== BLUEPRINT_VERSION) {
    errors.push(`version 不支持: ${blueprint.version}`)
  }
  if (!blueprint.plan || !Array.isArray(blueprint.plan.stages)) {
    errors.push('plan.stages 缺失或非数组')
  }
  if (!Array.isArray(blueprint.views)) {
    errors.push('views 缺失或非数组')
  }
  if (!blueprint.surface || !Array.isArray(blueprint.surface.ops)) {
    errors.push('surface.ops 缺失或非数组')
  } else {
    blueprint.surface.ops.forEach((op, i) => {
      if (op.op !== 'addComponent') errors.push(`ops[${i}].op 不支持: ${op.op}`)
      if (!COMPONENT_CATALOG[op.component]) errors.push(`ops[${i}].component 不在目录: ${op.component}`)
      if (!op.props || typeof op.props !== 'object') errors.push(`ops[${i}].props 缺失`)
      if (!op.stageId) errors.push(`ops[${i}].stageId 缺失`)
      if (!op.viewId) errors.push(`ops[${i}].viewId 缺失`)
    })
  }
  return { ok: errors.length === 0, errors }
}
