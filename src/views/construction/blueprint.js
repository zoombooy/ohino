/**
 * 营造 —— 声明式蓝图契约（A2UI 思路的轻量落地）
 *
 * 约定：
 *  - Agent / 样例数据只产出纯 JSON，不执行任意代码；
 *  - surface（画布）与 plan（执行树）分离，渲染器各自消费；
 *  - 画布用有序的 op 列表描述「逐步生长」，播放器按序执行并驱动光标动画；
 *  - 每个 op 可带 stageId，用于和左侧执行树联动高亮。
 *
 * 这是一份契约 + 一份设备借用管理的样例数据。后续接真实 Agent 时，
 * 只需让 Agent 产出符合本 schema 的 JSON 即可，渲染层无需改动。
 */

export const BLUEPRINT_VERSION = 1

/** 组件目录：渲染器只认这些组件，别的组件会被忽略（安全边界） */
export const COMPONENT_CATALOG = {
  KanbanColumn: '看板列容器',
  FlowCard: '白底流程卡片（标题 + 副标题 + 徽标）',
  GhostCard: '虚线占位卡片（待添加节点）',
  TextNote: '画布文字说明'
}

/** 步骤状态：done 已完成 / active 进行中 / pending 待执行 */
export const STEP_STATUS = ['done', 'active', 'pending']

/**
 * 样例：设备借用管理
 * plan —— 左侧执行树
 */
export function samplePlan() {
  return {
    request: '做一个设备借用管理：设备台账、借用单带明细、归还登记，借用要部门经理审批。',
    elapsedMs: 38000,
    currentLabel: '正在画审批流程',
    summary:
      '审批：借用人提交，部门经理审批；一次性借 5 件以上再加设备主管审批，驳回退回重填。',
    stages: [
      {
        id: 'understand',
        title: '理解需求',
        status: 'done',
        detail: '设备、借用、归还三块，借用要审批',
        items: [
          { id: 'u1', label: '设备', status: 'done' },
          { id: 'u2', label: '借用单', status: 'done' },
          { id: 'u3', label: '借用明细', status: 'done' },
          { id: 'u4', label: '部门', status: 'done' },
          { id: 'u5', label: '归还登记', status: 'done' }
        ]
      },
      {
        id: 'design',
        title: '设计页面',
        status: 'done',
        detail: '6 个页面',
        items: [
          { id: 'd1', label: '设备列表', status: 'done' },
          { id: 'd2', label: '设备表单', status: 'done' },
          { id: 'd3', label: '借用单列表', status: 'done' },
          { id: 'd4', label: '借用单表单', status: 'done' },
          { id: 'd5', label: '归还登记列表', status: 'done' },
          { id: 'd6', label: '归还登记表', status: 'done' }
        ]
      },
      {
        id: 'flow',
        title: '审批流程',
        status: 'active',
        detail: '发起 → 审批 → 完成三栏',
        items: [
          { id: 'f1', label: '发起', status: 'done' },
          { id: 'f2', label: '审批', status: 'active' },
          { id: 'f3', label: '完成', status: 'pending' }
        ]
      },
      {
        id: 'verify',
        title: '校验方案',
        status: 'pending',
        detail: '',
        items: []
      }
    ]
  }
}

/**
 * 样例：画布蓝图（surface ops）
 * 每个 op 都是一条声明式指令；stageId 指向 plan.stages[].id，用于联动。
 * x/y/width/height 为画布逻辑坐标（像素），渲染器原样使用。
 */
