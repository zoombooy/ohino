/**
 * 给 sheets renderer 的 window.__genofficeControl 增加 `cmd: "context"` 命令，
 * 供 AI 面板空状态推荐读取当前工作簿的表头与样本行。
 *
 * 做法：把原本的透传函数包一层，拦截 context 命令；其它命令原样转发，
 * 不改变 handleSheetsControl 的任何既有行为。读数据只用 Univer 公开的
 * getActiveSheet / getRange / getValues（handleSheetsControl 本身已在用）。
 *
 * 幂等：重复执行不会叠加；由 build-office.mjs 在 stage 之后调用，
 * 保证 npm run office:build 不会把补丁冲掉。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..')
const TARGET = path.join(ROOT, 'resources', 'office', 'sheets', 'renderer', 'assets')

// 上游压缩产物里这段赋值跨行且空白不稳定，用正则容忍空白差异。
const CONTROL_RE = /window\.__genofficeControl\s*=\s*\(req\)\s*=>\s*handleSheetsControl\(\s*req,\s*univerRef\.current\?\.univerAPI\.getActiveWorkbook\(\),\s*lazyWorkbookRef\.current\s*!==\s*null\s*\);/

const WRAPPED = `window.__genofficeControl = (req) => {
      if (req && req.cmd === "context") {
        const wb = univerRef.current?.univerAPI.getActiveWorkbook();
        if (!wb || lazyWorkbookRef.current === null) return { status: "not_ready" };
        try {
          const sheet = wb.getActiveSheet();
          const rows = Math.min(Math.max(Number(req.rows) || 8, 2), 30);
          const cols = Math.min(Math.max(Number(req.cols) || 12, 2), 30);
          const range = sheet.getRange(0, 0, rows, cols);
          const values = range.getValues();
          return {
            status: "ok",
            result: {
              sheet: sheet.getSheetName(),
              sheetNames: wb.getSheets().map((s) => s.getSheetName()),
              values: values.map((row) => row.map((cell) => {
                const v = cell && typeof cell === "object" && "v" in cell ? cell.v : cell;
                return v === null || v === undefined ? "" : String(v).slice(0, 120);
              })),
            },
          };
        } catch (e) {
          return { status: "error", error: { message: String(e && e.message || e) } };
        }
      }
      return handleSheetsControl(
        req,
        univerRef.current?.univerAPI.getActiveWorkbook(),
        lazyWorkbookRef.current !== null
      );
    };`

export function patchSheetsContext() {
  if (!fs.existsSync(TARGET)) return { changed: false, reason: 'no renderer assets' }
  const files = fs.readdirSync(TARGET).filter((f) => f.endsWith('.js'))
  const results = []
  for (const file of files) {
    const p = path.join(TARGET, file)
    const src = fs.readFileSync(p, 'utf8')
    if (src.includes('req.cmd === "context"')) {
      results.push({ file, changed: false, reason: 'already patched' })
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
  for (const r of patchSheetsContext()) {
    console.log(`[office] sheets context ${r.file}: ${r.changed ? 'patched' : r.reason}`)
  }
}
