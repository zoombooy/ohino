import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs'
import path from 'node:path'

const root = process.cwd()
const read = relative => fs.readFileSync(path.join(root, relative), 'utf8')

test('全局设计令牌：颜色/阴影双主题覆盖，尺寸令牌保持兼容', () => {
  const css = read('src/assets/styles/variables.css')
  const darkAt = css.indexOf("[data-theme='dark']")
  assert.ok(darkAt > 0, '缺少暗色主题区块')
  const light = css.slice(0, darkAt)
  const dark = css.slice(darkAt)

  // 颜色与阴影会随主题反转，必须两套都定义
  const colorTokens = [
    '--bg-primary', '--bg-secondary', '--bg-surface', '--bg-sunken', '--bg-elevated',
    '--bg-hover', '--bg-active',
    '--text-primary', '--text-secondary', '--text-tertiary',
    '--border-color', '--border-strong',
    '--accent-color', '--accent-hover', '--accent-soft', '--accent-light', '--focus-color',
    '--on-accent',
    '--state-info', '--state-success', '--state-warning', '--state-danger', '--state-neutral',
    '--state-info-soft', '--state-success-soft', '--state-warning-soft', '--state-danger-soft',
    '--badge-bg', '--badge-fg',
    '--shadow-xs', '--shadow-sm', '--shadow-md', '--shadow-drawer', '--focus-ring'
  ]
  for (const token of colorTokens) {
    assert.match(light, new RegExp(`${token}\\s*:`), `亮色缺少 ${token}`)
    assert.match(dark, new RegExp(`${token}\\s*:`), `暗色缺少 ${token}`)
  }

  // 尺寸/字阶/间距/层级与主题无关，定义在 :root 即可
  const scaleTokens = [
    '--radius-xs', '--radius-sm', '--radius-md', '--radius-lg', '--radius-pill',
    '--fs-2xs', '--fs-xs', '--fs-sm', '--fs-base', '--fs-md', '--fs-2xl',
    '--fw-normal', '--fw-medium', '--fw-semibold',
    '--sp-1', '--sp-2', '--sp-8', '--ease-standard', '--dur-fast', '--z-drawer',
    '--content-radius', '--sidebar-width', '--tab-bar-height'
  ]
  for (const token of scaleTokens) {
    assert.match(light, new RegExp(`${token}\\s*:`), `缺少 ${token}`)
  }
})

