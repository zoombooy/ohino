import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { z } from 'zod/v3'
import { setDataDir, initDb, closeDb } from '../../src-electron/db.js'
import { setDataDir as setConfigDataDir } from '../../src-electron/config.js'
import '../../src-electron/agent/tools/builtin/knowledgeGraphOps.js'
import '../../src-electron/agent/tools/builtin/knowledgeGovernanceOps.js'
import { listRegisteredTools } from '../../src-electron/agent/tools/registry.js'

function logger() {
  return { info() {}, warn() {}, error() {} }
}

test('知识图谱工具：注册为只读 MCP 工具，空图谱也能安全返回', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kg-tool-'))
  try {
    setDataDir(dir)
    setConfigDataDir(dir)
    await initDb()

    const defs = listRegisteredTools().filter(def => def.name === 'query_knowledge_graph')
    assert.equal(defs.length, 1)
    const [def] = defs
    assert.ok(def.schema instanceof z.ZodObject)
    assert.equal(def.meta.requireApproval, false)
    assert.equal(def.meta.exposedViaMcp, true)
    assert.match(def.description, /只读/)

    const output = await def.handler({ query: '检查计划', hops: 1, limit: 10 }, { logger: logger() })
    assert.match(output, /【知识图谱查询】/)
    assert.match(output, /图谱规模/)

    const govDefs = listRegisteredTools().filter(def => def.name === 'query_kg_governance')
    assert.equal(govDefs.length, 1)
    const [govDef] = govDefs
    assert.ok(govDef.schema instanceof z.ZodObject)
    assert.equal(govDef.meta.requireApproval, false)
    assert.equal(govDef.meta.exposedViaMcp, true)
    assert.match(govDef.description, /只读/)
    const govOutput = await govDef.handler({ limit: 10 }, { logger: logger() })
    assert.match(govOutput, /知识治理/)
  } finally {
    closeDb()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
