/**
 * 数据源接入目录（DBX 式）
 * ========================
 * 把「用户看到的数据库类型卡片」与「实际使用的驱动」解耦：
 *   - 常见库走已验证的原生 npm 驱动（mysql / postgres / mssql / sqlite / clickhouse）；
 *   - 国产库与 Oracle/DB2 等走通用 JDBC 驱动 + Java 桥，URL 与驱动类按类型预填。
 *
 * 纯数据 + 纯函数，不依赖 electron / DOM，便于 node:test 离线验证。
 */

/** 左侧分类栏顺序 */
export const CATEGORIES = [
  { id: 'relational', labelKey: 'dataquery.wizard.catRelational' },
  { id: 'domestic', labelKey: 'dataquery.wizard.catDomestic' },
  { id: 'analytics', labelKey: 'dataquery.wizard.catAnalytics' },
  { id: 'local', labelKey: 'dataquery.wizard.catLocal' },
  { id: 'generic', labelKey: 'dataquery.wizard.catGeneric' }
]

/**
 * 数据库类型卡片。
 * driverId: 实际驱动；jdbcUrlTemplate: 非空表示走 JDBC 通用驱动并预填 URL；
 * defaultPort: 表单默认端口；driverClass/dialect: 写入 options 的预填值。
 */
export const DB_TYPES = [
  // ---- 关系型：原生驱动（已验证）----
  { id: 'mysql', name: 'MySQL', category: 'relational', driverId: 'mysql', defaultPort: 3306, keywords: 'mysql mariadb 关系型' },
  { id: 'postgres', name: 'PostgreSQL', category: 'relational', driverId: 'postgres', defaultPort: 5432, keywords: 'postgres postgresql pg 关系型' },
  { id: 'mssql', name: 'SQL Server', category: 'relational', driverId: 'mssql', defaultPort: 1433, keywords: 'sqlserver mssql 微软 关系型' },
  { id: 'mariadb', name: 'MariaDB', category: 'relational', driverId: 'jdbc', jdbcUrlTemplate: 'jdbc:mariadb://{host}:{port}/{database}', defaultPort: 3306, driverClass: 'org.mariadb.jdbc.Driver', dialect: 'generic', keywords: 'mariadb 关系型' },
  { id: 'oracle', name: 'Oracle', category: 'relational', driverId: 'jdbc', jdbcUrlTemplate: 'jdbc:oracle:thin:@{host}:{port}:{database}', defaultPort: 1521, driverClass: 'oracle.jdbc.OracleDriver', dialect: 'oracle', keywords: 'oracle 关系型' },
  { id: 'db2', name: 'DB2', category: 'relational', driverId: 'jdbc', jdbcUrlTemplate: 'jdbc:db2://{host}:{port}/{database}', defaultPort: 50000, driverClass: 'com.ibm.db2.jcc.DB2Driver', dialect: 'generic', keywords: 'db2 ibm 关系型' },

  // ---- 国产数据库：JDBC 通用驱动 ----
  { id: 'gaussdb', name: 'GaussDB', category: 'domestic', driverId: 'jdbc', jdbcUrlTemplate: 'jdbc:gaussdb://{host}:{port}/{database}', defaultPort: 8017, driverClass: 'org.postgresql.Driver', dialect: 'gaussdb', keywords: 'gaussdb 华为 高斯 国产' },
  { id: 'opengauss', name: 'openGauss', category: 'domestic', driverId: 'jdbc', jdbcUrlTemplate: 'jdbc:opengauss://{host}:{port}/{database}', defaultPort: 5432, driverClass: 'org.opengauss.Driver', dialect: 'gaussdb', keywords: 'opengauss open Gauss 国产' },
  { id: 'dm', name: '达梦 DM', category: 'domestic', driverId: 'jdbc', jdbcUrlTemplate: 'jdbc:dm://{host}:{port}/{database}', defaultPort: 5236, driverClass: 'dm.jdbc.driver.DmDriver', dialect: 'generic', keywords: '达梦 dm dameng 国产' },
  { id: 'kingbase', name: '人大金仓', category: 'domestic', driverId: 'jdbc', jdbcUrlTemplate: 'jdbc:kingbase8://{host}:{port}/{database}', defaultPort: 54321, driverClass: 'com.kingbase8.Driver', dialect: 'postgres', keywords: '金仓 kingbase 国产' },

  // ---- 分析型 ----
  { id: 'clickhouse', name: 'ClickHouse', category: 'analytics', driverId: 'clickhouse', urlPlaceholder: 'http://host:8123', keywords: 'clickhouse 分析 olap' },

  // ---- 本地轻量 ----
  { id: 'sqlite', name: 'SQLite', category: 'local', driverId: 'sqlite', keywords: 'sqlite 本地 文件' },

  // ---- 通用 JDBC 入口 ----
  { id: 'jdbc', name: 'JDBC 通用连接', category: 'generic', driverId: 'jdbc', jdbcUrlTemplate: '', driverClass: '', dialect: 'generic', keywords: 'jdbc 通用 自定义 其他' }
]

