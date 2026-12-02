/**
 * 驱动公共工具：单元格序列化、结果集行数包装、错误归一化
 * ======================================================
 * 各驱动返回的结果统一成 { columns, rows, truncated }，rows 里只放可 JSON 序列化的值。
 */

/** 把驱动返回的单元格值转成可 JSON 序列化、可直接展示的值 */
export function serializeCell(value) {
  if (value === null || value === undefined) return null
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value === 'boolean') return value
  if (typeof value === 'string') return value
  if (typeof value === 'bigint') return value.toString()
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString()
  if (Buffer.isBuffer(value)) return `[BLOB ${value.length} 字节]`
  if (ArrayBuffer.isView(value)) return `[BLOB ${value.byteLength} 字节]`
  if (typeof value === 'object') {
    try {
      const text = JSON.stringify(value)
      return text === undefined ? String(value) : text
    } catch (_e) {
      return String(value)
    }
  }
  return String(value)
}

export function serializeRows(rows) {
  return rows.map(row => (Array.isArray(row) ? row : Object.values(row || {})).map(serializeCell))
}

/** 超过 maxRows 行的查询：多取一行用于判断截断 */
export function splitTruncated(rows, maxRows) {
  if (rows.length <= maxRows) return { rows, truncated: false }
  return { rows: rows.slice(0, maxRows), truncated: true }
}

/**
 * 把用户 SQL 包成子查询，在引擎层强制限制返回行数。
 * 之所以安全，是因为 sqlGuard 已保证：单条语句、无注释、括号全程平衡且结尾归零，
 * 内层 SQL 无法提前闭合这里的括号。
 */
export function wrapWithRowLimit(sql, dialect, limit) {
  const inner = sql.trim().replace(/;+\s*$/, '')
  if (dialect === 'mssql') {
    // SQL Server 的 OFFSET/FETCH 必须带 ORDER BY；(SELECT NULL) 是不改变顺序的固定写法
    return `SELECT * FROM (${inner}) AS _ohino_q ORDER BY (SELECT NULL) OFFSET 0 ROWS FETCH NEXT ${limit} ROWS ONLY`
  }
  return `SELECT * FROM (${inner}) AS _ohino_q LIMIT ${limit}`
}

/** 统一的查询错误：带 code，便于上层区分超时 / 权限 / 语法错误 */
export function queryError(message, code = 'QUERY_FAILED') {
  const text = String(message || '查询失败').replace(/\s+/g, ' ').trim()
  return Object.assign(new Error(text.slice(0, 500)), { code })
}

export function isTimeoutError(error) {
  if (!error) return false
  if (error.code === 'QUERY_TIMEOUT') return true
  return /timeout|timed out|超时|statement cancelled|Query execution was interrupted|interrupted/i.test(String(error.message || ''))
}

/** 各引擎的标识符引用方式（表名、列名来自数据库本身，不能直接拼进 SQL） */
export function quoteIdentifier(name, dialect) {
  const value = String(name ?? '')
  if (dialect === 'mysql' || dialect === 'clickhouse') return `\`${value.replace(/`/g, '``')}\``
  if (dialect === 'mssql') return `[${value.replace(/]/g, ']]')}]`
  return `"${value.replace(/"/g, '""')}"`
}

export function quoteSchemaTable(schema, table, dialect) {
  return schema ? `${quoteIdentifier(schema, dialect)}.${quoteIdentifier(table, dialect)}` : quoteIdentifier(table, dialect)
}

/**
 * 把“每个外键列一行”的记录按约束合并成一个外键。
 * MySQL 与 SQL Server 的系统视图都是这种逐列形态；indexes 描述各字段在行数组中的下标。
 */
export function groupForeignKeyRows(rows, indexes) {
  const groups = new Map()
  for (const row of rows) {
    const schema = String(row[indexes.schema] ?? '')
    const table = String(row[indexes.table] ?? '')
    const name = String(row[indexes.name] ?? '')
    const key = `${schema}.${table}.${name}`
    const group = groups.get(key) || {
      schema,
      table,
      name,
      columns: [],
      refSchema: String(row[indexes.refSchema] ?? ''),
      refTable: String(row[indexes.refTable] ?? ''),
      refColumns: []
    }
    group.columns.push(String(row[indexes.column] ?? ''))
    if (row[indexes.refColumn] !== null && row[indexes.refColumn] !== undefined) {
      group.refColumns.push(String(row[indexes.refColumn]))
    }
    groups.set(key, group)
  }
  return [...groups.values()]
}
