/**
 * ClickHouse 驱动（HTTP 接口）
 * ============================
 * 直接用内置 fetch 调 ClickHouse HTTP 接口，不需要额外依赖。
 *
 * 只读保证（三层）：
 *   1. 主线程 sqlGuard 的确定性校验；
 *   2. 请求参数 readonly=2：服务端拒绝一切写查询，同时允许调整本次查询的设置项；
 *   3. max_execution_time + max_result_rows：引擎侧限时限量。
 *
 * fetch 可注入，单测用假的 fetch 验证请求形态与结果归一化。
 */

import { serializeRows, splitTruncated, queryError, isTimeoutError, quoteIdentifier } from './cell.js'

const LIMITS = { autoMaxRows: 100, largeMaxRows: 1000, autoTimeoutMs: 15000, largeTimeoutMs: 60000 }
// 查询时限由服务端 max_execution_time 负责；客户端再留一点余量用于连接与传输，
// 超过就直接中断请求，避免服务端时限失效时请求悬挂。
const CLIENT_GRACE_MS = 3000
const SYSTEM_DATABASES = ['system', 'INFORMATION_SCHEMA', 'information_schema']

// 能访问外部资源或跨表读取的表函数：既可能外泄数据，也会绕过表元数据范围
const DENIED_TABLE_FUNCTIONS = [
  'url', 'file', 's3', 's3queue', 'hdfs', 'azureblobstorage', 'azure_blob_storage', 'gcs',
  'jdbc', 'odbc', 'mysql', 'postgresql', 'mongodb', 'redis', 'kafka', 'rabbitmq',
  'deltalake', 'iceberg', 'hudi', 'remote', 'remotesecure', 'cluster',
  'merge', 'generaterandom', 'numbers', 'numbers_mt', 'executable', 'executablepool', 'input'
]

function literal(value) {
  return `'${String(value).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`
}

