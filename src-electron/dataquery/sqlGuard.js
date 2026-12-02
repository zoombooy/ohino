/**
 * 智能问数 SQL 护栏
 * =================
 * 在任何 SQL 到达数据库之前做确定性校验。纯函数，不依赖驱动 / Electron / zod，
 * 便于 node:test 离线验证。
 *
 * 为什么不能只靠只读账号：
 *   - 只读账号挡不住慢查询拖垮生产库，也挡不住 INTO OUTFILE、SLEEP() 这类带副作用的读；
 *   - 各引擎的只读能力不一致（SQL Server 没有“只读事务”），需要一层统一兜底；
 *   - 模型可能查到不该查的表，权限要在 SQL 层再收一次，而不是靠提示词。
 *
 * 校验顺序（任一失败即拒绝）：
 *   1. 基本形态：非空、长度、控制字符
 *   2. 词法：字符串 / 引用标识符 / 注释必须闭合
 *   3. 单条语句：不允许注释、不允许分号
 *   4. 语句类型：首关键字只能是 SELECT 或 WITH
 *   5. 括号平衡：全程深度不为负，结尾归零
 *      这一条同时保证外层包装 SELECT * FROM (<sql>) LIMIT n 无法被提前闭合劫持
 *   6. 禁用关键字与危险函数（整词匹配；字符串和引用标识符内不算）
 *   7. 表引用提取 → 系统库拦截 + 表白名单
 */

import crypto from 'node:crypto'

export const MAX_SQL_CHARS = 20000

/**
 * 只读语句里不可能合法出现、且能造成写入或副作用的语句级关键字。
 * 只能在语句开头出现的关键字（COMMENT / RENAME / COPY / PRAGMA 等）已被
 * “首关键字必须是 SELECT / WITH”拦住，这里不重复拦截，避免误伤同名列。
 */
const FORBIDDEN_WORDS = new Set([
  'INSERT', 'UPDATE', 'DELETE', 'MERGE', 'UPSERT',
  'INTO', 'OUTFILE', 'DUMPFILE',
  'CREATE', 'DROP', 'ALTER', 'TRUNCATE', 'GRANT', 'REVOKE',
  'SET', 'USE', 'EXPLAIN', 'PREPARE', 'EXECUTE', 'EXEC',
  'LOCK', 'UNLOCK', 'VACUUM', 'ANALYZE',
  'DO', 'CALL', 'LOAD', 'HANDLER', 'KILL',
  'COMMIT', 'ROLLBACK', 'BEGIN'
])

/** 带副作用或可用于探测/拖垮数据库的函数，整词匹配 */
const FORBIDDEN_FUNCTIONS = new Set([
  'SLEEP', 'PG_SLEEP', 'PG_SLEEP_FOR', 'PG_SLEEP_UNTIL', 'BENCHMARK', 'WAITFOR',
  'PG_READ_FILE', 'PG_READ_BINARY_FILE', 'PG_LS_DIR', 'PG_STAT_FILE', 'PG_EXPORT_SNAPSHOT',
  'LO_IMPORT', 'LO_EXPORT', 'LO_UNLINK',
  'LOAD_FILE', 'LOAD_EXTENSION',
  'XP_CMDSHELL', 'OPENROWSET', 'OPENQUERY', 'OPENDATASOURCE',
  'DBLINK', 'DBLINK_EXEC',
  'PG_TERMINATE_BACKEND', 'PG_CANCEL_BACKEND', 'PG_RELOAD_CONF', 'SET_CONFIG',
  'NEXTVAL', 'SETVAL',
  'PG_ADVISORY_LOCK', 'PG_TRY_ADVISORY_LOCK', 'PG_ADVISORY_XACT_LOCK', 'PG_TRY_ADVISORY_XACT_LOCK',
  'GET_LOCK', 'RELEASE_LOCK', 'IS_FREE_LOCK', 'MASTER_POS_WAIT', 'SOURCE_POS_WAIT',
  'RANDOMBLOB', 'ZEROBLOB'
])

