/**
 * 文档图谱 → Obsidian 风格双链 Markdown（纯函数）
 * ==============================================
 * 把「知识洞察」里看得见但带不走的图谱导出成本地明文：每个概念 / 每篇文档
 * 都是一个二级标题，其余位置用 [[双链]] 引用，用 Obsidian 打开即可反向链接跳转。
 * 不依赖任何第三方库，不含专有格式，不访问网络。
 */

function asText(value) {
  return value == null ? '' : String(value).trim()
}

function esc(text) {
  return asText(text).replace(/\r/g, '').replace(/\n+/g, ' ').replace(/\|/g, '\\|')
}

function wiki(name) {
  return `[[${esc(name)}]]`
}

function quote(text, max = 220) {
  const clean = asText(text).replace(/\s+/g, ' ')
  const short = clean.length > max ? `${clean.slice(0, max - 1)}…` : clean
  return short ? `> ${short.replace(/\n/g, '\n> ')}` : ''
}

/**
 * @param {Array} cards 文档卡片（buildDocumentCards 的产物）
 * @param {{ generatedAt?: string, title?: string }} options
 * @returns {{ content: string, filename: string, stats: object }}
 */
export function exportDocumentGraphMarkdown(cards = [], { generatedAt = '', title = '知识图谱' } = {}) {
  const list = Array.isArray(cards) ? cards.filter(Boolean) : []
  const byId = new Map(list.map(card => [String(card.id), card]))

  const conceptMap = new Map()
  for (const card of list) {
    for (const tag of card.tags || []) {
      if (!tag?.id) continue
      const name = asText(tag.name || tag.id)
      if (!conceptMap.has(tag.id)) conceptMap.set(tag.id, { id: tag.id, name, docIds: [] })
      conceptMap.get(tag.id).docIds.push(String(card.id))
    }
  }
  const concepts = [...conceptMap.values()].sort((a, b) => b.docIds.length - a.docIds.length || a.name.localeCompare(b.name))
  const edgeCount = concepts.reduce((sum, item) => sum + item.docIds.length, 0)

  const lines = []
  lines.push('---')
  lines.push(`generated: ${generatedAt || new Date().toISOString()}`)
  lines.push('source: ohino 知识洞察（本地导出）')
  lines.push(`documents: ${list.length}`)
  lines.push(`concepts: ${concepts.length}`)
  lines.push(`edges: ${edgeCount}`)
  lines.push('---')
  lines.push('')
  lines.push(`# ${esc(title)}`)
  lines.push('')
  lines.push('> 由 ohino 本机生成，全部内容留在本机。用 Obsidian 打开即可通过 `[[双链]]` 与反向链接浏览；本文件不含任何专有格式。')
  lines.push('')

  lines.push('## 概念索引')
  lines.push('')
  if (!concepts.length) {
    lines.push('_尚未从文档中抽取到概念。_')
  } else {
    for (const concept of concepts) {
      lines.push(`- ${wiki(concept.name)} · ${concept.docIds.length} 篇文档`)
    }
  }
  lines.push('')
  lines.push('## 文档索引')
  lines.push('')
  if (!list.length) {
    lines.push('_知识库中还没有文档。_')
  } else {
    for (const card of list) {
      const tagLinks = (card.tags || []).map(tag => wiki(tag.name || tag.id)).join('、')
      lines.push(`- ${wiki(card.title)} · ${esc(card.fileType || 'FILE')} · ${card.chunkCount || 0} 个分块${tagLinks ? ` · ${tagLinks}` : ''}`)
    }
  }
  lines.push('')
  lines.push('---')
  lines.push('')

  for (const concept of concepts) {
    lines.push(`## ${esc(concept.name)}`)
    lines.push('')
    lines.push(`**类型**：概念　**关联文档**：${concept.docIds.length}`)
    lines.push('')
    if (!concept.docIds.length) {
      lines.push('_无关联文档_')
    } else {
      for (const docId of concept.docIds) {
        const card = byId.get(docId)
        if (!card) continue
        const evidence = (card.evidence || []).find(item => asText(item.snippet))
        lines.push(`- ${wiki(card.title)}${evidence ? ` — ${esc(evidence.snippet).slice(0, 90)}` : ''}`)
      }
    }
    lines.push('')
  }

  lines.push('---')
  lines.push('')
  for (const card of list) {
    lines.push(`## ${esc(card.title)}`)
    lines.push('')
    lines.push(`**类型**：${esc(card.fileType || 'FILE')}　**分块**：${card.chunkCount || 0}　**修改时间**：${esc(card.modifiedAt || '—')}`)
    lines.push('')
    if (card.sourcePath) lines.push(`**来源路径**：\`${esc(card.sourcePath)}\``)
    lines.push('')
    lines.push('### 抽取概念')
    lines.push('')
    const tags = card.tags || []
    if (tags.length) for (const tag of tags) lines.push(`- ${wiki(tag.name || tag.id)}`)
    else lines.push('_未抽取到概念_')
    lines.push('')
    lines.push('### 原文证据')
    lines.push('')
    const evidence = card.evidence || []
    if (evidence.length) {
      for (const item of evidence) {
        const body = quote(item.snippet)
        if (body) lines.push(body)
        if (item.sourcePath) lines.push(`<small>来源：\`${esc(item.sourcePath)}\`</small>`)
        lines.push('')
      }
    } else {
      lines.push('_暂无证据片段_')
      lines.push('')
    }
    lines.push('### 关联文档')
    lines.push('')
    const related = (card.relatedIds || []).map(id => byId.get(String(id))).filter(Boolean)
    if (related.length) for (const item of related) lines.push(`- ${wiki(item.title)}`)
    else lines.push('_暂无共享概念的关联文档_')
    lines.push('')
    lines.push('---')
    lines.push('')
  }

  const date = (generatedAt || new Date().toISOString()).slice(0, 10).replace(/-/g, '')
  return {
    content: `${lines.join('\n').trimEnd()}\n`,
    filename: `ohino-knowledge-graph-${date}.md`,
    stats: { documents: list.length, concepts: concepts.length, edges: edgeCount }
  }
}
