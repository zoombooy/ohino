/**
 * 三级隐私前置拦截
 * ================
 * 在 Agent 工具真正执行前，先按「本地 / 内网 / 外部」分级，再决定是否放行。
 *
 * 设计原则（保守默认）：
 *   1. 本地：应用内数据、沙箱文件、计算与转换 —— 直接放行。
 *   2. 内网：工作台 / 业务库 / 消息只读查询 —— 放行；写入沿用既有的
 *      requireApproval + HITL 界面审批，不重复拦截、不新增写入能力。
 *   3. 外部：HTTP 请求、网页抓取、联网安装 —— 一律要求界面确认；
 *      无人值守（定时任务）场景没有可确认的人，直接硬阻断。
 *
 * 本模块只做「分级 + 决策」，不发起任何网络请求、不写入任何外部系统。
 * 具体拦截点在 tools/registry.js 的 wrappedHandler 最前面，早于任何 handler。
 */

export const PRIVACY_POLICY_VERSION = '1.0'

export const PRIVACY_SCOPES = Object.freeze({
  LOCAL: 'local',
  INTRANET: 'intranet',
  EXTERNAL: 'external'
})

const SCOPE_VALUES = new Set(Object.values(PRIVACY_SCOPES))

export const PRIVACY_LABELS = Object.freeze({
  [PRIVACY_SCOPES.LOCAL]: '本地',
  [PRIVACY_SCOPES.INTRANET]: '内网',
  [PRIVACY_SCOPES.EXTERNAL]: '外部'
})

// 本地能力：应用内数据、Agent 沙箱、计算与文件转换
const LOCAL_TOOLS = new Set([
  'retrieve_knowledge', 'query_knowledge_graph', 'query_kg_governance',
  'search_notes', 'get_note', 'create_note', 'update_note',
  'list_drawing_canvases', 'get_drawing_canvas', 'create_drawing', 'update_drawing', 'layout_drawing',
  'list_events', 'create_event', 'update_event', 'delete_event',
  'list_automation_tasks', 'create_automation_task', 'update_automation_task', 'delete_automation_task',
  'list_agent_files', 'read_agent_file', 'write_agent_file',
  'execute_command', 'get_current_time', 'calculator',
  'json_parse', 'json_extract', 'json_format',
  'python_repl', 'markitdown_convert'
])

// 内网系统：现场业务库与工作台（只读为主，写入由既有审批链接管）
const INTRANET_TOOLS = new Set([
  'db_list_datasources', 'db_search_metadata', 'db_get_table_detail',
  'db_lookup_terms', 'db_find_examples', 'db_explain_sql', 'db_query', 'db_query_large',
  'list_workbench_systems', 'list_workbench_adapters', 'get_workbench_capabilities',
  'invoke_workbench_capability', 'get_workbench_tasks', 'query_workbench_report',
  'submit_workbench_report'
])

// 外部：会访问公网 / 外部包源，必须前置确认
const EXTERNAL_TOOLS = new Set([
  'requests_get', 'requests_post', 'requests_put', 'requests_patch', 'requests_delete',
  'fetch_webpage_text', 'pip_install'
])

const READ_VERBS = /(^|_)(list|get|search|query|read|fetch|retrieve|explain|find|lookup|calculate|parse|extract|format|check|show)(_|$)/

/** 判断主机名是否属于本机 / 私网 / 内网保留域 */
export function isPrivateHost(hostname) {
  if (!hostname) return false
  const host = String(hostname).trim().toLowerCase().replace(/^\[|\]$/g, '')
  if (host === 'localhost' || host === '::1' || host === '0.0.0.0' || host === '127.0.0.1') return true
  if (/^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) return true
  if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) return true
  if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(host)) return true
  const m172 = /^172\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(host)
  if (m172 && Number(m172[1]) >= 16 && Number(m172[1]) <= 31) return true
  if (/^169\.254\.\d{1,3}\.\d{1,3}$/.test(host)) return true
  return /\.(local|internal|lan|corp|intranet|test|example|localhost)$/.test(host)
}

/** 从参数里尽量提取 URL 对应的主机名（用于动态升级分级） */
function hostnameFromArgs(args = {}) {
  const raw = args?.url ?? args?.targetUrl ?? args?.baseUrl ?? args?.endpoint
  if (typeof raw !== 'string' || !raw.trim()) return ''
  try {
    return new URL(/^\w+:\/\//.test(raw) ? raw : `http://${raw}`).hostname
  } catch {
    return ''
  }
}

/** 推断调用是读还是写；仅用于展示与统计，不改变拦截结论 */
export function operationOf(toolName = '', args = {}) {
  const method = String(args?.method || '').toUpperCase()
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) return 'write'
  if (['GET', 'HEAD', 'OPTIONS'].includes(method)) return 'read'
  if (/(^|_)(post|put|patch|delete|create|update|write|submit|install|invoke|remove|send|export)(_|$)/.test(toolName)) return 'write'
  if (READ_VERBS.test(toolName)) return 'read'
  return 'write'
}

