import XLSX from 'xlsx'
import AdmZip from 'adm-zip'

/** Office 文件名/工作表名通用清理：去掉路径与 Windows 非法字符 */
export function sanitizeOfficeName(input, fallback = '对话结果') {
  const base = String(input || '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[\\/:*?"<>|]/g, '')
    .replace(/[\u0000-\u001f]/g, '')
    .replace(/\.+$/g, '')
    .trim()
    .slice(0, 60)
  return base || fallback
}

/** XLSX 工作表名限制：31 字符、非法字符、重名自动加序号 */
function uniqueSheetName(raw, used) {
  const clean = sanitizeOfficeName(raw, '表格').replace(/[\[\]:*?/\\]/g, '').slice(0, 31) || '表格'
  let name = clean
  let n = 2
  while (used.has(name.toLowerCase())) {
    const suffix = ` (${n})`
    name = `${clean.slice(0, 31 - suffix.length)}${suffix}`
    n += 1
  }
  used.add(name.toLowerCase())
  return name
}

/** 把对话抽取出的表格转成 xlsx 工作簿 buffer（一表一个 Sheet） */
export function buildChatWorkbook(tables = []) {
  const workbook = XLSX.utils.book_new()
  const used = new Set()
  tables.forEach((table, index) => {
    const columns = Array.isArray(table?.columns) ? table.columns : []
    const rows = Array.isArray(table?.rows) ? table.rows : []
    const header = columns.map(col => sanitizeOfficeName(col?.title || col?.key || '列', '列'))
    const body = rows.map(row => columns.map(col => {
      const value = row?.[col?.key]
      if (value === null || value === undefined) return ''
      if (typeof value === 'object') return JSON.stringify(value)
      return value
    }))
    const aoa = header.length ? [header, ...body] : body
    const sheet = XLSX.utils.aoa_to_sheet(aoa)
    // 给每列一个可读宽度，便于在 Office 编辑器里直接查看
    sheet['!cols'] = header.map((title, i) => {
      const widest = body.reduce((max, row) => Math.max(max, String(row[i] ?? '').length), 0)
      return { wch: Math.min(60, Math.max(10, title.length * 2 + 2, widest + 2)) }
    })
    XLSX.utils.book_append_sheet(
      workbook,
      sheet,
      uniqueSheetName(table?.title || `表格${index + 1}`, used)
    )
  })
  return XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' })
}

/** XML 文本转义（docx 的 w:t 内容） */
function xmlEscape(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

/** 极简行内格式：支持 **粗体** 与 `代码`，不引入 HTML 依赖 */
function inlineRuns(text) {
  const parts = String(text ?? '').split(/(\*\*[^*]+\*\*|`[^`]+`)/g).filter(Boolean)
  return parts.map((part) => {
    if (part.startsWith('**') && part.endsWith('**')) {
      return `<w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">${xmlEscape(part.slice(2, -2))}</w:t></w:r>`
    }
    if (part.startsWith('`') && part.endsWith('`')) {
      return '<w:r><w:rPr><w:rFonts w:ascii="Consolas" w:hAnsi="Consolas"/></w:rPr>'
        + `<w:t xml:space="preserve">${xmlEscape(part.slice(1, -1))}</w:t></w:r>`
    }
    return `<w:t xml:space="preserve">${xmlEscape(part)}</w:t>`
  }).join('')
}

function paragraph(text, style) {
  const pPr = style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ''
  return `<w:p>${pPr}<w:r>${inlineRuns(text)}</w:r></w:p>`
}

