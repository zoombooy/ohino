import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import {
  normalizeOfficeAiModel,
  resolveOfficeAiModel,
  isThinkingHeavyModel,
  isFastOfficeModel,
  routeOfficeModel,
  buildOfficeRequestBody,
  buildOfficeAiSettings,
  selectedModelIdFromSettings,
  officeProviderKey,
} from '../../src-electron/office/office-ai-model.js'

const selected = {
  id: 'm1',
  provider: 'siliconflow',
  providerLabel: '硅基流动',
  apiKey: 'sk-test',
  modelName: 'Qwen/Qwen3-8B',
  baseUrl: 'https://api.siliconflow.cn/v1',
}
const fallback = {
  id: 'm2',
  provider: 'deepseek',
  apiKey: 'sk-test-2',
  modelName: 'deepseek-chat',
  baseUrl: 'https://api.deepseek.com/v1/chat/completions',
}

test('模型缺字段时判为不可用', () => {
  assert.equal(normalizeOfficeAiModel(null), null)
  assert.equal(normalizeOfficeAiModel({ apiKey: 'k', modelName: 'm' }), null)
  assert.equal(normalizeOfficeAiModel({ ...selected, apiKey: '' }), null)
})

test('baseUrl 归一化去掉 chat/completions 后缀', () => {
  const normalized = normalizeOfficeAiModel(fallback)
  assert.equal(normalized.baseUrl, 'https://api.deepseek.com/v1')
  assert.equal(normalized.modelName, 'deepseek-chat')
})

test('前端推送优先于配置兜底', () => {
  const config = { customModels: [selected, fallback], selectedModelId: 'm1' }
  const pushed = { ...fallback, modelName: 'pushed-model' }
  const resolved = resolveOfficeAiModel(config, pushed)
  assert.equal(resolved.modelName, 'pushed-model')
  assert.equal(resolved.baseUrl, 'https://api.deepseek.com/v1')
})

test('未推送时按 selectedModelId 从配置兜底（对话同步打开表格的场景）', () => {
  const config = { customModels: [selected, fallback], selectedModelId: 'm2' }
  const resolved = resolveOfficeAiModel(config, null)
  assert.equal(resolved.modelName, 'deepseek-chat')
  assert.equal(resolved.providerLabel, 'deepseek')
})

test('selectedModelId 失效时回退到首个可用模型', () => {
  const config = { customModels: [selected, fallback], selectedModelId: 'not-exist' }
  assert.equal(resolveOfficeAiModel(config, null).modelName, 'Qwen/Qwen3-8B')
})

test('配置与推送都不可用时返回 null', () => {
  assert.equal(resolveOfficeAiModel({}, null), null)
  assert.equal(resolveOfficeAiModel({ customModels: [{ id: 'x' }], selectedModelId: 'x' }, null), null)
})

test('真实 config.json 能解析出可用模型', () => {
  const cfg = JSON.parse(fs.readFileSync(new URL('../../app-data/config.json', import.meta.url), 'utf8'))
  const resolved = resolveOfficeAiModel(cfg, null)
  assert.ok(resolved, '当前配置应有可用模型，否则 Office AI 面板会报未配置')
  assert.ok(resolved.apiKey.startsWith('sk-'))
  assert.ok(resolved.baseUrl.startsWith('https://'))
})

test('Qwen3 系列识别为重思考模型', () => {
  assert.equal(isThinkingHeavyModel('Qwen/Qwen3.8-27B'), true)
  assert.equal(isThinkingHeavyModel('qwen3-8b'), true)
  assert.equal(isThinkingHeavyModel('deepseek-flash'), false)
  assert.equal(isThinkingHeavyModel(''), false)
})

test('工具循环输出预算收紧到 2048，普通对话 4096', () => {
  const model = normalizeOfficeAiModel({ ...selected, modelName: 'deepseek-flash' })
  const toolBody = buildOfficeRequestBody({ model, messages: [{ role: 'user', content: 'hi' }], tools: [{ name: 'read_range' }] })
  assert.equal(toolBody.max_tokens, 2048)
  assert.equal(toolBody.tool_choice, 'auto')
  assert.equal(toolBody.tools.length, 1)

  const plainBody = buildOfficeRequestBody({ model, messages: [] })
  assert.equal(plainBody.max_tokens, 4096)
  assert.equal(plainBody.tools, undefined)
})

