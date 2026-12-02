/**
 * 智能问数驱动注册表
 * ===================
 * 每种数据库一个驱动，统一接口：
 *   - id / name / dialect：标识
 *   - verified：是否有自动化测试覆盖真实链路（未验证的驱动界面会标注“实验性”）
 *   - packageName：需要额外安装的 npm 包；null 表示无额外依赖
 *   - fields：连接配置需要的字段
 *   - supportsExplain：是否支持获取执行计划
 *   - guard：交给 sqlGuard 的方言参数（系统库、受保护对象、禁用表函数等）
 *   - limits：自动执行 / 审批执行两条通道的行数与时限上限
 *   - open(config, credential) → connection：
 *       listTables() / listColumns(table?) / query(sql, { maxRows, timeoutMs }) /
 *       explain(sql) / sampleRows({ schema, table }, limit) / close()
 *
 * 新增数据库 = 新写一个驱动文件并加入下面的内置列表，服务层无需改动。
 */

import { queryError } from './cell.js'
import sqlite from './sqlite.js'
import clickhouse from './clickhouse.js'
import mysql from './mysql.js'
import postgres from './postgres.js'
import mssql from './mssql.js'
import jdbc from './jdbc.js'

const drivers = new Map()

export function registerDriver(driver) {
  if (!driver || !driver.id || typeof driver.open !== 'function') throw new Error('数据查询驱动缺少 id 或 open()')
  drivers.set(driver.id, driver)
}

for (const driver of [sqlite, clickhouse, mysql, postgres, mssql, jdbc]) registerDriver(driver)

export function getDriver(id) {
  return drivers.get(String(id || '')) || null
}

export function requireDriver(id) {
  const driver = getDriver(id)
  if (!driver) throw queryError(`不支持的数据库类型：${id}`, 'UNKNOWN_DRIVER')
  return driver
}

/** 不含函数实现的描述，供 UI 展示下拉与提示 */
function descriptor(driver) {
  return {
    id: driver.id,
    name: driver.name,
    dialect: driver.dialect,
    verified: driver.verified === true,
    packageName: driver.packageName || null,
    fields: driver.fields || [],
    supportsExplain: driver.supportsExplain === true,
    // 行数与时限上限原样给界面，便于在表单里写清楚“最多返回多少行”
    limits: driver.limits || null
  }
}

export function listDrivers() {
  return [...drivers.values()].map(descriptor)
}

/** 带可用性判定的清单：未安装的懒加载驱动 available=false */
export async function listDriversWithAvailability() {
  const result = []
  for (const driver of drivers.values()) {
    let available = true
    try {
      available = (await driver.isAvailable?.()) !== false
    } catch (_e) {
      available = false
    }
    result.push({ ...descriptor(driver), available })
  }
  return result
}
