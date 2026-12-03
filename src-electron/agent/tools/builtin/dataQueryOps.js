/**
 * 内置工具：智能问数（受限只读地查询已接入的业务数据库）。
 * 让 Agent 按“找表 → 看结构 → 对口径 → 找示例 → 校验 → 执行”的流程回答数据问题：
 *   - db_list_datasources   列出数据源（只读）
 *   - db_search_metadata    按业务说法检索候选表 / 口径 / 示例（只读）
 *   - db_get_table_detail   查看表结构与字段含义（只读）
 *   - db_lookup_terms       查指标口径、业务术语、枚举值映射（只读）
 *   - db_find_examples      查相似的已验证 SQL 示例（只读）
 *   - db_explain_sql        校验 SQL 并获取执行计划，不执行查询（只读）
 *   - db_query              免审批执行：只对“允许自动执行”的数据源开放，行数与时限取严格上限
 *   - db_query_large        审批执行：需要用户确认，上限更宽，可把结果保存成文件
 *
 * 所有执行都经过 service.runQuery 的 SQL 护栏并留审计；这里不直接拼 SQL、不直接连数据库。
 */

import path from 'node:path'
import { z } from 'zod/v3'
import { registerTool } from '../registry.js'
import { formatResultTable } from '../../../dataquery/format.js'
import { isContactColumn } from '../../../dataquery/mask.js'

const datasourceIdSchema = z.string().trim().min(1).describe('数据源 ID（先用 db_list_datasources 获取）')

const WORKFLOW_HINT = '推荐流程：db_list_datasources → db_search_metadata → db_get_table_detail → db_lookup_terms / db_find_examples → db_explain_sql → db_query 或 db_query_large → 读 warnings 做结果合理性检查。SQL 报错时把数据库原始报错回喂修正，同一问题最多重试 3 次；仍失败就如实说“答不了”，绝不编数。口径、阈值、时间范围未登记时必须向用户澄清，禁止自拟（例如“异常”阈值）。回答里写明 confidence（高/中/低）和 assumptions，只依据真实查询结果作答。'

/**
 * 同一轮里记录本次问数已命中的上下文，执行时随审计一起写入。
 * 用途是让“为什么是这个数”可追溯：命中了哪些口径、示例、表，而不是只留一条裸 SQL。
 */
const traceByThread = new Map()
function traceKey(ctx) {
  return String(ctx?.threadId || ctx?.requestId || 'default')
}
function rememberTrace(ctx, patch) {
  if (!ctx && !patch) return
  const key = traceKey(ctx)
  const prev = traceByThread.get(key) || {}
  traceByThread.set(key, { ...prev, ...patch })
  if (traceByThread.size > 200) traceByThread.delete(traceByThread.keys().next().value)
}
function sourceTrace(ctx) {
  const trace = traceByThread.get(traceKey(ctx)) || {}
  const merge = (a, b) => [...new Set([...(a || []), ...(b || [])])].slice(0, 12)
  return {
    question: trace.question || '',
    terms: merge(trace.terms, []),
    examples: merge(trace.examples, []),
    tables: merge(trace.tables, []),
    semantic: !!trace.semantic
  }
}

const TRACE_MARK_PREFIX = '<!--OHINO_TRACE:'
const TRACE_MARK_SUFFIX = '-->'

/**
 * 把本轮命中的口径 / 示例 / 表 / 实际 SQL 编码成一段 HTML 注释，附在查询工具输出末尾。
 * 注释对 LLM 不可见（会被忽略），但前端工具结果块可解析出「数据来源」证据链；
 * 因为输出会随 tool segment 持久化到消息 metadata，历史对话也能看到溯源。
 * 无有效证据时返回空串，避免给输出增加噪音。
 */
