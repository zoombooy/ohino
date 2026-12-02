import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import initSqlJs from 'sql.js'
import { setDataDir, initDb, closeDb } from '../../src-electron/db.js'
import { setDataDir as setConfigDataDir } from '../../src-electron/config.js'
import { closeAllSqliteWorkers } from '../../src-electron/dataquery/drivers/sqlite.js'
import * as service from '../../src-electron/dataquery/service.js'

test('结果合理性检查：空结果、全空字段、未聚合明细、截断都会给出提示', () => {
  assert.match(service.inspectResult({ rows: [], columns: ['id'] }, 'SELECT id FROM t')[0], /返回 0 行/)

  const blank = service.inspectResult({ rows: [{ id: 1, note: null }, { id: 2, note: '' }], columns: ['id', 'note'] }, 'SELECT id, note FROM t')
  assert.ok(blank.some(item => item.includes('字段「note」全部为空')))

  // JDBC / SQLite 驱动实际返回的是数组行，必须按列序取值，不能误报全空
  const arrayBlank = service.inspectResult({ rows: [[214, 0], [220, 1]], columns: ['plan_rows', 'dispatched_rows'] }, 'SELECT plan_rows, dispatched_rows FROM t')
  assert.equal(arrayBlank.length, 0)

  const rows = Array.from({ length: 100 }, (_, i) => ({ id: i + 1 }))
  const detail = service.inspectResult({ rows, columns: ['id'] }, 'SELECT id FROM t')
  assert.ok(detail.some(item => item.includes('没有聚合')))

  const aggregated = service.inspectResult({ rows: [{ c: 100 }], columns: ['c'] }, 'SELECT COUNT(*) AS c FROM t')
  assert.equal(aggregated.length, 0)

  const truncated = service.inspectResult({ rows: [{ id: 1 }], columns: ['id'], truncated: true }, 'SELECT id FROM t')
  assert.ok(truncated.some(item => item.includes('截断')))
})

test('语义层按关键词命中，且只作为强制澄清规则返回', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dq-semantic-'))
  const dbFile = path.join(dir, 'sample.db')
  const SQL = await initSqlJs()
  const raw = new SQL.Database()
  raw.run('CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT, amount REAL);')
  raw.run('INSERT INTO users (id, name, amount) VALUES (1, "a", 10)')
  fs.writeFileSync(dbFile, Buffer.from(raw.export()))
  raw.close()

  setDataDir(dir)
  setConfigDataDir(dir)
  await initDb()
  try {
    const ds = service.saveDatasource({ name: '语义层测试库', driverId: 'sqlite', database: dbFile, options: { approvalMode: 'auto' } })
    await service.scanDatasource(ds.id)

    const hit = service.lookupTerms({ query: '检查人员每日工作量异常占比是多少', datasourceIds: [ds.id], topK: 5 })
    assert.ok(hit.some(item => item.name === '语义层 · 异常工作量与阈值'), '命中异常主题时必须返回语义层规则')
    assert.match(hit.find(item => item.name?.startsWith('语义层')).notes, /禁止自拟/)

    const month = service.lookupTerms({ query: '跨月计划月份 plan_m 202611', datasourceIds: [ds.id], topK: 5 })
    assert.ok(month.some(item => item.name === '语义层 · 检查计划日期与月度编码'))

    const miss = service.lookupTerms({ query: '今天天气怎么样', datasourceIds: [ds.id], topK: 5 })
    assert.ok(!miss.some(item => item.name?.startsWith('语义层')), '无关问题不应注入语义层')

    const mapped = service.lookupTerms({ query: '异常', datasourceIds: [ds.id], kind: 'mapping', topK: 5 })
    assert.ok(!mapped.some(item => item.name?.startsWith('语义层')), '非指标口径查询不应注入语义层')
  } finally {
    closeDb()
    await closeAllSqliteWorkers()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('执行上下文随查询落入审计，前端可展示命中口径与检查结果', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dq-context-'))
  const dbFile = path.join(dir, 'sample.db')
  const SQL = await initSqlJs()
  const raw = new SQL.Database()
  raw.run('CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT, note TEXT);')
  raw.run('INSERT INTO users (id, name, note) VALUES (1, "a", NULL), (2, "b", NULL)')
  fs.writeFileSync(dbFile, Buffer.from(raw.export()))
  raw.close()

  setDataDir(dir)
  setConfigDataDir(dir)
  await initDb()
  try {
    const ds = service.saveDatasource({ name: '上下文测试库', driverId: 'sqlite', database: dbFile, options: { approvalMode: 'auto' } })
    await service.scanDatasource(ds.id)
    const result = await service.runQuery({
      datasourceId: ds.id,
      sql: 'SELECT id, name, note FROM users',
      channel: 'auto',
      threadId: 'thread-quality',
      requestId: 'req-quality',
      traceContext: {
        question: '已派工的用户有哪些',
        terms: [{ name: '语义层 · 派工进度与派工率', definition: '先确认分母粒度' }],
        examples: ['查询已派工的用户'],
        tables: ['users']
      }
    })
    assert.equal(result.ok, true)
    assert.ok(result.warnings.some(item => item.includes('字段「note」全部为空')))

    const logs = service.listQueryLogs({ datasourceId: ds.id })
    assert.equal(logs.length, 1)
    assert.equal(logs[0].threadId, 'thread-quality')
    assert.equal(logs[0].context.question, '已派工的用户有哪些')
    assert.equal(logs[0].context.terms[0].name, '语义层 · 派工进度与派工率')
    assert.deepEqual(logs[0].context.examples, ['查询已派工的用户'])
    assert.deepEqual(logs[0].context.tables, ['users'])
    assert.ok(Array.isArray(logs[0].context.warnings))
    assert.ok(logs[0].context.warnings.length > 0)
  } finally {
    closeDb()
    await closeAllSqliteWorkers()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
