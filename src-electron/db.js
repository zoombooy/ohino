import fs from 'fs'
import path from 'path'
import crypto from 'crypto'
import initSqlJs from 'sql.js'
import { setCredentialKeyDir } from './workbench-crypto.js'
import { setJdbcJarDir } from './dataquery/jdbcJars.js'
import { migrateLegacyDbFile } from './legacy-names.js'

let dataDir = null
let db = null

export function setDataDir(dir) {
  dataDir = dir
  setCredentialKeyDir(dir)
  // JDBC 驱动 JAR 统一存放于数据目录下；未设置数据目录时 jdbc 操作会给出明确错误
  if (dir) setJdbcJarDir(path.join(dir, 'dataquery', 'jdbc-jars'))
}

function generateId() {
  return crypto.randomUUID()
}

function nowISO() {
  return new Date().toISOString()
}

function queryAll(sql, params = []) {
  const stmt = db.prepare(sql)
  stmt.bind(params)
  const rows = []
  while (stmt.step()) {
    rows.push(stmt.getAsObject())
  }
  stmt.free()
  return rows
}

// 原始查询函数（支持 UPDATE/DELETE 等无结果集语句，也支持 SELECT 返回行）
// 供 RAG 队列等模块使用
export function queryAllRaw(sql, params = []) {
  if (sql.trim().toUpperCase().startsWith('SELECT')) {
    return queryAll(sql, params)
  }
  db.run(sql, params)
  saveDb()
  return []
}

function queryOne(sql, params = []) {
  const rows = queryAll(sql, params)
  return rows.length > 0 ? rows[0] : null
}

function runSql(sql, params = []) {
  db.run(sql, params)
}

// 持久化：将内存数据库导出并同步写入磁盘
function persistDb() {
  if (!db) return
  const data = db.export()
  const buffer = Buffer.from(data)
  const dbPath = path.join(dataDir, 'ohino.db')
  fs.writeFileSync(dbPath, buffer)
}

// 防抖写入：多次写操作合并为一次磁盘 IO，避免每次 INSERT/UPDATE 都全量导出+同步写盘
// 数据始终安全保留在内存中，flushDb()/closeDb() 会在退出或备份前强制落盘
let saveTimer = null
let dirty = false
const SAVE_DEBOUNCE_MS = 200

function saveDb() {
  dirty = true
  if (saveTimer) return
  saveTimer = setTimeout(() => {
    saveTimer = null
    if (!dirty || !db) return
    dirty = false
    persistDb()
  }, SAVE_DEBOUNCE_MS)
}