export function formatTraceMark({ ctx, sql, result }) {
  try {
    const trace = sourceTrace(ctx)
    const tables = [...new Set([
      ...(trace.tables || []),
      ...((result?.validation?.tables || []).map(t => t.raw).filter(Boolean))
    ])].slice(0, 12)
    const evidence = {
      v: 1,
      question: String(trace.question || '').slice(0, 300),
      tables,
      terms: (trace.terms || []).slice(0, 12),
      examples: (trace.examples || []).slice(0, 8),
      sql: String(sql || '').slice(0, 2000),
      warnings: (result?.warnings || []).slice(0, 8),
      semantic: !!trace.semantic,
      rowCount: result?.rows?.length ?? null,
      truncated: !!result?.truncated
    }
    if (!evidence.tables.length && !evidence.terms.length && !evidence.examples.length && !evidence.sql) return ''
    return `\n${TRACE_MARK_PREFIX}${JSON.stringify(evidence)}${TRACE_MARK_SUFFIX}`
  } catch {
    return ''
  }
}
function formatWarnings(warnings) {
  if (!warnings?.length) return '结果合理性检查：未发现空结果 / 全空字段 / 未聚合大明细。仍需自行核对业务口径。'
  return `结果合理性检查（请逐条回应，不要直接下结论）：\n${warnings.map(item => `- ${item}`).join('\n')}`
}

async function loadService() {
  return import('../../../dataquery/service.js')
}

function scanStatusText(ds) {
  if (ds.scanStatus === 'ok') return `已扫描，${ds.tableCount} 张表 / ${ds.columnCount} 个字段`
  if (ds.scanStatus === 'stale') return `已扫描（${ds.tableCount} 张表），但连接信息在扫描后修改过，元数据可能过期，可以提醒用户重新扫描`
  if (ds.scanStatus === 'scanning') return '扫描中'
  if (ds.scanStatus === 'error') return `扫描失败：${ds.lastScanError || '原因未知'}`
  return '尚未扫描'
}

function formatDatasource(ds, index) {
  const options = ds.options || {}
  return [
    `${index + 1}. 【${ds.name}】ID: ${ds.id}`,
    `   类型: ${ds.driverId}${ds.enabled ? '' : '（已停用）'}`,
    `   元数据: ${scanStatusText(ds)}`,
    `   执行方式: ${options.approvalMode === 'auto' ? '允许自动执行（db_query），大结果用 db_query_large' : '逐条人工审批（只能用 db_query_large）'}`
  ].join('\n')
}

function formatTableDetail(detail) {
  const { table, columns } = detail
  const roleText = { id: '标识/关联', dimension: '维度', measure: '度量', time: '时间' }
  const lines = [
    `表：${[table.schemaName, table.tableName].filter(Boolean).join('.')}${table.businessName ? `（${table.businessName}）` : ''}  [${table.kind === 'view' ? '视图' : '表'}${Number.isSafeInteger(table.rowCount) ? `，约 ${table.rowCount} 行` : ''}，共 ${columns.length} 列]`,
    `表 ID: ${table.id}`
  ]
  const description = table.description || table.comment
  if (description) lines.push(`说明: ${description}`)
  if (table.synonyms?.length) lines.push(`同义词: ${table.synonyms.join('、')}`)
  if (table.primaryKey?.length) lines.push(`主键: ${table.primaryKey.join(', ')}`)
  for (const fk of table.foreignKeys || []) {
    lines.push(`外键: ${fk.columns.join(', ')} → ${fk.refSchema ? `${fk.refSchema}.` : ''}${fk.refTable}(${fk.refColumns.join(', ')})`)
  }
  lines.push('字段（名称  类型  约束  角色  业务名  说明）:')
  for (const column of columns) {
    const notes = []
    if (column.isPrimaryKey) notes.push('主键')
    if (!column.nullable) notes.push('非空')
    if (column.sensitive) notes.push('敏感')
    // 联系方式不属于必须隐藏的敏感列，但样例里会打码，且不应在回答里成批罗列
    if (isContactColumn(column.columnName)) notes.push('联系方式')
    if (column.enumValues?.length) notes.push(`取值: ${column.enumValues.join('/')}`)
    const text = column.comment && column.comment !== column.businessName ? column.comment : (column.description || '')
    const tail = [text ? `说明: ${text}` : ''].filter(Boolean).join(' ')
    lines.push(`- ${column.columnName}  ${column.dataType || '-'}  ${notes.length ? notes.join('，') : '-'}  ${roleText[column.role || column.inferredRole] || '-'}  ${column.businessName || '-'}${tail ? `  ${tail}` : ''}`)
  }
  return lines.join('\n')
}

