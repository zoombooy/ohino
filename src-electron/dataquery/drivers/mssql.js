/**
 * SQL Server 驱动（按需加载 tedious）
 * ==================================
 * tedious 不在项目依赖里（原因同 mysql.js），按需加载：
 *    npm install tedious --legacy-peer-deps
 *
 * 只读保证：
 *   1. 主线程 sqlGuard 的确定性校验 + 受保护系统对象名单；
 *   2. 行数用 OFFSET/FETCH 包装；
 *   3. SQL Server 没有“只读事务”开关，驱动层无法像 MySQL/PostgreSQL 那样在引擎侧拒绝写语句，
 *      因此本驱动的安全性完全依赖 sqlGuard，并且必须搭配只有读权限的数据库账号使用。
 *
 * 查询时限取连接级 requestTimeout（默认 60 秒），无法按单条查询收紧。
 * 不支持执行计划（取估算计划需要单独的批处理会话），db_explain_sql 只返回校验结果。
 *
 * 本驱动未经真实 SQL Server 实例验证（verified=false），界面会如实标注。
 */

import { createRequire } from 'node:module'
import { serializeCell, splitTruncated, wrapWithRowLimit, queryError, isTimeoutError, quoteSchemaTable, groupForeignKeyRows } from './cell.js'

const require = createRequire(import.meta.url)
const LIMITS = { autoMaxRows: 100, largeMaxRows: 1000, autoTimeoutMs: 15000, largeTimeoutMs: 60000 }
const SYSTEM_SCHEMAS = ['sys', 'INFORMATION_SCHEMA', 'guest']

// 不带 schema 就能命中的敏感系统对象（SQL Server 会自动到 sys 架构下解析同名对象）
const PROTECTED_OBJECTS = [
  'sql_logins', 'syslogins', 'sysxlgns', 'sql_modules', 'server_principals', 'linked_logins', 'linked_servers',
  'credentials', 'database_scoped_credentials', 'master_key_passwords', 'symmetric_keys', 'asymmetric_keys',
  'certificates', 'crypt_properties', 'securables', 'dm_cryptographic_provider_keys'
]

async function load() {
  try {
    return await import('tedious')
  } catch (_e) {
    throw queryError('SQL Server 驱动未安装：请在项目目录执行 npm install tedious --legacy-peer-deps', 'DRIVER_MISSING')
  }
}

function userSchemas(config) {
  return (Array.isArray(config.schemaWhitelist) ? config.schemaWhitelist : [])
    .map(item => String(item || '').trim())
    .filter(item => item && !SYSTEM_SCHEMAS.map(x => x.toLowerCase()).includes(item.toLowerCase()))
}

function toError(error, timeoutMs) {
  if (error?.code === 'QUERY_TIMEOUT' || error?.code === 'SYNTAX_ERROR' || error?.code === 'QUERY_FAILED') return error
  if (isTimeoutError(error)) return queryError(`查询超过 ${timeoutMs} 毫秒，已中止`, 'QUERY_TIMEOUT')
  // 102 语法错误， 208 对象名无效， 207 列名无效, 206 参数类型冲突
  if ([102, 207, 208, 206, 2812].includes(Number(error?.number))) {
    return queryError(`SQL 执行失败：${error.message}`, 'SYNTAX_ERROR')
  }
  return queryError(`SQL Server 查询失败：${error.message}`, 'QUERY_FAILED')
}

