/**
 * 数据源接入目录（对齐 DBX 的分类、卡片与图标）
 * ================================================
 * 类型清单与图标来自 DBX（github.com/t8y2/dbx，Apache-2.0）：
 *   - dbCatalogData.js 由 scripts/build-db-catalog.mjs 从 DBX 生成的类型定义转换而来
 *   - public/icons/database/ 是 DBX 的数据库品牌图标（保留来源说明见 NOTICE）
 *
 * ohino 用 npm 驱动 + JDBC 通用驱动，所以常见的 mysql/postgres/clickhouse/sqlite/mssql
 * 走已验证原生驱动，其余 SQL 库走 JDBC 并预填 URL/驱动类/方言；
 * 非 SQL 库（缓存/图/向量/时序/消息队列等）supported=false，列出供浏览但不支持问数。
 *
 * 纯数据 + 纯函数，不依赖 electron / DOM，便于 node:test 离线验证。
 */
import catalogData from './dbCatalogData.js'

/** 左侧分类栏（顺序对齐 DBX） */
export const CATEGORIES = [
  { id: 'relational', labelKey: 'dataquery.wizard.catRelational' },
  { id: 'analytics', labelKey: 'dataquery.wizard.catAnalytics' },
  { id: 'domestic', labelKey: 'dataquery.wizard.catDomestic' },
  { id: 'local', labelKey: 'dataquery.wizard.catLocal' },
  { id: 'document', labelKey: 'dataquery.wizard.catDocument' },
  { id: 'graph', labelKey: 'dataquery.wizard.catGraph' },
  { id: 'timeseries', labelKey: 'dataquery.wizard.catTimeseries' },
  { id: 'queue', labelKey: 'dataquery.wizard.catQueue' },
  { id: 'registry', labelKey: 'dataquery.wizard.catRegistry' },
  { id: 'generic', labelKey: 'dataquery.wizard.catGeneric' }
]

export const DB_TYPES = catalogData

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

/** 按分类与关键词过滤；关键词匹配 name / id */
export function filterDbTypes({ category = '', query = '' } = {}) {
  const q = String(query || '').trim().toLowerCase()
  return DB_TYPES.filter(item => {
    if (category && item.category !== category) return false
    if (!q) return true
    return [item.name, item.id].some(value => String(value || '').toLowerCase().includes(q))
  })
}

/** 用 {@host}/{port}/{database} 模板拼 JDBC URL；缺省端口用卡片默认值 */
export function buildJdbcUrl(type, { host = '', port = '', database = '' } = {}) {
  if (!type?.jdbcUrlTemplate) return ''
  const fallbackPort = type.defaultPort ?? ''
  return type.jdbcUrlTemplate
    .replace('{host}', String(host || '').trim())
    .replace('{port}', String(port === '' || port == null ? fallbackPort : port).trim())
    .replace('{database}', String(database || '').trim())
}

/** 选中卡片后预填表单字段 */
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
    const byDriver = DB_TYPES.filter(item => item.driverId === driverId && !item.jdbcUrlTemplate)
    // 优先取规范名（mysql/postgres/sqlserver…），跳过 Custom (MySQL) 之类别名
    return byDriver.find(item => ['mysql', 'postgres', 'mssql', 'clickhouse', 'sqlite'].includes(item.id)) || byDriver[0] || null
  }
  const prefix = String(host).toLowerCase()
  // GaussDB 与 PostgreSQL 共用 jdbc:postgresql 协议，先按方言/旧 URL 前缀区分，避免识别成通用 PostgreSQL
  if (options.dialect === 'gaussdb' || prefix.startsWith('jdbc:gaussdb:')) return getDbType('gaussdb')
  const byUrl = DB_TYPES.find(item => {
    if (!item.jdbcUrlTemplate) return false
    const match = item.jdbcUrlTemplate.match(/^jdbc:([a-z0-9]+)/i)
    return match && prefix.includes(`jdbc:${match[1].toLowerCase()}`)
  })
  if (byUrl) return byUrl
  if (options.dialect === 'gaussdb') return getDbType('gaussdb')
  return getDbType('jdbc')
}
