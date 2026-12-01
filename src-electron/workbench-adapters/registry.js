/**
 * 工作台系统适配器注册表
 * =====================
 * 每个第三方系统以一个适配器实现，统一接口：
 *   - id / name / description / matchHint：标识与说明
 *   - capabilities[]：支持的能力（login / tasks:read / report:read / report:write 等）
 *   - match(connector)：判断该连接器是否由本适配器处理
 *   - login(connector)：建立会话（可选，只读查询内部自行登录）
 *   - fetchTasks(connector)：只读同步待办/任务
 *   - fetchReports(connector, days)：只读查询报工记录
 *   - executeAction(connector, action)：执行已审批的写操作
 *
 * 新增系统 = 新写一个适配器并在 index.js 注册，工作台主流程无需改动。
 */

const adapters = new Map()

export function registerAdapter(adapter) {
  if (!adapter || !adapter.id) throw new Error('适配器缺少 id')
  adapters.set(adapter.id, adapter)
}

export function getAdapter(id) {
  return adapters.get(id) || null
}

/** 供 UI / Agent 查看当前支持哪些系统，不暴露函数实现 */
export function listAdapters() {
  return [...adapters.values()].map(a => ({
    id: a.id,
    name: a.name,
    description: a.description || '',
    capabilities: a.capabilities || [],
    matchHint: a.matchHint || ''
  }))
}

/**
 * 按连接器解析适配器：连接器显式指定 adapterId 时优先使用，否则按 match() 命中。
 * 未命中返回 null，由调用方退回 stub 行为（绝不猜测执行）。
 */
export function resolveAdapter(connector) {
  if (!connector) return null
  // 显式指定 adapterId 时只认该适配器；找不到就返回 null，不静默回退到别的系统
  if (connector.adapterId) return adapters.get(connector.adapterId) || null
  for (const adapter of adapters.values()) {
    try {
      if (typeof adapter.match === 'function' && adapter.match(connector)) return adapter
    } catch (_e) {
      // 匹配逻辑异常不影响其它适配器
    }
  }
  return null
}
