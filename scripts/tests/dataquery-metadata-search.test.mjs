import test from 'node:test'
import assert from 'node:assert/strict'
import {
  isSensitiveColumn, isContactColumn, maskText, maskSampleRows
} from '../../src-electron/dataquery/mask.js'
import {
  tableIdFor, columnIdFor, inferColumnRole, normalizeTable, normalizeColumn, planMetadataMerge
} from '../../src-electron/dataquery/metadata.js'
import {
  tokenize, tokenizeQuery, buildTableIndex, searchTables, rankEntries,
  setSemanticReranker, rerankSearchResults, buildContextPack, formatTableForContext
} from '../../src-electron/dataquery/search.js'

test('脱敏：敏感列识别与 PII 形态打码', () => {
  for (const name of ['password', 'user_password', 'pwd', 'id_card_no', 'idcard', 'salary', '工资', '银行卡号', 'api_key', 'access_token']) {
    assert.equal(isSensitiveColumn(name), true, name)
  }
  for (const name of ['name', 'order_status', 'amount', 'remark', 'ids']) {
    assert.equal(isSensitiveColumn(name), false, name)
  }
  assert.equal(isContactColumn('mobile'), true)
  assert.equal(isContactColumn('联系电话'), true)
  assert.equal(isContactColumn('amount'), false)

  assert.equal(maskText('13812345678'), '13***78')
  assert.equal(maskText('身份证 110101199001011234'), '身份证 11***34')
  assert.equal(maskText('a.b@example.com'), 'a.***om')
  assert.equal(maskText('6222020200112345678'), '62***78')
  assert.equal(maskText('订单号 20240001'), '订单号 20240001', '位数不够的数字不打码')
  assert.equal(maskText('x'.repeat(200)), `${'x'.repeat(120)}…`)
  assert.equal(maskText(null), null)
  assert.equal(maskText(42), '42')
  assert.equal(maskText({ a: 1 }), '{"a":1}')

  const masked = maskSampleRows({
    columns: ['id', 'name', 'password', 'mobile', 'note'],
    rows: [[1, '张三', 'p@ss', '13812345678', '13812345678']]
  }, { maskContacts: false })
  assert.deepEqual(masked.rows[0], [1, '张三', '***', '13***78', '13***78'], '敏感列整列打码；其余单元格按形态打码，短数字保留原类型')
  const asNumber = maskSampleRows({ columns: ['id', 'mobile'], rows: [[13812345678, true]] })
  assert.deepEqual(asNumber.rows[0], ['13***78', true], '以数字存储的手机号同样要打码')
  const byConfig = maskSampleRows({ columns: ['id', 'remark'], rows: [[1, '内部备注']] }, { sensitiveColumns: ['REMARK'] })
  assert.deepEqual(byConfig.rows[0], [1, '***'], '数据源额外配置的敏感列不区分大小写')
})

test('字段角色推断', () => {
  const role = (name, dataType, isPrimaryKey = false) => inferColumnRole({ name, dataType, isPrimaryKey })
  assert.equal(role('id', 'bigint', true), 'id')
  assert.equal(role('user_id', 'int'), 'id')
  assert.equal(role('dept_code', 'varchar(20)'), 'id')
  assert.equal(role('status_code', 'varchar(10)'), 'dimension', '状态编码是可分组的维度，不是关联键')
  assert.equal(role('order_type', 'varchar(10)'), 'dimension')
  assert.equal(role('created_at', 'datetime'), 'time')
  assert.equal(role('order_date', 'date'), 'time')
  assert.equal(role('birthday', 'varchar(10)'), 'time')
  assert.equal(role('amount', 'decimal(18,2)'), 'measure')
  assert.equal(role('qty', 'UInt64'), 'measure')
  assert.equal(role('is_deleted', 'tinyint(1)'), 'measure')
  assert.equal(role('name', 'varchar(50)'), 'dimension')
  assert.equal(role('remark', 'text'), 'dimension')
})

