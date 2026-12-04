/**
 * 内置工具：工作台第三方系统操作。
 * 让 Agent 在对话中直接驱动工作台已配置的系统 Agent：
 *   - 列出系统（只读）
 *   - 查看系统缓存任务（只读）
 *   - 查询报工记录（只读）
 *   - 提交报工（需审批）
 */

import { z } from 'zod/v3'
import { registerTool } from '../registry.js'

const connectorIdSchema = z
  .string()
  .min(1)
  .describe('工作台系统 ID（先用 list_workbench_systems 获取）')

const reportRecordSchema = z.object({
  billId: z.string().optional().describe('报工单据 ID（从 query_workbench_report 的结果里取，提交已有待报工日时必须带上）'),
  date: z.string().describe('报工日期，格式 YYYY-MM-DD'),
  hours: z.string().describe('工时，如 8 或 4'),
  content: z.string().describe('工作内容描述'),
  project: z.string().optional().describe('可选。所属项目/模块'),
  taskType: z.string().optional().describe('可选。任务类型，如 开发/设计/测试/会议/文档编写'),
  cardUrl: z.string().optional().describe('可选。该单据的报工表单地址（从查询结果里取）')
})

/**
 * 纯函数：构造报工查询结果的头部说明，明确「今天」与「未来查询上限」的区别。
 * 抽出来便于单测，避免模型把 window.to 误当成今天。
 */
export function describeReportWindow(windowInfo = {}, days = 7) {
  const today = windowInfo.from || ''
  const futureLimit = windowInfo.to || ''
  return [
    `今天是 ${today}（今天及之前的待报工日属于待补报，一并列出）。`,
    `未来查询范围到 ${futureLimit}——这是查询上限，不是今天（查询 ${days} 天内）。`
  ]
}

function formatConnector(c) {
  return [
    `【${c.name}】ID: ${c.id}`,
    `  登录地址: ${c.loginUrl}`,
    `  登录状态: ${c.status === 'connected' ? '已登录' : '未登录'}`,
    c.username ? `  账号: ${c.username}` : '',
    c.description ? `  描述: ${c.description}` : '',
    c.prompt ? `  自动化提示词: ${c.prompt}` : ''
  ].filter(Boolean).join('\n')
}

registerTool({
  name: 'list_workbench_systems',
  description: '列出工作台中已配置的第三方系统（名称、登录地址、状态、自动化提示词）。用户提到报工、签到、签收、任务浏览等第三方系统操作时，先用本工具确定目标系统。',
  schema: z.object({}),
  handler: async (_args, ctx) => {
    const db = await import('../../../db.js')
    const list = db.listWorkbenchConnectors()
    ctx.logger.info(`[list_workbench_systems] count=${list.length}`)
    return list.length ? list.map(formatConnector).join('\n\n') : '工作台还没有配置任何系统。请到「工作台」页面点击「+ 新增系统」添加。'
  },
  meta: { requireApproval: false, exposedViaMcp: true, group: 'workbench' }
})

registerTool({
  name: 'list_workbench_adapters',
  description: '列出工作台当前支持的第三方系统适配器及其能力（登录/任务/报工查询/写入）。当用户问「工作台能接哪些系统」「支持什么系统」时调用，也可用它判断某系统能否查询报工或写入。',
  schema: z.object({}),
  handler: async (_args, ctx) => {
    const workbench = await import('../../../workbench.js')
    const list = workbench.listSystemAdapters()
    ctx.logger.info(`[list_workbench_adapters] count=${list.length}`)
    if (!list.length) return '工作台当前没有注册任何系统适配器。'
    return list.map(a => [
      `【${a.name}】ID: ${a.id}`,
      `  说明: ${a.description || '无'}`,
      `  能力: ${(a.capabilities || []).join(', ') || '无'}`,
      `  匹配: ${a.matchHint || '无'}`
    ].join('\n')).join('\n\n')
  },
  meta: { requireApproval: false, exposedViaMcp: true, group: 'workbench' }
})

registerTool({
  name: 'get_workbench_capabilities',
  description: '读取指定工作台系统已确认的能力画像（这个系统能做什么、哪些只读哪些会写入、每个能力该发什么指令）。用户问「这个系统能干什么」「支持哪些操作」时调用；写操作能力必须由用户确认后才可进一步调用对应工具。',
  schema: z.object({ connectorId: connectorIdSchema }),
  handler: async (args, ctx) => {
    const workbench = await import('../../../workbench.js')
    const db = await import('../../../db.js')
    const connector = db.getWorkbenchConnector(args.connectorId)
    if (!connector) return `未找到系统: ${args.connectorId}`
    const profile = workbench.getProfile(args.connectorId)
    ctx.logger.info(`[get_workbench_capabilities] connector=${args.connectorId} status=${profile?.status || 'none'}`)
    if (!profile || profile.status !== 'confirmed') {
      return `系统「${connector.name}」还没有已确认的能力画像。可到工作台点该卡片的「生成能力画像」并确认后再试。`
    }
    const lines = (profile.capabilities || []).map((c, i) => [
      `${i + 1}. ${c.name}（${c.access === 'write' ? '写操作，需用户确认' : '只读'}｜${c.intent}）`,
      `   能力 ID: ${c.id}（调用 invoke_workbench_capability 时必须原样使用此 ID，不可用 intent 代替）`,
      `   ${c.description}`,
      `   建议指令: ${c.suggestedPrompt}`
    ].join('\n'))
    return [`系统「${connector.name}」能力画像：${profile.summary || '无摘要'}`, '', ...lines].join('\n')
  },
  meta: { requireApproval: false, exposedViaMcp: true, group: 'workbench' }
})

