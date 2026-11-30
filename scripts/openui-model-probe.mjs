#!/usr/bin/env node
/**
 * 生成式 UI 真实模型输出率诊断（只读）。
 *
 * 目的：回答「模型在注入 OpenUI 提示词后，到底有多大比例能吐出合法、可直接渲染的
 * OpenUI Lang」。这是决定要不要默认开启生成式 UI 的依据。
 *
 * 用法：
 *   node scripts/openui-model-probe.mjs                 # 用当前选中模型跑全部用例
 *   node scripts/openui-model-probe.mjs --limit 3      # 只跑前 3 条（省 token）
 *   node scripts/openui-model-probe.mjs --model <id>   # 指定 customModels 里的模型 id
 *   node scripts/openui-model-probe.mjs --out <path>   # 自定义结果文件
 *
 * 只发起只读的 chat/completions 调用，不写任何业务数据，不回显 API Key。
 * 会产生少量模型 API 费用，请按需使用 --limit。
 */
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath } from 'node:url'
import { buildChatCompletionsUrl } from '../src-electron/openaiUrl.js'
import { OPENUI_SYSTEM_PROMPT } from '../src/ai/openui-definitions.js'
import {
  normalizeOpenUiContent,
  looksLikeOpenUi,
  validateOpenUiContent
} from '../src/ai/openUiContent.js'

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function parseArgs(argv) {
  const out = { limit: Infinity, modelId: '', out: '' }
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--limit') out.limit = Number(argv[++i]) || Infinity
    else if (argv[i] === '--model') out.modelId = argv[++i] || ''
    else if (argv[i] === '--out') out.out = argv[++i] || ''
  }
  return out
}

function resolveConfigPath() {
  const defaultDir = path.join(projectRoot, 'app-data')
  const pointerPath = path.join(defaultDir, 'data-dir.json')
  let dir = defaultDir
  try {
    const pointer = JSON.parse(fs.readFileSync(pointerPath, 'utf8'))
    if (pointer?.dataDir && path.isAbsolute(pointer.dataDir)) dir = pointer.dataDir
  } catch { /* 无自定义指针，用默认目录 */ }
  return path.join(dir, 'config.json')
}

// A：结构化问题 + 注入提示词（auto 命中的场景），期望输出合法 UI
// B：闲聊/解释 + 注入提示词（force 模式的场景），观察是否会翻车
// C：不注入提示词（auto 未命中的场景），期望纯文本且不被误判为 UI
const CASES = [
  { id: 'A1', category: 'structured', injected: true, question: '列出最近一周未报工的日期，做成表格，并给出下一步操作按钮。' },
  { id: 'A2', category: 'structured', injected: true, question: '把三种缓存方案的优缺点做成对比表格：本地缓存、直接请求、定时同步。' },
  { id: 'A3', category: 'structured', injected: true, question: '统计：待办 12 条、已完成 8 条、逾期 3 条，用指标卡展示。' },
  { id: 'B1', category: 'plain-forced', injected: true, question: '你好，简单介绍一下你自己。' },
  { id: 'B2', category: 'plain-forced', injected: true, question: '解释一下为什么 HTTPS 比 HTTP 更安全，说清楚原理。' },
  { id: 'C1', category: 'plain-plain', injected: false, question: '你好，简单介绍一下你自己。' },
  { id: 'C2', category: 'plain-plain', injected: false, question: '解释一下为什么 HTTPS 比 HTTP 更安全，说清楚原理。' }
]