/**
 * 标准 SQL 里只有这几个函数的参数列表中允许出现 FROM 关键字
 * （EXTRACT(x FROM y)、SUBSTRING(x FROM n)、TRIM(LEADING x FROM y)、OVERLAY(x PLACING y FROM n)）。
 * 其余 “词 + (” 后面的 FROM 一律当作真正的表引用，宁多拦不漏拦：
 * 把子查询里的 FROM 误判成函数参数，等于让表白名单失效。
 */
const WORDS_TAKING_FROM = new Set(['EXTRACT', 'SUBSTRING', 'TRIM', 'OVERLAY'])

/**
 * FROM / JOIN 之后遇到这些子句关键字，表清单结束。
 * 注意不能放 WITH / TABLESAMPLE：SQL Server 的 `FROM t WITH (NOLOCK), u` 是合法写法，
 * 把 WITH 当成子句结束会漏掉后面的 u。FOR 必须保留：`FOR JSON PATH, ROOT` 里的
 * 逗号后面跟的是选项而不是表。
 */
const CLAUSE_ENDERS = new Set([
  'WHERE', 'GROUP', 'ORDER', 'HAVING', 'WINDOW', 'LIMIT', 'OFFSET', 'FETCH',
  'UNION', 'INTERSECT', 'EXCEPT', 'MINUS', 'ON', 'USING', 'QUALIFY', 'SETTINGS', 'FOR'
])

const JOIN_WORDS = new Set(['JOIN', 'APPLY', 'STRAIGHT_JOIN'])

/** FOR UPDATE / FOR SHARE 是锁定读，会占住生产行锁；但 FOR XML / FOR JSON 是无害的输出修饰 */
const LOCKING_FOR_WORDS = new Set(['UPDATE', 'SHARE', 'KEY', 'NO'])

const IDENT_START = /[A-Za-z_\u0080-\uFFFF]/
const IDENT_PART = /[A-Za-z0-9_$\u0080-\uFFFF]/
const DOLLAR_TAG = /^\$[A-Za-z_\u0080-\uFFFF]*\$/

function isIdentStart(ch) {
  return IDENT_START.test(ch)
}

function isIdentPart(ch) {
  return IDENT_PART.test(ch)
}

function isWordChar(ch) {
  return /[0-9A-Za-z_]/.test(ch)
}

/**
 * 把 SQL 切成 token。正确跳过字符串、引用标识符与注释的内容，
 * 注释本身保留为 comment token（由上层决定是否拒绝）。
 *
 * @param {string} sql
 * @param {{ dollarQuotedStrings?: boolean }} [options] 仅 PostgreSQL 把 $$...$$ 当字符串；
 *   其它方言保持关闭，里面的分号会照常被当成多语句拒绝
 * @returns {{ tokens: Array, errors: Array }}
 */
