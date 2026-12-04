/**
 * Embedding 索引状态（只读）
 * ==========================
 * 项目原本就有 embedding_model_sig.txt：模型一变，下次检索前会自动清掉
 * Zvec 索引与 file_status，让文件重新索引。这个行为本身是正确的，但用户
 * 完全看不见——「静默失效」就是这个意思。
 *
 * 本模块不改动上述清理逻辑，只把状态摊开给界面：当前用的是哪个 embedding
 * 模型、上次建索引用的是哪个、索引是否还在、有多少文件/父块。模型变更时
 * 界面会明确提示「下次检索将自动重建」，不再无感知。
 */

import fs from 'fs'
import path from 'path'
import { getDataDir } from '../config.js'
import { getEmbeddingModelSnapshot, EMBEDDING_SIG_FILE } from './embeddings.js'
import { queryAllRaw } from '../db.js'

function count(sql) {
  try {
    const rows = queryAllRaw(sql)
    return Number(rows?.[0]?.n || 0)
  } catch (_e) {
    return 0
  }
}

export function getEmbeddingIndexStatus() {
  const snapshot = getEmbeddingModelSnapshot()
  let dataDir = ''
  try {
    dataDir = getDataDir()
  } catch (_e) {
    dataDir = ''
  }

  const ragDir = dataDir ? path.join(dataDir, 'rag') : ''
  const sigFile = ragDir ? path.join(ragDir, EMBEDDING_SIG_FILE) : ''
  const indexDir = ragDir ? path.join(ragDir, 'zvec_index') : ''

  let storedSig = ''
  if (sigFile && fs.existsSync(sigFile)) {
    try {
      storedSig = fs.readFileSync(sigFile, 'utf-8').trim()
    } catch (_e) {
      storedSig = ''
    }
  }

  const indexDirExists = Boolean(indexDir && fs.existsSync(indexDir))
  const indexedFiles = count('SELECT COUNT(*) AS n FROM file_status')
  const parentDocs = count('SELECT COUNT(*) AS n FROM parent_docs')
  const needsRebuild = Boolean(snapshot.ok && storedSig && storedSig !== snapshot.sig)

  let state = 'ok'
  if (!snapshot.ok) state = 'unconfigured'
  else if (!storedSig) state = 'empty'
  else if (needsRebuild) state = 'model_changed'

  return {
    state,
    ok: snapshot.ok,
    modelName: snapshot.modelName,
    baseUrl: snapshot.baseUrl,
    currentSig: snapshot.sig,
    storedSig,
    needsRebuild,
    indexDirExists,
    indexedFiles,
    parentDocs,
    error: snapshot.error || ''
  }
}
