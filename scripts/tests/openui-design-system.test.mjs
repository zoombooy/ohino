import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { TYPE, SPACE, SEMANTIC, toneOf, isNumericCell, NUM_STYLE } from '../../src/ai/openui-theme.js'

const librarySrc = fs.readFileSync(new URL('../../src/ai/openui-library.js', import.meta.url), 'utf8')

test('字号阶梯拉开层级：主标题 > 正文 > 注释', () => {
  assert.ok(TYPE.display >= TYPE.h1 && TYPE.h1 > TYPE.h2 && TYPE.h2 > TYPE.body && TYPE.body > TYPE.label && TYPE.label > TYPE.caption,
    '字号必须严格递减，形成视觉层级')
  assert.ok(TYPE.display >= 26, '报告主标题要足够大')
  assert.ok(TYPE.caption <= 11, '注释字号要收敛')
})

test('区块间距大于元素内间距，形成分组而非堆叠', () => {
  assert.ok(SPACE.xl > SPACE.lg && SPACE.lg > SPACE.md && SPACE.md > SPACE.sm)
  assert.ok(SPACE.xl >= 20, '主容器 gap 要留足呼吸感')
  assert.match(librarySrc, /reportSurface/, 'Stack 必须使用统一报告容器样式')
})

test('语义色包含完整 tone 且都有低饱和背景', () => {
  for (const tone of ['accent', 'info', 'success', 'warning', 'danger', 'neutral']) {
    assert.ok(SEMANTIC[tone]?.fg && SEMANTIC[tone]?.bg && SEMANTIC[tone]?.line, `${tone} 三要素齐全`)
    assert.match(SEMANTIC[tone].bg, /rgba|var\(/, `${tone} 背景必须是低饱和或主题变量`)
  }
  assert.equal(toneOf('unknown'), SEMANTIC.neutral, '未知 tone 归入中性色，不抛错')
})

test('数字单元格识别：纯数字/千分位/百分号/负数，日期与编码不误判', () => {
  for (const v of [85, '85.8', '1,284', '-6.1', '73%', 0]) assert.equal(isNumericCell(v), true, `${v} 应识别为数字`)
  for (const v of ['2026-11-01', '0306000001', '禅城供电局', '95.2%/88.1%', null, undefined]) {
    assert.equal(isNumericCell(v), false, `${v} 不应识别为数字`)
  }
  assert.equal(NUM_STYLE.textAlign, 'right')
  assert.ok('fontVariantNumeric' in NUM_STYLE)
})

test('图表渲染包含坐标轴网格、刻度、图例，柱状图不再是裸柱', () => {
  assert.match(librarySrc, /stroke-dasharray/, '必须有水平网格线')
  assert.match(librarySrc, /text-anchor': 'end'/, '必须有 Y 轴刻度标签')
  assert.match(librarySrc, /function renderLegend/, '必须有图例渲染')
  assert.match(librarySrc, /renderLegend\(series, categories\)/, '柱状图必须调用图例')
  assert.match(librarySrc, /function niceMax/, '坐标轴必须取整齐上界')
})

test('主标题有强调竖条，指标卡有语义色左边条', () => {
  assert.match(librarySrc, /width: '3px'.*accent\.solid|accent\.solid.*width: '3px'/, '主标题竖条')
  assert.match(librarySrc, /borderLeft: `3px solid \$\{c\.solid\}/, 'Callout 语义左边条')
})

test('表格数字列右对齐，斑马纹，行数徽标', () => {
  assert.match(librarySrc, /numeric \? NUM_STYLE/, '表格单元格应用数字样式')
  assert.match(librarySrc, /ri % 2/, '表格斑马纹')
  assert.match(librarySrc, /rows\.length\} 行/, '表格标题带行数徽标')
})

test('组件数量与运行时 props 声明仍与白名单一致', () => {
  const componentCount = librarySrc.split('component: {').length - 1
  const declaredCount = librarySrc.split("props: ['props', 'renderNode']").length - 1
  assert.equal(componentCount, 14)
  assert.equal(declaredCount, componentCount)
})