export function tokenizeSql(sql, { dollarQuotedStrings = false } = {}) {
  const text = String(sql ?? '')
  const n = text.length
  const tokens = []
  const errors = []
  let i = 0

  const fail = (code, message) => {
    if (!errors.length) errors.push({ code, message, position: i })
  }

  const lineCommentEnd = () => {
    const nl = text.indexOf('\n', i)
    return nl === -1 ? n : nl
  }

  while (i < n) {
    const ch = text[i]

    if (/\s/.test(ch)) {
      i += 1
      continue
    }

    // NUL 与控制字符：没有合法用途，直接拒绝
    const code = ch.charCodeAt(0)
    if (code < 32 || code === 127) {
      fail('CONTROL_CHAR', 'SQL 中包含不允许的控制字符')
      return { tokens, errors }
    }

    // 注释：-- 与 # 到行尾；块注释支持嵌套（PostgreSQL 语义）。
    // 无论方言，一律把 -- / # / 斜杠星号当注释识别：认错的方向只是“多拒”，
    // 而漏认会让注释里的引号打乱后面的词法。
    if (ch === '-' && text[i + 1] === '-') {
      const end = lineCommentEnd()
      tokens.push({ type: 'comment', value: text.slice(i, end), start: i, end })
      i = end
      continue
    }
    if (ch === '#') {
      const end = lineCommentEnd()
      tokens.push({ type: 'comment', value: text.slice(i, end), start: i, end })
      i = end
      continue
    }
    if (ch === '/' && text[i + 1] === '*') {
      let depth = 1
      let j = i + 2
      while (j < n && depth > 0) {
        if (text[j] === '/' && text[j + 1] === '*') {
          depth += 1
          j += 2
        } else if (text[j] === '*' && text[j + 1] === '/') {
          depth -= 1
          j += 2
        } else {
          j += 1
        }
      }
      if (depth > 0) fail('UNTERMINATED_COMMENT', '存在未闭合的块注释')
      tokens.push({ type: 'comment', value: text.slice(i, j), start: i, end: j })
      i = j
      continue
    }

    // 字符串字面量：'' 转义。
    // 反斜杠一律拒绝：MySQL 把 \' 当转义引号，PostgreSQL（standard_conforming_strings）
    // 却在此处结束字符串。按其中一种方言切词，另一种方言就能把两条语句藏在
    // 一个“字符串”里绕过分号检查，所以宁可不允许。
    if (ch === "'") {
      let j = i + 1
      let closed = false
      let hasBackslash = false
      while (j < n) {
        const c = text[j]
        if (c === '\\') hasBackslash = true
        if (c === "'") {
          if (text[j + 1] === "'") {
            j += 2
            continue
          }
          closed = true
          j += 1
          break
        }
        j += 1
      }
      if (!closed) fail('UNTERMINATED_STRING', '存在未闭合的字符串')
      else if (hasBackslash) fail('BACKSLASH_IN_STRING', '字符串中不允许使用反斜杠')
      tokens.push({ type: 'string', value: text.slice(i, j), start: i, end: j })
      i = j
      continue
    }

    // 双引号：ANSI / PostgreSQL 标识符，或 MySQL 默认模式下的字符串。两种语义下内容都不是代码
    if (ch === '"') {
      let j = i + 1
      let closed = false
      let hasBackslash = false
      while (j < n) {
        const c = text[j]
        if (c === '\\') hasBackslash = true
        if (c === '"') {
          if (text[j + 1] === '"') {
            j += 2
            continue
          }
          closed = true
          j += 1
          break
        }
        j += 1
      }
      if (!closed) fail('UNTERMINATED_IDENTIFIER', '存在未闭合的双引号标识符')
      else if (hasBackslash) fail('BACKSLASH_IN_STRING', '引用内容中不允许使用反斜杠')
      tokens.push({ type: 'quoted', value: text.slice(i, j), start: i, end: j })
      i = j
      continue
    }

    // 反引号：MySQL 标识符
    if (ch === '`') {
      let j = i + 1
      let closed = false
      while (j < n) {
        if (text[j] === '`') {
          if (text[j + 1] === '`') {
            j += 2
            continue
          }
          closed = true
          j += 1
          break
        }
        if (text[j] === '\\') fail('BACKSLASH_IN_STRING', '引用内容中不允许使用反斜杠')
        j += 1
      }
      if (!closed) fail('UNTERMINATED_IDENTIFIER', '存在未闭合的反引号标识符')
      tokens.push({ type: 'quoted', value: text.slice(i, j), start: i, end: j })
      i = j
      continue
    }

    // 方括号：SQL Server 标识符。PostgreSQL 的数组下标 col[1] 也会落进来，
    // 但内容只是下标，不参与关键字判断，没有影响。
    if (ch === '[') {
      const end = text.indexOf(']', i + 1)
      if (end === -1) fail('UNTERMINATED_IDENTIFIER', '存在未闭合的方括号标识符')
      const j = end === -1 ? n : end + 1
      tokens.push({ type: 'quoted', value: text.slice(i, j), start: i, end: j })
      i = j
      continue
    }

    // PostgreSQL dollar-quoted 字符串 $$...$$ / $tag$...$tag$
    if (ch === '$' && dollarQuotedStrings) {
      const match = DOLLAR_TAG.exec(text.slice(i, i + 128))
      if (match) {
        const tag = match[0]
        const end = text.indexOf(tag, i + tag.length)
        if (end === -1) fail('UNTERMINATED_STRING', '存在未闭合的 dollar-quoted 字符串')
        const j = end === -1 ? n : end + tag.length
        tokens.push({ type: 'string', value: text.slice(i, j), start: i, end: j })
        i = j
        continue
      }
    }

    // 数字字面量
    if (code >= 48 && code <= 57) {
      let j = i + 1
      while (j < n && /[0-9A-Za-z_.]/.test(text[j])) j += 1
      tokens.push({ type: 'number', value: text.slice(i, j), start: i, end: j })
      i = j
      continue
    }

    // 裸标识符 / 关键字
    if (isIdentStart(ch)) {
      let j = i + 1
      while (j < n && isIdentPart(text[j])) j += 1
      const value = text.slice(i, j)
      tokens.push({ type: 'word', value, upper: value.toUpperCase(), start: i, end: j })
      i = j
      continue
    }

    tokens.push({ type: 'punct', value: ch, start: i, end: i + 1 })
    i += 1
  }

  return { tokens, errors }
}

