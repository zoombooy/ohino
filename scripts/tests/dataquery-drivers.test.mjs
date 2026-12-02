import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import initSqlJs from 'sql.js'
import sqliteDriver, { closeAllSqliteWorkers } from '../../src-electron/dataquery/drivers/sqlite.js'
import clickhouseDriver, { safeDatabases, normalizeUrl, bareKeyColumns } from '../../src-electron/dataquery/drivers/clickhouse.js'

function tmpFile(name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dq-driver-'))
  return path.join(dir, name)
}

function fileHash(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
}

async function makeSqliteDb(file) {
  const SQL = await initSqlJs()
  const db = new SQL.Database()
  db.run(`
    CREATE TABLE users (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      phone TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE orders (
      id INTEGER PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id),
      amount REAL,
      status TEXT DEFAULT 'new'
    );
    CREATE VIEW active_users AS SELECT id, name FROM users WHERE id > 0;
    CREATE TABLE "Order Items" (id INTEGER PRIMARY KEY, note TEXT);
  `)
  for (let i = 1; i <= 250; i += 1) {
    db.run('INSERT INTO users (id, name, phone) VALUES (?, ?, ?)', [i, `user${i}`, `1380000${String(i).padStart(4, '0')}`])
    db.run('INSERT INTO orders (id, user_id, amount, status) VALUES (?, ?, ?, ?)', [i, ((i - 1) % 50) + 1, i * 1.5, i % 2 ? 'paid' : 'new'])
  }
  db.run('INSERT INTO orders (id, user_id, amount) VALUES (9999, 1, 9.99)')
  fs.writeFileSync(file, Buffer.from(db.export()))
  db.close()
}

test('SQLite 驱动：元数据发现、只读查询、行数截断', async () => {
  const file = tmpFile('sample.db')
  await makeSqliteDb(file)
  const before = fileHash(file)
  const conn = await sqliteDriver.open({ file })

  const tables = await conn.listTables()
  assert.deepEqual(tables.map(t => t.name).sort(), ['Order Items', 'orders', 'users', 'active_users'].sort())
  assert.equal(tables.find(t => t.name === 'active_users').kind, 'view')
  assert.equal(tables.find(t => t.name === 'users').kind, 'table')

  const counted = await conn.listTables({ withRowCounts: true })
  assert.equal(counted.find(t => t.name === 'users').rowCount, 250)
  assert.equal(counted.find(t => t.name === 'active_users').rowCount, null, '视图不统计行数')

  const { columns, foreignKeys } = await conn.listColumns()
  const id = columns.find(c => c.table === 'users' && c.name === 'id')
  assert.equal(id.isPrimaryKey, true)
  assert.equal(id.primaryKeyPosition, 1)
  const name = columns.find(c => c.table === 'users' && c.name === 'name')
  assert.equal(name.nullable, false)
  assert.equal(name.dataType, 'TEXT')
  const userId = columns.find(c => c.table === 'orders' && c.name === 'user_id')
  assert.equal(userId.isPrimaryKey, false)
  assert.deepEqual(foreignKeys, [{
    schema: 'main', table: 'orders', name: 'fk_orders_0',
    columns: ['user_id'], refSchema: 'main', refTable: 'users', refColumns: ['id']
  }])

  const single = await conn.listColumns('Order Items')
  assert.deepEqual(single.columns.map(c => c.name), ['id', 'note'], '带空格的表名要正确引用')

  const result = await conn.query('SELECT id, name, phone FROM users WHERE id <= 3 ORDER BY id', { maxRows: 10 })
  assert.deepEqual(result.columns, ['id', 'name', 'phone'])
  assert.equal(result.rows.length, 3)
  assert.deepEqual(result.rows[0], [1, 'user1', '13800000001'])
  assert.equal(result.truncated, false)

  const truncated = await conn.query('SELECT id FROM users ORDER BY id', { maxRows: 100 })
  assert.equal(truncated.rows.length, 100)
  assert.equal(truncated.truncated, true)

  const explained = await conn.explain('SELECT * FROM users WHERE id = 1')
  assert.ok(typeof explained.plan === 'string' && explained.plan.length > 0)

  const sample = await conn.sampleRows({ schema: 'main', table: 'users' }, 2)
  assert.equal(sample.rows.length, 2)
  assert.ok(sample.columns.includes('phone'))

  assert.equal(fileHash(file), before, '查询前后数据库文件不能被改动')
})

