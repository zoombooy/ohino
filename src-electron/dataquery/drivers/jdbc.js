/**
 * JDBC 通用驱动（按需启动 Java 桥子进程）
 * ======================================
 * 面向 GaussDB / Oracle / 达梦 / DB2 等没有专用 npm 驱动的数据库，
 * 复用预编译的 OhinoJdbcBridge（Java 8 目标字节码，运行时只需 JRE）。
 *
 * 与主进程的关系：
 *   - 本驱动只负责进程生命周期与 JSON-RPC 协议；SQL 安全完全依赖主进程 sqlGuard；
 *   - 桥在 open 时执行 connection.setReadOnly(true) 做引擎级只读兜底；
 *   - 密码通过 stdin 的 open 请求传递，绝不出现在 java 进程参数里（同机其他进程看不到）。
 *
 * 方言 guard：按 datasource.options.dialect 选择系统库与受保护对象；
 *   gaussdb 兼容 PostgreSQL 协议，沿用 postgres 语义（pg_catalog 隐式可见要按前缀拦）。
 *
 * 本驱动未经真实实例验证（verified=false）；界面如实标注。
 */

import fs from 'fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { queryError, splitTruncated } from './cell.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const BRIDGE_CLASSES = path.resolve(__dirname, '..', 'jdbc', 'classes')
const BRIDGE_MAIN = 'ohino.jdbc.OhinoJdbcBridge'

const LIMITS = { autoMaxRows: 100, largeMaxRows: 1000, autoTimeoutMs: 15000, largeTimeoutMs: 60000 }

/** 方言 → 护栏参数。gaussdb 走 postgres 语义；其它方言给保守的通用配置 */
const DIALECTS = {
  postgres: {
    systemSchemas: ['pg_catalog', 'information_schema'],
    protectedUnqualifiedPrefixes: ['pg_'],
    dollarQuotedStrings: true,
    explainPrefix: 'EXPLAIN'
  },
  gaussdb: {
    systemSchemas: ['pg_catalog', 'information_schema'],
    protectedUnqualifiedPrefixes: ['pg_'],
    dollarQuotedStrings: true,
    explainPrefix: 'EXPLAIN'
  },
  oracle: {
    systemSchemas: ['sys', 'system', 'information_schema'],
    protectedUnqualifiedPrefixes: [],
    explainPrefix: 'EXPLAIN PLAN FOR'
  },
  generic: {
    systemSchemas: ['information_schema'],
    protectedUnqualifiedPrefixes: [],
    explainPrefix: 'EXPLAIN'
  }
}

/**
 * PostgreSQL 驱动只注册 jdbc:postgresql: 协议；界面给 GaussDB 预填的是 jdbc:gaussdb:，
 * 直接交给 DriverManager 会报 "No suitable driver"。兼容协议后仍走同一套 PG 方言与护栏。
 * 用户显式选了非 PG 驱动类（如华为官方驱动）时原样保留 URL。
 */
export function normalizeJdbcUrl(url, driverClass) {
  const value = String(url || '')
  if (driverClass === 'org.postgresql.Driver' && /^jdbc:gaussdb:/i.test(value)) {
    return value.replace(/^jdbc:gaussdb:/i, 'jdbc:postgresql:')
  }
  return value
}

/** 按 JDBC URL 推断默认驱动类（DBX 式：多数情况用户不必填驱动类） */
export function inferDriverClass(url) {
  const value = String(url || '').toLowerCase()
  if (value.startsWith('jdbc:postgresql:') || value.startsWith('jdbc:gaussdb:')) return 'org.postgresql.Driver'
  if (value.startsWith('jdbc:mysql:') || value.startsWith('jdbc:mariadb:')) return 'com.mysql.cj.jdbc.Driver'
  if (value.startsWith('jdbc:oracle:thin:')) return 'oracle.jdbc.OracleDriver'
  if (value.startsWith('jdbc:dm:')) return 'dm.jdbc.driver.DmDriver'
  if (value.startsWith('jdbc:kingbase')) return 'com.kingbase8.Driver'
  if (value.startsWith('jdbc:opengauss:')) return 'org.opengauss.Driver'
  if (value.startsWith('jdbc:sqlserver:')) return 'com.microsoft.sqlserver.jdbc.SQLServerDriver'
  if (value.startsWith('jdbc:db2:')) return 'com.ibm.db2.jcc.DB2Driver'
  return ''
}

function javaBin() {
  return process.env.JAVA_HOME
    ? path.join(process.env.JAVA_HOME, 'bin', process.platform === 'win32' ? 'java.exe' : 'java')
    : 'java'
}

/** 把已导入的 JAR 拼成 -cp 片段；桥自身 classes 永远排在最前 */
function classpath(jarPaths) {
  const jars = (Array.isArray(jarPaths) ? jarPaths : []).map(p => String(p || '').trim()).filter(Boolean)
  return [BRIDGE_CLASSES, ...jars].join(path.delimiter)
}

