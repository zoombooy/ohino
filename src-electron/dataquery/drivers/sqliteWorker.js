// SQLite 查询 worker
// ===================
// sql.js 是同步执行的：一条慢查询如果在 Electron 主进程里跑，整个界面都会卡住。
// 所以把数据库放进 worker 线程，超时由主线程 terminate() 兜底。
//
// 只读保证：数据库文件整体读进内存，任何改动都只发生在内存里，从不写回磁盘；
// 连接上再叠加 PRAGMA query_only = ON。
//
// 消息协议（主线程 → worker）：{ id, type, payload }
//   open    {}                              加载 / 校验文件
//   tables  { withRowCounts }               表清单
//   columns { table? }                      列清单，不传 table 表示全部表
//   query   { sql, maxRows, timeoutMs }     执行只读查询（SQL 已在主线程通过护栏校验）
//   explain { sql }                         EXPLAIN QUERY PLAN
// worker → 主线程：{ id, ok: true, data } 或 { id, ok: false, error: { message, code } }
import { parentPort, workerData } from 'node:worker_threads'
import fs from 'node:fs'
import initSqlJs from 'sql.js'
import { quoteIdentifier, serializeCell, splitTruncated } from './cell.js'

let SQL = null
let db = null
let loaded = null // { file, mtimeMs, size }：文件变化后重新加载

const port = parentPort
if (!port) throw new Error('sqliteWorker 必须以 worker 方式启动')

const { file } = workerData || {}

async function ensureSql() {
  if (!SQL) SQL = await initSqlJs()
  return SQL
}

function openReadOnly() {
  if (!file) throw Object.assign(new Error('未指定 SQLite 文件路径'), { code: 'NO_FILE' })
  let stat
  try {
    stat = fs.statSync(file)
  } catch (_e) {
    throw Object.assign(new Error(`SQLite 文件不存在或不可读：${file}`), { code: 'FILE_NOT_FOUND' })
  }
  if (db && loaded && loaded.mtimeMs === stat.mtimeMs && loaded.size === stat.size) return
  if (db) db.close()
  db = new SQL.Database(fs.readFileSync(file))
  db.run('PRAGMA query_only = ON')
  loaded = { file, mtimeMs: stat.mtimeMs, size: stat.size }
}

function all(sql) {
  const stmt = db.prepare(sql)
  const rows = []
  try {
    while (stmt.step()) rows.push(stmt.getAsObject())
  } finally {
    stmt.free()
  }
  return rows
}

function fail(message, code) {
  throw Object.assign(new Error(message), { code })
}

const handlers = {
  async open() {
    return { file }
  },

  async tables({ withRowCounts = false } = {}) {
    const rows = all("SELECT name, type FROM sqlite_master WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%' ORDER BY name")
    return rows.map(row => ({
      schema: 'main',
      name: row.name,
      kind: row.type === 'view' ? 'view' : 'table',
      comment: '',
      rowCount: null
    })).map(table => {
      if (!withRowCounts || table.kind !== 'table') return table
      try {
        const [{ c }] = all(`SELECT COUNT(*) AS c FROM ${quoteIdentifier(table.name, 'sqlite')}`)
        return { ...table, rowCount: Number(c) }
      } catch (_e) {
        return table
      }
    })
  },

  // 返回 { columns, foreignKeys }，与其它驱动的 listColumns 形状一致
  async columns({ table } = {}) {
    const tables = table
      ? [{ schema: 'main', name: table }]
      : await handlers.tables()
    const columns = []
    const foreignKeys = []
    for (const item of tables) {
      const quoted = quoteIdentifier(item.name, 'sqlite')
      let info = []
      try {
        info = all(`PRAGMA table_info(${quoted})`)
      } catch (_e) {
        continue
      }
      info.forEach((col, index) => {
        columns.push({
          schema: 'main',
          table: item.name,
          name: col.name,
          dataType: col.type || '',
          nullable: !col.notnull,
          defaultValue: col.dflt_value ?? null,
          comment: '',
          position: index + 1,
          isPrimaryKey: Number(col.pk) > 0,
          primaryKeyPosition: Number(col.pk) || 0
        })
      })
      // 同一个外键约束的多列共用一个 id
      const fkGroups = new Map()
      for (const fk of all(`PRAGMA foreign_key_list(${quoted})`)) {
        const group = fkGroups.get(fk.id) || { schema: 'main', table: item.name, name: `fk_${item.name}_${fk.id}`, columns: [], refSchema: 'main', refTable: fk.table || '', refColumns: [] }
        group.columns.push(fk.from)
        if (fk.to) group.refColumns.push(fk.to)
        fkGroups.set(fk.id, group)
      }
      foreignKeys.push(...fkGroups.values())
    }
    return { columns, foreignKeys }
  },

  async query({ sql, maxRows, timeoutMs }) {
    const deadline = Date.now() + Math.max(1, timeoutMs)
    let stmt
    try {
      stmt = db.prepare(sql)
    } catch (e) {
      fail(`SQL 语法错误：${e.message}`, 'SYNTAX_ERROR')
    }
    const columns = stmt.getColumnNames()
    const rows = []
    let truncated = false
    try {
      while (stmt.step()) {
        rows.push(stmt.get().map(serializeCell))
        if (rows.length > maxRows) {
          truncated = true
          break
        }
        // 同步循环里只能按行检查；单次聚合本身耗时过长由主线程 terminate 兜底
        if (Date.now() > deadline) fail(`查询超过 ${timeoutMs} 毫秒，已中止`, 'QUERY_TIMEOUT')
      }
    } catch (e) {
      if (e.code === 'QUERY_TIMEOUT') throw e
      fail(`查询执行失败：${e.message}`, 'QUERY_FAILED')
    } finally {
      stmt.free()
    }
    return { columns, ...splitTruncated(rows, maxRows) }
  },

  async explain({ sql }) {
    const rows = all(`EXPLAIN QUERY PLAN ${sql}`)
    const plan = rows.map(row => [row.selectid ?? '', row.order ?? '', row.from ?? '', row.detail ?? ''].join('|')).join('\n')
    return { plan: plan || '(空)' }
  }
}

async function handle(message) {
  const { id, type, payload = {} } = message
  try {
    if (!handlers[type]) throw Object.assign(new Error(`未知的 worker 指令：${type}`), { code: 'UNKNOWN_TYPE' })
    // 每个指令都自己确保库已加载：worker 被超时终止后重新拉起时，主线程不会重发 open
    await ensureSql()
    openReadOnly()
    const data = await handlers[type](payload)
    port.postMessage({ id, ok: true, data })
  } catch (e) {
    port.postMessage({ id, ok: false, error: { message: e?.message || String(e), code: e?.code || 'WORKER_FAILED' } })
  }
}

// sql.js 是同步的，同一数据库上的请求必须串行，否则后面的查询会插到前面的 step 循环中间
let queue = Promise.resolve()
port.on('message', message => {
  queue = queue.then(() => handle(message)).catch(e => {
    try {
      port.postMessage({ id: message?.id, ok: false, error: { message: e?.message || String(e), code: 'WORKER_FAILED' } })
    } catch (_e) { /* 端口已关闭 */ }
  })
})