/** 去掉引用符并把加倍的引号还原，用于比较表名 / 列名 */
export function normalizeIdentifier(raw) {
  const value = String(raw ?? '').trim()
  if (!value) return ''
  const first = value[0]
  const last = value[value.length - 1]
  if ((first === '`' && last === '`') || (first === '"' && last === '"') || (first === '[' && last === ']')) {
    const inner = value.slice(1, -1)
    return inner.replace(/``|""/g, doubled => doubled[0]).replace(/]]/g, ']')
  }
  return value
}

function isIdentifierToken(token) {
  return !!token && (token.type === 'word' || token.type === 'quoted')
}

function identifierOf(token) {
  return normalizeIdentifier(token.value)
}

/** 从 tokens[index] 开始读取 schema.table 形式的限定名 */
function readQualifiedName(tokens, index) {
  const parts = [identifierOf(tokens[index])]
  let j = index + 1
  while (tokens[j]?.type === 'punct' && tokens[j].value === '.' && isIdentifierToken(tokens[j + 1])) {
    parts.push(identifierOf(tokens[j + 1]))
    j += 2
  }
  return { parts, next: j }
}

/** tokens[index] 必须是 "("，返回配对 ")" 之后一个位置 */
function skipBalanced(tokens, index) {
  let depth = 0
  let j = index
  while (j < tokens.length) {
    const t = tokens[j]
    if (t.type === 'punct' && t.value === '(') depth += 1
    if (t.type === 'punct' && t.value === ')') {
      depth -= 1
      if (depth === 0) return j + 1
    }
    j += 1
  }
  return tokens.length
}

/**
 * 收集 WITH 子句定义的 CTE 名。只做前瞻，不推进主扫描：
 * CTE 体里的 FROM 仍要交给主循环提取真实表。
 */
function collectCteNames(tokens, index, names) {
  let i = index
  if (tokens[i]?.type === 'word' && tokens[i].upper === 'RECURSIVE') i += 1
  while (i < tokens.length) {
    if (!isIdentifierToken(tokens[i])) return
    const name = identifierOf(tokens[i]).toLowerCase()
    let j = i + 1
    if (tokens[j]?.type === 'punct' && tokens[j].value === '(') j = skipBalanced(tokens, j)
    if (!(tokens[j]?.type === 'word' && tokens[j].upper === 'AS')) return
    j += 1
    // PostgreSQL: AS NOT MATERIALIZED (...) / AS MATERIALIZED (...)
    if (tokens[j]?.type === 'word' && tokens[j].upper === 'NOT') j += 1
    if (tokens[j]?.type === 'word' && tokens[j].upper === 'MATERIALIZED') j += 1
    if (!(tokens[j]?.type === 'punct' && tokens[j].value === '(')) return
    j = skipBalanced(tokens, j)
    names.add(name)
    if (tokens[j]?.type === 'punct' && tokens[j].value === ',') {
      i = j + 1
      continue
    }
    return
  }
}

/**
 * 提取语句引用的真实表（不含 CTE 名与表函数）。
 * 依赖前置的括号平衡校验。
 *
 * @returns {{ tables: Array<{schema:string,name:string,raw:string}>, ctes: string[], tableFunctions: string[] }}
 */
