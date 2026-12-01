import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'))
const launcher = readFileSync(resolve(root, 'scripts/launch-electron.mjs'), 'utf8')

test('常用 npm 脚本已补齐', () => {
  assert.equal(pkg.scripts.test, 'node --test scripts/tests/*.mjs')
  assert.ok(pkg.scripts['dev:client'], '缺少 dev:client')
  assert.ok(pkg.scripts['electron:build:win'], '缺少 electron:build:win')
  assert.match(pkg.scripts['electron:build:win'], /electron-builder --win --x64/)
  assert.match(pkg.scripts['electron:build:win'], /--publish=never/)
})

test('启动脚本不再直接使用 electron .（会受 ELECTRON_RUN_AS_NODE 影响）', () => {
  for (const name of ['start', 'electron:dev', 'dev:client']) {
    assert.ok(pkg.scripts[name], `缺少 ${name}`)
  }
  assert.match(pkg.scripts.start, /launch-electron\.mjs/)
  assert.match(pkg.scripts['electron:dev'], /launch-electron\.mjs/)
  assert.doesNotMatch(pkg.scripts['electron:dev'], /(^|\s)electron \./)
})

test('跨平台启动器会清除 ELECTRON_RUN_AS_NODE', () => {
  assert.match(launcher, /delete childEnv\.ELECTRON_RUN_AS_NODE/)
  assert.match(launcher, /spawn\(electron/)
})

test('vite 缓存目录默认固定，不再需要手工设置 VITE_CACHE_DIR', () => {
  const viteConfig = readFileSync(resolve(root, 'vite.config.js'), 'utf8')
  assert.match(viteConfig, /process\.env\.VITE_CACHE_DIR \|\| "node_modules\/\.vite-openui"/)
})
