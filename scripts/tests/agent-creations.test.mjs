import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  CREATION_TYPES,
  buildCreationLibrary,
  inferDraftType,
  listSandboxDrafts
} from '../../src-electron/agent/creation-library.js'

const root = process.cwd()
const read = relative => fs.readFileSync(path.join(root, relative), 'utf8')
const makeTmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ohino-creations-'))

test('创造产物归类：排除内置技能、去重、排序并保留可直接使用的插入文本', () => {
  const items = buildCreationLibrary({
    skills: [
      { id: 'docx', name: 'docx', builtin: true },
      { id: 'data-query', name: 'data-query' },
      { id: 'my-skill', name: '我的技能', description: '报告整理流程', path: '/SKILL/my-skill/SKILL.md' },
      { id: 'my-skill', name: '我的技能', description: '重复项' }
    ],
    bridgedNames: ['plugin__office_docs_read', 'office_docs_read'],
    mcpServers: [{ name: '内网服务' }, { name: '内网服务' }],
    drafts: [{
      id: 'draft:my-tool',
      type: 'tool',
      name: '我的工具',
      path: '/SANDBOX/my-tool',
      status: 'draft',
      insertText: '继续完善 /SANDBOX/my-tool 的草稿：'
    }],
    builtinIds: ['docx', 'data-query']
  })

  assert.deepEqual(items.map(item => item.type), ['skill', 'plugin', 'mcp', 'tool'])
  assert.ok(!items.some(item => item.name === 'docx' || item.name === 'data-query'), '内置技能不应出现')
  assert.equal(items.filter(item => item.name === '我的技能').length, 1, '同名技能去重')
  assert.equal(items.filter(item => item.name === 'office_docs_read').length, 1, '插件名与去重前缀归一')
  assert.equal(items[0].insertText, '@我的技能 ')
  assert.equal(items[3].status, 'draft')
  assert.match(items[3].insertText, /继续完善/)
})

test('沙箱草稿：标记优先、目录名兜底，临时目录与普通数据目录不误报', () => {
  const sandbox = makeTmpDir()
  const write = (dir, file, content) => {
    fs.mkdirSync(path.join(sandbox, dir), { recursive: true })
    fs.writeFileSync(path.join(sandbox, dir, file), content, 'utf8')
  }
  write('marked-tool', 'ohino-creation.json', JSON.stringify({ type: 'tool', name: '标价工具', description: '草稿说明' }))
  write('my-plugin', 'manifest.json', '{}')
  write('tmpscript', 'script.js', 'console.log(1)')
  write('data', 'result.json', '{}')
  write('random-folder', 'notes.txt', 'unrelated')
  write('broken', 'ohino-creation.json', '{not json')

  const drafts = listSandboxDrafts(sandbox)
  const byName = new Map(drafts.map(item => [item.name, item]))
  assert.equal(drafts.length, 2)
  assert.equal(byName.get('标价工具').type, 'tool')
  assert.equal(byName.get('标价工具').description, '草稿说明')
  assert.equal(byName.get('my-plugin').type, 'plugin')
  assert.equal(byName.get('my-plugin').status, 'draft')
  assert.match(byName.get('my-plugin').insertText, /\/SANDBOX\/my-plugin/)
  assert.equal(listSandboxDrafts(path.join(sandbox, 'missing')).length, 0)
})

test('草稿类型推断：插件、技能、工具各有归属', () => {
  assert.equal(inferDraftType('foo-plugin'), 'plugin')
  assert.equal(inferDraftType('skill_demo'), 'skill')
  assert.equal(inferDraftType('my-tool'), 'tool')
  assert.equal(inferDraftType('misc'), 'tool')
  assert.deepEqual(CREATION_TYPES, ['skill', 'plugin', 'mcp', 'tool', 'draft'])
})

