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
  if (signal) {
    process.kill(process.pid, signal)
  } else {
    process.exit(code ?? 0)
  }
})
child.on('error', (error) => {
  console.error('[launch-electron] failed to start Electron:', error)
  process.exit(1)
})
