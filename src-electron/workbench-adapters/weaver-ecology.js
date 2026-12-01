/**
 * 泛微 e-cology 适配器（内置第一个实现）
 * =====================================
 * 把 workbench-autopilot.js 里已现场验证的链路包成统一适配器接口：
 *   - 只读：login / syncTasks / queryPendingReports 均调真实接口
 *   - 写入：doSubmit 请求结构已固化，但建模卡片字段映射尚未接入，
 *           executeAction 明确返回 stub，绝不改动生产数据
 *
 * 匹配规则：登录地址含泛微特征（/wui/、weaver、/api/hrm/login）或连接器名称含「泛微 / e-cology」。
 */
import * as autopilot from '../workbench-autopilot.js'

export const weaverEcologyAdapter = {
  id: 'weaver-ecology',
  name: '泛微 e-cology',
  description: '泛微 OA / E9：接口直连登录、待办同步、新每日报工查询。写操作需审批，字段映射完成前不写生产数据。',
  capabilities: ['login', 'tasks:read', 'report:read', 'report:write:stub'],
  matchHint: '登录地址含 /wui/、weaver、/api/hrm/login，或名称含「泛微 / e-cology」',

  match(connector) {
    const url = String(connector?.loginUrl || '').toLowerCase()
    const name = String(connector?.name || '').toLowerCase()
    return /\/wui\/|weaver|\/api\/hrm\/login/.test(url) || /泛微|e-?cology/.test(name)
  },

  async fetchTasks(connector) {
    const session = await autopilot.login(connector.id)
    session.connectorId = connector.id
    const count = await autopilot.syncTasks(session)
    return { count }
  },

  async fetchReports(connector, days = 7) {
    return autopilot.fetchReportRecords(connector.id, days)
  },

  /**
   * 报工写入：当前仅固化请求模板，未接字段映射。
   * 审批通过后调用本方法，仍需返回 stub 结果，明确告诉用户尚未真正写入。
   */
  async executeAction(connector, action) {
    const records = action.payload?.records || []
    return {
      stub: true,
      executed: false,
      actionId: action.id,
      message: '泛微报工写入的 doSubmit 请求结构已固化，但建模卡片字段映射尚未接入；已批准但未改动生产数据。',
      records: records.length
    }
  }
}