registerTool({
  name: 'invoke_workbench_capability',
  description: '执行指定工作台系统「已确认画像」里的一个能力。只读能力按真实适配器查询（失败会明确说明，不得编造）；写能力只生成本地待审批动作，绝不直接写入第三方系统。必须先用 get_workbench_capabilities 拿到真实能力 ID，不得编造 capabilityId。',
  schema: z.object({
    connectorId: connectorIdSchema,
    capabilityId: z.string().min(1).describe('能力 ID，必须来自 get_workbench_capabilities 的真实输出'),
    days: z.number().int().min(1).max(31).optional().describe('报工类只读能力查询天数，默认 7')
  }),
  handler: async (args, ctx) => {
    const { invokeCapability } = await import('../../../workbench-capability.js')
    const result = await invokeCapability({
      connectorId: args.connectorId,
      capabilityId: args.capabilityId,
      days: args.days
    })
    ctx.logger.info(`[invoke_workbench_capability] connector=${args.connectorId} capability=${args.capabilityId} ok=${!!result.ok} access=${result.access || '-'}`)
    if (!result.ok) {
      return [result.error || result.reason || '能力执行失败', '请如实告知用户，不要编造任何数据。'].filter(Boolean).join('\n')
    }
    if (result.access === 'write') {
      return [result.message, '这是写操作，已生成待审批动作，尚未写入第三方系统；不要声称已执行完成。'].join('\n')
    }
    if (result.kind === 'report') {
      const lines = (result.records || []).slice(0, 20).map((r, i) => `${i + 1}. ${r.date}｜单据 ${r.billId}｜${r.status || ''}`)
      return [
        `能力「${result.capabilityId}」只读查询完成，数据源：${result.source}，重点区间 ${result.window?.from} ~ ${result.window?.to}（历史待补报日一并列出），共 ${result.totalPending} 条，列出 ${lines.length} 条：`,
        ...lines,
        '请只依据上述真实记录作答，不得编造。'
      ].join('\n')
    }
    const lines = (result.tasks || []).slice(0, 20).map((t, i) => `${i + 1}. ${t.title}${t.status ? `（${t.status}）` : ''}`)
    return [
      `能力「${result.capabilityId}」只读查询完成，来源：${result.source}，共 ${lines.length} 条：`,
      ...lines,
      '请只依据上述真实记录作答，不得编造。'
    ].join('\n')
  },
  meta: { requireApproval: false, exposedViaMcp: true, group: 'workbench' }
})

registerTool({
  name: 'get_workbench_tasks',
  description: '获取指定工作台系统已缓存的研发任务/待办列表（来自上次自动同步，只读缓存不重新登录）。',
  schema: z.object({ connectorId: connectorIdSchema }),
  handler: async (args, ctx) => {
    const db = await import('../../../db.js')
    const connector = db.getWorkbenchConnector(args.connectorId)
    if (!connector) return `未找到系统: ${args.connectorId}`
    const tasks = db.listWorkbenchTasks({ connectorId: args.connectorId })
    ctx.logger.info(`[get_workbench_tasks] connector=${args.connectorId} count=${tasks.length}`)
    if (!tasks.length) return `系统「${connector.name}」还没有缓存任务。可以到工作台点「立即运行」同步最新任务后再试。`
    return `系统「${connector.name}」缓存任务 ${tasks.length} 条：\n\n` +
      tasks.map((t, i) => `${i + 1}. ${t.title}${t.status ? `（状态: ${t.status}）` : ''}${t.dueAt ? ` 截止: ${t.dueAt}` : ''}`).join('\n')
  },
  meta: { requireApproval: false, exposedViaMcp: true, group: 'workbench' }
})

