/**
 * 内置工具：本地知识图谱只读查询（query_knowledge_graph）
 * =======================================================
 * 从本地派生图谱中查找概念、表字段与证据之间的路径。
 *
 * 安全约束（项目硬约束）：
 *   - 只读：不写入任何外部系统，不改变向量检索与审批链路；
 *   - 图谱仅由本地问数元数据与 RAG 父块构建；
 *   - 敏感列不进图谱，Agent 目录不参与构建。
 */

import { z } from 'zod'
import { registerTool } from '../registry.js'

const schema = z.object({
  query: z.string().optional().describe('按业务术语、表名或字段名查找图谱路径，例如“检查计划对应哪些表”'),
  nodeId: z.string().optional().describe('已知图谱节点 ID 时按 ID 查询，优先于 query'),
  hops: z.number().int().min(0).max(3).optional().describe('扩展跳数，默认 1，最多 3'),
  limit: z.number().int().min(1).max(100).optional().describe('最多返回多少个可达节点，默认 50')
})

function formatResult(result) {
  const lines = ['【知识图谱查询】']
  lines.push(`查询：${result.query || '(按节点 ID)'}，种子 ${result.seeds.length} 个，可达节点 ${result.nodes.length} 个`)
  if (!result.nodes.length) {
    lines.push('未命中图谱路径。可先确认知识图谱是否已构建，或换用业务术语/表名重试。')
  } else {
    lines.push('路径：')
    for (const node of result.nodes.slice(0, 20)) {
      if (!node.depth) continue
      const labels = (node.path || []).map(id => result.nodes.find(item => item.id === id)?.label || id).join(' → ')
      lines.push(`- ${labels}（${(node.relationPath || []).join(' / ')}）`)
    }
    if (result.evidence.length) {
      lines.push('证据：')
      for (const item of result.evidence.slice(0, 5)) {
        lines.push(`- [${item.evidenceType}] ${item.snippet}`)
      }
    }
  }
  lines.push(`图谱规模：节点 ${result.stats.nodes}，边 ${result.stats.edges}，最近构建 ${result.build?.lastBuiltAt || '从未'}`)
  return lines.join('\n')
}

async function handler(args, ctx) {
  const { query = '', nodeId = '', hops = 1, limit = 50 } = args
  ctx.logger.info(`[query_knowledge_graph] query="${query}", nodeId="${nodeId || ''}", hops=${hops}`)

  try {
    const { queryKnowledgeGraph } = await import('../../../knowledge-graph/service.js')
    const result = queryKnowledgeGraph({ query, nodeId, hops, limit })
    return formatResult(result)
  } catch (e) {
    ctx.logger.error(`[query_knowledge_graph] 失败: ${e.message}`)
    return `知识图谱查询失败: ${e.message}`
  }
}

registerTool({
  name: 'query_knowledge_graph',
  description:
    '查询本地知识图谱中业务概念、数据表字段与证据文档之间的关联路径。' +
    '当问题需要解释某个业务口径落到哪些表、表之间如何关联、或答案有哪些本地证据时调用。' +
    '本工具只读，不访问外部系统。',
  schema,
  handler,
  meta: {
    requireApproval: false,
    exposedViaMcp: true
  }
})
