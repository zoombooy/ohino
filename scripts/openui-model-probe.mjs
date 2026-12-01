#!/usr/bin/env node
/**
 * 生成式 UI 真实模型输出率诊断（只读）。
 *
 * 目的：回答「模型在按真实模式路由注入 OpenUI 提示词后，有多大比例能吐出
 * 合法、可直接渲染的 OpenUI Lang」，并对比各厂商/模型的表现。
 *
 * 用法：
 *   node scripts/openui-model-probe.mjs                    # 当前选中模型，全部用例
 *   node scripts/openui-model-probe.mjs --all             # 所有已配置 API Key 的模型
 *   node scripts/openui-model-probe.mjs --model <id>      # 指定 customModels 里的模型 id
 *   node scripts/openui-model-probe.mjs --cases A1,A2     # 只跑指定用例
 *   node scripts/openui-model-probe.mjs --limit 3         # 只跑前 3 条（省 token）
 *   node scripts/openui-model-probe.mjs --out <path>      # 自定义结果文件
 *
 * 只发起只读的 chat/completions 调用，不写任何业务数据，不回显 API Key。
 * 会产生少量模型 API 费用，请按需使用 --cases / --limit。
 */
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath } from 'node:url'
import { buildChatCompletionsUrl } from '../src-electron/openaiUrl.js'
import { OPENUI_SYSTEM_PROMPT } from '../src/ai/openui-definitions.js'
import { shouldInjectGenerativeUiPrompt } from '../src/ai/openUiIntent.js'
import {
  normalizeOpenUiContent,
  looksLikeOpenUi,
  validateOpenUiContent,
  repairOpenUiContent,
  countOpenUiComponentCalls
} from '../src/ai/openUiContent.js'

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function parseArgs(argv) {
  const out = { limit: Infinity, modelId: '', out: '', all: false, cases: null }
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--limit') out.limit = Number(argv[++i]) || Infinity
    else if (argv[i] === '--model') out.modelId = argv[++i] || ''
    else if (argv[i] === '--out') out.out = argv[++i] || ''
    else if (argv[i] === '--all') out.all = true
    else if (argv[i] === '--cases') out.cases = new Set(String(argv[++i] || '').split(',').map(s => s.trim()).filter(Boolean))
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

// mode 走真实的 resolveUiMode：A 类 auto 命中结构化意图，B 类测 force，C 类 auto 不命中。
// B3 额外绕过 force 护栏强行注入，专门验证「提示词逃生舱」是否单独生效。
const CASES = [
  { id: 'A1', category: 'structured', mode: 'auto', question: '列出最近一周未报工的日期，做成表格，并给出下一步操作按钮。' },
  { id: 'A2', category: 'structured', mode: 'auto', question: '把三种缓存方案的优缺点做成对比表格：本地缓存、直接请求、定时同步。' },
  { id: 'A3', category: 'structured', mode: 'auto', question: '统计：待办 12 条、已完成 8 条、逾期 3 条，用指标卡展示。' },
  { id: 'B1', category: 'plain-forced', mode: 'force', question: '你好，简单介绍一下你自己。' },
  { id: 'B2', category: 'long-form-guard', mode: 'force', question: '解释一下为什么 HTTPS 比 HTTP 更安全，说清楚原理。' },
  { id: 'B3', category: 'long-form-bypass', mode: 'force', forceInject: true, question: '解释一下为什么 HTTPS 比 HTTP 更安全，说清楚原理。' },
  { id: 'C1', category: 'plain-plain', mode: 'auto', question: '你好，简单介绍一下你自己。' },
  { id: 'C2', category: 'plain-plain', mode: 'auto', question: '解释一下为什么 HTTPS 比 HTTP 更安全，说清楚原理。' }
]

function isInjected(item) {
  return item.forceInject ? true : shouldInjectGenerativeUiPrompt(item.mode, item.question)
}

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

function summarize(results) {
  const byCategory = {}
  for (const r of results) {
    const g = byCategory[r.category] || (byCategory[r.category] = { total: 0, renderable: 0, fallback: 0, error: 0 })
    g.total++
    if (r.error) g.error++
    else if (r.effectiveRenderable) g.renderable++
    else g.fallback++
  }
  const structured = byCategory.structured || { total: 0, renderable: 0 }
  const plainPlain = byCategory['plain-plain'] || { total: 0, renderable: 0 }
  const guarded = results.filter(r => r.category === 'long-form-guard' || r.category === 'long-form-bypass')
  const guardedClean = guarded.filter(r => !r.error && r.looksLikeOpenUi === false).length
  const reasonCounts = {}
  for (const r of results) {
    const key = r.error ? 'error' : (r.rawValidation?.reason || 'ok')
    reasonCounts[key] = (reasonCounts[key] || 0) + 1
  }
  const structuredRows = results.filter(r => r.category === 'structured')
  return {
    byCategory,
    reasonCounts,
    // 模型原始输出即合法的比例（不掩盖模型问题）
    structuredRawRate: structuredRows.length
      ? Number((structuredRows.filter(r => r.rawRenderable).length / structuredRows.length).toFixed(3)) : null,
    // 叠加保守括号修复后，用户实际看到 UI 的比例
    structuredEffectiveRate: structuredRows.length
      ? Number((structuredRows.filter(r => r.effectiveRenderable).length / structuredRows.length).toFixed(3)) : null,
    // 兼容旧报告字段
    structuredRenderableRate: structured.total ? Number((structured.renderable / structured.total).toFixed(3)) : null,
    // 未注入提示词时被误判为 OpenUI 的比例，应为 0
    plainFalsePositiveRate: plainPlain.total ? Number((plainPlain.renderable / plainPlain.total).toFixed(3)) : null,
    // 长文场景没有硬凑出 OpenUI Lang 的比例，应为 1
    longFormGuardRate: guarded.length ? Number((guardedClean / guarded.length).toFixed(3)) : null,
    repairedCount: results.filter(r => r.repaired).length
  }
}

async function runModel(model, cases, systemPromptBase) {
  console.log(`[openui-probe] 模型 ${model.providerLabel || model.provider} / ${model.modelName}，共 ${cases.length} 条用例（会产生少量 API 费用）`)
  const results = []
  for (const item of cases) {
    const injected = isInjected(item)
    const systemPrompt = systemPromptBase + (injected ? `\n\n${OPENUI_SYSTEM_PROMPT}` : '')
    const row = {
      id: item.id,
      category: item.category,
      mode: item.mode,
      forceInject: !!item.forceInject,
      injected,
      question: item.question
    }
    try {
      const { content, elapsedMs, finishReason } = await callModel(model, systemPrompt, item.question)
      const normalized = normalizeOpenUiContent(content)
      const detected = looksLikeOpenUi(content)
      const rawValidation = detected ? validateOpenUiContent(content) : { ok: false, reason: 'not-openui' }
      const repair = repairOpenUiContent(content)
      Object.assign(row, {
        elapsedMs,
        finishReason,
        looksLikeOpenUi: detected,
        rawRenderable: detected && rawValidation.ok,
        effectiveRenderable: repair.ok,
        repaired: repair.repaired,
        rawValidation: { ok: rawValidation.ok, reason: rawValidation.reason || '', errors: rawValidation.errors || [] },
        componentCalls: countOpenUiComponentCalls(content),
        contentLength: normalized.length,
        // 保存完整内容，避免短预览再次造成「误判为截断」。
        contentSample: normalized
      })
      const flag = row.effectiveRenderable ? (row.repaired ? 'OK(REPAIRED)' : 'OK') : `FALLBACK(${rawValidation.reason})`
      console.log(`  ${item.id}: ${flag} ${elapsedMs}ms injected=${injected}`)
    } catch (error) {
      Object.assign(row, { error: String(error?.message || error), rawRenderable: false, effectiveRenderable: false, repaired: false })
      console.log(`  ${item.id}: ERROR ${row.error.slice(0, 120)}`)
    }
    results.push(row)
  }
  return {
    model: {
      id: model.id,
      provider: model.provider,
      providerLabel: model.providerLabel || model.provider,
      modelName: model.modelName,
      baseUrl: model.baseUrl
    },
    ...summarize(results),
    results
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  const configPath = resolveConfigPath()
  const config = JSON.parse(fs.readFileSync(configPath, 'utf8'))
  const models = config.customModels || []
  const systemPromptBase = config.systemPrompt || ''

  let cases = CASES
  if (args.cases) cases = cases.filter(c => args.cases.has(c.id))
  if (args.limit !== Infinity) cases = cases.slice(0, args.limit)
  if (!cases.length) throw new Error('过滤后没有可运行的用例')

  let targets
  if (args.all) {
    targets = models.filter(m => m.apiKey)
  } else {
    const selected = models.find(m => m.id === (args.modelId || config.selectedModelId)) || models[0]
    if (!selected) throw new Error('未找到可用的模型配置')
    targets = [selected]
  }
  if (!targets.length) throw new Error('没有配置了 API Key 的模型可跑')

  const skipped = args.all
    ? models.filter(m => !m.apiKey).map(m => ({ id: m.id, providerLabel: m.providerLabel || m.provider, reason: '未配置 API Key' }))
    : []

  const reports = []
  for (const model of targets) {
    if (!model.apiKey) {
      skipped.push({ id: model.id, providerLabel: model.providerLabel || model.provider, reason: '未配置 API Key' })
      continue
    }
    try {
      reports.push(await runModel(model, cases, systemPromptBase))
    } catch (error) {
      skipped.push({ id: model.id, providerLabel: model.providerLabel || model.provider, reason: String(error?.message || error) })
    }
  }

  const generatedAt = new Date().toISOString()
  const defaultOut = args.all ? 'openui-model-probe-all.json' : 'openui-model-probe.json'
  const outPath = args.out || path.join(os.tmpdir(), defaultOut)

  const report = args.all
    ? { generatedAt, caseCount: cases.length, models: reports, skipped }
    : { generatedAt, ...(reports[0] || {}), results: reports[0]?.results || [] }

  fs.writeFileSync(outPath, JSON.stringify(report, null, 2))
  console.log('\n[openui-probe] 汇总：')
  for (const r of reports) {
    console.log(`  ${r.model.providerLabel} / ${r.model.modelName}: 原始 ${r.structuredRawRate} → 修复后 ${r.structuredEffectiveRate}，误判 ${r.plainFalsePositiveRate}，长文护栏 ${r.longFormGuardRate}，修复 ${r.repairedCount} 条`)
  }
  if (skipped.length) console.log(`  跳过: ${skipped.map(s => `${s.providerLabel}(${s.reason})`).join(', ')}`)
  console.log(`[openui-probe] 结果: ${outPath}`)
}

main().catch((error) => {
  console.error('[openui-probe] failed:', error.message)
  process.exit(1)
})