function tableXml(columns, rows) {
  if (!columns.length || !rows.length) return ''
  const border = '<w:tcBorders>'
    + '<w:top w:val="single" w:sz="4" w:color="BFBFBF"/>'
    + '<w:left w:val="single" w:sz="4" w:color="BFBFBF"/>'
    + '<w:bottom w:val="single" w:sz="4" w:color="BFBFBF"/>'
    + '<w:right w:val="single" w:sz="4" w:color="BFBFBF"/>'
    + '</w:tcBorders>'
  const makeRow = (cells, header) => `<w:tr>${cells.map(cell => (
    `<w:tc><w:tcPr>${border}</w:tcPr><w:p>${header ? '<w:pPr><w:rPr><w:b/></w:rPr></w:pPr>' : ''}`
    + `<w:r>${header ? '<w:rPr><w:b/></w:rPr>' : ''}<w:t xml:space="preserve">${xmlEscape(cell)}</w:t></w:r></w:p></w:tc>`
  )).join('')}</w:tr>`
  return '<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr>'
    + makeRow(columns, true)
    + rows.map(row => makeRow(columns.map(col => row?.[col] ?? ''), false)).join('')
    + '</w:tbl><w:p/>'
}

/** 把回答 Markdown 转成最小可编辑 docx（无需 jsdom / 外部 CLI） */
export function buildChatDocx(markdown) {
  const lines = String(markdown || '').split(/\r?\n/)
  const body = []
  let i = 0
  let inCode = false
  while (i < lines.length) {
    const line = lines[i]
    if (line.trim().startsWith('```')) {
      inCode = !inCode
      i += 1
      continue
    }
    if (inCode) {
      body.push(`<w:p><w:r><w:rPr><w:rFonts w:ascii="Consolas" w:hAnsi="Consolas"/></w:rPr>`
        + `<w:t xml:space="preserve">${xmlEscape(line)}</w:t></w:r></w:p>`)
      i += 1
      continue
    }
    const heading = line.match(/^(#{1,3})\s+(.+)$/)
    if (heading) {
      body.push(paragraph(heading[2], `Heading${heading[1].length}`))
      i += 1
      continue
    }
    const bullet = line.match(/^\s*[-*]\s+(.+)$/)
    if (bullet) {
      body.push(paragraph(`• ${bullet[1]}`))
      i += 1
      continue
    }
    if (/^\s*>\s?/.test(line)) {
      body.push(paragraph(`「${line.replace(/^\s*>\s?/, '')}」`))
      i += 1
      continue
    }
    const trimmed = line.trim()
    if (trimmed.startsWith('|') && trimmed.endsWith('|') && i + 1 < lines.length
      && /^\|\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|$/.test(lines[i + 1].trim())) {
      const columns = trimmed.slice(1, -1).split('|').map(x => x.trim())
      const rows = []
      i += 2
      while (i < lines.length && lines[i].trim().startsWith('|') && lines[i].trim().endsWith('|')) {
        const cells = lines[i].trim().slice(1, -1).split('|').map(x => x.trim())
        const row = {}
        columns.forEach((col, idx) => { row[col] = cells[idx] ?? '' })
        rows.push(row)
        i += 1
      }
      body.push(tableXml(columns, rows))
      continue
    }
    if (trimmed) body.push(paragraph(trimmed))
    i += 1
  }
  if (!body.length) body.push(paragraph(''))

  const documentXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>'
    + body.join('')
    + '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/>'
    + '<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr>'
    + '</w:body></w:document>'
  const stylesXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
    + '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>'
    + [1, 2, 3].map(n => `<w:style w:type="paragraph" w:styleId="Heading${n}">`
      + `<w:name w:val="heading ${n}"/><w:basedOn w:val="Normal"/>`
      + `<w:pPr><w:outlineLvl w:val="${n - 1}"/></w:pPr>`
      + `<w:rPr><w:b/><w:sz w:val="${22 - n * 2}"/></w:rPr></w:style>`).join('')
    + '</w:styles>'
  const zip = new AdmZip()
  zip.addFile('[Content_Types].xml', Buffer.from(
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
    + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
    + '<Default Extension="xml" ContentType="application/xml"/>'
    + '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
    + '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>'
    + '</Types>'
  ))
  zip.addFile('_rels/.rels', Buffer.from(
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
    + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>'
    + '</Relationships>'
  ))
  zip.addFile('word/_rels/document.xml.rels', Buffer.from(
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
    + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>'
    + '</Relationships>'
  ))
  zip.addFile('word/document.xml', Buffer.from(documentXml, 'utf8'))
  zip.addFile('word/styles.xml', Buffer.from(stylesXml, 'utf8'))
  return zip.toBuffer()
}
