/**
 * 工具可见性：按配置按需注入工具组，减少 Agent 上下文占用。
 *
 * 唯一真相仍是 tools/registry.js 的注册表；本模块只提供"当前会话该注入哪些工具"
 * 的纯函数判定，registry 与 harness manifest 都调用它，避免两处规则不一致。
 *
 * 规则：
 *   - 未分组的工具：始终可见（内置核心能力不受影响）。
 *   - 分组工具（meta.group）按各自的开关数量决定：
 *       - workbench 组：工作台没有任何连接器 → 整组隐藏（没系统可操作，注入只是浪费上下文）。
 *       - dataquery 组：没有接入任何数据源 → 整组隐藏（没库可查）。
 *       - 数量 > 0 → 整组可见（发现类工具帮助用户完成接入）。
 *   - 隐藏只影响"本次装配"，不修改注册表；配置变化后下次 invoke 自动生效（热重载）。
 */

/** 工具组 → state 里对应的开关数量字段。新增工具组只需在这里登记一行 */
const GROUP_COUNT_KEY = Object.freeze({
  workbench: 'workbenchConnectorCount',
  dataquery: 'dataqueryDatasourceCount'
})

function countOf(state, key) {
  return Number(state[key]) || 0
}

/**
 * @param {Array<{name:string, meta?:Object}>} definitions 注册表定义
 * @param {Record<string, number>} state 形如 { workbenchConnectorCount, dataqueryDatasourceCount }
 * @returns {Array} 可见定义
 */
export function filterVisibleTools(definitions = [], state = {}) {
  return definitions.filter(def => {
    const key = GROUP_COUNT_KEY[def?.meta?.group]
    if (!key) return true
    return countOf(state, key) > 0
  })
}

/** 可见性签名：任一开关数量变化时签名改变，用于触发 Harness 重建 */
export function toolVisibilitySignature(state = {}) {
  return JSON.stringify(Object.fromEntries(Object.values(GROUP_COUNT_KEY).map(key => [key, countOf(state, key)])))
}

/**
 * 从数据库读取各工具组的开关数量。调用方自行处理 db 未初始化的情况。
 * @param {Object} dbModule src-electron/db.js
 */
export function visibilityStateFrom(dbModule) {
  return {
    workbenchConnectorCount: dbModule.listWorkbenchConnectors().length,
    dataqueryDatasourceCount: dbModule.listDataqueryDatasources().length
  }
}
