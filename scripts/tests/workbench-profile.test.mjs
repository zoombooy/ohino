import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { setDataDir, initDb, closeDb } from '../../src-electron/db.js'
import { setDataDir as setConfigDataDir } from '../../src-electron/config.js'

function makeTmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'workbench-profile-'))
}

const validCap = {
  id: 'inspect_tasks',
  name: '查看待办',
  description: '拉取当前账号的待办任务',
  access: 'read',
  intent: 'inspect',
  suggestedPrompt: '查看我的待办任务'
}

test('LLM 异常提示：中止转成中文超时文案，普通错误原样保留', async () => {
  const { describeLlmError } = await import('../../src-electron/workbench-profile.js')
  const aborted = Object.assign(new Error('This operation was aborted'), { name: 'AbortError' })
  assert.match(describeLlmError(aborted), /大模型请求超时（180 秒）/)

  const httpError = new Error('LLM 请求失败 (401)')
  assert.equal(describeLlmError(httpError), 'LLM 请求失败 (401)')
})

test('画像请求体：Qwen 系模型关闭思考链，其他模型不注入额外参数', async () => {
  const { buildLlmRequestBody } = await import('../../src-electron/workbench-profile.js')
  const qwen = buildLlmRequestBody({ provider: 'siliconflow', modelName: 'Qwen/Qwen3.8-27B' }, 'sys', 'user')
  assert.equal(qwen.enable_thinking, false)

  const deepseek = buildLlmRequestBody({ provider: 'deepseek', modelName: 'deepseek-flash' }, 'sys', 'user')
  assert.equal('enable_thinking' in deepseek, false)
  assert.equal(deepseek.messages.length, 2)
})

test('画像校验：合法输入归一化，非法输入明确拒绝', async () => {
  const { normalizeProfile } = await import('../../src-electron/workbench-profile.js')

  const ok = normalizeProfile({
    systemType: 'rd-platform',
    summary: '研发管理平台，管理需求与缺陷',
    capabilities: [validCap, { ...validCap, id: 'submit_report', name: '报工', access: 'write', intent: 'report', suggestedPrompt: '提交今天的报工' }]
  })
  assert.equal(ok.ok, true)
  assert.equal(ok.profile.systemType, 'rd-platform')
  assert.equal(ok.profile.capabilities.length, 2)
  assert.equal(ok.profile.capabilities[1].access, 'write')

  // 未知系统类型降级为 custom，未知意图降级为 custom（不猜测）
  const fallback = normalizeProfile({ systemType: 'unknown', capabilities: [{ ...validCap, intent: 'fly' }] })
  assert.equal(fallback.profile.systemType, 'custom')
  assert.equal(fallback.profile.capabilities[0].intent, 'custom')

  assert.equal(normalizeProfile(null).ok, false)
  assert.equal(normalizeProfile({ capabilities: [] }).ok, false)
  assert.equal(normalizeProfile({ capabilities: Array(9).fill(validCap) }).ok, false)
  assert.equal(normalizeProfile({ capabilities: [validCap, validCap] }).ok, false, '重复 id 应拒绝')
  assert.equal(normalizeProfile({ capabilities: [{ ...validCap, description: '' }] }).ok, false)
  assert.equal(normalizeProfile({ capabilities: [{ ...validCap, suggestedPrompt: '' }] }).ok, false)
})

test('JSON 提取：容忍代码块与前后说明，拒绝非 JSON', async () => {
  const { extractJson, buildUserPrompt } = await import('../../src-electron/workbench-profile.js')
  const raw = '```json\n{"systemType":"oa","capabilities":[]}\n```'
  assert.deepEqual(extractJson(raw), { systemType: 'oa', capabilities: [] })
  assert.deepEqual(extractJson('说明文字 {"a":1} 尾巴'), { a: 1 })
  assert.equal(extractJson('没有 json'), null)
  assert.equal(extractJson('{"bad":'), null)

  const prompt = buildUserPrompt({ name: '一体化平台', loginUrl: 'http://oa.example.com/wui/index.html', description: '报工', prompt: '每天报工', kind: 'internal' })
  assert.match(prompt, /一体化平台/)
  assert.match(prompt, /报工/)
})

test('画像存储与确认：草稿不驱动、确认后生效、编辑非法被拒', async () => {
  const dir = makeTmpDir()
  setDataDir(dir)
  setConfigDataDir(dir)
  await initDb()

  const db = await import('../../src-electron/db.js')
  const workbench = await import('../../src-electron/workbench.js')

  const connector = workbench.saveConnector({
    name: '公司一体化平台',
    loginUrl: 'http://oa.example.com/wui/index.html',
    prompt: '查看待办并报工'
  })

  // 未生成画像
  assert.equal(workbench.getProfile(connector.id), null)

  // 落一份草稿（模拟 LLM 结果）
  db.saveWorkbenchProfile({
    connectorId: connector.id,
    systemType: 'oa',
    summary: '一体化办公平台',
    capabilities: [validCap],
    status: 'draft',
    generatedAt: new Date().toISOString()
  })
  let profile = workbench.getProfile(connector.id)
  assert.equal(profile.status, 'draft')
  assert.equal(profile.capabilities.length, 1)

  // 确认：只允许合法能力
  const bad = workbench.confirmProfile({
    connectorId: connector.id,
    capabilities: [{ ...validCap, description: '' }]
  })
  assert.equal(bad.ok, false)

  const confirmed = workbench.confirmProfile({ connectorId: connector.id })
  assert.equal(confirmed.ok, true)
  assert.equal(confirmed.profile.status, 'confirmed')
  assert.ok(confirmed.profile.confirmedAt)

  // 再生成草稿不应破坏已确认状态的读取（重新生成由用户显式确认后覆盖）
  db.saveWorkbenchProfile({
    connectorId: connector.id,
    systemType: 'oa',
    summary: '新版画像',
    capabilities: [validCap],
    status: 'draft'
  })
  assert.equal(workbench.getProfile(connector.id).status, 'draft')

  // 删除连接器级联清理画像
  workbench.deleteConnector(connector.id)
  assert.equal(db.getWorkbenchProfile(connector.id), null)

  closeDb()
  fs.rmSync(dir, { recursive: true, force: true })
})

test('无模型时不生成画像：明确报错，不编造', async () => {
  const dir = makeTmpDir()
  setDataDir(dir)
  setConfigDataDir(dir)
  await initDb()

  const workbench = await import('../../src-electron/workbench.js')
  const connector = workbench.saveConnector({ name: 'X', loginUrl: 'https://x.example.com' })
  const result = await workbench.generateConnectorProfile({ connectorId: connector.id, model: null })
  assert.equal(result.ok, false)
  assert.match(result.error, /模型/)

  closeDb()
  fs.rmSync(dir, { recursive: true, force: true })
})