const rawOrderColumns = [
  { name: 'id', dataType: 'bigint', nullable: false, position: 1, isPrimaryKey: true, primaryKeyPosition: 1 },
  { name: 'user_id', dataType: 'int', nullable: false, position: 2, comment: '下单用户' },
  { name: 'amount', dataType: 'decimal(18,2)', nullable: true, position: 3 },
  { name: 'created_at', dataType: 'datetime', nullable: false, position: 4 }
]

function rawOrders() {
  return normalizeTable(
    { schema: 'sales', name: 'orders', kind: 'table', comment: '订单主表', rowCount: 1200 },
    rawOrderColumns,
    [{ name: 'fk_user', columns: ['user_id'], refSchema: 'sales', refTable: 'users', refColumns: ['id'] }],
    'ds-1'
  )
}

test('归一化：稳定 ID、主键顺序、指纹只随物理结构变化', () => {
  const orders = rawOrders()
  assert.equal(tableIdFor('ds-1', 'Sales', 'ORDERS'), orders.id, 'schema / 表名大小写不影响 ID')
  assert.notEqual(tableIdFor('ds-2', 'sales', 'orders'), orders.id)
  assert.notEqual(tableIdFor('ds-1', 'crm', 'orders'), orders.id)
  assert.equal(columnIdFor(orders.id, 'Amount'), orders.columns.find(c => c.columnName === 'amount').id)

  assert.deepEqual(orders.primaryKey, ['id'])
  assert.deepEqual(orders.foreignKeys, [{ name: 'fk_user', columns: ['user_id'], refSchema: 'sales', refTable: 'users', refColumns: ['id'] }])
  assert.equal(orders.rowCount, 1200)
  assert.equal(orders.columns.find(c => c.columnName === 'user_id').comment, '下单用户')
  assert.equal(normalizeColumn({ name: 'password', dataType: 'varchar' }, orders.id).sensitive, true)
  assert.equal(normalizeTable({ schema: '', name: 'x', rowCount: -1 }, [], [], 'ds-1').rowCount, null)

  // 行数变化不算结构变化；外键必须保持一致，列的返回顺序不影响结果
  const moreRows = normalizeTable({ schema: 'sales', name: 'orders', kind: 'table', comment: '订单主表', rowCount: 9999 },
    [...rawOrderColumns].reverse(), orders.foreignKeys, 'ds-1')
  assert.equal(moreRows.fingerprint, orders.fingerprint, '驱动返回的列顺序不同、行数不同，指纹应一致')
  const changed = normalizeTable({ schema: 'sales', name: 'orders', kind: 'table', comment: '订单主表', rowCount: 1200 },
    [{ name: 'id', dataType: 'bigint', nullable: false, position: 1, isPrimaryKey: true, primaryKeyPosition: 1 }], [], 'ds-1')
  assert.notEqual(changed.fingerprint, orders.fingerprint)
})

