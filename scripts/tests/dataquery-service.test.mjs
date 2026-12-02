import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import initSqlJs from 'sql.js'
import { setDataDir, initDb, closeDb, getDataqueryMetaVersion, getDataqueryDatasourceCredential, saveMessage } from '../../src-electron/db.js'
import { setDataDir as setConfigDataDir } from '../../src-electron/config.js'
import { decryptSecret } from '../../src-electron/workbench-crypto.js'
import { closeAllSqliteWorkers } from '../../src-electron/dataquery/drivers/sqlite.js'
import * as service from '../../src-electron/dataquery/service.js'
import { normalizeAnnotationSuggestion, applySuggestionToAnnotation } from '../../src-electron/dataquery/annotate.js'
import { formatResultTable, serializeRows } from '../../src-electron/dataquery/format.js'

// 走真实链路：sql.js 本地库 → SQLite worker → 服务层 → 应用自己的 SQLite 持久化

let dir
let dbFile
let dsId
const ids = {}

function fileHash(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
}

async function createDb(file, { mutate = null } = {}) {
  const SQL = await initSqlJs()
  const db = new SQL.Database()
  db.run(`
    CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT NOT NULL, phone TEXT, password TEXT, created_at TEXT);
    CREATE TABLE orders (id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), amount REAL, status TEXT DEFAULT 'new');
    CREATE TABLE items (id INTEGER PRIMARY KEY, order_id INTEGER, product_name TEXT, qty INTEGER);
    CREATE VIEW v_users AS SELECT id, name FROM users;
  `)
  for (let i = 1; i <= 250; i += 1) {
    db.run('INSERT INTO users (id, name, phone, password) VALUES (?, ?, ?, ?)', [i, `user${i}`, `1380000${String(i).padStart(4, '0')}`, 'p@ss'])
    db.run('INSERT INTO orders (id, user_id, amount, status) VALUES (?, ?, ?, ?)', [i, ((i - 1) % 50) + 1, i * 1.5, i % 2 ? 'paid' : 'new'])
  }
  if (mutate) mutate(db)
  fs.writeFileSync(file, Buffer.from(db.export()))
  db.close()
}

const errorCode = code => error => error.code === code

test('数据源：校验、加密存储、局部更新不清空连接信息', async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dq-service-'))
  dbFile = path.join(dir, 'sample.db')
  await createDb(dbFile)
  setDataDir(dir)
  setConfigDataDir(dir)
  await initDb()

  assert.throws(() => service.saveDatasource({ name: '', driverId: 'sqlite', database: dbFile }), /名称不能为空/)
  assert.throws(() => service.saveDatasource({ name: 'x', driverId: 'nope' }), errorCode('UNKNOWN_DRIVER'))
  assert.throws(() => service.saveDatasource({ name: 'x', driverId: 'mysql', host: '' }), /主机地址/)
  assert.throws(() => service.saveDatasource({ name: 'x', driverId: 'clickhouse', host: 'ch.local' }), /http/)
  assert.throws(() => service.saveDatasource({ name: 'x', driverId: 'sqlite' }), /SQLite 数据库文件/)
  assert.throws(() => service.saveDatasource({ name: 'x', driverId: 'sqlite', database: dbFile, id: 'missing' }), errorCode('NOT_FOUND'))

  const created = service.saveDatasource({ name: '示例库', driverId: 'sqlite', database: dbFile, password: 'secret' })
  dsId = created.id
  assert.equal(created.hasPassword, true)
  assert.equal(created.passwordEnc, undefined, '对外对象不能带出加密串')
  assert.ok(!JSON.stringify(created).includes('secret'), '明文密码不能出现在任何返回值里')
  assert.equal(created.options.approvalMode, 'always', '默认逐条审批')
  assert.equal(created.scanStatus, 'never')
  assert.equal(decryptSecret(getDataqueryDatasourceCredential(dsId).passwordEnc), 'secret', '密码以可解密的密文落库')

  // 只改名字：主机 / 文件 / 密码都必须保留
  const renamed = service.saveDatasource({ id: dsId, name: '改名了' })
  assert.equal(renamed.name, '改名了')
  assert.equal(renamed.database, dbFile)
  assert.equal(renamed.hasPassword, true)
  service.saveDatasource({ id: dsId, name: '改名了', password: '' })
  assert.equal(decryptSecret(getDataqueryDatasourceCredential(dsId).passwordEnc), 'secret', '密码留空表示不修改')
  service.saveDatasource({ id: dsId, name: '改名了', password: 'newpass' })
  assert.equal(decryptSecret(getDataqueryDatasourceCredential(dsId).passwordEnc), 'newpass')

  // options 部分更新
  const tightened = service.saveDatasource({ id: dsId, name: '示例库', options: { approvalMode: 'auto', maxRows: 50 } })
  assert.equal(tightened.options.approvalMode, 'auto')
  assert.equal(tightened.options.maxRows, 50)
  assert.equal(tightened.options.maskContacts, true, '没传的选项沿用默认值')
  const clamped = service.saveDatasource({ id: dsId, name: '示例库', options: { approvalMode: 'always', maxRows: 99999, queryTimeoutMs: 0 } })
  assert.equal(clamped.options.maxRows, 100, '行数上限不能超过自动通道的硬上限')
  assert.equal(clamped.options.queryTimeoutMs, 15000, '非法时限回落到默认值')
  assert.equal(clamped.options.approvalMode, 'always')

  // 界面上切换“启用 / 停用”只传 id 和 enabled：名称、连接信息、密码都必须原样保留
  const toggled = service.saveDatasource({ id: dsId, enabled: false })
  assert.equal(toggled.enabled, false)
  assert.equal(toggled.name, '示例库')
  assert.equal(toggled.driverId, 'sqlite')
  assert.equal(toggled.database, dbFile)
  assert.equal(toggled.hasPassword, true)
  service.saveDatasource({ id: dsId, enabled: true })

  const listed = service.listDatasources()
  assert.equal(listed.length, 1)
  assert.deepEqual(service.listDriversForUi().map(d => d.id), ['sqlite', 'clickhouse', 'mysql', 'postgres', 'mssql', 'jdbc'])
  const withDrivers = await service.listDatasourcesWithDrivers()
  assert.equal(withDrivers.drivers.find(d => d.id === 'sqlite').available, true)
})

