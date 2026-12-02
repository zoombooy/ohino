import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import initSqlJs from 'sql.js'
import { z } from 'zod/v3'
import '../../src-electron/agent/tools/builtin/dataQueryOps.js'
import { listRegisteredTools, buildLangChainTools, buildInterruptConfig } from '../../src-electron/agent/tools/registry.js'
import { filterVisibleTools, toolVisibilitySignature } from '../../src-electron/agent/tools/visibility.js'
import { buildHarnessToolManifest } from '../../src-electron/harness/toolBridge.js'
import { setDataDir, initDb, closeDb } from '../../src-electron/db.js'
import { setDataDir as setConfigDataDir } from '../../src-electron/config.js'
import { closeAllSqliteWorkers } from '../../src-electron/dataquery/drivers/sqlite.js'
import * as service from '../../src-electron/dataquery/service.js'

const TOOL_NAMES = [
  'db_list_datasources', 'db_search_metadata', 'db_get_table_detail', 'db_lookup_terms',
  'db_find_examples', 'db_explain_sql', 'db_query', 'db_query_large'
]

function defs() {
  return listRegisteredTools().filter(def => TOOL_NAMES.includes(def.name))
}

function makeCtx(overrides = {}) {
  return {
    threadId: 'thread-tools',
    requestId: 'req-1',
    agentRootDir: null,
    unattended: false,
    logger: { info() {}, warn() {}, error() {} },
    emit() {},
    ...overrides
  }
}

test('问数工具：注册齐全、分组正确、只有 db_query_large 需要审批', () => {
  const tools = defs()
  assert.deepEqual(tools.map(def => def.name), TOOL_NAMES)
  for (const def of tools) {
    assert.equal(def.meta.group, 'dataquery', `${def.name} 必须归入 dataquery 工具组`)
    assert.equal(def.meta.exposedViaMcp, true, `${def.name} 应可通过本机 MCP 暴露`)
    // 需审批的工具会用 .extend 注入 riskAssessment，schema 必须是纯 z.object
    assert.ok(def.schema instanceof z.ZodObject, `${def.name} 的 schema 必须是纯 z.object`)
    assert.equal(typeof def.handler, 'function')
    assert.ok(def.description.includes('【智能问数】'), `${def.name} 的描述应说明属于智能问数`)
  }
  assert.deepEqual(tools.filter(def => def.meta.requireApproval).map(def => def.name), ['db_query_large'])

  const interruptOn = buildInterruptConfig({ definitions: tools })
  assert.deepEqual(Object.keys(interruptOn), ['db_query_large'])

  // 审批工具的 schema 能被注册中心 .extend（refine / and 包装会在这里报错）
  const langchainTools = buildLangChainTools(makeCtx(), { definitions: tools })
  assert.equal(langchainTools.length, TOOL_NAMES.length)
  const large = langchainTools.find(tool => tool.name === 'db_query_large')
  assert.ok(large.description.includes('【审批要求】'))
  assert.ok(large.description.includes('riskAssessment'))
  assert.ok(!langchainTools.find(tool => tool.name === 'db_query').description.includes('【审批要求】'))

  const manifest = buildHarnessToolManifest(tools, { serverName: 'o-hino' })
  assert.equal(manifest.toolCount, TOOL_NAMES.length)
  assert.deepEqual(manifest.approvalTools, ['mcp__o-hino__db_query_large'])
})

test('工具组可见性：没有数据源时问数工具整组隐藏，不影响工作台与核心工具', () => {
  const all = [
    { name: 'get_notes', meta: {} },
    { name: 'list_workbench_systems', meta: { group: 'workbench' } },
    { name: 'db_query', meta: { group: 'dataquery' } }
  ]
  assert.deepEqual(filterVisibleTools(all, {}).map(def => def.name), ['get_notes'])
  assert.deepEqual(filterVisibleTools(all, { workbenchConnectorCount: 1 }).map(def => def.name), ['get_notes', 'list_workbench_systems'])
  assert.deepEqual(filterVisibleTools(all, { dataqueryDatasourceCount: 2 }).map(def => def.name), ['get_notes', 'db_query'])
  assert.deepEqual(filterVisibleTools(all, { workbenchConnectorCount: 1, dataqueryDatasourceCount: 1 }).map(def => def.name), ['get_notes', 'list_workbench_systems', 'db_query'])
  assert.deepEqual(filterVisibleTools([], { dataqueryDatasourceCount: 1 }), [])

  assert.notEqual(toolVisibilitySignature({ dataqueryDatasourceCount: 0 }), toolVisibilitySignature({ dataqueryDatasourceCount: 1 }), '新增数据源必须触发 Harness 重建工具清单')
  assert.equal(toolVisibilitySignature({ dataqueryDatasourceCount: 1 }), toolVisibilitySignature({ dataqueryDatasourceCount: 1 }))
  assert.equal(toolVisibilitySignature({}), toolVisibilitySignature({ workbenchConnectorCount: 0, dataqueryDatasourceCount: 0 }))

  // 源码静态守卫：新加工具忘记打分组标记，会导致没有数据源时仍占用上下文
  const source = fs.readFileSync('src-electron/agent/tools/builtin/dataQueryOps.js', 'utf8')
  const metas = source.match(/meta: \{[^}]*\}/g) || []
  assert.ok(metas.length >= TOOL_NAMES.length)
  for (const meta of metas) assert.match(meta, /group: 'dataquery'/, `缺少分组标记: ${meta}`)
})

