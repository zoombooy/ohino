/**
 * 修复 slides renderer 上游构建里的双 React 实例问题。
 *
 * 上游 bundle 同时包含 react$1（ReactDOM 使用）和 react 两份 CommonJS 副本。
 * App 的 useAutoSavePref 与 its-fine 的 hooks 分别落在两份副本上，渲染时
 * ReactSharedInternals.H 为 null，报 `Cannot read properties of null (reading
 * 'useState'/'useContext')`，整个演示文稿界面白屏。
 *
 * 这里把第二份副本的 hooks 引用与默认导出统一到 ReactDOM 使用的 react$1。
 * 幂等，由 build-office.mjs 在 stage 之后调用，重构建不会丢失。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..')
const TARGET = path.join(ROOT, 'resources', 'office', 'slides', 'renderer', 'assets')

const DEFAULT_EXPORT_FROM = 'const r = /* @__PURE__ */ getDefaultExportFromCjs(reactExports);'
const DEFAULT_EXPORT_TO = 'const r = React;'

export function patchSlidesReactRuntime(targetDir = TARGET) {
  if (!fs.existsSync(targetDir)) return { changed: false, reason: 'no renderer assets' }
  const results = []
  for (const file of fs.readdirSync(targetDir).filter((f) => f.endsWith('.js'))) {
    const p = path.join(targetDir, file)
    let src = fs.readFileSync(p, 'utf8')
    if (!src.includes('var reactExports = requireReact();')) {
      results.push({ file, changed: false, reason: 'no duplicate React copy' })
      continue
    }
    let changed = false
    if (src.includes(DEFAULT_EXPORT_FROM)) {
      src = src.replace(DEFAULT_EXPORT_FROM, DEFAULT_EXPORT_TO)
      changed = true
    }
    if (/reactExports\./.test(src)) {
      src = src.replace(/reactExports\./g, () => 'reactExports$1.')
      changed = true
    }
    if (changed) fs.writeFileSync(p, src)
    results.push({ file, changed, reason: changed ? 'React runtime unified' : 'already patched' })
  }
  return results
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  for (const r of patchSlidesReactRuntime()) {
    console.log(`[office] slides react runtime ${r.file}: ${r.changed ? r.reason : r.reason}`)
  }
}
