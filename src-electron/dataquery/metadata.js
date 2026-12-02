/**
 * 元数据归一化与增量合并
 * =======================
 * 把各驱动返回的原始元数据整理成统一结构，计算“物理指纹”，并在重新扫描时：
 *   - 指纹未变的表：整体保留（包括人工填写的业务名、说明、同义词）；
 *   - 指纹变化的表：只更新物理字段，同名列的人工标注继续保留；
 *   - 数据库里已经不存在的表：由调用方在扫描成功后删除。
 *
 * 纯函数，不依赖 db / Electron。
 */

import crypto from 'node:crypto'
import { isSensitiveColumn } from './mask.js'

const ROLE_PATTERNS = {
  id: /(^|_)(id|no|code|uuid|guid|key)($|_)/i,
  time: /(_at|_date|_time|date|time|timestamp|datetime|day|month|year|created|updated|modified|日期|时间)/i,
  // 编码不一定都是关联键：状态、类型、分类这类编码是可分组的维度
  dimension: /(status|state|type|flag|level|category|kind|class|grade|rank|source|channel|method|way|gender|sex)/i
}
const NUMERIC_TYPE = /^(tiny|small|medium|big)?int|integer|decimal|numeric|real|float|double|money|number|bit\b|u?int\d*\b/i
const TIME_TYPE = /date|time|year|timestamp/i

/** 表 ID 只由数据源 + schema + 表名决定，重新扫描后保持稳定，人工标注才能对得上 */
export function tableIdFor(datasourceId, schema, table) {
  return crypto.createHash('sha1').update(`${datasourceId}|${String(schema || '').toLowerCase()}|${String(table || '').toLowerCase()}`).digest('hex').slice(0, 24)
}

export function columnIdFor(tableId, column) {
  return crypto.createHash('sha1').update(`${tableId}|${String(column || '').toLowerCase()}`).digest('hex').slice(0, 24)
}

/** 推断字段角色：id（标识/关联）/ time（时间）/ measure（可聚合的数值）/ dimension（描述、分类） */
export function inferColumnRole(column = {}) {
  const name = String(column.name || '')
  const type = String(column.dataType || '')
  if (column.isPrimaryKey || /^.+_id$/.test(name)) return 'id'
  if (ROLE_PATTERNS.dimension.test(name) && !ROLE_PATTERNS.time.test(name)) return 'dimension'
  if (ROLE_PATTERNS.id.test(name)) return 'id'
  if (TIME_TYPE.test(type) || ROLE_PATTERNS.time.test(name)) return 'time'
  if (NUMERIC_TYPE.test(type)) return 'measure'
  return 'dimension'
}

function text(value) {
  return value === null || value === undefined ? '' : String(value)
}

/** 把一列原始信息整理成统一结构（不含人工标注字段） */
export function normalizeColumn(raw = {}, tableKey) {
  return {
    id: columnIdFor(tableKey, raw.name),
    tableId: tableKey,
    columnName: text(raw.name),
    dataType: text(raw.dataType),
    nullable: raw.nullable !== false,
    defaultValue: raw.defaultValue === null || raw.defaultValue === undefined ? null : String(raw.defaultValue),
    comment: text(raw.comment),
    position: Number(raw.position) || 0,
    isPrimaryKey: !!raw.isPrimaryKey,
    primaryKeyPosition: Number(raw.primaryKeyPosition) || 0,
    // 敏感列在取样例时整列打码；人工可以再改
    sensitive: isSensitiveColumn(raw.name),
    inferredRole: inferColumnRole(raw)
  }
}

/**
 * 把一张表的原始信息 + 列 + 外键整理成统一结构，并计算指纹。
 * 指纹只覆盖“物理结构”：列、类型、主外键、注释。人工标注不参与，
 * 所以人工补充业务名不会让下一次扫描误判为结构变化。
 */
