#!/usr/bin/env node
/**
 * 智能问数复杂业务场景探针（只读，不发任何写库请求）
 *
 * 阶段 A：根据已扫描的真实表结构（含中文注释）让模型为 8 个业务问题生成只读 SQL。
 * 阶段 B：把真实查询结果喂回模型，验证 OpenUI 富输出能力（--phase=b）。
 *
 * 用法：
 *   node scripts/dataquery-complex-probe.mjs --phase=a [--limit 3] [--out <path>]
 *   node scripts/dataquery-complex-probe.mjs --phase=b --results <path> [--out <path>]
 */
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath } from 'node:url'
import { fetch as undiciFetch, ProxyAgent } from 'undici'
import { buildChatCompletionsUrl } from '../src-electron/openaiUrl.js'
import { OPENUI_SYSTEM_PROMPT } from '../src/ai/openui-definitions.js'
import { normalizeOpenUiContent, validateOpenUiContent, repairOpenUiContent, countOpenUiComponentCalls } from '../src/ai/openUiContent.js'

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const caseDir = path.join(projectRoot, 'scripts', 'dataquery-complex-cases')

function parseArgs(argv) {
  const out = { phase: 'a', limit: Infinity, out: '', results: '', modelId: '', cases: null }
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--cases') out.cases = new Set(String(argv[++i] || '').split(',').map(s => s.trim()).filter(Boolean))
    else if (argv[i] === '--model') out.modelId = argv[++i] || ''
    else if (argv[i] === '--phase') out.phase = argv[++i] || 'a'
    else if (argv[i] === '--limit') out.limit = Number(argv[++i]) || Infinity
    else if (argv[i] === '--out') out.out = argv[++i] || ''
    else if (argv[i] === '--results') out.results = argv[++i] || ''
  }
  return out
}

function resolveConfig() {
  const defaultDir = path.join(projectRoot, 'app-data')
  const pointerPath = path.join(defaultDir, 'data-dir.json')
  let dir = defaultDir
  try {
    const pointer = JSON.parse(fs.readFileSync(pointerPath, 'utf8'))
    if (pointer?.dataDir && path.isAbsolute(pointer.dataDir)) dir = pointer.dataDir
  } catch { /* 默认目录 */ }
  return JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8'))
}

function selectModel(config, modelId = '') {
  const model = (config.customModels || []).find(m => m.id === (modelId || config.selectedModelId) && m.apiKey)
    || (config.customModels || []).find(m => m.apiKey)
  if (!model) throw new Error('没有配置了 API Key 的模型')
  return model
}

