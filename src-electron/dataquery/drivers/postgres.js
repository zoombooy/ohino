/**
 * PostgreSQL 驱动（按需加载 pg）
 * =============================
 * pg 不在项目依赖里（原因同 mysql.js），按需加载：
 *    npm install pg --legacy-peer-deps
 *
 * 只读保证（三层）：
 *   1. 主线程 sqlGuard 的确定性校验（含 dollar-quoted 字符串、pg_ 前缀系统表）；
 *   2. 会话级 default_transaction_read_only = on + 每次查询显式 BEGIN READ ONLY；
 *   3. 限行用游标而不是子查询包装：PostgreSQL 不允许派生表出现重名列，
 *      SELECT u.id, o.id 这类常见写法会被包装层误杀；游标则原样执行用户 SQL，
 *      多取一行判断截断，statement_timeout 在事务内生效。
 *
 * 本驱动未经真实 PostgreSQL 实例验证（verified=false），界面会如实标注。
 */

import { createRequire } from 'node:module'
import { serializeCell, splitTruncated, queryError, isTimeoutError, quoteSchemaTable } from './cell.js'

const require = createRequire(import.meta.url)
const LIMITS = { autoMaxRows: 100, largeMaxRows: 1000, autoTimeoutMs: 15000, largeTimeoutMs: 60000 }
const SYSTEM_SCHEMAS = ['pg_catalog', 'information_schema']
const CURSOR_NAME = 'o_hino_q'
const SYNTAX_SQLSTATES = new Set(['42601', '42P01', '42703', '42P02'])

async function load() {
  try {
    return await import('pg')
  } catch (_e) {
    throw queryError('PostgreSQL 驱动未安装：请在项目目录执行 npm install pg --legacy-peer-deps', 'DRIVER_MISSING')
  }
}

function userSchemas(config) {
  return (Array.isArray(config.schemaWhitelist) ? config.schemaWhitelist : [])
    .map(item => String(item || '').trim())
    .filter(item => item && !SYSTEM_SCHEMAS.includes(item.toLowerCase()))
}

function toError(error, timeoutMs) {
  if (error?.code === 'QUERY_TIMEOUT' || error?.code === 'SYNTAX_ERROR' || error?.code === 'QUERY_FAILED') return error
  if (isTimeoutError(error)) return queryError(`查询超过 ${timeoutMs} 毫秒，已中止`, 'QUERY_TIMEOUT')
  if (SYNTAX_SQLSTATES.has(String(error?.code))) return queryError(`SQL 执行失败：${error.message}`, 'SYNTAX_ERROR')
  return queryError(`PostgreSQL 查询失败：${error.message}`, 'QUERY_FAILED')
}

/** 去掉双引号并转小写：PostgreSQL 未加引号的标识符会被折叠成小写 */
function unquote(name) {
  return String(name || '').trim().replace(/^"|"$/g, '').toLowerCase()
}

/** 把 "a, b" 这样的列名列表拆开，去掉双引号 */
function splitNames(inner) {
  return String(inner || '')
    .split(',')
    .map(part => part.trim().replace(/^"|"$/g, ''))
    .filter(Boolean)
}

/** 解析 pg_get_constraintdef 的输出，取第一组括号里的列名列表 */
function columnsInParens(text) {
  const inner = /\(([^)]*)\)/.exec(String(text || ''))
  return inner ? splitNames(inner[1]) : []
}

