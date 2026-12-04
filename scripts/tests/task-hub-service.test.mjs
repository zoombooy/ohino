import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setDataDir, initDb, closeDb, queryAllRaw } from '../../src-electron/db.js'
import { setDataDir as setConfigDataDir } from '../../src-electron/config.js'
import { listTaskHub, TASK_MODULES } from '../../src-electron/task-hub/service.js'

const now = '2026-12-04T10:00:00.000Z'

function insertFixtures() {
  queryAllRaw(
    `INSERT INTO dataquery_query_logs (id, datasourceId, threadId, sql, status, rowCount, durationMs, createdAt)
     VALUES ('dq1', 'ds1', 'thread-1', 'SELECT * FROM yxyth_yj.t_check_plan', 'success', 12, 320, ?)`,
    [now]
  )
  queryAllRaw(
    `INSERT INTO workbench_actions (id, connectorId, type, title, status, createdAt)
     VALUES ('wa1', 'oa', 'report', '12月4日报工', 'pending_approval', ?)`,
    [now]
  )
  queryAllRaw(
    `INSERT INTO automation_runs (id, taskId, taskName, sessionId, trigger, status, startedAt)
     VALUES ('ar1', 'task1', '每日热点推送', 'session-9', 'schedule', 'success', ?)`,
    [now]
  )
  queryAllRaw(
    `INSERT INTO file_status (kb_type, file_path, last_modified, index_status, chunk_count)
     VALUES ('personal', 'D:/kb/检查计划管理规范.pdf', ?, 'done', 2)`,
    [now]
  )
  queryAllRaw(
    `INSERT INTO parent_docs (uuid, doc_id, content, source_path, file_type, file_modified_at, extra_metadata)
     VALUES ('p1', 'doc1', '专项检查', 'D:/kb/检查计划管理规范.pdf', 'pdf', ?, '{}')`,
    [now]
  )
  queryAllRaw(
    `INSERT INTO kg_build_state (source, lastBuiltAt, nodeCount, edgeCount, status)
     VALUES ('derived:local', ?, 6, 12, 'ok')`,
    [now]
  )
}

test('统一任务中枢：只读聚合现有运行态，带可续做的 resume 目标', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'task-hub-'))
  try {
    setDataDir(dir)
    setConfigDataDir(dir)
    await initDb()
    insertFixtures()

    const result = listTaskHub({})
    const { items, counts, total } = result

    assert.ok(total >= 4, `期望至少 4 条，实际 ${total}`)
    assert.equal(counts.all, total)
    assert.equal(TASK_MODULES.length, 5)

    // 四类运行态 + 知识洞察状态都被聚合
    for (const module of ['dataquery', 'report', 'automation', 'knowledge']) {
      assert.ok(items.some(item => item.module === module), `缺少模块 ${module}`)
    }

    // 每条都可回到原模块，且带上上下文标识
    for (const item of items) {
      assert.ok(item.resume.path.startsWith('/'), `${item.id} 缺少跳转路径`)
      assert.equal(typeof item.resume.query, 'object')
      assert.ok(['pending', 'done', 'error', 'info'].includes(item.status))
    }

    const query = items.find(item => item.module === 'dataquery')
    assert.equal(query.resume.path, '/dataquery')
    assert.equal(query.resume.query.logId, 'dq1')
    assert.equal(query.resume.query.threadId, 'thread-1')

    // 定时任务带 sessionId 时真正回到原 Agent 会话
    const automation = items.find(item => item.module === 'automation')
    assert.equal(automation.resume.path, '/ohino/chat/session-9')
    assert.equal(automation.resume.query.runId, 'ar1')

    const knowledge = items.find(item => item.module === 'knowledge')
    assert.equal(knowledge.resume.path, '/knowledge')
    assert.equal(knowledge.resume.query.view, 'insight')
    assert.match(knowledge.summary, /已索引 1 个文件/)

    // 模块筛选与关键词筛选
    assert.equal(listTaskHub({ module: 'report' }).items.every(item => item.module === 'report'), true)
    const searched = listTaskHub({ keyword: '报工' }).items
    assert.ok(searched.length >= 1 && searched.every(item => /报工/.test(`${item.title}${item.summary}`)))

    // 只读：调用前后表数据不变化
    assert.equal(queryAllRaw('SELECT COUNT(*) AS n FROM workbench_actions')[0].n, 1)
    assert.equal(queryAllRaw('SELECT COUNT(*) AS n FROM dataquery_query_logs')[0].n, 1)
  } finally {
    closeDb()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('空库时仍返回知识洞察状态条目，不抛错', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'task-hub-empty-'))
  try {
    setDataDir(dir)
    setConfigDataDir(dir)
    await initDb()
    const result = listTaskHub({})
    assert.equal(result.total, 1)
    assert.equal(result.items[0].module, 'knowledge')
    assert.equal(result.items[0].status, 'info')
  } finally {
    closeDb()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