export default {
  id: 'jdbc',
  name: 'JDBC 通用连接',
  dialect: 'generic',
  verified: false,
  packageName: null,
  fields: ['jdbcUrl', 'username', 'password', 'jdbcDriverClass', 'jdbcJarId', 'dialect'],
  supportsExplain: true,
  rowCountsCheap: false,
  guard: DIALECTS.generic,
  limits: LIMITS,

  async isAvailable() {
    // Java 不可用时驱动不可用；真正的驱动类/JAR 缺失在 open 时由桥报出
    try {
      const { spawnSync } = await import('node:child_process')
      const result = spawnSync(javaBin(), ['-version'], { encoding: 'utf8', timeout: 5000 })
      return result.status === 0 || !!result.stderr
    } catch (_e) {
      return false
    }
  },

  /**
   * @param {Object} config
   * @param {Object} credential { username, password }
   * @param {Object} [deps] 可注入 { spawn, resolveJar } 供单测；resolveJar(id) 返回本机 jar 路径
   */
  async open(config, credential, deps = {}) {
    const url = String(config.url || '').trim()
    if (!url) throw queryError('请填写完整的 JDBC URL，例如 jdbc:gaussdb://host:port/db', 'BAD_URL')
    const dialect = String(config.dialect || 'postgres')
    const dialectConf = DIALECTS[dialect] || DIALECTS.generic
    const driverClass = String(config.jdbcDriverClass || '').trim() || inferDriverClass(url)
    const jarId = String(config.jdbcJarId || '').trim()

    let jarPath = ''
    if (jarId) {
      const resolveJar = deps.resolveJar
      if (typeof resolveJar !== 'function') throw queryError('驱动 JAR 解析器未初始化', 'JAR_RESOLVER_MISSING')
      jarPath = String(await resolveJar(jarId) || '')
      if (!jarPath || !fs.existsSync(jarPath)) throw queryError(`驱动 JAR 不存在或已删除：${jarId}`, 'JAR_NOT_FOUND')
    }

    const spawn = deps.spawn || ((cmd, args, opts) => {
      // 延迟 import，避免测试环境加载真实 child_process
      return import('node:child_process').then(m => m.spawn(cmd, args, opts))
    })
    const child = await spawn(javaBin(), ['-cp', classpath(jarPath ? [jarPath] : []), BRIDGE_MAIN], {
      stdio: ['pipe', 'pipe', 'pipe']
    })

    let nextId = 0
    const pending = new Map()
    let buffer = ''
    let closed = false

    const failAll = error => {
      for (const item of pending.values()) item.reject(error)
      pending.clear()
    }

    const onData = chunk => {
      buffer += chunk.toString()
      let index
      while ((index = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, index)
        buffer = buffer.slice(index + 1)
        if (!line.trim()) continue
        let response
        try {
          response = JSON.parse(line)
        } catch (_e) {
          continue
        }
        const item = pending.get(String(response.id))
        if (!item) continue
        pending.delete(String(response.id))
        if (response.ok) item.resolve(response.data || {})
        else {
          // Java 桥错误体是平铺的 { code, error, sqlState }；兼容嵌套 { error: { code, message } } 写法
          const code = response.error?.code || response.code || 'BRIDGE_ERROR'
          const message = response.error?.message
            || (typeof response.error === 'string' ? response.error : '')
            || 'JDBC 桥返回错误'
          item.reject(queryError(response.sqlState ? `${message}（SQLState=${response.sqlState}）` : message, code))
        }
      }
    }
    child.stdout?.on('data', onData)
    child.on('error', error => failAll(queryError(`Java 进程启动失败：${error.message}`, 'BRIDGE_SPAWN_FAILED')))
    child.on('exit', (code, signal) => {
      closed = true
      failAll(queryError(`Java 进程已退出（code=${code}, signal=${signal || '-'}）`, 'BRIDGE_EXITED'))
    })
    // stderr 只记录最后几行，避免驱动日志把内存撑爆
    let stderrTail = ''
    child.stderr?.on('data', chunk => {
      stderrTail = (stderrTail + chunk.toString()).slice(-4000)
    })

    function request(op, params = {}, timeoutMs = LIMITS.largeTimeoutMs) {
      if (closed) return Promise.reject(queryError('JDBC 桥已关闭', 'BRIDGE_CLOSED'))
      const id = String(++nextId)
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id)
          reject(queryError(`JDBC 桥请求超时（op=${op}, ${timeoutMs}ms）`, 'BRIDGE_TIMEOUT'))
        }, timeoutMs)
        pending.set(id, {
          resolve: data => { clearTimeout(timer); resolve(data) },
          reject: error => { clearTimeout(timer); reject(error) }
        })
        try {
          child.stdin.write(JSON.stringify({ id, op, ...params }) + '\n', 'utf8')
        } catch (error) {
          clearTimeout(timer)
          pending.delete(id)
          reject(queryError(`写入 JDBC 桥失败：${error.message}`, 'BRIDGE_WRITE_FAILED'))
        }
      })
    }

    // 密码只走 stdin 的 open 请求，不进 java 进程参数
    const candidates = []
    if (driverClass) candidates.push({ driverClass, url: normalizeJdbcUrl(url, driverClass) })
    // 兜底候选：同一产品不同发行版类名不同，让桥依次尝试
    if (driverClass === 'org.postgresql.Driver') {
      candidates.push({ driverClass: 'org.opengauss.Driver', url: normalizeJdbcUrl(url, 'org.opengauss.Driver') })
    }
    const opened = await request('open', {
      candidates,
      user: String(credential?.username || ''),
      password: String(credential?.password || ''),
      includeSchemas: (Array.isArray(config.schemaWhitelist) ? config.schemaWhitelist : []).map(s => String(s)),
      excludeSchemas: dialectConf.systemSchemas,
      properties: config.ssl ? { ssl: 'true', sslmode: 'require' } : {},
      loginTimeoutSec: 15
    }, 30000)

    return {
      dialect,
      describe: opened,

      async listTables({ withRowCounts: _withRowCounts = false } = {}) {
        const data = await request('tables', {}, LIMITS.largeTimeoutMs)
        return (data.tables || []).map(row => ({
          schema: String(row.schema ?? ''),
          name: String(row.name ?? ''),
          kind: row.kind === 'view' ? 'view' : 'table',
          comment: String(row.comment ?? ''),
          // JDBC 标准接口拿不到廉价行数，保持 null 避免逐表 count(*) 拖垮大库
          rowCount: null
        }))
      },

      async listColumns(table) {
        const data = await request('columns', {
          schema: table ? String(table.schema || '') : '',
          table: table ? String(table.name || '') : ''
        }, LIMITS.largeTimeoutMs)
        return {
          columns: (data.columns || []).map(row => ({
            schema: String(row.schema ?? ''),
            table: String(row.table ?? ''),
            name: String(row.name ?? ''),
            dataType: String(row.dataType ?? ''),
            nullable: row.nullable !== false,
            defaultValue: row.defaultValue ?? null,
            comment: String(row.comment ?? ''),
            position: Number(row.position) || 0,
            isPrimaryKey: row.isPrimaryKey === true,
            primaryKeyPosition: Number(row.primaryKeyPosition) || 0
          })),
          foreignKeys: (data.foreignKeys || []).map(row => ({
            schema: String(row.schema ?? ''),
            table: String(row.table ?? ''),
            name: String(row.name ?? ''),
            columns: (row.columns || []).map(String),
            refSchema: String(row.refSchema ?? ''),
            refTable: String(row.refTable ?? ''),
            refColumns: (row.refColumns || []).map(String)
          }))
        }
      },

      async query(sql, { maxRows = LIMITS.autoMaxRows, timeoutMs = LIMITS.autoTimeoutMs } = {}) {
        const data = await request('query', {
          sql: String(sql),
          maxRows: Math.max(1, Number(maxRows) || LIMITS.autoMaxRows),
          timeoutSec: Math.max(1, Math.ceil((Number(timeoutMs) || LIMITS.autoTimeoutMs) / 1000))
        }, Math.max(timeoutMs, LIMITS.autoTimeoutMs) + 5000)
        const rows = (data.rows || []).map(row => Array.isArray(row) ? row.map(cell => cell) : [])
        return { columns: (data.columns || []).map(String), ...splitTruncated(rows, maxRows) }
      },

      async explain(sql) {
        const data = await request('explain', {
          sql: String(sql),
          prefix: dialectConf.explainPrefix,
          timeoutSec: Math.ceil(LIMITS.autoTimeoutMs / 1000)
        }, LIMITS.autoTimeoutMs + 5000)
        return { plan: String(data.plan || '') }
      },

      async sampleRows({ schema = '', table = '' } = {}, limit = 3) {
        const data = await request('sample', {
          schema: String(schema), table: String(table),
          limit: Math.max(1, Math.min(10, Number(limit) || 3)),
          timeoutSec: Math.ceil(LIMITS.autoTimeoutMs / 1000)
        }, LIMITS.autoTimeoutMs + 5000)
        const rows = (data.rows || []).map(row => Array.isArray(row) ? row : [])
        return { columns: (data.columns || []).map(String), rows }
      },

      async close() {
        if (closed) return
        try {
          await request('close', {}, 3000)
        } catch (_e) {
          // 关闭失败无所谓，下面强杀进程
        }
        closed = true
        try { child.stdin.end() } catch (_e) { /* 已关闭 */ }
        try { child.kill() } catch (_e) { /* 已退出 */ }
      }
    }
  }
}