export function extractTableReferences(tokens) {
  const tables = []
  const ctes = new Set()
  const tableFunctions = []
  // state: none | expect（等待表名）| after（刚读完一个表，可能是别名或逗号分隔的下一个表）
  let state = 'none'
  // 进入子查询前的括号栈深度：退出该层括号后回到 after，才能继续识别 ", 下一张表"
  let resumeAfter = -1
  const stack = []

  for (let i = 0; i < tokens.length; i += 1) {
    const t = tokens[i]

    if (t.type === 'punct' && t.value === '(') {
      const prev = tokens[i - 1]
      stack.push(!!prev && prev.type === 'word' && WORDS_TAKING_FROM.has(prev.upper))
      if (state === 'expect') {
        resumeAfter = stack.length - 1
        state = 'none'
      }
      continue
    }

    if (t.type === 'punct' && t.value === ')') {
      stack.pop()
      if (resumeAfter >= 0 && stack.length <= resumeAfter) {
        state = 'after'
        resumeAfter = -1
      }
      continue
    }

    if (t.type === 'word' && t.upper === 'WITH') {
      collectCteNames(tokens, i + 1, ctes)
      continue
    }

    if (t.type === 'word' && (t.upper === 'FROM' || JOIN_WORDS.has(t.upper))) {
      // 函数参数里的 FROM（EXTRACT(YEAR FROM d) 等）不是表引用
      if (t.upper === 'FROM' && stack.length && stack[stack.length - 1]) continue
      state = 'expect'
      continue
    }

    if (state === 'expect') {
      if (t.type === 'word' && (t.upper === 'ONLY' || t.upper === 'LATERAL')) continue
      if (isIdentifierToken(t)) {
        const { parts, next } = readQualifiedName(tokens, i)
        const name = parts[parts.length - 1]
        const schema = parts.slice(0, -1).join('.')
        const followedByParen = tokens[next]?.type === 'punct' && tokens[next].value === '('
        if (followedByParen) {
          // 表函数：参数里的逗号不是表清单分隔符，等它的括号闭合后再回到 after
          tableFunctions.push(name)
          resumeAfter = stack.length
          state = 'none'
        } else if (name.toLowerCase() !== 'dual') {
          tables.push({ schema, name, raw: tokens.slice(i, next).map(x => x.value).join('') })
        }
        state = 'after'
        i = next - 1
        continue
      }
      // FROM 后面不是标识符：交给数据库报语法错误，这里停止追踪
      state = 'none'
      continue
    }

    if (state === 'after') {
      if (t.type === 'punct' && t.value === ',') {
        state = 'expect'
      } else if (t.type === 'word' && CLAUSE_ENDERS.has(t.upper)) {
        state = 'none'
      }
    }
  }

  // 同一张表被引用多次（自关联、递归 CTE）只保留首次出现，便于调用方直接展示
  const seen = new Set()
  const unique = []
  for (const table of tables) {
    const key = [table.schema, table.name].filter(Boolean).join('.').toLowerCase()
    if (ctes.has(key) || seen.has(key)) continue
    seen.add(key)
    unique.push(table)
  }

  return {
    tables: unique,
    ctes: [...ctes],
    tableFunctions
  }
}

/**
 * 构造表白名单查找结构。
 * 条目形如 "schema.table" 或 "table"，大小写不敏感。
 *    - "schema.table"：放行带该前缀的限定名
 *    - "table"：任何 schema 下的同名表都放行
 * 不带 schema 的引用按下面的规则处理（见 isTableAllowed）。
 *
 * @param {string[]} entries
 * @param {{ ambiguousNames?: Iterable<string> }} [options] 已知在多个 schema 下同名的表名；
 *   这些名字不带 schema 时不放行，必须写全名
 */
