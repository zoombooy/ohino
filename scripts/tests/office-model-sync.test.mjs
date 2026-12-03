import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8')

test('config 结构契约：selectedModelId 必须指向完整模型（配置存在时）', () => {
  const configPath = path.join(root, 'app-data', 'config.json')
  if (!fs.existsSync(configPath)) return // 全新 clone 未启动过应用，跳过
  const cfg = JSON.parse(fs.readFileSync(configPath, 'utf8'))
  const models = Array.isArray(cfg.customModels) ? cfg.customModels : []
  assert.ok(cfg.selectedModelId, 'config 应有 selectedModelId')
  assert.ok(
    models.some((m) => m.id === cfg.selectedModelId && m.apiKey && m.modelName && m.baseUrl),
    'selectedModelId 必须指向一个完整可用的模型',
  )
})

test('App.vue 启动时以 config 的 selectedModelId 同步本地模型选择', () => {
  const app = read('src/App.vue')
  assert.ok(app.includes("electronService.invoke('get-config')"), '应在启动时读取 config')
  assert.ok(app.includes('SELECTED_MODEL_KEY'), '应写回 localStorage 的选中模型键')
  assert.ok(app.includes('ohinoStore.setModelId(configModelId)'), '应同步 Pinia store 的当前模型')
  assert.ok(app.includes('modelExists'), '仅当模型存在于本地列表时才同步，避免脏 id 覆盖')
})

test('Office AI 桥接从 config 兜底且以 config 为权威源', () => {
  const bridge = read('src-electron/office/office-ai-bridge.js')
  assert.ok(bridge.includes('resolveOfficeAiModel(loadConfig()'), '桥接层应从 config.json 解析模型')
  assert.ok(bridge.includes('normalizeOfficeAiModel(model)'), '前端推送的模型应归一化')
})

test('Office AI 请求体收紧输出预算并对 Qwen3 关闭 thinking', () => {
  const bridge = read('src-electron/office/office-ai-bridge.js')
  assert.ok(bridge.includes('buildOfficeRequestBody'), '请求体应走统一构造函数')
  const model = read('src-electron/office/office-ai-model.js')
  assert.ok(model.includes('max_tokens'), '应显式限制输出 token')
  assert.ok(model.includes('enable_thinking'), '应对 Qwen3 关闭 thinking')
})

test('同步逻辑能容忍 config 缺少模型字段（新安装场景）', () => {
  const app = read('src/App.vue')
  // 新安装时 config.selectedModelId 可能为空，同步逻辑必须做存在性校验，
  // 否则会用脏 id 覆盖用户本地选择。
  assert.ok(app.includes('localModels.some'), '应校验 id 存在于本地模型列表')
  assert.ok(app.includes('localStorage.getItem(SELECTED_MODEL_KEY)'), '应比较当前选中值，避免无谓写入')
})