test('问数工具 handler：用本地库把发现、校验、执行走一遍', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dq-tools-'))
  const dbFile = path.join(dir, 'sample.db')
  const SQL = await initSqlJs()
  const raw = new SQL.Database()
  raw.run(`
    CREATE TABLE dept (id INTEGER PRIMARY KEY, name TEXT);
    CREATE TABLE emp (id INTEGER PRIMARY KEY, dept_id INTEGER REFERENCES dept(id), name TEXT, salary REAL, phone TEXT);
  `)
  raw.run("INSERT INTO dept VALUES (1, '研发')")
  for (let i = 1; i <= 30; i += 1) raw.run('INSERT INTO emp VALUES (?, 1, ?, ?, ?)', [i, `e${i}`, 10000 + i, `1390000${String(i).padStart(4, '0')}`])
  fs.writeFileSync(dbFile, Buffer.from(raw.export()))
  raw.close()

  setDataDir(dir)
  setConfigDataDir(dir)
  await initDb()
  try {
    const ds = service.saveDatasource({ name: '人事库', driverId: 'sqlite', database: dbFile })
    assert.equal((await service.scanDatasource(ds.id)).ok, true)
    const byName = Object.fromEntries(defs().map(def => [def.name, def]))
    const run = (name, args, overrides) => byName[name].handler(args, makeCtx(overrides))

    const listed = await run('db_list_datasources', {})
    assert.ok(listed.includes('【人事库】'))
    assert.ok(listed.includes('逐条人工审批（只能用 db_query_large）'))

    // 连接信息变化后元数据标记为过期：工具输出要提醒模型告知用户重新扫描
    service.saveDatasource({ id: ds.id, database: path.join(dir, 'moved.db') })
    const staleListed = await run('db_list_datasources', {})
    assert.ok(staleListed.includes('元数据可能过期'), staleListed)
    assert.ok(staleListed.includes('2 张表'), '过期时仍然报出上次扫描到的表数量')
    service.saveDatasource({ id: ds.id, database: dbFile })
    assert.equal((await service.scanDatasource(ds.id)).ok, true, '恢复连接后重新扫描，回到已扫描状态')

    const searched = await run('db_search_metadata', { query: 'emp' })
    assert.ok(searched.includes('emp'))
    const tableId = service.listTables({ datasourceId: ds.id }).tables.find(t => t.tableName === 'emp').id
    const deptId = service.listTables({ datasourceId: ds.id }).tables.find(t => t.tableName === 'dept').id

    const detail = await run('db_get_table_detail', { datasourceId: ds.id, tableId })
    assert.ok(detail.includes(`表：main.emp`))
    assert.ok(detail.includes('共 5 列'))
    assert.ok(detail.includes('- dept_id  INTEGER  -  标识/关联'), '外键列应被推断为关联字段')
    assert.ok(detail.includes('外键: dept_id → main.dept(id)'))
    assert.ok(detail.includes('salary  REAL  敏感  度量  -'), '工资列既是数值度量，也是敏感列')
    assert.ok(detail.includes('phone  TEXT  联系方式  维度  -'), '联系方式列要标出来，提示模型样例里会打码')
    const noSample = await run('db_get_table_detail', { datasourceId: ds.id, tableId, withSample: true })
    assert.ok(noSample.includes('样例数据不可用'), '数据源未开启样例时说明原因而不是报错')
    const missing = await run('db_get_table_detail', { datasourceId: ds.id, tableName: 'nope' })
    assert.ok(missing.includes('没有找到表「nope」'))
    assert.match(await run('db_get_table_detail', { datasourceId: ds.id }), /请提供 tableId/)

    const noTerms = await run('db_lookup_terms', { query: '平均工资' })
    assert.ok(noTerms.includes('没有登记'))
    service.saveTerm({ datasourceId: ds.id, kind: 'metric', name: '平均工资', definition: 'AVG(emp.salary)', unit: '元', aliases: ['人均薪资'] })
    const terms = await run('db_lookup_terms', { query: '人均薪资是多少' })
    assert.ok(terms.includes('[指标口径] 平均工资（又称：人均薪资），单位: 元'))
    assert.ok(terms.includes('AVG(emp.salary)'))
    assert.deepEqual(service.lookupTerms({ query: '平均工资', kind: 'term' }), [], 'kind 过滤生效')

    const noExamples = await run('db_find_examples', { query: '工资' })
    assert.ok(noExamples.includes('没有找到'))
    service.saveExample({ datasourceId: ds.id, question: '研发部人数', sql: 'SELECT COUNT(*) FROM emp' })
    const examples = await run('db_find_examples', { query: '研发部人数' })
    assert.ok(examples.includes('SELECT COUNT(*) FROM emp'))

    const explained = await run('db_explain_sql', { datasourceId: ds.id, sql: 'SELECT COUNT(*) FROM emp' })
    assert.ok(explained.startsWith('SQL 校验通过。'))
    assert.ok(explained.includes('- emp  约 30 行，5 列'), '不带 schema 的表名也能匹配到元数据')
    assert.ok(explained.includes('执行计划：'))
    const badSql = await run('db_explain_sql', { datasourceId: ds.id, sql: 'DELETE FROM emp' })
    assert.ok(badSql.includes('SQL 未通过校验'))

    // 逐条审批的数据源：免审批工具给出改用审批工具的指引（以抛出的方式返回，工具状态记为失败）
    // 通道策略先于护栏生效，所以写语句在这里收到的也是“需审批”的指引
    await assert.rejects(run('db_query', { datasourceId: ds.id, sql: 'SELECT COUNT(*) FROM emp' }), error =>
      /逐条人工审批/.test(error.message) && /db_query_large/.test(error.message))
    // 无人值守任务不能在逐条审批的数据源上借审批工具绕过确认
    await assert.rejects(
      run('db_query_large', { datasourceId: ds.id, sql: 'SELECT COUNT(*) FROM emp' }, { unattended: true }),
      /无人值守任务不能在它上面执行查询/
    )

    service.saveDatasource({ id: ds.id, name: '人事库', options: { approvalMode: 'auto', allowSamples: true } })
    // 自动模式下写语句才轮到护栏来拦
    await assert.rejects(run('db_query', { datasourceId: ds.id, sql: 'UPDATE emp SET salary = 0' }), error =>
      /安全护栏拒绝/.test(error.message) && /只读/.test(error.message))
    // 自动模式下无人值守可以执行，但仍受护栏约束
    await assert.rejects(
      run('db_query_large', { datasourceId: ds.id, sql: 'DELETE FROM emp' }, { unattended: true }),
      /安全护栏拒绝/
    )
    const sampled = await run('db_get_table_detail', { datasourceId: ds.id, tableId, withSample: true })
    assert.ok(sampled.includes('样例数据（已脱敏'))
    assert.ok(sampled.includes('13***'), '手机号必须打码后才能进入模型上下文')
    assert.ok(!sampled.includes('1390000'))

    const queried = await run('db_query', { datasourceId: ds.id, sql: 'SELECT dept_id, COUNT(*) AS n, AVG(salary) AS avg_salary FROM emp GROUP BY dept_id' })
    assert.ok(queried.includes('共 1 行 × 3 列'))
    assert.ok(queried.includes('| dept_id | n | avg_salary |'))
    assert.ok(queried.includes('| 1 | 30 |'), queried)
    assert.ok(queried.includes('请只依据以上真实结果作答'))
    const truncated = await run('db_query', { datasourceId: ds.id, sql: 'SELECT id FROM emp', maxRows: 5 })
    assert.ok(truncated.includes('结果已截断'))
    assert.ok(truncated.includes('共 5 行 × 1 列'))

    const large = await run('db_query_large', { datasourceId: ds.id, sql: 'SELECT id, name FROM emp ORDER BY id' })
    assert.ok(large.includes('共 30 行 × 2 列'))
    const agentRoot = path.join(dir, 'agent')
    const saved = await run('db_query_large', { datasourceId: ds.id, sql: 'SELECT id, name, salary FROM emp', saveToFile: 'csv' }, { agentRootDir: agentRoot })
    assert.ok(saved.includes('已把 30 行结果保存为文件'))
    assert.ok(saved.includes('沙箱路径: /SANDBOX/dataquery/'))
    assert.ok(saved.includes('前 20 行预览'))
    const written = fs.readdirSync(path.join(agentRoot, 'SANDBOX', 'dataquery'))
    assert.equal(written.length, 1)
    assert.ok(fs.readFileSync(path.join(agentRoot, 'SANDBOX', 'dataquery', written[0]), 'utf-8').includes('10001'))
    await assert.rejects(
      run('db_query_large', { datasourceId: ds.id, sql: 'SELECT 1', saveToFile: 'csv' }, { agentRootDir: '' }),
      /没有可用的沙箱目录/
    )

    // 经注册中心包装后，风险评估字段不会进入业务参数，审批配置只包含 db_query_large
    const ctx = makeCtx({ agentRootDir: agentRoot })
    const wrapped = buildLangChainTools(ctx, { definitions: defs() })
    const output = await wrapped.find(tool => tool.name === 'db_query_large').invoke({
      datasourceId: ds.id,
      sql: 'SELECT COUNT(*) AS n FROM dept',
      riskAssessment: { level: 'low', evaluation: '只读统计，不改动数据' }
    })
    assert.ok(output.includes('| 1 |'), output)
    const rejected = await wrapped.find(tool => tool.name === 'db_query').invoke({ datasourceId: ds.id, sql: 'UPDATE emp SET salary = 0' })
    assert.ok(rejected.startsWith('工具执行失败: SQL 被安全护栏拒绝'), rejected)
  } finally {
    await closeAllSqliteWorkers()
    closeDb()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