export default {
  id: 'mssql',
  name: 'SQL Server',
  dialect: 'mssql',
  verified: false,
  packageName: 'tedious',
  fields: ['host', 'port', 'database', 'username', 'password', 'schemaWhitelist', 'ssl'],
  supportsExplain: false,
  rowCountsCheap: true,
  guard: { systemSchemas: ['sys', 'INFORMATION_SCHEMA'], protectedUnqualifiedNames: PROTECTED_OBJECTS },
  limits: LIMITS,

  async isAvailable() {
    try {
      require.resolve('tedious')
      return true
    } catch (_e) {
      return false
    }
  },

  /**
   * @param {Object} deps 可选：注入 tedious 模块，供单测用假连接验证元数据 SQL 与结果映射
   */
  async open(config, credential, { tedious } = {}) {
    const lib = tedious || await load()
    const database = String(config.database || '').trim()
    const encrypt = config.ssl === true
    const connection = new lib.Connection({
      server: String(config.host || 'localhost').trim(),
      authentication: {
        type: 'default',
        options: { userName: String(credential?.username || ''), password: String(credential?.password || '') }
      },
      options: {
        port: Number(config.port) || 1433,
        ...(database ? { database } : {}),
        connectTimeout: 10000,
        requestTimeout: LIMITS.largeTimeoutMs,
        abortTransactionOnError: true,
        useColumnNames: false,
        rowCollectionOnRequestCompletion: false,
        // 内网多为自签证书：只加密不校验证书。新版本 tedious 用 encryption 字段，旧版用顶层布尔值，两套都给
        encrypt,
        trustServerCertificate: true,
        encryption: { encrypt, trustServerCertificate: true }
      }
    })
    await new Promise((resolve, reject) => {
      let settled = false
      connection.on('connect', error => {
        if (settled) return
        settled = true
        if (error) reject(queryError(`无法连接 SQL Server：${error.message}`, 'CONNECT_FAILED'))
        else resolve()
      })
      // 连接建立后的断开由具体请求的错误体现，这里只避免未处理的 error 事件
      connection.on('error', () => {})
      connection.connect()
    })

    const schemas = userSchemas(config)
    const SCHEMA_PARAM = 'o_hino_schema'
    const schemaParams = () => schemas.map((name, index) => ({ name: `${SCHEMA_PARAM}${index}`, value: name }))
    const schemaFilter = column => (schemas.length
      ? ` AND ${column} IN (${schemas.map((_name, index) => `@${SCHEMA_PARAM}${index}`).join(', ')})`
      : '')

    /** 执行一条查询；params 形如 [{ name: 'p0', value: 'dbo' }]，统一按 NVarChar 绑定 */
    function exec(sql, params = [], timeoutMs = LIMITS.largeTimeoutMs) {
      return new Promise((resolve, reject) => {
        const rows = []
        let columns = []
        const request = new lib.Request(sql, error => {
          if (error) reject(toError(error, timeoutMs))
          else resolve({ rows, columns })
        })
        for (const param of params) request.addParameter(param.name, lib.TYPES.NVarChar, param.value)
        request.on('columnMetadata', metadata => { columns = metadata.map(column => column.colName) })
        request.on('row', values => rows.push(values.map(column => serializeCell(column.value))))
        connection.execSql(request)
      })
    }

    const systemList = SYSTEM_SCHEMAS.map(name => `N'${name.replace(/'/g, "''")}'`).join(', ')

    return {
      dialect: 'mssql',
      async listTables() {
        const from = 'FROM sys.objects o JOIN sys.schemas s ON s.schema_id = o.schema_id '
        const tail = `WHERE o.type IN ('U', 'V') AND s.name NOT IN (${systemList})${schemaFilter('s.name')} ORDER BY s.name, o.name`
        const params = schemaParams()
        // 行数来自分区统计，需要 VIEW DATABASE STATE 权限；没有权限时退化为不统计
        try {
          const withStats = await exec(
            'SELECT s.name, o.name, CASE WHEN o.type = \'V\' THEN \'view\' ELSE \'table\' END, p.row_total, COALESCE(CAST(ep.value AS NVARCHAR(4000)), N\'\') ' +
              from +
              'LEFT JOIN (SELECT object_id, SUM(row_count) AS row_total FROM sys.dm_db_partition_stats WHERE index_id IN (0, 1) GROUP BY object_id) p ON p.object_id = o.object_id ' +
              'LEFT JOIN sys.extended_properties ep ON ep.class = 1 AND ep.major_id = o.object_id AND ep.minor_id = 0 AND ep.name = \'MS_Description\' ' +
              tail,
            params
          )
          return withStats.rows.map(row => ({
            schema: String(row[0]), name: String(row[1]), kind: String(row[2]),
            rowCount: Number.isSafeInteger(row[3]) ? row[3] : null,
            comment: String(row[4] ?? '')
          }))
        } catch (error) {
          if (error.code !== 'QUERY_FAILED') throw error
        }
        const withoutStats = await exec(
          'SELECT s.name, o.name, CASE WHEN o.type = \'V\' THEN \'view\' ELSE \'table\' END, NULL, COALESCE(CAST(ep.value AS NVARCHAR(4000)), N\'\') ' +
            from +
            'LEFT JOIN sys.extended_properties ep ON ep.class = 1 AND ep.major_id = o.object_id AND ep.minor_id = 0 AND ep.name = \'MS_Description\' ' +
            tail,
          params
        )
        return withoutStats.rows.map(row => ({
          schema: String(row[0]), name: String(row[1]), kind: String(row[2]), rowCount: null, comment: String(row[4] ?? '')
        }))
      },

      async listColumns(table) {
        const params = [...schemaParams()]
        const tableFilter = table ? ' AND o.name = @o_hino_table' : ''
        if (table) params.push({ name: 'o_hino_table', value: table })
        const { rows } = await exec(
          'SELECT s.name, o.name, c.name, TYPE_NAME(c.user_type_id), c.is_nullable, dc.definition, ' +
            'COALESCE(CAST(ep.value AS NVARCHAR(4000)), N\'\'), c.column_id, CASE WHEN pk.column_id IS NULL THEN 0 ELSE 1 END ' +
            'FROM sys.columns c ' +
            'JOIN sys.objects o ON o.object_id = c.object_id ' +
            'JOIN sys.schemas s ON s.schema_id = o.schema_id ' +
            'LEFT JOIN sys.default_constraints dc ON dc.parent_object_id = c.object_id AND dc.parent_column_id = c.column_id ' +
            'LEFT JOIN sys.extended_properties ep ON ep.class = 1 AND ep.major_id = c.object_id AND ep.minor_id = c.column_id AND ep.name = \'MS_Description\' ' +
            'LEFT JOIN (SELECT ic.object_id, ic.column_id FROM sys.indexes i JOIN sys.index_columns ic ON ic.object_id = i.object_id AND ic.index_id = i.index_id WHERE i.is_primary_key = 1) pk ' +
            'ON pk.object_id = c.object_id AND pk.column_id = c.column_id ' +
            `WHERE o.type IN ('U', 'V') AND s.name NOT IN (${systemList})${schemaFilter('s.name')}${tableFilter} ` +
            'ORDER BY s.name, o.name, c.column_id',
          params
        )
        // 多列主键没有直接的位置信息，按列顺序补上
        const pkSeen = new Map()
        const columns = rows.map(row => {
          const key = `${row[0]}.${row[1]}`
          const isPrimaryKey = Number(row[8]) === 1
          if (isPrimaryKey) pkSeen.set(key, (pkSeen.get(key) || 0) + 1)
          return {
            schema: String(row[0]),
            table: String(row[1]),
            name: String(row[2]),
            dataType: String(row[3] ?? ''),
            nullable: Number(row[4]) === 1,
            defaultValue: row[5] === null || row[5] === undefined ? null : String(row[5]),
            comment: String(row[6] ?? ''),
            position: Number(row[7]) || 0,
            isPrimaryKey,
            primaryKeyPosition: isPrimaryKey ? pkSeen.get(key) : 0
          }
        })
        const { rows: fkRows } = await exec(
          'SELECT OBJECT_SCHEMA_NAME(fk.parent_object_id), OBJECT_NAME(fk.parent_object_id), fk.name, ' +
            'COL_NAME(fkc.parent_object_id, fkc.parent_column_id), OBJECT_SCHEMA_NAME(fk.referenced_object_id), ' +
            'OBJECT_NAME(fk.referenced_object_id), COL_NAME(fkc.referenced_object_id, fkc.referenced_column_id) ' +
            'FROM sys.foreign_keys fk JOIN sys.foreign_key_columns fkc ON fkc.constraint_object_id = fk.object_id ' +
            `WHERE OBJECT_SCHEMA_NAME(fk.parent_object_id) NOT IN (${systemList})${schemaFilter('OBJECT_SCHEMA_NAME(fk.parent_object_id)')} ` +
            'ORDER BY fk.name, fkc.constraint_column_id',
          schemaParams()
        )
        return {
          columns,
          foreignKeys: groupForeignKeyRows(fkRows, { schema: 0, table: 1, name: 2, column: 3, refSchema: 4, refTable: 5, refColumn: 6 })
        }
      },

      async query(sql, { maxRows = LIMITS.autoMaxRows } = {}) {
        const { rows, columns } = await exec(wrapWithRowLimit(sql, 'mssql', maxRows + 1))
        return { columns, ...splitTruncated(rows, maxRows) }
      },

      async explain() {
        throw queryError('SQL Server 驱动暂不支持获取执行计划', 'NOT_SUPPORTED')
      },

      async sampleRows({ schema, table }, limit) {
        const qualified = quoteSchemaTable(schema, table, 'mssql')
        const { rows, columns } = await exec(`SELECT TOP ${limit} * FROM ${qualified}`)
        return { columns, rows, truncated: false }
      },

      async close() {
        await new Promise(resolve => {
          try {
            connection.on('end', resolve)
            connection.close()
          } catch (_e) {
            resolve()
          }
        })
      }
    }
  }
}
