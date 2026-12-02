/**
 * MySQL / MariaDB 驱动（按需加载 mysql2）
 * =======================================
 * mysql2 不在项目依赖里：项目 CI 用 npm ci，package.json 与 lockfile 必须保持同步，
 * 所以这里按需加载，未安装时给出明确的安装提示，而不是悄悄改依赖清单。
 *    npm install mysql2 --legacy-peer-deps
 *
 * 只读保证（三层）：
 *   1. 主线程 sqlGuard 的确定性校验；
 *   2. 会话级 SET SESSION TRANSACTION READ ONLY：之后任何事务里的写语句都会被引擎拒绝；
 *   3. 行数用子查询包装、时限用 MAX_EXECUTION_TIME，均在引擎侧生效。
 *
 * 本驱动未经真实 MySQL 实例验证（verified=false），界面会如实标注。
 */

import { createRequire } from 'node:module'
import { serializeRows, splitTruncated, wrapWithRowLimit, queryError, isTimeoutError, quoteSchemaTable, groupForeignKeyRows } from './cell.js'

const require = createRequire(import.meta.url)
const LIMITS = { autoMaxRows: 100, largeMaxRows: 1000, autoTimeoutMs: 15000, largeTimeoutMs: 60000 }
const SYSTEM_SCHEMAS = ['information_schema', 'mysql', 'performance_schema', 'sys']

async function load() {
  try {
    return await import('mysql2/promise')
  } catch (_e) {
    throw queryError('MySQL 驱动未安装：请在项目目录执行 npm install mysql2 --legacy-peer-deps', 'DRIVER_MISSING')
  }
}

/** 白名单里的系统库即使填了也剔除；未配置则不限制（由系统库排除条件兜底） */
function userSchemas(config) {
  return (Array.isArray(config.schemaWhitelist) ? config.schemaWhitelist : [])
    .map(item => String(item || '').trim())
    .filter(item => item && !SYSTEM_SCHEMAS.includes(item.toLowerCase()))
}

