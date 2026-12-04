import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setDataDir, initDb, closeDb } from '../../src-electron/db.js'
import { setDataDir as setConfigDataDir } from '../../src-electron/config.js'
import { embeddingSignature, getEmbeddingModelSnapshot, EMBEDDING_SIG_FILE } from '../../src-electron/rag/embeddings.js'
import { getEmbeddingIndexStatus } from '../../src-electron/rag/index-status.js'

test('Embedding 签名是单一算法，模型变更可判定', () => {
  const sig = embeddingSignature({ baseUrl: 'https://api.example.com/v1', embeddingModelName: 'embed-v2' })
  assert.equal(sig, 'https://api.example.com/v1|embed-v2|zvec_v1')
  assert.notEqual(sig, embeddingSignature({ baseUrl: 'https://api.example.com/v1', embeddingModelName: 'embed-v3' }))
  assert.equal(EMBEDDING_SIG_FILE, 'embedding_model_sig.txt')
})

test('索引状态只读且不抛错：未配置模型 / 空索引均可见', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rag-index-status-'))
  try {
    setDataDir(dir)
    setConfigDataDir(dir)
    await initDb()

    const snapshot = getEmbeddingModelSnapshot()
    assert.equal(typeof snapshot.ok, 'boolean')
    assert.equal(typeof snapshot.error, 'string')

    const status = getEmbeddingIndexStatus()
    assert.ok(['ok', 'unconfigured', 'empty', 'model_changed'].includes(status.state))
    assert.equal(typeof status.modelName, 'string')
    assert.equal(typeof status.indexedFiles, 'number')
    assert.equal(typeof status.parentDocs, 'number')
    assert.equal(typeof status.indexDirExists, 'boolean')
    assert.equal(typeof status.needsRebuild, 'boolean')
    // 未配置模型时不应误报「需要重建」
    if (!snapshot.ok) assert.equal(status.needsRebuild, false)

    // 状态查询本身不写任何文件
    assert.equal(fs.existsSync(path.join(dir, 'rag', EMBEDDING_SIG_FILE)), false)
  } finally {
    closeDb()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
