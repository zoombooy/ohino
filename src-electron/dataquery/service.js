/**
 * 智能问数服务层
 * ==============
 * 把驱动、SQL 护栏、元数据、检索、审计串成完整链路，供 Agent 工具
 * （agent/tools/builtin/dataQueryOps.js）与 IPC（commands.js）调用。
 *
 * 两条执行通道：
 *   - auto：db_query，无需审批。只对 approvalMode='auto' 的数据源开放，行数与时限取严格上限。
 *   - large：db_query_large（走 HITL 审批）与界面查询控制台，上限更宽。
 *   approvalMode 默认 'always'：生产库每条查询都要人工确认，确认是从库 / 测试库后再切到 auto。
 *
 * 安全约定：
 *   - 数据库密码经 workbench-crypto 加密落库，明文只在 withConnection 的调用栈内存在；
 *   - 任何 SQL 到达驱动之前必须通过 validateSql，每次尝试（通过 / 拒绝 / 失败）都写审计；
 *   - 表白名单默认 = 最近一次扫描到且未被忽略的表，没扫描过的表不可查。
 */

import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'
import * as db from '../db.js'
import { encryptSecret, decryptSecret } from '../workbench-crypto.js'
import { getJdbcJar } from './jdbcJars.js'
import { createLogger } from '../agent/logger.js'
import { requireDriver, listDrivers, listDriversWithAvailability } from './drivers/index.js'
import { validateSql, buildTableAllowlist } from './sqlGuard.js'
import { normalizeTable, planMetadataMerge } from './metadata.js'
import {
  buildTableIndex, searchTables, rankEntries, rerankSearchResults,
  setSemanticReranker, buildContextPack
} from './search.js'
import { maskSampleRows } from './mask.js'
import { suggestTableAnnotation, applySuggestionToAnnotation } from './annotate.js'
import { serializeRows } from './format.js'

const log = createLogger('DataQuery')

// 未限定 Schema 时允许直接枚举的表的上限；超过则要求用户指定扫描范围
const MAX_UNSCOPED_TABLES = 1000

const TERM_KINDS = ['metric', 'term', 'mapping']
const TERM_FIELDS = [[4, entry => entry.name], [3.5, entry => entry.aliases], [1, entry => entry.definition], [0.8, entry => entry.notes]]
const EXAMPLE_FIELDS = [[3, entry => entry.question], [0.6, entry => entry.sql]]

function fail(message, code = 'BAD_INPUT') {
  throw Object.assign(new Error(message), { code })
}

function toList(value, max = 500) {
  const items = Array.isArray(value) ? value : String(value ?? '').split(/[,，\n]/)
  return items.map(item => String(item).trim()).filter(Boolean).slice(0, max)
}

/** 正整数参数：非法值回落到默认，并封顶 */
function positive(value, fallback, max) {
  const num = Number(value)
  return Number.isFinite(num) && num > 0 ? Math.min(Math.round(num), max) : fallback
}

function normalizeOptions(input = {}) {
  const raw = input && typeof input === 'object' ? input : {}
  return {
    approvalMode: raw.approvalMode === 'auto' ? 'auto' : 'always',
    ssl: raw.ssl === true,
    allowSamples: raw.allowSamples === true,
    maskContacts: raw.maskContacts !== false,
    sensitiveColumns: toList(raw.sensitiveColumns, 200),
    tableAllowlist: toList(raw.tableAllowlist, 2000),
    // auto 通道的行数与时限只能在驱动上限之内收紧
    maxRows: positive(raw.maxRows, 100, 100),
    queryTimeoutMs: positive(raw.queryTimeoutMs, 15000, 15000),
    // JDBC 通用驱动：驱动类（可选，留空时按 URL 前缀自动推断）与已导入的驱动 JAR id
    jdbcDriverClass: String(raw.jdbcDriverClass || '').trim().slice(0, 200),
    jdbcJarId: String(raw.jdbcJarId || '').trim().slice(0, 200),
    // 方言：决定 sqlGuard 的系统库/受保护对象；gaussdb 走 postgres 语义
    dialect: String(raw.dialect || '').trim().slice(0, 40)
  }
}

function portOrNull(value) {
  if (value === '' || value === null || value === undefined) return null
  const num = Number(value)
  return Number.isInteger(num) && num > 0 && num < 65536 ? num : null
}