export default {
  id: 'mysql',
  name: 'MySQL / MariaDB',
  dialect: 'mysql',
  verified: false,
  packageName: 'mysql2/promise',
  fields: ['host', 'port', 'database', 'username', 'password', 'schemaWhitelist', 'ssl'],
  supportsExplain: true,
  rowCountsCheap: true,
  guard: { systemSchemas: SYSTEM_SCHEMAS },
  limits: LIMITS,

  async isAvailable() {
    try {
      require.resolve('mysql2/promise')
      return true
    } catch (_e) {
      return false
    }
  },

  /**
   * @param {Object} deps 可选：注入 mysql2 模块，供单测用假客户端验证元数据 SQL 与结果映射
   */
  async open(config, credential, { mysql: injected } = {}) {
    const mysql = injected || await load()
    const database = String(config.database || '').trim()
    let connection
    try {
      connection = await mysql.createConnection({
        host: String(config.host || 'localhost').trim(),
        port: Number(config.port) || 3306,
        user: String(credential?.username || ''),
        password: String(credential?.password || ''),
        ...(database ? { database } : {}),
        connectTimeout: 10000,
        // 日期保持字符串、大整数保持字符串：不经 JS Number 转一手，避免精度与时区问题
        dateStrings: true,
        supportBigNumbers: true,
        bigNumberStrings: true,
        multipleStatements: false,
        ssl: config.ssl ? { rejectUnauthorized: false } : undefined
      })
    } catch (e) {
      throw queryError(`无法连接 MySQL：${e.message}`, 'CONNECT_FAILED')
    }

    try {
      await connection.query('SET SESSION TRANSACTION READ ONLY')
    } catch (e) {
      await connection.end().catch(() => {})
      throw queryError(`MySQL 会话设置为只读失败：${e.message}`, 'CONNECT_FAILED')
    }

    const schemas = userSchemas(config)
    const schemaFilter = column => (schemas.length ? ` AND ${column} IN (?)` : '')
    const schemaParams = () => (schemas.length ? [schemas] : [])

    /** 统一的查询出口：把驱动错误归一化成带 code 的 Error */
    async function run(sql, params = [], { timeoutMs = LIMITS.autoTimeoutMs, rowsAsArray = true } = {}) {
      try {
        const [rows, fields] = await connection.query({
          sql,
          values: params,
          rowsAsArray,
          timeout: timeoutMs
        })
        return { rows: rows || [], columns: (fields || []).map(field => field.name) }
      } catch (e) {
        if (isTimeoutError(e)) throw queryError(`查询超过 ${timeoutMs} 毫秒，已中止`, 'QUERY_TIMEOUT')
        if (/ER_NO_SUCH_TABLE|ER_BAD_FIELD_ERROR|ER_PARSE_ERROR|ER_SYNTAX_ERROR|1064|1146|1054/.test(`${e.code} ${e.errno} ${e.message}`)) {
          throw queryError(`SQL 执行失败：${e.message}`, 'SYNTAX_ERROR')
        }
        throw queryError(`MySQL 查询失败：${e.message}`, 'QUERY_FAILED')
      }
    }

    return {
      dialect: 'mysql',
      async listTables() {
        const { rows } = await run(
          'SELECT TABLE_SCHEMA, TABLE_NAME, TABLE_TYPE, TABLE_ROWS, TABLE_COMMENT ' +
            'FROM information_schema.TABLES ' +
            `WHERE TABLE_SCHEMA NOT IN (${SYSTEM_SCHEMAS.map(() => '?').join(', ')}) AND TABLE_TYPE IN ('BASE TABLE', 'VIEW')` +
            schemaFilter('TABLE_SCHEMA') +
            ' ORDER BY TABLE_SCHEMA, TABLE_NAME',
          [...SYSTEM_SCHEMAS, ...schemaParams()],
          { timeoutMs: LIMITS.largeTimeoutMs }
        )
        return rows.map(row => ({
          schema: String(row[0] ?? ''),
          name: String(row[1] ?? ''),
          kind: row[2] === 'VIEW' ? 'view' : 'table',
          // 视图没有 TABLE_ROWS（null），不能被 Number(null) 变成 0
          rowCount: row[3] === null || row[3] === undefined ? null : (Number.isFinite(Number(row[3])) ? Number(row[3]) : null),
          comment: row[4] === null ? '' : String(row[4])
        }))
      },

      async listColumns(table) {
        const { rows } = await run(
          'SELECT TABLE_SCHEMA, TABLE_NAME, COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, COLUMN_DEFAULT, COLUMN_KEY, COLUMN_COMMENT, ORDINAL_POSITION ' +
            'FROM information_schema.COLUMNS ' +
            `WHERE TABLE_SCHEMA NOT IN (${SYSTEM_SCHEMAS.map(() => '?').join(', ')})` +
            schemaFilter('TABLE_SCHEMA') + (table ? ' AND TABLE_NAME = ?' : '') +
            ' ORDER BY TABLE_SCHEMA, TABLE_NAME, ORDINAL_POSITION',
          [...SYSTEM_SCHEMAS, ...schemaParams(), ...(table ? [table] : [])],
          { timeoutMs: LIMITS.largeTimeoutMs }
        )
        // 多列主键：COLUMN_KEY 只有 PRI 标记，按出现顺序补位置
        const pkSeen = new Map()
        const columns = rows.map(row => {
          const key = `${row[0]}.${row[1]}`
          const isPrimaryKey = row[6] === 'PRI'
          if (isPrimaryKey) pkSeen.set(key, (pkSeen.get(key) || 0) + 1)
          return {
            schema: String(row[0] ?? ''),
            table: String(row[1] ?? ''),
            name: String(row[2] ?? ''),
            dataType: String(row[3] ?? ''),
            nullable: row[4] === 'YES',
            defaultValue: row[5] === null || row[5] === undefined ? null : String(row[5]),
            comment: row[7] === null ? '' : String(row[7]),
            position: Number(row[8]) || 0,
            isPrimaryKey,
            primaryKeyPosition: isPrimaryKey ? pkSeen.get(key) : 0
          }
        })
        const notInSchemas = column => `${column} NOT IN (${SYSTEM_SCHEMAS.map(() => '?').join(', ')})`
        const { rows: fkRows } = await run(
          [
            'SELECT kcu.TABLE_SCHEMA, kcu.TABLE_NAME, kcu.CONSTRAINT_NAME, kcu.COLUMN_NAME,',
            'kcu.REFERENCED_TABLE_SCHEMA, kcu.REFERENCED_TABLE_NAME, kcu.REFERENCED_COLUMN_NAME',
            'FROM information_schema.KEY_COLUMN_USAGE kcu',
            `WHERE kcu.REFERENCED_TABLE_NAME IS NOT NULL AND ${notInSchemas('kcu.TABLE_SCHEMA')}${schemaFilter('kcu.TABLE_SCHEMA')}`,
            'ORDER BY kcu.TABLE_SCHEMA, kcu.TABLE_NAME, kcu.CONSTRAINT_NAME, kcu.ORDINAL_POSITION'
          ].join(' '),
          [...SYSTEM_SCHEMAS, ...schemaParams()],
          { timeoutMs: LIMITS.largeTimeoutMs }
        )
        return {
          columns,
          foreignKeys: groupForeignKeyRows(fkRows, { schema: 0, table: 1, name: 2, column: 3, refSchema: 4, refTable: 5, refColumn: 6 })
        }
      },

      async query(sql, { maxRows = LIMITS.autoMaxRows, timeoutMs = LIMITS.autoTimeoutMs } = {}) {
        // MySQL 5.7.8+ 的服务端时限；MariaDB 没有这个变量，设置失败时退回客户端超时（会发送 KILL QUERY）
        await run(`SET SESSION MAX_EXECUTION_TIME = ${Math.max(1, Math.round(timeoutMs))}`, [], { timeoutMs: 5000 }).catch(() => null)
        const { rows, columns } = await run(wrapWithRowLimit(sql, 'mysql', maxRows + 1), [], { timeoutMs })
        return { columns, ...splitTruncated(serializeRows(rows), maxRows) }
      },

      async explain(sql) {
        const { rows } = await run(`EXPLAIN ${sql}`, [], { timeoutMs: LIMITS.autoTimeoutMs, rowsAsArray: false })
        const plan = (rows || []).map(row =>
          [row.id, row.select_type, row.table, row.type, row.key, row.rows, row.Extra].map(v => (v === null || v === undefined ? '' : String(v))).join(' | ')
        ).join('\n')
        return { plan: plan || '(空)' }
      },

      async sampleRows({ schema, table }, limit) {
        const { rows, columns } = await run(
          `SELECT * FROM ${quoteSchemaTable(schema, table, 'mysql')} LIMIT ${limit}`,
          [],
          { timeoutMs: LIMITS.autoTimeoutMs }
        )
        return { columns, rows: serializeRows(rows), truncated: false }
      },

      async close() {
        await connection.end().catch(() => {})
      }
    }
  }
}
