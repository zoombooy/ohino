/**
 * 从 DBX (github.com/t8y2/dbx, Apache-2.0) 生成的类型清单转换出 ohino 的数据源目录。
 * 输入：dbx-ref/apps/desktop/src/types/generated/connectionProfiles.ts
 * 输出：src/views/dataquery/dbCatalogData.json
 *
 * DBX 用 Rust 原生驱动，ohino 用 npm 驱动 + JDBC 通用驱动，
 * 因此这里按“协议族”把 DBX 的 type 映射到 ohino 的 driverId 与 JDBC URL 模板。
 * Protocol family mapping is hand-maintained; DBX provides labels/ports/icons/categories.
 */
import fs from 'node:fs'
import path from 'node:path'

const SRC = process.argv[2] || 'D:/aiprj/dbx-ref/apps/desktop/src/types/generated/connectionProfiles.ts'
const OUT = 'src/views/dataquery/dbCatalogData.js'
const text = fs.readFileSync(SRC, 'utf8')

function section(startMarker, endMarker) {
  const start = text.indexOf(startMarker)
  if (start < 0) throw new Error(`marker not found: ${startMarker}`)
  const end = text.indexOf(endMarker, start)
  if (end < 0) throw new Error(`end marker not found: ${endMarker}`)
  return text.slice(start, end)
}