/** 连接参数校验：保存与“测试连接”共用，保证测通的配置保存后也能连上 */
function assertConnectionInput(driver, host, database) {
  if (driver.id === 'clickhouse') {
    if (!/^https?:\/\//i.test(host)) fail('ClickHouse 地址必须以 http:// 或 https:// 开头')
  } else if (driver.id === 'sqlite') {
    if (!database) fail('请选择 SQLite 数据库文件')
  } else if (!host) {
    fail('请填写数据库主机地址')
  }
}

// ========== 数据源 ==========

export function listDriversForUi() {
  return listDrivers()
}

export async function listDatasourcesWithDrivers() {
  return { datasources: db.listDataqueryDatasources(), drivers: await listDriversWithAvailability() }
}

export function listDatasources() {
  return db.listDataqueryDatasources()
}

export function getDatasource(id) {
  const datasource = db.getDataqueryDatasource(id)
  if (!datasource) fail('数据源不存在', 'NOT_FOUND')
  return datasource
}

function context(id, { requireEnabled = true } = {}) {
  const datasource = getDatasource(id)
  if (requireEnabled && !datasource.enabled) fail(`数据源「${datasource.name}」已停用`, 'DISABLED')
  return { datasource, driver: requireDriver(datasource.driverId) }
}

/**
 * 新建或更新数据源。密码留空表示“不修改”；新密码才加密覆盖。
 * options 支持部分更新：没传的键沿用已有值。
 */
export function saveDatasource(input = {}) {
  const existing = input.id ? db.getDataqueryDatasource(input.id) : null
  if (input.id && !existing) fail('数据源不存在', 'NOT_FOUND')
  // 更新时没传的字段沿用已有值，避免局部更新把连接信息清空
  const name = String(input.name ?? existing?.name ?? '').trim()
  if (!name) fail('数据源名称不能为空')
  const driver = requireDriver(input.driverId ?? existing?.driverId)
  const host = String(input.host ?? existing?.host ?? '').trim()
  const database = String(input.database ?? existing?.database ?? '').trim()
  assertConnectionInput(driver, host, database)
  const driverChanged = !!existing && existing.driverId !== driver.id
  const options = normalizeOptions({ ...(existing?.options || {}), ...(input.options && typeof input.options === 'object' ? input.options : {}) })

  const patch = {
    name,
    driverId: driver.id,
    host,
    port: portOrNull(input.port ?? existing?.port),
    database,
    // 换了驱动类型时，旧驱动遗留的端口 / 账号不再有意义
    username: driverChanged ? String(input.username || '').trim() : String(input.username ?? existing?.username ?? '').trim(),
    schemaWhitelist: toList(input.schemaWhitelist ?? existing?.schemaWhitelist ?? []),
    options,
    enabled: input.enabled === undefined ? (existing ? existing.enabled : true) : input.enabled !== false
  }
  if (driverChanged) patch.port = portOrNull(input.port)
  const password = String(input.password || '')
  if (password) patch.passwordEnc = encryptSecret(password)

  // 连接信息或扫描范围变了，上次扫到的元数据可能已经不准：标成 stale 提醒重新扫描。
  // 只改名称、启用状态、执行选项不算——否则“测试连接”之后也会被误提示。
  if (existing && existing.scanStatus === 'ok') {
    const sameList = (a, b) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort())
    const connectionChanged = driverChanged
      || patch.host !== existing.host
      || patch.port !== existing.port
      || patch.database !== existing.database
      || patch.username !== existing.username
      || !!password
      || options.ssl !== !!existing.options?.ssl
      || !sameList(patch.schemaWhitelist, existing.schemaWhitelist || [])
    if (connectionChanged) patch.scanStatus = 'stale'
  }

  return input.id ? db.updateDataqueryDatasource(input.id, patch) : db.createDataqueryDatasource(patch)
}

export function deleteDatasource(id) {
  getDatasource(id)
  return db.deleteDataqueryDatasource(id)
}

function connectionConfig(datasource) {
  const common = { schemaWhitelist: datasource.schemaWhitelist || [], ssl: !!(datasource.options && datasource.options.ssl) }
  if (datasource.driverId === 'sqlite') return { file: datasource.database }
  if (datasource.driverId === 'clickhouse') return { ...common, url: datasource.host, database: datasource.database }
  // JDBC 通用驱动：host 字段直接存完整 JDBC URL（DBX 式），驱动类/JAR/方言从 options 取
  if (datasource.driverId === 'jdbc') {
    const options = datasource.options || {}
    return {
      ...common,
      url: datasource.host,
      database: datasource.database,
      jdbcDriverClass: options.jdbcDriverClass || '',
      jdbcJarId: options.jdbcJarId || '',
      dialect: options.dialect || 'postgres'
    }
  }
  return { ...common, host: datasource.host, port: datasource.port, database: datasource.database }
}

/**
 * 打开连接执行一个操作并确保关闭。
 * 明文密码只在这个调用栈里存在，不写日志、不进返回值。
 */
async function withConnection(datasource, driver, fn, credentialOverride) {
  const credential = credentialOverride || {
    username: datasource.username || '',
    password: datasource.hasPassword ? decryptSecret(db.getDataqueryDatasourceCredential(datasource.id)?.passwordEnc || '') : ''
  }
  // JDBC 驱动需要把已导入的 JAR id 解析为本机路径；其它驱动忽略这个 deps
  const deps = datasource.driverId === 'jdbc'
    ? { resolveJar: id => getJdbcJar(id)?.path || '' }
    : undefined
  const conn = await driver.open(connectionConfig(datasource), credential, deps)
  let result
  try {
    result = await fn(conn)
  } finally {
    await Promise.resolve(conn.close?.()).catch(() => {})
  }
  return result
}

/** 连通性测试：跑一条最小的只读查询，走与正式查询相同的驱动路径。失败一律返回 ok=false，不抛出。 */
export async function testDatasource(id) {
  const startedAt = Date.now()
  let datasource
  let driver
  try {
    datasource = getDatasource(id)
    driver = requireDriver(datasource.driverId)
  } catch (e) {
    return { ok: false, elapsedMs: Date.now() - startedAt, error: e.message, code: e.code || 'CONNECT_FAILED', datasourceId: id }
  }
  let outcome
  try {
    if (driver.isAvailable && !(await driver.isAvailable())) {
      throw Object.assign(new Error(`驱动未安装：请在项目目录执行 npm install ${driver.packageName?.split('/')[0] || ''} --legacy-peer-deps`), { code: 'DRIVER_MISSING' })
    }
    await withConnection(datasource, driver, conn => conn.query('SELECT 1', { maxRows: 1, timeoutMs: Math.min(8000, driver.limits.autoTimeoutMs) }))
    outcome = { ok: true, error: null }
  } catch (e) {
    outcome = { ok: false, error: e.message, code: e.code || 'CONNECT_FAILED' }
  }
  db.updateDataqueryDatasource(id, {
    testStatus: outcome.ok ? 'ok' : 'error',
    testedAt: new Date().toISOString()
  })
  return { ...outcome, elapsedMs: Date.now() - startedAt, datasourceId: id, driverVerified: driver.verified === true }
}

/**
 * 用向导里尚未保存的参数做连通性测试：不写库、不改 testStatus、不留下任何数据源。
 * 密码只在这个调用栈里以明文存在；编辑时留空表示沿用已保存的凭据。
 * 走与 testDatasource 相同的驱动路径（SELECT 1），保证"测通即能保存使用"。
 */
