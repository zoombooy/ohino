import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs'
import path from 'node:path'
import { decorateVisualNode, buildConceptOverview, relationLabel } from '../../src-electron/knowledge-graph/view-model.js'

const root = process.cwd()
const read = relative => fs.readFileSync(path.join(root, relative), 'utf8')

test('图谱可视化与治理：IPC、preload 白名单、路由、菜单与 i18n 接线完整', () => {
  const commands = read('src-electron/commands.js')
  const preload = read('preload.cjs')
  const router = read('src/router/index.js')
  const menu = read('src/config/menu.js')
  const appStore = read('src/store/modules/app.js')
  const listView = read('src/views/knowledge/KnowledgeList.vue')
  const mainContent = read('src/views/knowledge/components/KbMainContent.vue')
  const session = read('src/utils/tabSession.js')
  const view = read('src/views/knowledge/KnowledgeGraphView.vue')
  const appVue = read('src/App.vue')
  const tabBar = read('src/components/layout/TabBar.vue')
  const drawer = read('src/components/layout/TaskHubDrawer.vue')
  const kgService = read('src-electron/knowledge-graph/service.js')
  const ragIndex = read('src-electron/rag/index.js')
  const zh = JSON.parse(read('src/i18n/locales/zh-CN/knowledgeGraph.json'))
  const en = JSON.parse(read('src/i18n/locales/en-US/knowledgeGraph.json'))

  const commandsList = [
    'knowledge_graph_visual', 'knowledge_graph_aliases',
    'knowledge_docs_list', 'knowledge_docs_detail', 'knowledge_docs_export',
    'rag_index_status', 'task_hub_list',
    'kg_governance_status', 'kg_governance_query', 'kg_governance_detect',
    'kg_governance_record_fact', 'kg_governance_review', 'kg_governance_merge'
  ]
  for (const command of commandsList) {
    assert.match(commands, new RegExp(`ipcMain\\.handle\\('${command}'`), `${command} 缺少 IPC 注册`)
    assert.match(preload, new RegExp(`'${command}'`), `${command} 缺少 preload 白名单`)
  }

  // 单一入口：旧图谱路径仅重定向回「知识库」，不再有独立菜单/Tab/模块开关
  assert.match(router, /redirect: '\/knowledge\?view=insight'/)
  assert.doesNotMatch(menu, /knowledgeGraph/)
  assert.doesNotMatch(appStore, /knowledgeGraph: true/)
  assert.match(session, /tab\.id === '\/knowledge-graph'/)
  assert.match(listView, /<KnowledgeGraphView/)
  assert.match(listView, /@open-insight="switchView\('insight'\)"/)
  assert.match(listView, /@back-to-files="switchView\('files'\)"/)
  assert.match(mainContent, /@click="\$emit\('open-insight'\)"/)
  assert.match(view, /embedded/)
  // 当前设计：文档是一等公民的卡片浏览，不再依赖力导向 / 3D / WebGL
  assert.match(view, /knowledge_docs_list/)
  assert.match(view, /knowledge_docs_detail/)
  assert.match(view, /doc-card/)
  assert.match(view, /file-badge/)
  assert.match(view, /evidence-card/)
  assert.match(view, /activeGroup/)
  assert.doesNotMatch(view, /WebGLRenderer|layout3d|threeHost|createForceLayout|requestAnimationFrame/)
  assert.match(view, /kg_governance_review/)
  assert.match(view, /window\.confirm/)
  // 文档与图谱并列：图谱由文档卡片派生，不使用问数元数据
  assert.match(view, /buildDocumentGraph/)
  assert.match(view, /radialLayout/)
  assert.match(view, /graph-svg/)
  assert.match(view, /onGraphNodeClick/)
  assert.match(view, /insight-split/)

  assert.equal(zh.title, '知识洞察')
  assert.equal(en.title, 'Knowledge insights')
  assert.equal(zh.embeddedTitle, '知识洞察')
  assert.equal(en.backToFiles, 'Back to files')
  assert.ok(zh.governance.detect)
  assert.ok(en.governance.conflicts)
  assert.ok(zh.filter.pdf)
  assert.ok(en.card.empty)
  assert.ok(zh.detail.evidence)
  assert.ok(zh.graph.title)
  assert.ok(en.graph.empty)

  // 收口 1：双链 Markdown 导出
  assert.match(view, /knowledge_docs_export/)
  assert.match(kgService, /exportDocumentGraphMarkdown/)
  assert.ok(zh.action.export)
  assert.ok(en.action.export)
  assert.ok(zh.notice.exported)

  // 收口 2：证据点回原文 + 事实失效历史
  assert.match(view, /openEvidence/)
  assert.match(view, /fact-timeline/)
  assert.match(kgService, /buildFactHistory/)
  assert.match(kgService, /evidenceWithPath/)
  assert.ok(zh.detail.factHistory)
  assert.ok(en.detail.superseded)

  // 收口 3：embedding 索引状态可见（原有自动清理逻辑不变，只摊开状态）
  assert.match(view, /rag_index_status/)
  assert.match(view, /index-status/)
  assert.match(ragIndex, /mode = 'hybrid'/)
  assert.ok(zh.index.model_changed)
  assert.ok(en.index.ok)

  // 收口 4：检索模式 local / global / hybrid
  assert.match(view, /searchMode/)
  assert.match(view, /mode-select/)
  assert.match(kgService, /filterCards\(cards, \{ keyword, group, mode \}\)/)
  assert.match(ragIndex, /mode !== 'local'/)
  assert.ok(zh.search.mode.global)
  assert.ok(en.search.mode.hybrid)

  // 统一任务中枢：单一全局抽屉，不新增菜单 / Tab
  assert.match(appVue, /<TaskHubDrawer/)
  assert.match(appVue, /ohino:open-task-hub/)
  assert.match(tabBar, /ohino:open-task-hub/)
  assert.match(drawer, /task_hub_list/)
  assert.match(drawer, /ohino:task-resume/)
  assert.doesNotMatch(menu, /taskHub/)
  assert.doesNotMatch(router, /task-hub/)
})

test('图谱视图模型：概念优先且字段中文名优先于技术名', () => {
  const column = decorateVisualNode({
    id: 'c1', kind: 'column', label: 'plan_code', attrs: { columnName: 'plan_code', comment: '计划编号', dataType: 'text' }
  })
  assert.equal(column.displayName, '计划编号')
  assert.match(column.subtitle, /^plan_code/)

  const overview = buildConceptOverview({
    concepts: [{ id: 't1', kind: 'term', label: '专项检查', attrs: { definition: 'plan_sort_code = 2' } }],
    mapsTo: [{ id: 'e1', fromId: 't1', toId: 'c1', relation: 'maps_to' }],
    contains: [{ id: 'e2', fromId: 'tb1', toId: 'c1', relation: 'contains' }]
  })
  assert.equal(overview.nodes.length, 1)
  assert.equal(overview.tableRefs.length, 1)
  assert.ok(overview.edges.some(edge => edge.kind === 'link'))
  assert.equal(relationLabel('maps_to'), '映射字段')
})
