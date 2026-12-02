import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import mysqlDriver from '../../src-electron/dataquery/drivers/mysql.js'
import postgresDriver from '../../src-electron/dataquery/drivers/postgres.js'
import mssqlDriver from '../../src-electron/dataquery/drivers/mssql.js'
import { listDrivers, getDriver, requireDriver, listDriversWithAvailability } from '../../src-electron/dataquery/drivers/index.js'
import { serializeCell, wrapWithRowLimit, groupForeignKeyRows } from '../../src-electron/dataquery/drivers/cell.js'

// MySQL / PostgreSQL / SQL Server 三个驱动没有对应的 npm 包，也连不到真实实例。
// 这里用注入的假模块验证：连接参数、只读设置、元数据 SQL 的形态、结果映射与错误码。

function createMysql(respond) {
  const state = { configs: [], queries: [] }
  const connection = {
    async query(options) {
      const sql = typeof options === 'string' ? options : options.sql
      const values = typeof options === 'string' ? [] : options.values
      state.queries.push({ sql, values, options })
      return respond(sql, values)
    },
    async end() {}
  }
  const mysql = {
    async createConnection(config) {
      state.configs.push(config)
      return connection
    }
  }
  return { mysql, state }
}

function createPg(respond) {
  const state = { configs: [], queries: [] }
  class Client {
    constructor(config) {
      state.configs.push(config)
    }

    async connect() {}

    async query(textOrOptions, values) {
      const text = typeof textOrOptions === 'string' ? textOrOptions : textOrOptions.text
      const params = typeof textOrOptions === 'string' ? values : textOrOptions.values
      state.queries.push({ text, params })
      return respond(text, params)
    }

    async end() {}
  }
  return { pg: { Client }, state }
}

function createTedious(respond) {
  const state = { configs: [], requests: [] }
  class Request extends EventEmitter {
    constructor(sql, callback) {
      super()
      this.sql = sql
      this.callback = callback
      this.params = []
    }

    addParameter(name, type, value) {
      this.params.push({ name, type, value })
    }
  }
  class Connection extends EventEmitter {
    constructor(config) {
      super()
      state.configs.push(config)
    }

    connect() {
      setImmediate(() => this.emit('connect', null))
    }

    execSql(request) {
      state.requests.push(request)
      setImmediate(() => {
        try {
          const result = respond(request.sql, request.params)
          if (result.error) {
            request.callback(result.error)
            return
          }
          request.emit('columnMetadata', (result.columns || []).map(name => ({ colName: name })))
          for (const row of result.rows || []) request.emit('row', row.map(value => ({ value })))
          request.callback(null, (result.rows || []).length)
        } catch (e) {
          request.callback(e)
        }
      })
    }

    close() {
      setImmediate(() => this.emit('end'))
    }
  }
  return { tedious: { Connection, Request, TYPES: { NVarChar: 'NVarChar' } }, state }
}

const baseConfig = { host: 'db.local', port: 3306, database: 'erp', schemaWhitelist: ['sales', 'information_schema'] }

