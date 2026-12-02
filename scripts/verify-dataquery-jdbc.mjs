#!/usr/bin/env node
/**
 * GaussDB / JDBC 真机只读验证
 * ===========================
 * 用隔离的临时数据目录走完整产品链路（导入 JAR → 保存数据源 → 测试连接 →
 * 元数据扫描 → SELECT LIMIT 5），验证 OhinoJdbcBridge 能否连真实实例。
 *
 * 用法（密码只从环境变量读取，不进命令行、不落盘到项目目录）：
 *   DQ_JDBC_URL="jdbc:gaussdb://172.33.0.1:8017/yxzhdb" \
 *   DQ_USER="只读账号" DQ_PASSWORD="只读密码" \
 *   DQ_SCHEMA="yxyth_yj" DQ_TABLE="表名" \
 *   DQ_JAR="D:/path/to/postgresql-42.7.15.jar" \
 *   node scripts/verify-dataquery-jdbc.mjs
 *
 * GaussDB 实测结论：PostgreSQL 官方驱动在 SCRAM 认证阶段失败，需用 openGauss JDBC
 * 6.0.6（类 org.postgresql.Driver），URL 用 jdbc:postgresql://host:port/db。
 *
 * 可选：DQ_SQL 自定义只读 SQL（默认 SELECT * FROM "<schema>"."<table>" LIMIT 5）；
 *       DQ_DRIVER_CLASS 自定义驱动类；DQ_DIALECT 自定义方言（默认 gaussdb）。
 * 全程只发只读 SQL；临时目录在结束时删除，不在用户应用库里留任何数据源。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import * as db from '../src-electron/db.js'
import { importJdbcJar } from '../src-electron/dataquery/jdbcJars.js'
import * as service from '../src-electron/dataquery/service.js'

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_$]*$/

function requireEnv(name) {
  const value = String(process.env[name] ?? '').trim()
  if (!value) throw new Error(`缺少环境变量 ${name}`)
  return value
}

function errorInfo(error) {
  return { code: error?.code || 'VERIFY_FAILED', message: String(error?.message || error) }
}

function previewRows(rows, limit = 5) {
  return (rows || []).slice(0, limit).map(row => (Array.isArray(row) ? row : []).map(cell => {
    const text = cell === null || cell === undefined ? '' : String(cell)
    return text.length > 60 ? `${text.slice(0, 60)}…` : text
  }))
}

async function main() {
  const url = requireEnv('DQ_JDBC_URL')
  const username = requireEnv('DQ_USER')
  const password = requireEnv('DQ_PASSWORD')
  const schema = requireEnv('DQ_SCHEMA')
  const jarFile = requireEnv('DQ_JAR')
  if (!IDENTIFIER.test(schema)) throw new Error('DQ_SCHEMA 不是合法的数据库标识符')

  const tableName = (process.env.DQ_TABLE || '').trim()
  if (tableName && !IDENTIFIER.test(tableName)) throw new Error('DQ_TABLE 不是合法的表标识符')
  if (!fs.existsSync(jarFile)) throw new Error(`驱动 JAR 不存在：${jarFile}`)

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ohino-jdbc-verify-'))
  const report = {
    startedAt: new Date().toISOString(),
    target: { url: url.replace(/:([^@/]+)@/, ':***@'), schema, table: tableName || '(自动选择)' },
    steps: {}
  }

  try {
    db.setDataDir(tempDir)
    await db.initDb()

    const jar = importJdbcJar(jarFile, '验证用 JDBC 驱动')
    const database = new URL(url.replace(/^jdbc:[^:]+:/, 'http:')).pathname.replace(/^\//, '') || 'yxzhdb'
    const datasourceId = service.saveDatasource({
      name: 'JDBC 真机验证（临时）',
      driverId: 'jdbc',
      host: url,
      port: null,
      database,
      username,
      password,
      schemaWhitelist: [schema],
      enabled: true,
      options: {
        approvalMode: 'auto',
        dialect: process.env.DQ_DIALECT || 'gaussdb',
        jdbcDriverClass: process.env.DQ_DRIVER_CLASS || 'org.postgresql.Driver',
        jdbcJarId: jar.id
      }
    }).id

    report.steps.test = await service.testDatasource(datasourceId)
    if (!report.steps.test.ok) return report

    report.steps.scan = await service.scanDatasource(datasourceId)
    if (!report.steps.scan.ok) return report

    const schemaTables = service.listTables({ datasourceId, limit: 1000 }).tables
      .filter(table => table.schemaName === schema)
    report.steps.metadata = {
      tableCount: schemaTables.length,
      sampleTables: schemaTables.slice(0, 10).map(table => table.tableName)
    }

    const targetTable = tableName || schemaTables[0]?.tableName
    if (!targetTable || !IDENTIFIER.test(targetTable)) throw new Error('未找到可验证的表，请通过 DQ_TABLE 指定')
    report.target.table = targetTable

    const sql = (process.env.DQ_SQL || '').trim() || `SELECT * FROM "${schema}"."${targetTable}" LIMIT 5`
    report.steps.query = await service.runQuery({ datasourceId, sql, channel: 'auto', source: 'ui' })
    report.steps.query = {
      ...report.steps.query,
      rows: previewRows(report.steps.query.rows),
      columns: report.steps.query.columns,
      rowCount: report.steps.query.rows.length
    }
    return report
  } catch (error) {
    report.steps.fatal = errorInfo(error)
    return report
  } finally {
    try { fs.rmSync(tempDir, { recursive: true, force: true }) } catch (_e) { /* 临时目录清理失败不影响结论 */ }
  }
}

let result
try {
  result = await main()
} catch (error) {
  result = { startedAt: new Date().toISOString(), steps: { fatal: errorInfo(error) } }
}
console.log(JSON.stringify(result, null, 2))
const ok = result.steps.test?.ok === true && result.steps.scan?.ok === true && result.steps.query?.ok === true
console.log(ok ? '\nVERIFY_OK: JDBC 真机只读验证通过' : '\nVERIFY_FAILED: 见上面报告中的失败步骤')
process.exit(ok ? 0 : 1)