async function initDatabase() {
  if (!fs.existsSync(dataDir)) {
    fs.mkdirSync(dataDir, { recursive: true })
  }

  const SQL = await initSqlJs()
  // 旧版本数据库文件名为 friday.db，首次启动时就地改名，避免用户历史数据"消失"
  migrateLegacyDbFile(dataDir)
  const dbPath = path.join(dataDir, 'ohino.db')

  if (fs.existsSync(dbPath)) {
    const fileBuffer = fs.readFileSync(dbPath)
    db = new SQL.Database(fileBuffer)
  } else {
    db = new SQL.Database()
  }

  db.run(`
    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL DEFAULT '新对话',
      mode TEXT NOT NULL DEFAULT 'chat',
      folderPath TEXT NOT NULL DEFAULT '',
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL
    );
  `)

  // 迁移：为旧版 sessions 表补充 mode 列
  try {
    db.run('ALTER TABLE sessions ADD COLUMN mode TEXT NOT NULL DEFAULT \'chat\'')
  } catch (_e) {
    // 列已存在，忽略
  }

  // 迁移：为旧版 sessions 表补充 folderPath 列（工作区目录）
  try {
    db.run('ALTER TABLE sessions ADD COLUMN folderPath TEXT NOT NULL DEFAULT \'\'')
  } catch (_e) {
    // 列已存在，忽略
  }

  db.run(`
    CREATE TABLE IF NOT EXISTS messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      sessionId TEXT NOT NULL,
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      createdAt TEXT NOT NULL,
      FOREIGN KEY (sessionId) REFERENCES sessions(id) ON DELETE CASCADE
    );
  `)

  db.run(`
    CREATE TABLE IF NOT EXISTS notes (
      id TEXT PRIMARY KEY,
      knowledgeBaseId TEXT,
      notebookId TEXT,
      title TEXT NOT NULL DEFAULT '新建笔记',
      content TEXT NOT NULL DEFAULT '',
      contentText TEXT NOT NULL DEFAULT '',
      marpContent TEXT NOT NULL DEFAULT '',
      isDeleted INTEGER NOT NULL DEFAULT 0,
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL
    );
  `)

  // 迁移：为旧版 notes 表补充 marpContent 列（Marp 演示内容，默认为空）
  try {
    db.run("ALTER TABLE notes ADD COLUMN marpContent TEXT NOT NULL DEFAULT ''")
  } catch (_e) {
    // 列已存在，忽略
  }

  db.run(`
    CREATE TABLE IF NOT EXISTS notebooks (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL DEFAULT '新建笔记本',
      description TEXT NOT NULL DEFAULT '',
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL
    );
  `)

  // 绘图模块：画布与分类（参考 notes/notebooks 的持久化方式）
  db.run(`
    CREATE TABLE IF NOT EXISTS drawing_canvases (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL DEFAULT '',
      titleKey TEXT NOT NULL DEFAULT '',
      kind TEXT NOT NULL DEFAULT 'blank',
      categoryId TEXT,
      graphJSON TEXT NOT NULL DEFAULT '{"cells":[]}',
      previewSvg TEXT NOT NULL DEFAULT '',
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL
    );
  `)

  // 迁移：为旧版 drawing_canvases 表补充 previewSvg 列（真实 SVG 缩略图，已存在则忽略）
  try {
    db.run("ALTER TABLE drawing_canvases ADD COLUMN previewSvg TEXT NOT NULL DEFAULT ''")
  } catch (_e) {
    // 列已存在，忽略
  }

  db.run(`
    CREATE TABLE IF NOT EXISTS drawing_categories (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL DEFAULT '',
      createdAt TEXT NOT NULL
    );
  `)

  // 绘图模块：单例状态（当前选中画布）
  db.run(`
    CREATE TABLE IF NOT EXISTS drawing_state (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      selectedCanvasId TEXT
    );
  `)

  db.run(`
    CREATE TABLE IF NOT EXISTS schedule_events (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL DEFAULT '',
      start TEXT NOT NULL DEFAULT '',
      end TEXT NOT NULL DEFAULT '',
      startTime TEXT NOT NULL DEFAULT '',
      endTime TEXT NOT NULL DEFAULT '',
      allDay INTEGER NOT NULL DEFAULT 0,
      description TEXT NOT NULL DEFAULT '',
      color TEXT NOT NULL DEFAULT '#60a5fa',
      reminder INTEGER NOT NULL DEFAULT 0,
      completed INTEGER NOT NULL DEFAULT 0,
      priority TEXT NOT NULL DEFAULT 'important',
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL
    );
  `)

  // 迁移：为旧版 schedule_events 表补充 priority 列（已存在则忽略）
  try {
    db.run("ALTER TABLE schedule_events ADD COLUMN priority TEXT NOT NULL DEFAULT 'important'")
  } catch (_e) {
    // 列已存在，忽略
  }

  // 迁移：为 messages 表补充 metadata 列，存储 Agent 模式的工具调用时间线等附加数据
  try {
    db.run('ALTER TABLE messages ADD COLUMN metadata TEXT')
  } catch (_e) {
    // 列已存在，忽略
  }

  // RAG: 文件索引状态表
  db.run(`
    CREATE TABLE IF NOT EXISTS file_status (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      kb_type TEXT NOT NULL,
      file_path TEXT NOT NULL,
      last_modified TEXT NOT NULL,
      index_status TEXT NOT NULL DEFAULT 'pending',
      last_indexed_at TEXT,
      chunk_count INTEGER NOT NULL DEFAULT 0,
      UNIQUE(kb_type, file_path)
    );
  `)

  // 迁移：为旧版 file_status 表补充 chunk_count 列（已存在则忽略）
  try {
    db.run('ALTER TABLE file_status ADD COLUMN chunk_count INTEGER NOT NULL DEFAULT 0')
  } catch (_e) {
    // 列已存在，忽略
  }

  // RAG: 父块文档存储表（Small-to-Big 检索）
  db.run(`
    CREATE TABLE IF NOT EXISTS parent_docs (
      uuid TEXT PRIMARY KEY,
      doc_id TEXT NOT NULL,
      content TEXT NOT NULL,
      source_path TEXT NOT NULL,
      file_type TEXT,
      file_size INTEGER,
      file_created_at TEXT,
      file_modified_at TEXT,
      extra_metadata TEXT
    );
  `)

  // ========== Agent 智能体相关表 ==========
  // agent_threads: Agent 会话（与 sessions 表独立，避免污染对话历史）
  db.run(`
    CREATE TABLE IF NOT EXISTS agent_threads (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL DEFAULT '新 Agent 会话',
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL
    );
  `)

  // agent_memories: 跨会话记忆（与 StoreBackend 双向同步）
  db.run(`
    CREATE TABLE IF NOT EXISTS agent_memories (
      id TEXT PRIMARY KEY,
      threadId TEXT,
      namespace TEXT NOT NULL DEFAULT 'memories',
      key TEXT NOT NULL,
      value TEXT NOT NULL,
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL
    );
  `)

  // agent_tool_logs: 工具调用审计日志（「改进」能力的数据源）
  db.run(`
    CREATE TABLE IF NOT EXISTS agent_tool_logs (
      id TEXT PRIMARY KEY,
      threadId TEXT,
      requestId TEXT,
      toolName TEXT NOT NULL,
      arguments TEXT,
      output TEXT,
      status TEXT NOT NULL DEFAULT 'success',
      durationMs INTEGER DEFAULT 0,
      createdAt TEXT NOT NULL
    );
  `)

  // agent_feedback: 数据飞轮的反馈信号（审批拒绝、答案复制/丢弃、评分等）
  db.run(`
    CREATE TABLE IF NOT EXISTS agent_feedback (
      id TEXT PRIMARY KEY,
      runId TEXT,
      sessionId TEXT,
      type TEXT NOT NULL,
      toolName TEXT,
      value INTEGER DEFAULT 0,
      metadata TEXT,
      createdAt TEXT NOT NULL
    );
  `)

  // automation_tasks: 本地 DeepAgent 定时任务。cronExpression 使用本机时区的五字段 Cron。
  db.run(`
    CREATE TABLE IF NOT EXISTS automation_tasks (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      instruction TEXT NOT NULL,
      modelId TEXT NOT NULL,
      triggerType TEXT NOT NULL,
      triggerConfig TEXT NOT NULL,
      cronExpression TEXT,
      nextRunAt TEXT,
      enabled INTEGER NOT NULL DEFAULT 1,
      lastRunAt TEXT,
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL
    );
  `)

  // automation_runs: 每次自动或手动执行都保留独立的审计记录与 Agent 输出。
  db.run(`
    CREATE TABLE IF NOT EXISTS automation_runs (
      id TEXT PRIMARY KEY,
      taskId TEXT NOT NULL,
      taskName TEXT,
      sessionId TEXT,
      trigger TEXT NOT NULL DEFAULT 'schedule',
      status TEXT NOT NULL DEFAULT 'running',
      startedAt TEXT NOT NULL,
      completedAt TEXT,
      durationMs INTEGER,
      output TEXT,
      error TEXT
    );
  `)

  // 迁移：早期自动化运行记录没有关联可查看详情的 Agent 会话。
  try {
    db.run('ALTER TABLE automation_runs ADD COLUMN sessionId TEXT')
  } catch (_e) {
    // 列已存在，忽略
  }

  // 迁移：运行记录保留任务标题快照，避免任务删除后历史标题丢失。
  try {
    db.run('ALTER TABLE automation_runs ADD COLUMN taskName TEXT')
  } catch (_e) {
    // 列已存在，忽略
  }
  db.run(`
    UPDATE automation_runs
    SET taskName = COALESCE(
      taskName,
      (SELECT name FROM automation_tasks WHERE automation_tasks.id = automation_runs.taskId),
      (SELECT title FROM sessions WHERE sessions.id = automation_runs.sessionId)
    )
    WHERE taskName IS NULL OR taskName = ''
  `)

  // flywheel_runs: 数据飞轮优化运行记录（诊断→候选→评测→晋升）
  db.run(`
    CREATE TABLE IF NOT EXISTS flywheel_runs (
      id TEXT PRIMARY KEY,
      skillId TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'diagnosing',
      diagnosis TEXT,
      candidate TEXT,
      evaluation TEXT,
      promotion TEXT,
      promoted INTEGER NOT NULL DEFAULT 0,
      rolledBack INTEGER NOT NULL DEFAULT 0,
      error TEXT,
      createdAt TEXT NOT NULL,
      completedAt TEXT
    );
  `)

  // workbench_connectors: 工作台第三方系统连接器（内嵌浏览器登录 + 会话保持）
  db.run(`
    CREATE TABLE IF NOT EXISTS workbench_connectors (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      loginUrl TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'internal',
      status TEXT NOT NULL DEFAULT 'disconnected',
      approvalMode TEXT NOT NULL DEFAULT 'read_auto_write_approve',
      username TEXT,
      passwordEnc TEXT,
      prompt TEXT NOT NULL DEFAULT '',
      description TEXT NOT NULL DEFAULT '',
      icon TEXT NOT NULL DEFAULT 'link',
      adapterId TEXT NOT NULL DEFAULT '',
      providerId TEXT NOT NULL DEFAULT '',
      credentialType TEXT NOT NULL DEFAULT 'oauth',
      autoCheckin INTEGER NOT NULL DEFAULT 0,
      checkinTime TEXT NOT NULL DEFAULT '09:00',
      autoReport INTEGER NOT NULL DEFAULT 0,
      lastLoginAt TEXT,
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL
    );
  `)

  // 迁移：为旧版 workbench_connectors 补充凭据 / 提示词 / 展示字段
  for (const [column, definition] of [
    ['username', "TEXT"],
    ['passwordEnc', "TEXT"],
    ['prompt', "TEXT NOT NULL DEFAULT ''"],
    ['description', "TEXT NOT NULL DEFAULT ''"],
    ['icon', "TEXT NOT NULL DEFAULT 'link'"],
    ['adapterId', "TEXT NOT NULL DEFAULT ''"],
    ['providerId', "TEXT NOT NULL DEFAULT ''"],
    ['credentialType', "TEXT NOT NULL DEFAULT 'oauth'"]
  ]) {
    try {
      db.run(`ALTER TABLE workbench_connectors ADD COLUMN ${column} ${definition}`)
    } catch (_e) {
      // 列已存在，忽略
    }
  }

  // workbench_tasks: 第三方研发平台任务缓存（只读自动同步）
  db.run(`
    CREATE TABLE IF NOT EXISTS workbench_tasks (
      id TEXT PRIMARY KEY,
      connectorId TEXT NOT NULL,
      externalId TEXT NOT NULL,
      title TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT '',
      assignee TEXT NOT NULL DEFAULT '',
      priority TEXT NOT NULL DEFAULT '',
      dueAt TEXT,
      url TEXT,
      raw TEXT,
      syncedAt TEXT NOT NULL
    );
  `)

  // workbench_actions: 签到/报工/签收/开发动作与审批审计
  db.run(`
    CREATE TABLE IF NOT EXISTS workbench_actions (
      id TEXT PRIMARY KEY,
      connectorId TEXT NOT NULL,
      type TEXT NOT NULL,
      targetId TEXT,
      title TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'pending_approval',
      payload TEXT,
      result TEXT,
      error TEXT,
      createdAt TEXT NOT NULL,
      completedAt TEXT
    );
  `)

  // workbench_profiles: 系统能力画像（LLM 按连接器特征生成，用户确认后生效）
  // 一个连接器一份画像；重新生成会覆盖草稿，但不影响已确认版本的 capabilities。
  db.run(`
    CREATE TABLE IF NOT EXISTS workbench_profiles (
      connectorId TEXT PRIMARY KEY,
      systemType TEXT NOT NULL DEFAULT 'custom',
      summary TEXT NOT NULL DEFAULT '',
      capabilities TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL DEFAULT 'draft',
      generatedBy TEXT NOT NULL DEFAULT 'llm',
      modelName TEXT NOT NULL DEFAULT '',
      generatedAt TEXT,
      confirmedAt TEXT,
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL
    );
  `)

  // workbench_credentials: 集中凭据库（token / refresh_token）。
  // 只存加密值；明文只在工作台自动化链路内部短暂存在，绝不通过 IPC 暴露给渲染进程或 Agent 参数。
  db.run(`
    CREATE TABLE IF NOT EXISTS workbench_credentials (
      id TEXT PRIMARY KEY,
      connectorId TEXT NOT NULL,
      type TEXT NOT NULL DEFAULT 'oauth',
      accessTokenEnc TEXT NOT NULL DEFAULT '',
      refreshTokenEnc TEXT NOT NULL DEFAULT '',
      expiresAt TEXT,
      scope TEXT NOT NULL DEFAULT '',
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL
    );
  `)
  db.run('CREATE INDEX IF NOT EXISTS idx_workbench_credentials_connector ON workbench_credentials(connectorId)')

  db.run('CREATE INDEX IF NOT EXISTS idx_workbench_tasks_connector ON workbench_tasks(connectorId)')
  db.run('CREATE INDEX IF NOT EXISTS idx_workbench_actions_connector ON workbench_actions(connectorId)')

  // ========== 智能问数（dataquery） ==========
  // 数据源：密码只存加密串 passwordEnc，对外映射为 hasPassword，明文只在主进程查询链路内短暂存在
  db.run(`
    CREATE TABLE IF NOT EXISTS dataquery_datasources (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      driverId TEXT NOT NULL,
      host TEXT NOT NULL DEFAULT '',
      port INTEGER,
      database TEXT NOT NULL DEFAULT '',
      username TEXT NOT NULL DEFAULT '',
      passwordEnc TEXT NOT NULL DEFAULT '',
      schemaWhitelist TEXT NOT NULL DEFAULT '[]',
      options TEXT NOT NULL DEFAULT '{}',
      enabled INTEGER NOT NULL DEFAULT 1,
      tableCount INTEGER NOT NULL DEFAULT 0,
      columnCount INTEGER NOT NULL DEFAULT 0,
      scanStatus TEXT NOT NULL DEFAULT 'never',
      lastScanAt TEXT,
      lastScanError TEXT,
      testStatus TEXT NOT NULL DEFAULT '',
      testedAt TEXT,
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL
    );
  `)

  // 表元数据：物理字段来自扫描，业务名 / 说明 / 同义词 / 标签 / ignored 为人工标注
  db.run(`
    CREATE TABLE IF NOT EXISTS dataquery_tables (
      id TEXT PRIMARY KEY,
      datasourceId TEXT NOT NULL,
      schemaName TEXT NOT NULL DEFAULT '',
      tableName TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'table',
      comment TEXT NOT NULL DEFAULT '',
      rowCount INTEGER,
      primaryKey TEXT NOT NULL DEFAULT '[]',
      foreignKeys TEXT NOT NULL DEFAULT '[]',
      columnCount INTEGER NOT NULL DEFAULT 0,
      fingerprint TEXT NOT NULL DEFAULT '',
      businessName TEXT NOT NULL DEFAULT '',
      description TEXT NOT NULL DEFAULT '',
      synonyms TEXT NOT NULL DEFAULT '[]',
      tags TEXT NOT NULL DEFAULT '[]',
      ignored INTEGER NOT NULL DEFAULT 0,
      aiSuggestion TEXT,
      scannedAt TEXT,
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL
    );
  `)
  db.run('CREATE UNIQUE INDEX IF NOT EXISTS idx_dataquery_tables_key ON dataquery_tables(datasourceId, schemaName, tableName)')
  db.run('CREATE INDEX IF NOT EXISTS idx_dataquery_tables_ds ON dataquery_tables(datasourceId, tableName)')

  // 列元数据：inferredRole 由扫描推断，role 是人工确认后的角色（为空表示沿用推断）
  db.run(`
    CREATE TABLE IF NOT EXISTS dataquery_columns (
      id TEXT PRIMARY KEY,
      tableId TEXT NOT NULL,
      datasourceId TEXT NOT NULL,
      columnName TEXT NOT NULL,
      dataType TEXT NOT NULL DEFAULT '',
      nullable INTEGER NOT NULL DEFAULT 1,
      defaultValue TEXT,
      comment TEXT NOT NULL DEFAULT '',
      position INTEGER NOT NULL DEFAULT 0,
      isPrimaryKey INTEGER NOT NULL DEFAULT 0,
      primaryKeyPosition INTEGER NOT NULL DEFAULT 0,
      inferredRole TEXT NOT NULL DEFAULT '',
      businessName TEXT NOT NULL DEFAULT '',
      description TEXT NOT NULL DEFAULT '',
      synonyms TEXT NOT NULL DEFAULT '[]',
      enumValues TEXT NOT NULL DEFAULT '[]',
      role TEXT NOT NULL DEFAULT '',
      sensitive INTEGER NOT NULL DEFAULT 0
    );
  `)
  db.run('CREATE INDEX IF NOT EXISTS idx_dataquery_columns_table ON dataquery_columns(tableId)')

  // 指标口径 / 业务术语 / 值映射：datasourceId 为空表示对所有数据源生效
  db.run(`
    CREATE TABLE IF NOT EXISTS dataquery_terms (
      id TEXT PRIMARY KEY,
      datasourceId TEXT NOT NULL DEFAULT '',
      kind TEXT NOT NULL DEFAULT 'term',
      name TEXT NOT NULL,
      aliases TEXT NOT NULL DEFAULT '[]',
      definition TEXT NOT NULL DEFAULT '',
      unit TEXT NOT NULL DEFAULT '',
      tables TEXT NOT NULL DEFAULT '[]',
      notes TEXT NOT NULL DEFAULT '',
      enabled INTEGER NOT NULL DEFAULT 1,
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL
    );
  `)

  // 已验证 SQL 示例：verified=0 为待确认候选，不参与检索
  db.run(`
    CREATE TABLE IF NOT EXISTS dataquery_examples (
      id TEXT PRIMARY KEY,
      datasourceId TEXT NOT NULL,
      question TEXT NOT NULL,
      sql TEXT NOT NULL,
      sqlHash TEXT NOT NULL DEFAULT '',
      tables TEXT NOT NULL DEFAULT '[]',
      verified INTEGER NOT NULL DEFAULT 1,
      source TEXT NOT NULL DEFAULT 'manual',
      threadId TEXT,
      note TEXT NOT NULL DEFAULT '',
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL
    );
  `)
  db.run('CREATE INDEX IF NOT EXISTS idx_dataquery_examples_hash ON dataquery_examples(datasourceId, sqlHash)')

  // 查询审计：每条到达数据库的 SQL 都留痕（通过、被护栏拒绝、执行失败均记录）
  db.run(`
    CREATE TABLE IF NOT EXISTS dataquery_query_logs (
      id TEXT PRIMARY KEY,
      datasourceId TEXT NOT NULL,
      threadId TEXT,
      requestId TEXT,
      sql TEXT NOT NULL,
      sqlHash TEXT NOT NULL DEFAULT '',
      tables TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL DEFAULT '',
      error TEXT,
      rowCount INTEGER,
      truncated INTEGER NOT NULL DEFAULT 0,
      durationMs INTEGER,
      approval INTEGER NOT NULL DEFAULT 0,
      source TEXT NOT NULL DEFAULT 'agent',
      context TEXT NOT NULL DEFAULT '{}',
      createdAt TEXT NOT NULL
    );
  `)
  // 迁移：为旧版审计表补充执行上下文（命中的口径 / 示例 / 合理性提示）
  try {
    db.run("ALTER TABLE dataquery_query_logs ADD COLUMN context TEXT NOT NULL DEFAULT '{}'")
  } catch (_e) {
    // 列已存在，忽略
  }
  db.run('CREATE INDEX IF NOT EXISTS idx_dataquery_query_logs_ds ON dataquery_query_logs(datasourceId, createdAt)')

  // ========== 本地知识图谱（knowledge graph） ==========
  // 图谱是本地派生索引：节点/边/证据均可由问数元数据与 RAG 父块重建，不写入任何外部系统。
  // kind: term / table / column / document / example / entity
  db.run(`
    CREATE TABLE IF NOT EXISTS kg_nodes (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      label TEXT NOT NULL,
      normalizedLabel TEXT NOT NULL,
      source TEXT NOT NULL,
      sourceId TEXT NOT NULL,
      sourcePath TEXT,
      datasourceId TEXT,
      attrs TEXT NOT NULL DEFAULT '{}',
      enabled INTEGER NOT NULL DEFAULT 1,
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL,
      UNIQUE(source, sourceId)
    );
  `)
  // relation: maps_to / contains / fk / supports / synonym_of / mentions
  db.run(`
    CREATE TABLE IF NOT EXISTS kg_edges (
      id TEXT PRIMARY KEY,
      fromId TEXT NOT NULL,
      toId TEXT NOT NULL,
      relation TEXT NOT NULL,
      weight REAL NOT NULL DEFAULT 1,
      source TEXT NOT NULL,
      sourceId TEXT NOT NULL,
      attrs TEXT NOT NULL DEFAULT '{}',
      createdAt TEXT NOT NULL,
      UNIQUE(fromId, relation, toId)
    );
  `)
  // 双时态事实为后续治理预留（validFrom/validTo 为世界时间，observedAt 为系统认知时间），P0/P1 只建表不写入
  db.run(`
    CREATE TABLE IF NOT EXISTS kg_facts (
      id TEXT PRIMARY KEY,
      subjectId TEXT NOT NULL,
      predicate TEXT NOT NULL,
      object TEXT NOT NULL,
      objectId TEXT,
      validFrom TEXT,
      validTo TEXT,
      observedAt TEXT,
      supersededBy TEXT,
      confidence REAL NOT NULL DEFAULT 1,
      source TEXT NOT NULL,
      sourceId TEXT NOT NULL,
      attrs TEXT NOT NULL DEFAULT '{}',
      createdAt TEXT NOT NULL
    );
  `)
  db.run(`
    CREATE TABLE IF NOT EXISTS kg_evidence (
      id TEXT PRIMARY KEY,
      targetType TEXT NOT NULL,
      targetId TEXT NOT NULL,
      evidenceType TEXT NOT NULL,
      source TEXT NOT NULL,
      sourceId TEXT NOT NULL,
      sourcePath TEXT,
      snippet TEXT,
      metadata TEXT NOT NULL DEFAULT '{}',
      createdAt TEXT NOT NULL
    );
  `)
  db.run(`
    CREATE TABLE IF NOT EXISTS kg_aliases (
      id TEXT PRIMARY KEY,
      nodeId TEXT NOT NULL,
      alias TEXT NOT NULL,
      normalizedAlias TEXT NOT NULL,
      source TEXT NOT NULL,
      sourceId TEXT NOT NULL,
      createdAt TEXT NOT NULL
    );
  `)
  db.run(`
    CREATE TABLE IF NOT EXISTS kg_build_state (
      source TEXT PRIMARY KEY,
      lastBuiltAt TEXT,
      nodeCount INTEGER NOT NULL DEFAULT 0,
      edgeCount INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'never',
      error TEXT
    );
  `)

  // ========== 知识治理（本地，写操作需显式确认） ==========
  // kg_facts 已是双时态：validFrom/validTo 表达"何时为真"，observedAt 表达"何时得知"，
  // supersededBy 指向替代事实。冲突/复核/决策账本只存本地，不回写任何外部系统。
  db.run(`
    CREATE TABLE IF NOT EXISTS kg_conflicts (
      id TEXT PRIMARY KEY,
      subjectId TEXT NOT NULL,
      predicate TEXT NOT NULL,
      candidateA TEXT,
      candidateB TEXT,
      conflictType TEXT NOT NULL DEFAULT 'fact',
      severity TEXT NOT NULL DEFAULT 'medium',
      summary TEXT,
      status TEXT NOT NULL DEFAULT 'open',
      detection TEXT NOT NULL DEFAULT '{}',
      metadata TEXT NOT NULL DEFAULT '{}',
      resolution TEXT,
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL,
      resolvedAt TEXT
    );
  `)
  db.run(`
    CREATE TABLE IF NOT EXISTS kg_reviews (
      id TEXT PRIMARY KEY,
      conflictId TEXT NOT NULL,
      decision TEXT NOT NULL,
      reviewer TEXT NOT NULL DEFAULT 'local-user',
      note TEXT,
      createdAt TEXT NOT NULL
    );
  `)
  db.run(`
    CREATE TABLE IF NOT EXISTS kg_decisions (
      id TEXT PRIMARY KEY,
      targetType TEXT NOT NULL,
      targetId TEXT NOT NULL,
      action TEXT NOT NULL,
      rationale TEXT,
      actor TEXT NOT NULL DEFAULT 'local-user',
      metadata TEXT NOT NULL DEFAULT '{}',
      createdAt TEXT NOT NULL
    );
  `)

  db.run('CREATE INDEX IF NOT EXISTS idx_kg_nodes_kind ON kg_nodes(kind)')
  db.run('CREATE INDEX IF NOT EXISTS idx_kg_nodes_source ON kg_nodes(source, sourceId)')
  db.run('CREATE INDEX IF NOT EXISTS idx_kg_nodes_label ON kg_nodes(normalizedLabel)')
  db.run('CREATE INDEX IF NOT EXISTS idx_kg_edges_from ON kg_edges(fromId)')
  db.run('CREATE INDEX IF NOT EXISTS idx_kg_edges_to ON kg_edges(toId)')
  db.run('CREATE INDEX IF NOT EXISTS idx_kg_edges_source ON kg_edges(source, sourceId)')
  db.run('CREATE INDEX IF NOT EXISTS idx_kg_evidence_target ON kg_evidence(targetType, targetId)')
  db.run('CREATE INDEX IF NOT EXISTS idx_kg_aliases_alias ON kg_aliases(normalizedAlias)')
  db.run('CREATE INDEX IF NOT EXISTS idx_kg_aliases_node ON kg_aliases(nodeId)')
  db.run('CREATE INDEX IF NOT EXISTS idx_kg_facts_subject ON kg_facts(subjectId, predicate)')
  db.run('CREATE INDEX IF NOT EXISTS idx_kg_conflicts_status ON kg_conflicts(status, createdAt)')
  db.run('CREATE INDEX IF NOT EXISTS idx_kg_reviews_conflict ON kg_reviews(conflictId)')
  db.run('CREATE INDEX IF NOT EXISTS idx_kg_decisions_target ON kg_decisions(targetType, targetId)')
  db.run('CREATE INDEX IF NOT EXISTS idx_messages_sessionId ON messages(sessionId)')
  db.run('CREATE INDEX IF NOT EXISTS idx_notes_knowledgeBaseId ON notes(knowledgeBaseId)')
  db.run('CREATE INDEX IF NOT EXISTS idx_notes_notebookId ON notes(notebookId)')
  db.run('CREATE INDEX IF NOT EXISTS idx_notes_isDeleted ON notes(isDeleted)')
  db.run('CREATE INDEX IF NOT EXISTS idx_drawing_canvases_categoryId ON drawing_canvases(categoryId)')
  db.run('CREATE INDEX IF NOT EXISTS idx_schedule_events_start ON schedule_events(start)')
  db.run('CREATE INDEX IF NOT EXISTS idx_schedule_events_end ON schedule_events(end)')
  db.run('CREATE INDEX IF NOT EXISTS idx_file_status_kb_type ON file_status(kb_type)')
  db.run('CREATE INDEX IF NOT EXISTS idx_file_status_index_status ON file_status(index_status)')
  db.run('CREATE INDEX IF NOT EXISTS idx_parent_docs_doc_id ON parent_docs(doc_id)')
  db.run('CREATE INDEX IF NOT EXISTS idx_parent_docs_source_path ON parent_docs(source_path)')
  db.run('CREATE INDEX IF NOT EXISTS idx_agent_memories_threadId ON agent_memories(threadId)')
  db.run('CREATE INDEX IF NOT EXISTS idx_agent_memories_namespace ON agent_memories(namespace)')
  db.run('CREATE INDEX IF NOT EXISTS idx_agent_tool_logs_threadId ON agent_tool_logs(threadId)')
  db.run('CREATE INDEX IF NOT EXISTS idx_agent_tool_logs_requestId ON agent_tool_logs(requestId)')
  db.run('CREATE INDEX IF NOT EXISTS idx_automation_tasks_enabled ON automation_tasks(enabled)')
  db.run('CREATE INDEX IF NOT EXISTS idx_automation_tasks_nextRunAt ON automation_tasks(nextRunAt)')
  db.run('CREATE INDEX IF NOT EXISTS idx_automation_runs_taskId ON automation_runs(taskId)')
  db.run('CREATE INDEX IF NOT EXISTS idx_automation_runs_sessionId ON automation_runs(sessionId)')
  db.run('CREATE INDEX IF NOT EXISTS idx_automation_runs_startedAt ON automation_runs(startedAt)')

  saveDb()
  await migrateFromJson()
}