export async function testConnectionConfig(input = {}) {
  const startedAt = Date.now()
  let driver
  let datasource
  try {
    driver = requireDriver(input.driverId)
    const host = String(input.host ?? '').trim()
    const database = String(input.database ?? '').trim()
    assertConnectionInput(driver, host, database)
    datasource = {
      id: '',
      driverId: driver.id,
      host,
      port: portOrNull(input.port),
      database,
      username: String(input.username ?? '').trim(),
      hasPassword: true,
      schemaWhitelist: toList(input.schemaWhitelist ?? []),
      options: normalizeOptions(input.options)
    }
  } catch (e) {
    return { ok: false, elapsedMs: Date.now() - startedAt, error: e.message, code: e.code || 'CONNECT_FAILED' }
  }

  let password = String(input.password || '')
  if (!password && input.id) {
    const saved = db.getDataqueryDatasourceCredential(input.id)
    password = saved?.passwordEnc ? decryptSecret(saved.passwordEnc) : ''
  }

  const credential = { username: datasource.username, password }
  let outcome
  try {
    if (driver.isAvailable && !(await driver.isAvailable())) {
      throw Object.assign(new Error(`驱动未安装：请在项目目录执行 npm install ${driver.packageName?.split('/')[0] || ''} --legacy-peer-deps`), { code: 'DRIVER_MISSING' })
    }
    await withConnection(datasource, driver, conn => conn.query('SELECT 1', { maxRows: 1, timeoutMs: Math.min(8000, driver.limits.autoTimeoutMs) }), credential)
    outcome = { ok: true, error: null }
  } catch (e) {
    outcome = { ok: false, error: e.message, code: e.code || 'CONNECT_FAILED' }
  }
  return { ...outcome, elapsedMs: Date.now() - startedAt, driverVerified: driver.verified === true }
}

/**
 * 校验扫描范围：JDBC 桥白名单为空时会枚举全库，大库上会超时。
 * 超过阈值时直接给出可操作提示，避免让用户等 60s 超时。
 */
export function assertScanScope({ driverId, schemaWhitelist }, tableCount) {
  if (driverId !== 'jdbc' || (schemaWhitelist || []).length || tableCount <= MAX_UNSCOPED_TABLES) return
  throw Object.assign(new Error(
    `未限定 Schema，已发现 ${tableCount} 张表，全库扫描会超时。请在数据源编辑的「库(Schema)白名单」中填入目标 Schema（多个用逗号分隔）后重试。`
  ), { code: 'SCHEMA_SCOPE_REQUIRED' })
}

/**
 * 收集列与外键。JDBC 桥在 schema 白名单为空时会退回 getColumns("%") 全库扫描，
 * 大库上单请求 60s 超时；改为按已扫到的 schema 分批查询，每批只查一个 schema。
 * 其余驱动沿用一次性全量查询（驱动自身的 schema 过滤已生效）。
 */
export async function collectColumnsForTables(conn, tables, { batchedBySchema = false } = {}) {
  if (!batchedBySchema) {
    const { columns = [], foreignKeys = [] } = await conn.listColumns()
    return { columns, foreignKeys }
  }
  const schemas = [...new Set((tables || []).map(t => String(t?.schema || '')).filter(Boolean))]
  if (schemas.length === 0) return { columns: [], foreignKeys: [] }
  const columns = []
  const foreignKeys = []
  for (const schema of schemas) {
    const part = await conn.listColumns({ schema })
    columns.push(...(part.columns || []))
    foreignKeys.push(...(part.foreignKeys || []))
  }
  return { columns, foreignKeys }
}

/**
 * 扫描元数据：发现表与列 → 归一化 → 与已存元数据合并 → 整体写入。
 * 只在整个扫描成功后才落库；中途失败不影响已有元数据。失败一律返回 ok=false，不抛出。
 */
export async function scanDatasource(id, { onProgress } = {}) {
  let datasource
  let driver
  try {
    datasource = getDatasource(id)
    if (!datasource.enabled) fail(`数据源「${datasource.name}」已停用`, 'DISABLED')
    driver = requireDriver(datasource.driverId)
  } catch (e) {
    return { ok: false, error: e.message, code: e.code || 'SCAN_FAILED' }
  }
  db.updateDataqueryDatasource(id, { scanStatus: 'scanning', lastScanError: null })
  try {
    if (driver.isAvailable && !(await driver.isAvailable())) {
      throw Object.assign(new Error(`驱动未安装：请在项目目录执行 npm install ${driver.packageName?.split('/')[0] || ''} --legacy-peer-deps`), { code: 'DRIVER_MISSING' })
    }
    const stats = await withConnection(datasource, driver, async conn => {
      onProgress?.({ stage: 'tables' })
      const rawTables = await conn.listTables({ withRowCounts: !!driver.rowCountsCheap })
      assertScanScope({ driverId: driver.id, schemaWhitelist: datasource.schemaWhitelist }, rawTables.length)
      onProgress?.({ stage: 'columns', tables: rawTables.length })
      const { columns, foreignKeys } = await collectColumnsForTables(conn, rawTables, {
        batchedBySchema: driver.id === 'jdbc'
      })
      const keyOf = (schema, table) => `${String(schema || '').toLowerCase()}.${String(table || '').toLowerCase()}`
      const columnsByTable = new Map()
      for (const column of columns) {
        const key = keyOf(column.schema, column.table)
        if (!columnsByTable.has(key)) columnsByTable.set(key, [])
        columnsByTable.get(key).push(column)
      }
      const foreignKeysByTable = new Map()
      for (const fk of foreignKeys) {
        const key = keyOf(fk.schema, fk.table)
        if (!foreignKeysByTable.has(key)) foreignKeysByTable.set(key, [])
        foreignKeysByTable.get(key).push(fk)
      }
      onProgress?.({ stage: 'merge', tables: rawTables.length, columns: columns.length })
      const scanned = rawTables
        .filter(raw => raw && raw.name)
        .map(raw => normalizeTable(
          raw,
          columnsByTable.get(keyOf(raw.schema, raw.name)) || [],
          foreignKeysByTable.get(keyOf(raw.schema, raw.name)) || [],
          id
        ))
      // 合并规划要包含 ignored 的表，否则它们的标注会在重建时丢失
      const existing = db.listDataquerySchemaForIndex([id], { includeIgnored: true })
      const plan = planMetadataMerge(existing, scanned)
      return db.replaceDataquerySchema({ datasourceId: id, tables: plan.upsert, removeIds: plan.remove })
    })
    log.info(`扫描完成 datasource=${id} tables=${stats.tableCount} columns=${stats.columnCount}`)
    return { ok: true, ...stats }
  } catch (e) {
    const message = e.message || String(e)
    db.updateDataqueryDatasource(id, { scanStatus: 'error', lastScanError: String(message).slice(0, 500) })
    log.warn(`扫描失败 datasource=${id}: ${message}`)
    return { ok: false, error: message, code: e.code || 'SCAN_FAILED' }
  }
}