test('扫描范围保护：JDBC 未限定 Schema 且表数过大时给出可操作提示', () => {
  const scope = { driverId: 'jdbc', schemaWhitelist: [] }
  assert.doesNotThrow(() => service.assertScanScope(scope, 1000))
  assert.throws(() => service.assertScanScope(scope, 48831), errorCode('SCHEMA_SCOPE_REQUIRED'))
  assert.throws(() => service.assertScanScope(scope, 48831), /库\(Schema\)白名单/)
  assert.doesNotThrow(() => service.assertScanScope({ driverId: 'jdbc', schemaWhitelist: ['yth_kf_yj_l'] }, 48831))
  assert.doesNotThrow(() => service.assertScanScope({ driverId: 'sqlite', schemaWhitelist: [] }, 48831))
})

test('JDBC 元数据扫描：按 schema 分批查列，避免全库 getColumns 超时', async () => {
  const calls = []
  const conn = {
    async listColumns(table) {
      calls.push(table?.schema || '(all)')
      if (!table?.schema) return { columns: [{ schema: 's1', table: 't', name: 'all' }], foreignKeys: [] }
      return {
        columns: [{ schema: table.schema, table: 't', name: `c_${table.schema}` }],
        foreignKeys: [{ schema: table.schema, table: 't', name: `fk_${table.schema}` }]
      }
    }
  }
  const tables = [{ schema: 's1' }, { schema: 's2' }, { schema: 's1' }, { schema: '' }]

  const normal = await service.collectColumnsForTables(conn, tables)
  assert.deepEqual(calls, ['(all)'], '非 JDBC 驱动仍一次性查询')
  assert.equal(normal.columns.length, 1)

  calls.length = 0
  const batched = await service.collectColumnsForTables(conn, tables, { batchedBySchema: true })
  assert.deepEqual(calls, ['s1', 's2'], '按实际扫到的 schema 分批，去重且忽略空 schema')
  assert.deepEqual(batched.columns.map(c => c.name), ['c_s1', 'c_s2'])
  assert.deepEqual(batched.foreignKeys.map(f => f.name), ['fk_s1', 'fk_s2'])

  calls.length = 0
  const empty = await service.collectColumnsForTables(conn, [], { batchedBySchema: true })
  assert.deepEqual(calls, [], '没有表时不应发起任何列查询')
  assert.equal(empty.columns.length, 0)
})