async function migrateFromJson() {
  const migratedFlag = path.join(dataDir, '.sqlite-migrated')
  if (fs.existsSync(migratedFlag)) return

  const migrateArray = (filename, insertFn) => {
    const filePath = path.join(dataDir, filename)
    if (!fs.existsSync(filePath)) return
    try {
      const data = JSON.parse(fs.readFileSync(filePath, 'utf-8'))
      if (!Array.isArray(data)) return
      db.exec('BEGIN TRANSACTION')
      try {
        for (const item of data) insertFn(item)
        db.exec('COMMIT')
      } catch (e) {
        db.exec('ROLLBACK')
        throw e
      }
    } catch (_e) {}
  }

  migrateArray('sessions.json', (s) => {
    db.run(
      'INSERT OR IGNORE INTO sessions (id, title, createdAt, updatedAt) VALUES (?, ?, ?, ?)',
      [s.id, s.title, s.createdAt, s.updatedAt]
    )
  })

  migrateArray('messages.json', (m) => {
    db.run(
      'INSERT OR IGNORE INTO messages (id, sessionId, role, content, createdAt) VALUES (?, ?, ?, ?, ?)',
      [m.id, m.sessionId, m.role, m.content, m.createdAt]
    )
  })

  migrateArray('notes.json', (n) => {
    db.run(
      'INSERT OR IGNORE INTO notes (id, knowledgeBaseId, notebookId, title, content, contentText, isDeleted, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [n.id, n.knowledgeBaseId || null, n.notebookId || null, n.title, n.content, n.contentText, n.isDeleted ? 1 : 0, n.createdAt, n.updatedAt]
    )
  })

  migrateArray('notebooks.json', (nb) => {
    db.run(
      'INSERT OR IGNORE INTO notebooks (id, name, description, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?)',
      [nb.id, nb.name || '新建笔记本', nb.description || '', nb.createdAt, nb.updatedAt]
    )
  })

  migrateArray('schedule_events.json', (e) => {
    db.run(
      'INSERT OR IGNORE INTO schedule_events (id, title, start, end, startTime, endTime, allDay, description, color, reminder, completed, priority, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [e.id, e.title, e.start, e.end, e.startTime, e.endTime, e.allDay ? 1 : 0, e.description, e.color, e.reminder ? 1 : 0, e.completed ? 1 : 0, e.priority || 'important', e.createdAt, e.updatedAt]
    )
  })

  saveDb()
  fs.writeFileSync(migratedFlag, new Date().toISOString())
}

export async function initDb() {
  await initDatabase()
}

// 确保数据库内容写入磁盘（备份前调用）
export function flushDb() {
  if (saveTimer) {
    clearTimeout(saveTimer)
    saveTimer = null
  }
  if (dirty && db) {
    dirty = false
    persistDb()
  }
}

export function closeDb() {
  if (saveTimer) {
    clearTimeout(saveTimer)
    saveTimer = null
  }
  if (db) {
    if (dirty) {
      dirty = false
      persistDb()
    }
    db.close()
    db = null
  }
}

function normalizeEvent(row) {
  if (!row) return row
  row.allDay = !!row.allDay
  row.reminder = !!row.reminder
  row.completed = !!row.completed
  if (!row.priority) row.priority = 'important'
  return row
}

function normalizeNote(row) {
  if (!row) return row
  row.isDeleted = !!row.isDeleted
  return row
}

function normalizeAutomationTask(row) {
  if (!row) return row
  row.enabled = !!row.enabled
  try {
    row.triggerConfig = JSON.parse(row.triggerConfig || '{}')
  } catch (_e) {
    row.triggerConfig = {}
  }
  return row
}

export function createSession(title, mode = 'chat', folderPath = '') {
  const now = nowISO()
  const id = generateId()
  const normalizedFolder = typeof folderPath === 'string' ? folderPath.trim() : ''
  db.run(
    'INSERT INTO sessions (id, title, mode, folderPath, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?)',
    [id, title || '新对话', mode, normalizedFolder, now, now]
  )
  saveDb()
  return { id, title: title || '新对话', mode, folderPath: normalizedFolder, createdAt: now, updatedAt: now }
}

export function getSessions() {
  return queryAll('SELECT * FROM sessions ORDER BY updatedAt DESC')
}

// 全局搜索：按标题或消息内容检索会话，返回命中的会话及其匹配片段（纯只读）。
// 每条会话只取最相关的一条消息片段，避免结果臃肿。
export function searchSessions(keyword, limit = 30) {
  const kw = String(keyword || '').trim()
  if (!kw) return []
  const like = `%${kw}%`
  const max = Math.min(Math.max(Number(limit) || 30, 1), 100)
  const rows = queryAll(
    `SELECT s.id AS sessionId, s.title, s.mode, s.updatedAt,
            m.content AS content, m.role AS role,
            CASE
              WHEN s.title LIKE ? THEN 2
              WHEN m.content LIKE ? THEN 1
              ELSE 0
            END AS rank
     FROM sessions s
     LEFT JOIN messages m ON m.sessionId = s.id
     WHERE s.title LIKE ? OR m.content LIKE ?
     ORDER BY rank DESC, s.updatedAt DESC
     LIMIT ?`,
    [like, like, like, like, max * 6]
  )
  const seen = new Set()
  const result = []
  const lower = kw.toLowerCase()
  for (const row of rows) {
    if (seen.has(row.sessionId)) continue
    seen.add(row.sessionId)
    let snippet = ''
    if (row.content) {
      const text = String(row.content)
      const at = text.toLowerCase().indexOf(lower)
      const from = Math.max(0, at - 28)
      snippet = (from > 0 ? '…' : '') + text.slice(from, at + kw.length + 60).replace(/\s+/g, ' ').trim() + '…'
    }
    result.push({
      id: row.sessionId,
      title: row.title || '新对话',
      mode: row.mode || 'chat',
      updatedAt: row.updatedAt,
      snippet,
      role: row.role || '',
      matchedInTitle: String(row.title || '').toLowerCase().includes(lower)
    })
    if (result.length >= max) break
  }
  return result
}

export function getSessionsWithStats(startDate, endDate) {
  let sql, params
  if (startDate && endDate) {
    sql = 'SELECT * FROM sessions WHERE updatedAt >= ? AND updatedAt < ? ORDER BY updatedAt DESC'
    params = [startDate, endDate]
  } else if (startDate) {
    sql = 'SELECT * FROM sessions WHERE updatedAt >= ? ORDER BY updatedAt DESC'
    params = [startDate]
  } else if (endDate) {
    sql = 'SELECT * FROM sessions WHERE updatedAt < ? ORDER BY updatedAt DESC'
    params = [endDate]
  } else {
    sql = 'SELECT * FROM sessions ORDER BY updatedAt DESC'
    params = []
  }

  const sessions = queryAll(sql, params).map(s => {
    const stats = queryOne(
      'SELECT COUNT(*) as messageCount FROM messages WHERE sessionId = ?',
      [s.id]
    )
    const firstUserMsg = queryOne(
      "SELECT content FROM messages WHERE sessionId = ? AND role = 'user' ORDER BY id ASC LIMIT 1",
      [s.id]
    )
    return {
      ...s,
      messageCount: stats ? stats.messageCount : 0,
      preview: firstUserMsg ? firstUserMsg.content : ''
    }
  })

  // 是否还存在更早的会话（用于前端“查看更多”）
  let hasMore = false
  if (startDate) {
    const older = queryOne(
      'SELECT COUNT(*) as count FROM sessions WHERE updatedAt < ?',
      [startDate]
    )
    hasMore = !!(older && older.count > 0)
  }

  return { sessions, hasMore }
}

export function getSession(sessionId) {
  return queryOne('SELECT * FROM sessions WHERE id = ?', [sessionId])
}

export function deleteSession(sessionId) {
  db.run('DELETE FROM automation_runs WHERE sessionId = ?', [sessionId])
  const automationRunsDeleted = db.getRowsModified()
  db.run('DELETE FROM messages WHERE sessionId = ?', [sessionId])
  db.run('DELETE FROM sessions WHERE id = ?', [sessionId])
  saveDb()
  return { automationRunsDeleted }
}

export function updateSessionTitle(sessionId, title) {
  db.run(
    'UPDATE sessions SET title = ?, updatedAt = ? WHERE id = ?',
    [title, nowISO(), sessionId]
  )
  saveDb()
  return db.getRowsModified() > 0
}

// 记录会话使用过的工作区目录；空路径不覆盖已有值，方便历史会话恢复项目
export function updateSessionFolderPath(sessionId, folderPath) {
  const normalizedFolder = typeof folderPath === 'string' ? folderPath.trim() : ''
  if (!sessionId || !normalizedFolder) return false
  db.run(
    'UPDATE sessions SET folderPath = ?, updatedAt = ? WHERE id = ?',
    [normalizedFolder, nowISO(), sessionId]
  )
  saveDb()
  return db.getRowsModified() > 0
}

export function updateSessionTimestamp(sessionId) {
  db.run(
    'UPDATE sessions SET updatedAt = ? WHERE id = ?',
    [nowISO(), sessionId]
  )
  saveDb()
}

export function buildAssistantMetadata({ reasoning, segments, extra } = {}) {
  const metadata = extra && typeof extra === 'object' ? { ...extra } : {}
  if (typeof reasoning === 'string' && reasoning.trim()) {
    metadata.reasoning = reasoning
  }
  if (Array.isArray(segments) && segments.length > 0) {
    metadata.segments = segments
  }
  return Object.keys(metadata).length ? metadata : null
}

/** 合并更新某条消息的 metadata（用于回答完成后回填后续建议等异步字段）。 */
export function updateMessageMetadata(messageId, patch = {}) {
  const rows = queryAll('SELECT metadata FROM messages WHERE id = ?', [messageId])
  if (!rows.length) return null
  let metadata = {}
  if (rows[0].metadata) {
    try { metadata = JSON.parse(rows[0].metadata) || {} } catch (_e) { metadata = {} }
  }
  metadata = { ...metadata, ...patch }
  db.run('UPDATE messages SET metadata = ? WHERE id = ?', [JSON.stringify(metadata), messageId])
  saveDb()
  return metadata
}

export function saveMessage(sessionId, role, content, metadata = null) {
  const now = nowISO()
  const metadataStr = metadata ? JSON.stringify(metadata) : null
  db.run(
    'INSERT INTO messages (sessionId, role, content, createdAt, metadata) VALUES (?, ?, ?, ?, ?)',
    [sessionId, role, content, now, metadataStr]
  )
  const row = queryOne('SELECT last_insert_rowid() as id')
  const id = row ? row.id : 0
  saveDb()
  return { id, sessionId, role, content, createdAt: now, metadata }
}

export function getMessages(sessionId) {
  const rows = queryAll('SELECT * FROM messages WHERE sessionId = ? ORDER BY id ASC', [sessionId])
  // 解析 metadata JSON
  return rows.map(row => {
    if (row.metadata && typeof row.metadata === 'string') {
      try {
        row.metadata = JSON.parse(row.metadata)
      } catch (_e) {
        // 解析失败保留原始字符串
      }
    }
    return row
  })
}

// ========== agent_feedback 表 CRUD（数据飞轮反馈信号） ==========

/**
 * 记录一条反馈信号
 * @param {Object} args { runId?, sessionId?, type, toolName?, value?, metadata? }
 * type 建议值：approval_rejected / answer_copied / answer_discarded / rating / retry
 */
export function logFeedback({ runId = null, sessionId = null, type, toolName = null, value = 0, metadata = null } = {}) {
  const id = generateId()
  const now = nowISO()
  const metadataStr = typeof metadata === 'string' ? metadata : JSON.stringify(metadata || {})
  db.run(
    'INSERT INTO agent_feedback (id, runId, sessionId, type, toolName, value, metadata, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    [id, runId, sessionId, type, toolName, value, metadataStr, now]
  )
  saveDb()
  return { id, runId, sessionId, type, toolName, value, createdAt: now }
}

/**
 * 查询反馈信号
 * @param {Object} args { sessionId?, runId?, type?, limit? }
 */
export function listFeedback({ sessionId = null, runId = null, type = null, limit = 100 } = {}) {
  let sql = 'SELECT * FROM agent_feedback WHERE 1=1'
  const params = []
  if (sessionId) { sql += ' AND sessionId = ?'; params.push(sessionId) }
  if (runId) { sql += ' AND runId = ?'; params.push(runId) }
  if (type) { sql += ' AND type = ?'; params.push(type) }
  sql += ' ORDER BY createdAt DESC LIMIT ?'
  params.push(limit)
  const rows = queryAll(sql, params)
  return rows.map(row => {
    if (row.metadata && typeof row.metadata === 'string') {
      try { row.metadata = JSON.parse(row.metadata) } catch (_e) { /* 保留原字符串 */ }
    }
    return row
  })
}

/** 删除一条反馈信号（用于清理测试/误报数据） */
export function deleteFeedback(id) {
  db.run('DELETE FROM agent_feedback WHERE id = ?', [id])
  saveDb()
  return true
}

// ========== flywheel_runs 表 CRUD（数据飞轮优化运行记录） ==========

function parseJsonField(value) {
  if (value && typeof value === 'string') {
    try { return JSON.parse(value) } catch (_e) { return value }
  }
  return value
}

function mapFlywheelRun(row) {
  if (!row) return row
  return {
    ...row,
    diagnosis: parseJsonField(row.diagnosis),
    candidate: parseJsonField(row.candidate),
    evaluation: parseJsonField(row.evaluation),
    promotion: parseJsonField(row.promotion),
    promoted: !!row.promoted,
    rolledBack: !!row.rolledBack
  }
}

/** 创建一条飞轮运行记录 */
export function createFlywheelRun({ id, skillId, status = 'diagnosing' }) {
  const runId = id || generateId()
  const now = nowISO()
  db.run(
    'INSERT INTO flywheel_runs (id, skillId, status, createdAt) VALUES (?, ?, ?, ?)',
    [runId, skillId, status, now]
  )
  saveDb()
  return { id: runId, skillId, status, createdAt: now }
}

/** 更新飞轮运行记录（仅更新传入字段） */
export function updateFlywheelRun(id, patch = {}) {
  const fields = ['status', 'diagnosis', 'candidate', 'evaluation', 'promotion', 'promoted', 'rolledBack', 'error', 'completedAt']
  const sets = []
  const params = []
  for (const field of fields) {
    if (!(field in patch)) continue
    let value = patch[field]
    if (['diagnosis', 'candidate', 'evaluation', 'promotion'].includes(field) && value != null && typeof value !== 'string') {
      value = JSON.stringify(value)
    }
    if (['promoted', 'rolledBack'].includes(field)) value = value ? 1 : 0
    sets.push(`${field} = ?`)
    params.push(value)
  }
  if (!sets.length) return getFlywheelRun(id)
  params.push(id)
  db.run(`UPDATE flywheel_runs SET ${sets.join(', ')} WHERE id = ?`, params)
  saveDb()
  return getFlywheelRun(id)
}

export function getFlywheelRun(id) {
  const row = queryOne('SELECT * FROM flywheel_runs WHERE id = ?', [id])
  return mapFlywheelRun(row)
}

export function listFlywheelRuns({ limit = 50 } = {}) {
  return queryAll('SELECT * FROM flywheel_runs ORDER BY createdAt DESC LIMIT ?', [limit]).map(mapFlywheelRun)
}

// ========== 工作台连接器 / 任务 / 动作 / 能力画像 CRUD ==========

function mapWorkbenchProfile(row) {
  if (!row) return row
  return { ...row, capabilities: parseJsonField(row.capabilities) || [] }
}

export function getWorkbenchProfile(connectorId) {
  return mapWorkbenchProfile(queryOne('SELECT * FROM workbench_profiles WHERE connectorId = ?', [connectorId]))
}