// ========== 元数据 ==========

export function listTables(args = {}) {
  return db.listDataqueryTables(args)
}

export function getTableDetail(tableId) {
  const detail = db.getDataqueryTable(tableId)
  if (!detail) fail('表不存在，可能需要重新扫描元数据', 'NOT_FOUND')
  return detail
}

/**
 * 按 schema + 表名定位表。不唯一时返回 candidates 让调用方消歧，而不是随便挑一张。
 */
export function resolveTable(datasourceId, { schemaName = '', tableName = '' } = {}) {
  getDatasource(datasourceId)
  const name = String(tableName || '').trim()
  if (!name) fail('表名不能为空')
  const matches = db.listDataqueryTablesByName(datasourceId, String(schemaName || '').trim(), name)
  if (!matches.length) {
    return { found: false, candidates: [], reason: `数据源里没有找到表「${name}」，请用 db_search_metadata 重新检索，或先扫描元数据` }
  }
  if (matches.length > 1) {
    return {
      found: false,
      candidates: matches.map(item => ({ tableId: item.table.id, schemaName: item.table.schemaName, tableName: item.table.tableName })),
      reason: `有 ${matches.length} 个 schema 都存在表「${name}」，请指定 schemaName：${matches.map(item => item.table.schemaName || '(默认)').join('、')}`
    }
  }
  return { found: true, detail: matches[0] }
}

function clipText(value, max) {
  return String(value ?? '').trim().slice(0, max)
}

/** 人工标注表级信息 */
export function updateTableAnnotation(tableId, patch = {}) {
  getTableDetail(tableId)
  const allowed = {}
  if ('businessName' in patch) allowed.businessName = clipText(patch.businessName, 40)
  if ('description' in patch) allowed.description = clipText(patch.description, 300)
  if ('synonyms' in patch) allowed.synonyms = toList(patch.synonyms, 20).map(item => clipText(item, 20))
  if ('tags' in patch) allowed.tags = toList(patch.tags, 20).map(item => clipText(item, 20))
  if ('ignored' in patch) allowed.ignored = patch.ignored === true
  return db.updateDataqueryTable(tableId, allowed)
}

/** 人工标注列级信息；role 为空表示沿用推断角色 */
export function updateColumnAnnotation(columnId, patch = {}) {
  const allowed = {}
  if ('businessName' in patch) allowed.businessName = clipText(patch.businessName, 40)
  if ('description' in patch) allowed.description = clipText(patch.description, 300)
  if ('synonyms' in patch) allowed.synonyms = toList(patch.synonyms, 20).map(item => clipText(item, 20))
  if ('enumValues' in patch) allowed.enumValues = toList(patch.enumValues, 100).map(item => clipText(item, 60))
  if ('sensitive' in patch) allowed.sensitive = patch.sensitive === true
  if ('role' in patch) {
    if (patch.role !== '' && !['id', 'dimension', 'measure', 'time'].includes(patch.role)) fail('字段角色只能是 id / dimension / measure / time')
    allowed.role = patch.role
  }
  const detail = db.updateDataqueryColumn(columnId, allowed)
  if (!detail) fail('字段不存在，可能需要重新扫描元数据', 'NOT_FOUND')
  return detail
}

/** 生成 AI 标注建议：只存草稿，不改动人工标注 */
export async function suggestAnnotation(tableId, model) {
  const { table, columns } = getTableDetail(tableId)
  const datasource = getDatasource(table.datasourceId)
  const result = await suggestTableAnnotation({ datasource, table, columns, model })
  if (result.ok) db.updateDataqueryTable(tableId, { aiSuggestion: result.suggestion })
  return result
}

/** 应用 AI 建议：默认只填补空着的人工字段，不覆盖已有内容 */
export function applyAnnotation(tableId, { fillEmpty = true } = {}) {
  const { table, columns } = getTableDetail(tableId)
  if (!table.aiSuggestion) fail('还没有 AI 标注建议，请先生成')
  const { tablePatch, columnPatches } = applySuggestionToAnnotation({ ...table, columns }, table.aiSuggestion, { fillEmpty })
  if (!Object.keys(tablePatch).length && !columnPatches.length) return { changed: 0, detail: { table, columns } }
  let detail = tablePatch && Object.keys(tablePatch).length ? db.updateDataqueryTable(tableId, tablePatch) : { table, columns }
  for (const { columnId, patch } of columnPatches) detail = db.updateDataqueryColumn(columnId, patch)
  return { changed: 1 + columnPatches.length, detail }
}

// ========== 指标口径 / 业务术语 / 示例 ==========

export function listTerms({ datasourceId, kind, enabledOnly = false } = {}) {
  return db.listDataqueryTerms({ datasourceId, kind, enabledOnly })
}

export function saveTerm(input = {}) {
  const name = clipText(input.name, 40)
  if (!name) fail('名称不能为空')
  const kind = TERM_KINDS.includes(input.kind) ? input.kind : 'term'
  const datasourceId = clipText(input.datasourceId, 64)
  if (datasourceId) getDatasource(datasourceId)
  return db.saveDataqueryTerm({
    id: input.id,
    datasourceId,
    kind,
    name,
    aliases: toList(input.aliases, 20).map(item => clipText(item, 30)),
    definition: clipText(input.definition, 1000),
    unit: clipText(input.unit, 20),
    tables: toList(input.tables, 50),
    notes: clipText(input.notes, 1000),
    enabled: input.enabled !== false
  })
}

