import fs from 'node:fs'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { app } from 'electron'
import { officeSidecarFileName } from './office-files.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const MAX_OUTPUT = 10 * 1024

/** 内置 Office CLI 入口（dev 与打包后路径一致） */
export function officeCliBundle() {
  const root = app.isPackaged
    ? path.join(process.resourcesPath, 'office')
    : path.resolve(__dirname, '..', '..', 'resources', 'office')
  return path.join(root, 'cli', 'ohino-office.cjs')
}

function truncate(output) {
  if (output.length <= MAX_OUTPUT) return output
  return output.slice(0, MAX_OUTPUT) + `\n... (输出已截断，共 ${output.length} 字符)`
}

/** 以 Electron run-as-node 模式运行内置 Office CLI */
export function runOfficeCli(args, { timeoutMs = 120000 } = {}) {
  const bundle = officeCliBundle()
  if (!fs.existsSync(bundle)) return Promise.resolve('错误：Office CLI 未安装（office:build 产物缺失）')
  const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' }
  // CLI bundle 的默认路径不带 Linux 后缀；显式指向当前平台引擎，
  // 避免 Linux 下误用随包的 macOS Mach-O 文件。
  const root = app.isPackaged
    ? path.join(process.resourcesPath, 'office')
    : path.resolve(__dirname, '..', '..', 'resources', 'office')
  const sidecar = path.join(root, 'native', officeSidecarFileName())
  if (fs.existsSync(sidecar)) env.XLSX_SIDECAR_PATH = sidecar
  if (!app.isPackaged) {
    const devBin = path.resolve(__dirname, '..', '..', 'scripts', 'office', 'dev-app-bin.sh')
    if (fs.existsSync(devBin)) env.GENOFFICE_APP_BIN = devBin
  }
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      [bundle, ...args],
      { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024, encoding: 'utf8', env },
      (err, stdout, stderr) => {
        if (err && err.killed) {
          resolve(`错误：CLI 执行超时（${timeoutMs}ms）`)
          return
        }
        const out = stdout || ''
        const errOut = stderr ? `\nstderr:\n${stderr}` : ''
        resolve(truncate(out + errOut) || (err ? `命令失败: ${err.message}` : '命令执行完成（无输出）'))
      }
    )
  })
}