test('连通性测试与元数据扫描：标注在重新扫描后保留，失败不影响已有元数据', async () => {
  const tested = await service.testDatasource(dsId)
  assert.equal(tested.ok, true, tested.error)
  assert.equal(tested.driverVerified, true)
  assert.equal(service.getDatasource(dsId).testStatus, 'ok')

  const missing = service.saveDatasource({ name: '不存在的库', driverId: 'sqlite', database: path.join(dir, 'nope.db') })
  const failed = await service.testDatasource(missing.id)
  assert.equal(failed.ok, false)
  assert.match(failed.error, /不存在|不可读/)
  assert.equal(service.getDatasource(missing.id).testStatus, 'error')

  const scanned = await service.scanDatasource(dsId)
  assert.equal(scanned.ok, true, scanned.error)
  assert.equal(scanned.tableCount, 4)
  assert.ok(scanned.columnCount >= 15)
  const datasource = service.getDatasource(dsId)
  assert.equal(datasource.scanStatus, 'ok')
  assert.ok(datasource.lastScanAt)

  const { total, tables } = service.listTables({ datasourceId: dsId })
  assert.equal(total, 4)
  ids.orders = tables.find(t => t.tableName === 'orders').id
  ids.users = tables.find(t => t.tableName === 'users').id
  ids.items = tables.find(t => t.tableName === 'items').id

  const orders = service.getTableDetail(ids.orders)
  assert.deepEqual(orders.table.primaryKey, ['id'])
  assert.deepEqual(orders.table.foreignKeys.map(fk => `${fk.columns.join(',')}→${fk.refTable}(${fk.refColumns.join(',')})`), ['user_id→users(id)'])
  const amount = orders.columns.find(c => c.columnName === 'amount')
  assert.equal(amount.inferredRole, 'measure')
  assert.equal(orders.columns.find(c => c.columnName === 'user_id').inferredRole, 'id')
  assert.equal(orders.columns.find(c => c.columnName === 'created_at'), undefined)

  const versionBefore = getDataqueryMetaVersion()
  service.updateTableAnnotation(ids.orders, { businessName: '订单', synonyms: '销售订单, 成交流水', description: '只含未删除的订单' })
  service.updateColumnAnnotation(amount.id, { businessName: '订单金额', role: 'measure' })
  assert.throws(() => service.updateColumnAnnotation(amount.id, { role: 'fact' }), /id \/ dimension \/ measure \/ time/)
  assert.ok(getDataqueryMetaVersion() > versionBefore, '标注写入必须让检索索引缓存失效')

  // 库结构变了：加列、加表、删表；再扫描时标注保留、消失的表被清掉
  await createDb(dbFile, { mutate: db => {
    db.run('ALTER TABLE orders ADD COLUMN refund_amount REAL')
    db.run('CREATE TABLE audit_log (id INTEGER PRIMARY KEY, note TEXT)')
    db.run('DROP TABLE items')
  } })
  await new Promise(resolve => setTimeout(resolve, 30))
  const rescanned = await service.scanDatasource(dsId)
  assert.equal(rescanned.ok, true)
  assert.equal(rescanned.tableCount, 4, 'users + orders + v_users + audit_log')
  const after = service.getTableDetail(ids.orders)
  assert.equal(after.table.businessName, '订单')
  assert.deepEqual(after.table.synonyms, ['销售订单', '成交流水'])
  assert.equal(after.columns.find(c => c.columnName === 'amount').businessName, '订单金额')
  assert.equal(after.columns.find(c => c.columnName === 'amount').role, 'measure')
  assert.equal(after.columns.find(c => c.columnName === 'refund_amount').businessName, '', '新增列不带旧标注')
  assert.throws(() => service.getTableDetail(ids.items), errorCode('NOT_FOUND'), '被删除的表要清掉')

  // 只改名称、启用状态、执行选项：不算连接变化，不能被标成需要重新扫描
  service.saveDatasource({ id: dsId, name: '示例库（改名）' })
  service.saveDatasource({ id: dsId, enabled: false })
  service.saveDatasource({ id: dsId, enabled: true, options: { approvalMode: 'always' } })
  assert.equal(service.getDatasource(dsId).scanStatus, 'ok', '与连接无关的修改不应让元数据过期')
  // 改了连接信息（这里换成了不存在的文件）：标成 stale 提醒重新扫描，但旧元数据仍可查询
  const broken = service.saveDatasource({ id: dsId, name: '示例库', database: path.join(dir, 'gone.db') })
  assert.equal(broken.scanStatus, 'stale', '连接信息变化后应标记为需重新扫描')
  assert.equal(service.listTables({ datasourceId: dsId }).total, 4, 'stale 不清空元数据')

  // 指向不存在的文件时扫描失败，但已有元数据原样保留
  const failedScan = await service.scanDatasource(dsId)
  assert.equal(failedScan.ok, false)
  assert.equal(service.getDatasource(dsId).scanStatus, 'error')
  assert.match(service.getDatasource(dsId).lastScanError, /不存在|不可读/)
  assert.equal(service.listTables({ datasourceId: dsId }).total, 4, '扫描失败不能清空已有元数据')
  service.saveDatasource({ id: dsId, name: '示例库', database: dbFile })

  const resolved = service.resolveTable(dsId, { tableName: 'ORDERS' })
  assert.equal(resolved.found, true)
  assert.equal(resolved.detail.table.tableName, 'orders', '表名大小写不敏感')
  const unresolved = service.resolveTable(dsId, { tableName: 'no_such' })
  assert.equal(unresolved.found, false)
  assert.ok(unresolved.reason.includes('no_such'))
})

