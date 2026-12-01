/**
 * 工具可见性：按工作台配置按需注入工具组，减少 Agent 上下文占用。
 *
 * 唯一真相仍是 tools/registry.js 的注册表；本模块只提供"当前会话该注入哪些工具"
 * 的纯函数判定，registry 与 harness manifest 都调用它，避免两处规则不一致。
 *
 * 规则：
 *   - 非 workbench 组工具：始终可见（内置核心能力不受影响）。
 *   - workbench 组工具：
 *       - 工作台没有任何连接器 → 整组隐藏（没系统可操作，注入只是浪费上下文）。
 *       - 有连接器 → 整组可见（发现类工具帮助用户完成接入）。
 *   - 隐藏只影响"本次装配"，不修改注册表；配置变化后下次 invoke 自动生效（热重载）。
 */

const WORKBENCH_GROUP = 'workbench'

/**
 * @param {Array<{name:string, meta?:Object}>} definitions 注册表定义
 * @param {{ workbenchConnectorCount: number }} state
 * @returns {Array} 可见定义
 */
export function filterVisibleTools(definitions = [], state = {}) {
  const count = Number(state.workbenchConnectorCount) || 0
  return definitions.filter(def => {
    if (def?.meta?.group !== WORKBENCH_GROUP) return true
    return count > 0
  })
}

/** 可见性签名：配置变化（连接器数量变化）时签名改变，用于触发 Harness 重建 */
export function toolVisibilitySignature(state = {}) {
  const count = Number(state.workbenchConnectorCount) || 0
  return JSON.stringify({ workbenchConnectorCount: count })
}
