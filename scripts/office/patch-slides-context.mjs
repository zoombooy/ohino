/**
 * 给 slides renderer 的 window.__genofficeControl 增加 `cmd: "context"` 命令，
 * 供 AI 面板空状态推荐读取当前演示文稿前几页的文本。
 *
 * 做法：把原本的透传函数包一层，拦截 context 命令；其它命令原样转发，
 * 不改变 handleSlidesControl 的任何既有行为。读数据只用 renderer 已有的
 * slide.nodes（文本在 node.paragraphs[].runs[].text）。
 *
 * 幂等：重复执行不会叠加；由 build-office.mjs 在 stage 之后调用，
 * 保证 npm run office:build 不会把补丁冲掉。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..')
const TARGET = path.join(ROOT, 'resources', 'office', 'slides', 'renderer', 'assets')

// 上游压缩产物里这段赋值跨行且空白不稳定，用正则容忍空白差异。
const CONTROL_RE = /window\.__genofficeControl\s*=\s*\(req\)\s*=>\s*handleSlidesControl\(\s*req,\s*\{[^}]*\}\s*\);/

const READ_TEXT = `const readNodeText = (n) => {
        if (!n || n.decoration) return "";
        let t = "";
        const paragraphs = Array.isArray(n.paragraphs) ? n.paragraphs : n.text && n.text.paragraphs;
        if (Array.isArray(paragraphs)) {
          for (const p of paragraphs) {
            if (Array.isArray(p && p.runs)) t += p.runs.map((r) => (r && r.text) || "").join("");
            t += "\\n";
          }
        } else if (n.text && Array.isArray(n.text.lines)) {
          // renderer 的 renderSlides 节点把文本放在 text.lines[].runs[]，
          // 不是 paragraphs；只认后者会让动态推荐拿到空上下文。
          for (const line of n.text.lines) {
            if (Array.isArray(line && line.runs)) t += line.runs.map((r) => (r && r.text) || "").join("");
            t += "\\n";
          }
        }
        if (n.type === "group" && Array.isArray(n.children)) t += n.children.map(readNodeText).join("\\n");
        return t.trim();
      };`

// 旧版补丁只认 paragraphs，无法读取 renderer 渲染节点里的 text.lines。
const OLD_READ_TEXT = `const readNodeText = (n) => {
        if (!n || n.decoration) return "";
        let t = "";
        if (Array.isArray(n.paragraphs)) {
          for (const p of n.paragraphs) {
            if (Array.isArray(p && p.runs)) t += p.runs.map((r) => (r && r.text) || "").join("");
            t += "\\n";
          }
        }
        if (n.type === "group" && Array.isArray(n.children)) t += n.children.map(readNodeText).join("\\n");
        return t.trim();
      };`

const WRAPPED = `window.__genofficeControl = (req) => {
      if (req && req.cmd === "context") {
        const st = { slides, path, current: current3, selectedIds, setCurrent, setSelectedIds, clearEditing: () => setEditing(null) };
        if (!st.path || !st.slides || st.slides.length === 0) return { status: "not_ready" };
        ${READ_TEXT}
        try {
          const max = Math.min(Math.max(Number(req.slides) || 3, 1), 8);
          const decks = st.slides.slice(0, max).map((s, i) => ({
            index: i,
            text: (s.nodes || []).map(readNodeText).filter(Boolean).join("\\n").slice(0, 1200),
          })).filter((d) => d.text);
          return { status: "ok", result: { total: st.slides.length, current: st.current, decks } };
        } catch (e) {
          return { status: "error", error: { message: String(e && e.message || e) } };
        }
      }
      return handleSlidesControl(
        req,
        { slides, path, current: current3, selectedIds, setCurrent, setSelectedIds, clearEditing: () => setEditing(null) }
      );
    };`

// 上游产物在 Windows 上是 CRLF，字面量匹配会漏掉旧版补丁。
const OLD_READ_TEXT_RE = new RegExp(
  OLD_READ_TEXT.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\\n/g, '\\r?\\n')
)
const READ_NODE_RE = /const readNodeText = \(n\) => \{[\s\S]*?\n\s*\};/

export function patchSlidesContext() {
  if (!fs.existsSync(TARGET)) return { changed: false, reason: 'no renderer assets' }
  const files = fs.readdirSync(TARGET).filter((f) => f.endsWith('.js'))
  const results = []
  for (const file of files) {
    const p = path.join(TARGET, file)
    const src = fs.readFileSync(p, 'utf8')
    if (src.includes('req.cmd === "context"')) {
      if (OLD_READ_TEXT_RE.test(src)) {
        fs.writeFileSync(p, src.replace(OLD_READ_TEXT_RE, READ_TEXT))
        results.push({ file, changed: true, reason: 'context text reader upgraded' })
      } else if (READ_NODE_RE.test(src) && !src.includes('n.text && n.text.paragraphs')) {
        fs.writeFileSync(p, src.replace(READ_NODE_RE, READ_TEXT))
        results.push({ file, changed: true, reason: 'context text reader upgraded' })
      } else {
        results.push({ file, changed: false, reason: 'already patched' })
      }
      continue
    }
    if (!CONTROL_RE.test(src)) {
      results.push({ file, changed: false, reason: 'anchor not found' })
      continue
    }
    fs.writeFileSync(p, src.replace(CONTROL_RE, WRAPPED))
    results.push({ file, changed: true, reason: 'context cmd added' })
  }
  return results
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  for (const r of patchSlidesContext()) {
    console.log(`[office] slides context ${r.file}: ${r.changed ? 'patched' : r.reason}`)
  }
}