async function callModel(model, systemPrompt, userPrompt, maxTokens = 2000) {
  const url = buildChatCompletionsUrl(model.baseUrl)
  if (!url) throw new Error('模型 baseUrl 为空')
  const started = Date.now()
  const proxyUrl = process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy || ''
  const dispatcher = proxyUrl ? new ProxyAgent(proxyUrl) : undefined
  const res = await undiciFetch(url, {
    method: 'POST',
    dispatcher,
    headers: { Authorization: `Bearer ${model.apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: model.modelName,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt }
      ],
      stream: false,
      max_tokens: maxTokens,
      temperature: 0.1,
      enable_thinking: false
    }),
    signal: AbortSignal.timeout(300000)
  })
  const text = await res.text()
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 400)}`)
  const payload = JSON.parse(text)
  const content = payload?.choices?.[0]?.message?.content
  if (typeof content !== 'string') throw new Error(`响应缺少 content: ${text.slice(0, 400)}`)
  return { content, elapsedMs: Date.now() - started }
}

// 每题只给相关表和业务字段，避免超长提示词导致推理模型超时
const CASE_TABLES = {
  Q1: ['mk_sv_ck_check_plan', 'mk_sv_ck_check_plan_det'],
  Q2: ['mk_sv_ck_check_plan', 'mk_sv_ck_check_plan_det'],
  Q3: ['mk_sv_ck_check_plan_det', 'mk_sv_ck_elec_chk_bag'],
  Q4: ['mk_sv_ck_check_plan_det', 'mk_sv_ck_check_record'],
  Q5: ['mk_sv_ck_check_plan_det', 'mk_sv_ck_check_template', 'mk_sv_ck_check_record'],
  Q6: ['mk_sv_ck_check_record', 'mk_sv_ck_check_plan_det'],
  Q7: ['mk_sv_ck_check_plan', 'mk_sv_ck_check_plan_det', 'mk_sv_ck_check_record'],
  Q8: ['mk_sv_ck_check_plan', 'mk_sv_ck_check_plan_det', 'mk_sv_ck_check_record']
}
const SKIP_COLUMNS = new Set([
  'dist_code', 'ag_id', 'data_source', 'optimistic_lock_version', 'creator_id', 'modifier_id',
  'modify_time', 'sys_sources', 'memo', 'reason', 'deta_reas', 'ai_anal_conc'
])

function schemaText(schema, caseId = '') {
  const wanted = CASE_TABLES[caseId] || schema.tables.map(t => t.name)
  return schema.tables.filter(table => wanted.includes(table.name)).map(table => {
    const cols = table.columns
      .filter(c => c.name && !SKIP_COLUMNS.has(c.name))
      .map(c => `  ${c.name} ${c.type}${c.pk ? ' [主键]' : ''}${c.comment ? ` // ${c.comment}` : ''}`)
      .join('\n')
    return `表 ${schema.schema}.${table.name}（${table.comment || '无注释'}）:\n${cols}`
  }).join('\n\n')
}

function extractJson(text) {
  const cleaned = text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim()
  const start = cleaned.indexOf('{')
  const end = cleaned.lastIndexOf('}')
  if (start < 0 || end <= start) throw new Error('模型未返回 JSON 对象')
  return JSON.parse(cleaned.slice(start, end + 1))
}

async function phaseA(args, config, model) {
  const schema = JSON.parse(fs.readFileSync(path.join(caseDir, 'schema.json'), 'utf8'))
  const terms = JSON.parse(fs.readFileSync(path.join(caseDir, 'terms.json'), 'utf8')).terms
  let cases = JSON.parse(fs.readFileSync(path.join(caseDir, 'cases.json'), 'utf8')).cases
  if (args.cases) cases = cases.filter(c => args.cases.has(c.id))
  cases = cases.slice(0, args.limit)
  const systemPrompt = [
    '你是数据库只读 SQL 生成器，方言为 openGauss/GaussDB（兼容 PostgreSQL）。',
    '只能输出一条 SELECT 或 WITH...SELECT，严禁 INSERT/UPDATE/DELETE/DDL/函数调用写库。',
    '只能使用用户提供的表结构中出现过的表名和字段名；表必须带 schema 前缀 yth_kf_yj_h。',
    '严格按用户问题里的口径与筛选条件生成 SQL；遇到定义不清的口径，在 assumptions 里明确说明你采用的规则。',
    '必须使用下面业务术语里给出的真实代码值，严禁猜测 FS、4405、CYJC 等代码。',
    '不确定的业务概念（例如组织层级）不要编造字段，要在 assumptions 里指出元数据缺失。',
    '只输出一个 JSON 对象，不要 Markdown 代码块，不要解释文字。格式：',
    '{"sql":"单行或多行 SELECT","assumptions":["口径说明1","口径说明2"],"notes":"简短说明"}'
  ].join('\n')

  const results = []
  for (const item of cases) {
    const userPrompt = [
      `用户问题：${item.question}`,
      '',
      `考核点：${item.focus.join('、')}`,
      `口径检查：${item.checks.join('；')}`,
      '',
      '业务术语（来自真实数据核对，必须采用）：',
      terms.map(t => `- ${t.term}：${t.meaning}`).join('\n'),
      '',
      '可用表结构（字段名与中文注释来自智能问数已扫描元数据）：',
      schemaText(schema, item.id)
    ].join('\n')
    const row = { id: item.id, title: item.title, question: item.question, checks: item.checks }
    try {
      const { content, elapsedMs } = await callModel(model, systemPrompt, userPrompt)
      row.raw = content.slice(0, 4000)
      const parsed = extractJson(content)
      Object.assign(row, { elapsedMs, sql: parsed.sql || '', assumptions: parsed.assumptions || [], notes: parsed.notes || '', raw: content.slice(0, 2000) })
      console.log(`  ${item.id}: ${row.sql ? 'SQL_OK' : 'NO_SQL'} ${elapsedMs}ms`)
    } catch (error) {
      Object.assign(row, { error: String(error?.message || error), sql: '', assumptions: [] })
      console.log(`  ${item.id}: ERROR ${row.error.slice(0, 120)}`)
    }
    results.push(row)
  }
  return { phase: 'a', generatedAt: new Date().toISOString(), model: { id: model.id, modelName: model.modelName }, results }
}

async function phaseFix(args, config, model) {
  const resultFile = args.results || path.join(os.tmpdir(), 'dataquery-complex-results.json')
  const input = JSON.parse(fs.readFileSync(resultFile, 'utf8'))
  const systemPrompt = [
    '你是 openGauss/GaussDB 只读 SQL 修正器。用户会给原始问题、上次生成的 SQL 和数据库报错。',
    '找出 SQL 的具体错误（别名作用域、不支持的函数、字段名错误等）并给出修正后的单条 SELECT/WITH...SELECT。',
    '只能输出一个 JSON 对象：{"sql":"修正后的 SQL","fix":"一句话说明改了什么"}，不要代码块和其他文字。'
  ].join('\n')
  const results = []
  for (const row of input.results || []) {
    if (!row.error) continue
    if (args.cases && !args.cases.has(row.id)) continue
    const userPrompt = [
      `用户问题：${row.question}`,
      `上次 SQL：\n${row.sql || ''}`,
      `数据库报错：${row.error}`,
      '请输出修正后的完整 SQL。'
    ].join('\n')
    const out = { ...row }
    try {
      const { content, elapsedMs } = await callModel(model, systemPrompt, userPrompt, 2000)
      const parsed = extractJson(content)
      Object.assign(out, { sql: parsed.sql || row.sql, fix: parsed.fix || '', error: '', repairElapsedMs: elapsedMs })
      console.log(`  ${row.id}: FIXED ${elapsedMs}ms`)
    } catch (error) {
      Object.assign(out, { repairError: String(error?.message || error) })
      console.log(`  ${row.id}: FIX_ERROR ${out.repairError.slice(0, 100)}`)
    }
    results.push(out)
  }
  return { phase: 'fix', generatedAt: new Date().toISOString(), results }
}

async function phaseB(args, config, model) {
  const resultFile = args.results || path.join(os.tmpdir(), 'dataquery-complex-sql.json')
  const input = JSON.parse(fs.readFileSync(resultFile, 'utf8'))
  const cases = JSON.parse(fs.readFileSync(path.join(caseDir, 'cases.json'), 'utf8'))
  const hints = new Map([...cases.cases, ...cases.openuiScenarios].map(item => [item.id, item]))
  const results = []
  for (const row of input.results || []) {
    const meta = hints.get(row.id) || {}
    const userPrompt = [
      `用户问题：${row.question}`,
      `期望输出形态：${meta.openuiHint || meta.expect || '按结果选择最合适的结构化展示'}`,
      '',
      '真实查询返回的结果（JSON）：',
      JSON.stringify(row.result ?? { columns: row.columns || [], rows: row.rows || [], error: row.error || '' }).slice(0, 12000),
      '',
      '请严格按系统提示词输出合法 OpenUI Lang；只能使用真实结果里的数值，禁止编造。'
    ].join('\n')
    const out = { id: row.id, title: row.title || meta.title || row.id }
    try {
      const { content, elapsedMs } = await callModel(model, OPENUI_SYSTEM_PROMPT, userPrompt, 2400)
      const normalized = normalizeOpenUiContent(content)
      const validation = validateOpenUiContent(content)
      const repair = repairOpenUiContent(content)
      Object.assign(out, {
        elapsedMs,
        rawRenderable: validation.ok,
        effectiveRenderable: repair.ok,
        repaired: repair.repaired,
        reason: validation.reason || '',
        errors: validation.errors || [],
        components: countOpenUiComponentCalls(content),
        content: repair.ok ? repair.content || normalized : normalized
      })
      console.log(`  ${row.id}: ${repair.ok ? (repair.repaired ? 'OK(REPAIRED)' : 'OK') : `FALLBACK(${validation.reason})`} ${elapsedMs}ms`)
    } catch (error) {
      Object.assign(out, { error: String(error?.message || error), effectiveRenderable: false })
      console.log(`  ${row.id}: ERROR ${out.error.slice(0, 120)}`)
    }
    results.push(out)
  }
  return { phase: 'b', generatedAt: new Date().toISOString(), model: { id: model.id, modelName: model.modelName }, results }
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  const config = resolveConfig()
  const model = selectModel(config, args.modelId)
  const report = args.phase === 'b'
    ? await phaseB(args, config, model)
    : args.phase === 'fix'
      ? await phaseFix(args, config, model)
      : await phaseA(args, config, model)
  const outPath = args.out || path.join(os.tmpdir(), args.phase === 'b' ? 'dataquery-complex-ui.json' : 'dataquery-complex-sql.json')
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2))
  console.log(`[dataquery-probe] phase=${args.phase} 结果: ${outPath}`)
}

main().catch(error => {
  console.error('[dataquery-probe] failed:', error.message)
  process.exit(1)
})