/** 工具名兜底推断：未登记的新工具按名字归类，未知默认本地（注册表内均为项目自带能力） */
function inferScopeByName(toolName = '') {
  if (/^(requests_|fetch_webpage|http_|web_scrape|scrape_|download_|pip_install)/.test(toolName)) return PRIVACY_SCOPES.EXTERNAL
  if (/(^db_|workbench|inbox|oa_|message|mail)/.test(toolName)) return PRIVACY_SCOPES.INTRANET
  return PRIVACY_SCOPES.LOCAL
}

/**
 * 对一次工具调用做分级
 * @param {Object} def 工具定义（含 meta.privacyScope 可显式覆盖）
 * @param {Object} args 业务参数（已剥除 riskAssessment）
 * @returns {{scope:string, operation:string, label:string, toolName:string, host:string}}
 */
export function classifyToolCall(def = {}, args = {}) {
  const toolName = String(def?.name || '')
  const declared = def?.meta?.privacyScope
  let scope = SCOPE_VALUES.has(declared)
    ? declared
    : EXTERNAL_TOOLS.has(toolName)
      ? PRIVACY_SCOPES.EXTERNAL
      : INTRANET_TOOLS.has(toolName)
        ? PRIVACY_SCOPES.INTRANET
        : LOCAL_TOOLS.has(toolName)
          ? PRIVACY_SCOPES.LOCAL
          : inferScopeByName(toolName)

  const host = hostnameFromArgs(args)
  // 私网地址不降级；但公网地址会把任何工具升级为外部级，避免绕过确认
  if (host && !isPrivateHost(host) && scope !== PRIVACY_SCOPES.EXTERNAL) {
    scope = PRIVACY_SCOPES.EXTERNAL
  }

  return {
    scope,
    operation: operationOf(toolName, args),
    label: PRIVACY_LABELS[scope],
    toolName,
    host
  }
}

/**
 * 分级决策
 * @returns {{allowed:boolean, decision:'allow'|'confirm'|'block', reason:string}}
 */
export function evaluatePrivacy({ scope, unattended = false, approvalAvailable = false } = {}) {
  if (scope === PRIVACY_SCOPES.LOCAL) {
    return { allowed: true, decision: 'allow', reason: '本地数据与计算，不涉及外部系统' }
  }
  if (scope === PRIVACY_SCOPES.INTRANET) {
    return { allowed: true, decision: 'allow', reason: '内网系统，写入沿用既有界面审批链' }
  }
  if (unattended) {
    return { allowed: false, decision: 'block', reason: '无人值守场景禁止访问外部系统（没有可确认的人）' }
  }
  if (!approvalAvailable) {
    return { allowed: false, decision: 'block', reason: '外部级工具未纳入界面确认链，拒绝自动执行' }
  }
  return { allowed: true, decision: 'confirm', reason: '外部级调用，须经界面确认后执行' }
}

/** 外部级工具必须走界面确认链（复用现有 requireApproval + HITL） */
export function requiresPrivacyApproval(def = {}) {
  return classifyToolCall(def, {}).scope === PRIVACY_SCOPES.EXTERNAL
}

/** 综合判定：工具是否需要审批（原有配置 或 隐私外部级） */
export function effectiveApproval(def = {}) {
  return !!def?.meta?.requireApproval || requiresPrivacyApproval(def)
}

/**
 * 单次调用的前置守卫，供 registry.js 在 handler 之前调用
 * @returns {Object} 分级结果 + 决策 + 是否放行
 */
export function guardToolCall(def = {}, args = {}, ctx = {}) {
  const classified = classifyToolCall(def, args)
  const unattended = !!ctx?.unattended
  const approvalAvailable = !unattended && effectiveApproval(def)
  const decision = evaluatePrivacy({ scope: classified.scope, unattended, approvalAvailable })
  return {
    ...classified,
    ...decision,
    approvalAvailable,
    unattended,
    policyVersion: PRIVACY_POLICY_VERSION
  }
}

/** 返回需要被纳入 interruptOn 的「仅因隐私外部级」工具名，便于日志与测试 */
export function buildPrivacyInterruptNames(definitions = []) {
  return definitions
    .filter(def => !def?.meta?.requireApproval && requiresPrivacyApproval(def))
    .map(def => def.name)
}

/** 策略说明，供 UI / 文档 / 测试读取 */
export function describePrivacyPolicy() {
  return {
    version: PRIVACY_POLICY_VERSION,
    scopes: [
      { id: PRIVACY_SCOPES.LOCAL, label: PRIVACY_LABELS[PRIVACY_SCOPES.LOCAL], rule: '直接放行' },
      { id: PRIVACY_SCOPES.INTRANET, label: PRIVACY_LABELS[PRIVACY_SCOPES.INTRANET], rule: '只读放行，写入沿用既有界面审批' },
      { id: PRIVACY_SCOPES.EXTERNAL, label: PRIVACY_LABELS[PRIVACY_SCOPES.EXTERNAL], rule: '必须界面确认；无人值守一律阻断' }
    ],
    externalTools: [...EXTERNAL_TOOLS],
    note: '仅覆盖 tools/registry.js 注册的 builtin / 插件工具；MCP 工具沿用其自身审批链。'
  }
}