function formatTerm(term) {
  const kindText = { metric: '指标口径', term: '业务术语', mapping: '值映射' }[term.kind] || '术语'
  return [
    `- [${kindText}] ${term.name}${term.aliases?.length ? `（又称：${term.aliases.join('、')}）` : ''}${term.unit ? `，单位: ${term.unit}` : ''}`,
    term.definition ? `  定义: ${term.definition}` : '',
    term.notes ? `  说明: ${term.notes}` : ''
  ].filter(Boolean).join('\n')
}

/** 把执行失败转成给模型的下一步指引；仍然以抛出的方式返回，工具状态记为失败 */
function describeQueryError(error) {
  switch (error?.code) {
    case 'APPROVAL_REQUIRED':
      return `${error.message}。如果这次查询确实需要执行，请改用 db_query_large 提交，用户审批后才会运行。`
    case 'SQL_REJECTED':
      return `SQL 被安全护栏拒绝：${error.message}。只允许单条只读的 SELECT / WITH 查询，不能带注释和分号，只能查询已扫描登记的表。`
    case 'QUERY_TIMEOUT':
      return `${error.message}。请缩小查询范围（加时间或维度过滤、先聚合再取明细）后重试。`
    default:
      return `查询执行失败：${error?.message || error}。请检查表名、字段名与数据库方言后重试；不要编造结果。`
  }
}

registerTool({
  name: 'db_list_datasources',
  description: `【智能问数】列出已接入的数据库（ID、类型、元数据扫描状态、表数量、执行方式）。用户想从业务系统或数据库里查数、统计、对比、找异常时，先用本工具确定查哪个数据源。${WORKFLOW_HINT}`,
  schema: z.object({}),
  handler: async (_args, ctx) => {
    const service = await loadService()
    const list = service.listDatasources()
    ctx.logger.info(`[db_list_datasources] count=${list.length}`)
    if (!list.length) {
      return '还没有接入任何数据源。请到「智能问数」页面添加数据库并扫描元数据；在此之前不要编造任何业务数据。'
    }
    return `${list.map(formatDatasource).join('\n\n')}\n\n下一步：用 db_search_metadata 按用户的业务说法检索相关的表。`
  },
  meta: { requireApproval: false, exposedViaMcp: true, group: 'dataquery' }
})

registerTool({
  name: 'db_search_metadata',
  description: `【智能问数】按业务说法检索相关的表、指标口径和相似示例。返回候选表的名称、业务名、说明、同义词和最相关的字段。写 SQL 之前必须先用本工具确认表和字段，不要凭表名猜测含义。${WORKFLOW_HINT}`,
  schema: z.object({
    query: z.string().trim().min(1).describe('用业务说法描述要查的内容，例如“上个月各部门的报销金额”'),
    datasourceId: datasourceIdSchema.optional().describe('限定数据源；不传则在全部已启用的数据源里检索'),
    topK: z.number().int().min(1).max(10).optional().describe('最多返回几张候选表，默认 5')
  }),
  handler: async (args, ctx) => {
    const service = await loadService()
    const result = await service.search({
      query: args.query,
      datasourceIds: args.datasourceId ? [args.datasourceId] : [],
      topK: args.topK || 5
    })
    ctx.logger.info(`[db_search_metadata] tables=${result.tables.length} terms=${result.terms.length} examples=${result.examples.length} reason=${result.reason || '-'}`)
    rememberTrace(ctx, {
      question: args.query,
      tables: result.tables.map(item => [item.schemaName, item.tableName].filter(Boolean).join('.')),
      terms: result.terms.map(item => item.name || item.definition || '').filter(Boolean),
      examples: result.examples.map(item => item.question || '').filter(Boolean),
      semantic: !!result.semantic
    })
    if (result.reason === 'NO_DATASOURCE') {
      return '没有可用的数据源。请到「智能问数」页面添加并启用数据源；不要编造任何业务数据。'
    }
    if (result.reason === 'NO_MATCH') {
      return [
        `没有检索到与「${args.query}」相关的表、口径或示例。`,
        '可以：① 换成业务里的其他说法（同义词）再检索；② 用 db_lookup_terms、db_find_examples 看是否登记过相关口径或示例；③ 请用户确认要查的表名或字段含义。',
        '不要凭猜测写 SQL，也不要编造数据。'
      ].join('\n')
    }
    return [
      result.text,
      '',
      `提示：这里只列了最相关的字段，完整结构用 db_get_table_detail（tableId 见上）查看；执行前先用 db_explain_sql 校验。`
    ].join('\n')
  },
  meta: { requireApproval: false, exposedViaMcp: true, group: 'dataquery' }
})

