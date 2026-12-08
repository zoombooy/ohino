/**
 * ohino IAM 服务启动入口
 * 用法：
 *   node server/index.js --port 8787 --db ./app-data/iam.db
 *   node server/index.js --db :memory:        # 测试用
 */

import path from 'node:path'
import { fileURLToPath } from 'node:url'
import fs from 'node:fs'
import { createIam } from './iam.js'
import { createIamServer } from './http.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const rootDir = path.resolve(__dirname, '..')

function arg(name, fallback) {
  const flag = `--${name}`
  const index = process.argv.indexOf(flag)
  return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback
}

const port = Number(arg('port', process.env.OHINO_IAM_PORT || '8787'))
let dbPath = arg('db', process.env.OHINO_IAM_DB || path.join(rootDir, 'app-data', 'iam.db'))
if (dbPath !== ':memory:' && !path.isAbsolute(dbPath)) dbPath = path.resolve(rootDir, dbPath)
if (dbPath !== ':memory:') fs.mkdirSync(path.dirname(dbPath), { recursive: true })

const iam = createIam({ dbPath })
const server = createIamServer(iam)

server.listen(port, '127.0.0.1', () => {
  console.log(`[IAM] ohino identity service listening on http://127.0.0.1:${port}`)
  console.log(`[IAM] database: ${dbPath}`)
  console.log(`[IAM] initialized: ${iam.isInitialized()}`)
})

function shutdown() {
  server.close(() => {
    iam.close()
    process.exit(0)
  })
}
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
