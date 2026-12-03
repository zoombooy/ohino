import fs from 'node:fs'
import { officeDefaultSaveDir, openOfficeFile, isOfficeAvailable, uniqueOfficePath } from './office-host.js'
import { buildChatWorkbook, buildChatDocx, sanitizeOfficeName } from './chat-office-format.js'

/**
 * 把对话里抽取出的表格或文档落盘到 Office 默认目录，并在编辑器中打开。
 * 渲染层负责结构化抽取（OpenUI AST / Markdown 表格），这里只做受控写入。
 */
export async function syncChatToOffice({ name, tables, markdown } = {}) {
  if (!isOfficeAvailable()) {
    return { success: false, error: 'Office 编辑器未就绪，请先执行 npm run office:build' }
  }
  const base = sanitizeOfficeName(name, '对话结果')
  const dir = officeDefaultSaveDir()
  fs.mkdirSync(dir, { recursive: true })

  const list = Array.isArray(tables) ? tables.filter(t => Array.isArray(t?.rows) && t.rows.length) : []
  let filePath
  let kind = 'doc'

  if (list.length) {
    kind = 'sheet'
    filePath = uniqueOfficePath(dir, `${base}.xlsx`)
    fs.writeFileSync(filePath, buildChatWorkbook(list))
  } else {
    const content = String(markdown || '').trim()
    if (!content) return { success: false, error: '当前回答没有可同步的表格或文档内容' }
    filePath = uniqueOfficePath(dir, `${base}.docx`)
    fs.writeFileSync(filePath, buildChatDocx(content))
  }

  const opened = await openOfficeFile(filePath, { notifyOpened: true })
  if (!opened?.success) return { success: false, error: opened?.error || 'Office 文件已保存但打开失败' }
  return {
    success: true,
    kind,
    type: opened.type,
    viewId: opened.viewId,
    filePath: opened.filePath || filePath
  }
}