registerTool({
  name: 'db_get_table_detail',
  description: `【智能问数】查看一张表的完整结构：全部字段的类型、约束、推断角色、业务名、说明、枚举值，以及主键、外键和行数。写 SQL 前用它确认字段名和关联关系。${WORKFLOW_HINT}`,
  schema: z.object({
    datasourceId: datasourceIdSchema,
    tableId: z.string().trim().min(1).optional().describe('表 ID（来自 db_search_metadata 的 tableId），优先使用'),
    tableName: z.string().trim().min(1).optional().describe('表名；没有 tableId 时用 schemaName + tableName 定位'),
    schemaName: z.string().trim().min(1).optional().describe('表所在的 schema；不传时按表名匹配，重名会返回候选列表'),
    withSample: z.boolean().optional().describe('是否附带几行脱敏样例数据，默认 false。数据源未开启样例时会说明原因')
  }),
  handler: async (args, ctx) => {
    const service = await loadService()
    if (!args.tableId && !args.tableName) {
      return '请提供 tableId（来自 db_search_metadata），或提供 tableName（必要时加 schemaName）。'
    }
    let detail
    if (args.tableId) {
      detail = service.getTableDetail(args.tableId)
    } else {
      const resolved = service.resolveTable(args.datasourceId, { schemaName: args.schemaName || '', tableName: args.tableName })
      if (!resolved.found) {
        return [
          resolved.reason,
          resolved.candidates.length ? `候选：\n${resolved.candidates.map(item => `- ${item.schemaName || '(默认)'}.${item.tableName}（tableId: ${item.tableId}）`).join('\n')}` : '',
          '请确认后重试，不要凭猜测选表。'
        ].filter(Boolean).join('\n')
      }
      detail = resolved.detail
    }
    ctx.logger.info(`[db_get_table_detail] table=${detail.table.tableName} columns=${detail.columns.length} sample=${args.withSample === true}`)
    const lines = [formatTableDetail(detail)]
    if (args.withSample) {
      try {
        const sample = await service.getTableSample(
          { datasourceId: detail.table.datasourceId, schemaName: detail.table.schemaName, tableName: detail.table.tableName },
          { rows: 3 }
        )
        lines.push('', '样例数据（已脱敏，仅用于理解取值形态，不要当作统计结果）：')
        lines.push(formatResultTable(sample, { maxCellChars: 60, maxColumns: 30, maxChars: 2000 }).text)
      } catch (e) {
        lines.push('', `（样例数据不可用：${e.message}）`)
      }
    }
    return lines.join('\n')
  },
  meta: { requireApproval: false, exposedViaMcp: true, group: 'dataquery' }
})