test('向导临时配置测试连接：不落库、不改已有数据源状态，且与保存走同一份校验', async () => {
  const before = service.listDatasources()
  const statusBefore = service.getDatasource(dsId).testStatus

  const ok = await service.testConnectionConfig({
    name: '未保存的连接', driverId: 'sqlite', database: dbFile, password: ''
  })
  assert.equal(ok.ok, true, ok.error)
  assert.equal(ok.driverVerified, true)
  assert.ok(Number.isFinite(ok.elapsedMs))

  const bad = await service.testConnectionConfig({
    name: '坏连接', driverId: 'sqlite', database: path.join(dir, 'nope.db')
  })
  assert.equal(bad.ok, false)
  assert.match(bad.error, /不存在|不可读/)

  // 与保存相同的参数校验：缺主机 / 非法 ClickHouse 地址都返回明确的失败而不是抛异常
  const noHost = await service.testConnectionConfig({ driverId: 'mysql', host: '' })
  assert.equal(noHost.ok, false)
  assert.match(noHost.error, /主机地址/)
  const badCh = await service.testConnectionConfig({ driverId: 'clickhouse', host: 'ch.local' })
  assert.equal(badCh.ok, false)
  assert.match(badCh.error, /http/)
  const badDriver = await service.testConnectionConfig({ driverId: 'nope', host: 'x' })
  assert.equal(badDriver.ok, false)
  assert.equal(badDriver.code, 'UNKNOWN_DRIVER')

  // 测试过程不能新增数据源，也不能改动已有数据源的连通性状态
  const after = service.listDatasources()
  assert.equal(after.length, before.length, '临时配置测试不应创建数据源')
  assert.equal(service.getDatasource(dsId).testStatus, statusBefore, '不应改动已有数据源的测试状态')
  assert.ok(!JSON.stringify(ok).includes(dbFile), '返回值不带出连接参数')
})

