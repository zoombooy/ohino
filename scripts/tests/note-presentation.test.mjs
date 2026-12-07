import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = process.cwd()
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8')

test('演示文档生成：update_note 成功即完成，不依赖 chat-done', () => {
  const source = read('src/views/note/NoteEditor.vue')
  const start = source.indexOf('const generateMarpContent = async () => {')
  const end = source.indexOf('const showToolbarOverflow', start)
  assert.ok(start > 0 && end > start, '应能定位 generateMarpContent')
  const fn = source.slice(start, end)

  assert.match(fn, /electronService\.listen\('agent-tool-result'/, '应监听工具结果事件')
  assert.match(fn, /event\.payload\.toolName !== 'update_note'/, '应只认 update_note')
  assert.match(fn, /event\.payload\.status !== 'success'/, '应只认成功结果')
  assert.match(fn, /noteMatches/, '应校验目标笔记，避免误收其他写入')
  assert.match(fn, /succeed\(\)/, '成功后应进入演示模式')
})

test('演示文档生成：有超时兜底且幂等收口', () => {
  const source = read('src/views/note/NoteEditor.vue')
  assert.match(source, /MARP_GENERATE_TIMEOUT_MS\s*=\s*\d+/, '应定义超时时间')
  assert.match(source, /marpTimeoutId = setTimeout\(/, '应设置超时定时器')
  assert.match(source, /clearTimeout\(marpTimeoutId\)/, '收口时应清理定时器')
  assert.match(source, /if \(!finish\(\)\) return/, 'finish 应幂等，避免重复弹窗')
  assert.match(source, /if \(!result\) fail\('invoke'/, 'invoke 返回 null 也应按失败处理')
})

test('演示文档生成：marp-slide 技能入口文件可被同步', () => {
  const skill = read('public/skills/marp-slide/SKILL.md')
  assert.match(skill, /^---\r?\nname: marp-slide\r?\n/, '应包含标准 front matter')
  assert.match(skill, /description:/, '应包含技能描述，便于 Agent 识别')
  assert.match(skill, /Marp/, '正文应包含 Marp 编写规范')
})

test('演示文档生成：超时文案双语齐全', () => {
  const editor = read('src/views/note/NoteEditor.vue')
  const zh = JSON.parse(read('src/i18n/locales/zh-CN/note.json'))
  const en = JSON.parse(read('src/i18n/locales/en-US/note.json'))
  assert.equal(zh.presentation.generateTimeout, '演示文档生成超时，请重试')
  assert.equal(en.presentation.generateTimeout, 'Presentation generation timed out. Please try again.')
  assert.match(editor, /note\.presentation\.generateTimeout/, 'UI 应引用超时文案')
})

test('点阵加载：使用设计令牌并尊重减少动效', () => {
  const loader = read('src/views/note/DotGridLoader.vue')
  assert.match(loader, /var\(--text-tertiary/, '颜色应走设计令牌')
  assert.match(loader, /var\(--radius-pill/, '圆角应走设计令牌')
  assert.match(loader, /@media \(prefers-reduced-motion: reduce\)/, '应尊重减少动效')
  assert.match(loader, /animation: none !important/, '减少动效时应给出明确静态终态')
  assert.doesNotMatch(loader, /#[0-9a-fA-F]{3,8}|rgba?\(/, '不应硬编码颜色（令牌 fallback 除外仅 tertiary）')
})

test('点阵加载：两处生成等待态已替换转圈', () => {
  const editor = read('src/views/note/NoteEditor.vue')
  const presentation = read('src/views/note/MarpPresentation.vue')
  assert.match(editor, /import DotGridLoader from '\.\/DotGridLoader\.vue'/, '编辑器应导入点阵组件')
  assert.match(editor, /<DotGridLoader variant="inline" \/>[\s\S]{0,80}note\.presentation\.generating/, '确认弹窗生成态应使用点阵')
  assert.match(presentation, /import DotGridLoader from '\.\/DotGridLoader\.vue'/, '演示页应导入点阵组件')
  assert.match(presentation, /<DotGridLoader variant="stage" \/>[\s\S]{0,120}note\.presentation\.(loading|generating)/, '演示页加载/生成态应使用点阵')
  assert.doesNotMatch(presentation, /Loader2/, '不应再残留旧转圈图标')
})
