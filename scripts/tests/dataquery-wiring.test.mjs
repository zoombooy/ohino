import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

// 接线一致性：这些位置必须成对修改，漏掉任何一处功能都会“看起来写完了但跑不通”。
// 用源码做静态守卫，不需要启动 Electron。

const read = relative => fs.readFileSync(path.join(process.cwd(), relative), 'utf8')

test('IPC：主进程注册的 dataquery 命令与 preload 放行的通道一一对应', () => {
  const registered = [...read('src-electron/commands.js').matchAll(/ipcMain\.handle\('(dataquery_[a-z_]+)'/g)].map(match => match[1])
  const allowed = [...new Set([...read('preload.cjs').matchAll(/'(dataquery_[a-z_]+)'/g)].map(match => match[1]))]
  assert.ok(registered.length >= 20, `命令数量异常: ${registered.length}`)
  assert.deepEqual([...registered].sort(), [...allowed].sort(), '命令注册与 preload 白名单必须同步')
})

test('IPC：每个 dataquery 命令都经过统一的失败包装，不向前端抛异常', () => {
  const source = read('src-electron/commands.js')
  const block = source.slice(source.indexOf('===== 智能问数'), source.indexOf("ipcMain.handle('get_notes'"))
  const handlers = [...block.matchAll(/ipcMain\.handle\('(dataquery_[a-z_]+)',\s*(\w+)/g)]
  assert.equal(handlers.length, [...block.matchAll(/ipcMain\.handle\('dataquery_/g)].length, '每条命令都应匹配到')
  for (const [, name, wrapper] of handlers) {
    assert.ok(['dq', 'dqWithHarnessSync'].includes(wrapper), `${name} 必须使用统一包装（当前: ${wrapper}）`)
  }
})

test('i18n：问数页面用到的文案键在中英两份文件里都存在，且两份键集合一致', () => {
  const load = locale => JSON.parse(read(`src/i18n/locales/${locale}/dataquery.json`))
  const zh = load('zh-CN')
  const en = load('en-US')
  const PREFIX = 'dataquery.'
  const lookup = (obj, key) => key.slice(PREFIX.length).split('.').reduce((node, part) => node?.[part], obj)
  const flat = (obj, prefix = '') => Object.entries(obj).flatMap(([key, value]) => (
    value && typeof value === 'object' ? flat(value, `${prefix}${key}.`) : [`${prefix}${key}`]
  ))

  const files = [
    'src/views/dataquery/DataQueryView.vue',
    ...fs.readdirSync(path.join(process.cwd(), 'src/views/dataquery/components')).map(name => `src/views/dataquery/components/${name}`)
  ]
  const defined = new Set(flat(zh))
  for (const file of files) {
    const source = read(file)
    // 静态键：t('dataquery.x.y')，以及菜单/页签这类通过常量再交给 t() 的键
    for (const match of source.matchAll(/'(dataquery\.[A-Za-z.]+)'/g)) {
      const key = match[1].slice(PREFIX.length)
      assert.ok(defined.has(key), `${path.basename(file)} 引用了不存在的文案键: ${match[1]}`)
    }
    // 模板与脚本里不允许出现未走 i18n 的用户可见中文
    for (const [index, line] of source.split('\n').entries()) {
      const isComment = /^\s*(\/\/|\/\*|\*|<!--)/.test(line)
      const hasTemplateText = />[^<{]*[\u4e00-\u9fff][^<]*</.test(line)
      assert.ok(isComment || !hasTemplateText, `${path.basename(file)}:${index + 1} 模板里有未走 i18n 的中文: ${line.trim().slice(0, 60)}`)
    }
  }
  assert.deepEqual(flat(en), flat(zh), 'zh-CN 与 en-US 的文案键必须一致，缺一会显示 key')
  // 设置页的功能模块文案：SettingsModules 用 settings.<key>Module 取标题
  for (const locale of ['zh-CN', 'en-US']) {
    const settings = JSON.parse(read(`src/i18n/locales/${locale}/settings.json`))
    assert.ok(settings.dataqueryModule, `${locale} 缺少 settings.dataqueryModule`)
    assert.ok(settings.dataqueryModuleDesc, `${locale} 缺少 settings.dataqueryModuleDesc`)
  }

  // 聊天界面的工具调用卡片：每个问数工具都要有友好文案，否则会显示成“调用 db_query”
  const card = read('src/components/chat/ToolCallSection.vue')
  const suffixesOf = name => Object.fromEntries(
    [...card.slice(card.indexOf(`const ${name} = {`)).split('}')[0].matchAll(/(\w+): '(\w+)'/g)].map(match => [match[1], match[2]])
  )
  const tools = suffixesOf('DATAQUERY_TOOLS')
  const args = suffixesOf('DATAQUERY_ARGS')
  const registered = [...read('src-electron/agent/tools/builtin/dataQueryOps.js').matchAll(/name: '(db_[a-z_]+)'/g)].map(match => match[1])
  assert.deepEqual(Object.keys(tools).sort(), [...registered].sort(), '每个已注册的问数工具都应登记显示文案')
  for (const [group, map] of [['tool', tools], ['arg', args]]) {
    for (const suffix of Object.values(map)) {
      assert.equal(typeof zh[group]?.[suffix], 'string', `zh-CN 缺少 dataquery.${group}.${suffix}`)
      assert.equal(typeof en[group]?.[suffix], 'string', `en-US 缺少 dataquery.${group}.${suffix}`)
    }
  }
})

test('向导测试按钮：连接信息步骤的按钮调用临时配置测试命令', () => {
  const wizard = read('src/views/dataquery/components/DatasourceWizard.vue')
  assert.match(wizard, /@click="testConnection"/, '向导应有测试连接按钮')
  assert.match(wizard, /invoke\('dataquery_test_config', buildPayload\(\)\)/, '测试按钮应调用临时配置测试命令')
  assert.match(wizard, /invoke\('dataquery_save', buildPayload\(\)\)/, '保存与测试应共用同一份参数')
  assert.match(wizard, /watch\(form,[\s\S]{0,120}connTestOk\.value = ''/, '参数变化后应清空旧测试结果')
})

test('前端入口：路由、侧边栏菜单、功能模块开关三处都登记了 dataquery', () => {
  assert.match(read('src/router/index.js'), /path: '\/dataquery'[\s\S]{0,80}views\/dataquery\/DataQueryView\.vue/)
  const menu = read('src/config/menu.js')
  assert.match(menu, /\{ key: 'dataquery', path: '\/dataquery',[^}]*i18nKey: 'dataquery\.title'/)
  const store = read('src/store/modules/app.js')
  // 默认状态与 setter 都要有，否则用户关掉后无法恢复、或恢复配置时被丢弃
  assert.equal((store.match(/dataquery: true/g) || []).length, 1, 'sidebarModules 默认值应包含 dataquery')
  assert.equal((store.match(/dataquery: modules\.dataquery !== false/g) || []).length, 1, 'setSidebarModules 应保留 dataquery')
})

test('打包白名单：新增的运行时文件都在 package.json 的 build.files 覆盖范围内', () => {
  const pkg = JSON.parse(read('package.json'))
  const files = pkg.build.files
  assert.ok(files.includes('src-electron/**/*'), 'src-electron 整体打包（含 dataquery/ 与 harness 桥接层）')
  assert.ok(files.includes('plugins/**/*'), '内置插件随应用打包')
  assert.ok(files.includes('dist/**/*'), '前端构建产物')
  for (const required of [
    'src-electron/dataquery/sqlGuard.js',
    'src-electron/dataquery/service.js',
    'src-electron/dataquery/drivers/sqliteWorker.js',
    'src-electron/harness/dataQueryBridge.js',
    'plugins/o-hino-dataquery/index.js',
    'plugins/o-hino-dataquery/package.json',
    'public/skills/data-query/SKILL.md'
  ]) {
    assert.ok(fs.existsSync(path.join(process.cwd(), required)), `缺少文件: ${required}`)
  }
  // 仓库用 *.md 忽略全部 Markdown 再逐个放行：技能文件没有白名单的话，提交时会被悄悄丢掉，CI 构建里就没有这个技能
  assert.match(read('.gitignore'), /^!public\/skills\/\*\/SKILL\.md$/m, '.gitignore 需要放行内置技能的 SKILL.md')
})