/** 保存画像：一个连接器一份，存在则整体覆盖（草稿重生成/用户确认编辑都走这里） */
export function saveWorkbenchProfile({ connectorId, systemType = 'custom', summary = '', capabilities = [], status = 'draft', generatedBy = 'llm', modelName = '', generatedAt = null, confirmedAt = null }) {
  if (!connectorId) throw new Error('缺少连接器 ID')
  const now = nowISO()
  const existing = queryOne('SELECT connectorId FROM workbench_profiles WHERE connectorId = ?', [connectorId])
  const payload = [systemType, summary, JSON.stringify(capabilities || []), status, generatedBy, modelName, generatedAt, confirmedAt, now]
  if (existing) {
    db.run(`UPDATE workbench_profiles SET systemType=?, summary=?, capabilities=?, status=?, generatedBy=?, modelName=?, generatedAt=?, confirmedAt=?, updatedAt=? WHERE connectorId=?`, [...payload, connectorId])
  } else {
    // payload 末位是 UPDATE 用的 updatedAt；INSERT 需按字段顺序补 createdAt/updatedAt 两个时间戳
    db.run(`INSERT INTO workbench_profiles (connectorId, systemType, summary, capabilities, status, generatedBy, modelName, generatedAt, confirmedAt, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [connectorId, ...payload.slice(0, 8), now, now])
  }
  saveDb()
  return getWorkbenchProfile(connectorId)
}

export function deleteWorkbenchProfile(connectorId) {
  db.run('DELETE FROM workbench_profiles WHERE connectorId = ?', [connectorId])
  saveDb()
  return { success: true, connectorId }
}

// ========== 工作台集中凭据 CRUD ==========

function mapWorkbenchCredential(row) {
  if (!row) return row
  // 对外映射只暴露状态，不暴露任何加密串或明文
  const { accessTokenEnc, refreshTokenEnc, ...rest } = row
  return {
    ...rest,
    hasAccessToken: !!accessTokenEnc,
    hasRefreshToken: !!refreshTokenEnc
  }
}

/** 读取原始加密凭据行，仅主进程凭据服务可用，禁止暴露给 IPC / Agent */
export function getWorkbenchCredentialRaw(connectorId, type = 'oauth') {
  return queryOne('SELECT * FROM workbench_credentials WHERE connectorId = ? AND type = ?', [connectorId, type])
}

/** 对外状态查询：无凭据返回 null，只有状态字段 */
export function getWorkbenchCredential(connectorId, type = 'oauth') {
  return mapWorkbenchCredential(getWorkbenchCredentialRaw(connectorId, type))
}

export function saveWorkbenchCredential({ connectorId, type = 'oauth', accessTokenEnc = '', refreshTokenEnc = '', expiresAt = null, scope = '' }) {
  if (!connectorId) throw new Error('缺少连接器 ID')
  const now = nowISO()
  const existing = queryOne('SELECT id FROM workbench_credentials WHERE connectorId = ? AND type = ?', [connectorId, type])
  if (existing) {
    db.run(`UPDATE workbench_credentials SET accessTokenEnc=?, refreshTokenEnc=?, expiresAt=?, scope=?, updatedAt=? WHERE id=?`,
      [accessTokenEnc, refreshTokenEnc, expiresAt, scope, now, existing.id])
  } else {
    db.run(`INSERT INTO workbench_credentials (id, connectorId, type, accessTokenEnc, refreshTokenEnc, expiresAt, scope, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [generateId(), connectorId, type, accessTokenEnc, refreshTokenEnc, expiresAt, scope, now, now])
  }
  saveDb()
  return getWorkbenchCredential(connectorId, type)
}

export function deleteWorkbenchCredentials(connectorId) {
  db.run('DELETE FROM workbench_credentials WHERE connectorId = ?', [connectorId])
  saveDb()
  return { success: true, connectorId }
}

function mapWorkbenchConnector(row) {
  if (!row) return row
  const { passwordEnc, ...rest } = row
  return {
    ...rest,
    autoCheckin: !!row.autoCheckin,
    autoReport: !!row.autoReport,
    hasPassword: !!passwordEnc
  }
}

function mapWorkbenchTask(row) {
  if (!row) return row
  return { ...row, raw: parseJsonField(row.raw) }
}

function mapWorkbenchAction(row) {
  if (!row) return row
  return {
    ...row,
    payload: parseJsonField(row.payload),
    result: parseJsonField(row.result)
  }
}

export function listWorkbenchConnectors() {
  return queryAll('SELECT * FROM workbench_connectors ORDER BY createdAt ASC').map(mapWorkbenchConnector)
}

export function getWorkbenchConnector(id) {
  return mapWorkbenchConnector(queryOne('SELECT * FROM workbench_connectors WHERE id = ?', [id]))
}

// 仅主进程内部使用：返回加密后的凭据字段，不经过 mapWorkbenchConnector 脱敏
export function getWorkbenchConnectorCredential(id) {
  return queryOne('SELECT passwordEnc FROM workbench_connectors WHERE id = ?', [id])
}

export function createWorkbenchConnector({ id, name, loginUrl, kind = 'internal', username = '', passwordEnc = '', prompt = '', description = '', icon = 'link', autoCheckin = false, checkinTime = '09:00', autoReport = false }) {
  const connectorId = id || generateId()
  const now = nowISO()
  db.run(
    `INSERT INTO workbench_connectors
      (id, name, loginUrl, kind, status, approvalMode, username, passwordEnc, prompt, description, icon, autoCheckin, checkinTime, autoReport, createdAt, updatedAt)
     VALUES (?, ?, ?, ?, 'disconnected', 'read_auto_write_approve', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [connectorId, name, loginUrl, kind, username, passwordEnc, prompt, description, icon, autoCheckin ? 1 : 0, checkinTime, autoReport ? 1 : 0, now, now]
  )
  saveDb()
  return getWorkbenchConnector(connectorId)
}

export function updateWorkbenchConnector(id, patch = {}) {
  const fields = ['name', 'loginUrl', 'kind', 'status', 'approvalMode', 'username', 'passwordEnc', 'prompt', 'description', 'icon', 'adapterId', 'providerId', 'credentialType', 'autoCheckin', 'checkinTime', 'autoReport', 'lastLoginAt']
  const sets = []
  const params = []
  for (const field of fields) {
    if (!(field in patch)) continue
    let value = patch[field]
    if (['autoCheckin', 'autoReport'].includes(field)) value = value ? 1 : 0
    sets.push(`${field} = ?`)
    params.push(value)
  }
  if (!sets.length) return getWorkbenchConnector(id)
  sets.push('updatedAt = ?')
  params.push(nowISO())
  params.push(id)
  db.run(`UPDATE workbench_connectors SET ${sets.join(', ')} WHERE id = ?`, params)
  saveDb()
  return getWorkbenchConnector(id)
}

export function deleteWorkbenchConnector(id) {
  db.run('DELETE FROM workbench_connectors WHERE id = ?', [id])
  db.run('DELETE FROM workbench_tasks WHERE connectorId = ?', [id])
  db.run('DELETE FROM workbench_actions WHERE connectorId = ?', [id])
  db.run('DELETE FROM workbench_profiles WHERE connectorId = ?', [id])
  db.run('DELETE FROM workbench_credentials WHERE connectorId = ?', [id])
  saveDb()
  return { success: true, id }
}

export function listWorkbenchTasks({ connectorId, limit = 100 } = {}) {
  if (connectorId) {
    return queryAll('SELECT * FROM workbench_tasks WHERE connectorId = ? ORDER BY syncedAt DESC LIMIT ?', [connectorId, limit]).map(mapWorkbenchTask)
  }
  return queryAll('SELECT * FROM workbench_tasks ORDER BY syncedAt DESC LIMIT ?', [limit]).map(mapWorkbenchTask)
}

export function replaceWorkbenchTasks(connectorId, tasks = []) {
  db.run('DELETE FROM workbench_tasks WHERE connectorId = ?', [connectorId])
  const now = nowISO()
  for (const task of tasks) {
    db.run(
      `INSERT INTO workbench_tasks
        (id, connectorId, externalId, title, status, assignee, priority, dueAt, url, raw, syncedAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        task.id || generateId(),
        connectorId,
        task.externalId || '',
        task.title || '',
        task.status || '',
        task.assignee || '',
        task.priority || '',
        task.dueAt || null,
        task.url || null,
        task.raw ? JSON.stringify(task.raw) : null,
        now
      ]
    )
  }
  saveDb()
  return listWorkbenchTasks({ connectorId })
}

export function listWorkbenchActions({ connectorId, limit = 100 } = {}) {
  if (connectorId) {
    return queryAll('SELECT * FROM workbench_actions WHERE connectorId = ? ORDER BY createdAt DESC LIMIT ?', [connectorId, limit]).map(mapWorkbenchAction)
  }
  return queryAll('SELECT * FROM workbench_actions ORDER BY createdAt DESC LIMIT ?', [limit]).map(mapWorkbenchAction)
}

export function createWorkbenchAction({ id, connectorId, type, targetId, title, payload }) {
  const actionId = id || generateId()
  const now = nowISO()
  db.run(
    `INSERT INTO workbench_actions
      (id, connectorId, type, targetId, title, status, payload, createdAt)
     VALUES (?, ?, ?, ?, ?, 'pending_approval', ?, ?)`,
    [actionId, connectorId, type, targetId || null, title || '', payload ? JSON.stringify(payload) : null, now]
  )
  saveDb()
  return mapWorkbenchAction(queryOne('SELECT * FROM workbench_actions WHERE id = ?', [actionId]))
}

export function updateWorkbenchAction(id, patch = {}) {
  const fields = ['status', 'result', 'error', 'completedAt']
  const sets = []
  const params = []
  for (const field of fields) {
    if (!(field in patch)) continue
    let value = patch[field]
    if (field === 'result' && value != null && typeof value !== 'string') value = JSON.stringify(value)
    sets.push(`${field} = ?`)
    params.push(value)
  }
  if (!sets.length) return mapWorkbenchAction(queryOne('SELECT * FROM workbench_actions WHERE id = ?', [id]))
  params.push(id)
  db.run(`UPDATE workbench_actions SET ${sets.join(', ')} WHERE id = ?`, params)
  saveDb()
  return mapWorkbenchAction(queryOne('SELECT * FROM workbench_actions WHERE id = ?', [id]))
}

export function deleteWorkbenchAction(id) {
  db.run('DELETE FROM workbench_actions WHERE id = ?', [id])
  saveDb()
  return { success: true, id }
}

export function rollbackSession(sessionId, messageId) {
  db.run(
    'DELETE FROM messages WHERE sessionId = ? AND id >= ?',
    [sessionId, messageId]
  )
  updateSessionTimestamp(sessionId)
}

/**
 * 清理在 beforeISO 之前最后活动的会话及其消息（对话历史）。
 * 以 sessions.updatedAt（最后活动时间）为判定依据：长期未活动的会话才会被清理。
 * agent_threads 与对话历史相互独立，不在清理范围内。
 * @param {string} beforeISO ISO 时间字符串，updatedAt 早于此值的会话将被删除
 * @returns {{ count: number }} 被清理的会话数量
 */
export function cleanOldSessions(beforeISO) {
  const rows = queryAll('SELECT id FROM sessions WHERE updatedAt < ?', [beforeISO])
  if (rows.length === 0) return { count: 0 }

  const ids = rows.map(r => r.id)
  const placeholders = ids.map(() => '?').join(',')
  // 先删消息（外键），再删会话本身
  db.run(`DELETE FROM messages WHERE sessionId IN (${placeholders})`, ids)
  db.run(`DELETE FROM sessions WHERE id IN (${placeholders})`, ids)
  saveDb()
  return { count: ids.length }
}

export function createNote(knowledgeBaseId, notebookId, title) {
  const now = nowISO()
  const id = generateId()
  db.run(
    'INSERT INTO notes (id, knowledgeBaseId, notebookId, title, content, contentText, isDeleted, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)',
    [id, knowledgeBaseId || null, notebookId || null, title || '新建笔记', '', '', now, now]
  )
  saveDb()
  return {
    id,
    knowledgeBaseId: knowledgeBaseId || null,
    notebookId: notebookId || null,
    title: title || '新建笔记',
    content: '',
    contentText: '',
    marpContent: '',
    isDeleted: false,
    createdAt: now,
    updatedAt: now
  }
}

export function importNote(knowledgeBaseId, notebookId, title, content, contentText) {
  const now = nowISO()
  const id = generateId()
  db.run(
    'INSERT INTO notes (id, knowledgeBaseId, notebookId, title, content, contentText, isDeleted, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)',
    [id, knowledgeBaseId || null, notebookId || null, title || '新建笔记', content || '', contentText || '', now, now]
  )
  saveDb()
  return {
    id,
    knowledgeBaseId: knowledgeBaseId || null,
    notebookId: notebookId || null,
    title: title || '新建笔记',
    content: content || '',
    contentText: contentText || '',
    marpContent: '',
    isDeleted: false,
    createdAt: now,
    updatedAt: now
  }
}

export function getNotes(knowledgeBaseId, notebookId) {
  if (knowledgeBaseId && notebookId) {
    return queryAll(
      'SELECT * FROM notes WHERE isDeleted = 0 AND knowledgeBaseId = ? AND notebookId = ? ORDER BY updatedAt DESC',
      [knowledgeBaseId, notebookId]
    ).map(normalizeNote)
  }
  if (knowledgeBaseId) {
    return queryAll(
      'SELECT * FROM notes WHERE isDeleted = 0 AND knowledgeBaseId = ? ORDER BY updatedAt DESC',
      [knowledgeBaseId]
    ).map(normalizeNote)
  }
  if (notebookId) {
    return queryAll(
      'SELECT * FROM notes WHERE isDeleted = 0 AND notebookId = ? ORDER BY updatedAt DESC',
      [notebookId]
    ).map(normalizeNote)
  }
  return queryAll(
    'SELECT * FROM notes WHERE isDeleted = 0 ORDER BY updatedAt DESC'
  ).map(normalizeNote)
}

export function getNote(noteId) {
  return normalizeNote(queryOne(
    'SELECT * FROM notes WHERE id = ? AND isDeleted = 0',
    [noteId]
  ))
}

export function updateNote(noteId, title, content, contentText, notebookId, marpContent) {
  const now = nowISO()
  const sets = ['title = ?', 'content = ?', 'contentText = ?', 'updatedAt = ?']
  const params = [title, content, contentText, now]
  if (notebookId !== undefined) {
    sets.push('notebookId = ?')
    params.push(notebookId)
  }
  // marpContent 仅在显式传入时更新，避免误清空已有演示内容
  if (marpContent !== undefined) {
    sets.push('marpContent = ?')
    params.push(marpContent)
  }
  params.push(noteId)
  db.run(
    `UPDATE notes SET ${sets.join(', ')} WHERE id = ?`,
    params
  )
  const modified = db.getRowsModified()
  saveDb()
  if (modified > 0) {
    return normalizeNote(queryOne('SELECT * FROM notes WHERE id = ?', [noteId]))
  }
  return null
}

export function softDeleteNote(noteId) {
  db.run(
    'UPDATE notes SET isDeleted = 1, updatedAt = ? WHERE id = ?',
    [nowISO(), noteId]
  )
  const modified = db.getRowsModified()
  saveDb()
  return modified > 0
}

export function searchNotes(query) {
  const q = `%${(query || '').toLowerCase()}%`
  return queryAll(
    "SELECT * FROM notes WHERE isDeleted = 0 AND (LOWER(title) LIKE ? OR LOWER(contentText) LIKE ?)",
    [q, q]
  ).map(normalizeNote)
}

// ========== Drawing: 画布与分类 ==========

function toEpochMs(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string') {
    const trimmed = value.trim()
    // sql.js 可能把 REAL 时间戳以 "1789298754698.0" 这样的字符串返回
    if (/^\d+(\.\d+)?$/.test(trimmed)) return Math.round(Number(trimmed))
    const parsed = Date.parse(trimmed)
    if (Number.isFinite(parsed)) return parsed
  }
  return null
}

function isoTimestamp(value) {
  const ms = toEpochMs(value)
  return ms ? new Date(ms).toISOString() : nowISO()
}

function normalizeDrawingCanvas(row) {
  if (!row) return row
  try {
    row.graphJSON = JSON.parse(row.graphJSON || '{"cells":[]}')
  } catch (_e) {
    row.graphJSON = { cells: [] }
  }
  row.createdAt = toEpochMs(row.createdAt) || Date.now()
  row.updatedAt = toEpochMs(row.updatedAt) || Date.now()
  return row
}

export function getDrawingState() {
  const canvases = queryAll(
    'SELECT * FROM drawing_canvases ORDER BY updatedAt DESC'
  ).map(normalizeDrawingCanvas)
  const categories = queryAll('SELECT * FROM drawing_categories ORDER BY createdAt ASC')
  const stateRow = queryOne('SELECT selectedCanvasId FROM drawing_state WHERE id = 1')
  return {
    canvases,
    categories,
    selectedCanvasId: stateRow?.selectedCanvasId || null
  }
}

export function getDrawingCanvas(canvasId) {
  return normalizeDrawingCanvas(queryOne('SELECT * FROM drawing_canvases WHERE id = ?', [canvasId]))
}

export function saveDrawingCanvas(canvas) {
  const graphStr = JSON.stringify(canvas?.graphJSON || { cells: [] })
  const previewSvg = typeof canvas?.previewSvg === 'string' ? canvas.previewSvg : ''
  const createdAt = isoTimestamp(canvas?.createdAt)
  const updatedAt = isoTimestamp(canvas?.updatedAt)
  const existing = queryOne('SELECT id FROM drawing_canvases WHERE id = ?', [canvas?.id])
  if (existing) {
    db.run(
      'UPDATE drawing_canvases SET title = ?, titleKey = ?, kind = ?, categoryId = ?, graphJSON = ?, previewSvg = ?, updatedAt = ? WHERE id = ?',
      [canvas.title || '', canvas.titleKey || '', canvas.kind || 'blank', canvas.categoryId || null, graphStr, previewSvg, updatedAt, canvas.id]
    )
  } else {
    db.run(
      'INSERT INTO drawing_canvases (id, title, titleKey, kind, categoryId, graphJSON, previewSvg, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [canvas.id, canvas.title || '', canvas.titleKey || '', canvas.kind || 'blank', canvas.categoryId || null, graphStr, previewSvg, createdAt, updatedAt]
    )
  }
  saveDb()
  return normalizeDrawingCanvas(queryOne('SELECT * FROM drawing_canvases WHERE id = ?', [canvas.id]))
}