test('Qwen3 请求自动关闭 thinking 以避免思考链拖慢', () => {
  const qwen = normalizeOfficeAiModel(selected)
  const body = buildOfficeRequestBody({ model: qwen, messages: [] })
  assert.equal(body.enable_thinking, false)

  const ds = normalizeOfficeAiModel({ ...selected, modelName: 'deepseek-flash' })
  assert.equal(buildOfficeRequestBody({ model: ds, messages: [] }).enable_thinking, undefined)
})

test('调用方显式指定 maxTokens 时优先采用', () => {
  const ds = normalizeOfficeAiModel({ ...selected, modelName: 'deepseek-flash' })
  assert.equal(buildOfficeRequestBody({ model: ds, messages: [], maxTokens: 512 }).max_tokens, 512)
})

test('AI 设置面板能读到全部模型作为可选项', () => {
  const config = { customModels: [selected, fallback], selectedModelId: 'm2' }
  const settings = buildOfficeAiSettings(config)
  assert.equal(settings.provider, officeProviderKey('m2'))
  assert.ok(settings.providers[officeProviderKey('m1')], '应包含第一个模型')
  assert.ok(settings.providers[officeProviderKey('m2')], '应包含第二个模型')
  assert.equal(settings.providers[officeProviderKey('m2')].model, 'deepseek-chat')
  assert.equal(settings.providers[officeProviderKey('m2')].baseUrl, 'https://api.deepseek.com/v1')
  assert.ok(settings.providers.genspark, '保留托管占位项兼容面板文案')
})

test('设置面板空配置时不崩溃，返回托管占位', () => {
  const settings = buildOfficeAiSettings({})
  assert.equal(settings.provider, 'genspark')
  assert.deepEqual(Object.keys(settings.providers), ['genspark'])
})

test('从面板保存的 settings 中解析选中的模型 id', () => {
  assert.equal(selectedModelIdFromSettings({ provider: officeProviderKey('m1') }), 'm1')
  assert.equal(selectedModelIdFromSettings({ provider: 'genspark' }), null)
  assert.equal(selectedModelIdFromSettings({}), null)
  assert.equal(selectedModelIdFromSettings({ provider: 'ohino:' }), null)
})

test('快模型识别：flash / turbo / mini 等关键字', () => {
  assert.equal(isFastOfficeModel('deepseek-flash'), true)
  assert.equal(isFastOfficeModel('Qwen/Qwen3.8-27B'), false)
  assert.equal(isFastOfficeModel('gpt-4o-mini'), true)
  assert.equal(isFastOfficeModel('claude-3-5-haiku'), true)
  assert.equal(isFastOfficeModel(''), false)
})

test('分级路由：fast 优先快模型，normal 尊重用户所选', () => {
  const fast = {
    id: 'm-fast', provider: 'deepseek', apiKey: 'sk-fast',
    modelName: 'deepseek-flash', baseUrl: 'https://api.deepseek.com/v1',
  }
  const heavy = { ...selected }
  const config = { customModels: [heavy, fast], selectedModelId: 'm1' }

  const normal = routeOfficeModel(config, null, 'normal')
  assert.equal(normal.modelName, heavy.modelName, '主对话应尊重用户选择')

  const fastPick = routeOfficeModel(config, null, 'fast')
  assert.equal(fastPick.modelName, fast.modelName, '轻任务应走快模型')

  // 无快模型时退回当前模型，不报错
  const single = { customModels: [heavy], selectedModelId: 'm1' }
  assert.equal(routeOfficeModel(single, null, 'fast').modelName, heavy.modelName)
  // 前端推送优先（用户当场切换模型）
  assert.equal(routeOfficeModel(config, fast, undefined).modelName, fast.modelName)
})

test('桥接层 ai:chat 支持 fast tier 且不影响主对话通道', () => {
  const bridge = fs.readFileSync(
    new URL('../../src-electron/office/office-ai-bridge.js', import.meta.url), 'utf8'
  )
  assert.ok(bridge.includes('routeOfficeModel'), '应引入分级路由')
  assert.ok(bridge.includes("tier === 'fast'"), 'ai:chat 应识别 fast tier')
  assert.ok(bridge.includes('modelOverride: model'), '应将路由模型传给请求')
  const streamHandler = bridge.match(/handle\('ai:stream',[^\n]+/)?.[0] || ''
  assert.ok(streamHandler.includes('runOhinoStream'), 'ai:stream 应保持原样，不路由')

  const inject = fs.readFileSync(
    new URL('../../scripts/office/ai-model-selector-inject.js', import.meta.url), 'utf8'
  )
  assert.ok(inject.includes("tier: 'fast'"), '推荐生成应请求 fast tier')
})
