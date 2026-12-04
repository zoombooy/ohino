import test from 'node:test'
import assert from 'node:assert/strict'
import {
  kgId,
  normalizeLabel,
  buildDataqueryGraph,
  buildAliasIndex,
  buildRagGraph,
  findSeedIdsFromText,
  expandNeighbors,
  formatGraphContext,
  isAgentPath,
  mergeGraphs
} from '../../src-electron/knowledge-graph/model.js'

const sampleMetadata = () => ({
  datasources: [{ id: 'ds1', name: '现场库', database: 'yxzhdb' }],
  tables: [
    {
      id: 't1', datasourceId: 'ds1', schemaName: 'yxyth_yj', tableName: 't_check_plan',
      businessName: '检查计划表', synonyms: ['计划表'], comment: '检查计划主表',
      foreignKeys: [{ name: 'fk_task', columns: ['task_id'], refSchema: 'yxyth_yj', refTable: 't_dispatch', refColumns: ['id'] }],
      ignored: false
    },
    {
      id: 't2', datasourceId: 'ds1', schemaName: 'yxyth_yj', tableName: 't_dispatch',
      businessName: '派工表', synonyms: [], comment: '', foreignKeys: [], ignored: false
    }
  ],
  columns: [
    { id: 'c1', tableId: 't1', datasourceId: 'ds1', columnName: 'plan_id', businessName: '计划编号', synonyms: ['编号'], sensitive: 0, comment: '计划唯一编号' },
    { id: 'c2', tableId: 't1', datasourceId: 'ds1', columnName: 'secret_token', businessName: '令牌', sensitive: 1, comment: '敏感字段' }
  ],
  terms: [
    {
      id: 'term1', datasourceId: 'ds1', kind: 'metric', name: '检查计划',
      aliases: ['计划'], definition: '检查工作的计划口径', tables: ['yxyth_yj.t_check_plan'], enabled: 1
    },
    {
      id: 'term2', datasourceId: 'ds1', kind: 'term', name: '计划编号口径',
      aliases: ['编号口径'], definition: '按计划编号统计', tables: ['plan_id'], enabled: 1
    }
  ],
  examples: [{
    id: 'e1', datasourceId: 'ds1', question: '查询检查计划', sql: 'select plan_id from yxyth_yj.t_check_plan',
    tables: ['t_check_plan'], verified: 1, source: 'manual'
  }]
})

test('图谱纯函数：稳定 ID 与归一化', () => {
  assert.equal(kgId('a', 'b'), kgId('a', 'b'))
  assert.notEqual(kgId('a', 'b'), kgId('a', 'c'))
  assert.equal(normalizeLabel(' 检查 计划_t '), '检查计划t')
  assert.equal(isAgentPath('data/knowledge/agent/临时.md'), true)
  assert.equal(isAgentPath('data/knowledge/personal/规则.md'), false)
})

test('问数元数据构建三层图谱：映射/外键/包含/证据齐全', () => {
  const graph = buildDataqueryGraph(sampleMetadata())
  const kinds = new Set(graph.nodes.map(node => node.kind))
  for (const kind of ['term', 'table', 'column', 'example']) assert.ok(kinds.has(kind), `缺少 ${kind} 节点`)

  const relations = new Set(graph.edges.map(edge => edge.relation))
  for (const relation of ['maps_to', 'contains', 'fk', 'supports']) assert.ok(relations.has(relation), `缺少 ${relation} 关系`)

  // 敏感列不建节点
  assert.equal(graph.nodes.some(node => node.attrs.columnName === 'secret_token'), false)
  // 只存问题文本，不把 SQL 落进证据
  assert.equal(graph.evidence.some(item => String(item.snippet).includes('select plan_id')), false)
  assert.ok(graph.evidence.some(item => item.evidenceType === 'verified_sql'))
  // 术语 tables 字段可能是列名，需同时连到列与所属表
  assert.ok(graph.edges.some(edge => edge.relation === 'maps_to' && edge.attrs.via === 'column'))
  assert.ok(graph.edges.some(edge => edge.relation === 'maps_to' && edge.attrs.via === 'column_table'))
  // 别名覆盖业务名、表名、术语别名
  const aliases = graph.aliases.map(item => item.normalizedAlias)
  for (const alias of ['检查计划表', '计划表', '计划编号', '编号', '计划']) {
    assert.ok(aliases.includes(alias), `缺少别名 ${alias}`)
  }
})

test('RAG 父块按别名生成提及边，并排除 agent 目录', () => {
  const graph = buildDataqueryGraph(sampleMetadata())
  const aliasIndex = buildAliasIndex(graph.nodes, graph.aliases)
  const rag = buildRagGraph({
    parentDocs: [
      { uuid: 'p1', source_path: 'data/knowledge/personal/计划规范.md', content: '检查计划需要关联检查计划表与派工表。' },
      { uuid: 'p2', source_path: 'data/knowledge/agent/临时.md', content: '检查计划表不应进入图谱' }
    ],
    aliasIndex,
    maxDocs: 10
  })
  assert.equal(rag.nodes.length, 1)
  assert.equal(rag.nodes[0].sourceId, 'p1')
  assert.ok(rag.edges.length >= 2)
  assert.ok(rag.evidence[0].snippet.includes('检查计划'))
})

test('两跳扩展返回可解释路径与证据文本', () => {
  const dataquery = buildDataqueryGraph(sampleMetadata())
  const rag = buildRagGraph({
    parentDocs: [{ uuid: 'p1', source_path: 'data/knowledge/personal/计划规范.md', content: '检查计划落在检查计划表' }],
    aliasIndex: buildAliasIndex(dataquery.nodes, dataquery.aliases)
  })
  const graph = mergeGraphs(dataquery, rag)
  const seeds = findSeedIdsFromText('检查计划', buildAliasIndex(graph.nodes, graph.aliases), 3)
  assert.ok(seeds.length > 0)

  const expanded = expandNeighbors(graph, seeds, { hops: 2, limit: 20 })
  assert.ok(expanded.nodes.some(item => item.depth === 1))
  assert.ok(expanded.nodes.some(item => item.depth === 2))
  assert.ok(expanded.edges.every(edge => edge.id))

  const text = formatGraphContext(expanded, graph.evidence, { maxItems: 10 })
  assert.match(text, /【知识图谱扩展】/)
  assert.match(text, /maps_to|mentions/)
  assert.match(text, /证据：/)
})