registerTool({
  name: 'db_lookup_terms',
  description: `【智能问数】查询已登记的指标口径、业务术语和枚举值映射。计算任何业务指标前都必须先查口径：口径的定义优先于你根据字段名做的推断；没有登记口径时，在回答里写明你采用的计算方式。${WORKFLOW_HINT}`,
  schema: z.object({
    query: z.string().trim().min(1).describe('业务说法，例如“净成交额”“已支付”“华东区”'),
    datasourceId: datasourceIdSchema.optional().describe('限定数据源；不传则在全部已启用的数据源范围内查找'),
    kind: z.enum(['metric', 'term', 'mapping']).optional().describe('metric=指标口径，term=业务术语，mapping=枚举值 / 代码的含义')
  }),
  handler: async (args, ctx) => {
    const service = await loadService()
    const terms = service.lookupTerms({
      query: args.query,
      datasourceIds: args.datasourceId ? [args.datasourceId] : [],
      kind: args.kind,
      topK: 8
    })
    ctx.logger.info(`[db_lookup_terms] count=${terms.length}`)
    rememberTrace(ctx, { terms: terms.map(item => item.name).filter(Boolean) })
    if (!terms.length) {
      return [
        `没有登记与「${args.query}」相关的口径或术语。`,
        '请根据字段名、注释和 db_get_table_detail 的信息理解，并在回答中写明你采用的计算口径；口径不确定时先向用户确认，不要默认某种算法。',
        '用户确认后可以提示其到「智能问数 → 口径与术语」登记，之后的提问就会按登记的口径计算。'
      ].join('\n')
    }
    return `${terms.map(formatTerm).join('\n')}\n\n计算相关指标时必须按上述定义，不要自行改写口径。`
  },
  meta: { requireApproval: false, exposedViaMcp: true, group: 'dataquery' }
})

registerTool({
  name: 'db_find_examples',
  description: `【智能问数】查找与当前问题相似的已验证 SQL 示例（人工确认过口径的查询）。示例是同一数据源上可执行的只读查询，可作为写法参考；仍需按当前问题调整时间范围、过滤条件。${WORKFLOW_HINT}`,
  schema: z.object({
    query: z.string().trim().min(1).describe('业务说法，例如“各渠道的销售额”'),
    datasourceId: datasourceIdSchema.optional().describe('限定数据源；不传则在全部已启用的数据源里查找'),
    topK: z.number().int().min(1).max(5).optional().describe('最多返回几条示例，默认 3')
  }),
  handler: async (args, ctx) => {
    const service = await loadService()
    const examples = service.findExamples({
      query: args.query,
      datasourceIds: args.datasourceId ? [args.datasourceId] : [],
      topK: args.topK || 3
    })
    ctx.logger.info(`[db_find_examples] count=${examples.length}`)
    rememberTrace(ctx, { examples: examples.map(item => item.question || '').filter(Boolean) })
    if (!examples.length) return `没有找到与「${args.query}」相似的已验证示例。请按 db_search_metadata 与 db_get_table_detail 返回的结构自行编写，并用 db_explain_sql 校验。`
    return [
      `找到 ${examples.length} 条相似示例（数据源: ${[...new Set(examples.map(item => item.datasourceId))].join('、')}）：`,
      ...examples.flatMap((item, index) => [
        `${index + 1}. 问题: ${item.question}`,
        `   SQL: ${String(item.sql).slice(0, 800)}${item.note ? `\n   备注: ${item.note}` : ''}`
      ]),
      '',
      '示例只作为写法参考：表名、字段名以当前元数据为准，口径以 db_lookup_terms 为准。'
    ].join('\n')
  },
  meta: { requireApproval: false, exposedViaMcp: true, group: 'dataquery' }
})