export default {
  id: 'postgres',
  name: 'PostgreSQL',
  dialect: 'postgres',
  verified: false,
  packageName: 'pg',
  fields: ['host', 'port', 'database', 'username', 'password', 'schemaWhitelist', 'ssl'],
  supportsExplain: true,
  rowCountsCheap: true,
  guard: {
    systemSchemas: SYSTEM_SCHEMAS,
    // pg_catalog 始终在隐式搜索路径上，不带 schema 也能访问；用户表不允许以 pg_ 开头，按前缀拦不会误伤
    protectedUnqualifiedPrefixes: ['pg_'],
    dollarQuotedStrings: true
  },
  limits: LIMITS,

  async isAvailable() {
    try {
      require.resolve('pg')
      return true
    } catch (_e) {
      return false
    }
  },

  /**
   * @param {Object} deps 可选：注入 pg 模块，供单测用假客户端验证元数据 SQL 与结果映射
   */
  async open(config, credential, { pg: injected } = {}) {
    const { Client } = injected || await load()
    const database = String(config.database || '').trim()
    const client = new Client({
      host: String(config.host || 'localhost').trim(),
      port: Number(config.port) || 5432,
      user: String(credential?.username || ''),
      password: String(credential?.password || ''),
      ...(database ? { database } : {}),
      connectionTimeoutMillis: 10000,
      application_name: 'o-hino-dataquery',
      ssl: config.ssl ? { rejectUnauthorized: false } : undefined
    })
    try {
      await client.connect()
      await client.query('SET default_transaction_read_only = on')
    } catch (e) {
      await client.end().catch(() => {})
      throw queryError(`无法连接 PostgreSQL：${e.message}`, 'CONNECT_FAILED')
    }

    const schemas = userSchemas(config)

    /** 依次注册参数并返回 $n 占位符，避免手工对下标 */
    function params() {
      const values = []
      return {
        add(value) {
          values.push(value)
          return `$${values.length}`
        },
        // 系统库 + schema 白名单是所有元数据查询共用的前置条件
        common() {
          const system = this.add(SYSTEM_SCHEMAS)
          const whitelist = schemas.length ? ` AND n.nspname = ANY(${this.add(schemas)}::text[])` : ''
          return `n.nspname <> ALL(${system}::text[]) AND n.nspname NOT LIKE 'pg\\_toast%'${whitelist}`
        },
        values
      }
    }

    /** 元数据查询统一走数组行模式，结果按下标读取 */
    async function meta(text, values, timeoutMs = LIMITS.largeTimeoutMs) {
      try {
        return (await client.query({ text, values, rowMode: 'array' })).rows
      } catch (e) {
        throw toError(e, timeoutMs)
      }
    }

    return {
      dialect: 'postgres',
      async listTables() {
        const p = params()
        const rows = await meta(
          'SELECT n.nspname, c.relname, c.relkind, c.reltuples::bigint, COALESCE(d.description, \'\') ' +
            'FROM pg_catalog.pg_class c ' +
            'JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace ' +
            'LEFT JOIN pg_catalog.pg_description d ON d.objoid = c.oid AND d.objsubid = 0 ' +
            `WHERE c.relkind IN ('r', 'p', 'v', 'm') AND ${p.common()} ` +
            'ORDER BY n.nspname, c.relname',
          p.values
        )
        return rows.map(row => {
          const estimate = Number(row[3])
          return {
            schema: String(row[0]),
            name: String(row[1]),
            kind: row[2] === 'v' || row[2] === 'm' ? 'view' : 'table',
            // -1 表示从未统计过；reltuples 本身只是估算值
            rowCount: Number.isFinite(estimate) && estimate >= 0 ? Math.round(estimate) : null,
            comment: String(row[4] ?? '')
          }
        })
      },

      async listColumns(table) {
        // 三条查询各自构造参数：共用会让占位符下标错位，PostgreSQL 对未被引用的参数会报类型推断错误
        const scope = () => {
          const p = params()
          return { p, common: p.common(), tableCondition: table ? ` AND c.relname = ${p.add(table)}` : '' }
        }

        const columnsQuery = scope()
        const rows = await meta(
          'SELECT n.nspname, c.relname, a.attname, format_type(a.atttypid, a.atttypmod), NOT a.attnotnull, ' +
            'pg_get_expr(d.adbin, d.adrelid), COALESCE(col_description(a.attrelid, a.attnum), \'\'), a.attnum ' +
            'FROM pg_catalog.pg_attribute a ' +
            'JOIN pg_catalog.pg_class c ON c.oid = a.attrelid ' +
            'JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace ' +
            'LEFT JOIN pg_catalog.pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum ' +
            `WHERE a.attnum > 0 AND NOT a.attisdropped AND c.relkind IN ('r', 'p', 'v', 'm') AND ${columnsQuery.common}${columnsQuery.tableCondition} ` +
            'ORDER BY n.nspname, c.relname, a.attnum',
          columnsQuery.p.values
        )
        const columns = rows.map(row => ({
          schema: String(row[0]),
          table: String(row[1]),
          name: String(row[2]),
          dataType: String(row[3] ?? ''),
          nullable: row[4] === true,
          defaultValue: row[5] === null || row[5] === undefined ? null : String(row[5]),
          comment: String(row[6] ?? ''),
          position: Number(row[7]) || 0,
          isPrimaryKey: false,
          primaryKeyPosition: 0
        }))
        const pkQuery = scope()
        const pkRows = await meta(
          'SELECT n.nspname, c.relname, pg_get_constraintdef(con.oid) ' +
            'FROM pg_catalog.pg_constraint con ' +
            'JOIN pg_catalog.pg_class c ON c.oid = con.conrelid ' +
            'JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace ' +
            `WHERE con.contype = 'p' AND ${pkQuery.common}${pkQuery.tableCondition}`,
          pkQuery.p.values
        )
        // 约束名里的列是原始写法，列名比较要折叠成小写
        const pkColumns = new Map()
        for (const row of pkRows) {
          columnsInParens(row[2]).forEach((name, index) => {
            pkColumns.set(`${row[0]}.${row[1]}.${unquote(name)}`, index + 1)
          })
        }
        for (const column of columns) {
          const position = pkColumns.get(`${column.schema}.${column.table}.${unquote(column.name)}`)
          if (position) {
            column.isPrimaryKey = true
            column.primaryKeyPosition = position
          }
        }
        const fkQuery = scope()
        const fkRows = await meta(
          'SELECT n.nspname, c.relname, con.conname, pg_get_constraintdef(con.oid) ' +
            'FROM pg_catalog.pg_constraint con ' +
            'JOIN pg_catalog.pg_class c ON c.oid = con.conrelid ' +
            'JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace ' +
            `WHERE con.contype = 'f' AND ${fkQuery.common}${fkQuery.tableCondition}`,
          fkQuery.p.values
        )
        const foreignKeys = []
        for (const row of fkRows) {
          // 形如 FOREIGN KEY (a, b) REFERENCES [schema.]other(x, y)；引用表不在搜索路径时才带 schema
          const match = /FOREIGN KEY\s*\(([^)]*)\)\s*REFERENCES\s+(?:(?:"([^"]+)"|(\w+))\.)?(?:"([^"]+)"|(\w+))\s*\(([^)]*)\)/i.exec(String(row[3]))
          if (!match) continue
          foreignKeys.push({
            schema: String(row[0]),
            table: String(row[1]),
            name: String(row[2]),
            columns: splitNames(match[1]),
            refSchema: match[2] ?? match[3] ?? '',
            refTable: match[4] ?? match[5] ?? '',
            refColumns: splitNames(match[6])
          })
        }
        return { columns, foreignKeys }
      },

      async query(sql, { maxRows = LIMITS.autoMaxRows, timeoutMs = LIMITS.autoTimeoutMs } = {}) {
        let columns = []
        let rows = []
        let truncated = false
        try {
          await client.query('BEGIN READ ONLY')
          try {
            await client.query('SET LOCAL statement_timeout = $1', [Math.max(1, Math.round(timeoutMs))])
            await client.query(`DECLARE ${CURSOR_NAME} NO SCROLL CURSOR FOR ${sql}`)
            const result = await client.query({ text: `FETCH FORWARD ${maxRows + 1} FROM ${CURSOR_NAME}`, rowMode: 'array' })
            columns = (result.fields || []).map(field => field.name)
            const split = splitTruncated(result.rows || [], maxRows)
            rows = split.rows.map(row => row.map(serializeCell))
            truncated = split.truncated
          } finally {
            await client.query('ROLLBACK').catch(() => {})
          }
        } catch (e) {
          throw toError(e, timeoutMs)
        }
        return { columns, rows, truncated }
      },

      async explain(sql) {
        try {
          const result = await client.query(`EXPLAIN (FORMAT TEXT) ${sql}`)
          const plan = (result.rows || []).map(row => String(row['QUERY PLAN'] ?? '')).join('\n')
          return { plan: plan || '(空)' }
        } catch (e) {
          throw toError(e, LIMITS.autoTimeoutMs)
        }
      },

      async sampleRows({ schema, table }, limit) {
        try {
          const result = await client.query({
            text: `SELECT * FROM ${quoteSchemaTable(schema, table, 'postgres')} LIMIT ${limit}`,
            rowMode: 'array'
          })
          return {
            columns: (result.fields || []).map(field => field.name),
            rows: (result.rows || []).map(row => row.map(serializeCell)),
            truncated: false
          }
        } catch (e) {
          throw toError(e, LIMITS.autoTimeoutMs)
        }
      },

      async close() {
        await client.end().catch(() => {})
      }
    }
  }
}
