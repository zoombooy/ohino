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
  date: z.string().describe('报工日期，格式 YYYY-MM-DD'),
  hours: z.string().describe('工时，如 8 或 4'),
  content: z.string().describe('工作内容描述'),
  project: z.string().optional().describe('可选。所属项目/模块')
})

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
  meta: { requireApproval: false, exposedViaMcp: true }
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
  meta: { requireApproval: false, exposedViaMcp: true }
})

registerTool({
  name: 'query_workbench_report',
  description: '查询指定系统最近一段时间（默认 7 天）的报工记录/未报工情况。返回真实数据；若数据源尚未接入会明确说明，此时不得编造记录。',
  schema: z.object({
    connectorId: connectorIdSchema,
    days: z.number().int().min(1).max(31).optional().describe('查询最近多少天，默认 7')
  }),
  handler: async (args, ctx) => {
    const { fetchReportRecords } = await import('../../../workbench-autopilot.js')
    const db = await import('../../../db.js')
    const connector = db.getWorkbenchConnector(args.connectorId)
    if (!connector) return `未找到系统: ${args.connectorId}`
    const result = await fetchReportRecords(args.connectorId)
    ctx.logger.info(`[query_workbench_report] connector=${args.connectorId} available=${result.available}`)
    if (!result.available) {
      return [
        `系统「${connector.name}」的报工数据源状态：`,
        result.reason,
        '请如实告知用户：需要一次真实报工提交的抓包数据（F12 → Network → 提交一次报工，把请求的 API 路径、参数与响应发出来）才能接入。不要编造报工记录。'
      ].join('\n')
    }
    return `系统「${connector.name}」最近 ${args.days || 7} 天报工记录：\n` +
      JSON.stringify(result.records, null, 2)
  },
  meta: { requireApproval: false, exposedViaMcp: true }
})

registerTool({
  name: 'submit_workbench_report',
  description: '向指定系统提交报工（写操作，需用户审批）。提交前必须把要提交的记录（日期/工时/内容）逐条列给用户确认。',
  schema: z.object({
    connectorId: connectorIdSchema,
    records: z.array(reportRecordSchema).min(1).max(10).describe('要提交的报工记录列表')
  }),
  handler: async (args, ctx) => {
    const { submitReport } = await import('../../../workbench-autopilot.js')
    const db = await import('../../../db.js')
    const connector = db.getWorkbenchConnector(args.connectorId)
    if (!connector) return `未找到系统: ${args.connectorId}`
    const result = await submitReport(args.connectorId, args.records)
    ctx.logger.info(`[submit_workbench_report] connector=${args.connectorId} submitted=${result.submitted} action=${result.actionId}`)
    if (!result.submitted) {
      return [
        `系统「${connector.name}」的报工提交接口尚未接入，本次报工请求（${args.records.length} 条）已记录为工作台待审批动作（ID: ${result.actionId}）。`,
        result.message,
        '请如实告知用户当前状态与原因，不要声称报工已完成。'
      ].join('\n')
    }
    return `已向系统「${connector.name}」提交 ${args.records.length} 条报工记录。`
  },
  meta: { requireApproval: true, exposedViaMcp: true }
})
