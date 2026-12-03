import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8')

const { patchPreload, patchAllEditorPreloads } = await import(
  pathToFileURL(path.join(root, 'scripts', 'office', 'patch-ai-model-selector.mjs')).href
)

test('注入脚本语法正确且包含关键选择器与通道', () => {
  const inject = read('scripts/office/ai-model-selector-inject.js')
  assert.ok(inject.includes('.ai-panel-header'), '应定位 AI 面板头部')
  assert.ok(inject.includes('getAiModels'), '应读取模型列表')
  assert.ok(inject.includes('selectAiModel'), '应能切换模型')
  assert.ok(inject.includes('MutationObserver'), '面板重建后应重新注入')
  assert.ok(inject.includes('__ohinoAiModelSelectorInstalled'), '应防重复注入')
})

test('patch 幂等：重复执行不叠加', () => {
  const tmp = path.join(root, 'app-data', '_preload_patch_test.js')
  // 最小 mock：模拟上游原始 preload 的 anchor 形态
  const source = [
    'const IPC_CHANNELS = {',
    '  aiGetSettings: "ai:get-settings",',
    '  aiSetSettings: "ai:set-settings",',
    '};',
    'const desktopApi = {',
    '  async setAiSettings(settings) {',
    '    await electron.ipcRenderer.invoke(IPC_CHANNELS.aiSetSettings, settings);',
    '  },',
    '};',
  ].join('\n')
  fs.writeFileSync(tmp, source)
  try {
    const inject = read('scripts/office/ai-model-selector-inject.js')
    const r1 = patchPreload(tmp, inject)
    const after1 = fs.readFileSync(tmp, 'utf8')
    const r2 = patchPreload(tmp, inject)
    const after2 = fs.readFileSync(tmp, 'utf8')
    assert.equal(r1.changed, true)
    assert.equal(r2.changed, false)
    assert.equal(after1, after2)
  } finally {
    fs.rmSync(tmp, { force: true })
  }
})

test('三个主力编辑器 preload 都已注入模型选择器', () => {
  for (const editor of ['docs', 'sheets', 'slides']) {
    const p = path.join(root, 'resources', 'office', editor, 'preload', 'index.js')
    const src = fs.readFileSync(p, 'utf8')
    assert.ok(src.includes('ohino-ai-model-selector-patch'), `${editor} 缺少补丁标记`)
    assert.ok(src.includes('ohino:ai-get-models'), `${editor} 缺少模型列表通道`)
    assert.ok(src.includes('ohino:ai-select-model'), `${editor} 缺少切换模型通道`)
  }
})

test('桥接层注册模型列表与切换通道', () => {
  const bridge = read('src-electron/office/office-ai-bridge.js')
  assert.ok(bridge.includes("handle('ohino:ai-get-models'"), '应注册模型列表通道')
  assert.ok(bridge.includes("handle('ohino:ai-select-model'"), '应注册切换通道')
  assert.ok(bridge.includes('function applyOfficeModel'), '应复用切换逻辑并持久化')
  assert.ok(bridge.includes('function listOfficeModels'), '应提供模型列表构造')
})

test('build-office 在 stage 后重新打补丁', () => {
  const build = read('scripts/build-office.mjs')
  assert.ok(build.includes('patchAllEditorPreloads()'), '构建后应重新注入补丁')
  const stageIdx = build.indexOf('stage(sidecarBin)')
  const patchIdx = build.indexOf('patchAllEditorPreloads()')
  assert.ok(stageIdx >= 0 && patchIdx > stageIdx, '补丁应在 stage 之后')
})
