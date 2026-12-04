import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setDataDir, initDb, closeDb, queryAllRaw } from '../../src-electron/db.js'
import { setDataDir as setConfigDataDir } from '../../src-electron/config.js'
import {
  factId, buildFactVersion, detectFactConflicts, detectAliasConflicts, planEntityMerge, buildResolution, formatGovernanceContext
} from '../../src-electron/knowledge-graph/governance.js'
import {
  getGovernanceStatus, queryGovernance, recordFactVersion, detectGovernanceConflicts,
  reviewConflict, mergeEntities
} from '../../src-electron/knowledge-graph/governance-service.js'

const now = '2026-12-04T00:00:00.000Z'

test('双时态事实：稳定 ID、有效期判断与冲突检测', () => {
  const a = buildFactVersion({ subjectId: 'n1', predicate: 'maps_to', object: 'A', observedAt: now })
  const b = buildFactVersion({ subjectId: 'n1', predicate: 'maps_to', object: 'B', observedAt: '2026-12-05T00:00:00.000Z' })
  assert.equal(factId(a), a.id)
  assert.equal(a.observedAt, now)
  assert.equal(a.supersededBy, null)

  const conflicts = detectFactConflicts([a, b])
  assert.equal(conflicts.length, 1)
  assert.equal(conflicts[0].conflictType, 'fact')
  assert.equal(conflicts[0].severity, 'high')

  const expired = { ...a, validTo: '2026-12-01T00:00:00.000Z' }
  assert.equal(detectFactConflicts([expired, b]).length, 0)
})

test('别名冲突与实体合并计划', () => {
  const nodes = [
    { id: 'n1', label: '检查计划' }, { id: 'n2', label: '计划' }, { id: 'n3', label: '派工表' }
  ]
  const aliases = [
    { nodeId: 'n1', alias: '计划', normalizedAlias: '计划' },
    { nodeId: 'n2', alias: '计划', normalizedAlias: '计划' }
  ]
  const conflicts = detectAliasConflicts(aliases, nodes)
  assert.equal(conflicts.length, 1)
  assert.equal(conflicts[0].conflictType, 'alias')

  const plan = planEntityMerge({ sourceIds: ['n2'], targetId: 'n1', nodes, rationale: '同一口径' })
  assert.equal(plan.aliases.length, 1)
  assert.equal(plan.aliases[0].nodeId, 'n1')
  assert.deepEqual(plan.disableNodeIds, ['n2'])
  assert.equal(plan.decision.action, 'merge')

  const resolution = buildResolution({ conflict: conflicts[0], decision: 'accept_a', note: '保留正式口径', now })
  assert.equal(resolution.conflictPatch.status, 'resolved')
  assert.equal(resolution.supersedeId, 'n2')
  assert.equal(resolution.decisionRecord.action, 'accept_a')
  assert.match(formatGovernanceContext({ conflicts }), /待复核冲突/)
})

test('治理服务：事实写入、冲突扫描、复核与合并均落本地', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kg-gov-'))
  try {
    setDataDir(dir)
    setConfigDataDir(dir)
    await initDb()

    const created = recordFactVersion({ subjectId: 'n1', predicate: 'maps_to', object: 'A', observedAt: now, rationale: '首次认知' })
    assert.equal(created.deduped, false)
    const dup = recordFactVersion({ subjectId: 'n1', predicate: 'maps_to', object: 'A', observedAt: now })
    assert.equal(dup.deduped, true)

    recordFactVersion({ subjectId: 'n1', predicate: 'maps_to', object: 'B', observedAt: '2026-12-05T00:00:00.000Z' })
    const scan = detectGovernanceConflicts({})
    assert.equal(scan.created, 1)

    const status = getGovernanceStatus()
    assert.equal(status.openConflicts, 1)
    assert.equal(status.facts, 2)

    const query = queryGovernance({ subjectId: 'n1' })
    assert.equal(query.facts.length, 2)
    assert.match(query.context, /冲突|事实/)

    const conflict = query.conflicts.find(item => item.status === 'open')
    const reviewed = reviewConflict({ conflictId: conflict.id, decision: 'accept_b', note: '以新口径为准' })
    assert.equal(reviewed.conflict.status, 'resolved')
    const facts = queryAllRaw('SELECT id, validTo, supersededBy FROM kg_facts WHERE subjectId = ?', ['n1'])
    assert.ok(facts.some(row => row.validTo && row.supersededBy))

    queryAllRaw(`INSERT INTO kg_nodes (id, kind, label, normalizedLabel, source, sourceId, createdAt, updatedAt)
      VALUES ('n1', 'term', '检查计划', '检查计划', 'test', '1', ?, ?)`, [now, now])
    queryAllRaw(`INSERT INTO kg_nodes (id, kind, label, normalizedLabel, source, sourceId, createdAt, updatedAt)
      VALUES ('n2', 'term', '计划', '计划', 'test', '2', ?, ?)`, [now, now])
    const merged = mergeEntities({ sourceIds: ['n2'], targetId: 'n1', rationale: '同义词' })
    assert.equal(merged.plan.aliases.length, 1)
    assert.equal(queryAllRaw("SELECT enabled FROM kg_nodes WHERE id = 'n2'")[0].enabled, 0)
    assert.ok(getGovernanceStatus().decisions >= 2)
  } finally {
    closeDb()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
