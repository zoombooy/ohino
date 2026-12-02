/**
 * SQLite 驱动：把查询交给 sqliteWorker.js 执行
 * =============================================
 * 主进程只负责调度：
 *   - 每个数据库文件对应一个常驻 worker，文件变化（mtime / size）时由 worker 自行重载；
 *   - 同一文件上的请求串行排队；
 *   - 超时或异常时终止 worker，队列里的后续请求会在新 worker 上继续。
 *
 * 可测试性：单测用 sql.js 生成临时库文件后直接走这条真实链路。
 */

import { Worker } from 'node:worker_threads'
import { quoteSchemaTable, queryError } from './cell.js'

const LIMITS = { autoMaxRows: 100, largeMaxRows: 5000, autoTimeoutMs: 15000, largeTimeoutMs: 60000 }
// worker 首次启动要加载 WASM 并把整个文件读进内存，给足加载时间；
// 就绪之后只留很小的余量：一条只在最后才出行的慢聚合无法按行检查时限，只能靠这里终止。
const LOADING_GRACE_MS = 30000
const READY_GRACE_MS = 2000

const workers = new Map() // file → worker 入口
const queues = new Map() // file → 该文件上最后一个请求的 Promise

function rejectOthers(entry, exceptId) {
  for (const [id, pending] of entry.pending) {
    if (id === exceptId) pending.reject(queryError('SQLite worker 已关闭，请重试', 'WORKER_CLOSED'))
  }
  for (const id of [...entry.pending.keys()]) {
    if (id !== exceptId) entry.pending.delete(id)
  }
}

function createWorkerEntry(file) {
  const entry = {
    // 不显式传 execArgv：Node 默认只把 worker 允许继承的启动参数传过去，自己拼反而会带入进程级的 V8 参数
    worker: new Worker(new URL('./sqliteWorker.js', import.meta.url), { workerData: { file } }),
    nextId: 1,
    pending: new Map(),
    terminated: false,
    ready: false
  }
  const onDead = message => {
    entry.terminated = true
    if (workers.get(file) === entry) workers.delete(file)
    rejectOthers(entry, null)
  }
  entry.worker.on('message', message => {
    const pending = entry.pending.get(message?.id)
    if (!pending) return
    entry.pending.delete(message.id)
    if (message.ok) pending.resolve(message.data)
    else pending.reject(queryError(message.error?.message || 'SQLite worker 执行失败', message.error?.code))
  })
  entry.worker.on('error', error => onDead(error?.message || 'SQLite worker 异常'))
  entry.worker.on('exit', code => onDead(code === 0 ? 'SQLite worker 已关闭' : `SQLite worker 已退出（code=${code}）`))
  entry.kill = () => {
    entry.terminated = true
    if (workers.get(file) === entry) workers.delete(file)
    entry.worker.terminate().catch(() => {})
  }
  return entry
}

function currentEntry(file) {
  const existing = workers.get(file)
  if (existing && !existing.terminated) return existing
  const created = createWorkerEntry(file)
  workers.set(file, created)
  return created
}

/** 向指定 worker 发一条消息并等待结果；超时则终止该 worker */
function send(entry, type, payload, timeoutMs) {
  return new Promise((resolve, reject) => {
    if (entry.terminated) {
      reject(queryError('SQLite worker 已关闭，请重试', 'WORKER_CLOSED'))
      return
    }
    const id = entry.nextId
    entry.nextId += 1
    const timer = setTimeout(() => {
      // terminate() 可能在返回前就触发 exit 事件：必须先结算自己，否则会被通用的“已关闭”覆盖
      entry.pending.delete(id)
      reject(queryError(`查询超过 ${timeoutMs} 毫秒，已中止`, 'QUERY_TIMEOUT'))
      rejectOthers(entry, null)
      entry.kill()
    }, timeoutMs + (entry.ready ? READY_GRACE_MS : LOADING_GRACE_MS))
    entry.pending.set(id, {
      resolve: value => { clearTimeout(timer); entry.ready = true; resolve(value) },
      reject: error => { clearTimeout(timer); reject(error) }
    })
    entry.worker.postMessage({ id, type, payload })
  })
}

function call(file, type, payload, timeoutMs) {
  const previous = queues.get(file) || Promise.resolve()
  // 前一个请求失败不应连带后面的请求；执行时才取 worker，所以被超时终止后会自动换新的
  const run = previous.catch(() => {}).then(() => send(currentEntry(file), type, payload, timeoutMs))
  queues.set(file, run)
  // 队列只借用这个 Promise 做串行，附一个空的处理分支避免触发 unhandledRejection
  run.catch(() => {})
  return run
}

/** 测试与关闭时使用：终止全部 worker */
export async function closeAllSqliteWorkers() {
  const entries = [...workers.values()]
  workers.clear()
  queues.clear()
  for (const entry of entries) entry.kill()
}

function requireFile(config) {
  const file = String(config?.file || config?.database || '').trim()
  if (!file) throw queryError('未指定 SQLite 文件路径', 'NO_FILE')
  return file
}

export default {
  id: 'sqlite',
  name: 'SQLite 数据库文件',
  dialect: 'sqlite',
  verified: true,
  packageName: null,
  fields: ['file'],
  supportsExplain: true,
  rowCountsCheap: true,
  // SQLite 没有系统 schema 限定名；sqlite_* 内部表只有结构信息，不拦
  guard: { systemSchemas: ['information_schema'] },
  limits: LIMITS,

  async isAvailable() {
    return true
  },

  async open(config) {
    const file = requireFile(config)
    await call(file, 'open', {}, 0)
    return {
      dialect: 'sqlite',
      listTables: ({ withRowCounts = false } = {}) => call(file, 'tables', { withRowCounts }, LIMITS.largeTimeoutMs),
      listColumns: table => call(file, 'columns', table ? { table } : {}, LIMITS.largeTimeoutMs),
      query: (sql, { maxRows, timeoutMs = LIMITS.autoTimeoutMs }) => call(file, 'query', { sql, maxRows, timeoutMs }, timeoutMs),
      explain: sql => call(file, 'explain', { sql }, LIMITS.autoTimeoutMs),
      sampleRows: ({ table }, limit) => {
        const quoted = quoteSchemaTable('main', table, 'sqlite')
        return call(file, 'query', { sql: `SELECT * FROM ${quoted} LIMIT ${limit}`, maxRows: limit, timeoutMs: LIMITS.autoTimeoutMs }, LIMITS.autoTimeoutMs)
      },
      close: async () => {
        // 连接常驻复用；只在应用退出或测试清理时统一终止
      }
    }
  }
}