registerTool({
  name: 'db_explain_sql',
  description: `【智能问数】校验一条 SQL 并获取执行计划和涉及表的规模，不会真正执行查询。写完 SQL 后、执行之前调用：能提前发现语法问题、被护栏拒绝的写法，以及缺少过滤条件的大表扫描。只接受单条 SELECT / WITH。${WORKFLOW_HINT}`,
  schema: z.object({
    datasourceId: datasourceIdSchema,
    sql: z.string().trim().min(1).describe('要校验的 SQL，单条 SELECT 或 WITH 语句，不要带注释和分号')
  }),
  handler: async (args, ctx) => {
    const service = await loadService()
    const result = await service.explainSql({ datasourceId: args.datasourceId, sql: args.sql })
    ctx.logger.info(`[db_explain_sql] ok=${result.ok} tables=${result.tables.length}`)
    rememberTrace(ctx, { tables: result.tables.map(item => item.table).filter(Boolean) })
    if (!result.ok) {
      return [
        `SQL 未通过校验：${result.errors.map(item => item.message).join('；')}`,
        '请修正后再试。护栏不允许：写语句、多条语句、注释、系统表、未登记的表、锁定读。'
      ].join('\n')
    }
    const lines = [
      'SQL 校验通过。',
      result.tables.length ? `涉及的表：\n${result.tables.map(item => `- ${item.table}${item.businessName ? `（${item.businessName}）` : ''}  约 ${item.rowCount === null ? '未知' : item.rowCount} 行，${item.columnCount ?? '未知'} 列`).join('\n')}` : ''
    ]
    if (result.plan) {
      lines.push(`执行计划：\n${String(result.plan).slice(0, 2000)}`)
    }
    if (result.note) lines.push(result.note)
    const big = result.tables.filter(item => (item.rowCount || 0) > 1000000)
    if (big.length) lines.push(`注意：${big.map(item => item.table).join('、')} 是大表，请确认带有足够的选择性过滤条件（时间范围、状态等）。`)
    return lines.filter(Boolean).join('\n')
  },
  meta: { requireApproval: false, exposedViaMcp: true, group: 'dataquery' }
})

registerTool({
  name: 'db_query',
  description: `【智能问数】执行一条只读 SQL 并返回结果表格（最多 100 行，超出会截断并标注）。只对“允许自动执行”的数据源开放；逐条审批的数据源会拒绝并提示改用 db_query_large。执行前应已通过 db_search_metadata / db_get_table_detail 确认表和字段、通过 db_lookup_terms 确认口径、通过 db_explain_sql 校验。只依据返回的真实结果作答。${WORKFLOW_HINT}`,
  schema: z.object({
    datasourceId: datasourceIdSchema,
    sql: z.string().trim().min(1).describe('单条 SELECT / WITH 语句；不要带注释和分号；优先聚合，避免无过滤的全表扫描'),
    maxRows: z.number().int().min(1).max(100).optional().describe('最多返回多少行，默认取数据源上限（不超过 100）')
  }),
  handler: async (args, ctx) => {
    const service = await loadService()
    let result
    try {
      result = await service.runQuery({
        datasourceId: args.datasourceId,
        sql: args.sql,
        maxRows: args.maxRows,
        channel: 'auto',
        source: 'agent',
        threadId: ctx.threadId,
        requestId: ctx.requestId,
        traceContext: sourceTrace(ctx)
      })
    } catch (e) {
      throw new Error(describeQueryError(e))
    }
    ctx.logger.info(`[db_query] rows=${result.rows.length} truncated=${result.truncated} durationMs=${result.durationMs}`)
    const footer = [
      formatWarnings(result.warnings),
      result.truncated ? '注意：结果已被截断，上面只是前一部分行。需要完整数据请缩小范围，或改用 db_query_large 的 saveToFile 保存成文件。' : '',
      '如检查结果提示异常，先修正 SQL 重查（同一问题最多 3 次）；口径仍不确定就向用户澄清。',
      '请只依据以上真实结果作答，并说明用到的表与口径，给出 confidence（高/中/低）和 assumptions。'
    ].filter(Boolean).join('\n')
    return `${formatResultTable(result).text}\n\n${footer}${formatTraceMark({ ctx, sql: args.sql, result })}`
  },
  meta: { requireApproval: false, exposedViaMcp: true, group: 'dataquery' }
})