test('创造模式图标带：只读接线、克制动效、令牌与双语文案齐全', () => {
  const composer = read('src/views/ohino/components/OhinoComposer.vue')
  const chatInput = read('src/components/chat/ChatInputBox.vue')
  const ipc = read('src-electron/agent/ipc.js')
  const preload = read('preload.cjs')
  const zh = read('src/i18n/locales/zh-CN/ohino.json')
  const en = read('src/i18n/locales/en-US/ohino.json')

  assert.match(ipc, /ipcMain\.handle\('agent-list-creations'/)
  assert.match(ipc, /listCreations\(\)/)
  assert.match(preload, /'agent-list-creations'/)
  assert.match(composer, /v-if="isCreateMode"/)
  assert.match(composer, /agent-list-creations/)
  assert.match(composer, /<Transition name="creation-strip">/)
  assert.match(composer, /:data-tip="creationTooltip\(item\)"/)
  assert.match(composer, /@click="useCreation\(item\)"/)
  assert.match(composer, /from 'lucide-vue-next'/)
  assert.match(composer, /prefers-reduced-motion/)
  assert.match(composer, /animation: creationChipIn var\(--dur-base\) var\(--ease-standard\)/)

  // 底栏顺序：加号 → 控件栏（项目/模式/目标）→ 模型 → 发送
  const actionsSlot = composer.indexOf('<template #actions-left>')
  const plus = composer.indexOf('class="action-btn plus-btn"', actionsSlot)
  const contextBar = composer.indexOf('<div class="composer-context-bar">', actionsSlot)
  const rightSlot = composer.indexOf('<template #actions-right>')
  const model = composer.indexOf('class="action-btn dropdown-btn model-trigger"', rightSlot)
  assert.ok(actionsSlot > 0 && plus > actionsSlot && plus < contextBar, '加号应在控件栏左侧')
  assert.match(chatInput, /<slot name="actions-right"><\/slot>/, '发送按钮前应开放右侧插槽')
  assert.ok(rightSlot > 0 && model > rightSlot, '模型选择应放在发送按钮旁')
  assert.doesNotMatch(composer, /margin: 0 auto 10px;[\s\S]{0,80}max-width: 750px/, '控件栏不应再独占输入区上方')

  // AionUi 风格：图标本身区分产物，无文字标签；同类产物按位置轮换图标与颜色
  assert.doesNotMatch(composer, /creation-chip-name/, '不应有文字标签，靠图标区分')
  assert.match(composer, /\[Sparkles, Wand2, Brain, Compass, Zap, Bot\]/, '同类 Skill 用图标池轮换')
  assert.match(composer, /pool\[index % pool\.length\]/, '图标按位置轮换避免撞车')
  assert.match(composer, /tone-\$\{\(index % 6\) \+ 1\}/, '颜色按位置轮换')

  const start = composer.indexOf('/* ---------- 创造模式：AionUi 风格彩色图标带')
  const end = composer.indexOf('/* ---------- 输入框按钮', start)
  assert.ok(start > 0 && end > start, '未找到图标带样式段')
  const styles = composer.slice(start, end)
  assert.doesNotMatch(styles, /#[0-9a-fA-F]{3,8}\b/, '图标带样式不应有硬编码颜色')
  assert.match(styles, /var\(--creation-tone-\d\)/, '图标颜色走令牌')
  assert.match(styles, /var\(--creation-tone-\d-soft\)/, '图标底色走令牌')
  assert.match(styles, /var\(--radius-md\)/)
  assert.match(styles, /var\(--bg-secondary\)/)
  assert.match(styles, /var\(--border-color\)/)

  // 色板令牌：亮暗两套、键集对称
  const vars = read('src/assets/styles/variables.css')
  for (let tone = 1; tone <= 6; tone++) {
    assert.ok(vars.includes(`--creation-tone-${tone}:`), `缺少亮色令牌 ${tone}`)
    assert.ok(vars.includes(`--creation-tone-${tone}-soft:`), `缺少亮色底色令牌 ${tone}`)
  }
  const darkStart = vars.indexOf("[data-theme='dark']")
  const dark = vars.slice(darkStart)
  for (let tone = 1; tone <= 6; tone++) {
    assert.ok(dark.includes(`--creation-tone-${tone}:`), `暗色缺少令牌 ${tone}`)
    assert.ok(dark.includes(`--creation-tone-${tone}-soft:`), `暗色缺少底色令牌 ${tone}`)
  }

  for (const key of [
    'creationStripLabel', 'creationTypeSkill', 'creationTypePlugin', 'creationTypeMcp',
    'creationTypeTool', 'creationTypeDraft', 'creationDraftHint', 'creationEmpty', 'creationAdd'
  ]) {
    assert.ok(zh.includes(`"${key}"`), `中文缺少 ${key}`)
    assert.ok(en.includes(`"${key}"`), `英文缺少 ${key}`)
  }
})