test('MySQL 驱动：会话只读、元数据 SQL、行数包装与错误码', async () => {
  const columnRows = [
    ['sales', 'orders', 'id', 'bigint(20)', 'NO', null, 'PRI', '主键', 1],
    ['sales', 'orders', 'site', 'int(11)', 'NO', null, 'PRI', '', 2],
    ['sales', 'orders', 'amount', 'decimal(18,2)', 'YES', '0.00', '', '金额', 3]
  ]
  const fkRows = [
    ['sales', 'orders', 'fk_user', 'user_id', 'sales', 'users', 'id'],
    ['sales', 'orders', 'fk_user', 'site', 'sales', 'users', 'site_id']
  ]
  const { mysql, state } = createMysql(sql => {
    if (/^SET SESSION/.test(sql)) return [[], []]
    if (sql.includes('information_schema.TABLES')) {
      return [[['sales', 'orders', 'BASE TABLE', 1200, '订单'], ['sales', 'v_summary', 'VIEW', null, '']], []]
    }
    if (sql.includes('information_schema.COLUMNS')) return [columnRows, []]
    if (sql.includes('KEY_COLUMN_USAGE')) return [fkRows, []]
    if (sql.startsWith('EXPLAIN')) return [[{ id: 1, select_type: 'SIMPLE', table: 'orders', type: 'range', key: 'PRIMARY', rows: 10, Extra: 'Using where' }], []]
    return [[[1, '9.50', null], [2, '3.00', 'x'], [3, '1.00', 'y']], [{ name: 'id' }, { name: 'amount' }, { name: 'note' }]]
  })
  const conn = await mysqlDriver.open(baseConfig, { username: 'ro', password: 'secret' }, { mysql })

  const config = state.configs[0]
  assert.equal(config.multipleStatements, false, '必须关闭多语句')
  assert.equal(config.dateStrings, true)
  assert.equal(config.bigNumberStrings, true)
  assert.equal(config.password, 'secret')
  assert.equal(state.queries[0].sql, 'SET SESSION TRANSACTION READ ONLY', '连接后的第一条语句必须是会话级只读')

  const tables = await conn.listTables()
  assert.deepEqual(tables, [
    { schema: 'sales', name: 'orders', kind: 'table', rowCount: 1200, comment: '订单' },
    { schema: 'sales', name: 'v_summary', kind: 'view', rowCount: null, comment: '' }
  ])
  const tablesSql = state.queries[1]
  // mysql2 把数组参数展开成 IN (?, ...)：系统库用于 NOT IN，白名单单独一个嵌套数组
  const whitelistParam = tablesSql.values.find(value => Array.isArray(value))
  assert.deepEqual(whitelistParam, ['sales'], '白名单作为参数绑定，且系统库不会混入')
  assert.ok(!tablesSql.sql.includes('db.local'), '连接信息不能拼进 SQL')

  const { columns, foreignKeys } = await conn.listColumns('orders')
  assert.deepEqual(columns.map(c => [c.name, c.nullable, c.isPrimaryKey, c.primaryKeyPosition, c.defaultValue]), [
    ['id', false, true, 1, null],
    ['site', false, true, 2, null],
    ['amount', true, false, 0, '0.00']
  ])
  assert.deepEqual(foreignKeys, [{
    schema: 'sales', table: 'orders', name: 'fk_user',
    columns: ['user_id', 'site'], refSchema: 'sales', refTable: 'users', refColumns: ['id', 'site_id']
  }])

  const result = await conn.query('SELECT id, amount FROM sales.orders', { maxRows: 2, timeoutMs: 5000 })
  const queryCall = state.queries[state.queries.length - 1]
  assert.equal(queryCall.sql, 'SELECT * FROM (SELECT id, amount FROM sales.orders) AS _ohino_q LIMIT 3')
  assert.equal(queryCall.options.timeout, 5000)
  assert.ok(state.queries.some(q => q.sql === 'SET SESSION MAX_EXECUTION_TIME = 5000'))
  assert.deepEqual(result.columns, ['id', 'amount', 'note'])
  assert.equal(result.rows.length, 2)
  assert.equal(result.truncated, true)
  assert.deepEqual(result.rows[0], [1, '9.50', null])

  const explained = await conn.explain('SELECT 1')
  assert.equal(explained.plan, '1 | SIMPLE | orders | range | PRIMARY | 10 | Using where')

  const sample = await conn.sampleRows({ schema: 'sales', table: 'Order Items' }, 3)
  assert.equal(state.queries[state.queries.length - 1].sql, 'SELECT * FROM `sales`.`Order Items` LIMIT 3')
})

test('MySQL 驱动：错误归一化与只读设置失败', async () => {
  const failing = createMysql(sql => {
    // 驱动会把用户 SQL 包成子查询，这里按内容判断而不是按完整文本
    if (sql.includes('SELECT timeout')) throw Object.assign(new Error('Query inactivity timeout'), { code: 'PROTOCOL_SEQUENCE_TIMEOUT' })
    if (sql.includes('SELECT bad')) throw Object.assign(new Error('You have an error in your SQL syntax'), { code: 'ER_PARSE_ERROR', errno: 1064 })
    if (sql.includes('SELECT denied')) throw Object.assign(new Error('SELECT command denied'), { code: 'ER_TABLEACCESS_DENIED_ERROR', errno: 1142 })
    return [[], []]
  })
  const conn = await mysqlDriver.open(baseConfig, {}, { mysql: failing.mysql })
  await assert.rejects(conn.query('SELECT timeout', {}), error => error.code === 'QUERY_TIMEOUT')
  await assert.rejects(conn.query('SELECT bad', {}), error => error.code === 'SYNTAX_ERROR')
  await assert.rejects(conn.query('SELECT denied', {}), error => error.code === 'QUERY_FAILED')

  const refusingReadOnly = createMysql(sql => {
    if (sql === 'SET SESSION TRANSACTION READ ONLY') throw new Error('privilege')
    return [[], []]
  })
  await assert.rejects(
    mysqlDriver.open(baseConfig, {}, { mysql: refusingReadOnly.mysql }),
    error => error.code === 'CONNECT_FAILED' && /只读/.test(error.message),
    '设置不了会话只读就不应该继续使用这个连接'
  )

  const unreachable = { mysql: { createConnection: async () => { throw new Error('ECONNREFUSED') } } }
  await assert.rejects(mysqlDriver.open(baseConfig, {}, unreachable), error => error.code === 'CONNECT_FAILED')

  // 当前环境没有安装 mysql2：未注入模块时应明确提示安装
  await assert.rejects(mysqlDriver.open(baseConfig, {}), error => error.code === 'DRIVER_MISSING' && /npm install mysql2/.test(error.message))
  assert.equal(await mysqlDriver.isAvailable(), false)
})