async function callModel(model, systemPrompt, question) {
  const url = buildChatCompletionsUrl(model.baseUrl)
  if (!url) throw new Error('模型 baseUrl 为空')
  const started = Date.now()
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${model.apiKey}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      model: model.modelName,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: question }
      ],
      stream: false,
      // 提示词里带报工模板，模型输出可能较长；给足空间，避免探测脚本自己造成截断。
      max_tokens: 1600,
      temperature: 0.2
    }),
    signal: AbortSignal.timeout(90000)
  })
  const text = await res.text()
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 300)}`)
  let payload
  try { payload = JSON.parse(text) } catch { throw new Error(`响应不是 JSON: ${text.slice(0, 300)}`) }
  const content = payload?.choices?.[0]?.message?.content
  if (typeof content !== 'string') throw new Error(`响应缺少 content: ${text.slice(0, 300)}`)
  return {
    content,
    elapsedMs: Date.now() - started,
    finishReason: payload?.choices?.[0]?.finish_reason || ''
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  const configPath = resolveConfigPath()
  const config = JSON.parse(fs.readFileSync(configPath, 'utf8'))
  const models = config.customModels || []
  const selected = models.find(m => m.id === (args.modelId || config.selectedModelId)) || models[0]
  if (!selected) throw new Error('未找到可用的模型配置')
  if (!selected.apiKey) throw new Error('模型缺少 API Key，无法执行探测')

  const cases = CASES.slice(0, args.limit === Infinity ? CASES.length : args.limit)
  console.log(`[openui-probe] 模型 ${selected.providerLabel || selected.provider} / ${selected.modelName}，共 ${cases.length} 条用例（会产生少量 API 费用）`)

  const results = []
  for (const item of cases) {
    const systemPrompt = (config.systemPrompt || '') + (item.injected ? `\n\n${OPENUI_SYSTEM_PROMPT}` : '')
    const row = {
      id: item.id,
      category: item.category,
      injected: item.injected,
      question: item.question
    }
    try {
      const { content, elapsedMs, finishReason } = await callModel(selected, systemPrompt, item.question)
      const normalized = normalizeOpenUiContent(content)
      const detected = looksLikeOpenUi(content)
      const validation = detected ? validateOpenUiContent(content) : { ok: false, reason: 'not-openui' }
      Object.assign(row, {
        elapsedMs,
        finishReason,
        looksLikeOpenUi: detected,
        renderable: detected && validation.ok,
        validation: { ok: validation.ok, reason: validation.reason || '', errors: validation.errors || [] },
        contentLength: normalized.length,
        contentSample: normalized.slice(0, 1400)
      })
      console.log(`  ${item.id}: ${row.renderable ? 'OK' : `FALLBACK(${row.validation.reason})`} ${elapsedMs}ms`)
    } catch (error) {
      Object.assign(row, { error: String(error?.message || error), renderable: false })
      console.log(`  ${item.id}: ERROR ${row.error.slice(0, 120)}`)
    }
    results.push(row)
  }

  const byCategory = {}
  for (const r of results) {
    const g = byCategory[r.category] || (byCategory[r.category] = { total: 0, renderable: 0, fallback: 0, error: 0 })
    g.total++
    if (r.error) g.error++
    else if (r.renderable) g.renderable++
    else g.fallback++
  }
  const structured = byCategory.structured || { total: 0, renderable: 0 }
  const plainPlain = byCategory['plain-plain'] || { total: 0, renderable: 0 }
  const reasonCounts = {}
  for (const r of results) {
    const key = r.error ? 'error' : (r.validation?.reason || 'ok')
    reasonCounts[key] = (reasonCounts[key] || 0) + 1
  }

  const report = {
    generatedAt: new Date().toISOString(),
    model: {
      id: selected.id,
      provider: selected.provider,
      providerLabel: selected.providerLabel || selected.provider,
      modelName: selected.modelName,
      baseUrl: selected.baseUrl
    },
    // 结构化问题在注入提示词后的合法输出率——决定是否默认开启的核心指标
    structuredRenderableRate: structured.total ? Number((structured.renderable / structured.total).toFixed(3)) : null,
    // 未注入提示词时被误判为 OpenUI 的比例，应为 0
    plainFalsePositiveRate: plainPlain.total ? Number((plainPlain.renderable / plainPlain.total).toFixed(3)) : null,
    byCategory,
    reasonCounts,
    results
  }

  const outPath = args.out || path.join(os.tmpdir(), 'openui-model-probe.json')
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2))
  console.log(`\n[openui-probe] 结构化合法输出率: ${report.structuredRenderableRate}, 纯文本误判率: ${report.plainFalsePositiveRate}`)
  console.log(`[openui-probe] 结果: ${outPath}`)
}

main().catch((error) => {
  console.error('[openui-probe] failed:', error.message)
  process.exit(1)
})