export function buildTableAllowlist(entries, options = {}) {
  const exact = new Set()
  const byName = new Set()
  const schemasOfName = new Map()
  for (const entry of Array.isArray(entries) ? entries : []) {
    const key = String(entry ?? '').trim().toLowerCase()
    if (!key) continue
    if (key.includes('.')) {
      exact.add(key)
      const name = key.slice(key.lastIndexOf('.') + 1)
      if (!schemasOfName.has(name)) schemasOfName.set(name, new Set())
      schemasOfName.get(name).add(key.slice(0, key.lastIndexOf('.')))
    } else {
      byName.add(key)
    }
  }
  const ambiguous = new Set([...(options.ambiguousNames || [])].map(name => String(name).toLowerCase()))
  for (const [name, schemas] of schemasOfName) {
    if (schemas.size > 1) ambiguous.add(name)
  }
  return { exact, byName, schemasOfName, ambiguous }
}

/**
 * 判断一个表引用是否在白名单内。
 *
 * 带 schema：精确匹配 "schema.table"，或命中任一 "table" 条目。
 * 不带 schema：模型看了元数据后通常直接写表名，而元数据的键是 "schema.table"。
 *   - 名字条目直接放行；
 *   - "schema.table" 条目只有在白名单里、且调用方已确认这个名字在整个数据源里
 *     不与其他 schema 下的表重名时才放行。存在重名时数据库会按默认 schema 解析，
 *     可能落到一张不在白名单里的表，所以必须写全名。
 */
export function isTableAllowed(table, allowlist) {
  if (!allowlist) return true
  const schema = String(table.schema || '').toLowerCase()
  const name = String(table.name || '').toLowerCase()
  if (schema) return allowlist.exact.has(`${schema}.${name}`) || allowlist.byName.has(name)
  if (allowlist.byName.has(name)) return true
  const schemas = allowlist.schemasOfName?.get(name)
  return !!schemas && schemas.size === 1 && !allowlist.ambiguous?.has(name)
}

/**
 * 校验一条只读查询。
 *
 * @param {string} sql
 * @param {Object} [options]
 * @param {number} [options.maxChars] 最大字符数，默认 20000
 * @param {string[]|null} [options.allowedTables] 表白名单；传 null 表示不检查表白名单（仅拦截系统库）
 * @param {string[]} [options.ambiguousTableNames] 已知在多个 schema 下重名的表名，不带 schema 引用时拒绝
 * @param {boolean} [options.dollarQuotedStrings] 是否按 PostgreSQL 语义识别 $$...$$ 字符串
 * @param {string[]} [options.systemSchemas] 禁止访问的 schema / database
 * @param {string[]} [options.forbiddenWords] 方言附加的禁用关键字
 * @param {string[]} [options.deniedTableFunctions] 禁止的表函数（如 ClickHouse 的 url()/file()）
 * @param {string[]} [options.protectedUnqualifiedNames] 禁止不带 schema 直接访问的对象名
 * @param {string[]} [options.protectedUnqualifiedPrefixes] 禁止不带 schema 直接访问的名字前缀
 * @returns {{ ok: boolean, errors: Array<{code:string,message:string}>, tables: Array, tableFunctions: string[], statement: string, fingerprint: string }}
 */