registerTool({
  name: 'query_workbench_report',
  description: '查询指定系统尚待报工的记录。返回第三方系统里的真实待报工日（含单据 ID、日期、项目、状态、报工表单地址）；历史未报工日也属于待补报待办，会一并列出，只限制过远的未来日期。查询失败会明确说明原因，此时不得编造记录。用户说「进行报工」「最近一周没报工」时先调用本工具，把结果逐条列给用户选择。',
  schema: z.object({
    connectorId: connectorIdSchema,
    days: z.number().int().min(1).max(31).optional().describe('未来查询范围（天），默认 7；今天之前所有未报工日始终包含')
  }),
  handler: async (args, ctx) => {
    const workbench = await import('../../../workbench.js')
    const db = await import('../../../db.js')
    const connector = db.getWorkbenchConnector(args.connectorId)
    if (!connector) return `未找到系统: ${args.connectorId}`
    const days = args.days || 7
    const result = await workbench.queryReports({ connectorId: args.connectorId, days })
    ctx.logger.info(`[query_workbench_report] connector=${args.connectorId} available=${result.available} count=${result.records?.length || 0}`)
    if (!result.available) {
      return [
        `系统「${connector.name}」的报工数据源状态：查询未成功。`,
        result.reason,
        '请如实告知用户当前无法取得真实报工数据及原因，不要编造报工记录，也不要声称已报工。'
      ].join('\n')
    }
    if (!result.records.length) {
      return `系统「${connector.name}」在 ${result.window.from} ~ ${result.window.to} 内没有查到待报工记录（数据源：${result.source}）。请如实告知用户，不要编造。`
    }
    const lines = result.records.map((r, i) => {
      const parts = [
        `${i + 1}. ${r.date}`,
        `   单据 ID: ${r.billId}`,
        `   状态: ${r.status || r.statusCode || '未知'} / ${r.canReport || ''}`
      ]
      if (r.projectNo || r.projectName) parts.push(`   项目: ${[r.projectNo, r.projectName].filter(Boolean).join(' ')}`)
      if (r.costEntity || r.costTeam) parts.push(`   成本归属: ${[r.costEntity, r.costTeam].filter(Boolean).join(' / ')}`)
      if (r.reviewer) parts.push(`   审核人: ${r.reviewer}`)
      if (r.content) parts.push(`   已有工作内容: ${r.content}`)
      if (r.cardUrl) parts.push(`   报工表单: ${r.cardUrl}`)
      return parts.join('\n')
    })
    // window.from = 今天，window.to = 今天 + days（未来查询上限，不是今天）。
    // 必须把两者含义说清楚，否则模型会把 window.to 误当成「今天」，
    // 把真实的今天记录说成「待补报」并报出错误日期。
    return [
      `系统「${connector.name}」待报工清单（数据源：${result.source}）`,
      ...describeReportWindow(result.window, days),
      `共 ${result.totalPending} 条待报工日，本次列出 ${result.records.length} 条：`,
      '',
      ...lines,
      '',
      result.hint
    ].join('\n')
  },
  meta: { requireApproval: false, exposedViaMcp: true, group: 'workbench' }
})

registerTool({
  name: 'submit_workbench_report',
  description: '向指定系统提交报工（写操作，需用户审批）。必须先用 query_workbench_report 查出待报工日、把记录逐条列给用户选择，并等用户明确确认每条的日期/工时/工作内容后才可调用；提交时把用户选中的 billId、date、content、hours 原样带回。',
  schema: z.object({
    connectorId: connectorIdSchema,
    records: z.array(reportRecordSchema).min(1).max(10).describe('要提交的报工记录列表')
  }),
  handler: async (args, ctx) => {
    // 本工具 requireApproval=true：能执行到这里，说明用户已在对话审批框里明确批准。
    // 因此不再生成「工作台二次审批」动作，直接创建审计动作→批准→真实写入，一次完成。
    const { submitReportDirect } = await import('../../../workbench-autopilot.js')
    const db = await import('../../../db.js')
    const connector = db.getWorkbenchConnector(args.connectorId)
    if (!connector) return `未找到系统: ${args.connectorId}`
    try {
      const result = await submitReportDirect(args.connectorId, args.records)
      const ok = (result.results || []).filter((r) => r.ok).length
      const total = args.records.length
      ctx.logger.info(`[submit_workbench_report] direct connector=${args.connectorId} ok=${ok}/${total} action=${result.actionId}`)
      const lines = (result.results || []).map((r, i) =>
        `${i + 1}. ${r.date}${r.billId ? `（单据 ${r.billId}）` : ''}｜${r.ok ? '成功，已进入审批流程' : `失败：${r.error || '未知原因'}`}`
      )
      return [
        `已向系统「${connector.name}」实际提交报工 ${ok}/${total} 条（用户已在对话审批框批准，直接写入并进入审批流程）：`,
        ...lines,
        result.message || ''
      ].filter(Boolean).join('\n')
    } catch (e) {
      ctx.logger.error(`[submit_workbench_report] 直接提交失败: ${e.message}`)
      return `报工提交失败，未写入生产数据：${e.message}`
    }
  },
  meta: { requireApproval: true, exposedViaMcp: true, group: 'workbench' }
})
