import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import jdbcDriver, { inferDriverClass, normalizeJdbcUrl } from '../../src-electron/dataquery/drivers/jdbc.js'
import {
  setJdbcJarDir, getJdbcJarDir, importJdbcJar, listJdbcJars, getJdbcJar, deleteJdbcJar
} from '../../src-electron/dataquery/jdbcJars.js'

function tmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

// ========== JAR 管理 ==========

test('JDBC JAR：导入去重、哈希命名、列表与删除', () => {
  const dir = tmpDir('dq-jars-')
  setJdbcJarDir(dir)
  assert.equal(getJdbcJarDir(), path.resolve(dir))

  const source = path.join(dir, 'gauss-driver.jar')
  fs.writeFileSync(source, 'fake-jar-bytes-123')
  const imported = importJdbcJar(source, 'GaussDB 驱动')
  assert.match(imported.id, /^[0-9a-f]{16}-gauss-driver\.jar$/)
  assert.ok(fs.existsSync(path.join(dir, imported.id)), 'JAR 复制进数据目录')

  const hash = crypto.createHash('sha256').update(fs.readFileSync(source)).digest('hex')
  const listed = listJdbcJars()
  assert.equal(listed.length, 1)
  assert.equal(listed[0].sha256, hash)
  assert.equal(listed[0].label, 'GaussDB 驱动')
  assert.equal(listed[0].exists, true)
  assert.equal(getJdbcJar(imported.id).id, imported.id)

  // 同名同内容再导入一次不重复
  importJdbcJar(source)
  assert.equal(listJdbcJars().length, 1)

  // 非 jar 文件拒绝
  const txt = path.join(dir, 'readme.txt')
  fs.writeFileSync(txt, 'x')
  assert.throws(() => importJdbcJar(txt), /\.jar/)
  assert.throws(() => importJdbcJar(path.join(dir, 'missing.jar')), /不存在/)

  assert.equal(deleteJdbcJar(imported.id), true)
  assert.equal(deleteJdbcJar(imported.id), false)
  assert.equal(listJdbcJars().length, 0)
  assert.equal(fs.existsSync(path.join(dir, imported.id)), false, '删除后物理文件也移除')
})

// ========== 驱动类推断 ==========

test('JDBC URL 推断驱动类：GaussDB / PostgreSQL / Oracle / 达梦', () => {
  assert.equal(inferDriverClass('jdbc:gaussdb://172.33.0.1:8017/yxzhdb'), 'org.postgresql.Driver')
  assert.equal(inferDriverClass('jdbc:postgresql://localhost:5432/db'), 'org.postgresql.Driver')
  assert.equal(inferDriverClass('jdbc:oracle:thin:@host:1521:ORCL'), 'oracle.jdbc.OracleDriver')
  assert.equal(inferDriverClass('jdbc:dm://127.0.0.1:5236'), 'dm.jdbc.driver.DmDriver')
  assert.equal(inferDriverClass('jdbc:mysql://host:3306/db'), 'com.mysql.cj.jdbc.Driver')
  assert.equal(inferDriverClass('jdbc:opengauss://host:5432/db'), 'org.opengauss.Driver')
  assert.equal(inferDriverClass('unknown://x'), '')
})

test('JDBC URL 归一化：PG 驱动接管 gaussdb 协议，官方驱动保留原 URL', () => {
  assert.equal(
    normalizeJdbcUrl('jdbc:gaussdb://172.33.0.1:8017/yxzhdb', 'org.postgresql.Driver'),
    'jdbc:postgresql://172.33.0.1:8017/yxzhdb'
  )
  assert.equal(
    normalizeJdbcUrl('jdbc:gaussdb://172.33.0.1:8017/yxzhdb', 'com.huawei.gaussdb.jdbc.Driver'),
    'jdbc:gaussdb://172.33.0.1:8017/yxzhdb'
  )
  assert.equal(normalizeJdbcUrl('jdbc:postgresql://h/db', 'org.postgresql.Driver'), 'jdbc:postgresql://h/db')
})

// ========== 假 Java 进程：验证 JSON-RPC 协议与只读传递 ==========

/**
 * 构造一个假的 child 进程：捕获 stdin 请求，按 op 返回预设响应。
 */
