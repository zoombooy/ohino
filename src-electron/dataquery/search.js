/**
 * 智能问数上下文检索
 * ===================
 * 1) 关键词检索（BM25 式加权）：表名 / 业务名 / 同义词权重最高，描述、字段名次之。
 *    中文按二元切分并保留整段，标识符按驼峰、下划线、数字拆开。
 * 2) 语义重排（可选，由 service 注入）：只对关键词检索的前若干候选做向量相似度重排。
 *    没有配置 embedding 模型、调用失败或超时，一律退回关键词顺序。
 *
 * 为什么关键词优先：表名、字段名、指标名是精确匹配场景，formtable_main_35 这类标识符
 * 靠向量相似度并不可靠；而业务同义词又来自人工标注。检索层负责把它们召回来，
 * 语义层只在候选之间调整顺序。
 *
 * 纯函数 + 一个可注入的重排器，不依赖 db / Electron。
 */

const CJK_CHAR = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/
const CJK_RUN = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]+|[^\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]+/g

// 只收“问法词”：出现得再多也不会出现在任何表名、字段名里，留着只会稀释匹配
const STOP_WORDS = new Set([
  'the', 'a', 'an', 'of', 'in', 'on', 'for', 'and', 'or', 'to', 'is', 'are', 'by', 'with', 'from', 'at', 'as',
  'that', 'this', 'these', 'those', 'it', 'be', 'was', 'were', 'has', 'have', 'had', 'not', 'no', 'all', 'each',
  'per', 'me', 'my', 'we', 'our', 'sql', 'select', 'query', 'table', 'data', 'list', 'show', 'get', 'find',
  '一个', '一下', '这个', '那个', '哪些', '哪个', '怎么', '怎样', '如何', '什么', '多少', '给我', '帮我', '请问',
  '看看', '统计', '查询', '列出', '显示', '告诉', '有没有', '是否', '可以', '需要', '想要', '出来', '得到',
  '情况', '信息', '结果', '一些', '最近', '目前', '现在', '以及', '或者', '还是', '所有', '进行', '相关'
])

/** 把任意文本切成检索词（不去停用词）；保留大小写敏感的拆分：驼峰在转小写之前拆开 */
export function tokenize(text) {
  const tokens = []
  const source = String(text ?? '').normalize('NFKC')
  for (const segment of source.split(/[^\p{L}\p{N}]+/u)) {
    if (!segment) continue
    const runs = segment.match(CJK_RUN) || [segment]
    for (const run of runs) {
      if (CJK_CHAR.test(run[0])) {
        if (run.length === 1) {
          tokens.push(run)
          continue
        }
        // 整段（如“报销金额”）与二元片段都保留：整段命中权重自然更高
        tokens.push(run)
        for (let i = 0; i + 2 <= run.length; i += 1) tokens.push(run.slice(i, i + 2))
      } else {
        const parts = run
          .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
          .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
          .split(/[\s.]+/)
        for (const part of parts) {
          const lower = part.toLowerCase()
          // 单个字母（a、b 之类的别名）没有区分度
          if (lower.length >= 2) tokens.push(lower)
        }
      }
    }
  }
  return tokens
}

/** 查询侧的检索词：去掉停用词 */
export function tokenizeQuery(text) {
  return tokenize(text).filter(token => !STOP_WORDS.has(token))
}

const isNumericToken = token => /^\d+$/.test(token)

function idf(total, docCount) {
  return Math.log(1 + (total - docCount + 0.5) / (docCount + 0.5))
}

/**
 * 把带权重的文本字段汇总成 Map<token, 最大权重>
 * @param {Array<[number, string|string[]]>} fields
 */
function collectTerms(fields) {
  const terms = new Map()
  for (const [weight, value] of fields) {
    const text = Array.isArray(value) ? value.join(' ') : (value ?? '')
    for (const token of tokenize(text)) terms.set(token, Math.max(terms.get(token) || 0, weight))
  }
  return terms
}

