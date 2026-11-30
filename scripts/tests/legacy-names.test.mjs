import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'fs'
import os from 'os'
import path from 'path'
import {
  migrateLegacyDbFile,
  normalizeLegacyTab,
  readLegacyTabCounter,
  LEGACY_DB_FILE
} from '../../src-electron/legacy-names.js'
import {
  normalizeLegacyTab as normalizeLegacyTabRenderer,
  readLegacyTabCounter as readLegacyTabCounterRenderer
} from '../../src/utils/legacyNames.js'

function makeTmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'legacy-names-'))
}

test('命名迁移：旧版 friday.db 就地改名为 ohino.db', () => {
  const dir = makeTmpDir()
  try {
    fs.writeFileSync(path.join(dir, LEGACY_DB_FILE), 'legacy-db-content')
    const res = migrateLegacyDbFile(dir)
    assert.equal(res.migrated, true)
    assert.equal(fs.existsSync(path.join(dir, 'ohino.db')), true)
    assert.equal(fs.existsSync(path.join(dir, LEGACY_DB_FILE)), false)
    assert.equal(fs.readFileSync(path.join(dir, 'ohino.db'), 'utf8'), 'legacy-db-content')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('命名迁移：ohino.db 已存在时不覆盖旧文件', () => {
  const dir = makeTmpDir()
  try {
    fs.writeFileSync(path.join(dir, 'ohino.db'), 'current')
    fs.writeFileSync(path.join(dir, LEGACY_DB_FILE), 'legacy')
    const res = migrateLegacyDbFile(dir)
    assert.equal(res.migrated, false)
    assert.equal(fs.readFileSync(path.join(dir, 'ohino.db'), 'utf8'), 'current')
    assert.equal(fs.readFileSync(path.join(dir, LEGACY_DB_FILE), 'utf8'), 'legacy')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('命名迁移：无数据库文件时不做任何事', () => {
  const dir = makeTmpDir()
  try {
    const res = migrateLegacyDbFile(dir)
    assert.equal(res.migrated, false)
    assert.equal(fs.existsSync(path.join(dir, 'ohino.db')), false)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('标签页规整：id、路径前缀、__tab 参数与 i18n 键都从旧命名映射到 ohino', () => {
  const tab = normalizeLegacyTab({
    id: 'friday-3',
    path: '/friday',
    fullPath: '/friday/chat/abc?__tab=friday-3',
    i18nKey: 'friday.title',
    title: '对话'
  })
  assert.equal(tab.id, 'ohino-3')
  assert.equal(tab.path, '/ohino')
  assert.equal(tab.fullPath, '/ohino/chat/abc?__tab=ohino-3')
  assert.equal(tab.i18nKey, 'ohino.title')
  // 其他字段与入参分离（不修改原对象）
  assert.equal(tab.title, '对话')

  // 非对话标签原样保留
  const untouched = normalizeLegacyTab({ id: 'note-1', path: '/note/xyz' })
  assert.equal(untouched.id, 'note-1')
  assert.equal(untouched.path, '/note/xyz')

  // 已是新命名的不重复处理
  const already = normalizeLegacyTab({ id: 'ohino-2', path: '/ohino/chat/1' })
  assert.equal(already.id, 'ohino-2')
  assert.equal(already.path, '/ohino/chat/1')

  // 前缀相似但不同模块的路径不应被误改
  const similar = normalizeLegacyTab({ id: 'x', path: '/fridaynote/1' })
  assert.equal(similar.path, '/fridaynote/1')
})

test('标签页计数：兼容旧会话字段 fridayCounter', () => {
  assert.equal(readLegacyTabCounter({ ohinoCounter: 5 }), 5)
  assert.equal(readLegacyTabCounter({ fridayCounter: 4 }), 4)
  assert.equal(readLegacyTabCounter({ ohinoCounter: 0, fridayCounter: 7 }), 7)
  assert.equal(readLegacyTabCounter(null), 0)
})

test('渲染层与主进程侧的规整逻辑保持一致', () => {
  const cases = [
    { id: 'friday-1', path: '/friday', fullPath: '/friday?__tab=friday-1' },
    { id: 'ohino-9', path: '/ohino/chat/s1', fullPath: '/ohino/chat/s1' },
    { id: 'note-2', path: '/note/n1', fullPath: '/note/n1' }
  ]
  for (const c of cases) {
    assert.deepEqual(normalizeLegacyTabRenderer(c), normalizeLegacyTab(c))
  }
  assert.equal(readLegacyTabCounterRenderer({ fridayCounter: 3 }), readLegacyTabCounter({ fridayCounter: 3 }))
})
