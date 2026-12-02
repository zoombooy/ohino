import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import {
  CATEGORIES, DB_TYPES, DIALECT_OPTIONS, getDbType, filterDbTypes,
  buildJdbcUrl, applyDbType, inferDbType
} from '../../src/views/dataquery/datasourceCatalog.js'

test('目录：DBX 的 9 个分类 + 通用入口，每张卡片都归属有效分类', () => {
  assert.deepEqual(CATEGORIES.map(c => c.id), [
    'relational', 'analytics', 'domestic', 'local', 'document',
    'graph', 'timeseries', 'queue', 'registry', 'generic'
  ])
  const ids = CATEGORIES.map(c => c.id)
  assert.ok(DB_TYPES.length >= 100, `类型数应达到 DBX 规模，实际 ${DB_TYPES.length}`)
  for (const type of DB_TYPES) {
    assert.ok(ids.includes(type.category), `${type.id} 分类无效: ${type.category}`)
    assert.ok(type.name && type.driverId, `${type.id} 缺字段`)
  }
})

test('目录：每个类型都有真实图标文件（来自 DBX）', () => {
  for (const type of DB_TYPES) {
    assert.ok(type.iconFile?.startsWith('/icons/database/'), `${type.id} 缺图标`)
    const file = path.join('public', type.iconFile.replace(/^\//, ''))
    assert.ok(fs.existsSync(file), `${type.id} 图标文件不存在: ${file}`)
  }
})

test('目录：原生驱动不预填 JDBC URL，JDBC 卡片必填 URL 模板与驱动类', () => {
  const native = ['mysql', 'postgres', 'clickhouse', 'sqlite', 'sqlserver', 'mariadb', 'tidb', 'doris']
  for (const id of native) {
    const type = getDbType(id)
    assert.ok(type, `${id} 应存在`)
    assert.ok(['mysql', 'postgres', 'clickhouse', 'sqlite', 'mssql'].includes(type.driverId), `${id} 应走原生驱动`)
    assert.equal(type.jdbcUrlTemplate, undefined, `${id} 不应有 JDBC URL`)
  }
  for (const id of ['gaussdb', 'dm', 'kingbase', 'opengauss', 'db2']) {
    const type = getDbType(id)
    assert.equal(type.driverId, 'jdbc')
    assert.ok(type.jdbcUrlTemplate?.includes('{host}'), `${id} 缺 URL 模板`)
    assert.ok(type.driverClass, `${id} 缺驱动类`)
  }
})

test('搜索：按分类与名称关键词过滤（含国产库）', () => {
  const domestic = filterDbTypes({ category: 'domestic' }).map(t => t.id)
  for (const id of ['gaussdb', 'opengauss', 'dm', 'kingbase', 'oceanbase', 'tidb', 'opentenbase', 'yashandb']) {
    assert.ok(domestic.includes(id), `${id} 应在国产数据库分类`)
  }
  assert.deepEqual(filterDbTypes({ query: 'GaussDB' }).map(t => t.id), ['gaussdb'])
  assert.deepEqual(filterDbTypes({ query: 'Dameng' }).map(t => t.id), ['dm'])
  assert.equal(filterDbTypes({ query: '不存在的数据库' }).length, 0)
})

test('JDBC URL 模板：填入主机端口库名，缺省端口用 DBX 默认值', () => {
  const gauss = getDbType('gaussdb')
  assert.equal(
    buildJdbcUrl(gauss, { host: '172.33.0.1', port: '', database: 'yxzhdb' }),
    `jdbc:postgresql://172.33.0.1:${gauss.defaultPort}/yxzhdb`
  )
  assert.equal(
    buildJdbcUrl(getDbType('dm'), { host: 'db', port: '5237', database: 'test' }),
    'jdbc:dm://db:5237/test'
  )
  assert.equal(buildJdbcUrl(getDbType('mysql'), { host: 'h' }), '', '原生驱动不生成 URL')
})

test('预填：选中 GaussDB 卡片带出驱动、端口、驱动类与方言', () => {
  const patched = applyDbType(getDbType('gaussdb'), { host: '', port: '', database: 'yxzhdb' })
  assert.equal(patched.driverId, 'jdbc')
  assert.equal(patched.port, getDbType('gaussdb').defaultPort)
  assert.ok(patched.host.startsWith('jdbc:postgresql://'))
  assert.equal(patched.options.jdbcDriverClass, 'org.postgresql.Driver')
  assert.equal(patched.options.dialect, 'gaussdb')
  assert.match(getDbType('gaussdb').driverHint, /openGauss JDBC/)
})

test('编辑反推：原生驱动 / JDBC URL 前缀 / 通用兜底', () => {
  assert.equal(inferDbType({ driverId: 'mysql' }).id, 'mysql')
  assert.equal(inferDbType({ driverId: 'sqlite' }).id, 'sqlite')
  assert.equal(inferDbType({ driverId: 'mssql' }).id, 'sqlserver')
  assert.equal(inferDbType({ driverId: 'jdbc', host: 'jdbc:gaussdb://h:8017/db' }).id, 'gaussdb')
  assert.equal(inferDbType({ driverId: 'jdbc', host: 'jdbc:postgresql://h:8000/muts', options: { dialect: 'gaussdb' } }).id, 'gaussdb')
  assert.equal(inferDbType({ driverId: 'jdbc', host: 'jdbc:dm://h:5236/db' }).id, 'dm')
  assert.equal(inferDbType({ driverId: 'jdbc', host: 'jdbc:oracle:thin:@h:1521:orcl' }).id, 'oracle')
  assert.equal(inferDbType({ driverId: 'jdbc', host: 'jdbc:自定义://x' }).id, 'jdbc')
})

test('非 SQL 类型标记为不支持问数', () => {
  for (const id of ['redis', 'mongodb', 'kafka', 'neo4j', 'influxdb', 'etcd']) {
    assert.equal(getDbType(id)?.supported, false, `${id} 应标记不支持`)
  }
  for (const id of ['mysql', 'gaussdb', 'dm', 'clickhouse', 'sqlite']) {
    assert.equal(getDbType(id)?.supported, true, `${id} 应支持问数`)
  }
})

test('方言下拉与后端 DIALECTS 对齐', () => {
  assert.deepEqual(DIALECT_OPTIONS.map(d => d.id), ['gaussdb', 'postgres', 'oracle', 'generic'])
})