export function deleteDrawingCanvas(canvasId) {
  db.run('DELETE FROM drawing_canvases WHERE id = ?', [canvasId])
  const stateRow = queryOne('SELECT selectedCanvasId FROM drawing_state WHERE id = 1')
  if (stateRow && stateRow.selectedCanvasId === canvasId) {
    db.run('UPDATE drawing_state SET selectedCanvasId = NULL WHERE id = 1')
  }
  saveDb()
  return db.getRowsModified() > 0
}

export function saveDrawingCategory(category) {
  db.run(
    'INSERT OR REPLACE INTO drawing_categories (id, name, createdAt) VALUES (?, ?, ?)',
    [category.id, category.name || '', category.createdAt || nowISO()]
  )
  saveDb()
  return queryOne('SELECT * FROM drawing_categories WHERE id = ?', [category.id])
}

export function deleteDrawingCategory(categoryId) {
  db.run('DELETE FROM drawing_categories WHERE id = ?', [categoryId])
  db.run('UPDATE drawing_canvases SET categoryId = NULL WHERE categoryId = ?', [categoryId])
  saveDb()
  return db.getRowsModified() > 0
}

export function saveDrawingSelectedCanvas(canvasId) {
  db.run(
    'INSERT INTO drawing_state (id, selectedCanvasId) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET selectedCanvasId = excluded.selectedCanvasId',
    [canvasId || null]
  )
  saveDb()
}

export function getScheduleEvents() {
  return queryAll(
    'SELECT * FROM schedule_events ORDER BY start ASC, startTime ASC'
  ).map(normalizeEvent)
}

export function getScheduleEventsByDateRange(start, end) {
  return queryAll(
    'SELECT * FROM schedule_events WHERE start <= ? AND end >= ? ORDER BY start ASC, startTime ASC',
    [end, start]
  ).map(normalizeEvent)
}

export function getScheduleEvent(eventId) {
  return normalizeEvent(queryOne(
    'SELECT * FROM schedule_events WHERE id = ?',
    [eventId]
  ))
}

export function createScheduleEvent(args) {
  const now = nowISO()
  const id = generateId()
  const priority = args.priority || 'important'
  db.run(
    'INSERT INTO schedule_events (id, title, start, end, startTime, endTime, allDay, description, color, reminder, completed, priority, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [
      id, args.title || '', args.startDate || '', args.endDate || '',
      args.startTime || '', args.endTime || '', args.allDay ? 1 : 0,
      args.description || '', args.color || '#60a5fa', args.reminder ? 1 : 0,
      args.completed ? 1 : 0, priority, now, now
    ]
  )
  saveDb()
  return {
    id,
    title: args.title || '',
    start: args.startDate || '',
    end: args.endDate || '',
    startTime: args.startTime || '',
    endTime: args.endTime || '',
    allDay: args.allDay || false,
    description: args.description || '',
    color: args.color || '#60a5fa',
    reminder: args.reminder || false,
    completed: args.completed || false,
    priority,
    createdAt: now,
    updatedAt: now
  }
}

export function updateScheduleEvent(eventId, args) {
  const existing = queryOne('SELECT * FROM schedule_events WHERE id = ?', [eventId])
  if (!existing) return null

  const fields = []
  const values = []

  if (args.title !== undefined) { fields.push('title = ?'); values.push(args.title) }
  if (args.startDate !== undefined) { fields.push('start = ?'); values.push(args.startDate) }
  if (args.endDate !== undefined) { fields.push('end = ?'); values.push(args.endDate) }
  if (args.startTime !== undefined) { fields.push('startTime = ?'); values.push(args.startTime) }
  if (args.endTime !== undefined) { fields.push('endTime = ?'); values.push(args.endTime) }
  if (args.allDay !== undefined) { fields.push('allDay = ?'); values.push(args.allDay ? 1 : 0) }
  if (args.description !== undefined) { fields.push('description = ?'); values.push(args.description) }
  if (args.color !== undefined) { fields.push('color = ?'); values.push(args.color) }
  if (args.reminder !== undefined) { fields.push('reminder = ?'); values.push(args.reminder ? 1 : 0) }
  if (args.completed !== undefined) { fields.push('completed = ?'); values.push(args.completed ? 1 : 0) }
  if (args.priority !== undefined) { fields.push('priority = ?'); values.push(args.priority) }

  if (fields.length > 0) {
    fields.push('updatedAt = ?')
    values.push(nowISO())
    values.push(eventId)
    db.run(
      `UPDATE schedule_events SET ${fields.join(', ')} WHERE id = ?`,
      values
    )
    saveDb()
  }

  return normalizeEvent(queryOne('SELECT * FROM schedule_events WHERE id = ?', [eventId]))
}

export function deleteScheduleEvent(eventId) {
  db.run('DELETE FROM schedule_events WHERE id = ?', [eventId])
  saveDb()
}

// ========== Automation tasks ==========

export function createAutomationTask(args) {
  const now = nowISO()
  const id = generateId()
  db.run(
    `INSERT INTO automation_tasks
      (id, name, instruction, modelId, triggerType, triggerConfig, cronExpression, nextRunAt, enabled, lastRunAt, createdAt, updatedAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      args.name || '',
      args.instruction || '',
      args.modelId || '',
      args.triggerType || 'daily',
      JSON.stringify(args.triggerConfig || {}),
      args.cronExpression || null,
      args.nextRunAt || null,
      args.enabled === false ? 0 : 1,
      null,
      now,
      now
    ]
  )
  saveDb()
  return normalizeAutomationTask(queryOne('SELECT * FROM automation_tasks WHERE id = ?', [id]))
}

export function getAutomationTasks() {
  return queryAll('SELECT * FROM automation_tasks ORDER BY createdAt DESC').map(normalizeAutomationTask)
}

export function getAutomationTask(taskId) {
  return normalizeAutomationTask(queryOne('SELECT * FROM automation_tasks WHERE id = ?', [taskId]))
}

export function updateAutomationTask(taskId, args) {
  const fields = []
  const values = []
  const valuesByField = {
    name: args.name,
    instruction: args.instruction,
    modelId: args.modelId,
    triggerType: args.triggerType,
    cronExpression: args.cronExpression,
    nextRunAt: args.nextRunAt,
    lastRunAt: args.lastRunAt
  }
  for (const [field, value] of Object.entries(valuesByField)) {
    if (value !== undefined) {
      fields.push(`${field} = ?`)
      values.push(value)
    }
  }
  if (args.triggerConfig !== undefined) {
    fields.push('triggerConfig = ?')
    values.push(JSON.stringify(args.triggerConfig || {}))
  }
  if (args.enabled !== undefined) {
    fields.push('enabled = ?')
    values.push(args.enabled ? 1 : 0)
  }
  if (fields.length === 0) return getAutomationTask(taskId)
  fields.push('updatedAt = ?')
  values.push(nowISO(), taskId)
  db.run(`UPDATE automation_tasks SET ${fields.join(', ')} WHERE id = ?`, values)
  saveDb()
  return getAutomationTask(taskId)
}

export function deleteAutomationTask(taskId) {
  db.run('DELETE FROM automation_tasks WHERE id = ?', [taskId])
  saveDb()
}

export function deleteAutomationRun(runId) {
  const run = queryOne('SELECT sessionId FROM automation_runs WHERE id = ?', [runId])
  if (!run) return false

  db.run('DELETE FROM automation_runs WHERE id = ?', [runId])
  if (run.sessionId) {
    db.run('DELETE FROM messages WHERE sessionId = ?', [run.sessionId])
    db.run('DELETE FROM sessions WHERE id = ?', [run.sessionId])
  }
  saveDb()
  return true
}

export function createAutomationRun({ taskId, taskName = '', sessionId = null, trigger = 'schedule' }) {
  const id = generateId()
  const startedAt = nowISO()
  db.run(
    'INSERT INTO automation_runs (id, taskId, taskName, sessionId, trigger, status, startedAt) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [id, taskId, taskName, sessionId, trigger, 'running', startedAt]
  )
  saveDb()
  return queryOne('SELECT * FROM automation_runs WHERE id = ?', [id])
}

export function completeAutomationRun(runId, { status, output = '', error = '' }) {
  const existing = queryOne('SELECT * FROM automation_runs WHERE id = ?', [runId])
  if (!existing) return null
  const completedAt = nowISO()
  const durationMs = Math.max(0, new Date(completedAt).getTime() - new Date(existing.startedAt).getTime())
  db.run(
    'UPDATE automation_runs SET status = ?, completedAt = ?, durationMs = ?, output = ?, error = ? WHERE id = ?',
    [status, completedAt, durationMs, output, error, runId]
  )
  saveDb()
  return queryOne('SELECT * FROM automation_runs WHERE id = ?', [runId])
}

export function recoverInterruptedAutomationRuns() {
  const completedAt = nowISO()
  db.run(
    `UPDATE automation_runs
     SET status = 'failed', completedAt = ?, durationMs = MAX(0, CAST((julianday(?) - julianday(startedAt)) * 86400000 AS INTEGER)),
         error = '应用在任务完成前退出，执行已中断。'
     WHERE status = 'running'`,
    [completedAt, completedAt]
  )
  const recovered = db.getRowsModified()
  if (recovered > 0) saveDb()
  return recovered
}

export function getAutomationRuns(filters = {}) {
  const { status, taskId, startDate, endDate, limit = 200 } = filters
  const clauses = []
  const values = []
  if (status && status !== 'all') { clauses.push('status = ?'); values.push(status) }
  if (taskId && taskId !== 'all') { clauses.push('taskId = ?'); values.push(taskId) }
  if (startDate) { clauses.push('startedAt >= ?'); values.push(new Date(`${startDate}T00:00:00`).toISOString()) }
  if (endDate) { clauses.push('startedAt <= ?'); values.push(new Date(`${endDate}T23:59:59.999`).toISOString()) }
  values.push(Math.min(Math.max(Number(limit) || 200, 1), 500))
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''
  return queryAll(
    `SELECT runs.*, COALESCE(runs.taskName, tasks.name) AS taskName FROM automation_runs runs
     LEFT JOIN automation_tasks tasks ON tasks.id = runs.taskId
     ${where} ORDER BY startedAt DESC LIMIT ?`,
    values
  )
}

export function createNotebook(name, description) {
  const now = nowISO()
  const id = generateId()
  db.run(
    'INSERT INTO notebooks (id, name, description, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?)',
    [id, name || '新建笔记本', description || '', now, now]
  )
  saveDb()
  const notebook = {
    id,
    name: name || '新建笔记本',
    description: description || '',
    createdAt: now,
    updatedAt: now
  }
  return notebook
}

export function getNotebooks() {
  const notebooks = queryAll('SELECT * FROM notebooks ORDER BY updatedAt DESC')
  return notebooks
}

export function getNotebook(notebookId) {
  return queryOne('SELECT * FROM notebooks WHERE id = ?', [notebookId])
}

export function updateNotebook(notebookId, name, description) {
  const now = nowISO()
  db.run(
    'UPDATE notebooks SET name = ?, description = ?, updatedAt = ? WHERE id = ?',
    [name || '', description || '', now, notebookId]
  )
  const modified = db.getRowsModified()
  saveDb()
  if (modified > 0) {
    return queryOne('SELECT * FROM notebooks WHERE id = ?', [notebookId])
  }
  return null
}

export function deleteNotebook(notebookId) {
  db.run('DELETE FROM notebooks WHERE id = ?', [notebookId])
  db.run('UPDATE notes SET notebookId = NULL WHERE notebookId = ?', [notebookId])
  saveDb()
  return db.getRowsModified() > 0
}

// ========== RAG: file_status 表操作 ==========

// 插入或更新文件索引状态（不存在则插入，存在则更新）
export function upsertFileStatus(kbType, filePath, lastModified, indexStatus = 'pending') {
  db.run(
    `INSERT INTO file_status (kb_type, file_path, last_modified, index_status, last_indexed_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(kb_type, file_path) DO UPDATE SET
       last_modified = excluded.last_modified,
       index_status = excluded.index_status`,
    [kbType, filePath, lastModified, indexStatus, indexStatus === 'success' ? nowISO() : null]
  )
  saveDb()
}

// 获取单个文件的索引状态
export function getFileStatus(kbType, filePath) {
  return queryOne(
    'SELECT * FROM file_status WHERE kb_type = ? AND file_path = ?',
    [kbType, filePath]
  )
}

// 获取某个知识库下所有文件状态
export function getFileStatusByKbType(kbType) {
  return queryAll(
    'SELECT * FROM file_status WHERE kb_type = ?',
    [kbType]
  )
}

// 获取某个知识库下指定状态的文件
export function getFileStatusByStatus(kbType, status) {
  return queryAll(
    'SELECT * FROM file_status WHERE kb_type = ? AND index_status = ?',
    [kbType, status]
  )
}

// 更新文件索引状态
export function updateFileStatus(kbType, filePath, indexStatus) {
  const lastIndexedAt = indexStatus === 'success' ? nowISO() : null
  db.run(
    'UPDATE file_status SET index_status = ?, last_indexed_at = ? WHERE kb_type = ? AND file_path = ?',
    [indexStatus, lastIndexedAt, kbType, filePath]
  )
  saveDb()
}

// 删除文件索引状态记录
export function deleteFileStatus(kbType, filePath) {
  db.run(
    'DELETE FROM file_status WHERE kb_type = ? AND file_path = ?',
    [kbType, filePath]
  )
  saveDb()
}

// 删除某个知识库下所有文件状态记录
export function deleteFileStatusByKbType(kbType) {
  db.run('DELETE FROM file_status WHERE kb_type = ?', [kbType])
  saveDb()
}

// 设置某个文件的子块（向量）数量，用于在单个 Zvec collection 中按 kb_type 统计向量数
export function setFileChunkCount(kbType, filePath, chunkCount) {
  db.run(
    'UPDATE file_status SET chunk_count = ? WHERE kb_type = ? AND file_path = ?',
    [chunkCount || 0, kbType, filePath]
  )
  saveDb()
}

// 获取某个知识库类型的向量总数（SUM chunk_count）
// Zvec collection.stats.docCount 只能返回所有知识库合计数，无法按 kb_type 分组，
// 故通过 file_status.chunk_count 累加得到每个知识库的向量数。
export function getVectorCount(kbType) {
  const row = queryOne(
    'SELECT COALESCE(SUM(chunk_count), 0) AS total FROM file_status WHERE kb_type = ?',
    [kbType]
  )
  return row ? (row.total || 0) : 0
}

// ========== RAG: parent_docs 表操作 ==========

// 插入父块文档
export function insertParentDoc(args) {
  db.run(
    `INSERT OR REPLACE INTO parent_docs
     (uuid, doc_id, content, source_path, file_type, file_size, file_created_at, file_modified_at, extra_metadata)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      args.uuid,
      args.docId,
      args.content,
      args.sourcePath,
      args.fileType || null,
      args.fileSize || null,
      args.fileCreatedAt || null,
      args.fileModifiedAt || null,
      args.extraMetadata ? JSON.stringify(args.extraMetadata) : null
    ]
  )
  saveDb()
}