function normalizeUrl(url) {
  const trimmed = String(url || '').trim().replace(/\/+$/, '')
  if (!/^https?:\/\//i.test(trimmed)) throw queryError('ClickHouse 地址必须以 http:// 或 https:// 开头', 'BAD_CONFIG')
  return trimmed
}

function safeDatabases(config) {
  const list = (Array.isArray(config.schemaWhitelist) ? config.schemaWhitelist : [])
    .map(item => String(item || '').trim())
    .filter(item => item && !SYSTEM_DATABASES.map(x => x.toLowerCase()).includes(item.toLowerCase()))
  if (list.length) return list
  // 未配置白名单时只看默认库，避免在大集群上把所有库都扫一遍
  const database = String(config.database || '').trim()
  return database ? [database] : []
}

/** 元数据里的数值（行数、位置）：超出安全整数范围的按未知处理，不能带着精度丢失往下传 */
function toNumber(value) {
  if (value === null || value === undefined || value === '') return null
  if (typeof value === 'string' && /^-?\d+$/.test(value.trim())) {
    const big = BigInt(value.trim())
    const safe = BigInt(Number.MAX_SAFE_INTEGER)
    return big <= safe && big >= -safe ? Number(big) : null
  }
  const num = Number(value)
  if (!Number.isFinite(num)) return null
  if (Number.isInteger(num) && !Number.isSafeInteger(num)) return null
  return num
}

/** ClickHouse 列默认值：default_kind 为空表示没有默认值，其余原样拼成 “DEFAULT expr” 形式 */
function defaultValueText(kind, expression) {
  const text = String(kind || '').trim()
  if (!text || text === 'EPHEMERAL') return null
  return `${text} ${expression ?? ''}`.trim()
}

/** 主键 / 排序键是表级表达式（如 "a, intHash32(b)"），只标出其中直接以列名出现的部分 */
function bareKeyColumns(expression) {
  return new Set(
    String(expression || '')
      .split(',')
      .map(part => part.trim())
      .filter(part => /^[A-Za-z_][A-Za-z0-9_]*$/.test(part))
  )
}

export default {
  id: 'clickhouse',
  name: 'ClickHouse（HTTP 接口）',
  dialect: 'clickhouse',
  verified: true,
  packageName: null,
  fields: ['url', 'database', 'username', 'password', 'schemaWhitelist'],
  supportsExplain: true,
  rowCountsCheap: true,
  guard: { systemSchemas: SYSTEM_DATABASES, deniedTableFunctions: DENIED_TABLE_FUNCTIONS },
  limits: LIMITS,

  async isAvailable() {
    return true
  },

  async open(config, credential, { fetchImpl } = {}) {
    const baseUrl = normalizeUrl(config.url)
    const database = String(config.database || '').trim()
    const username = String(credential?.username || 'default')
    const password = String(credential?.password || '')
    const databases = safeDatabases(config)
    const fetchFn = fetchImpl || globalThis.fetch
    if (typeof fetchFn !== 'function') throw queryError('当前环境没有可用的 fetch', 'NO_FETCH')

    /** POST 一条 SQL；params 是 URL 查询参数（设置项），不会进入 SQL 文本 */
    async function run(sql, params = {}, { timeoutMs = LIMITS.autoTimeoutMs } = {}) {
      const search = new URLSearchParams({
        default_format: 'JSONCompact',
        readonly: '2',
        wait_end_of_query: '1',
        max_execution_time: String(Math.max(1, Math.ceil(timeoutMs / 1000))),
        connect_timeout: '10',
        receive_timeout: String(Math.max(1, Math.ceil(timeoutMs / 1000) + 5)),
        ...params
      })
      if (database) search.set('database', database)
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), timeoutMs + CLIENT_GRACE_MS)
      let response
      try {
        response = await fetchFn(`${baseUrl}/?${search.toString()}`, {
          method: 'POST',
          headers: {
            'X-ClickHouse-User': username,
            'X-ClickHouse-Key': password,
            'X-ClickHouse-Format-Row-Progress': '0'
          },
          body: sql,
          signal: controller.signal
        })
      } catch (e) {
        if (isTimeoutError(e) || e?.name === 'AbortError') {
          throw queryError(`ClickHouse 请求超过 ${timeoutMs} 毫秒`, 'QUERY_TIMEOUT')
        }
        throw queryError(`无法连接 ClickHouse：${e?.message || e}`, 'CONNECT_FAILED')
      } finally {
        clearTimeout(timer)
      }
      if (!response.ok) {
        const text = await response.text().catch(() => '')
        throw queryError(`ClickHouse 返回 ${response.status}：${text.slice(0, 300)}`, 'QUERY_FAILED')
      }
      const payload = await response.json()
      return {
        columns: (payload.meta || []).map(column => column.name),
        rows: payload.data || [],
        overflowed: response.headers?.get?.('x-clickhouse-overflowed') === '1'
      }
    }

    const databaseFilter = databases.length ? ` AND database IN (${databases.map(literal).join(', ')})` : ''
    const tableFilterFor = table => (table ? ` AND name = ${literal(table)}` : '')

    return {
      dialect: 'clickhouse',
      async listTables() {
        const result = await run(
          'SELECT database, name, engine, total_rows, comment, sorting_key ' +
          `FROM system.tables WHERE database NOT IN (${SYSTEM_DATABASES.map(literal).join(', ')})${databaseFilter} ` +
          'ORDER BY database, name',
          {},
          { timeoutMs: LIMITS.largeTimeoutMs }
        )
        return result.rows.map(row => ({
          schema: String(row[0] ?? ''),
          name: String(row[1] ?? ''),
          kind: 'table',
          engine: String(row[2] ?? ''),
          rowCount: toNumber(row[3]),
          comment: row[4] === null ? '' : String(row[4]),
          primaryKeyText: row[5] === null ? '' : String(row[5])
        }))
      },

      // 返回 { columns, foreignKeys }，与其它驱动的 listColumns 形状一致；ClickHouse 没有外键
      async listColumns(table) {
        const result = await run(
          'SELECT database, `table`, name, type, position, default_kind, default_expression, comment ' +
          `FROM system.columns WHERE 1 = 1${databaseFilter}${table ? ` AND \`table\` = ${literal(table)}` : ''} ` +
          'ORDER BY database, `table`, position',
          {},
          { timeoutMs: LIMITS.largeTimeoutMs }
        )
        const columns = result.rows.map(row => ({
          schema: String(row[0] ?? ''),
          table: String(row[1] ?? ''),
          name: String(row[2] ?? ''),
          dataType: String(row[3] ?? ''),
          nullable: /\bNullable\(/.test(String(row[3] ?? '')),
          defaultValue: defaultValueText(row[5], row[6]),
          comment: row[7] === null ? '' : String(row[7]),
          position: toNumber(row[4]) || 0,
          isPrimaryKey: false,
          primaryKeyPosition: 0
        }))
        // ClickHouse 的主键 / 排序键是表级表达式，这里只标出其中直接以列名出现的部分
        const keys = await run(
          'SELECT database, name, sorting_key ' +
            `FROM system.tables WHERE 1 = 1${databaseFilter}${tableFilterFor(table)}`,
          {},
          { timeoutMs: LIMITS.largeTimeoutMs }
        )
        const keyColumns = new Map()
        for (const row of keys.rows) {
          for (const name of bareKeyColumns(row[2])) {
            keyColumns.set(`${String(row[0])}.${String(row[1])}.${name}`, keyColumns.size + 1)
          }
        }
        for (const column of columns) {
          const position = keyColumns.get(`${column.schema}.${column.table}.${column.name}`)
          if (position) {
            column.isPrimaryKey = true
            column.primaryKeyPosition = position
          }
        }
        return { columns, foreignKeys: [] }
      },

      async query(sql, { maxRows = LIMITS.autoMaxRows, timeoutMs = LIMITS.autoTimeoutMs } = {}) {
        const result = await run(sql, {
          max_result_rows: String(maxRows + 1),
          result_overflow_mode: 'break'
        }, { timeoutMs })
        const split = splitTruncated(serializeRows(result.rows), maxRows)
        return { columns: result.columns, ...split, truncated: split.truncated || result.overflowed }
      },

      async explain(sql) {
        const result = await run(`EXPLAIN ${sql}`, {}, { timeoutMs: LIMITS.autoTimeoutMs })
        const plan = result.rows.map(row => row.map(cell => String(cell ?? '')).join(' | ')).join('\n')
        return { plan: plan || '(空)' }
      },

      async sampleRows({ schema, table }, limit) {
        const qualified = schema ? `${quoteIdentifier(schema, 'clickhouse')}.${quoteIdentifier(table, 'clickhouse')}` : quoteIdentifier(table, 'clickhouse')
        const result = await run(`SELECT * FROM ${qualified} LIMIT ${limit}`, {
          max_result_rows: String(limit)
        }, { timeoutMs: LIMITS.autoTimeoutMs })
        return { columns: result.columns, rows: serializeRows(result.rows), truncated: false }
      },

      async close() {}
    }
  }
}

export { safeDatabases, normalizeUrl, bareKeyColumns }