export function deleteTerm(id) {
  if (!id) fail('缺少 ID')
  return db.deleteDataqueryTerm(id)
}

export function listExamples({ datasourceId, verified = null } = {}) {
  return db.listDataqueryExamples({ datasourceId, verified })
}

/** 保存示例：SQL 必须先通过护栏，保证示例库里的写法都是可执行的只读查询 */
export function saveExample(input = {}) {
  const datasourceId = String(input.datasourceId || '')
  const { datasource, driver } = context(datasourceId, { requireEnabled: false })
  const validation = validateSql(String(input.sql || ''), guardOptions(datasource, driver))
  if (!validation.ok) fail(`示例 SQL 未通过校验：${validation.errors[0].message}`, 'SQL_REJECTED')
  return db.saveDataqueryExample({
    id: input.id,
    datasourceId,
    question: clipText(input.question, 500),
    sql: String(input.sql).trim(),
    sqlHash: validation.fingerprint,
    tables: validation.tables.map(table => table.raw),
    verified: input.verified !== false,
    source: input.source || 'manual',
    threadId: input.threadId || null,
    note: clipText(input.note, 500)
  })
}

export function deleteExample(id) {
  if (!id) fail('缺少 ID')
  return db.deleteDataqueryExample(id)
}

// ========== 检索 ==========

let indexCache = { key: '', index: null }

/** 检索索引按“元数据版本 + 数据源集合”缓存；任何标注 / 扫描写入都会让版本号变化 */
function getIndex(datasourceIds) {
  const key = `${db.getDataqueryMetaVersion()}|${datasourceIds.join(',')}`
  if (indexCache.key === key && indexCache.index) return indexCache.index
  const index = buildTableIndex(db.listDataquerySchemaForIndex(datasourceIds))
  indexCache = { key, index }
  return index
}

function enabledDatasources(datasourceIds) {
  const wanted = toList(datasourceIds, 50)
  const all = db.listDataqueryDatasources().filter(item => item.enabled)
  return wanted.length ? all.filter(item => wanted.includes(item.id)) : all
}

// 语义重排：复用知识库的 Embedding 模型；没配置时自动退回关键词顺序
let semanticState = 'unknown'
const embeddingCache = new Map()
const EMBEDDING_CACHE_LIMIT = 4000

async function semanticReady() {
  if (semanticState === 'ready') return true
  if (semanticState === 'unavailable') return false
  try {
    const { getEmbeddings } = await import('../rag/embeddings.js')
    await getEmbeddings()
    setSemanticReranker(async (query, texts) => {
      const embeddings = await getEmbeddings()
      const cacheKey = text => `${embeddings.modelId}|${text}`
      const missing = texts.filter(text => !embeddingCache.has(cacheKey(text)))
      if (missing.length) {
        const vectors = await embeddings.embedDocuments(missing)
        missing.forEach((text, index) => {
          if (embeddingCache.size >= EMBEDDING_CACHE_LIMIT) embeddingCache.clear()
          embeddingCache.set(cacheKey(text), vectors[index])
        })
      }
      const queryVector = await embeddings.embedQuery(query)
      return texts.map(text => cosine(queryVector, embeddingCache.get(cacheKey(text))))
    })
    semanticState = 'ready'
    return true
  } catch (e) {
    // 未配置 embedding 模型是最常见的情况，属于正常降级而不是错误
    log.info(`语义重排不可用，按关键词排序：${e.message}`)
    semanticState = 'unavailable'
    return false
  }
}

function cosine(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return 0
  let dot = 0
  let normA = 0
  let normB = 0
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i] * b[i]
    normA += a[i] * a[i]
    normB += b[i] * b[i]
  }
  if (!normA || !normB) return 0
  // 余弦取值 [-1, 1]，映射到 [0, 1] 便于与关键词分数融合
  return (dot / Math.sqrt(normA * normB) + 1) / 2
}

/**
 * 语义层：从内置技能文件读取高风险口径规则，按关键词命中后随口径一起返回。
 * 规则只描述“哪些口径必须先澄清”，不含未经验证的计算公式。
 */