test('PostgreSQL 驱动：只读事务 + 游标限行，保留重名列', async () => {
  const { pg, state } = createPg((text, params) => {
    if (/^(SET|BEGIN|ROLLBACK)/.test(text)) return { rows: [] }
    if (text.startsWith('DECLARE')) return { rows: [] }
    if (text.startsWith('FETCH FORWARD')) return { fields: [{ name: 'id' }, { name: 'id' }, { name: 'amount' }], rows: [[1, 10, '1.50'], [2, 20, null], [3, 30, '3.00']] }
    if (text.startsWith('EXPLAIN')) return { rows: [{ 'QUERY PLAN': 'Seq Scan on orders  (cost=0.00..1.05 rows=5 width=100)' }] }
    // 约束查询同样会 JOIN pg_class，必须先于表清单分支判断
    if (text.includes("con.contype = 'p'")) return { rows: [['sales', 'orders', 'PRIMARY KEY (id, "Name")']] }
    if (text.includes("con.contype = 'f'")) return { rows: [['sales', 'orders', 'fk_user', 'FOREIGN KEY (user_id) REFERENCES public.users(id)']] }
    if (text.includes('pg_class c ') && !text.includes('pg_attribute')) {
      return { rows: [['sales', 'orders', 'r', 1200, '订单'], ['sales', 'big', 'r', -1, null], ['sales', 'v_summary', 'v', 3, '']] }
    }
    if (text.includes('pg_attribute')) {
      return { rows: [['sales', 'orders', 'id', 'bigint', false, null, '主键', 1], ['sales', 'orders', 'Name', 'character varying(50)', true, "'x'::character varying", '', 2]] }
    }
    if (text.startsWith('SELECT * FROM')) return { fields: [{ name: 'id' }], rows: [[7], [8]] }
    throw new Error(`未预期的查询：${text}`)
  })
  const conn = await postgresDriver.open({ ...baseConfig, port: 5432, schemaWhitelist: ['sales', 'pg_catalog'] }, { username: 'ro', password: 'secret' }, { pg })

  assert.equal(state.configs[0].password, 'secret')
  assert.equal(state.configs[0].application_name, 'o-hino-dataquery')
  assert.equal(state.queries[0].text, 'SET default_transaction_read_only = on')

  const tables = await conn.listTables()
  assert.deepEqual(tables.map(t => [t.name, t.kind, t.rowCount]), [['orders', 'table', 1200], ['big', 'table', null], ['v_summary', 'view', 3]], 'reltuples=-1 表示从未统计')
  const tablesParams = state.queries[1].params
  assert.deepEqual(tablesParams[0], ['pg_catalog', 'information_schema'])
  assert.deepEqual(tablesParams[1], ['sales'], '系统 schema 即使写进白名单也要剔除')

  const { columns, foreignKeys } = await conn.listColumns('orders')
  assert.deepEqual(columns.map(c => [c.name, c.nullable, c.isPrimaryKey, c.primaryKeyPosition, c.defaultValue]), [
    ['id', false, true, 1, null],
    ['Name', true, true, 2, "'x'::character varying"]
  ], '约束定义里的 "Name" 要按小写折叠后匹配原列，并标出复合主键的位置')
  assert.deepEqual(foreignKeys, [{
    schema: 'sales', table: 'orders', name: 'fk_user',
    columns: ['user_id'], refSchema: 'public', refTable: 'users', refColumns: ['id']
  }])
  // 三条元数据查询各自注册参数，下标不能错位
  const columnQuery = state.queries.find(q => q.text.includes('pg_attribute'))
  const pkQuery = state.queries.find(q => q.text.includes("con.contype = 'p'"))
  assert.ok(columnQuery.text.includes('c.relname = $3') && columnQuery.params.length === 3)
  assert.ok(pkQuery.text.includes('c.relname = $3') && pkQuery.params.length === 3)

  const result = await conn.query('SELECT u.id, o.id, o.amount FROM users u JOIN orders o ON o.uid = u.id', { maxRows: 2, timeoutMs: 4000 })
  const flow = state.queries.slice(-5).map(q => q.text.split(' ')[0])
  assert.deepEqual(flow, ['BEGIN', 'SET', 'DECLARE', 'FETCH', 'ROLLBACK'])
  const declare = state.queries[state.queries.length - 3]
  assert.ok(declare.text.startsWith('DECLARE o_hino_q NO SCROLL CURSOR FOR SELECT u.id, o.id'), '游标原样执行用户 SQL，不做子查询包装')
  assert.deepEqual(state.queries[state.queries.length - 2].text.match(/^FETCH FORWARD (\d+)/).slice(1).map(Number), [3], '多取一行判断截断')
  assert.deepEqual(state.queries.slice(-5)[1].params, [4000], 'statement_timeout 取本次查询的时限')
  assert.deepEqual(result.columns, ['id', 'id', 'amount'], '重名列必须保留')
  assert.equal(result.rows.length, 2)
  assert.equal(result.truncated, true)

  const explained = await conn.explain('SELECT 1')
  assert.ok(explained.plan.includes('Seq Scan on orders'))

  const sample = await conn.sampleRows({ schema: 'sales', table: 'Order Items' }, 2)
  assert.equal(state.queries[state.queries.length - 1].text, 'SELECT * FROM "sales"."Order Items" LIMIT 2')
  assert.deepEqual(sample, { columns: ['id'], rows: [[7], [8]], truncated: false })
})