export function normalizeTable(raw = {}, columns = [], foreignKeys = [], datasourceId = '') {
  const schema = text(raw.schema)
  const table = text(raw.name)
  const id = tableIdFor(datasourceId, schema, table)
  const normalizedColumns = columns
    .map(column => normalizeColumn(column, id))
    .sort((a, b) => a.position - b.position || a.columnName.localeCompare(b.columnName))
  const primaryKey = normalizedColumns
    .filter(column => column.isPrimaryKey)
    .sort((a, b) => a.primaryKeyPosition - b.primaryKeyPosition)
    .map(column => column.columnName)
  const normalizedForeignKeys = (foreignKeys || [])
    .filter(fk => fk && Array.isArray(fk.columns) && fk.columns.length)
    .map(fk => ({
      name: text(fk.name),
      columns: fk.columns.map(text),
      refSchema: text(fk.refSchema),
      refTable: text(fk.refTable),
      refColumns: (fk.refColumns || []).map(text)
    }))
    .sort((a, b) => `${a.refSchema}.${a.refTable}.${a.columns.join(',')}`.localeCompare(`${b.refSchema}.${b.refTable}.${b.columns.join(',')}`))

  const physical = {
    kind: raw.kind === 'view' ? 'view' : 'table',
    comment: text(raw.comment),
    columns: normalizedColumns.map(column => [
      column.columnName, column.dataType, column.nullable, column.defaultValue, column.comment,
      column.position, column.isPrimaryKey ? column.primaryKeyPosition : 0
    ]),
    foreignKeys: normalizedForeignKeys.map(fk => `${fk.columns.join(',')}=>${fk.refSchema}.${fk.refTable}(${fk.refColumns.join(',')})`)
  }
  const fingerprint = crypto.createHash('sha1').update(JSON.stringify(physical)).digest('hex')

  return {
    id,
    schemaName: schema,
    tableName: table,
    kind: physical.kind,
    comment: physical.comment,
    rowCount: Number.isSafeInteger(raw.rowCount) && raw.rowCount >= 0 ? raw.rowCount : null,
    primaryKey,
    foreignKeys: normalizedForeignKeys,
    columns: normalizedColumns,
    columnCount: normalizedColumns.length,
    fingerprint
  }
}

/** 合并时沿用的人工标注字段 */
const TABLE_MANUAL_FIELDS = ['businessName', 'description', 'synonyms', 'tags', 'ignored']
const COLUMN_MANUAL_FIELDS = ['businessName', 'description', 'synonyms', 'enumValues', 'role', 'sensitive']

function manualFields(source, fields) {
  const patch = {}
  if (!source) return patch
  for (const field of fields) {
    if (source[field] !== undefined && source[field] !== null) patch[field] = source[field]
  }
  return patch
}

/**
 * 计算一次扫描后的落库方案。
 *
 * @param {Array} existing 已存的表（含 columns）
 * @param {Array} scanned  本次扫描得到的 normalizeTable 结果
 * @returns {{ upsert: Array, remove: Array, changed: number, unchanged: number }}
 *   upsert 里的每项都带合并好的人工标注，调用方整体写入即可
 */
export function planMetadataMerge(existing = [], scanned = []) {
  const existingByKey = new Map()
  for (const table of existing) {
    existingByKey.set(`${text(table.schemaName).toLowerCase()}.${text(table.tableName).toLowerCase()}`, table)
  }
  const scannedKeys = new Set()
  const upsert = []
  let changed = 0
  let unchanged = 0

  for (const table of scanned) {
    const key = `${table.schemaName.toLowerCase()}.${table.tableName.toLowerCase()}`
    scannedKeys.add(key)
    const previous = existingByKey.get(key)
    if (!previous) {
      upsert.push({ ...table, manual: {} })
      changed += 1
      continue
    }
    const manual = manualFields(previous, TABLE_MANUAL_FIELDS)
    // 落库时列会按最新物理结构整体重建，所以无论结构是否变化，都要把列级人工标注一并带回
    const previousColumns = new Map((previous.columns || []).map(column => [column.columnName.toLowerCase(), column]))
    const columnManual = {}
    for (const column of table.columns) {
      const patch = manualFields(previousColumns.get(column.columnName.toLowerCase()), COLUMN_MANUAL_FIELDS)
      if (Object.keys(patch).length) columnManual[column.id] = patch
    }
    if (previous.fingerprint === table.fingerprint) {
      // 结构没变：人工标注原样保留，只刷新行数等统计信息
      upsert.push({ ...table, manual, columnManual })
      unchanged += 1
      continue
    }
    // 结构变了：同名列的人工标注保留，新增列从空开始
    upsert.push({ ...table, manual, columnManual })
    changed += 1
  }

  const remove = existing
    .filter(table => !scannedKeys.has(`${text(table.schemaName).toLowerCase()}.${text(table.tableName).toLowerCase()}`))
    .map(table => table.id)

  return { upsert, remove, changed, unchanged }
}