let semanticLayerCache
function semanticLayerSections() {
  if (semanticLayerCache !== undefined) return semanticLayerCache
  semanticLayerCache = []
  try {
    const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
    const file = path.join(projectRoot, 'public', 'skills', 'data-query', 'semantic-layer.md')
    const text = fs.readFileSync(file, 'utf8')
    for (const section of text.split(/^##\s+/m).slice(1)) {
      const lines = section.split(/\r?\n/)
      const title = lines.shift().trim()
      if (!title || title === '通用硬约束') continue
      const kwLine = lines.find(line => /^关键词\s*:/.test(line)) || ''
      const keywords = kwLine.replace(/^关键词\s*:\s*/, '').split(/[,，]/).map(item => item.trim()).filter(Boolean)
      const body = lines.filter(line => line && !/^关键词\s*:/.test(line)).join('\n').trim()
      if (keywords.length && body) semanticLayerCache.push({ title, keywords, body })
    }
  } catch (e) {
    log.warn(`[dataquery] 语义层加载失败：${e.message}`)
    semanticLayerCache = []
  }
  return semanticLayerCache
}

function semanticTermsFor(query, kind) {
  if (kind && kind !== 'metric') return []
  const text = String(query || '').toLowerCase()
  return semanticLayerSections()
    .filter(section => section.keywords.some(keyword => text.includes(keyword.toLowerCase())))
    .map(section => ({
      id: `semantic:${section.title}`,
      kind: 'metric',
      name: `语义层 · ${section.title}`,
      aliases: [],
      definition: section.body,
      notes: '必须先按语义层确认口径；未确认就向用户澄清，禁止自拟阈值或分母。',
      source: 'semantic-layer'
    }))
}

/** 在指定数据源（含全局条目）的范围里按业务说法给口径 / 术语排序 */
export function lookupTerms({ query, datasourceIds = [], kind, topK = 5 } = {}) {
  const targets = enabledDatasources(datasourceIds)
  if (!targets.length) return []
  const allowed = new Set(targets.map(item => item.id))
  const entries = db.listDataqueryTerms({ enabledOnly: true })
    .filter(term => (!kind || term.kind === kind) && (!term.datasourceId || allowed.has(term.datasourceId)))
  const semantic = semanticTermsFor(query, kind)
  return [...semantic, ...rankEntries(entries, query, TERM_FIELDS, { topK }).map(item => item.entry)].slice(0, topK + semantic.length)
}

/** 已验证的 SQL 示例按问题相似度排序 */
export function findExamples({ query, datasourceIds = [], topK = 3 } = {}) {
  const results = []
  for (const item of enabledDatasources(datasourceIds)) {
    const entries = db.listDataqueryExamples({ datasourceId: item.id, verified: true, limit: 500 })
    for (const ranked of rankEntries(entries, query, EXAMPLE_FIELDS, { topK })) results.push(ranked)
  }
  return results.sort((a, b) => b.score - a.score).slice(0, topK).map(item => item.entry)
}

/**
 * 统一检索：候选表（关键词 + 可选语义重排）、指标口径、相似示例，并装配成上下文文本。
 *
 * @param {Object} args
 * @param {string} args.query
 * @param {string[]} [args.datasourceIds] 不传 = 全部启用的数据源
 * @param {number} [args.topK]
 * @param {boolean} [args.semantic] 是否做语义重排（默认 true）
 */
export async function search({ query, datasourceIds = [], topK = 5, semantic: useSemantic = true } = {}) {
  const targets = enabledDatasources(datasourceIds)
  if (!targets.length) return { tables: [], terms: [], examples: [], text: '', reason: 'NO_DATASOURCE' }
  const ids = targets.map(item => item.id)
  const nameOf = Object.fromEntries(targets.map(item => [item.id, item.name]))
  const index = getIndex(ids)
  const terms = lookupTerms({ query, datasourceIds: ids, topK: 3 })
  const examples = findExamples({ query, datasourceIds: ids, topK: 2 })
  let results = searchTables(index, query, { topK: topK + 6 })

  let reranked = false
  if (useSemantic && results.length >= 2 && await semanticReady()) {
    results = await rerankSearchResults(results, query)
    reranked = true
  }
  let chosen = results.slice(0, topK)

  // 问题没有直接命中任何表，却命中了已验证示例：示例本身就是最好的上下文，
  // 把示例用到的表一并带出来，模型可以直接参照示例的写法。
  if (!chosen.length && examples.length) {
    const seen = new Set()
    for (const example of examples) {
      for (const raw of example.tables || []) {
        const dot = String(raw).lastIndexOf('.')
        const match = db.listDataqueryTablesByName(example.datasourceId, dot === -1 ? '' : raw.slice(0, dot), raw.slice(dot + 1))[0]
        if (!match || seen.has(match.table.id)) continue
        seen.add(match.table.id)
        chosen.push({
          table: match.table,
          score: 0,
          strong: false,
          matched: [],
          viaExample: true,
          columns: match.columns.slice(0, 8).map(column => ({ column, score: 0 }))
        })
      }
    }
    chosen = chosen.slice(0, topK)
  }

  if (!chosen.length && !terms.length && !examples.length) {
    return { tables: [], terms: [], examples: [], text: '', reason: 'NO_MATCH' }
  }
  const pack = buildContextPack({ query, results: chosen, terms, examples })
  return {
    semantic: reranked,
    datasourceNames: nameOf,
    tables: chosen.map(item => ({
      tableId: item.table.id,
      datasourceId: item.table.datasourceId,
      datasourceName: nameOf[item.table.datasourceId] || '',
      schemaName: item.table.schemaName,
      tableName: item.table.tableName,
      businessName: item.table.businessName,
      description: item.table.description || item.table.comment,
      kind: item.table.kind,
      rowCount: item.table.rowCount,
      score: Math.round(item.score * 100) / 100,
      strong: item.strong,
      viaExample: !!item.viaExample,
      matched: item.matched,
      columns: item.columns.slice(0, 8).map(column => ({
        name: column.column.columnName,
        businessName: column.column.businessName,
        dataType: column.column.dataType,
        role: column.column.role || column.column.inferredRole
      }))
    })),
    terms,
    examples,
    text: pack.text
  }
}

/**
 * 预注入用的检索：只走关键词（同步内存索引，不等网络），
 * 且只有命中表名 / 业务名 / 同义词这类强字段时才注入，避免无关问题白白占用上下文。
 */
export async function searchForInjection(query, { topK = 3 } = {}) {
  if (!String(query || '').trim()) return ''
  const targets = enabledDatasources([]).filter(item => item.options?.preInject !== false)
  if (!targets.length) return ''
  const ids = targets.map(item => item.id)
  const results = searchTables(getIndex(ids), query, { topK: topK + 4 })
  if (!results.some(item => item.strong)) return ''
  return buildContextPack({
    query,
    results: results.slice(0, topK),
    terms: lookupTerms({ query, datasourceIds: ids, topK: 3 })
  }).text
}

// ========== 查询 ==========

function allowedTableKeys(datasource) {
  const configured = datasource.options?.tableAllowlist || []
  if (configured.length) return configured
  return db.listDataqueryTableKeys(datasource.id).map(key => (key.schema ? `${key.schema}.${key.name}` : key.name))
}

/**
 * 已扫描的表里在多个 schema 下重名的表名（包含被忽略的表）。
 * 这些名字不带 schema 引用时必须拒绝：数据库会按默认 schema 解析，可能落到白名单外的表。
 */
function ambiguousTableNames(datasourceId) {
  const schemasOfName = new Map()
  for (const key of db.listDataqueryTableKeys(datasourceId, { includeIgnored: true })) {
    const name = String(key.name || '').toLowerCase()
    if (!name) continue
    if (!schemasOfName.has(name)) schemasOfName.set(name, new Set())
    schemasOfName.get(name).add(String(key.schema || '').toLowerCase())
  }
  return [...schemasOfName].filter(([, schemas]) => schemas.size > 1).map(([name]) => name)
}

function guardOptions(datasource, driver) {
  return {
    ...driver.guard,
    allowedTables: buildTableAllowlist(allowedTableKeys(datasource), { ambiguousNames: ambiguousTableNames(datasource.id) })
  }
}

/** 对外只暴露 tables 与语句类型，不把内部错误对象原样透出 */
function publicValidation(validation) {
  return { ok: validation.ok, statement: validation.statement, tables: validation.tables.map(table => table.raw) }
}

function recordAttempt({ datasourceId, sql, validation, threadId, requestId, source, approval, status, error, rowCount, truncated, durationMs, context }) {
  const base = context && typeof context === 'object' && !Array.isArray(context) ? context : {}
  return db.createDataqueryQueryLog({
    datasourceId,
    threadId,
    requestId,
    sql: String(sql ?? ''),
    sqlHash: validation?.fingerprint || crypto.createHash('sha256').update(String(sql ?? '').trim()).digest('hex'),
    tables: validation?.tables ? validation.tables.map(table => table.raw) : [],
    status,
    error,
    rowCount,
    truncated,
    durationMs,
    approval,
    source,
    context: {
      ...base,
      question: clipText(base.question || '', 500),
      terms: (Array.isArray(base.terms) ? base.terms : []).slice(0, 12),
      examples: (Array.isArray(base.examples) ? base.examples : []).slice(0, 8),
      warnings: (Array.isArray(base.warnings) ? base.warnings : []).slice(0, 8)
    }
  })
}

/**
 * 结果合理性检查：不判断业务对错，只标出最容易让模型“看似合理地答错”的几种形态。
 * 提示随查询结果一起回给模型，并写入审计上下文，界面可展开查看。
 */
export function inspectResult(result, sql = '') {
  const warnings = []
  const rows = Array.isArray(result?.rows) ? result.rows : []
  const columns = Array.isArray(result?.columns) ? result.columns : []
  const statement = String(sql || '')
  if (!rows.length) {
    warnings.push('返回 0 行：先核对过滤条件、状态取值和时间范围，不要直接断言“没有数据”。')
  } else {
    // 驱动既可能返回对象行（键为列名），也可能返回数组行（顺序与 columns 一致）
    for (const [index, column] of columns.slice(0, 40).entries()) {
      const blank = rows.every(row => {
        const value = Array.isArray(row) ? row[index] : row?.[column]
        return value === null || value === undefined || String(value).trim() === ''
      })
      if (blank) warnings.push(`字段「${column}」全部为空：检查是否使用了错误的字段或关联条件。`)
    }
    if (!/\bgroup\s+by\b/i.test(statement) && rows.length >= 100) {
      warnings.push(`返回 ${rows.length} 行明细且没有聚合：作答前确认用户是否需要逐行数据，必要时改为汇总。`)
    }
  }
  if (result?.truncated) warnings.push('结果已按行数上限截断，不能当作全量数据。')
  return warnings
}

/**
 * 执行只读查询：通道策略 → SQL 护栏 → 驱动执行 → 审计。
 *
 * @param {Object} args
 * @param {string} args.datasourceId
 * @param {string} args.sql
 * @param {number} [args.maxRows]
 * @param {number} [args.timeoutMs]
 * @param {'auto'|'large'|'ui'} [args.channel] auto=免审批通道；large=审批通道；ui=界面控制台
 * @param {string} [args.source] agent / ui
 * @param {string} [args.threadId]
 * @param {string} [args.requestId]
 * @param {Object} [args.traceContext] 本轮命中的口径 / 示例 / 问题，用于审计里的“为什么是这个数”
 * @returns {Promise<{ok: true, columns: string[], rows: Array, truncated: boolean, durationMs: number, tables: string[], warnings: string[], limits: Object}>}
 *   失败时抛出带 code 的 Error（SQL_REJECTED / APPROVAL_REQUIRED / QUERY_TIMEOUT / QUERY_FAILED …）
 */
export async function runQuery({ datasourceId, sql, maxRows, timeoutMs, channel = 'auto', source = 'agent', threadId = null, requestId = null, traceContext = null } = {}) {
  const { datasource, driver } = context(datasourceId)
  const options = datasource.options || {}
  const auto = channel === 'auto'
  const ceiling = auto
    ? {
        maxRows: Math.min(driver.limits.autoMaxRows, options.maxRows || driver.limits.autoMaxRows),
        timeoutMs: Math.min(driver.limits.autoTimeoutMs, options.queryTimeoutMs || driver.limits.autoTimeoutMs)
      }
    : { maxRows: driver.limits.largeMaxRows, timeoutMs: driver.limits.largeTimeoutMs }
  const limits = {
    maxRows: positive(maxRows, ceiling.maxRows, ceiling.maxRows),
    timeoutMs: Math.max(1000, positive(timeoutMs, ceiling.timeoutMs, ceiling.timeoutMs))
  }
  const audit = {
    datasourceId, sql, threadId, requestId,
    source: auto ? source : (channel === 'ui' ? 'ui' : source),
    approval: !auto
  }

  // 1) 通道策略：要求逐条审批的数据源不允许走免审批通道
  if (auto && options.approvalMode !== 'auto') {
    const message = `数据源「${datasource.name}」设置为逐条人工审批，本次查询必须通过 db_query_large 提交`
    recordAttempt({ ...audit, status: 'rejected', error: message })
    throw Object.assign(new Error(message), { code: 'APPROVAL_REQUIRED' })
  }

  // 2) SQL 护栏
  const validation = validateSql(String(sql ?? ''), guardOptions(datasource, driver))
  if (!validation.ok) {
    let message = validation.errors[0].message
    if (validation.errors[0].code === 'TABLE_NOT_ALLOWED' && !allowedTableKeys(datasource).length) {
      message = `数据源「${datasource.name}」还没有可查询的表：请先在「智能问数」页面扫描元数据`
    }
    recordAttempt({ ...audit, validation, status: 'rejected', error: message })
    throw Object.assign(new Error(message), { code: 'SQL_REJECTED', validation: publicValidation(validation) })
  }

  // 3) 执行
  const startedAt = Date.now()
  try {
    const result = await withConnection(datasource, driver, conn => conn.query(String(sql).trim(), limits))
    const durationMs = Date.now() - startedAt
    const warnings = inspectResult({ ...result, sql: String(sql).trim() }, String(sql).trim())
    const successContext = { ...(traceContext || {}), warnings, tables: validation.tables.map(table => table.raw) }
    recordAttempt({ ...audit, validation, status: 'success', rowCount: result.rows.length, truncated: !!result.truncated, durationMs, context: successContext })
    return {
      ok: true,
      columns: result.columns,
      rows: result.rows,
      truncated: !!result.truncated,
      durationMs,
      warnings,
      tables: validation.tables.map(table => table.raw),
      limits
    }
  } catch (e) {
    const durationMs = Date.now() - startedAt
    recordAttempt({ ...audit, validation, status: 'error', error: e.message, durationMs, context: traceContext })
    throw Object.assign(new Error(e.message), { code: e.code || 'QUERY_FAILED', durationMs })
  }
}

/** 校验并获取执行计划。不执行查询本身。 */
export async function explainSql({ datasourceId, sql } = {}) {
  const { datasource, driver } = context(datasourceId)
  const validation = validateSql(String(sql ?? ''), guardOptions(datasource, driver))
  const tableStats = validation.tables.map(table => {
    const match = db.listDataqueryTablesByName(datasourceId, table.schema, table.name)[0]
    return {
      table: table.raw,
      rowCount: match?.table.rowCount ?? null,
      columnCount: match?.table.columnCount ?? null,
      businessName: match?.table.businessName || ''
    }
  })
  if (!validation.ok) {
    return { ok: false, errors: validation.errors, tables: tableStats, validation: publicValidation(validation) }
  }
  if (!driver.supportsExplain) {
    return { ok: true, plan: null, note: `${driver.name} 驱动暂不支持获取执行计划，以上仅为校验结果与表规模`, tables: tableStats, validation: publicValidation(validation) }
  }
  try {
    const { plan } = await withConnection(datasource, driver, conn => conn.explain(String(sql).trim()))
    return { ok: true, plan, tables: tableStats, validation: publicValidation(validation) }
  } catch (e) {
    return { ok: false, errors: [{ code: e.code || 'EXPLAIN_FAILED', message: e.message }], tables: tableStats, validation: publicValidation(validation) }
  }
}

/** 取样例行（脱敏）。需要数据源显式开启 allowSamples。 */
export async function getTableSample({ datasourceId, schemaName = '', tableName = '' }, { rows = 3 } = {}) {
  const { datasource } = context(datasourceId)
  if (!datasource.options?.allowSamples) {
    fail(`数据源「${datasource.name}」未开启样例数据，请在数据源设置里打开 allowSamples`, 'SAMPLES_DISABLED')
  }
  const resolved = resolveTable(datasourceId, { schemaName, tableName })
  if (!resolved.found) fail(resolved.reason, 'TABLE_NOT_FOUND')
  const { table, columns } = resolved.detail
  const limit = Math.max(1, Math.min(10, Number(rows) || 3))
  const result = await withConnection(datasource, requireDriver(datasource.driverId), conn =>
    conn.sampleRows({ schema: table.schemaName, table: table.tableName }, limit))
  // 敏感列 = 扫描时按列名推断 + 人工标记 + 数据源额外配置
  const sensitive = [
    ...columns.filter(column => column.sensitive).map(column => column.columnName),
    ...(datasource.options?.sensitiveColumns || [])
  ]
  const masked = maskSampleRows(result, { sensitiveColumns: sensitive, maskContacts: datasource.options?.maskContacts !== false })
  return { columns: masked.columns, rows: masked.rows, masked: true }
}

/** 把完整结果写成文件（Agent 沙箱），返回沙箱内的绝对路径 */
export function writeResultFile({ columns, rows }, { dir, format = 'csv', prefix = 'dataquery' } = {}) {
  if (!dir || !path.isAbsolute(dir)) fail('导出目录无效')
  fs.mkdirSync(dir, { recursive: true })
  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)
  const file = path.join(dir, `${prefix}-${stamp}-${crypto.randomBytes(3).toString('hex')}.${format === 'json' ? 'json' : 'csv'}`)
  fs.writeFileSync(file, serializeRows(rows, columns, format), 'utf-8')
  return file
}