test('检索：关键词召回、口径与示例进入上下文，无关问题不注入', async () => {
  const hit = await service.search({ query: '上个月各渠道的销售金额' })
  assert.equal(hit.reason, undefined)
  assert.equal(hit.tables[0].tableName, 'orders', '同义词里的“销售”应把订单表排到第一')
  assert.equal(hit.tables[0].datasourceName, '示例库')
  assert.equal(hit.semantic, false, '没有配置 embedding 模型时按关键词排序，并如实标记')
  assert.ok(hit.text.includes('【智能问数上下文】'))
  assert.ok(hit.text.includes('orders（订单）'))
  assert.deepEqual(hit.terms, [])

  const miss = await service.search({ query: '写一首关于秋天的诗' })
  assert.equal(miss.reason, 'NO_MATCH')
  assert.equal(miss.text, '')
  const none = await service.search({ query: '订单', datasourceIds: ['not-a-datasource'] })
  assert.equal(none.reason, 'NO_DATASOURCE')

  const term = service.saveTerm({
    datasourceId: dsId, kind: 'metric', name: '净成交额', aliases: ['成交金额'],
    definition: "SUM(orders.amount) WHERE orders.status = 'paid'", unit: '元', notes: '不含退款'
  })
  assert.equal(term.kind, 'metric')
  assert.deepEqual(term.aliases, ['成交金额'])
  assert.throws(() => service.saveTerm({ datasourceId: dsId, name: '' }), /名称不能为空/)
  assert.throws(() => service.saveTerm({ datasourceId: 'missing', name: 'x' }), errorCode('NOT_FOUND'))
  const withTerm = await service.search({ query: '净成交额是多少' })
  assert.equal(withTerm.terms[0].name, '净成交额')
  assert.ok(withTerm.text.includes('指标口径与业务术语'))

  const example = service.saveExample({ datasourceId: dsId, question: '所有用户的数量', sql: 'SELECT COUNT(*) FROM users' })
  assert.equal(example.verified, true)
  assert.equal(example.tables.length, 1)
  assert.throws(() => service.saveExample({ datasourceId: dsId, question: 'x', sql: 'DELETE FROM users' }), errorCode('SQL_REJECTED'), '示例里的 SQL 必须先过护栏')
  const withExample = await service.search({ query: '用户数量' })
  assert.equal(withExample.examples[0].question, '所有用户的数量')
  assert.ok(withExample.text.includes('相似的已验证示例'))
  assert.equal(withExample.tables[0].tableName, 'users', '问题只命中示例、没有直接命中表时，把示例用到的表带出来')
  assert.equal(withExample.tables[0].viaExample, true)

  // 同义标注写入后，检索应立即能用到（索引缓存按元数据版本失效）
  service.updateTableAnnotation(ids.users, { businessName: '用户', synonyms: ['客户', '会员'] })
  const customers = await service.search({ query: '客户' })
  assert.equal(customers.tables[0].tableName, 'users')

  assert.equal(await service.searchForInjection('帮我写一首诗'), '', '没有强命中就不注入')
  const injected = await service.searchForInjection('销售订单的金额')
  assert.ok(injected.includes('orders（订单）'))
})

