import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setDataDir, initDb, closeDb, queryAllRaw } from '../../src-electron/db.js'
import { setDataDir as setConfigDataDir } from '../../src-electron/config.js'
import { rebuildKnowledgeGraph, queryKnowledgeGraph, graphContextForText, getKnowledgeGraphStatus } from '../../src-electron/knowledge-graph/service.js'

function insertFixture(now) {
  queryAllRaw(
    `INSERT INTO dataquery_datasources (id, name, driverId, host, port, database, username, passwordEnc, schemaWhitelist,
      options, enabled, tableCount, columnCount, scanStatus, lastScanAt, lastScanError, testStatus, testedAt, createdAt, updatedAt)
      VALUES (?, ?, 'gaussdb', '127.0.0.1', 8017, 'yxzhdb', 'u', '', '[]', '{}', 1, 2, 1, 'ok', ?, '', '', '', ?, ?)`,
    ['ds1', '现场库', now, now, now]
  )
  for (const [id, tableName, businessName] of [
    ['t1', 't_check_plan', '检查计划表'],
    ['t2', 't_dispatch', '派工表']
  ]) {
    queryAllRaw(
      `INSERT INTO dataquery_tables (id, datasourceId, schemaName, tableName, kind, comment, rowCount, primaryKey, foreignKeys,
        columnCount, fingerprint, businessName, description, synonyms, tags, ignored, scannedAt, createdAt, updatedAt)
        VALUES (?, ?, 'yxyth_yj', ?, 'table', ?, 100, '[]', '[]', 1, '', ?, '', '[]', '[]', 0, ?, ?, ?)`,
      [id, 'ds1', tableName, `${businessName}说明`, businessName, now, now, now]
    )
  }
  queryAllRaw(
    `INSERT INTO dataquery_columns (id, tableId, datasourceId, columnName, dataType, nullable, defaultValue, comment, position,
      isPrimaryKey, primaryKeyPosition, inferredRole, businessName, description, synonyms, enumValues, role, sensitive)
      VALUES ('c1', 't1', 'ds1', 'plan_id', 'text', 0, NULL, '计划编号', 1, 1, 1, '', '计划编号', '', '[]', '[]', '', 0)`,
    []
  )
  queryAllRaw(
    `INSERT INTO dataquery_terms (id, datasourceId, kind, name, aliases, definition, unit, tables, notes, enabled, createdAt, updatedAt)
      VALUES ('term1', 'ds1', 'metric', '检查计划', '["计划"]', '检查工作的计划口径', '', '["yxyth_yj.t_check_plan"]', '', 1, ?, ?)`,
    [now, now]
  )
  queryAllRaw(
    `INSERT INTO dataquery_examples (id, datasourceId, question, sql, sqlHash, tables, verified, source, note, createdAt, updatedAt)
      VALUES ('e1', 'ds1', '查询检查计划', 'SELECT plan_id FROM yxyth_yj.t_check_plan', 'h1', '["t_check_plan"]', 1, 'manual', '', ?, ?)`,
    [now, now]
  )
  queryAllRaw(
    `INSERT INTO parent_docs (uuid, doc_id, content, source_path, file_type, file_size, file_created_at, file_modified_at, extra_metadata)
      VALUES ('p1', 'doc1', '检查计划需要关联检查计划表和派工表', 'data/knowledge/personal/计划规范.md', 'md', 100, ?, ?, '{}')`,
    [now, now]
  )
  queryAllRaw(
    `INSERT INTO parent_docs (uuid, doc_id, content, source_path, file_type, file_size, file_created_at, file_modified_at, extra_metadata)
      VALUES ('p2', 'doc2', '检查计划表不应进入图谱', 'data/knowledge/agent/临时.md', 'md', 100, ?, ?, '{}')`,
    [now, now]
  )
}

test('本地图谱：重建幂等、只读查询返回路径与证据、agent 目录不入库', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kg-service-'))
  const now = new Date().toISOString()
  try {
    setDataDir(dir)
    setConfigDataDir(dir)
    await initDb()
    insertFixture(now)

    const first = rebuildKnowledgeGraph({ maxDocs: 10 })
    assert.ok(first.nodes >= 5)
    assert.ok(first.edges >= 4)
    assert.ok(first.evidence >= 2)

    const status = getKnowledgeGraphStatus()
    assert.equal(status.build.status, 'ok')
    assert.equal(status.stats.nodes, first.nodes)
    assert.equal(status.stats.edges, first.edges)

    const query = queryKnowledgeGraph({ query: '检查计划', hops: 2, limit: 20 })
    assert.ok(query.seeds.length > 0)
    assert.ok(query.nodes.length > 1)
    assert.ok(query.nodes.some(node => node.depth >= 1))
    assert.ok(query.edges.length > 0)
    assert.match(query.context, /【知识图谱扩展】/)
    assert.ok(query.evidence.length > 0)

    const textContext = graphContextForText('检查计划的口径', { hops: 2, limit: 12 })
    assert.match(textContext, /检查计划/)

    // agent 目录下的父块没有生成文档节点
    assert.equal(query.nodes.some(node => node.sourcePath === 'data/knowledge/agent/临时.md'), false)
    assert.equal(query.nodes.some(node => node.attrs?.columnName === 'secret_token'), false)

    const second = rebuildKnowledgeGraph({ maxDocs: 10 })
    assert.deepEqual(second.nodes, first.nodes)
    assert.deepEqual(second.edges, first.edges)
    const after = getKnowledgeGraphStatus()
    assert.equal(after.stats.nodes, first.nodes)
    assert.equal(after.stats.edges, first.edges)
  } finally {
    closeDb()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