test('增量合并：结构未变保留人工标注，结构变化保留同名列标注，消失的表进入删除清单', () => {
  const orders = rawOrders()
  const users = normalizeTable({ schema: 'sales', name: 'users', rowCount: 3 },
    [{ name: 'id', dataType: 'bigint', nullable: false, position: 1, isPrimaryKey: true, primaryKeyPosition: 1 }], [], 'ds-1')
  const legacy = normalizeTable({ schema: 'sales', name: 'legacy' }, [], [], 'ds-1')

  const existing = [
    { ...orders, businessName: '销售订单', description: '只含未删除订单', synonyms: ['成交流水'], tags: ['核心'], ignored: false,
      columns: orders.columns.map(c => ({ ...c, businessName: c.columnName === 'amount' ? '订单金额' : '', role: c.columnName === 'amount' ? 'measure' : '' })) },
    { ...users, businessName: '用户' , columns: users.columns },
    { ...legacy, columns: [] }
  ]

  // 第一次：只有 orders 的注释变了（视为结构变化），users 原样，legacy 消失，新增 items
  const ordersChanged = normalizeTable({ schema: 'sales', name: 'orders', kind: 'table', comment: '订单主表（含退款）', rowCount: 1300 },
    [...rawOrderColumns, { name: 'refund_amount', dataType: 'decimal(18,2)', nullable: true, position: 5 }],
    orders.foreignKeys, 'ds-1')
  const items = normalizeTable({ schema: 'sales', name: 'order_items' }, [{ name: 'order_id', dataType: 'bigint', position: 1 }], [], 'ds-1')
  const plan = planMetadataMerge(existing, [ordersChanged, users, items])

  assert.equal(plan.unchanged, 1)
  assert.equal(plan.changed, 2)
  assert.deepEqual(plan.remove, [legacy.id])
  assert.equal(plan.upsert.length, 3)

  const mergedOrders = plan.upsert.find(t => t.tableName === 'orders')
  assert.deepEqual(mergedOrders.manual, { businessName: '销售订单', description: '只含未删除订单', synonyms: ['成交流水'], tags: ['核心'], ignored: false })
  const amountId = orders.columns.find(c => c.columnName === 'amount').id
  assert.deepEqual(mergedOrders.columnManual[amountId], { businessName: '订单金额', role: 'measure', sensitive: false }, '同名列的人工标注（含敏感标记）保留')
  const refundId = ordersChanged.columns.find(c => c.columnName === 'refund_amount').id
  assert.equal(mergedOrders.columnManual[refundId], undefined, '新增列不带旧标注')

  const mergedUsers = plan.upsert.find(t => t.tableName === 'users')
  assert.deepEqual(mergedUsers.manual, { businessName: '用户' })
  const userId = users.columns[0].id
  assert.deepEqual(mergedUsers.columnManual[userId], { sensitive: false }, '结构未变的表也要带回列级标注，否则落库重建列时会丢失')
  assert.deepEqual(plan.upsert.find(t => t.tableName === 'order_items').manual, {})
})

// ========== 检索 ==========

function sampleTables() {
  const ds = 'ds-1'
  const build = (raw, columns, foreignKeys, manual = {}, columnManual = {}) => {
    const table = normalizeTable(raw, columns, foreignKeys, ds)
    return {
      ...table,
      businessName: '', description: '', synonyms: [], tags: [], ignored: false,
      ...manual,
      columns: table.columns.map(column => ({ ...column, businessName: '', description: '', synonyms: [], enumValues: [], role: '', ...(columnManual[column.columnName] || {}) }))
    }
  }
  return [
    build({ schema: 'sales', name: 'orders', comment: '订单主表', rowCount: 1200 }, [
      { name: 'id', dataType: 'bigint', nullable: false, position: 1, isPrimaryKey: true, primaryKeyPosition: 1 },
      { name: 'user_id', dataType: 'int', position: 2 },
      { name: 'amount', dataType: 'decimal(18,2)', position: 3 },
      { name: 'status', dataType: 'varchar(10)', position: 4 },
      { name: 'created_at', dataType: 'datetime', position: 5 }
    ], [], { businessName: '订单', synonyms: ['销售订单', '成交流水'] }, { amount: { businessName: '订单金额', role: 'measure' } }),
    build({ schema: 'sales', name: 'order_items', comment: '订单明细', rowCount: 9800 }, [
      { name: 'order_id', dataType: 'bigint', position: 1 },
      { name: 'product_name', dataType: 'varchar(100)', position: 2 },
      { name: 'qty', dataType: 'int', position: 3 },
      { name: 'price', dataType: 'decimal(18,2)', position: 4 }
    ], [], {}, { product_name: { businessName: '商品名称' } }),
    build({ schema: 'crm', name: 'customers', rowCount: 300 }, [
      { name: 'id', dataType: 'bigint', position: 1, isPrimaryKey: true, primaryKeyPosition: 1 },
      { name: 'name', dataType: 'varchar(50)', position: 2 },
      { name: 'phone', dataType: 'varchar(20)', position: 3 },
      { name: 'level', dataType: 'varchar(10)', position: 4 }
    ], [], { businessName: '客户', description: '客户主数据' }, { phone: { businessName: '手机号' } }),
    build({ schema: 'hr', name: 'emp_salary', rowCount: 88 }, [
      { name: 'emp_id', dataType: 'int', position: 1 },
      { name: 'salary', dataType: 'decimal(10,2)', position: 1 },
      { name: 'month', dataType: 'varchar(7)', position: 3 }
    ], [], { businessName: '员工工资' }),
    build({ schema: 'oa', name: 'formtable_main_35', rowCount: 12 }, [{ name: 'id', dataType: 'int', position: 1 }]),
    build({ schema: 'tmp', name: 'tmp_cache', rowCount: 999999 }, [{ name: 'v', dataType: 'text', position: 1 }], [], { businessName: '缓存', ignored: true })
  ]
}