test('查询流水线：通道策略、护栏、限行、审计', async () => {
  const before = fileHash(dbFile)
  const logs = () => service.listQueryLogs({ datasourceId: dsId })

  // 默认逐条审批：免审批通道被策略拒绝，并且留审计
  await assert.rejects(service.runQuery({ datasourceId: dsId, sql: 'SELECT * FROM users' }), errorCode('APPROVAL_REQUIRED'))
  assert.equal(logs()[0].status, 'rejected')
  assert.match(logs()[0].error, /逐条人工审批/)

  // 审批通道放行
  const approved = await service.runQuery({ datasourceId: dsId, sql: 'SELECT id, name FROM users WHERE id <= 2 ORDER BY id', channel: 'large', source: 'agent', threadId: 't1' })
  assert.equal(approved.ok, true)
  assert.deepEqual(approved.columns, ['id', 'name'])
  assert.equal(approved.rows.length, 2)
  assert.equal(logs()[0].status, 'success')
  assert.equal(logs()[0].approval, true)
  assert.equal(logs()[0].threadId, 't1')

  // 界面控制台：用户自己敲的 SQL，按已确认处理
  const fromUi = await service.runQuery({ datasourceId: dsId, sql: 'SELECT COUNT(*) AS c FROM orders', channel: 'ui' })
  assert.deepEqual(fromUi.rows, [[250]])
  assert.equal(logs()[0].source, 'ui')
  assert.equal(logs()[0].approval, true)

  // 切到自动模式
  service.saveDatasource({ id: dsId, name: '示例库', options: { approvalMode: 'auto' } })

  const auto = await service.runQuery({ datasourceId: dsId, sql: 'SELECT id FROM users ORDER BY id', channel: 'auto' })
  assert.equal(auto.rows.length, 100, '默认最多 100 行')
  assert.equal(auto.truncated, true)
  assert.equal(logs()[0].approval, false)
  const clamped = await service.runQuery({ datasourceId: dsId, sql: 'SELECT id FROM users', maxRows: 100000, timeoutMs: 999999 })
  assert.equal(clamped.limits.maxRows, 100, '请求的行数被驱动上限封顶')
  assert.equal(clamped.limits.timeoutMs, 15000, '请求的时限被驱动上限封顶')
  service.saveDatasource({ id: dsId, name: '示例库', options: { maxRows: 20 } })
  const tightened = await service.runQuery({ datasourceId: dsId, sql: 'SELECT id FROM users' })
  assert.equal(tightened.rows.length, 20, '数据源自己的行数上限比驱动上限更严')

  // 护栏：写语句、多语句、写文件都在到达数据库之前被拒绝
  for (const sql of ['DELETE FROM users', 'SELECT 1; DROP TABLE users', "SELECT * FROM users INTO OUTFILE '/tmp/x'"]) {
    await assert.rejects(service.runQuery({ datasourceId: dsId, sql }), errorCode('SQL_REJECTED'))
  }
  const rejected = logs()[0]
  assert.equal(rejected.status, 'rejected')
  assert.equal(fileHash(dbFile), before, '任何被拒绝的查询都不能改动数据库文件')

  // 表白名单：默认是“扫描到且未忽略的表”，可以再收紧
  service.saveDatasource({ id: dsId, name: '示例库', options: { tableAllowlist: ['users'] } })
  await assert.rejects(service.runQuery({ datasourceId: dsId, sql: 'SELECT * FROM orders' }), error => error.code === 'SQL_REJECTED' && /orders/.test(error.message))
  service.saveDatasource({ id: dsId, name: '示例库', options: { tableAllowlist: [] } })
  service.updateTableAnnotation(ids.orders, { ignored: true })
  await assert.rejects(service.runQuery({ datasourceId: dsId, sql: 'SELECT * FROM orders' }), /不在允许范围内/, '被忽略的表不可查')
  service.updateTableAnnotation(ids.orders, { ignored: false })

  // 从未扫描的数据源没有任何可查的表，提示去扫描
  const fresh = service.saveDatasource({ name: '未扫描的库', driverId: 'sqlite', database: dbFile, options: { approvalMode: 'auto' } })
  await assert.rejects(service.runQuery({ datasourceId: fresh.id, sql: 'SELECT * FROM users' }), error => error.code === 'SQL_REJECTED' && /扫描元数据/.test(error.message))

  await assert.rejects(service.runQuery({ datasourceId: 'missing', sql: 'SELECT 1' }), errorCode('NOT_FOUND'))
  service.saveDatasource({ id: fresh.id, name: '未扫描的库', enabled: false })
  await assert.rejects(service.runQuery({ datasourceId: fresh.id, sql: 'SELECT 1' }), errorCode('DISABLED'))
  assert.equal((await service.scanDatasource(fresh.id)).ok, false, '停用的数据源不能扫描')

  // 超时与执行失败映射成不同错误码，并留审计
  await assert.rejects(
    service.runQuery({ datasourceId: dsId, sql: 'WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < 2000000000) SELECT count(*) FROM c', channel: 'large', timeoutMs: 1000 }),
    errorCode('QUERY_TIMEOUT')
  )
  assert.equal(logs()[0].status, 'error')
  await assert.rejects(service.runQuery({ datasourceId: dsId, sql: 'SELECT nope FROM users' }), errorCode('SYNTAX_ERROR'))
})