/** 字段级索引：字段名、业务名、同义词、说明、枚举值 */
function columnTerms(column) {
  return collectTerms([
    [2.0, column.columnName],
    [2.5, column.businessName],
    [3.0, column.synonyms],
    [1.0, column.description],
    [0.8, column.comment],
    [0.8, column.enumValues]
  ])
}

const TABLE_FIELDS = table => [
  [3.0, table.tableName],
  [3.0, table.businessName],
  [3.5, table.synonyms],
  [2.5, table.tags],
  [1.2, table.description],
  [0.8, table.comment]
]

/** 表里人工标注过的字段名上限，超过只取前若干列参与表级召回 */
const COLUMN_TERMS_CAP = 1.5

/**
 * 建立检索索引。
 * @param {Array} tables 已归一化的表元数据（含 columns、人工标注字段）
 */
export function buildTableIndex(tables = []) {
  const docs = []
  const df = new Map()
  for (const table of tables) {
    if (!table || table.ignored) continue
    const terms = collectTerms(TABLE_FIELDS(table))
    const columns = new Map()
    for (const column of table.columns || []) {
      const entry = columnTerms(column)
      columns.set(column.id, entry)
      // 字段命中也让所在表被召回，但对表级分数的贡献封顶，避免宽表靠字段多刷分
      for (const [token, weight] of entry) terms.set(token, Math.max(terms.get(token) || 0, Math.min(weight, COLUMN_TERMS_CAP)))
    }
    for (const token of terms.keys()) df.set(token, (df.get(token) || 0) + 1)
    docs.push({ table, terms, columns })
  }
  return { docs, df, total: docs.length }
}

/**
 * 关键词检索表元数据。
 * @returns {Array<{ table, score, strong: boolean, matched: string[], columns: Array<{column, score}> }>}
 *   strong=true 表示命中了表名 / 业务名 / 同义词 / 标签这类强字段
 */
export function searchTables(index, query, { topK = 5, minScore = 0, maxColumns = 12 } = {}) {
  const counts = new Map()
  for (const token of tokenizeQuery(query)) counts.set(token, (counts.get(token) || 0) + 1)
  if (!index?.docs?.length || !counts.size) return []

  const results = []
  for (const doc of index.docs) {
    let score = 0
    let strong = false
    const matched = []
    for (const [token, queryCount] of counts) {
      const weight = doc.terms.get(token)
      if (!weight) continue
      // 纯数字（表单编号里的 35）区分度有限，降权；问题里重复出现的词加权
      let value = idf(index.total, index.df.get(token) || 1) * weight * (1 + 0.3 * (queryCount - 1))
      if (isNumericToken(token)) value *= 0.3
      score += value
      matched.push(token)
      if (weight >= 2.5) strong = true
    }
    if (!matched.length || score < minScore) continue
    const columns = []
    for (const [columnId, terms] of doc.columns) {
      let columnScore = 0
      for (const [token, queryCount] of counts) {
        const weight = terms.get(token)
        if (!weight) continue
        let value = idf(index.total, index.df.get(token) || 1) * weight * (1 + 0.3 * (queryCount - 1))
        if (isNumericToken(token)) value *= 0.3
        columnScore += value
      }
      if (columnScore > 0) columns.push({ column: doc.table.columns.find(item => item.id === columnId), score: columnScore })
    }
    columns.sort((a, b) => b.score - a.score)
    results.push({ table: doc.table, score, strong, matched, columns: columns.slice(0, maxColumns) })
  }
  return results.sort((a, b) => b.score - a.score || a.table.tableName.localeCompare(b.table.tableName)).slice(0, topK)
}

/**
 * 对任意条目（指标、术语、示例）按字段权重做同样的关键词排序。
 * @param {Array<Object>} entries
 * @param {string} query
 * @param {Array<[number, (entry:Object) => string|string[]]>} fields
 */