/** JDBC 方言下拉项（与后端 drivers/jdbc.js 的 DIALECTS 对齐） */
export const DIALECT_OPTIONS = [
  { id: 'gaussdb', name: 'GaussDB / openGauss' },
  { id: 'postgres', name: 'PostgreSQL 兼容' },
  { id: 'oracle', name: 'Oracle' },
  { id: 'generic', name: '通用（保守）' }
]

export function getDbType(id) {
  return DB_TYPES.find(item => item.id === id) || null
}

/** 按分类与关键词过滤卡片；关键词匹配 name / id / keywords */
export function filterDbTypes({ category = '', query = '' } = {}) {
  const q = String(query || '').trim().toLowerCase()
  return DB_TYPES.filter(item => {
    if (category && item.category !== category) return false
    if (!q) return true
    return [item.name, item.id, item.keywords].some(value => String(value || '').toLowerCase().includes(q))
  })
}

/** 用 {@host}/{port}/{database} 模板拼 JDBC URL；缺字段时保留占位符供用户补全 */
export function buildJdbcUrl(type, { host = '', port = '', database = '' } = {}) {
  if (!type?.jdbcUrlTemplate) return ''
  const fallbackPort = type.defaultPort ?? ''
  return type.jdbcUrlTemplate
    .replace('{host}', String(host || '').trim())
    .replace('{port}', String(port === '' || port == null ? fallbackPort : port).trim())
    .replace('{database}', String(database || '').trim())
}

/**
 * 选中卡片后预填表单字段。
 * 返回 { driverId, port, host, options:{ jdbcDriverClass, dialect } }，由调用方合并进 form。
 */
export function applyDbType(type, current = {}) {
  if (!type) return {}
  const options = {}
  let host = current.host || ''
  if (type.jdbcUrlTemplate) {
    host = buildJdbcUrl(type, current)
    options.jdbcDriverClass = type.driverClass || ''
    options.dialect = type.dialect || 'generic'
  }
  return {
    driverId: type.driverId,
    port: type.defaultPort ?? current.port ?? '',
    host,
    options
  }
}

/** 编辑时从已有数据源反推卡片类型；匹配不到返回通用 jdbc 卡片 */
export function inferDbType(datasource = {}) {
  const { driverId, host = '', options = {} } = datasource
  if (driverId && driverId !== 'jdbc') {
    return DB_TYPES.find(item => item.driverId === driverId && !item.jdbcUrlTemplate) || null
  }
  const prefix = String(host).toLowerCase()
  const byUrl = DB_TYPES.find(item => {
    if (!item.jdbcUrlTemplate) return false
    // 从模板提取 jdbc:<scheme>，兼容 :// 与 oracle 的 :thin:@ 两种写法
    const match = item.jdbcUrlTemplate.match(/^jdbc:([a-z0-9]+)/i)
    return match && prefix.includes(`jdbc:${match[1].toLowerCase()}`)
  })
  if (byUrl) return byUrl
  if (options.dialect === 'gaussdb') return getDbType('gaussdb')
  return getDbType('jdbc')
}