test('执行计划、脱敏样例、文件导出', async () => {
  const explained = await service.explainSql({ datasourceId: dsId, sql: 'SELECT * FROM orders WHERE id = 1' })
  assert.equal(explained.ok, true)
  assert.equal(explained.plan.length > 0, true)
  assert.deepEqual(explained.tables, [{ table: 'orders', rowCount: 250, columnCount: 5, businessName: '订单' }])
  const invalid = await service.explainSql({ datasourceId: dsId, sql: 'UPDATE orders SET amount = 0' })
  assert.equal(invalid.ok, false)
  assert.equal(invalid.errors[0].code, 'NOT_SELECT')

  // 样例默认关闭
  await assert.rejects(service.getTableSample({ datasourceId: dsId, tableName: 'users' }), errorCode('SAMPLES_DISABLED'))
  service.saveDatasource({ id: dsId, name: '示例库', options: { allowSamples: true } })
  const sample = await service.getTableSample({ datasourceId: dsId, tableName: 'USERS' }, { rows: 2 })
  assert.equal(sample.masked, true)
  assert.ok(sample.columns.includes('password'))
  const row = sample.rows[0]
  assert.equal(row[sample.columns.indexOf('password')], '***', '敏感列整列打码')
  assert.match(row[sample.columns.indexOf('phone')], /^\d{2}\*\*\*\d{2}$/, '手机号按形态打码')

  const file = service.writeResultFile({ columns: ['a', 'b'], rows: [[1, 'x, y'], [null, 'line\nbreak']] }, { dir, format: 'csv' })
  assert.ok(fs.existsSync(file))
  assert.ok(file.startsWith(dir))
  const content = fs.readFileSync(file, 'utf-8')
  assert.ok(content.startsWith('\uFEFFa,b'), 'CSV 带 BOM，Excel 可直接打开')
  assert.ok(content.includes('"x, y"') && content.includes('"line\nbreak"'))
  const jsonFile = service.writeResultFile({ columns: ['a'], rows: [[1]] }, { dir, format: 'json' })
  assert.equal(JSON.parse(fs.readFileSync(jsonFile, 'utf-8'))[0].a, 1)
  assert.throws(() => service.writeResultFile({ columns: [], rows: [] }, { dir: 'relative/path' }), errorCode('BAD_INPUT'))
})

test('回流：成功的 Agent 查询可以采纳为已验证示例', async () => {
  const sessionId = 'sess-adopt'
  saveMessage(sessionId, 'user', '每个用户的订单总金额是多少？')
  await new Promise(resolve => setTimeout(resolve, 12))
  await service.runQuery({ datasourceId: dsId, sql: 'SELECT user_id, SUM(amount) FROM orders GROUP BY user_id', channel: 'auto', threadId: sessionId })

  const adoptable = service.listAdoptableQueries({ datasourceId: dsId })
  const target = adoptable.find(item => item.sql.includes('GROUP BY user_id'))
  assert.ok(target, '成功的 Agent 查询应出现在待采纳列表')
  assert.equal(target.question, '每个用户的订单总金额是多少？', '自动带回这条查询对应的用户提问')

  const adopted = service.adoptQuery({ logId: target.id })
  assert.equal(adopted.source, 'adopted')
  assert.equal(adopted.threadId, sessionId)
  assert.equal(adopted.verified, true)
  assert.ok(!service.listAdoptableQueries({ datasourceId: dsId }).some(item => item.id === target.id), '采纳后不再重复出现')

  assert.throws(() => service.adoptQuery({ logId: 'nope' }), errorCode('NOT_FOUND'))
  const found = await service.search({ query: '用户订单金额', topK: 3 })
  assert.ok(found.examples.some(item => item.source === 'adopted'), '采纳的示例参与检索')

  service.deleteExample(adopted.id)
  assert.equal(service.listExamples({ datasourceId: dsId }).some(item => item.id === adopted.id), false)
  const term = service.listTerms({ datasourceId: dsId })[0]
  service.deleteTerm(term.id)
  assert.deepEqual(service.listTerms({ datasourceId: dsId }), [])
})

test('删除数据源级联清理；关闭后无残留', async () => {
  service.deleteDatasource(dsId)
  assert.throws(() => service.getDatasource(dsId), errorCode('NOT_FOUND'))
  assert.equal(service.listTables({ datasourceId: dsId }).total, 0)
  assert.equal(service.listQueryLogs({ datasourceId: dsId }).length, 0)
  assert.deepEqual(service.listExamples({ datasourceId: dsId }), [])
  assert.throws(() => service.deleteDatasource(dsId), errorCode('NOT_FOUND'))

  await closeAllSqliteWorkers()
  closeDb()
  fs.rmSync(dir, { recursive: true, force: true })
})