function fakeBridge(responder) {
  const child = new EventEmitter()
  child.stdin = new PassThrough()
  child.stdout = new PassThrough()
  child.stderr = new PassThrough()
  const requests = []
  child.stdin.on('data', chunk => {
    for (const line of chunk.toString().split('\n')) {
      if (!line.trim()) continue
      const req = JSON.parse(line)
      requests.push(req)
      const response = responder(req)
      if (response !== undefined) {
        child.stdout.write(JSON.stringify({
          id: req.id,
          ok: response.ok !== false,
          ...(response.ok === false ? { ...response, id: req.id, ok: false } : { data: response.data })
        }) + '\n')
      }
    }
  })
  return { child, requests }
}

function commonResponses(req) {
  if (req.op === 'open') return { ok: true, data: { productName: 'GaussDB', productVersion: 'x' } }
  if (req.op === 'tables') return { ok: true, data: { tables: [{ schema: 'yxyth_yj', name: 't1', kind: 'table', comment: '表一', rowCount: null }] } }
  if (req.op === 'columns') return { ok: true, data: { columns: [{ schema: 'yxyth_yj', table: 't1', name: 'id', dataType: 'INTEGER', nullable: false, defaultValue: null, comment: '', position: 1, isPrimaryKey: true, primaryKeyPosition: 1 }], foreignKeys: [] } }
  if (req.op === 'query') return { ok: true, data: { columns: ['id'], rows: [[1], [2]], truncated: false } }
  if (req.op === 'explain') return { ok: true, data: { plan: 'Seq Scan on t1' } }
  if (req.op === 'sample') return { ok: true, data: { columns: ['id'], rows: [[1]] } }
  if (req.op === 'close') return { ok: true, data: {} }
  return { ok: false, error: { code: 'UNKNOWN_OP', message: 'unknown' } }
}

test('JDBC 驱动：open 传密码走 stdin、query/explain/元数据按协议往返', async () => {
  const { child, requests } = fakeBridge(commonResponses)
  const spawn = () => child
  const conn = await jdbcDriver.open(
    { url: 'jdbc:gaussdb://host:8017/db', dialect: 'gaussdb', schemaWhitelist: ['yxyth_yj'] },
    { username: 'reader', password: 'secret' },
    { spawn }
  )

  // open 请求必须带密码与候选驱动类，且不包含在进程参数里（这里只检查协议内容）
  const open = requests.find(r => r.op === 'open')
  assert.equal(open.password, 'secret')
  assert.equal(open.user, 'reader')
  assert.deepEqual(open.candidates[0], { driverClass: 'org.postgresql.Driver', url: 'jdbc:postgresql://host:8017/db' })
  assert.deepEqual(open.includeSchemas, ['yxyth_yj'])

  const tables = await conn.listTables()
  assert.deepEqual(tables, [{ schema: 'yxyth_yj', name: 't1', kind: 'table', comment: '表一', rowCount: null }])

  const cols = await conn.listColumns({ schema: 'yxyth_yj', name: 't1' })
  assert.equal(cols.columns[0].isPrimaryKey, true)
  assert.deepEqual(cols.foreignKeys, [])

  const result = await conn.query('SELECT id FROM t1', { maxRows: 100, timeoutMs: 15000 })
  assert.deepEqual(result.columns, ['id'])
  assert.equal(result.rows.length, 2)
  assert.equal(result.truncated, false)
  const queryReq = requests.find(r => r.op === 'query')
  assert.equal(queryReq.timeoutSec, 15, '超时换算成秒传给桥')

  const plan = await conn.explain('SELECT id FROM t1')
  assert.equal(plan.plan, 'Seq Scan on t1')
  assert.equal(requests.find(r => r.op === 'explain').prefix, 'EXPLAIN')

  const sample = await conn.sampleRows({ schema: 'yxyth_yj', table: 't1' }, 3)
  assert.equal(sample.rows.length, 1)

  await conn.close()
  assert.ok(requests.find(r => r.op === 'close'), 'close 必须通知桥释放连接')
})

test('JDBC 驱动：桥返回错误时转成带 code 的 queryError', async () => {
  const { child } = fakeBridge(req => {
    if (req.op === 'open') return { ok: true, data: {} }
    if (req.op === 'query') return { ok: false, error: { code: 'SQL_REJECTED', message: '桥拒绝' } }
    return commonResponses(req)
  })
  const conn = await jdbcDriver.open({ url: 'jdbc:gaussdb://h/db' }, {}, { spawn: () => child })
  await assert.rejects(() => conn.query('SELECT 1'), error => error.code === 'SQL_REJECTED' && /桥拒绝/.test(error.message))
  await conn.close()
})