export function rankEntries(entries = [], query, fields, { topK = 5, minScore = 0 } = {}) {
  const counts = new Map()
  for (const token of tokenizeQuery(query)) counts.set(token, (counts.get(token) || 0) + 1)
  if (!entries.length || !counts.size) return []
  const docs = entries.map(entry => {
    const terms = collectTerms(fields.map(([weight, pick]) => [weight, pick(entry)]))
    return { entry, terms }
  })
  const df = new Map()
  for (const doc of docs) for (const token of doc.terms.keys()) df.set(token, (df.get(token) || 0) + 1)
  const scored = []
  for (const doc of docs) {
    let score = 0
    for (const [token, queryCount] of counts) {
      const weight = doc.terms.get(token)
      if (!weight) continue
      let value = idf(docs.length, df.get(token) || 1) * weight * (1 + 0.3 * (queryCount - 1))
      if (isNumericToken(token)) value *= 0.3
      score += value
    }
    // 没有命中任何检索词的条目不返回，避免“无关问题也给出一个 0 分结果”
    if (score > 0) scored.push({ entry: doc.entry, score })
  }
  return scored.sort((a, b) => b.score - a.score).slice(0, topK)
}

// ========== 可选的语义重排 ==========

let semanticReranker = null

/**
 * 注入语义重排器：async (query: string, texts: string[]) => number[]（与 texts 等长的相似度数组）
 * 传 null 关闭。重排器内部的模型调用、缓存、失败处理由注入方负责。
 */
export function setSemanticReranker(fn) {
  semanticReranker = typeof fn === 'function' ? fn : null
}

export function hasSemanticReranker() {
  return semanticReranker !== null
}

/** 给重排器看的表摘要：名称、业务名、同义词、说明、前几个字段名 */
export function describeTableForEmbedding(table) {
  const head = [
    table.tableName,
    table.businessName,
    ...(table.synonyms || []),
    table.description || table.comment || ''
  ].filter(Boolean).join('；')
  const columns = (table.columns || []).slice(0, 8).map(column => [column.columnName, column.businessName].filter(Boolean).join('(') + (column.businessName ? ')' : ''))
  return `${head}。字段：${columns.join(', ')}`.slice(0, 320)
}

function withTimeout(promise, timeoutMs) {
  let timer
  const guard = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('semantic rerank timeout')), timeoutMs)
  })
  return Promise.race([promise, guard]).finally(() => clearTimeout(timer))
}

/**
 * 用语义分数调整关键词结果的顺序。
 * 关键词分数按最大值归一后与语义分数加权融合，精确命中（表名、同义词）仍然占主导。
 * 任何异常都退回关键词顺序，绝不因为重排失败而没有结果。
 */
export async function rerankSearchResults(results, query, { timeoutMs = 4000 } = {}) {
  if (!semanticReranker || !results || results.length < 2) return results
  try {
    const texts = results.map(item => describeTableForEmbedding(item.table))
    const raw = await withTimeout(Promise.resolve(semanticReranker(query, texts)), timeoutMs)
    if (!Array.isArray(raw) || raw.length !== results.length) return results
    const maxKeyword = Math.max(...results.map(item => item.score), 1e-9)
    const fused = results.map((item, rank) => {
      const semantic = Number(raw[rank])
      const semanticScore = Number.isFinite(semantic) ? Math.max(0, Math.min(1, semantic)) : 0
      return { ...item, semanticScore, fusedScore: 0.6 * (item.score / maxKeyword) + 0.4 * semanticScore }
    })
    return fused.sort((a, b) => b.fusedScore - a.fusedScore)
  } catch (_e) {
    return results
  }
}

// ========== 上下文装配 ==========

function quoteList(values) {
  const list = (Array.isArray(values) ? values : []).map(value => String(value).trim()).filter(Boolean)
  return list.length ? list.join('、') : ''
}

function formatColumn(column, primaryKey = []) {
  const parts = [column.columnName]
  const notes = []
  if (column.businessName) notes.push(column.businessName)
  if (column.dataType) notes.push(column.dataType)
  if (primaryKey.includes(column.columnName)) notes.push('主键')
  if (column.nullable === false) notes.push('非空')
  const enums = quoteList(column.enumValues)
  if (enums) notes.push(`取值: ${enums}`)
  const text = notes.length ? `${parts[0]}(${notes.join(', ')})` : parts[0]
  return column.comment && !column.businessName ? `${text}  # ${column.comment}` : text
}