test('SQLite 驱动：驱动层同样拒绝写入，超时后自动换新 worker', async () => {
  const file = tmpFile('timeout.db')
  await makeSqliteDb(file)
  const before = fileHash(file)
  const conn = await sqliteDriver.open({ file })

  // 即使绕过 sqlGuard 直接把写语句交给驱动，PRAGMA query_only 也会拦住
  await assert.rejects(conn.query('DELETE FROM users', { maxRows: 10 }), /readonly/i)
  await assert.rejects(conn.query("INSERT INTO users (id, name) VALUES (1, 'x')", { maxRows: 10 }), /readonly/i)
  assert.equal(fileHash(file), before)

  // 流式出行的慢查询：worker 内按行检查时限（行数上限给得足够大，确保是时限而不是截断先触发）
  const streaming = "WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < 2000000000) SELECT x FROM c"
  const startedStream = Date.now()
  await assert.rejects(
    conn.query(streaming, { maxRows: 100000000, timeoutMs: 200 }),
    error => error.code === 'QUERY_TIMEOUT'
  )
  assert.ok(Date.now() - startedStream < 15000, '流式超时应及时返回')

  // 只在最后出行的慢聚合：按行检查触发不了，由主线程终止 worker 兜底
  const aggregating = "WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < 2000000000) SELECT count(*), max(x) FROM c"
  const startedAgg = Date.now()
  await assert.rejects(
    conn.query(aggregating, { maxRows: 10, timeoutMs: 300 }),
    error => error.code === 'QUERY_TIMEOUT'
  )
  assert.ok(Date.now() - startedAgg < 12000, '聚合超时应由主线程及时兜底')

  // worker 被终止后，下一条查询自动在新 worker 上恢复
  const after = await conn.query('SELECT count(*) AS c FROM users', { maxRows: 1 })
  assert.deepEqual(after.rows, [[250]])

  // 语法错误带 code，不抛出原生堆栈
  await assert.rejects(conn.query('SELECT FROM WHERE', { maxRows: 1 }), error => error.code === 'SYNTAX_ERROR')
})

test('SQLite 驱动：文件不存在 / 未指定路径时明确报错', async () => {
  await assert.rejects(
    sqliteDriver.open({ file: path.join(os.tmpdir(), 'dq-not-exists-' + Date.now(), 'x.db') }),
    error => error.code === 'FILE_NOT_FOUND'
  )
  await assert.rejects(sqliteDriver.open({}), error => error.code === 'NO_FILE')
  await assert.rejects(sqliteDriver.open({ file: '   ' }), error => error.code === 'NO_FILE')
  await closeAllSqliteWorkers()
})

