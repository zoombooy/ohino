/**
 * 业务问数模板：确保 8 条模板与验收场景集同源，且「点击 → 待发送队列 → 对话页」接线完整。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..')
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8')

test('8 条业务模板与验收场景集 cases.json 完全一致', async () => {
  const cases = JSON.parse(read('scripts/dataquery-complex-cases/cases.json'))
  const mod = await import(pathToFileURL(path.join(ROOT, 'src', 'views', 'dataquery', 'businessTemplates.js')).href)
  const templates = mod.BUSINESS_TEMPLATES
  assert.equal(templates.length, 8)
  assert.equal(cases.cases.length, 8)
  templates.forEach((t, i) => {
    const c = cases.cases[i]
    assert.equal(t.id, c.id)
    assert.equal(t.title, c.title)
    assert.equal(t.question, c.question, `${t.id} 问题文本应与场景集一致`)
    assert.deepEqual(t.focus, c.focus)
    assert.deepEqual(t.checks, c.checks)
  })
})

test('模板组件接线：点击后用 pendingLaunch 直接发送并切到对话 tab', () => {
  const src = read('src/views/dataquery/components/BusinessTemplates.vue')
  assert.ok(src.includes('useOhinoStore'), '应接入 ohino store')
  assert.ok(src.includes('setPendingLaunch('), '应把问题排入待发送队列')
  assert.ok(src.includes('userMessage: item.question'), '应携带模板问题文本')
  assert.ok(src.includes('mode: \'agent\''), '应以 agent 模式执行问数')
  assert.ok(src.includes('ohinoChatLocation(') && src.includes('NEW_SESSION_ID'), '应切到新会话对话页')
  assert.ok(src.includes('navigator.clipboard.writeText'), '应支持复制问题')
})

test('模板 tab 已接入问数页与中英文 i18n', () => {
  const view = read('src/views/dataquery/DataQueryView.vue')
  assert.ok(view.includes("import BusinessTemplates"), '应导入模板组件')
  assert.ok(view.includes("key: 'templates'"), '应有 templates tab')
  assert.ok(view.includes('<BusinessTemplates'), '应渲染模板组件')
  for (const locale of ['zh-CN', 'en-US']) {
    const json = JSON.parse(read(`src/i18n/locales/${locale}/dataquery.json`))
    assert.ok(json.tabTemplates, `${locale} 缺 tabTemplates`)
    assert.ok(json.templates?.title && json.templates?.ask, `${locale} 缺 templates 文案`)
  }
})

test('对话页消费 pendingLaunch：模板问题会被自动发送', () => {
  const convo = read('src/views/ohino/OhinoConversation.vue')
  assert.ok(convo.includes('takePendingLaunch('), '对话页应消费待发送队列')
  assert.ok(convo.includes('launchText'), '应取出待发送文本')
  assert.ok(convo.includes('sendChatMessage(launch'), '应自动发送待发送消息')
})