registerTool({
  name: 'db_query_large',
  description: `【智能问数】执行一条需要用户确认的只读 SQL（最多 1000 行，可放宽到 60 秒，可把完整结果保存成 CSV / JSON 文件后只返回预览）。适用场景：数据源设置为逐条审批、查询范围较大、或需要把结果交给 python 做进一步分析。调用前向用户说明要执行的查询和原因；用户审批后才会运行。只依据返回的真实结果作答。${WORKFLOW_HINT}`,
  schema: z.object({
    datasourceId: datasourceIdSchema,
    sql: z.string().trim().min(1).describe('单条 SELECT / WITH 语句；不要带注释和分号'),
    maxRows: z.number().int().min(1).max(1000).optional().describe('最多返回多少行，默认取驱动上限（不超过 1000）'),
    timeoutMs: z.number().int().min(1000).max(60000).optional().describe('查询时限（毫秒），不超过 60000'),
    saveToFile: z.enum(['csv', 'json']).optional().describe('结果较大时保存成文件（Agent 沙箱的 /SANDBOX/dataquery/ 下），只返回前 20 行预览与文件路径')
  }),
  handler: async (args, ctx) => {
    const service = await loadService()
    const datasource = service.getDatasource(args.datasourceId)
    // 无人值守 / 自动批准模式下框架不会弹出审批：此时绝不能在“逐条审批”的数据源上执行
    if ((ctx.unattended || ctx.autoApprove) && datasource.options?.approvalMode !== 'auto') {
      throw new Error(`数据源「${datasource.name}」要求逐条人工审批，无人值守任务不能在它上面执行查询。`)
    }
    let result
    try {
      result = await service.runQuery({
        datasourceId: args.datasourceId,
        sql: args.sql,
        maxRows: args.maxRows,
        timeoutMs: args.timeoutMs,
        channel: 'large',
        source: 'agent',
        threadId: ctx.threadId,
        requestId: ctx.requestId,
        traceContext: sourceTrace(ctx)
      })
    } catch (e) {
      throw new Error(describeQueryError(e))
    }
    ctx.logger.info(`[db_query_large] rows=${result.rows.length} truncated=${result.truncated} durationMs=${result.durationMs} saveToFile=${args.saveToFile || '-'}`)
    if (!args.saveToFile) {
      return `${formatResultTable(result).text}\n\n${formatWarnings(result.warnings)}\n${result.truncated ? '注意：结果已被截断，上面只是前一部分行。\n' : ''}如检查结果提示异常，先修正 SQL 重查（同一问题最多 3 次）；口径仍不确定就向用户澄清。请只依据以上真实结果作答，并说明用到的表与口径，给出 confidence（高/中/低）和 assumptions。${formatTraceMark({ ctx, sql: args.sql, result })}`
    }
    if (!ctx.agentRootDir) throw new Error('当前会话没有可用的沙箱目录，无法保存文件；请去掉 saveToFile 后重试。')
    const file = service.writeResultFile(result, { dir: path.join(ctx.agentRootDir, 'SANDBOX', 'dataquery'), format: args.saveToFile })
    const preview = formatResultTable({ ...result, rows: result.rows.slice(0, 20) }, { maxChars: 4000 })
    return [
      `已把 ${result.rows.length} 行结果保存为文件（${result.truncated ? '结果已按行数上限截断' : '完整结果'}）。`,
      `沙箱路径: /SANDBOX/dataquery/${path.basename(file)}`,
      `绝对路径: ${file}`,
      `可用 python_repl 读取该文件做进一步分析（pandas.read_csv 需指定 encoding='utf-8-sig'）。`,
      '',
      `前 ${preview.shownRows} 行预览：`,
      preview.text,
      '',
      formatWarnings(result.warnings),
      `如检查结果提示异常，先修正 SQL 重查（同一问题最多 3 次）。请只依据真实结果作答，并说明用到的表与口径，给出 confidence（高/中/低）和 assumptions。${formatTraceMark({ ctx, sql: args.sql, result })}`
    ].join('\n')
  },
  meta: { requireApproval: true, exposedViaMcp: true, group: 'dataquery' }
})
