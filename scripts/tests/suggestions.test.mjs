import test from 'node:test'
import assert from 'node:assert/strict'
import { parseSuggestions } from '../../src-electron/suggestions.js'

test('解析标准 JSON 数组并保留顺序', () => {
  assert.deepEqual(
    parseSuggestions('["把第2条改成4小时","导出成表格","继续分析下一个项目"]'),
    ['把第2条改成4小时', '导出成表格', '继续分析下一个项目']
  )
})

test('容忍 Markdown 代码块与前后说明文字', () => {
  const raw = '好的，建议如下：\n```json\n["查看未报工记录", "按项目分组统计"]\n```\n希望有帮助'
  assert.deepEqual(parseSuggestions(raw), ['查看未报工记录', '按项目分组统计'])
})

test('最多返回 3 条并过滤空项、重复项和超长项', () => {
  const raw = JSON.stringify([
    '查看未报工记录',
    '查看未报工记录 ',
    '',
    'a'.repeat(60),
    '生成周报',
    '导出 Excel',
    '换一个模型回答'
  ])
  assert.deepEqual(parseSuggestions(raw), ['查看未报工记录', '生成周报', '导出 Excel'])
})

test('JSON 解析失败时回退到编号列表', () => {
  assert.deepEqual(
    parseSuggestions('1. 查看明细\n2. 重新生成\n3. 保存为笔记'),
    ['查看明细', '重新生成', '保存为笔记']
  )
})

test('非法输入返回空数组', () => {
  assert.deepEqual(parseSuggestions(null), [])
  assert.deepEqual(parseSuggestions(''), [])
  assert.deepEqual(parseSuggestions('{"a":1}'), [])
})
