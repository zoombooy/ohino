import test from 'node:test'
import assert from 'node:assert/strict'
import {
  CATEGORIES, DB_TYPES, DIALECT_OPTIONS, getDbType, filterDbTypes,
  buildJdbcUrl, applyDbType, inferDbType
} from '../../src/views/dataquery/datasourceCatalog.js'

test('目录：分类齐全且每张卡片都归属有效分类', () => {
  const ids = CATEGORIES.map(c => c.id)
  assert.deepEqual(ids, ['relational', 'domestic', 'analytics', 'local', 'generic'])
  for (const type of DB_TYPES) {
    assert.ok(ids.includes(type.category), `${type.id} 分类无效: ${type.category}`)
    assert.ok(type.name && type.driverId, `${type.id} 缺字段`)
  }
})

test('目录：原生驱动卡片不预填 JDBC URL，JDBC 卡片必填模板', () => {
  for (const type of DB_TYPES) {
    if (['mysql', 'postgres', 'mssql', 'sqlite', 'clickhouse'].includes(type.id)) {
      assert.equal(type.jdbcUrlTemplate, undefined, `${type.id} 应走原生驱动`)
    } else if (type.id === 'jdbc') {
      assert.equal(type.jdbcUrlTemplate, '', '通用入口留空模板，由用户填任意 URL')
    } else {
      assert.ok(typeof type.jdbcUrlTemplate === 'string', `${type.id} 缺 JDBC URL 模板`)
      assert.ok(type.jdbcUrlTemplate.includes('{host}'), `${type.id} 模板缺 host`)
    }
  }
})

test('搜索：按分类与中文关键词过滤', () => {
  const domestic = filterDbTypes({ category: 'domestic' })
  assert.deepEqual(domestic.map(t => t.id), ['gaussdb', 'opengauss', 'dm', 'kingbase'])
  assert.deepEqual(filterDbTypes({ query: '高斯' }).map(t => t.id), ['gaussdb'])
  assert.deepEqual(filterDbTypes({ query: '达梦' }).map(t => t.id), ['dm'])
  assert.equal(filterDbTypes({ query: '不存在的数据库' }).length, 0)
})

test('JDBC URL 模板：填入主机端口库名，缺省端口用默认值', () => {
  const gauss = getDbType('gaussdb')
  assert.equal(
    buildJdbcUrl(gauss, { host: '172.33.0.1', port: '', database: 'yxzhdb' }),
    'jdbc:gaussdb://172.33.0.1:8017/yxzhdb'
  )
  assert.equal(
    buildJdbcUrl(getDbType('dm'), { host: 'db', port: '5237', database: 'test' }),
    'jdbc:dm://db:5237/test'
  )
  assert.equal(buildJdbcUrl(getDbType('mysql'), { host: 'h' }), '', '原生驱动不生成 URL')
})

test('预填：选中卡片后带出驱动、端口、驱动类与方言', () => {
  const patched = applyDbType(getDbType('gaussdb'), { host: '', port: '', database: 'yxzhdb' })
  assert.equal(patched.driverId, 'jdbc')
  assert.equal(patched.port, 8017)
  assert.equal(patched.host, 'jdbc:gaussdb://:8017/yxzhdb')
  assert.equal(patched.options.jdbcDriverClass, 'org.postgresql.Driver')
  assert.equal(patched.options.dialect, 'gaussdb')
})

test('编辑反推：原生驱动/JDBC URL 前缀/通用兜底', () => {
  assert.equal(inferDbType({ driverId: 'mysql' }).id, 'mysql')
  assert.equal(inferDbType({ driverId: 'sqlite' }).id, 'sqlite')
  assert.equal(inferDbType({ driverId: 'jdbc', host: 'jdbc:gaussdb://h:8017/db' }).id, 'gaussdb')
  assert.equal(inferDbType({ driverId: 'jdbc', host: 'jdbc:dm://h:5236/db' }).id, 'dm')
  assert.equal(inferDbType({ driverId: 'jdbc', host: 'jdbc:oracle:thin:@h:1521:orcl' }).id, 'oracle')
  assert.equal(inferDbType({ driverId: 'jdbc', host: 'jdbc:kingbase8://h:54321/db' }).id, 'kingbase')
  assert.equal(inferDbType({ driverId: 'jdbc', host: 'jdbc:自定义://x' }).id, 'jdbc')
})

test('方言下拉与后端 DIALECTS 对齐', () => {
  assert.deepEqual(DIALECT_OPTIONS.map(d => d.id), ['gaussdb', 'postgres', 'oracle', 'generic'])
})
