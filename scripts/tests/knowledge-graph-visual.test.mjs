import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setDataDir, initDb, closeDb, queryAllRaw } from '../../src-electron/db.js'
import { setDataDir as setConfigDataDir } from '../../src-electron/config.js'
import { rebuildKnowledgeGraph, getKnowledgeGraphVisual, getKnowledgeGraphAliases } from '../../src-electron/knowledge-graph/service.js'
import {
  LAYERS, layerOf, layout2d, layout3d, pathLabels
} from '../../src-electron/knowledge-graph/layout.js'

function insertFixture(now) {
  queryAllRaw(
    `INSERT INTO dataquery_datasources (id, name, driverId, host, port, database, username, passwordEnc, schemaWhitelist,
      options, enabled, tableCount, columnCount, scanStatus, lastScanAt, lastScanError, testStatus, testedAt, createdAt, updatedAt)
      VALUES ('ds1', '现场库', 'gaussdb', '127.0.0.1', 8017, 'yxzhdb', 'u', '', '[]', '{}', 1, 1, 1, 'ok', ?, '', '', '', ?, ?)`,
    [now, now, now]
  )
  queryAllRaw(
    `INSERT INTO dataquery_tables (id, datasourceId, schemaName, tableName, kind, comment, rowCount, primaryKey, foreignKeys,
      columnCount, fingerprint, businessName, description, synonyms, tags, ignored, scannedAt, createdAt, updatedAt)
      VALUES ('t1', 'ds1', 'yxyth_yj', 't_check_plan', 'table', '检查计划说明', 100, '[]', '[]', 1, '', '检查计划表', '', '[]', '[]', 0, ?, ?, ?)`,
    [now, now, now]
  )
  queryAllRaw(
    `INSERT INTO dataquery_columns (id, tableId, datasourceId, columnName, dataType, nullable, defaultValue, comment, position,
      isPrimaryKey, primaryKeyPosition, inferredRole, businessName, description, synonyms, enumValues, role, sensitive)
      VALUES ('c1', 't1', 'ds1', 'plan_code', 'text', 0, NULL, '计划编号', 1, 1, 1, '', '计划编号', '', '[]', '[]', '', 0)`,
    []
  )
  queryAllRaw(
    `INSERT INTO dataquery_terms (id, datasourceId, kind, name, aliases, definition, unit, tables, notes, enabled, createdAt, updatedAt)
      VALUES ('term1', 'ds1', 'metric', '专项检查', '["巡检"]', '专项检查口径', '', '["plan_code"]', '', 1, ?, ?)`,
    [now, now]
  )
}

test('可视化布局：分层坐标唯一且路径可转成标签', () => {
  const nodes = [
    { id: 't1', kind: 'term' }, { id: 'tb1', kind: 'table' },
    { id: 'c1', kind: 'column' }, { id: 'd1', kind: 'document' }
  ]
  const pos = layout2d(nodes, { width: 900, height: 600 })
  assert.equal(pos.size, 4)
  assert.equal(layerOf('term').id, 'concept')
  assert.equal(layerOf('table').id, 'physical')
  assert.equal(layerOf('example').id, 'evidence')
  assert.ok(pos.get('t1').x < pos.get('tb1').x)
  assert.equal(LAYERS.length, 3)

  const pos3d = layout3d(nodes)
  assert.equal(pos3d.size, 4)
  assert.equal(pos3d.get('t1').x, -26)
  assert.equal(pos3d.get('tb1').x, 0)
  assert.equal(pos3d.get('d1').x, 26)

  assert.equal(
    pathLabels(['t1', 'tb1'], new Map([['t1', { label: '专项检查' }], ['tb1', { label: '检查计划表' }]])),
    '专项检查 → 检查计划表'
  )
})

test('可视化只读查询：overview 返回分层节点和边，focus 返回路径', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kg-visual-'))
  const now = new Date().toISOString()
  try {
    setDataDir(dir)
    setConfigDataDir(dir)
    await initDb()
    insertFixture(now)
    rebuildKnowledgeGraph({ maxDocs: 10 })

    const overview = getKnowledgeGraphVisual({ mode: 'overview', limit: 50, perKind: 10 })
    assert.equal(overview.mode, 'overview')
    assert.ok(overview.nodes.length >= 2)
    assert.ok(overview.edges.length >= 1)
    assert.ok(overview.nodes.every(node => typeof node.displayName === 'string' && node.displayName))
    assert.ok(overview.nodes.some(node => node.kind === 'term'))
    assert.ok(overview.stats.nodes >= 3)

    const focus = getKnowledgeGraphVisual({ mode: 'focus', query: '专项检查', hops: 1, limit: 20 })
    assert.equal(focus.mode, 'focus')
    assert.ok(focus.seeds.length >= 1)
    assert.ok(focus.nodes.length >= 2)
    assert.ok(focus.nodes.some(node => node.depth >= 1 && node.path?.length))
    // 字段节点应显示中文注释，技术名退为副标签
    const column = focus.nodes.find(node => node.kind === 'column')
    if (column) {
      assert.equal(column.displayName, '计划编号')
      assert.match(column.subtitle, /^plan_code/)
    }

    const term = focus.nodes.find(node => node.kind === 'term')
    if (term) assert.ok(getKnowledgeGraphAliases(term.id).some(item => item.alias === '巡检'))
  } finally {
    closeDb()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