/** 把一张表（含给定的列）格式化成给模型看的紧凑文本 */
export function formatTableForContext(table, columns = [], { maxColumns = 10 } = {}) {
  const lines = []
  const title = [table.schemaName ? `${table.schemaName}.` : '', table.tableName, table.businessName ? `（${table.businessName}）` : ''].join('')
  const meta = []
  if (table.kind === 'view') meta.push('视图')
  if (Number.isSafeInteger(table.rowCount)) meta.push(`约 ${table.rowCount} 行`)
  lines.push(`- ${title}${meta.length ? `  [${meta.join('，')}]` : ''}`)
  const description = table.description || table.comment
  if (description) lines.push(`  说明: ${String(description).slice(0, 200)}`)
  const synonyms = quoteList(table.synonyms)
  if (synonyms) lines.push(`  同义词: ${synonyms}`)
  const primaryKey = table.primaryKey || []
  const shown = (columns.length ? columns : (table.columns || []).slice(0, maxColumns)).slice(0, maxColumns)
  lines.push(`  字段: ${shown.map(column => formatColumn(column.column || column, primaryKey)).join('; ')}`)
  const total = (table.columns || []).length
  if (total > shown.length) lines.push(`  （另有 ${total - shown.length} 个字段未列出，可用 db_get_table_detail 查看）`)
  const foreignKeys = table.foreignKeys || []
  for (const fk of foreignKeys.slice(0, 4)) {
    lines.push(`  外键: ${fk.columns.join(', ')} → ${fk.refSchema ? `${fk.refSchema}.` : ''}${fk.refTable}(${fk.refColumns.join(', ')})`)
  }
  return lines.join('\n')
}

/**
 * 装配一轮问数所需的上下文文本：候选表 + 指标口径 + 术语映射 + 相似示例。
 * 所有段落都限长，保证注入上下文的总量可控。
 */
export function buildContextPack({
  query = '',
  results = [],
  terms = [],
  examples = [],
  maxTables = 3,
  maxColumns = 10,
  maxChars = 2500,
  maxExampleSqlChars = 400
} = {}) {
  const sections = []
  const header = `【智能问数上下文】用户问题：${String(query).slice(0, 200)}`
  const usedTableIds = []

  if (results.length) {
    const lines = ['可能相关的表（按相关度排序，字段含义以“业务名”为准）：']
    for (const item of results.slice(0, maxTables)) {
      lines.push(formatTableForContext(item.table, item.columns, { maxColumns }))
      usedTableIds.push(item.table.id)
    }
    sections.push(lines.join('\n'))
  }
  if (terms.length) {
    const lines = ['指标口径与业务术语（必须按这里的口径计算，不要自行改写）：']
    for (const term of terms.slice(0, 5)) {
      const detail = [
        term.name,
        quoteList(term.aliases) ? `（又称：${quoteList(term.aliases)}）` : '',
        term.unit ? `[${term.unit}]` : '',
        term.definition ? `= ${term.definition}` : '',
        term.notes ? `  说明: ${term.notes}` : ''
      ].filter(Boolean).join(' ')
      lines.push(`- ${detail}`)
    }
    sections.push(lines.join('\n'))
  }
  if (examples.length) {
    const lines = ['相似的已验证示例（可作为写法参考，仍需按当前问题调整）：']
    for (const example of examples.slice(0, 2)) {
      lines.push(`- 问题: ${String(example.question || '').slice(0, 200)}`)
      lines.push(`  SQL: ${String(example.sql || '').slice(0, maxExampleSqlChars)}`)
    }
    sections.push(lines.join('\n'))
  }

  let text = [header, ...sections].join('\n\n')
  if (text.length > maxChars) text = `${text.slice(0, maxChars)}\n…（上下文已截断，完整信息请调用 db_search_metadata / db_get_table_detail）`
  return { text: sections.length ? text : '', tableIds: usedTableIds }
}
