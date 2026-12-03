/**
 * 把「AI 面板模型选择器」注入片段打进各编辑器 preload。
 *
 * - 在 desktopApi 上暴露 getAiModels / selectAiModel（由主进程桥接层实现）
 * - 用 webFrame.executeJavaScript 把 scripts/office/ai-model-selector-inject.js
 *   注入到页面，在 header.ai-panel-header 里插入模型下拉框。
 *
 * 幂等：重复执行不会叠加补丁。由 build-office.mjs 在 stage 之后调用，
 * 保证 npm run office:build 不会把补丁冲掉。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..')
const INJECT_FILE = path.join(HERE, 'ai-model-selector-inject.js')
const MARKER = '/* ohino-ai-model-selector-patch */'
const CHANNEL_ANCHOR = '  aiSetSettings: "ai:set-settings",'
// upstream preload 的方法签名有两个变体：sheets 用 async 方法、docs/slides 用箭头函数。
// 用正则匹配，容忍空行/空白差异（之前用精确字符串导致 sheets 方法锚点不匹配、方法未插入）。
const ASYNC_METHOD_RE = /(\n\s*async setAiSettings\(settings\)\s*\{[\s\S]*?\n\s*\},)/
const SHORT_METHOD_RE = /(\n\s*setAiSettings:\s*\(settings\)\s*=>\s*electron\.ipcRenderer\.invoke\("ai:set-settings",\s*settings\),)/

function buildPatch(injectSource) {
  const literal = JSON.stringify(injectSource)
  // executeJavaScript 在主 world 执行（区别于 executeJavaScriptInIsolatedWorld），
  // 因此注入脚本能读到 contextBridge 暴露的 window.desktopApi / desktop / slidesApi。
  return `${MARKER}\ntry {\n  Promise.resolve(electron.webFrame.executeJavaScript(${literal})).catch((e) => console.warn('[ohino] ai model selector inject failed:', e));\n} catch (e) { console.warn('[ohino] ai model selector inject failed:', e); }\n`
}

export function patchPreload(preloadPath, injectSource) {
  if (!fs.existsSync(preloadPath)) return { changed: false, reason: 'no preload' }
  const original = fs.readFileSync(preloadPath, 'utf8')
  let src = original
  const reasons = []

  // 1) 补齐 IPC channel 常量
  if (src.includes(CHANNEL_ANCHOR) && !src.includes('aiGetModels: "ohino:ai-get-models"')) {
    src = src.replace(
      CHANNEL_ANCHOR,
      `${CHANNEL_ANCHOR}\n  aiGetModels: "ohino:ai-get-models",\n  aiSelectModel: "ohino:ai-select-model",`,
    )
    reasons.push('channels added')
  }

  // 2) 补齐暴露对象上的方法定义（关键：之前缺失导致 getAiModels undefined）
  // 判断前先剥离 marker 之后的注入段——注入脚本里也有 getAiModels 调用文本，会干扰判断。
  const codeBeforeInject = src.includes(MARKER) ? src.slice(0, src.indexOf(MARKER)) : src
  const hasMethod = /getAiModels\s*\(/.test(codeBeforeInject) || /getAiModels:/.test(codeBeforeInject)
  if (!hasMethod) {
    const asyncAdd = `\n  async getAiModels() {\n    return electron.ipcRenderer.invoke(IPC_CHANNELS.aiGetModels);\n  },\n  async selectAiModel(id) {\n    return electron.ipcRenderer.invoke(IPC_CHANNELS.aiSelectModel, id);\n  },`
    const shortAdd = `\n  getAiModels: () => electron.ipcRenderer.invoke("ohino:ai-get-models"),\n  selectAiModel: (id) => electron.ipcRenderer.invoke("ohino:ai-select-model", id),`
    if (ASYNC_METHOD_RE.test(src)) {
      src = src.replace(ASYNC_METHOD_RE, `$1${asyncAdd}`)
      reasons.push('async methods added')
    } else if (SHORT_METHOD_RE.test(src)) {
      src = src.replace(SHORT_METHOD_RE, `$1${shortAdd}`)
      reasons.push('short methods added')
    }
  }

  // 2.5) 补齐 aiChat 方法（slides 上游 preload 缺失，动态推荐需要它走 ai:chat）。
  // docs/sheets 已有；只在缺失时补，且判断前同样剥离注入段避免误判。
  const beforeForAiChat = src.includes(MARKER) ? src.slice(0, src.indexOf(MARKER)) : src
  const hasAiChat = /aiChat\s*\(/.test(beforeForAiChat) || /aiChat:/.test(beforeForAiChat)
  if (!hasAiChat && SHORT_METHOD_RE.test(beforeForAiChat)) {
    src = src.replace(
      SHORT_METHOD_RE,
      `$1\n  aiChat: (request) => electron.ipcRenderer.invoke("ai:chat", request),`,
    )
    reasons.push('aiChat added')
  }

  // 3) 写入/更新注入段（放在 marker 之后）
  const patch = buildPatch(injectSource)
  if (src.includes(MARKER)) {
    const idx = src.indexOf(MARKER)
    src = src.slice(0, idx) + patch
  } else {
    src += '\n' + patch
    reasons.push('inject appended')
  }

  if (src === original) return { changed: false, reason: 'already patched' }
  fs.writeFileSync(preloadPath, src)
  return { changed: true, reason: reasons.join(', ') || 'inject source updated' }
}

export function patchAllEditorPreloads() {
  const injectSource = fs.readFileSync(INJECT_FILE, 'utf8')
  const results = []
  // pdf 编辑器没有 AI 面板设置锚点，跳过（避免产生无意义补丁污染工作区）
  for (const editor of ['docs', 'sheets', 'slides']) {
    const p = path.join(ROOT, 'resources', 'office', editor, 'preload', 'index.js')
    results.push({ editor, ...patchPreload(p, injectSource) })
  }
  return results
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  for (const r of patchAllEditorPreloads()) {
    console.log(`[office] preload ${r.editor}: ${r.changed ? 'patched' : r.reason}`)
  }
}
