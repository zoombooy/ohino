// Cross-platform Electron launcher.
//
// Some IDE/agent shells export ELECTRON_RUN_AS_NODE=1 globally. When that
// variable leaks into Electron, `electron .` behaves like plain Node and
// BrowserWindow is unavailable. The old workaround was bash-only
// (`env -u ELECTRON_RUN_AS_NODE electron .`), which does not work on Windows.
// This launcher removes the variable from the child environment on every
// platform and forwards signals/exit codes so npm scripts behave normally.
import { spawn } from 'node:child_process'
import electron from 'electron'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
if (args.length === 0) args.push('.')

// 开发模式下主窗口固定加载 http://localhost:5173。此前 npm start / 直接调用本脚本
// 只拉起 Electron，不带 Vite，页面就会因 ERR_CONNECTION_REFUSED 变成空白。
// 这里在启动客户端前探测端口，必要时自动拉起 Vite，退出时一并回收。
const DEV_URL = 'http://localhost:5173/'
const isClientLaunch = args[0] === '.' || args[0] === projectRoot
let devServer = null

async function serverResponds() {
  try {
    const response = await fetch(DEV_URL, { signal: AbortSignal.timeout(1000) })
    return response.ok
  } catch {
    return false
  }
}

async function ensureDevServer() {
  if (!isClientLaunch || await serverResponds()) return

  const viteEntry = resolve(projectRoot, 'node_modules/vite/bin/vite.js')
  devServer = spawn(process.execPath, [viteEntry, '--port', '5173', '--strictPort'], {
    cwd: projectRoot,
    stdio: 'inherit',
  })

  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    if (devServer.exitCode !== null) {
      throw new Error('Vite 开发服务启动失败，请检查 5173 端口是否被占用')
    }
    if (await serverResponds()) return
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 250))
  }
  throw new Error('等待 Vite 开发服务超时（30 秒）')
}

function stopDevServer() {
  if (devServer && devServer.exitCode === null && !devServer.killed) devServer.kill()
}

async function main() {
  try {
    await ensureDevServer()
  } catch (error) {
    stopDevServer()
    console.error(`[launch-electron] ${error.message}`)
    process.exit(1)
  }

  const childEnv = { ...process.env }
  delete childEnv.ELECTRON_RUN_AS_NODE

  const child = spawn(electron, args, {
    cwd: projectRoot,
    env: childEnv,
    stdio: 'inherit',
  })

  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => {
      if (!child.killed) child.kill(signal)
    })
  }

  child.on('exit', (code, signal) => {
    stopDevServer()
    if (signal) {
      process.kill(process.pid, signal)
    } else {
      process.exit(code ?? 0)
    }
  })
  child.on('error', (error) => {
    stopDevServer()
    console.error('[launch-electron] failed to start Electron:', error)
    process.exit(1)
  })
}

main()
