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
  assert.ok(inject.includes('.ai-input-footer'), '应定位输入框底部工具栏')
  assert.ok(!inject.includes('.ai-panel-header'), '不应再放到顶部标题栏')
  assert.ok(inject.includes('getAiModels'), '应读取模型列表')
  assert.ok(inject.includes('selectAiModel'), '应能切换模型')
  assert.ok(inject.includes('MutationObserver'), '面板重建后应重新注入')
  assert.ok(inject.includes('__ohinoAiModelSelectorInstalled'), '应防重复注入')
  assert.ok(inject.includes('var(--color-border-default)'), '应使用编辑器原生 CSS 变量')
  assert.ok(inject.includes('var(--text-caption)'), '字号应跟随原生 caption')
  assert.ok(!inject.includes('var(--border,'), '不应使用不存在的 --border 变量')
  assert.ok(inject.includes('ohino-ai-composer-style'), '应注入输入框美化 CSS')
  assert.ok(inject.includes(':focus-within'), '输入框聚焦应有高亮反馈')
  assert.ok(inject.includes('ohino-chip-dot'), '模型 chip 应有状态圆点')
  assert.ok(inject.includes('ohino-chip-caret'), '模型 chip 应有下拉箭头')
  assert.ok(inject.includes('ohino-ai-model-chip'), '模型下拉应包裹在 chip 中')
  assert.ok(inject.includes('.ai-chat-empty'), '应在空状态区插入引导')
  assert.ok(inject.includes('ohino-ai-suggestions'), '应有引导卡片容器')
  assert.ok(inject.includes('fillAndSend'), '点击引导应填入并发送')
})

test('注入脚本把下拉框放进输入区 footer，并触发切换', async () => {
  const inject = read('scripts/office/ai-model-selector-inject.js')
  const all = []
  const makeEl = (tag) => {
    const el = {
      tag, style: {}, children: [], listeners: {}, id: '', title: '', value: '', textContent: '',
      innerHTML: '', firstChild: null, parentNode: null,
      setAttribute(k, v) { this[k] = v },
      appendChild(c) { this.children.push(c); c.parentNode = this; if (!this.firstChild) this.firstChild = c },
      addEventListener(ev, fn) { this.listeners[ev] = fn },
      querySelector() { return null },
      remove() { if (this.parentNode) this.parentNode.children = this.parentNode.children.filter((c) => c !== this) },
      insertBefore(el2, before) {
        const idx = this.children.indexOf(before)
        if (idx >= 0) this.children.splice(idx, 0, el2)
        else this.children.push(el2)
        this.firstChild = this.children[0]
      },
    }
    all.push(el)
    return el
  }

  // 模拟真实结构：header（标题栏）+ input-box > textarea + footer（提示 + 发送按钮）
  const titleEl = makeEl('span')
  titleEl.id = 'header-title'
  const headerEl = makeEl('header')
  headerEl.appendChild(titleEl)
  const hintEl = makeEl('span')
  hintEl.id = 'input-hint'
  const sendEl = makeEl('button')
  sendEl.id = 'send-btn'
  const footerEl = makeEl('div')
  footerEl.appendChild(hintEl)
  footerEl.appendChild(sendEl)
  const composerEl = makeEl('div')
  composerEl.appendChild(footerEl)

  // 空状态区：引导卡片会插到它后面
  const emptyEl = makeEl('div')
  const panelBody = makeEl('div')
  panelBody.appendChild(emptyEl)
  emptyEl.parentNode = panelBody

  const doc = {
    readyState: 'complete',
    querySelector: (sel) => {
      if (sel === '.ai-composer') return composerEl
      if (sel === '.ai-chat-empty') return emptyEl
      if (sel === '.ai-input-box textarea') return null // 没有输入框时不触发发送逻辑
      return null
    },
    querySelectorAll: (sel) => (sel === '.ai-input-footer' ? [footerEl] : []),
    getElementById: (id) => all.find((e) => e.id === id) || null,
    createElement: (tag) => makeEl(tag),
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
    Event: class { constructor(type) { this.type = type } },
    KeyboardEvent: class { constructor(type, init) { this.type = type; Object.assign(this, init) } },
    setTimeout,
  }
  const vm = await import('node:vm')
  vm.runInNewContext(inject, sandbox)
  await new Promise((r) => setTimeout(r, 10))

  // 关键断言：插入到 footer（输入区），而非 header（顶部标题栏）
  assert.ok(footerEl.children.some((c) => c.id === 'ohino-ai-model-chip'), '应插入到输入区 footer')
  assert.ok(!headerEl.children.some((c) => c.id === 'ohino-ai-model-chip'), '不应出现在顶部标题栏')
  assert.equal(footerEl.children[0].id, 'ohino-ai-model-chip', '应位于 footer 最前（发送按钮左侧）')

  const chip = footerEl.children[0]
  assert.ok(chip.children.some((c) => c.className === 'ohino-chip-dot'), 'chip 应含状态圆点')
  assert.ok(chip.children.some((c) => c.className === 'ohino-chip-caret'), 'chip 应含下拉箭头')
  const select = chip.children.find((c) => c.id === 'ohino-ai-model-select')
  assert.ok(select, 'chip 内应有原生 select 保留切换能力')
  assert.equal(select.children.length, 2, '应渲染两个模型选项')
  assert.equal(select.children[0].value, 'm1')
  assert.equal(select.children[0].textContent, 'deepseek-flash', '选项只显示模型名，去掉供应商前缀')
  assert.equal(select.children[0].selected, true, '当前模型 m1 应选中')
  assert.ok(!select.children[1].selected, '当前模型是 m1，第二项不应选中')

  // 美化 CSS 应注入到 head（幂等）
  const css = all.find((e) => e.id === 'ohino-ai-composer-style')
  assert.ok(css, '应注入输入框美化样式')
  assert.ok(css.textContent.includes(':focus-within'), '应有聚焦高亮')

  select.value = 'm2'
  select.listeners.change()
  assert.equal(selectCalledWith, 'm2', '切换应调用 selectAiModel')

  // 引导卡片：插到空状态后面，3 张，点击绑定了填入并发送
  const suggest = all.find((e) => e.id === 'ohino-ai-suggestions')
  assert.ok(suggest, '空状态应插入引导卡片容器')
  assert.equal(suggest.children.length, 3, '应有 3 个快捷提问')
  assert.ok(suggest.children[0].listeners.click, '卡片应绑定点击事件')
  assert.ok(suggest.children[0].innerHTML.includes('分析数据'))
  assert.ok(suggest.children[2].innerHTML.includes('统计命中数'))
})