test('分词：标识符按驼峰 / 下划线 / 数字拆分，中文保留整段与二元片段', () => {
  assert.deepEqual(tokenize('HrmResource'), ['hrm', 'resource'])
  assert.deepEqual(tokenize('formtable_main_35'), ['formtable', 'main', '35'])
  assert.deepEqual(tokenize('workflow_RequestBase2'), ['workflow', 'request', 'base2'], '字母加数字的片段保持完整（dt2、base2）')
  assert.deepEqual(tokenize('报销金额'), ['报销金额', '报销', '销金', '金额'])
  assert.deepEqual(tokenize('订单order表'), ['订单', '订单', 'order', '表'])
  assert.deepEqual(tokenize('ＡＢＣ ｘ'), ['abc'], '全角字符按 NFKC 归一，单字母丢弃')
  assert.deepEqual(tokenize(''), [])
  assert.deepEqual(tokenize(null), [])
  const query = tokenizeQuery('帮我查询一下上个月各部门的报销金额')
  assert.ok(query.includes('报销') && query.includes('金额') && query.includes('部门'))
  for (const stop of ['帮我', '查询', '一下', '一个']) assert.ok(!query.includes(stop), stop)
})

test('表检索：同义词与业务名优先召回，字段按命中排序，忽略的表不出现', () => {
  const index = buildTableIndex(sampleTables())

  const sales = searchTables(index, '上个月各渠道的销售金额', { topK: 3 })
  assert.equal(sales[0].table.tableName, 'orders', '同义词里的“销售”应把订单表排到第一')
  assert.equal(sales[0].strong, true)
  assert.equal(sales[0].columns[0].column.columnName, 'amount', '“金额”命中业务名，订单金额列应排第一')

  const items = searchTables(index, '订单明细里有哪些商品', { topK: 3 })
  const names = items.map(item => `${item.table.schemaName}.${item.table.tableName}`)
  assert.ok(names.includes('sales.order_items') && names.includes('sales.orders'))
  const detail = items.find(item => item.table.tableName === 'order_items')
  assert.equal(detail.columns[0].column.columnName, 'product_name', '“商品”命中业务名，商品名称列应排第一')

  const customers = searchTables(index, '客户的手机号都是多少', { topK: 2 })
  assert.equal(customers[0].table.tableName, 'customers')
  assert.equal(customers[0].columns[0].column.columnName, 'phone')

  assert.equal(searchTables(index, '员工工资', { topK: 1 })[0].table.tableName, 'emp_salary')
  const form = searchTables(index, 'formtable_main_35 的数据', { topK: 2 })
  assert.equal(form[0].table.tableName, 'formtable_main_35')
  assert.ok(form[0].matched.includes('35') && form[0].matched.includes('formtable'))

  const all = searchTables(index, '订单', { topK: 50 })
  assert.ok(!all.some(item => item.table.schemaName === 'tmp'), 'ignored 的表不应被检索到')

  assert.deepEqual(searchTables(index, '写一首关于秋天的诗', { topK: 5 }), [], '无关问题不应召回任何表')
  assert.deepEqual(searchTables(buildTableIndex([]), '订单'), [])
  assert.deepEqual(searchTables(index, '   '), [])
  assert.deepEqual(searchTables(null, '订单'), [])

  const strict = searchTables(index, '订单', { topK: 5, minScore: 1000 })
  assert.deepEqual(strict, [], 'minScore 过滤生效')
})

