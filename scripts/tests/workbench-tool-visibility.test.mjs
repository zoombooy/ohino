import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'fs'
import { filterVisibleTools, toolVisibilitySignature } from '../../src-electron/agent/tools/visibility.js'
import { buildHarnessToolManifest } from '../../src-electron/harness/toolBridge.js'

const defs = [
  { name: 'get_notes', meta: { exposedViaMcp: true } },
  { name: 'list_workbench_systems', meta: { exposedViaMcp: true, group: 'workbench' } },
  { name: 'invoke_workbench_capability', meta: { exposedViaMcp: true, group: 'workbench', requireApproval: false } }
]

test('无工作台系统：workbench 工具组整组隐藏，核心工具保留', () => {
  const visible = filterVisibleTools(defs, { workbenchConnectorCount: 0 })
  assert.deepEqual(visible.map(d => d.name), ['get_notes'])
})

test('有工作台系统：workbench 工具组全部可见', () => {
  const visible = filterVisibleTools(defs, { workbenchConnectorCount: 2 })
  assert.equal(visible.length, 3)
  assert.ok(visible.some(d => d.name === 'invoke_workbench_capability'))
})

test('未分组工具不受影响；空定义安全', () => {
  const custom = [{ name: 'custom', meta: {} }, { name: 'wb', meta: { group: 'workbench' } }]
  assert.deepEqual(filterVisibleTools(custom, { workbenchConnectorCount: 0 }).map(d => d.name), ['custom'])
  assert.deepEqual(filterVisibleTools([], { workbenchConnectorCount: 1 }), [])
})

test('可见性签名随连接器数量变化，用于 Harness 热重载判定', () => {
  const a = toolVisibilitySignature({ workbenchConnectorCount: 0 })
  const b = toolVisibilitySignature({ workbenchConnectorCount: 1 })
  assert.notEqual(a, b)
  assert.equal(a, toolVisibilitySignature({ workbenchConnectorCount: 0 }))
})

test('Harness manifest 只暴露过滤后且 exposedViaMcp 的工具，审批列表一致', () => {
  const visible = filterVisibleTools(defs, { workbenchConnectorCount: 0 })
  const manifest = buildHarnessToolManifest(visible, { serverName: 'o-hino' })
  assert.equal(manifest.toolCount, 1)
  assert.deepEqual(manifest.tools.map(t => t.name), ['mcp__o-hino__get_notes'])
  assert.deepEqual(manifest.approvalTools, [])

  const withWorkbench = filterVisibleTools(defs, { workbenchConnectorCount: 1 })
  const full = buildHarnessToolManifest(withWorkbench, { serverName: 'o-hino' })
  assert.equal(full.toolCount, 3)
  assert.ok(full.tools.some(t => t.name === 'mcp__o-hino__list_workbench_systems'))
})

test('分组标记覆盖：workbenchOps 里全部工作台工具均标记 group=workbench', () => {
  // 用源码文本做静态守卫，防止新加工具忘记打标记导致无系统时仍占用上下文。
  const src = fs.readFileSync('src-electron/agent/tools/builtin/workbenchOps.js', 'utf8')
  const metaLines = src.match(/meta: \{[^}]*\}/g) || []
  assert.ok(metaLines.length >= 7, `工作台工具数异常: ${metaLines.length}`)
  for (const line of metaLines) {
    assert.match(line, /group: 'workbench'/, `缺少分组标记: ${line}`)
  }
})