export function validateSql(sql, options = {}) {
  const result = {
    ok: false,
    errors: [],
    tables: [],
    tableFunctions: [],
    statement: '',
    fingerprint: ''
  }
  const reject = (code, message) => {
    result.errors.push({ code, message })
    return result
  }

  if (typeof sql !== 'string' || !sql.trim()) return reject('EMPTY', 'SQL 不能为空')
  const text = sql.trim()
  const maxChars = Number.isFinite(options.maxChars) && options.maxChars > 0 ? options.maxChars : MAX_SQL_CHARS
  result.fingerprint = crypto.createHash('sha256').update(text).digest('hex')
  if (text.length > maxChars) return reject('TOO_LONG', `SQL 超过最大长度 ${maxChars} 字符`)
  if (text.includes('\0')) return reject('CONTROL_CHAR', 'SQL 中包含不允许的控制字符')

  const { tokens, errors: lexErrors } = tokenizeSql(text, { dollarQuotedStrings: options.dollarQuotedStrings === true })
  if (lexErrors.length) {
    result.errors.push(...lexErrors)
    return result
  }

  if (tokens.some(t => t.type === 'comment')) return reject('COMMENT', '不允许在 SQL 中使用注释')

  // 分号只可能出现在字符串里（已被词法跳过），顶层出现即为多语句
  const semicolon = tokens.find(t => t.type === 'punct' && t.value === ';')
  if (semicolon) return reject('MULTI_STATEMENT', '只允许执行单条 SQL，不能包含分号')

  const first = tokens[0]
  if (!first || first.type !== 'word' || (first.upper !== 'SELECT' && first.upper !== 'WITH')) {
    return reject('NOT_SELECT', '只允许 SELECT 或 WITH 开头的只读查询')
  }
  result.statement = first.upper === 'WITH' ? 'WITH' : 'SELECT'

  // 括号平衡：全程不为负、结尾归零
  let depth = 0
  for (const t of tokens) {
    if (t.type !== 'punct') continue
    if (t.value === '(') depth += 1
    if (t.value === ')') {
      depth -= 1
      if (depth < 0) return reject('UNBALANCED_PAREN', '括号不匹配：出现多余的右括号')
    }
  }
  if (depth !== 0) return reject('UNBALANCED_PAREN', '括号不匹配：存在未闭合的左括号')

  // 禁用关键字与函数
  const forbiddenWords = new Set(FORBIDDEN_WORDS)
  for (const word of options.forbiddenWords || []) {
    const upper = String(word ?? '').trim().toUpperCase()
    if (upper) forbiddenWords.add(upper)
  }
  const wordTokens = tokens.filter(t => t.type === 'word')
  for (let i = 0; i < wordTokens.length; i += 1) {
    const t = wordTokens[i]
    if (forbiddenWords.has(t.upper)) {
      return reject('FORBIDDEN_KEYWORD', `不允许使用关键字 ${t.upper}，只允许只读查询`)
    }
    if (FORBIDDEN_FUNCTIONS.has(t.upper)) {
      return reject('FORBIDDEN_FUNCTION', `不允许调用函数 ${t.upper}`)
    }
    if (t.upper === 'FOR' && LOCKING_FOR_WORDS.has(wordTokens[i + 1]?.upper)) {
      return reject('LOCKING_READ', '不允许 FOR UPDATE / FOR SHARE 这类锁定读')
    }
  }

  const { tables, tableFunctions } = extractTableReferences(tokens)
  result.tables = tables
  result.tableFunctions = tableFunctions

  const deniedFunctions = new Set((options.deniedTableFunctions || []).map(x => String(x).toLowerCase()))
  for (const fn of tableFunctions) {
    if (deniedFunctions.has(fn.toLowerCase())) {
      return reject('FORBIDDEN_TABLE_FUNCTION', `不允许使用表函数 ${fn}()`)
    }
  }

  const systemSchemas = new Set((options.systemSchemas || ['information_schema']).map(x => String(x).toLowerCase()))
  const protectedNames = new Set((options.protectedUnqualifiedNames || []).map(x => String(x).toLowerCase()))
  const protectedPrefixes = (options.protectedUnqualifiedPrefixes || []).map(x => String(x).toLowerCase())
  for (const table of tables) {
    const schema = table.schema.toLowerCase()
    const name = table.name.toLowerCase()
    if (schema && systemSchemas.has(schema)) {
      return reject('SYSTEM_OBJECT', `不允许访问系统库 ${table.schema} 中的对象`)
    }
    if (!schema && (protectedNames.has(name) || protectedPrefixes.some(p => name.startsWith(p)))) {
      return reject('SYSTEM_OBJECT', `不允许不带 schema 访问系统对象 ${table.raw}`)
    }
  }

  if (options.allowedTables !== null && options.allowedTables !== undefined) {
    const allowlist = options.allowedTables.exact instanceof Set
      ? options.allowedTables
      : buildTableAllowlist(options.allowedTables, { ambiguousNames: options.ambiguousTableNames })
    const unknown = tables.filter(table => !isTableAllowed(table, allowlist))
    if (unknown.length) {
      return reject('TABLE_NOT_ALLOWED', `以下表不在允许范围内：${unknown.map(t => t.raw).join(', ')}。请先用 db_search_metadata 确认可用的表`)
    }
  }

  result.ok = true
  return result
}

export default { validateSql, tokenizeSql, extractTableReferences, buildTableAllowlist, normalizeIdentifier }