test('AI 标注建议：严格校验、丢弃不存在的字段、应用时不覆盖人工内容', () => {
  const columns = [{ columnName: 'id' }, { columnName: 'amount' }, { columnName: 'status' }]
  const result = normalizeAnnotationSuggestion({
    businessName: ' 订单主表 ',
    description: '存放全部销售订单',
    synonyms: ['销售订单', '销售订单', '', '成交流水'],
    columns: [
      { name: 'ID', businessName: '订单ID', role: 'id' },
      { name: 'amount', businessName: '订单金额', description: '含税金额', role: 'measure' },
      { name: 'ghost', businessName: '不存在的列', role: 'measure' },
      { name: 'status', role: 'wrong-role' }
    ]
  }, columns)
  assert.equal(result.ok, true)
  assert.equal(result.suggestion.businessName, '订单主表')
  assert.deepEqual(result.suggestion.synonyms, ['销售订单', '成交流水'])
  assert.deepEqual(result.suggestion.columns, [
    { name: 'id', businessName: '订单ID', description: '', role: 'id' },
    { name: 'amount', businessName: '订单金额', description: '含税金额', role: 'measure' }
  ], '不存在的列丢弃；没有可用信息的列丢弃；非法角色清空后视作空')

  assert.equal(normalizeAnnotationSuggestion(null, columns).ok, false)
  assert.equal(normalizeAnnotationSuggestion({ businessName: '', columns: [] }, columns).ok, false)

  const table = {
    businessName: '人工填写的名字', description: '', synonyms: ['人工同义词'],
    columns: [{ id: 'c1', columnName: 'id', businessName: '', description: '', role: '' }, { id: 'c2', columnName: 'amount', businessName: '旧金额', description: '', role: '' }]
  }
  const { tablePatch, columnPatches } = applySuggestionToAnnotation(table, result.suggestion)
  assert.equal(tablePatch.businessName, undefined, '默认只填补空着的人工字段')
  assert.equal(tablePatch.description, '存放全部销售订单')
  assert.deepEqual(tablePatch.synonyms, ['人工同义词', '销售订单', '成交流水'], '同义词合并而不是覆盖')
  // 按“字段”为单位补空：amount 上人工填过的业务名保留，空着的说明与角色补上
  assert.deepEqual(columnPatches, [
    { columnId: 'c1', patch: { businessName: '订单ID', role: 'id' } },
    { columnId: 'c2', patch: { description: '含税金额', role: 'measure' } }
  ])

  const overwrite = applySuggestionToAnnotation(table, result.suggestion, { fillEmpty: false })
  assert.equal(overwrite.tablePatch.businessName, '订单主表')
  assert.deepEqual(overwrite.columnPatches.find(item => item.columnId === 'c2').patch, { businessName: '订单金额', description: '含税金额', role: 'measure' })
})

test('结果格式化：限列、限单元格、限总长，导出转义正确', () => {
  const result = { columns: ['id', 'note', 'extra'], rows: [[1, 'a|b\nc', null], [2, 'x'.repeat(500), true]], truncated: true, durationMs: 12 }
  const formatted = formatResultTable(result, { maxCellChars: 20, maxColumns: 2, maxChars: 5000 })
  const lines = formatted.text.split('\n')
  assert.equal(lines[0], '共 2 行 × 3 列（结果已截断，只返回前一部分行），仅显示前 2 列，耗时 12 ms')
  assert.equal(lines[1], '| id | note |')
  assert.equal(lines[2], '| --- | --- |')
  assert.equal(lines[3], '| 1 | a\\|b c |', '竖线转义、换行折叠')
  assert.ok(lines[4].includes('x'.repeat(20) + '…'))
  assert.ok(!formatted.text.includes('extra'), '超出列数上限的列不输出')
  assert.equal(formatted.shownColumns, 2)
  assert.equal(formatted.truncatedOutput, false)

  const narrow = formatResultTable({ columns: ['v'], rows: Array.from({ length: 50 }, (_v, i) => [String(i).repeat(30)]) }, { maxChars: 400 })
  assert.equal(narrow.truncatedOutput, true)
  assert.ok(narrow.shownRows < 50)
  assert.ok(narrow.text.includes('输出过长'))

  const empty = formatResultTable({ columns: ['a'], rows: [] })
  assert.ok(empty.text.includes('没有返回任何行'))

  assert.equal(serializeRows([[1, 'a"b'], [null, 'x,y']], ['id', 'name'], 'csv').startsWith('\uFEFFid,name\r\n1,"a""b"\r\n,"x,y"'), true)
  assert.equal(serializeRows([[1, { a: 2 }]], ['id', 'doc'], 'json'), '[\n  {\n    "id": 1,\n    "doc": {\n      "a": 2\n    }\n  }\n]')
})
