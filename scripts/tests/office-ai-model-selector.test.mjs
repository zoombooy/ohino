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

test('注入脚本在 mock DOM 中能构建下拉框并触发切换', async () => {
  const inject = read('scripts/office/ai-model-selector-inject.js')
  const elements = []
  const makeEl = (tag) => ({
    tag,
    style: {},
    children: [],
    listeners: {},
    id: '',
    title: '',
    value: '',
    textContent: '',
    nextSibling: null,
    setAttribute(k, v) { this[k] = v },
    appendChild(c) { this.children.push(c) },
    addEventListener(ev, fn) { this.listeners[ev] = fn },
    querySelector() { return null },
  })
  const titleEl = makeEl('span')
  const headerEl = makeEl('header')
  headerEl.querySelector = (sel) => (sel === '.ai-panel-title' ? titleEl : null)
  const inserted = []
  headerEl.insertBefore = (el) => { inserted.push(el); elements.push(el) }
  headerEl.appendChild = (el) => { inserted.push(el); elements.push(el) }
  const doc = {
    readyState: 'complete',
    querySelector: (sel) => {
      if (sel === '.ai-panel-header') return headerEl
      if (sel === '#ohino-ai-model-select') return elements.find((e) => e.id === 'ohino-ai-model-select') || null
      return null
    },
    createElement: (tag) => { const el = makeEl(tag); elements.push(el); return el },
    addEventListener: () => {},
  }
  let selectCalledWith = null
  const api = {
    getAiModels: () => Promise.resolve({
      items: [
        { id: 'm1', label: 'DeepSeek · deepseek-flash' },
        { id: 'm2', label: '硅基流动 · Qwen3.8-27B' },
      ],
      currentId: 'm1',
    }),
    selectAiModel: (id) => { selectCalledWith = id; return Promise.resolve({ success: true }) },
  }
  const sandbox = {
    window: { desktopApi: api, addEventListener: () => {} },
    document: doc,
    MutationObserver: class { observe() {} },
    Promise,
    console,
  }
  const vm = await import('node:vm')
  vm.runInNewContext(inject, sandbox)
  // 等微任务：currentModels().then(...) 需要几个 tick
  await new Promise((r) => setTimeout(r, 10))

  const select = inserted.find((e) => e.tag === 'select')
  assert.ok(select, '应在 AI 面板 header 中插入 select')
  assert.equal(select.id, 'ohino-ai-model-select')
  assert.equal(select.children.length, 2, '应渲染两个模型选项')
  assert.equal(select.children[0].value, 'm1')
  assert.equal(select.children[0].textContent, 'DeepSeek · deepseek-flash')
  assert.equal(select.children[0].selected, true, '当前模型 m1 应选中')
  assert.ok(!select.children[1].selected, '当前模型是 m1，第二项不应选中')

  select.value = 'm2'
  select.listeners.change()
  assert.equal(selectCalledWith, 'm2', '切换应调用 selectAiModel')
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
    // 关键：方法必须挂到暴露对象上，否则 renderer 里 api.getAiModels 是 undefined。
    // 必须剥离 marker 之后的注入段再检查——注入脚本里也有同名文本，会误判。
    const code = src.slice(0, src.indexOf('/* ohino-ai-model-selector-patch */'))
    assert.ok(/getAiModels\s*\(/.test(code) || /getAiModels:/.test(code), `${editor} 缺少 getAiModels 方法定义`)
    assert.ok(/selectAiModel\s*\(/.test(code) || /selectAiModel:/.test(code), `${editor} 缺少 selectAiModel 方法定义`)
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