test('PostgreSQL 驱动：失败时也回滚事务，错误码归一化', async () => {
  const { pg, state } = createPg(text => {
    // 两条查询的游标声明都以 DECLARE 开头，要按里面的用户 SQL 区分
    if (text.includes('FROM WHERE')) throw Object.assign(new Error('syntax error at or near "FROM"'), { code: '42601' })
    if (text.startsWith('FETCH')) throw Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014' })
    return { rows: [] }
  })
  const conn = await postgresDriver.open({ ...baseConfig, port: 5432 }, {}, { pg })
  await assert.rejects(conn.query('SELECT FROM WHERE', {}), error => error.code === 'SYNTAX_ERROR')
  assert.equal(state.queries.slice(-2).map(q => q.text.split(' ')[0]).join(','), 'DECLARE,ROLLBACK', '游标声明失败后也必须回滚')
  await assert.rejects(conn.query('SELECT pg_sleep(5)', {}), error => error.code === 'QUERY_TIMEOUT')
  await assert.rejects(postgresDriver.open({ ...baseConfig }, {}), error => error.code === 'DRIVER_MISSING' && /npm install pg/.test(error.message))
  assert.equal(await postgresDriver.isAvailable(), false)
})

test('SQL Server 驱动：参数化白名单、行数统计降级、OFFSET/FETCH 限行', async () => {
  const { tedious, state } = createTedious((sql, params) => {
    if (sql.includes('dm_db_partition_stats')) return { error: Object.assign(new Error('The SELECT permission was denied'), { number: 229 }) }
    if (sql.includes('sys.objects o JOIN sys.schemas s') && !sql.includes('sys.columns')) {
      return { columns: [], rows: [['dbo', 'users', 'table', null, ''], ['dbo', 'v_users', 'view', null, '用户']] }
    }
    if (sql.includes('sys.columns c')) {
      return {
        columns: [],
        rows: [
          ['dbo', 'users', 'id', 'int', 0, null, '主键', 1, 1],
          ['dbo', 'users', 'name', 'nvarchar', 1, "N''", '', 2, 0],
          ['dbo', 'users', 'site', 'int', 0, null, '', 3, 1]
        ]
      }
    }
    if (sql.includes('sys.foreign_keys')) return { columns: [], rows: [['dbo', 'users', 'fk_site', 'site', 'dbo', 'site', 'id']] }
    return { columns: ['id', 'name'], rows: [[1, 'a'], [2, 'b'], [3, 'c']] }
  })
  const conn = await mssqlDriver.open({ ...baseConfig, port: 1433, ssl: true, schemaWhitelist: ['dbo', 'sys'] }, { username: 'sa', password: 'secret' }, { tedious })

  const config = state.configs[0]
  assert.equal(config.authentication.options.password, 'secret')
  assert.equal(config.options.requestTimeout, 60000)
  assert.equal(config.options.encrypt, true)
  assert.equal(config.options.encryption.encrypt, true)
  assert.equal(config.options.rowCollectionOnRequestCompletion, false)

  const tables = await conn.listTables()
  assert.deepEqual(tables, [
    { schema: 'dbo', name: 'users', kind: 'table', rowCount: null, comment: '' },
    { schema: 'dbo', name: 'v_users', kind: 'view', rowCount: null, comment: '用户' }
  ])
  // 没有分区统计权限时退化为不统计行数
  const tableRequests = state.requests.filter(r => r.sql.includes('sys.objects o JOIN sys.schemas s') && !r.sql.includes('sys.columns'))
  assert.equal(tableRequests.length, 2)
  assert.ok(!tableRequests[1].sql.includes('dm_db_partition_stats'))
  assert.deepEqual(tableRequests[0].params.map(p => p.value), ['dbo'], '白名单里的 sys 要剔除，且作为参数绑定')

  const { columns, foreignKeys } = await conn.listColumns()
  assert.deepEqual(columns.map(c => [c.name, c.nullable, c.isPrimaryKey, c.primaryKeyPosition]), [
    ['id', false, true, 1], ['name', true, false, 0], ['site', false, true, 2]
  ])
  assert.deepEqual(foreignKeys, [{
    schema: 'dbo', table: 'users', name: 'fk_site', columns: ['site'], refSchema: 'dbo', refTable: 'site', refColumns: ['id']
  }])

  const result = await conn.query('SELECT id, name FROM dbo.users', { maxRows: 2 })
  assert.equal(state.requests[state.requests.length - 1].sql, 'SELECT * FROM (SELECT id, name FROM dbo.users) AS _ohino_q ORDER BY (SELECT NULL) OFFSET 0 ROWS FETCH NEXT 3 ROWS ONLY')
  assert.deepEqual(result.columns, ['id', 'name'])
  assert.equal(result.rows.length, 2)
  assert.equal(result.truncated, true)

  const sample = await conn.sampleRows({ schema: 'dbo', table: 'Order Items' }, 2)
  assert.equal(state.requests[state.requests.length - 1].sql, 'SELECT TOP 2 * FROM [dbo].[Order Items]')
  await assert.rejects(conn.explain('SELECT 1'), error => error.code === 'NOT_SUPPORTED')

  const broken = createTedious(() => ({ error: Object.assign(new Error('Incorrect syntax near FROM'), { number: 102 }) }))
  const brokenConn = await mssqlDriver.open({ ...baseConfig }, {}, { tedious: broken.tedious })
  await assert.rejects(brokenConn.query('SELECT FROM', {}), error => error.code === 'SYNTAX_ERROR')

  const slow = createTedious(() => ({ error: Object.assign(new Error('timeout: request expired'), { number: -2 }) }))
  const slowConn = await mssqlDriver.open({ ...baseConfig }, {}, { tedious: slow.tedious })
  await assert.rejects(slowConn.query('SELECT 1', {}), error => error.code === 'QUERY_TIMEOUT')

  await assert.rejects(mssqlDriver.open({ ...baseConfig }, {}), error => error.code === 'DRIVER_MISSING' && /npm install tedious/.test(error.message))
  assert.equal(await mssqlDriver.isAvailable(), false)
})