test('指标 / 示例排序与语义重排', async () => {
  const terms = [
    { id: 't1', name: '净成交额', aliases: ['成交金额'], definition: "SUM(amount) FILTER (WHERE status = 'paid')", unit: '元' },
    { id: 't2', name: '活跃用户数', aliases: ['MAU'], definition: 'COUNT(DISTINCT user_id)' },
    { id: 't3', name: '已支付', aliases: [], definition: "orders.status = 'paid'" }
  ]
  const fields = [[4, e => e.name], [3.5, e => e.aliases], [1, e => e.definition]]
  assert.equal(rankEntries(terms, '上个月净成交额是多少', fields)[0].entry.id, 't1')
  assert.deepEqual(rankEntries(terms, '写一首诗', fields), [])
  assert.deepEqual(rankEntries([], '净成交额', fields), [])

  const index = buildTableIndex(sampleTables())
  const ranked = searchTables(index, '订单', { topK: 3 })
  assert.ok(ranked.length >= 2)

  // 关键词分数接近时，语义分数可以把后者提前
  const stub = async (_query, texts) => texts.map((_text, i) => (i === 1 ? 1 : 0))
  setSemanticReranker(stub)
  const close = [
    { table: { id: 'a', tableName: 'a', columns: [] }, score: 10, columns: [], matched: [] },
    { table: { id: 'b', tableName: 'b', columns: [] }, score: 9, columns: [], matched: [] }
  ]
  const reranked = await rerankSearchResults(close, 'x')
  assert.deepEqual(reranked.map(item => item.table.id), ['b', 'a'])
  assert.equal(reranked[0].semanticScore, 1)

  // 但同义词精确命中与仅注释命中的差距足够大时，满分语义分也不能把弱结果提前
  const conservative = await rerankSearchResults(ranked, '订单')
  assert.deepEqual(conservative.map(item => item.table.tableName), ranked.map(item => item.table.tableName))

  setSemanticReranker(async () => { throw new Error('embedding unavailable') })
  assert.deepEqual((await rerankSearchResults(ranked, '订单')).map(item => item.table.tableName), ranked.map(item => item.table.tableName), '重排失败退回关键词顺序')

  setSemanticReranker(() => new Promise(() => {}))
  assert.equal((await rerankSearchResults(ranked, '订单', { timeoutMs: 50 }))[0].table.tableName, ranked[0].table.tableName, '重排超时退回关键词顺序')

  setSemanticReranker(null)
  assert.equal((await rerankSearchResults(ranked, '订单'))[0].fusedScore, undefined, '关闭重排后不附加字段')
})

test('上下文装配：限表数、限列数、限总长', () => {
  const index = buildTableIndex(sampleTables())
  const results = searchTables(index, '上个月各渠道的销售额', { topK: 5 })
  const text = formatTableForContext(results[0].table, results[0].columns, { maxColumns: 3 })
  assert.ok(text.includes('sales.orders（订单）'), text)
  assert.ok(text.includes('约 1200 行'))
  assert.ok(text.includes('同义词: 销售订单、成交流水'))
  assert.ok(text.includes('id(bigint, 主键, 非空)'), text)
  assert.ok(text.includes('amount(订单金额, decimal(18,2))'), text)
  assert.ok(text.includes('另有'), '列被截断时提示可查看详情')

  const pack = buildContextPack({
    query: '上个月各渠道的销售额',
    results,
    terms: [{ name: '净成交额', aliases: ['成交金额'], unit: '元', definition: 'SUM(amount)', notes: '不含退款' }],
    examples: [{ question: '本月销售额', sql: 'SELECT SUM(amount) FROM sales.orders' }],
    maxTables: 2,
    maxColumns: 3
  })
  assert.ok(pack.text.startsWith('【智能问数上下文】用户问题：上个月各渠道的销售额'))
  assert.ok(pack.text.includes('指标口径与业务术语'))
  assert.ok(pack.text.includes('净成交额 （又称：成交金额） [元] = SUM(amount)'))
  assert.ok(pack.text.includes('相似的已验证示例'))
  assert.deepEqual(pack.tableIds, results.slice(0, 2).map(item => item.table.id), '最多带 maxTables 张表')

  const tiny = buildContextPack({ query: 'x', results, maxChars: 200 })
  assert.ok(tiny.text.length <= 200 + 60)
  assert.ok(tiny.text.includes('上下文已截断'))
  assert.equal(buildContextPack({ query: '无关问题', results: [] }).text, '', '没有检索结果就不产生注入文本')
})