// ========== 回流：成功查询 → 已验证示例 ==========

/** 从会话里找出这条查询对应的用户提问（查询发出前最后一条用户消息） */
function guessQuestion(log) {
  if (!log.threadId) return ''
  try {
    const messages = db.getMessages(log.threadId)
    const before = messages.filter(message => message.role === 'user' && String(message.createdAt) <= String(log.createdAt))
    const content = String(before[before.length - 1]?.content || '').replace(/\s+/g, ' ').trim()
    return content.slice(0, 300)
  } catch (_e) {
    return ''
  }
}

/** 最近成功、由 Agent 发起、且尚未采纳为示例的查询 */
export function listAdoptableQueries({ datasourceId, limit = 30 } = {}) {
  return db.listDataqueryAdoptableQueries({ datasourceId, limit }).map(row => ({
    ...row,
    question: guessQuestion(row)
  }))
}

/** 采纳一条成功查询为已验证示例（人工确认口径正确后才采纳） */
export function adoptQuery({ logId, question, note } = {}) {
  if (!logId) fail('缺少查询记录 ID')
  const record = db.listDataqueryQueryLogs({ limit: 1000 }).find(row => row.id === logId)
  if (!record) fail('查询记录不存在', 'NOT_FOUND')
  const text = clipText(question, 500) || guessQuestion(record)
  if (!text) fail('请补上这条查询对应的业务问题')
  return saveExample({
    datasourceId: record.datasourceId,
    question: text,
    sql: record.sql,
    source: 'adopted',
    threadId: record.threadId,
    note: clipText(note, 500)
  })
}

export function listQueryLogs(args = {}) {
  return db.listDataqueryQueryLogs(args)
}