export function sampleSurfaceOps() {
  return [
    {
      id: 'op-col-1',
      stageId: 'understand',
      op: 'addComponent',
      component: 'KanbanColumn',
      props: {
        id: 'col-start',
        title: '发起',
        subtitle: '借用人',
        x: 30,
        y: 20,
        width: 200,
        height: 300
      }
    },
    {
      id: 'op-col-2',
      stageId: 'understand',
      op: 'addComponent',
      component: 'KanbanColumn',
      props: {
        id: 'col-approve',
        title: '审批',
        subtitle: '部门经理 / 设备主管',
        x: 205,
        y: 20,
        width: 175,
        height: 300
      }
    },
    {
      id: 'op-col-3',
      stageId: 'understand',
      op: 'addComponent',
      component: 'KanbanColumn',
      props: {
        id: 'col-done',
        title: '完成',
        subtitle: '系统',
        x: 395,
        y: 20,
        width: 175,
        height: 300
      }
    },
    {
      id: 'op-card-1',
      stageId: 'flow',
      op: 'addComponent',
      component: 'FlowCard',
      props: {
        id: 'card-submit',
        parent: 'col-start',
        title: '提交借用单',
        subtitle: '填单和明细，草稿可撤回',
        x: 46,
        y: 78,
        width: 168,
        height: 62
      }
    },
    {
      id: 'op-card-2',
      stageId: 'flow',
      op: 'addComponent',
      component: 'FlowCard',
      props: {
        id: 'card-mgr',
        parent: 'col-approve',
        title: '部门经理审批',
        subtitle: '按借用人所在部门 · 1 人同意',
        x: 221,
        y: 78,
        width: 143,
        height: 62
      }
    },
    {
      id: 'op-card-3',
      stageId: 'flow',
      op: 'addComponent',
      component: 'FlowCard',
      props: {
        id: 'card-leader',
        parent: 'col-approve',
        title: '设备主管审批',
        subtitle: '一次借 5 件以上才是',
        badge: '有条件',
        x: 221,
        y: 152,
        width: 143,
        height: 62
      }
    },
    {
      id: 'op-ghost-1',
      stageId: 'flow',
      op: 'addComponent',
      component: 'GhostCard',
      props: {
        id: 'ghost-approve',
        parent: 'col-approve',
        title: '+ 审批节点',
        x: 221,
        y: 226,
        width: 143,
        height: 46
      }
    },
    {
      id: 'op-card-4',
      stageId: 'flow',
      op: 'addComponent',
      component: 'FlowCard',
      props: {
        id: 'card-done',
        parent: 'col-done',
        title: '登记借出',
        subtitle: '生成借用记录并通知借用人',
        x: 411,
        y: 78,
        width: 143,
        height: 62
      }
    },
    {
      id: 'op-ghost-2',
      stageId: 'flow',
      op: 'addComponent',
      component: 'GhostCard',
      props: {
        id: 'ghost-done',
        parent: 'col-done',
        title: '+ 审批节点',
        x: 411,
        y: 152,
        width: 143,
        height: 46
      }
    },
    {
      id: 'op-note-1',
      stageId: 'verify',
      op: 'addComponent',
      component: 'TextNote',
      props: {
        id: 'note-rule',
        text: '驳回 → 退回重填',
        x: 221,
        y: 292,
        width: 143,
        height: 24
      }
    }
  ]
}

/** 完整样例蓝图 */
export function sampleBlueprint() {
  return {
    version: BLUEPRINT_VERSION,
    surfaceId: 'device-borrow-approval',
    plan: samplePlan(),
    surface: { ops: sampleSurfaceOps() }
  }
}

/**
 * 校验器：只做结构校验，不执行代码。
 * 返回 { ok, errors }，供播放器在消费前调用。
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
  if (!blueprint.surface || !Array.isArray(blueprint.surface.ops)) {
    errors.push('surface.ops 缺失或非数组')
  } else {
    blueprint.surface.ops.forEach((op, i) => {
      if (op.op !== 'addComponent') errors.push(`ops[${i}].op 不支持: ${op.op}`)
      if (!COMPONENT_CATALOG[op.component]) errors.push(`ops[${i}].component 不在目录: ${op.component}`)
      if (!op.props || typeof op.props !== 'object') errors.push(`ops[${i}].props 缺失`)
    })
  }
  return { ok: errors.length === 0, errors }
}