test('点击引导卡片：绕过 React 受控 value 填入文本并触发 Enter 发送', async () => {
  const inject = read('scripts/office/ai-model-selector-inject.js')
  const all = []
  const makeEl = (tag) => {
    const el = {
      tag, style: {}, children: [], listeners: {}, id: '', title: '', value: '', textContent: '',
      innerHTML: '', firstChild: null, parentNode: null,
      setAttribute(k, v) { this[k] = v },
      appendChild(c) { this.children.push(c); c.parentNode = this; if (!this.firstChild) this.firstChild = c },
      addEventListener(ev, fn) { this.listeners[ev] = fn },
      querySelector() { return null },
      remove() { if (this.parentNode) this.parentNode.children = this.parentNode.children.filter((c) => c !== this) },
      insertBefore(el2, before) {
        const idx = this.children.indexOf(before)
        if (idx >= 0) this.children.splice(idx, 0, el2)
        else this.children.push(el2)
        this.firstChild = this.children[0]
      },
    }
    all.push(el)
    return el
  }

  // 真实 textarea：带 React 受控 value descriptor
  const ta = makeEl('textarea')
  let reactValue = ''
  // 在元素自身定义受控 value（不能污染 Object.prototype，否则影响其他测试）
  Object.defineProperty(ta, 'value', {
    configurable: true,
    get() { return reactValue },
    set(v) { reactValue = v },
  })
  const events = []
  const footerEl = makeEl('div')
  footerEl.appendChild(makeEl('button'))
  const emptyEl = makeEl('div')
  const panelBody = makeEl('div')
  panelBody.appendChild(emptyEl)
  emptyEl.parentNode = panelBody

  const doc = {
    readyState: 'complete',
    querySelector: (sel) => {
      if (sel === '.ai-chat-empty') return emptyEl
      if (sel === '.ai-input-box textarea') return ta
      return null
    },
    querySelectorAll: (sel) => (sel === '.ai-input-footer' ? [footerEl] : []),
    getElementById: (id) => all.find((e) => e.id === id) || null,
    createElement: (tag) => makeEl(tag),
    addEventListener: () => {},
  }
  const sandbox = {
    window: { desktopApi: null, addEventListener: () => {} },
    document: doc,
    MutationObserver: class { observe() {} },
    Promise, console, setTimeout,
    Event: class { constructor(type, init) { this.type = type; Object.assign(this, init || {}) } },
    KeyboardEvent: class { constructor(type, init) { this.type = type; Object.assign(this, init || {}) } },
  }
  // 捕获填入后派发的事件
  ta.dispatchEvent = (e) => { events.push(e) }
  const vm = await import('node:vm')
  vm.runInNewContext(inject, sandbox)

  const suggest = all.find((e) => e.id === 'ohino-ai-suggestions')
  assert.ok(suggest, '引导卡片应已插入')
  suggest.children[0].listeners.click()
  assert.ok(reactValue.includes('分析这个表格'), '应通过原生 setter 填入 prompt')
  assert.ok(events.some((e) => e.type === 'input'), '应派发 input 事件让 React 更新 state')

  // Enter 发送是 setTimeout 60ms 后触发
  await new Promise((r) => setTimeout(r, 100))
  assert.ok(events.some((e) => e.type === 'keydown' && e.key === 'Enter'), '应触发 Enter 发送')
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