test('基础样式：键盘焦点可见、等宽数字、尊重减少动效', () => {
  const main = read('src/assets/styles/main.css')
  assert.match(main, /button:focus-visible/)
  assert.match(main, /outline:\s*2px solid var\(--focus-color/)
  assert.doesNotMatch(main, /outline:\s*none\s*!important/)
  assert.match(main, /font-variant-numeric:\s*tabular-nums/)
  assert.match(main, /"PingFang SC"/)
  assert.match(main, /prefers-reduced-motion/)
})

test('共用基础类：按钮 / 输入 / chip / 徽章统一走设计令牌并真实落地', () => {
  const main = read('src/assets/styles/main.css')
  for (const cls of ['.ui-btn', '.ui-btn--primary', '.ui-btn--ghost', '.ui-btn--sm', '.ui-input', '.ui-chip', '.ui-badge']) {
    assert.ok(main.includes(`${cls} {`), `缺少共用类 ${cls}`)
  }
  assert.match(main, /--badge-bg/)
  assert.match(main, /--on-accent/)
  // 定义后不能闲置：知识洞察与任务抽屉都要实际使用
  const view = read('src/views/knowledge/KnowledgeGraphView.vue')
  assert.match(view, /ui-btn/)
  assert.match(view, /ui-input/)
  assert.match(view, /ui-badge/)
  assert.match(view, /ui-chip/)
  assert.match(read('src/components/layout/TaskHubDrawer.vue'), /ui-chip/)
})

test('知识洞察：颜色只表达状态，分类徽章统一中性，指标收敛为轻量摘要条', () => {
  const view = read('src/views/knowledge/KnowledgeGraphView.vue')
  assert.doesNotMatch(view, /\.file-badge\.(pdf|word|sheet|slide|text)\s*\{/)
  assert.doesNotMatch(view, /\.stat-icon\.(docs|concept|field|evidence)\s*\{/)
  assert.match(view, /--state-warning-soft/)
  assert.match(view, /stat-strip/)
  assert.match(view, /stat-item/)
  assert.match(view, /confirmRebuild/)
  assert.match(view, /font-variant-numeric:\s*tabular-nums/)
  // 图例形状与 SVG 节点一致（概念=空心圆，文档=描边矩形）
  assert.match(view, /legend-shape/)
  assert.doesNotMatch(view, /legend-dot/)
})

test('知识洞察微调：tab 唯一标识，无同名标题与隐藏死文案', () => {
  const view = read('src/views/knowledge/KnowledgeGraphView.vue')
  const zh = JSON.parse(read('src/i18n/locales/zh-CN/knowledgeGraph.json'))
  const en = JSON.parse(read('src/i18n/locales/en-US/knowledgeGraph.json'))
  assert.doesNotMatch(view, /pane-head h2/)                       // 不再叠加与 tab 同名的面板标题
  assert.doesNotMatch(view, /filter-title/)                       // 清掉显示「刷新」的隐藏死标题
  assert.match(view, /v-if="!cards\.length" class="filter-foot"/) // 空态引导只在无文档时出现
  assert.match(view, /'is-empty'/)                                // 计数为 0 的筛选项弱化
  assert.match(view, /paint-order: stroke/)                       // 图谱标签 halo，避免被连线压住
  assert.ok(zh.graph.title && en.graph.title)                     // tab 仍复用 graph.title
  assert.ok(!zh.tab.graph && !en.tab.graph)                       // 未使用的 tab.graph 死键已清理
})

test('治理态：占满内容区，双列表单不再被窄栏压成竖排', () => {
  const view = read('src/views/knowledge/KnowledgeGraphView.vue')
  assert.match(view, /'is-governance': tab === 'governance'/)
  assert.match(view, /\.kg-page\.is-governance \.insight-split \{ grid-template-columns: 1fr; \}/)
  assert.match(view, /\.kg-page\.is-governance \.insight-left \{ display: none; \}/)
  assert.match(view, /\.gov-card-head > div \{ min-width: 0; \}/)
})

test('任务抽屉：状态点语义化并带文字标签', () => {
  const drawer = read('src/components/layout/TaskHubDrawer.vue')
  assert.match(drawer, /statusLabel/)
  assert.match(drawer, /hub-state/)
  assert.match(drawer, /--state-warning/)
  assert.match(drawer, /--state-danger/)
  assert.doesNotMatch(drawer, /#c2c7d0|#e0a33a|#3aa675|#d9534f/)
})

test('空态：提供可执行的下一步引导', () => {
  const empty = read('src/views/knowledge/components/EmptyState.vue')
  const content = read('src/views/knowledge/components/KbMainContent.vue')
  assert.match(empty, /hint/)
  assert.match(empty, /empty-hint/)
  assert.match(content, /hint="拖入文件即可导入/)
})

test('图标体系：导航与知识库统一 lucide 线性，清除汉字 / 符号图标与彩色硬编码', () => {
  const menu = read('src/config/menu.js')
  const tabBar = read('src/components/layout/TabBar.vue')
  const view = read('src/views/knowledge/KnowledgeGraphView.vue')
  const kgIcons = read('src/views/knowledge/components/icons.js')
  const mainContent = read('src/views/knowledge/components/KbMainContent.vue')
  const empty = read('src/views/knowledge/components/EmptyState.vue')

  // 侧栏 / Tab 不再引用旧的实心填充自定义图标；icon 字符串 key 保持不变
  assert.doesNotMatch(menu, /@\/components\/icons\//)
  assert.doesNotMatch(tabBar, /@\/components\/icons\//)
  assert.match(menu, /lucide-vue-next/)
  assert.match(menu, /icon: 'OfficeIcon'/)
  assert.match(tabBar, /NotebookPen/)
  assert.match(tabBar, /BookOpen/)

  // 洞察页：汉字 / Unicode 符号图标全部换成 lucide 线性图标
  assert.match(view, /from 'lucide-vue-next'/)
  for (const symbol of ['文', '概', '段', '⌕', '▤', '◇', '×', '↗']) {
    assert.doesNotMatch(view, new RegExp(`>${symbol}<`), `洞察页仍残留符号图标 ${symbol}`)
  }
  assert.match(view, /<FileText/)
  assert.match(view, /<Search/)
  assert.match(view, /<Network/)

  // 文件类型图标：统一中性令牌，零彩色 hex
  assert.match(kgIcons, /lucide-vue-next/)
  assert.match(kgIcons, /--badge-bg/)
  assert.match(kgIcons, /--border-strong/)
  assert.doesNotMatch(kgIcons, /#[0-9A-Fa-f]{6}/)

  // 文件管理页：工具栏内联 SVG 收敛为 lucide；列表不再按类型上色
  assert.match(mainContent, /from 'lucide-vue-next'/)
  assert.match(mainContent, /<Sparkles/)
  assert.match(mainContent, /<Upload/)
  assert.doesNotMatch(mainContent, /&\.folder \{ color: #1560F7/)

  // 空态同样使用 lucide
  assert.match(empty, /lucide-vue-next/)
})

test('治理页收尾：空态紧凑统一、卡片按内容排列、滚动条走设计令牌', () => {
  const view = read('src/views/knowledge/KnowledgeGraphView.vue')
  const main = read('src/assets/styles/main.css')
  assert.match(view, /\.gov-grid \{[^}]*align-items: start;/, '两列不应强行等高')
  assert.match(view, /\.gov-card \{[^}]*padding: 12px 14px;/, '卡片内边距收紧')
  assert.match(view, /\.gov-empty \{[^}]*min-height: 32px;/, '三张空态卡高度一致')
  assert.match(view, /\.gov-empty::before/, '空态使用中性圆点')
  assert.doesNotMatch(view, /\.gov-empty \{[^}]*padding: 16px 0;/)
  assert.match(main, /::-webkit-scrollbar-thumb \{ background: var\(--border-strong\)/, '滚动条跟随令牌')
  assert.match(main, /::-webkit-scrollbar-track \{ background: transparent;/)
})
