#!/usr/bin/env node
/**
 * 把复杂场景探针生成的只读 SQL 逐条提交到 DBX 的南网用检连接，保存结构化结果。
 * 只读：不执行任何写库语句；结果写本地临时 JSON，供 OpenUI 阶段使用。
 */
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'

const inputPath = process.argv[2] || path.join(os.tmpdir(), 'dataquery-complex-sql.json')
const outputPath = process.argv[3] || path.join(os.tmpdir(), 'dataquery-complex-results.json')
const only = new Set(String(process.argv[4] || '').split(',').map(s => s.trim()).filter(Boolean))
const connectionId = '88f23833-48df-488f-a5b0-6533b3fef159'

const cfg = JSON.parse(process.env.CODEBUDDY_MCP_CONFIG || '{}')
const dbx = cfg.mcpServers?.dbx
if (!dbx?.url || !dbx?.headers) throw new Error('当前会话没有 DBX 连接器，无法执行真实查询')

async function callDbx(sql) {
  const res = await fetch(dbx.url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...dbx.headers },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: Date.now(),
      method: 'tools/call',
      params: { name: 'dbx_execute_query', arguments: { connection_id: connectionId, database: 'muts', sql, max_rows: 100 } }
    }),
    signal: AbortSignal.timeout(180000)
  })
  const text = await res.text()
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 300)}`)
  const line = text.split('\n').find(l => l.startsWith('data: '))
  if (!line) throw new Error(`响应缺少 data: ${text.slice(0, 300)}`)
  const payload = JSON.parse(line.slice(6))
  if (payload.error) throw new Error(payload.error.message || JSON.stringify(payload.error))
  const result = payload.result?.structuredContent?.result
  if (!result) {
    const detail = payload.result?.content?.map(item => item.text || '').join('\n') || text.slice(0, 400)
    throw new Error(detail.slice(0, 1000))
  }
  return result
}

async function main() {
  const input = JSON.parse(fs.readFileSync(inputPath, 'utf8'))
  let out = { executedAt: new Date().toISOString(), connectionId, results: [] }
  try {
    const prev = JSON.parse(fs.readFileSync(outputPath, 'utf8'))
    if (Array.isArray(prev.results)) out = { ...out, results: prev.results.slice() }
  } catch { /* 首次运行 */ }
  const upsert = row => {
    const idx = out.results.findIndex(item => item.id === row.id)
    if (idx >= 0) out.results[idx] = row
    else out.results.push(row)
  }
  for (const row of input.results || []) {
    if (only.size && !only.has(row.id)) continue
    if (!row.sql) {
      upsert({ ...row, error: row.error || '没有可执行的 SQL' })
      console.log(`  ${row.id}: SKIP`)
      continue
    }
    const started = Date.now()
    try {
      const result = await callDbx(row.sql)
      upsert({
        ...row,
        columns: result.columns,
        rows: result.rows,
        executionTimeMs: result.execution_time_ms,
        truncated: result.truncated,
        error: ''
      })
      console.log(`  ${row.id}: OK ${result.rows?.length || 0} 行 / ${result.execution_time_ms}ms（${Date.now() - started}ms 往返）`)
    } catch (error) {
      upsert({ ...row, error: String(error?.message || error).slice(0, 1000) })
      console.log(`  ${row.id}: ERROR ${String(error?.message || error).slice(0, 140)}`)
    }
  }
  fs.writeFileSync(outputPath, JSON.stringify(out, null, 2))
  console.log(`[run-sql] 结果: ${outputPath}`)
}

main().catch(error => { console.error('[run-sql] failed:', error.message); process.exit(1) })
