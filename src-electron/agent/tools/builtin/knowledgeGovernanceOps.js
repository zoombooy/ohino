/**
 * 内置工具：本地知识治理只读查询（query_kg_governance）
 * ======================================================
 * 可查看双时态事实、冲突候选与决策账本。写操作（复核、合并、事实写入）
 * 不提供 Agent 工具，只能由用户在界面显式确认后调用 IPC，保留审批门。
 */

import { z } from 'zod'
import { registerTool } from '../registry.js'

const schema = z.object({
  subjectId: z.string().optional().describe('按主体节点 ID 查看事实，例如某概念或表的节点 ID'),
  conflictId: z.string().optional().describe('按冲突 ID 查看复核记录'),
  status: z.enum(['open', 'resolved', 'dismissed']).optional().describe('按状态筛选冲突'),
  limit: z.number().int().min(1).max(100).optional().describe('最多返回条数，默认 50')
})

function formatResult(result) {
  if (result.context) return `【知识治理】\n${result.context}`
  return '【知识治理】暂无事实、冲突或决策记录。'
}

async function handler(args, ctx) {
  const { subjectId = '', conflictId = '', status = '', limit = 50 } = args
  ctx.logger.info(`[query_kg_governance] subjectId="${subjectId}", status="${status || 'all'}"`)

  try {
    const { queryGovernance } = await import('../../../knowledge-graph/governance-service.js')
    const result = queryGovernance({ subjectId, conflictId, status, limit })
    return formatResult(result)
  } catch (e) {
    ctx.logger.error(`[query_kg_governance] 失败: ${e.message}`)
    return `知识治理查询失败: ${e.message}`
  }
}

registerTool({
  name: 'query_kg_governance',
  description:
    '只读查询本地知识治理状态：双时态事实、冲突候选、复核记录与决策账本。' +
    '当问题涉及"这个口径什么时候变的""有哪些待复核冲突""之前如何裁决"时调用。' +
    '本工具只读，不会执行复核或合并，任何写操作仍需用户在界面确认。',
  schema,
  handler,
  meta: {
    requireApproval: false,
    exposedViaMcp: true
  }
})