test('JDBC 驱动：Java 桥平铺错误体 { code, error, sqlState } 能还原真实原因', async () => {
  const { child } = fakeBridge(req => {
    if (req.op === 'open') {
      return { ok: false, code: 'CONNECT_FAILED', error: '连接被拒绝：127.0.0.1:1', sqlState: '08006' }
    }
    return commonResponses(req)
  })
  await assert.rejects(
    () => jdbcDriver.open({ url: 'jdbc:gaussdb://127.0.0.1:1/db' }, {}, { spawn: () => child }),
    error => error.code === 'CONNECT_FAILED'
      && /连接被拒绝/.test(error.message)
      && /SQLState=08006/.test(error.message)
  )
})

test('JDBC 驱动：缺少 URL / JAR 时给出明确错误', async () => {
  await assert.rejects(
    () => jdbcDriver.open({ url: '' }, {}, { spawn: () => ({}) }),
    error => error.code === 'BAD_URL'
  )
  await assert.rejects(
    () => jdbcDriver.open({ url: 'jdbc:gaussdb://h/db', jdbcJarId: 'missing-id' }, {}, {
      spawn: () => ({}),
      resolveJar: () => ''
    }),
    error => error.code === 'JAR_NOT_FOUND'
  )
})

test('JDBC 驱动：guard 按方言切换（gaussdb 拦 pg_ 前缀，oracle 用 EXPLAIN PLAN FOR）', async () => {
  assert.deepEqual(jdbcDriver.guard.systemSchemas, ['information_schema'])

  const { child, requests } = fakeBridge(commonResponses)
  const conn = await jdbcDriver.open({ url: 'jdbc:oracle:thin:@h:1521:db', dialect: 'oracle' }, {}, { spawn: () => child })
  await conn.explain('SELECT 1 FROM dual')
  assert.equal(requests.find(r => r.op === 'explain').prefix, 'EXPLAIN PLAN FOR')
  await conn.close()
})

// ========== 桥源码与预编译产物一致性 ==========

test('JDBC 桥：预编译 class 与 Java 源码哈希一致（防止改源码忘重编译）', () => {
  const root = path.resolve('src-electron', 'dataquery', 'jdbc')
  const sourceFile = path.join(root, 'OhinoJdbcBridge.java')
  const infoFile = path.join(root, 'classes', 'BUILD_INFO')
  assert.ok(fs.existsSync(sourceFile), 'Java 源码存在')
  assert.ok(fs.existsSync(infoFile), 'BUILD_INFO 存在')
  const sourceHash = crypto.createHash('sha256').update(fs.readFileSync(sourceFile, 'utf8').replace(/\r\n/g, '\n')).digest('hex')
  const info = JSON.parse(fs.readFileSync(infoFile, 'utf8'))
  assert.equal(info.sourceSha256, sourceHash, 'Java 源码已变更，必须重新执行 npm run jdbc:bridge:build')
  const classes = fs.readdirSync(path.join(root, 'classes', 'ohino', 'jdbc')).filter(f => f.endsWith('.class'))
  assert.ok(classes.some(f => f === 'OhinoJdbcBridge.class'), '主类 class 存在')
})

test('JDBC 桥：PG 系走 pg_catalog 批量查键，非 PG 逐表查键有上限', () => {
  const source = fs.readFileSync(path.resolve('src-electron/dataquery/jdbc/OhinoJdbcBridge.java'), 'utf8')
  assert.match(source, /applyBulkKeys\s*\(/, '存在批量查键方法')
  assert.match(source, /pg_catalog|pg_constraint/, '批量主键走 pg_catalog')
  assert.match(source, /MAX_KEY_TABLES/, '逐表回退有数量上限')
  assert.match(source, /getDatabaseProductName/, '按数据库产品名判断方言')
})

test('JDBC 桥：PG 系批量读表/字段中文注释（pg_description）', () => {
  const source = fs.readFileSync(path.resolve('src-electron/dataquery/jdbc/OhinoJdbcBridge.java'), 'utf8')
  assert.match(source, /obj_description/, '表注释走 obj_description')
  assert.match(source, /col_description/, '字段注释走 col_description')
  assert.match(source, /schemaInClause/, '注释查询按 schema 白名单过滤，避免全库扫描')
})