test('驱动注册表与公共工具', async () => {
  const ids = listDrivers().map(d => d.id)
  assert.deepEqual(ids, ['sqlite', 'clickhouse', 'mysql', 'postgres', 'mssql', 'jdbc'])
  assert.deepEqual(listDrivers().filter(d => d.verified).map(d => d.id), ['sqlite', 'clickhouse'], '只有经过真实链路测试的驱动才标记 verified')
  assert.equal(getDriver('mysql').packageName, 'mysql2/promise')
  assert.equal(getDriver('nope'), null)
  assert.throws(() => requireDriver('nope'), error => error.code === 'UNKNOWN_DRIVER')
  assert.ok(!('open' in listDrivers()[0]), '对外描述不能带函数实现')
  const withAvailability = await listDriversWithAvailability()
  assert.deepEqual(withAvailability.filter(d => !d.available).map(d => d.id), ['mysql', 'postgres', 'mssql'])
  assert.ok(withAvailability.find(d => d.id === 'jdbc'), 'JDBC 通用驱动应出现在清单中')

  assert.equal(wrapWithRowLimit('SELECT 1;', 'mysql', 5), 'SELECT * FROM (SELECT 1) AS _ohino_q LIMIT 5')
  assert.equal(serializeCell(new Date('2026-01-02T03:04:05.000Z')), '2026-01-02T03:04:05.000Z')
  assert.equal(serializeCell(NaN), null)
  assert.equal(serializeCell(10n), '10')
  assert.equal(serializeCell(Buffer.from([1, 2, 3])), '[BLOB 3 字节]')
  assert.deepEqual(groupForeignKeyRows([], {}), [])
})