function createFakeClickhouse() {
  const calls = []
  const tablesPayload = {
    meta: [{ name: 'database' }, { name: 'name' }, { name: 'engine' }, { name: 'total_rows' }, { name: 'comment' }, { name: 'sorting_key' }],
    data: [
      ['sales', 'orders', 'MergeTree', '1200', '订单表', 'id'],
      ['sales', 'events', 'ReplacingMergeTree', '9223372036854775807', null, 'event_ts, intHash32(id)'],
      ['sales', 'no_key', 'Memory', null, '', '']
    ]
  }
  const columnsPayload = {
    meta: [{ name: 'database' }, { name: 'table' }, { name: 'name' }, { name: 'type' }, { name: 'position' }, { name: 'default_kind' }, { name: 'default_expression' }, { name: 'comment' }],
    data: [
      ['sales', 'orders', 'id', 'UInt64', '1', '', '', '主键'],
      ['sales', 'orders', 'amount', 'Nullable(Decimal(18, 2))', '2', 'DEFAULT', '0', '金额'],
      ['sales', 'orders', 'created', 'DateTime', '3', 'ALIAS', 'now()', ''],
      ['sales', 'orders', 'tmp', 'String', '4', 'EPHEMERAL', '', '']
    ]
  }
  const fetchImpl = async (url, init) => {
    const sql = String(init.body)
    calls.push({ url: new URL(url), sql, headers: init.headers })
    let payload
    if (sql.includes('SELECT database, name, engine')) payload = tablesPayload
    else if (sql.includes('FROM system.columns')) payload = columnsPayload
    else if (sql.includes('SELECT database, name, sorting_key')) {
      payload = { meta: [{ name: 'database' }, { name: 'name' }, { name: 'sorting_key' }], data: [['sales', 'orders', 'id']] }
    } else if (sql.startsWith('EXPLAIN')) {
      payload = { meta: [{ name: 'explain' }], data: [['ExpressionTransform'], ['  ReadFromMergeTree (sales.orders)']] }
    } else {
      payload = { meta: [{ name: 'id' }, { name: 'amount' }], data: [[1, '1.50'], [2, null], [3, '3.00'], [4, '4.00']] }
    }
    return new Response(JSON.stringify(payload), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  return { calls, fetchImpl }
}

test('ClickHouse 驱动：请求带只读与限流参数，凭据只走请求头', async () => {
  const { calls, fetchImpl } = createFakeClickhouse()
  const conn = await clickhouseDriver.open(
    { url: 'http://ch.example.com:8123/', database: 'sales', schemaWhitelist: ['sales', 'system'] },
    { username: 'reader', password: 'p@ss w0rd' },
    { fetchImpl }
  )

  const tables = await conn.listTables()
  assert.deepEqual(tables.map(t => t.name), ['orders', 'events', 'no_key'])
  assert.equal(tables[0].schema, 'sales')
  assert.equal(tables[0].rowCount, 1200)
  assert.equal(tables[0].comment, '订单表')
  assert.equal(tables[0].primaryKeyText, 'id')
  assert.equal(tables[1].rowCount, null, '超出安全整数范围的行数按未知处理')
  const listCall = calls[0]
  assert.equal(listCall.url.searchParams.get('readonly'), '2')
  assert.equal(listCall.url.searchParams.get('default_format'), 'JSONCompact')
  assert.equal(listCall.url.searchParams.get('database'), 'sales')
  assert.equal(listCall.headers['X-ClickHouse-User'], 'reader')
  assert.equal(listCall.headers['X-ClickHouse-Key'], 'p@ss w0rd')
  assert.ok(!listCall.url.toString().includes('p@ss'), '密码不能出现在 URL 里')
  assert.ok(!listCall.sql.includes('p@ss'), '密码不能出现在 SQL 里')
  assert.ok(listCall.sql.includes("database IN ('sales')"), '系统库即使写进白名单也要剔除')
  assert.ok(listCall.sql.includes("'system'"), '系统库始终排除在扫描范围外')

  const { columns, foreignKeys } = await conn.listColumns()
  const id = columns.find(c => c.name === 'id')
  assert.equal(id.isPrimaryKey, true)
  assert.equal(id.primaryKeyPosition, 1)
  assert.equal(id.comment, '主键')
  const amount = columns.find(c => c.name === 'amount')
  assert.equal(amount.nullable, true)
  assert.equal(amount.defaultValue, 'DEFAULT 0')
  assert.equal(columns.find(c => c.name === 'created').defaultValue, 'ALIAS now()')
  assert.equal(columns.find(c => c.name === 'tmp').defaultValue, null)
  assert.deepEqual(foreignKeys, [])

  const result = await conn.query('SELECT id, amount FROM sales.orders', { maxRows: 3 })
  const queryCall = calls[calls.length - 1]
  assert.equal(queryCall.url.searchParams.get('max_result_rows'), '4', '多取一行用于判断截断')
  assert.equal(queryCall.url.searchParams.get('result_overflow_mode'), 'break')
  assert.equal(queryCall.url.searchParams.get('max_execution_time'), '15')
  assert.deepEqual(result.columns, ['id', 'amount'])
  assert.equal(result.rows.length, 3)
  assert.equal(result.truncated, true)
  assert.deepEqual(result.rows[1], [2, null])

  const explained = await conn.explain('SELECT 1')
  assert.ok(explained.plan.includes('ReadFromMergeTree'))

  const sample = await conn.sampleRows({ schema: 'sales', table: 'Order Items' }, 3)
  assert.equal(calls[calls.length - 1].sql, 'SELECT * FROM `sales`.`Order Items` LIMIT 3')

  assert.deepEqual(
    [safeDatabases({ schemaWhitelist: ['sales', 'SYSTEM', '', 'other'] }), safeDatabases({ database: 'crm' }), safeDatabases({})],
    [['sales', 'other'], ['crm'], []]
  )
  assert.throws(() => normalizeUrl('ch.example.com'), /http/)
})

test('ClickHouse 驱动：连接失败、鉴权失败、超时分别映射成不同错误码', async () => {
  const unauthorized = async () => new Response('Code: 516. Authentication failed', { status: 403 })
  const conn = await clickhouseDriver.open({ url: 'http://ch.local', database: 'x' }, {}, { fetchImpl: unauthorized })
  await assert.rejects(conn.listTables(), error => error.code === 'QUERY_FAILED' && /403/.test(error.message))

  const offline = await clickhouseDriver.open({ url: 'http://ch.local' }, {}, { fetchImpl: async () => { throw new TypeError('fetch failed') } })
  await assert.rejects(offline.listTables(), error => error.code === 'CONNECT_FAILED')

  const slow = await clickhouseDriver.open({ url: 'http://ch.local' }, {}, {
    fetchImpl: async (url, init) => new Promise((_resolve, reject) => {
      init.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })))
    })
  })
  await assert.rejects(slow.query('SELECT 1', { maxRows: 1, timeoutMs: 100 }), error => error.code === 'QUERY_TIMEOUT')

  await assert.rejects(
    clickhouseDriver.open({ url: 'ftp://ch.local' }, {}, { fetchImpl: unauthorized }),
    error => error.code === 'BAD_CONFIG'
  )

  // 主键表达式里的函数列不应被误标，裸列名才标
  assert.deepEqual([...bareKeyColumns('event_ts, intHash32(id)')], ['event_ts'])
  assert.deepEqual([...bareKeyColumns('')], [])
})