// 批量插入父块文档
export function insertParentDocsBatch(docs) {
  db.exec('BEGIN TRANSACTION')
  try {
    for (const args of docs) {
      db.run(
        `INSERT OR REPLACE INTO parent_docs
         (uuid, doc_id, content, source_path, file_type, file_size, file_created_at, file_modified_at, extra_metadata)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          args.uuid,
          args.docId,
          args.content,
          args.sourcePath,
          args.fileType || null,
          args.fileSize || null,
          args.fileCreatedAt || null,
          args.fileModifiedAt || null,
          args.extraMetadata ? JSON.stringify(args.extraMetadata) : null
        ]
      )
    }
    db.exec('COMMIT')
  } catch (e) {
    db.exec('ROLLBACK')
    throw e
  }
  saveDb()
}

// 获取单个父块文档
export function getParentDoc(uuid) {
  const row = queryOne('SELECT * FROM parent_docs WHERE uuid = ?', [uuid])
  if (row && row.extra_metadata) {
    try {
      row.extra_metadata = JSON.parse(row.extra_metadata)
    } catch (_e) {}
  }
  return row
}

// 获取多个父块文档
export function getParentDocs(uuids) {
  if (!uuids || uuids.length === 0) return []
  const placeholders = uuids.map(() => '?').join(',')
  const rows = queryAll(
    `SELECT * FROM parent_docs WHERE uuid IN (${placeholders})`,
    uuids
  )
  return rows.map(row => {
    if (row.extra_metadata) {
      try {
        row.extra_metadata = JSON.parse(row.extra_metadata)
      } catch (_e) {}
    }
    return row
  })
}

// 删除指定来源文件的所有父块
export function deleteParentDocsBySourcePath(sourcePath) {
  db.run('DELETE FROM parent_docs WHERE source_path = ?', [sourcePath])
  saveDb()
}

/** 图谱构建用：分页读取父块，不加载全文以外的向量数据 */
export function listParentDocs({ sourcePath, limit = 500, offset = 0 } = {}) {
  const clauses = []
  const params = []
  if (sourcePath) { clauses.push('source_path = ?'); params.push(String(sourcePath)) }
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''
  params.push(Math.max(1, Math.min(limit, 1000)), Math.max(0, offset))
  return queryAll(`SELECT * FROM parent_docs ${where} ORDER BY source_path ASC LIMIT ? OFFSET ?`, params)
}

// 删除某个知识库类型下所有父块（通过 source_path 前缀匹配）
export function deleteParentDocsByKbType(kbType, kbRootPath) {
  db.run(
    'DELETE FROM parent_docs WHERE source_path LIKE ?',
    [`${kbRootPath}%`]
  )
  saveDb()
}

// ========== 智能问数：数据源 / 元数据 / 口径 / 示例 / 审计 CRUD ==========

// 元数据版本号：任何影响检索索引的写入都会递增，service 据此判断内存索引缓存是否失效
let dataqueryMetaVersion = 0
function bumpDataqueryMetaVersion() { dataqueryMetaVersion += 1 }

export function getDataqueryMetaVersion() {
  return dataqueryMetaVersion
}

function parseJsonArrayField(value) {
  const parsed = parseJsonField(value)
  return Array.isArray(parsed) ? parsed : []
}

function parseJsonObjectField(value) {
  const parsed = parseJsonField(value)
  return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
}

/** 供批量 IN 查询分块，SQLite 默认最多绑定 999 个参数 */
function chunkArray(list, size = 400) {
  const chunks = []
  for (let i = 0; i < list.length; i += size) chunks.push(list.slice(i, i + size))
  return chunks
}

function placeholders(count) {
  return new Array(count).fill('?').join(', ')
}

// 对外映射：绝不带出 passwordEnc，只给 hasPassword
function mapDataqueryDatasource(row) {
  if (!row) return row
  const { passwordEnc, schemaWhitelist, options, ...rest } = row
  return {
    ...rest,
    schemaWhitelist: parseJsonArrayField(schemaWhitelist),
    options: parseJsonObjectField(options),
    hasPassword: !!passwordEnc,
    enabled: !!row.enabled
  }
}

function mapDataqueryTable(row) {
  if (!row) return row
  return {
    ...row,
    primaryKey: parseJsonArrayField(row.primaryKey),
    foreignKeys: Array.isArray(parseJsonField(row.foreignKeys)) ? parseJsonField(row.foreignKeys) : [],
    synonyms: parseJsonArrayField(row.synonyms),
    tags: parseJsonArrayField(row.tags),
    ignored: !!row.ignored,
    aiSuggestion: row.aiSuggestion ? parseJsonField(row.aiSuggestion) : null
  }
}

function mapDataqueryColumn(row) {
  if (!row) return row
  return {
    ...row,
    nullable: !!row.nullable,
    isPrimaryKey: !!row.isPrimaryKey,
    sensitive: !!row.sensitive,
    synonyms: parseJsonArrayField(row.synonyms),
    enumValues: parseJsonArrayField(row.enumValues)
  }
}

/** 通用的 UPDATE 拼装：只更新 patch 里出现的字段，布尔 / JSON 字段按约定转换 */
function updateRowById(table, id, patch, { booleanFields = [], jsonFields = [], touchUpdatedAt = true } = {}) {
  const sets = []
  const params = []
  for (const [field, raw] of Object.entries(patch || {})) {
    let value = raw
    if (booleanFields.includes(field)) value = raw ? 1 : 0
    else if (jsonFields.includes(field)) value = JSON.stringify(raw ?? null)
    else if (value === undefined) value = null
    sets.push(`${field} = ?`)
    params.push(value)
  }
  if (!sets.length) return
  if (touchUpdatedAt) {
    sets.push('updatedAt = ?')
    params.push(nowISO())
  }
  params.push(id)
  db.run(`UPDATE ${table} SET ${sets.join(', ')} WHERE id = ?`, params)
}

// ---------- 数据源 ----------

export function listDataqueryDatasources() {
  return queryAll('SELECT * FROM dataquery_datasources ORDER BY createdAt ASC').map(mapDataqueryDatasource)
}

export function getDataqueryDatasource(id) {
  return mapDataqueryDatasource(queryOne('SELECT * FROM dataquery_datasources WHERE id = ?', [id]))
}

/** 仅主进程内部使用：返回加密后的密码字段，不经过 mapDataqueryDatasource 脱敏 */
export function getDataqueryDatasourceCredential(id) {
  return queryOne('SELECT passwordEnc FROM dataquery_datasources WHERE id = ?', [id])
}

export function createDataqueryDatasource(record = {}) {
  const id = record.id || generateId()
  const now = nowISO()
  db.run(
    `INSERT INTO dataquery_datasources
      (id, name, driverId, host, port, database, username, passwordEnc, schemaWhitelist, options, enabled, createdAt, updatedAt)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      record.name,
      record.driverId,
      record.host || '',
      Number.isFinite(Number(record.port)) && record.port !== null && record.port !== '' ? Number(record.port) : null,
      record.database || '',
      record.username || '',
      record.passwordEnc || '',
      JSON.stringify(Array.isArray(record.schemaWhitelist) ? record.schemaWhitelist : []),
      JSON.stringify(record.options && typeof record.options === 'object' ? record.options : {}),
      record.enabled === false ? 0 : 1,
      now,
      now
    ]
  )
  saveDb()
  bumpDataqueryMetaVersion()
  return getDataqueryDatasource(id)
}

export function updateDataqueryDatasource(id, patch = {}) {
  const fields = [
    'name', 'driverId', 'host', 'port', 'database', 'username', 'passwordEnc', 'schemaWhitelist', 'options', 'enabled',
    'tableCount', 'columnCount', 'scanStatus', 'lastScanAt', 'lastScanError', 'testStatus', 'testedAt'
  ]
  const allowed = {}
  for (const field of fields) {
    if (!(field in patch)) continue
    allowed[field] = field === 'port' && (patch[field] === '' || patch[field] === undefined) ? null : patch[field]
  }
  if (!Object.keys(allowed).length) return getDataqueryDatasource(id)
  updateRowById('dataquery_datasources', id, allowed, { booleanFields: ['enabled'], jsonFields: ['schemaWhitelist', 'options'] })
  saveDb()
  bumpDataqueryMetaVersion()
  return getDataqueryDatasource(id)
}

export function deleteDataqueryDatasource(id) {
  db.run('DELETE FROM dataquery_columns WHERE datasourceId = ?', [id])
  db.run('DELETE FROM dataquery_tables WHERE datasourceId = ?', [id])
  db.run('DELETE FROM dataquery_terms WHERE datasourceId = ?', [id])
  db.run('DELETE FROM dataquery_examples WHERE datasourceId = ?', [id])
  db.run('DELETE FROM dataquery_query_logs WHERE datasourceId = ?', [id])
  db.run('DELETE FROM dataquery_datasources WHERE id = ?', [id])
  saveDb()
  bumpDataqueryMetaVersion()
  return { success: true, id }
}

// ---------- 表 / 列元数据 ----------

/** 分页列表（不含列），供管理界面浏览 */
export function listDataqueryTables({ datasourceId, search = '', ignored = null, limit = 200, offset = 0 } = {}) {
  const where = []
  const params = []
  if (datasourceId) {
    where.push('datasourceId = ?')
    params.push(datasourceId)
  }
  if (ignored === true) where.push('ignored = 1')
  if (ignored === false) where.push('ignored = 0')
  if (search) {
    where.push('(tableName LIKE ? OR businessName LIKE ? OR description LIKE ? OR comment LIKE ?)')
    const like = `%${String(search).trim()}%`
    params.push(like, like, like, like)
  }
  const clause = where.length ? `WHERE ${where.join(' AND ')}` : ''
  const total = queryOne(`SELECT COUNT(*) AS c FROM dataquery_tables ${clause}`, params)?.c || 0
  const tables = queryAll(
    `SELECT * FROM dataquery_tables ${clause} ORDER BY schemaName ASC, tableName ASC LIMIT ? OFFSET ?`,
    [...params, Math.max(1, Number(limit) || 200), Math.max(0, Number(offset) || 0)]
  ).map(mapDataqueryTable)
  return { total, tables }
}

/** 单表详情（含全部列） */
export function getDataqueryTable(tableId) {
  const table = mapDataqueryTable(queryOne('SELECT * FROM dataquery_tables WHERE id = ?', [tableId]))
  if (!table) return null
  const columns = queryAll('SELECT * FROM dataquery_columns WHERE tableId = ? ORDER BY position ASC', [tableId]).map(mapDataqueryColumn)
  return { table, columns }
}

/** 按“数据源 + 表名”定位（大小写不敏感）。不给 schema 时返回所有同名表，供调用方消歧 */
export function listDataqueryTablesByName(datasourceId, schemaName, tableName) {
  const params = [datasourceId, String(tableName || '')]
  const schemaClause = schemaName ? ' AND schemaName = ? COLLATE NOCASE' : ''
  if (schemaName) params.push(String(schemaName))
  const rows = queryAll(
    `SELECT id FROM dataquery_tables WHERE datasourceId = ? AND tableName = ? COLLATE NOCASE${schemaClause} ORDER BY schemaName ASC`,
    params
  )
  return rows.map(row => getDataqueryTable(row.id)).filter(Boolean)
}

export function findDataqueryTable(datasourceId, schemaName, tableName) {
  const matches = listDataqueryTablesByName(datasourceId, schemaName, tableName)
  return matches.length === 1 ? matches[0] : null
}

/** 表白名单来源：某数据源已扫描到的表（不带列，数据量可能很大）。默认不含被忽略的表 */
export function listDataqueryTableKeys(datasourceId, { includeIgnored = false } = {}) {
  return queryAll(
    `SELECT schemaName, tableName FROM dataquery_tables WHERE datasourceId = ?${includeIgnored ? '' : ' AND ignored = 0'}`,
    [datasourceId]
  ).map(row => ({ schema: row.schemaName, name: row.tableName }))
}

/**
 * 供检索索引 / 合并规划使用的全量元数据：表 + 全部列。
 * @param {string[]} [datasourceIds] 为空表示全部数据源
 * @param {{includeIgnored?: boolean}} [options] 默认不含 ignored 的表（检索用）；合并规划需要包含
 */
export function listDataquerySchemaForIndex(datasourceIds = [], { includeIgnored = false } = {}) {
  const ids = datasourceIds.filter(Boolean)
  const ignoredClause = includeIgnored ? '' : 'AND ignored = 0'
  const tables = ids.length
    ? queryAll(`SELECT * FROM dataquery_tables WHERE 1 = 1 ${ignoredClause} AND datasourceId IN (${placeholders(ids.length)})`, ids)
    : queryAll(`SELECT * FROM dataquery_tables WHERE 1 = 1 ${ignoredClause}`)
  const mapped = tables.map(mapDataqueryTable)
  if (!mapped.length) return []
  const byId = new Map(mapped.map(table => [table.id, table]))
  for (const table of mapped) table.columns = []
  for (const chunk of chunkArray([...byId.keys()])) {
    const rows = queryAll(
      `SELECT * FROM dataquery_columns WHERE tableId IN (${placeholders(chunk.length)}) ORDER BY position ASC`,
      chunk
    )
    for (const row of rows) {
      const table = byId.get(row.tableId)
      if (table) table.columns.push(mapDataqueryColumn(row))
    }
  }
  return mapped
}

/**
 * 把一次扫描结果整体写入：删除消失的表、逐表 upsert、按最新结构重建列并回填人工标注，
 * 最后刷新数据源的统计信息。整体只调用一次 saveDb（批量写操作，避免中途落盘拖慢扫描）。
 *
 * @param {Object} args
 * @param {string} args.datasourceId
 * @param {Array} args.tables planMetadataMerge().upsert（每项带 manual / columnManual）
 * @param {string[]} args.removeIds planMetadataMerge().remove
 */
export function replaceDataquerySchema({ datasourceId, tables = [], removeIds = [] } = {}) {
  if (!datasourceId) throw new Error('缺少数据源 ID')
  const now = nowISO()

  for (const chunk of chunkArray(removeIds)) {
    db.run(`DELETE FROM dataquery_columns WHERE tableId IN (${placeholders(chunk.length)})`, chunk)
    db.run(`DELETE FROM dataquery_tables WHERE datasourceId = ? AND id IN (${placeholders(chunk.length)})`, [datasourceId, ...chunk])
  }

  // 仅内容字段；scannedAt / createdAt / updatedAt 由各语句按需追加
  const tableValues = table => {
    const manual = table.manual || {}
    return [
      table.schemaName || '', table.tableName, table.kind === 'view' ? 'view' : 'table', table.comment || '',
      Number.isSafeInteger(table.rowCount) ? table.rowCount : null,
      JSON.stringify(table.primaryKey || []), JSON.stringify(table.foreignKeys || []),
      table.columnCount || 0, table.fingerprint || '',
      manual.businessName ?? '', manual.description ?? '',
      JSON.stringify(Array.isArray(manual.synonyms) ? manual.synonyms : []),
      JSON.stringify(Array.isArray(manual.tags) ? manual.tags : []),
      manual.ignored ? 1 : 0
    ]
  }
  const columnValues = (column, manual) => [
    column.id, column.tableId, datasourceId, column.columnName, column.dataType || '',
    column.nullable ? 1 : 0, column.defaultValue ?? null, column.comment || '', column.position || 0,
    column.isPrimaryKey ? 1 : 0, column.primaryKeyPosition || 0, column.inferredRole || '',
    manual.businessName ?? '', manual.description ?? '',
    JSON.stringify(Array.isArray(manual.synonyms) ? manual.synonyms : []),
    JSON.stringify(Array.isArray(manual.enumValues) ? manual.enumValues : []),
    manual.role ?? '', manual.sensitive ? 1 : 0
  ]

  for (const table of tables) {
    const exists = queryOne('SELECT id FROM dataquery_tables WHERE id = ?', [table.id])
    if (exists) {
      // 13 个内容字段 + scannedAt + updatedAt，共 15 个占位符
      db.run(
        `UPDATE dataquery_tables SET schemaName=?, tableName=?, kind=?, comment=?, rowCount=?, primaryKey=?, foreignKeys=?,
           columnCount=?, fingerprint=?, businessName=?, description=?, synonyms=?, tags=?, ignored=?, scannedAt=?, updatedAt=?
         WHERE id = ?`,
        [...tableValues(table), now, now, table.id]
      )
    } else {
      db.run(
        `INSERT INTO dataquery_tables
          (id, datasourceId, schemaName, tableName, kind, comment, rowCount, primaryKey, foreignKeys, columnCount, fingerprint,
           businessName, description, synonyms, tags, ignored, scannedAt, createdAt, updatedAt)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [table.id, datasourceId, ...tableValues(table), now, now, now]
      )
    }
    db.run('DELETE FROM dataquery_columns WHERE tableId = ?', [table.id])
    const columnManual = table.columnManual || {}
    // sensitive 没有人工标注时沿用扫描时的推断
    const columns = (table.columns || []).map(column => {
      const manual = { sensitive: !!column.sensitive, ...(columnManual[column.id] || {}) }
      return columnValues(column, manual)
    })
    for (const values of columns) {
      db.run(
        `INSERT INTO dataquery_columns
          (id, tableId, datasourceId, columnName, dataType, nullable, defaultValue, comment, position, isPrimaryKey, primaryKeyPosition,
           inferredRole, businessName, description, synonyms, enumValues, role, sensitive)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        values
      )
    }
  }

  const stats = queryOne(
    'SELECT COUNT(*) AS t, COALESCE(SUM(columnCount), 0) AS c FROM dataquery_tables WHERE datasourceId = ?',
    [datasourceId]
  )
  db.run(
    'UPDATE dataquery_datasources SET tableCount=?, columnCount=?, scanStatus=?, lastScanAt=?, lastScanError=NULL, updatedAt=? WHERE id=?',
    [stats?.t || 0, stats?.c || 0, 'ok', now, now, datasourceId]
  )
  saveDb()
  bumpDataqueryMetaVersion()
  return { tableCount: stats?.t || 0, columnCount: stats?.c || 0 }
}

/** 人工标注表级信息（业务名 / 说明 / 同义词 / 标签 / 是否忽略）或保存 AI 建议 */
export function updateDataqueryTable(tableId, patch = {}) {
  const allowed = {}
  for (const field of ['businessName', 'description', 'synonyms', 'tags', 'ignored', 'aiSuggestion']) {
    if (field in patch) allowed[field] = patch[field]
  }
  if ('aiSuggestion' in allowed) allowed.aiSuggestion = allowed.aiSuggestion ? JSON.stringify(allowed.aiSuggestion) : null
  updateRowById('dataquery_tables', tableId, allowed, { booleanFields: ['ignored'], jsonFields: ['synonyms', 'tags'] })
  saveDb()
  bumpDataqueryMetaVersion()
  return getDataqueryTable(tableId)
}

/** 人工标注列级信息；role 为空表示沿用推断角色 */
export function updateDataqueryColumn(columnId, patch = {}) {
  const allowed = {}
  for (const field of ['businessName', 'description', 'synonyms', 'enumValues', 'role', 'sensitive']) {
    if (field in patch) allowed[field] = patch[field]
  }
  // dataquery_columns 没有 updatedAt 列：列的修改时间以所属表的为准
  updateRowById('dataquery_columns', columnId, allowed, { booleanFields: ['sensitive'], jsonFields: ['synonyms', 'enumValues'], touchUpdatedAt: false })
  saveDb()
  bumpDataqueryMetaVersion()
  const row = queryOne('SELECT tableId FROM dataquery_columns WHERE id = ?', [columnId])
  return row ? getDataqueryTable(row.tableId) : null
}

// ---------- 指标口径 / 业务术语 / 值映射 ----------

function termValues(term) {
  return [
    term.datasourceId || '', term.kind || 'term', term.name,
    JSON.stringify(Array.isArray(term.aliases) ? term.aliases : []),
    term.definition || '', term.unit || '',
    JSON.stringify(Array.isArray(term.tables) ? term.tables : []),
    term.notes || '', term.enabled === false ? 0 : 1
  ]
}

function mapDataqueryTerm(row) {
  if (!row) return row
  return {
    ...row,
    aliases: parseJsonArrayField(row.aliases),
    tables: parseJsonArrayField(row.tables),
    enabled: !!row.enabled
  }
}

function mapDataqueryExample(row) {
  if (!row) return row
  return { ...row, tables: parseJsonArrayField(row.tables), verified: !!row.verified }
}

/** 不指定数据源时返回全局条目；指定时同时带上全局条目 */
export function listDataqueryTerms({ datasourceId, kind, enabledOnly = false } = {}) {
  const where = []
  const params = []
  if (datasourceId) {
    where.push('(datasourceId = ? OR datasourceId = \'\')')
    params.push(datasourceId)
  }
  if (kind) {
    where.push('kind = ?')
    params.push(kind)
  }
  if (enabledOnly) where.push('enabled = 1')
  const clause = where.length ? `WHERE ${where.join(' AND ')}` : ''
  return queryAll(`SELECT * FROM dataquery_terms ${clause} ORDER BY kind ASC, name ASC`, params).map(mapDataqueryTerm)
}

export function saveDataqueryTerm(term = {}) {
  if (!term.name) throw new Error('口径 / 术语名称不能为空')
  const now = nowISO()
  const id = term.id || generateId()
  if (term.id && queryOne('SELECT id FROM dataquery_terms WHERE id = ?', [term.id])) {
    db.run(
      'UPDATE dataquery_terms SET datasourceId=?, kind=?, name=?, aliases=?, definition=?, unit=?, tables=?, notes=?, enabled=?, updatedAt=? WHERE id=?',
      [...termValues(term), now, id]
    )
  } else {
    db.run(
      `INSERT INTO dataquery_terms (id, datasourceId, kind, name, aliases, definition, unit, tables, notes, enabled, createdAt, updatedAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, ...termValues(term), now, now]
    )
  }
  saveDb()
  bumpDataqueryMetaVersion()
  return mapDataqueryTerm(queryOne('SELECT * FROM dataquery_terms WHERE id = ?', [id]))
}

export function deleteDataqueryTerm(id) {
  db.run('DELETE FROM dataquery_terms WHERE id = ?', [id])
  saveDb()
  bumpDataqueryMetaVersion()
  return { success: true, id }
}

// ---------- 已验证 SQL 示例 ----------

export function listDataqueryExamples({ datasourceId, verified = null, limit = 200 } = {}) {
  const where = []
  const params = []
  if (datasourceId) {
    where.push('datasourceId = ?')
    params.push(datasourceId)
  }
  if (verified === true) where.push('verified = 1')
  if (verified === false) where.push('verified = 0')
  const clause = where.length ? `WHERE ${where.join(' AND ')}` : ''
  return queryAll(
    `SELECT * FROM dataquery_examples ${clause} ORDER BY createdAt DESC LIMIT ?`,
    [...params, Math.max(1, Number(limit) || 200)]
  ).map(mapDataqueryExample)
}

export function saveDataqueryExample(example = {}) {
  if (!example.sql) throw new Error('示例 SQL 不能为空')
  if (!example.question) throw new Error('示例问题不能为空')
  const now = nowISO()
  const values = [
    example.datasourceId || '', example.question, example.sql, example.sqlHash || '',
    JSON.stringify(Array.isArray(example.tables) ? example.tables : []),
    example.verified === false ? 0 : 1, example.source || 'manual', example.threadId || null, example.note || ''
  ]
  const id = example.id || generateId()
  if (example.id && queryOne('SELECT id FROM dataquery_examples WHERE id = ?', [example.id])) {
    db.run(
      'UPDATE dataquery_examples SET datasourceId=?, question=?, sql=?, sqlHash=?, tables=?, verified=?, source=?, threadId=?, note=?, updatedAt=? WHERE id=?',
      [...values, now, id]
    )
  } else {
    db.run(
      `INSERT INTO dataquery_examples (id, datasourceId, question, sql, sqlHash, tables, verified, source, threadId, note, createdAt, updatedAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, ...values, now, now]
    )
  }
  saveDb()
  bumpDataqueryMetaVersion()
  return mapDataqueryExample(queryOne('SELECT * FROM dataquery_examples WHERE id = ?', [id]))
}

export function deleteDataqueryExample(id) {
  db.run('DELETE FROM dataquery_examples WHERE id = ?', [id])
  saveDb()
  bumpDataqueryMetaVersion()
  return { success: true, id }
}

export function findDataqueryExampleByHash(datasourceId, sqlHash) {
  if (!sqlHash) return null
  const row = queryOne('SELECT * FROM dataquery_examples WHERE datasourceId = ? AND sqlHash = ?', [datasourceId, sqlHash])
  return row ? mapDataqueryExample(row) : null
}

// ---------- 查询审计 ----------

export function createDataqueryQueryLog(record = {}) {
  const id = record.id || generateId()
  db.run(
    `INSERT INTO dataquery_query_logs
      (id, datasourceId, threadId, requestId, sql, sqlHash, tables, status, error, rowCount, truncated, durationMs, approval, source, context, createdAt)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id, record.datasourceId || '', record.threadId || null, record.requestId || null, record.sql || '',
      record.sqlHash || '', JSON.stringify(Array.isArray(record.tables) ? record.tables : []),
      record.status || '', record.error ? String(record.error).slice(0, 500) : null,
      Number.isSafeInteger(record.rowCount) ? record.rowCount : null, record.truncated ? 1 : 0,
      Number.isSafeInteger(record.durationMs) ? record.durationMs : null, record.approval ? 1 : 0,
      record.source || 'agent', JSON.stringify(record.context && typeof record.context === 'object' ? record.context : {}), nowISO()
    ]
  )
  saveDb()
  return id
}

export function listDataqueryQueryLogs({ datasourceId, status, limit = 100 } = {}) {
  const where = []
  const params = []
  if (datasourceId) {
    where.push('datasourceId = ?')
    params.push(datasourceId)
  }
  if (status) {
    where.push('status = ?')
    params.push(status)
  }
  const clause = where.length ? `WHERE ${where.join(' AND ')}` : ''
  // 时间戳只到毫秒，同一毫秒内的多条记录靠 rowid 保持写入顺序
  return queryAll(
    `SELECT * FROM dataquery_query_logs ${clause} ORDER BY createdAt DESC, rowid DESC LIMIT ?`,
    [...params, Math.max(1, Number(limit) || 100)]
  ).map(row => {
    let context = {}
    try {
      const parsed = JSON.parse(row.context || '{}')
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) context = parsed
    } catch (_e) { /* 旧记录或损坏内容按空上下文处理 */ }
    return { ...row, tables: parseJsonArrayField(row.tables), truncated: !!row.truncated, approval: !!row.approval, context }
  })
}

/** 最近成功且尚未被采纳为示例的 Agent 查询，供“回流”为已验证示例 */
export function listDataqueryAdoptableQueries({ datasourceId, limit = 50 } = {}) {
  const rows = listDataqueryQueryLogs({ datasourceId, status: 'success', limit: Math.max(1, limit) * 3 })
  const seenHashes = new Set()
  const result = []
  for (const row of rows) {
    if (row.source !== 'agent') continue
    if (seenHashes.has(`${row.datasourceId}:${row.sqlHash}`)) continue
    seenHashes.add(`${row.datasourceId}:${row.sqlHash}`)
    if (findDataqueryExampleByHash(row.datasourceId, row.sqlHash)) continue
    result.push(row)
    if (result.length >= limit) break
  }
  return result
}

// ---------- 本地知识图谱 ----------

function mapKgNode(row) {
  if (!row) return row
  return { ...row, attrs: parseJsonObjectField(row.attrs), enabled: !!row.enabled }
}

function mapKgEdge(row) {
  if (!row) return row
  return { ...row, attrs: parseJsonObjectField(row.attrs), weight: Number(row.weight) || 0 }
}

function mapKgEvidence(row) {
  if (!row) return row
  return { ...row, metadata: parseJsonObjectField(row.metadata) }
}

function mapKgFact(row) {
  if (!row) return row
  return { ...row, attrs: parseJsonObjectField(row.attrs), confidence: Number(row.confidence) || 0 }
}

function existingKgCreatedAt(table, id, source, sourceId) {
  const row = queryOne(`SELECT createdAt FROM ${table} WHERE id = ? OR (source = ? AND sourceId = ?)`, [id, source, sourceId])
  return row ? row.createdAt : nowISO()
}

/** 写入/更新图谱节点；createdAt 在重建时保持稳定 */
export function upsertKgNode(node = {}) {
  if (!node.id || !node.kind || !node.label || !node.source || node.sourceId === undefined || node.sourceId === null) {
    throw new Error('kg node 缺少 id/kind/label/source/sourceId')
  }
  const now = nowISO()
  const createdAt = existingKgCreatedAt('kg_nodes', node.id, node.source, String(node.sourceId))
  db.run(
    `INSERT OR REPLACE INTO kg_nodes
      (id, kind, label, normalizedLabel, source, sourceId, sourcePath, datasourceId, attrs, enabled, createdAt, updatedAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      String(node.id), String(node.kind), String(node.label),
      String(node.normalizedLabel || String(node.label).toLowerCase()),
      String(node.source), String(node.sourceId), node.sourcePath || null, node.datasourceId || null,
      JSON.stringify(node.attrs || {}), node.enabled === false ? 0 : 1, createdAt, now
    ]
  )
  saveDb()
  return mapKgNode(queryOne('SELECT * FROM kg_nodes WHERE id = ?', [String(node.id)]))
}

export function getKgNode(id) {
  return mapKgNode(queryOne('SELECT * FROM kg_nodes WHERE id = ?', [String(id || '')]))
}

export function listKgNodes({ kind, source, datasourceId, search, limit = 100, offset = 0 } = {}) {
  const clauses = []
  const params = []
  if (kind) { clauses.push('kind = ?'); params.push(String(kind)) }
  if (source) { clauses.push('source = ?'); params.push(String(source)) }
  if (datasourceId) { clauses.push('datasourceId = ?'); params.push(String(datasourceId)) }
  if (search) { clauses.push('(label LIKE ? OR normalizedLabel LIKE ?)'); params.push(`%${search}%`, `%${search}%`) }
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''
  params.push(Math.max(1, Math.min(limit, 500)), Math.max(0, offset))
  return queryAll(`SELECT * FROM kg_nodes ${where} ORDER BY kind ASC, label ASC LIMIT ? OFFSET ?`, params).map(mapKgNode)
}

/** 按别名/名称解析节点：同时匹配 kg_aliases 与节点自身的归一化名称 */
export function findKgNodesByAlias(alias) {
  const key = String(alias || '').trim().toLowerCase()
  if (!key) return []
  const rows = queryAll(
    `SELECT n.* FROM kg_nodes n
      LEFT JOIN kg_aliases a ON a.nodeId = n.id
      WHERE n.normalizedLabel = ? OR a.normalizedAlias = ?
      ORDER BY (n.normalizedLabel = ?) DESC, n.kind ASC`,
    [key, key, key]
  )
  const seen = new Set()
  return rows.filter(row => {
    if (seen.has(row.id)) return false
    seen.add(row.id)
    return true
  }).map(mapKgNode)
}

/**
 * 在归一化文本中查找被提及的图谱节点（别名 / 名称包含匹配）。
 * 直接从 SQL 侧筛选，避免大图谱被前端分页上限截断。
 */
export function findKgNodesByText(normalizedText, limit = 12) {
  const text = String(normalizedText || '').trim()
  if (!text) return []
  const rows = queryAll(
    `SELECT DISTINCT n.* FROM kg_nodes n
      LEFT JOIN kg_aliases a ON a.nodeId = n.id
      WHERE (n.normalizedLabel <> '' AND instr(?, n.normalizedLabel) > 0)
         OR (a.normalizedAlias <> '' AND instr(?, a.normalizedAlias) > 0)
      ORDER BY n.kind ASC, n.label ASC
      LIMIT ?`,
    [text, text, Math.max(1, Math.min(limit, 100))]
  )
  return rows.map(mapKgNode)
}

export function upsertKgEdge(edge = {}) {
  if (!edge.fromId || !edge.toId || !edge.relation || !edge.source || edge.sourceId === undefined || edge.sourceId === null) {
    throw new Error('kg edge 缺少 fromId/toId/relation/source/sourceId')
  }
  const createdAt = existingKgCreatedAt('kg_edges', edge.id || '', edge.source, String(edge.sourceId))
  const id = String(edge.id || `${edge.fromId}|${edge.relation}|${edge.toId}`)
  db.run(
    `INSERT OR REPLACE INTO kg_edges
      (id, fromId, toId, relation, weight, source, sourceId, attrs, createdAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id, String(edge.fromId), String(edge.toId), String(edge.relation),
      Number.isFinite(edge.weight) ? edge.weight : 1,
      String(edge.source), String(edge.sourceId), JSON.stringify(edge.attrs || {}), createdAt
    ]
  )
  saveDb()
  return mapKgEdge(queryOne('SELECT * FROM kg_edges WHERE id = ?', [id]))
}

export function listKgEdges({ fromId, toId, relation, source, sourceId, limit = 200 } = {}) {
  const clauses = []
  const params = []
  if (fromId) { clauses.push('fromId = ?'); params.push(String(fromId)) }
  if (toId) { clauses.push('toId = ?'); params.push(String(toId)) }
  if (relation) { clauses.push('relation = ?'); params.push(String(relation)) }
  if (source) { clauses.push('source = ?'); params.push(String(source)) }
  if (sourceId) { clauses.push('sourceId = ?'); params.push(String(sourceId)) }
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''
  params.push(Math.max(1, Math.min(limit, 1000)))
  return queryAll(`SELECT * FROM kg_edges ${where} ORDER BY relation ASC, fromId ASC LIMIT ?`, params).map(mapKgEdge)
}

/** 只读：按关系类型批量取边，供可视化一次性构建概念—表—字段结构 */
export function listKgEdgesByRelation(relation, limit = 10000) {
  const rows = queryAll(
    'SELECT * FROM kg_edges WHERE relation = ? ORDER BY fromId ASC, toId ASC LIMIT ?',
    [String(relation || ''), Math.max(1, Math.min(limit, 20000))]
  )
  return rows.map(mapKgEdge)
}

/** 只读：按节点 ID 集合取它们之间/相邻的全部边，供图谱可视化一次加载局部子图 */
export function listKgEdgesForNodes(nodeIds = [], limit = 600) {
  const ids = [...new Set((Array.isArray(nodeIds) ? nodeIds : []).map(id => String(id)).filter(Boolean))]
  if (!ids.length) return []
  const cap = Math.max(1, Math.min(limit, 2000))
  // SQLite 变量上限通常在 999 附近，分批查询后在 JS 合并去重
  const found = new Map()
  for (let i = 0; i < ids.length; i += 400) {
    const batch = ids.slice(i, i + 400)
    const placeholders = batch.map(() => '?').join(',')
    const rows = queryAll(
      `SELECT * FROM kg_edges WHERE fromId IN (${placeholders}) OR toId IN (${placeholders})
        ORDER BY relation ASC, fromId ASC LIMIT ?`,
      [...batch, ...batch, cap]
    )
    for (const row of rows) found.set(row.id, mapKgEdge(row))
    if (found.size >= cap) break
  }
  return [...found.values()].slice(0, cap)
}

export function upsertKgEvidence(evidence = {}) {
  if (!evidence.targetType || !evidence.targetId || !evidence.source || evidence.sourceId === undefined || evidence.sourceId === null) {
    throw new Error('kg evidence 缺少 targetType/targetId/source/sourceId')
  }
  const id = String(evidence.id || `${evidence.targetType}|${evidence.targetId}|${evidence.source}|${evidence.sourceId}`)
  const createdAt = existingKgCreatedAt('kg_evidence', id, evidence.source, String(evidence.sourceId))
  db.run(
    `INSERT OR REPLACE INTO kg_evidence
      (id, targetType, targetId, evidenceType, source, sourceId, sourcePath, snippet, metadata, createdAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id, String(evidence.targetType), String(evidence.targetId), String(evidence.evidenceType || 'reference'),
      String(evidence.source), String(evidence.sourceId), evidence.sourcePath || null,
      evidence.snippet || null, JSON.stringify(evidence.metadata || {}), createdAt
    ]
  )
  saveDb()
  return mapKgEvidence(queryOne('SELECT * FROM kg_evidence WHERE id = ?', [id]))
}

export function listKgEvidence({ targetType, targetId, source, sourceId, limit = 100 } = {}) {
  const clauses = []
  const params = []
  if (targetType) { clauses.push('targetType = ?'); params.push(String(targetType)) }
  if (targetId) { clauses.push('targetId = ?'); params.push(String(targetId)) }
  if (source) { clauses.push('source = ?'); params.push(String(source)) }
  if (sourceId) { clauses.push('sourceId = ?'); params.push(String(sourceId)) }
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''
  params.push(Math.max(1, Math.min(limit, 500)))
  return queryAll(`SELECT * FROM kg_evidence ${where} ORDER BY createdAt DESC LIMIT ?`, params).map(mapKgEvidence)
}

export function upsertKgAlias(alias = {}) {
  if (!alias.nodeId || !alias.alias || !alias.source || alias.sourceId === undefined || alias.sourceId === null) {
    throw new Error('kg alias 缺少 nodeId/alias/source/sourceId')
  }
  const id = String(alias.id || `${alias.nodeId}|${String(alias.alias).toLowerCase()}|${alias.source}`)
  db.run(
    `INSERT OR REPLACE INTO kg_aliases (id, nodeId, alias, normalizedAlias, source, sourceId, createdAt)
      VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [
      id, String(alias.nodeId), String(alias.alias), String(alias.alias).trim().toLowerCase(),
      String(alias.source), String(alias.sourceId), nowISO()
    ]
  )
  saveDb()
  return queryOne('SELECT * FROM kg_aliases WHERE id = ?', [id])
}

export function listKgAliases({ nodeId, alias, limit = 200 } = {}) {
  const clauses = []
  const params = []
  if (nodeId) { clauses.push('nodeId = ?'); params.push(String(nodeId)) }
  if (alias) { clauses.push('normalizedAlias = ?'); params.push(String(alias).trim().toLowerCase()) }
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''
  params.push(Math.max(1, Math.min(limit, 500)))
  return queryAll(`SELECT * FROM kg_aliases ${where} ORDER BY alias ASC LIMIT ?`, params)
}

export function listKgFacts({ subjectId, predicate, source, objectId, activeOnly, validAt, observedBefore, limit = 200 } = {}) {
  const clauses = []
  const params = []
  if (subjectId) { clauses.push('subjectId = ?'); params.push(String(subjectId)) }
  if (predicate) { clauses.push('predicate = ?'); params.push(String(predicate)) }
  if (source) { clauses.push('source = ?'); params.push(String(source)) }
  if (objectId) { clauses.push('objectId = ?'); params.push(String(objectId)) }
  if (activeOnly) { clauses.push('validTo IS NULL AND supersededBy IS NULL') }
  if (validAt) { clauses.push('(validFrom IS NULL OR validFrom <= ?) AND (validTo IS NULL OR validTo > ?)'); params.push(String(validAt), String(validAt)) }
  if (observedBefore) { clauses.push('(observedAt IS NULL OR observedAt <= ?)'); params.push(String(observedBefore)) }
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''
  params.push(Math.max(1, Math.min(limit, 500)))
  return queryAll(`SELECT * FROM kg_facts ${where} ORDER BY createdAt DESC LIMIT ?`, params).map(mapKgFact)
}

/** 写入一条治理事实；双时态字段由调用方显式给出（世界时间 / 认知时间） */
export function upsertKgFact(fact = {}) {
  if (!fact.id || !fact.subjectId || !fact.predicate || !fact.object || !fact.source) {
    throw new Error('kg fact 缺少 id/subjectId/predicate/object/source')
  }
  const id = String(fact.id)
  const createdAt = existingKgCreatedAt('kg_facts', id, fact.source, String(fact.sourceId ?? ''))
  db.run(
    `INSERT OR REPLACE INTO kg_facts
      (id, subjectId, predicate, object, objectId, validFrom, validTo, observedAt, supersededBy,
       confidence, source, sourceId, attrs, createdAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id, String(fact.subjectId), String(fact.predicate), String(fact.object), fact.objectId || null,
      fact.validFrom || null, fact.validTo || null, fact.observedAt || null, fact.supersededBy || null,
      Number.isFinite(fact.confidence) ? fact.confidence : 1,
      String(fact.source), String(fact.sourceId ?? ''), JSON.stringify(fact.attrs || {}), createdAt
    ]
  )
  saveDb()
  return mapKgFact(queryOne('SELECT * FROM kg_facts WHERE id = ?', [id]))
}

/** 把某条事实标记为被替代：validTo 为世界时间终点，supersededBy 指向新事实 */
export function supersedeKgFact(id, { validTo, supersededBy } = {}) {
  const row = queryOne('SELECT * FROM kg_facts WHERE id = ?', [String(id || '')])
  if (!row) return null
  db.run('UPDATE kg_facts SET validTo = ?, supersededBy = ? WHERE id = ?', [
    validTo || nowISO(), supersededBy || null, String(id)
  ])
  saveDb()
  return mapKgFact(queryOne('SELECT * FROM kg_facts WHERE id = ?', [String(id)]))
}

function mapKgConflict(row) {
  if (!row) return row
  return { ...row, detection: parseJsonObjectField(row.detection), metadata: parseJsonObjectField(row.metadata) }
}

export function upsertKgConflict(conflict = {}) {
  if (!conflict.id || !conflict.subjectId || !conflict.predicate) {
    throw new Error('kg conflict 缺少 id/subjectId/predicate')
  }
  const id = String(conflict.id)
  const existing = queryOne('SELECT createdAt FROM kg_conflicts WHERE id = ?', [id])
  const now = nowISO()
  db.run(
    `INSERT OR REPLACE INTO kg_conflicts
      (id, subjectId, predicate, candidateA, candidateB, conflictType, severity, summary,
       status, detection, metadata, resolution, createdAt, updatedAt, resolvedAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id, String(conflict.subjectId), String(conflict.predicate),
      conflict.candidateA || null, conflict.candidateB || null,
      String(conflict.conflictType || 'fact'), String(conflict.severity || 'medium'),
      conflict.summary || null, String(conflict.status || 'open'),
      JSON.stringify(conflict.detection || {}), JSON.stringify(conflict.metadata || {}),
      conflict.resolution || null, existing?.createdAt || now, now, conflict.resolvedAt || null
    ]
  )
  saveDb()
  return mapKgConflict(queryOne('SELECT * FROM kg_conflicts WHERE id = ?', [id]))
}

export function listKgConflicts({ status, subjectId, predicate, limit = 200 } = {}) {
  const clauses = []
  const params = []
  if (status) { clauses.push('status = ?'); params.push(String(status)) }
  if (subjectId) { clauses.push('subjectId = ?'); params.push(String(subjectId)) }
  if (predicate) { clauses.push('predicate = ?'); params.push(String(predicate)) }
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''
  params.push(Math.max(1, Math.min(limit, 500)))
  return queryAll(`SELECT * FROM kg_conflicts ${where} ORDER BY createdAt DESC LIMIT ?`, params).map(mapKgConflict)
}

export function getKgConflict(id) {
  return mapKgConflict(queryOne('SELECT * FROM kg_conflicts WHERE id = ?', [String(id || '')]))
}

export function upsertKgReview(review = {}) {
  if (!review.id || !review.conflictId || !review.decision) {
    throw new Error('kg review 缺少 id/conflictId/decision')
  }
  const id = String(review.id)
  db.run(
    `INSERT OR REPLACE INTO kg_reviews (id, conflictId, decision, reviewer, note, createdAt)
      VALUES (?, ?, ?, ?, ?, ?)`,
    [id, String(review.conflictId), String(review.decision), String(review.reviewer || 'local-user'), review.note || null, nowISO()]
  )
  saveDb()
  return queryOne('SELECT * FROM kg_reviews WHERE id = ?', [id])
}

export function listKgReviews({ conflictId, limit = 200 } = {}) {
  const params = []
  const where = conflictId ? 'WHERE conflictId = ?' : ''
  if (conflictId) params.push(String(conflictId))
  params.push(Math.max(1, Math.min(limit, 500)))
  return queryAll(`SELECT * FROM kg_reviews ${where} ORDER BY createdAt DESC LIMIT ?`, params)
}

export function upsertKgDecision(decision = {}) {
  if (!decision.id || !decision.targetType || !decision.targetId || !decision.action) {
    throw new Error('kg decision 缺少 id/targetType/targetId/action')
  }
  const id = String(decision.id)
  db.run(
    `INSERT OR REPLACE INTO kg_decisions
      (id, targetType, targetId, action, rationale, actor, metadata, createdAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id, String(decision.targetType), String(decision.targetId), String(decision.action),
      decision.rationale || null, String(decision.actor || 'local-user'),
      JSON.stringify(decision.metadata || {}), nowISO()
    ]
  )
  saveDb()
  return queryOne('SELECT * FROM kg_decisions WHERE id = ?', [id])
}

export function listKgDecisions({ targetType, targetId, action, limit = 200 } = {}) {
  const clauses = []
  const params = []
  if (targetType) { clauses.push('targetType = ?'); params.push(String(targetType)) }
  if (targetId) { clauses.push('targetId = ?'); params.push(String(targetId)) }
  if (action) { clauses.push('action = ?'); params.push(String(action)) }
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''
  params.push(Math.max(1, Math.min(limit, 500)))
  return queryAll(`SELECT * FROM kg_decisions ${where} ORDER BY createdAt DESC LIMIT ?`, params)
    .map(row => ({ ...row, metadata: parseJsonObjectField(row.metadata) }))
}

/**
 * 按来源整体重建图谱切片。所有来源相同的数据一次事务替换，保证重建幂等。
 * 节点 ID 由调用方按 source+sourceId 稳定生成，避免别名漂移。
 */
export function replaceKgGraph(graphSource, graph = {}) {
  const source = String(graphSource || '')
  if (!source) throw new Error('replaceKgGraph 缺少 graphSource')
  const nodes = Array.isArray(graph.nodes) ? graph.nodes : []
  const edges = Array.isArray(graph.edges) ? graph.edges : []
  const evidence = Array.isArray(graph.evidence) ? graph.evidence : []
  const aliases = Array.isArray(graph.aliases) ? graph.aliases : []
  const facts = Array.isArray(graph.facts) ? graph.facts : []
  const now = nowISO()

  db.exec('BEGIN TRANSACTION')
  try {
    for (const table of ['kg_aliases', 'kg_evidence', 'kg_edges', 'kg_facts', 'kg_nodes']) {
      db.run(`DELETE FROM ${table} WHERE source = ?`, [source])
    }
    for (const node of nodes) {
      db.run(
        `INSERT OR REPLACE INTO kg_nodes
          (id, kind, label, normalizedLabel, source, sourceId, sourcePath, datasourceId, attrs, enabled, createdAt, updatedAt)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          String(node.id), String(node.kind), String(node.label),
          String(node.normalizedLabel || String(node.label).toLowerCase()),
          source, String(node.sourceId), node.sourcePath || null, node.datasourceId || null,
          JSON.stringify(node.attrs || {}), node.enabled === false ? 0 : 1, now, now
        ]
      )
    }
    for (const edge of edges) {
      db.run(
        `INSERT OR REPLACE INTO kg_edges (id, fromId, toId, relation, weight, source, sourceId, attrs, createdAt)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          String(edge.id || `${edge.fromId}|${edge.relation}|${edge.toId}`),
          String(edge.fromId), String(edge.toId), String(edge.relation),
          Number.isFinite(edge.weight) ? edge.weight : 1,
          source, String(edge.sourceId ?? ''), JSON.stringify(edge.attrs || {}), now
        ]
      )
    }
    for (const item of evidence) {
      db.run(
        `INSERT OR REPLACE INTO kg_evidence
          (id, targetType, targetId, evidenceType, source, sourceId, sourcePath, snippet, metadata, createdAt)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          String(item.id || `${item.targetType}|${item.targetId}|${item.source || ''}|${item.sourceId || ''}`),
          String(item.targetType), String(item.targetId), String(item.evidenceType || 'reference'),
          source, String(item.sourceId ?? ''), item.sourcePath || null, item.snippet || null,
          JSON.stringify(item.metadata || {}), now
        ]
      )
    }
    for (const item of aliases) {
      db.run(
        `INSERT OR REPLACE INTO kg_aliases (id, nodeId, alias, normalizedAlias, source, sourceId, createdAt)
          VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [
          String(item.id || `${item.nodeId}|${String(item.alias).toLowerCase()}|${source}`),
          String(item.nodeId), String(item.alias), String(item.alias).trim().toLowerCase(),
          source, String(item.sourceId ?? ''), now
        ]
      )
    }
    for (const item of facts) {
      db.run(
        `INSERT OR REPLACE INTO kg_facts
          (id, subjectId, predicate, object, objectId, validFrom, validTo, observedAt, supersededBy, confidence, source, sourceId, attrs, createdAt)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          String(item.id || `${item.subjectId}|${item.predicate}|${item.object}|${source}`),
          String(item.subjectId), String(item.predicate), String(item.object), item.objectId || null,
          item.validFrom || null, item.validTo || null, item.observedAt || null, item.supersededBy || null,
          Number.isFinite(item.confidence) ? item.confidence : 1,
          source, String(item.sourceId ?? ''), JSON.stringify(item.attrs || {}), now
        ]
      )
    }
    db.run(
      `INSERT OR REPLACE INTO kg_build_state (source, lastBuiltAt, nodeCount, edgeCount, status, error)
        VALUES (?, ?, ?, ?, 'ok', NULL)`,
      [source, now, nodes.length, edges.length]
    )
    db.exec('COMMIT')
  } catch (e) {
    db.exec('ROLLBACK')
    throw e
  }
  saveDb()
  return { source, nodes: nodes.length, edges: edges.length, evidence: evidence.length, aliases: aliases.length, facts: facts.length }
}

export function getKgBuildState(source) {
  return queryOne('SELECT * FROM kg_build_state WHERE source = ?', [String(source || '')])
}

export function setKgBuildState(source, patch = {}) {
  const key = String(source || '')
  const existing = getKgBuildState(key) || {}
  db.run(
    `INSERT OR REPLACE INTO kg_build_state (source, lastBuiltAt, nodeCount, edgeCount, status, error)
      VALUES (?, ?, ?, ?, ?, ?)`,
    [
      key,
      patch.lastBuiltAt ?? existing.lastBuiltAt ?? null,
      patch.nodeCount ?? existing.nodeCount ?? 0,
      patch.edgeCount ?? existing.edgeCount ?? 0,
      patch.status ?? existing.status ?? 'never',
      patch.error ?? existing.error ?? null
    ]
  )
  saveDb()
  return getKgBuildState(key)
}

export function getKgStats() {
  const count = table => (queryOne(`SELECT COUNT(*) AS c FROM ${table}`)?.c || 0)
  return {
    nodes: count('kg_nodes'),
    edges: count('kg_edges'),
    facts: count('kg_facts'),
    evidence: count('kg_evidence'),
    aliases: count('kg_aliases')
  }
}