// profiles: { key: { type, port, user, label, icon, ... } }
const profiles = {}
const profileText = section('export const CONNECTION_PROFILES = {', '} as const satisfies Record<string, ConnectionProfileDefinition>')
for (const line of profileText.split('\n')) {
  const m = line.match(/^\s{2}['"]?([\w-]+)['"]?:\s*\{([^}]*)\}/)
  if (!m) continue
  const key = m[1]
  const body = m[2]
  const get = name => {
    const p = body.match(new RegExp(`${name}:\\s*"([^"]*)"`))
    return p ? p[1] : ''
  }
  const portNum = body.match(/port:\s*(\d+)/)
  profiles[key] = {
    type: get('type'), port: portNum ? Number(portNum[1]) : 0,
    user: get('user'), label: get('label'), icon: get('icon')
  }
}

// picker options: { value, label, category }
const options = []
const pickerText = section('export const CONNECTION_PICKER_OPTIONS = [', '] as const satisfies readonly ConnectionPickerOption[]')
for (const line of pickerText.split('\n')) {
  const m = line.match(/^\s*\{\s*value:\s*"([^"]+)",\s*label:\s*"([^"]+)",\s*category:\s*"([^"]+)"\s*\}/)
  if (m) options.push({ id: m[1], label: m[2], category: m[3] })
}

// 协议族 → ohino driverId / JDBC URL 模板 / 驱动类 / 方言
// 原生驱动优先：mysql / postgres / clickhouse / sqlite / mssql；其余走 jdbc 通用驱动
const NATIVE = new Set(['mysql', 'postgres', 'clickhouse', 'sqlite', 'mssql'])
const PROTOCOL = {
  mysql:      { url: 'jdbc:mysql://{host}:{port}/{database}',    cls: 'com.mysql.cj.jdbc.Driver',           dialect: 'generic' },
  postgres:   { url: 'jdbc:postgresql://{host}:{port}/{database}', cls: 'org.postgresql.Driver',            dialect: 'postgres' },
  oracle:     { url: 'jdbc:oracle:thin:@{host}:{port}:{database}', cls: 'oracle.jdbc.OracleDriver',          dialect: 'oracle' },
  // GaussDB 走 PG 兼容协议：实测 PG 官方驱动在 SCRAM 握手失败，需导入 openGauss JDBC 6.0.6（类名仍是 org.postgresql.Driver）
  gaussdb:    { url: 'jdbc:postgresql://{host}:{port}/{database}', cls: 'org.postgresql.Driver',             dialect: 'gaussdb' },
  opengauss:  { url: 'jdbc:opengauss://{host}:{port}/{database}', cls: 'org.opengauss.Driver',              dialect: 'gaussdb' },
  dameng:     { url: 'jdbc:dm://{host}:{port}/{database}',        cls: 'dm.jdbc.driver.DmDriver',           dialect: 'generic' },
  kingbase:   { url: 'jdbc:kingbase8://{host}:{port}/{database}', cls: 'com.kingbase8.Driver',              dialect: 'postgres' },
  db2:        { url: 'jdbc:db2://{host}:{port}/{database}',       cls: 'com.ibm.db2.jcc.DB2Driver',         dialect: 'generic' },
  firebird:   { url: 'jdbc:firebirdsql://{host}:{port}/{database}', cls: 'org.firebirdsql.jdbc.FBDriver',   dialect: 'generic' },
  h2:         { url: 'jdbc:h2:tcp://{host}:{port}/{database}',    cls: 'org.h2.Driver',                     dialect: 'generic' },
  snowflake:  { url: 'jdbc:snowflake://{host}/{database}',        cls: 'net.snowflake.client.jdbc.SnowflakeDriver', dialect: 'generic' },
  trino:      { url: 'jdbc:trino://{host}:{port}/{database}',     cls: 'io.trino.jdbc.TrinoDriver',         dialect: 'generic' },
  prestosql:  { url: 'jdbc:presto://{host}:{port}/{database}',    cls: 'com.facebook.presto.jdbc.PrestoDriver', dialect: 'generic' },
  hive:       { url: 'jdbc:hive2://{host}:{port}/{database}',     cls: 'org.apache.hive.jdbc.HiveDriver',    dialect: 'generic' },
  jdbc:       { url: '', cls: '', dialect: 'generic' }
}
// DBX type -> protocol family（显式列出，避免猜错；未列出的用 type 自身或归入 jdbc）
const TYPE_FAMILY = {
  mysql: 'mysql', postgres: 'postgres', clickhouse: 'clickhouse', sqlite: 'sqlite', sqlite_worker: 'sqlite',
  rqlite: 'sqlite', turso: 'sqlite', 'cloudflare-d1': 'sqlite', mssql: 'mssql',
  sqlserver: 'mssql', 'sqlserver-legacy': 'mssql',
  mariadb: 'mysql', tidb: 'mysql', oceanbase: 'mysql', tdsql: 'mysql', polardb: 'mysql', greatsql: 'mysql',
  doris: 'mysql', selectdb: 'mysql', starrocks: 'mysql', dolt: 'mysql', custom_mysql: 'mysql',
  cloudberry: 'postgres', opentenbase: 'postgres', gbase8c: 'postgres', kwdb: 'postgres', vastbase: 'postgres',
  highgo: 'postgres', uxdb: 'postgres', sundb: 'postgres', xugu: 'postgres', oscar: 'postgres',
  cockroachdb: 'postgres', custom_postgres: 'postgres', redshift: 'postgres',
  oracle: 'oracle', 'oracle-oci': 'oracle', 'oracle-legacy': 'oracle',
  gaussdb: 'gaussdb', opengauss: 'opengauss', dameng: 'dameng', kingbase: 'kingbase',
  db2: 'db2', firebird: 'firebird', h2: 'h2', snowflake: 'snowflake', trino: 'trino',
  prestosql: 'prestosql', hive: 'hive', kyuubi: 'hive', transwarp: 'hive', argo: 'hive', jdbc: 'jdbc', jdbcx: 'jdbc'
}

// 非 SQL 类型（问数链路只用 SQL 护栏，这些列出但标记不支持）
const NON_SQL = new Set([
  'redis', 'mongodb', 'mongodb-legacy', 'dynamodb', 'elasticsearch', 'easysearch', 'solr', 'couchdb',
  'meilisearch', 'manticoresearch', 'neo4j', 'nebula', 'cassandra', 'qdrant', 'milvus', 'weaviate',
  'chromadb', 'kafka', 'mq', 'rocketmq', 'rabbitmq', 'mqtt', 'nacos', 'consul', 'etcd', 'etcd-v2',
  'zookeeper', 'influxdb', 'influxdb3', 'victoriametrics', 'iotdb', 'tdengine', 'cnosdb', 'salesforce'
])

const categoryMap = {
  sql: 'relational', analytics: 'analytics', domestic: 'domestic', lightweight: 'local',
  document: 'document', graph_ai: 'graph', timeseries: 'timeseries', mq: 'queue', registry_config: 'registry'
}

// DBX 部分 icon 名与文件名不一致，补别名
const ICON_ALIAS = {
  spark: 'spark-logo.png', kylin: 'apache_kylin.svg', ignite: 'apache_ignite.svg',
  ignite3: 'apache_ignite.svg', cache: 'iris.svg', uxdb: 'uxdb.svg',
  xugu: 'xugu.png', yashandb: 'yashandb.png', goldendb: 'goldendb.png',
  jdbc: 'jdbcx.svg'
}

const types = []
// DBX 的 picker 没有通用 JDBC 项（它叫 jdbcx 且在 profile 中），补一个通用入口卡片
const pickerOptions = [...options, { id: 'jdbc', label: 'JDBC 通用连接', category: 'generic' }]
for (const opt of pickerOptions) {
  const profile = profiles[opt.id] || {}
  const family = TYPE_FAMILY[profile.type] || TYPE_FAMILY[opt.id] || (NATIVE.has(profile.type) ? profile.type : 'jdbc')
  const proto = PROTOCOL[family] || PROTOCOL.jdbc
  // 原生 npm 驱动优先：这些类型不需要 JDBC URL，直接用 host/port/database
  const isNative = NATIVE.has(family)
  const iconFile = (() => {
    const raw = profile.icon || opt.id
    const name = ICON_ALIAS[raw] || ICON_ALIAS[opt.id] || raw
    const lower = name.toLowerCase()
    const dir = path.join('public', 'icons', 'database')
    const candidates = [name, ...(['svg', 'png', 'webp'].flatMap(ext => [`${lower}.${ext}`, `${name}.${ext}`]))]
    for (const candidate of candidates) {
      if (fs.existsSync(path.join(dir, candidate))) return `/icons/database/${candidate}`
    }
    return ''
  })()
  types.push({
    id: opt.id,
    name: opt.label,
    category: categoryMap[opt.category] || 'generic',
    driverId: isNative ? family : 'jdbc',
    defaultPort: profile.port || '',
    // 原生驱动不输出 JDBC URL，否则 applyDbType 会把 host 预填成 JDBC URL
    ...(!isNative && proto.url ? { jdbcUrlTemplate: proto.url, driverClass: proto.cls, dialect: proto.dialect } : {}),
    ...(family === 'gaussdb' || family === 'opengauss'
      ? { driverHint: '真机验证：请导入 openGauss JDBC 6.0.6 驱动 JAR，驱动类填 org.postgresql.Driver；PostgreSQL 官方驱动会在 GaussDB 的 SCRAM 认证阶段失败。' }
      : {}),
    iconFile,
    supported: !NON_SQL.has(opt.id) && !NON_SQL.has(profile.type)
  })
}

const banner = '/** 由 scripts/build-db-catalog.mjs 从 DBX (Apache-2.0) 类型定义生成，勿手工编辑。 */\n'
fs.writeFileSync(OUT, banner + 'export default ' + JSON.stringify(types, null, 2) + '\n')
console.log(`generated ${types.length} types -> ${OUT}`)
console.log('with icon:', types.filter(t => t.iconFile).length, '| supported:', types.filter(t => t.supported).length)
const noIcon = types.filter(t => !t.iconFile).map(t => t.id)
console.log('no icon:', noIcon.join(', ') || '(none)')
