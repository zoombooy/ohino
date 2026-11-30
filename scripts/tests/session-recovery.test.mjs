import test from 'node:test'
import assert from 'node:assert/strict'
import { resolveSessionForMessage } from '../../src-electron/session-recovery.js'

function mockDb(existingIds = []) {
  const created = []
  const folderUpdates = []
  return {
    created,
    folderUpdates,
    getSession(id) {
      return existingIds.includes(id) ? { id, title: '已有会话' } : null
    },
    createSession(title, mode, folderPath) {
      const session = { id: `new-${created.length + 1}`, title, mode, folderPath }
      created.push(session)
      return session
    },
    updateSessionFolderPath(id, folderPath) {
      folderUpdates.push({ id, folderPath })
    }
  }
}

test('没有 sessionId 时创建新会话', () => {
  const db = mockDb()
  const r = resolveSessionForMessage(db, '', '帮我进行报工', 'agent', '/work')
  assert.equal(r.isNewSession, true)
  assert.equal(r.sessionId, 'new-1')
  assert.equal(db.created[0].title, '帮我进行报工')
  assert.equal(db.created[0].mode, 'agent')
  assert.equal(db.created[0].folderPath, '/work')
})

test('会话存在时沿用原 ID 并更新工作区', () => {
  const db = mockDb(['old-1'])
  const r = resolveSessionForMessage(db, 'old-1', '继续', 'chat', '/work')
  assert.equal(r.isNewSession, false)
  assert.equal(r.sessionId, 'old-1')
  assert.equal(db.created.length, 0)
  assert.deepEqual(db.folderUpdates, [{ id: 'old-1', folderPath: '/work' }])
})

test('标签页携带已删除会话 ID 时自动建新会话并标记换绑', () => {
  const db = mockDb()
  const r = resolveSessionForMessage(db, '8173c7aa-deleted', '帮我提交12-01的报工', 'agent', '')
  assert.equal(r.isNewSession, true)
  assert.equal(r.sessionId, 'new-1')
  assert.equal(db.created[0].title, '帮我提交12-01的报工')
  assert.equal(db.created[0].mode, 'agent')
  assert.equal(db.folderUpdates.length, 0)
})

test('空消息按模式生成默认标题', () => {
  const db = mockDb()
  resolveSessionForMessage(db, '', '', 'arena')
  assert.equal(db.created[0].title, '竞技对话')
})
