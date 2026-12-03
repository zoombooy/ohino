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
const METHOD_ANCHOR = '  async setAiSettings(settings) {\n    await electron.ipcRenderer.invoke(IPC_CHANNELS.aiSetSettings, settings);\n  },'
// docs / slides preload 用简写箭头函数暴露 API
const SHORT_ANCHOR = '  setAiSettings: (settings) => electron.ipcRenderer.invoke("ai:set-settings", settings),'

function buildPatch(injectSource) {
  const literal = JSON.stringify(injectSource)
  // executeJavaScript 在主 world 执行（区别于 executeJavaScriptInIsolatedWorld），
  // 因此注入脚本能读到 contextBridge 暴露的 window.desktopApi / desktop / slidesApi。
  return `${MARKER}\ntry {\n  Promise.resolve(electron.webFrame.executeJavaScript(${literal})).catch((e) => console.warn('[ohino] ai model selector inject failed:', e));\n} catch (e) { console.warn('[ohino] ai model selector inject failed:', e); }\n`
}

export function patchPreload(preloadPath, injectSource) {
  if (!fs.existsSync(preloadPath)) return { changed: false, reason: 'no preload' }
  let src = fs.readFileSync(preloadPath, 'utf8')
  if (src.includes(MARKER)) {
    // 已打过补丁：若注入源码更新，替换 marker 之后的内容
    const idx = src.indexOf(MARKER)
    const next = src.slice(0, idx) + buildPatch(injectSource)
    if (next !== src) {
      fs.writeFileSync(preloadPath, next)
      return { changed: true, reason: 'inject source updated' }
    }
    return { changed: false, reason: 'already patched' }
  }

  let changed = false
  if (src.includes(CHANNEL_ANCHOR)) {
    src = src.replace(
      CHANNEL_ANCHOR,
      `${CHANNEL_ANCHOR}\n  aiGetModels: "ohino:ai-get-models",\n  aiSelectModel: "ohino:ai-select-model",`,
    )
    changed = true
  }
  if (src.includes(METHOD_ANCHOR)) {
    src = src.replace(
      METHOD_ANCHOR,
      `${METHOD_ANCHOR}\n  async getAiModels() {\n    return electron.ipcRenderer.invoke(IPC_CHANNELS.aiGetModels);\n  },\n  async selectAiModel(id) {\n    return electron.ipcRenderer.invoke(IPC_CHANNELS.aiSelectModel, id);\n  },`,
    )
    changed = true
  }
  if (src.includes(SHORT_ANCHOR)) {
    src = src.replace(
      SHORT_ANCHOR,
      `${SHORT_ANCHOR}\n  getAiModels: () => electron.ipcRenderer.invoke("ohino:ai-get-models"),\n  selectAiModel: (id) => electron.ipcRenderer.invoke("ohino:ai-select-model", id),`,
    )
    changed = true
  }
  if (!changed) return { changed: false, reason: 'anchors not found' }

  src += '\n' + buildPatch(injectSource)
  fs.writeFileSync(preloadPath, src)
  return { changed: true }
}

export function patchAllEditorPreloads() {
  const injectSource = fs.readFileSync(INJECT_FILE, 'utf8')
  const results = []
  for (const editor of ['docs', 'sheets', 'slides', 'pdf']) {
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
