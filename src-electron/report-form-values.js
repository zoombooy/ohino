/**
 * 报工字段映射：把「历史已报工表单」里用户配置的业务字段值，映射到待报工卡片的 JSONStr。
 *
 * 背景：泛微新每日报工卡片的 journal 类必填字段（项目、绩效实体/团队、审核人等）
 * 在待报工列表里为空，需要参考用户最近一次已报工表单的真实取值作为模板。
 * 本模块只做纯数据映射，不含任何网络/写操作，便于单测。
 *
 * 只迁移「用户填报类」字段，绝不迁移提交后系统回填的字段（报工状态、审核时间、
 * 是否可报工、冲红标识等），否则会把目标单据污染成已报工/已审批状态。
 */

// 用户填报类字段：从历史已报工表单取值，作为新单据的填报模板
export const TEMPLATE_FIELDS = Object.freeze({
  project_id: '19944',       // 项目编号
  xmbhscj: '84942',          // 项目编号-收藏夹
  xmbh1: '178068',           // 项目编号文本框
  xmmc: '19945',             // 项目名称
  dept_unit_jx_xm: '50445',  // 成本绩效实体
  dept_id_jx_xm: '50446',    // 成本绩效团队
  app_oper: '19946',         // 审核人
  ygxz: '261692',            // 用工性质
  xm_leader: '88443',        // 项目经理
  job_task: '19950'          // 工作内容（若历史为空则不迁移）
})

// 目标卡片当前值字段：不从历史迁移，保留待报工卡片自己的值
export const KEEP_CURRENT_FIELDS = Object.freeze({
  job_date: '19943',         // 报工日期 → 用当前要报的那一天
  person_id: '19942',        // 报工人
  work_stand: '19958',       // 工时标准
  bgzt: '169272',            // 报工状态（必须为 0 未报工）
  sfkbg: '169274',           // 是否可报工（必须为 0）
  year_month: '19952',
  work_month: '28443'
})

/**
 * 从 mainFields.data.fields 里按 fieldname 提取字段对象。
 */
export function findField(fields, fieldname) {
  return Object.values(fields || {}).find((f) => f && f.fieldname === fieldname) || null
}

/**
 * 判断字段值是否可迁移（非空、非 0 占位）。
 */
export function isMigratableValue(field) {
  if (!field) return false
  const v = field.value
  if (v === '' || v === null || v === undefined) return false
  return String(v) !== '0'
}

/**
 * 构造 JSONStr 的字段项：泛微建模以 "field" + fieldid 为 key。
 * 对于带 replaceDatas 的浏览按钮字段，同时给出 value 与 replaceDatas。
 */
export function toJsonEntry(field) {
  const key = 'field' + field.fieldid
  const value = field.value
  const entry = { value }
  if (Array.isArray(field.replaceDatas) && field.replaceDatas.length) {
    entry.replaceDatas = field.replaceDatas.map((d) => ({
      id: String(d.id ?? ''),
      name: String(d.name ?? ''),
      tips: String(d.tips ?? '')
    }))
  }
  return { key, entry }
}

/**
 * 从历史表单 fields 构造待迁移的 formValues 片段。
 * @param {object} historyFields 历史已报工表单的 mainFields.data.fields
 * @param {object} overrides 覆盖值，key 为 fieldname，value 为字段值（用于工作内容/日期）
 * @returns {{formValues: object, applied: string[], skipped: string[]}}
 */
export function buildTemplateFormValues(historyFields = {}, overrides = {}) {
  const formValues = {}
  const applied = []
  const skipped = []

  for (const [fieldname, fieldid] of Object.entries(TEMPLATE_FIELDS)) {
    const histField = findField(historyFields, fieldname)
    const override = overrides[fieldname]

    if (override !== undefined && override !== null && String(override) !== '') {
      formValues['field' + fieldid] = String(override)
      applied.push(fieldname + '(override)')
      continue
    }
    if (!isMigratableValue(histField)) {
      skipped.push(fieldname)
      continue
    }
    const { key, entry } = toJsonEntry(histField)
    formValues[key] = entry
    applied.push(fieldname)
  }

  return { formValues, applied, skipped }
}

/**
 * 合并目标卡片当前值：保留报工日期/报工人/工时标准/状态等当前字段，
 * 并允许用户覆盖 job_date（要报的具体日期）与 job_task（工作内容）。
 */
export function mergeWithCurrent(templateFormValues = {}, currentFields = {}, overrides = {}) {
  const merged = { ...templateFormValues }

  for (const [fieldname, fieldid] of Object.entries(KEEP_CURRENT_FIELDS)) {
    if (fieldname === 'job_date' && overrides.job_date !== undefined) {
      merged['field' + fieldid] = String(overrides.job_date)
      continue
    }
    const cur = findField(currentFields, fieldname)
    // 目标卡片当前值字段：'0' 也是合法状态（bgzt=0 未报工 / sfkbg=0 可报工），不能过滤
    if (cur && cur.value !== '' && cur.value !== null && cur.value !== undefined) {
      const { key, entry } = toJsonEntry(cur)
      merged[key] = entry
    }
  }

  if (overrides.job_task !== undefined && overrides.job_task !== '') {
    merged['field' + TEMPLATE_FIELDS.job_task] = String(overrides.job_task)
  }

  return merged
}

/**
 * 报工状态流转字段（fieldid）：来自泛微卡片 checkCustomize 脚本第 175-220 行。
 * 直接调 doSubmit 会绕过前端脚本，导致表单字段写入但 bgzt/sfkbg 不变、
 * 单据仍留在待报工列表。这里按脚本逻辑复现状态字段设置。
 */
export const STATE_TRANSITION_FIELDS = Object.freeze({
  bgzt: '169272',        // 报工状态：2=待审批，3=审批通过
  sfkbg: '169274',       // 是否可报工：提交后=1
  sfbh: '169275',        // 是否驳回：提交后=0
  spfs: '169273',        // 审批方式
  app_date: '19948',     // 审核时间（仅自动审批时设）
  ipodz: '469073',       // 最后修改时间
  jxstxybxsfyz: '202573',// 绩效实体校验同步
  thyy: '169280',        // 退回原因：清空
  dqdlr: '1069570'       // 当前登录人：清空
})

/**
 * 复现前端 checkCustomize 的状态流转字段。
 * 关键：报工人≠审核人时 bgzt 必须为 2（待审批），绝不设 3（那等于替审核人自动通过）。
 * @param {object} formValues 已映射的 formValues
 * @param {object} ctx { personId, approverId, now }
 */
export function applyStateTransition(formValues, ctx = {}) {
  const out = { ...formValues }
  const personId = String(ctx.personId ?? '')
  const approverId = String(ctx.approverId ?? '')
  const now = ctx.now || new Date()
  const autoApprove = personId && approverId && personId === approverId

  out['field' + STATE_TRANSITION_FIELDS.ipodz] = formatDateTime(now)
  out['field' + STATE_TRANSITION_FIELDS.sfkbg] = '1'
  out['field' + STATE_TRANSITION_FIELDS.sfbh] = '0'
  out['field' + STATE_TRANSITION_FIELDS.bgzt] = autoApprove ? '3' : '2'
  out['field' + STATE_TRANSITION_FIELDS.jxstxybxsfyz] = '0'
  out['field' + STATE_TRANSITION_FIELDS.thyy] = ''
  out['field' + STATE_TRANSITION_FIELDS.dqdlr] = ''

  if (autoApprove) {
    out['field' + STATE_TRANSITION_FIELDS.spfs] = '0'
    out['field' + STATE_TRANSITION_FIELDS.app_date] = formatDate(now)
  }
  return out
}

function pad2(n) { return String(n).padStart(2, '0') }
function formatDate(d) { return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) }
function formatDateTime(d) { return formatDate(d) + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds()) }

/**
 * 把映射后的 formValues 扁平化为泛微 doSubmit 需要的 JSONStr 结构。
 *
 * 关键：泛微建模的 JSONStr 是 {"field19944":"42850"} 纯值映射，
 * 而不是 {"field19944":{value:"42850",replaceDatas:[...]}} 对象。
 * 之前静默失败（接口返回 status:1 但字段一个没写进去）即源于此。
 *
 * 规则：
 *  - 对象值优先取 .value；.value 为空但有 replaceDatas 时取首项 id；
 *  - 纯值原样转字符串；
 *  - 空值归一为空字符串（保证 key 齐全，避免漏字段）。
 * 幂等：已经是纯字符串的字段保持不变。
 */
export function flattenFormValues(formValues = {}) {
  const flat = {}
  for (const [key, v] of Object.entries(formValues)) {
    if (v !== null && typeof v === 'object') {
      const val = v.value
      if (val !== undefined && val !== null && String(val) !== '') {
        flat[key] = String(val)
      } else if (Array.isArray(v.replaceDatas) && v.replaceDatas.length) {
        flat[key] = String(v.replaceDatas[0]?.id ?? '')
      } else {
        flat[key] = ''
      }
    } else {
      flat[key] = v === undefined || v === null ? '' : String(v)
    }
  }
  return flat
}

/**
 * 校验映射结果：必填业务字段是否齐全，且目标卡片仍是未报工状态。
 */
export function validateMappedValues(formValues, currentFields = {}) {
  const problems = []
  const required = ['project_id', 'xmbhscj', 'dept_unit_jx_xm', 'dept_id_jx_xm', 'app_oper']
  for (const fieldname of required) {
    const fieldid = TEMPLATE_FIELDS[fieldname]
    const v = formValues['field' + fieldid]
    const val = v && typeof v === 'object' ? v.value : v
    if (val === undefined || val === null || val === '' || String(val) === '0') {
      problems.push(`必填字段 ${fieldname} 未映射`)
    }
  }
  const bgzt = findField(currentFields, 'bgzt')
  if (bgzt && String(bgzt.value) !== '0') {
    problems.push(`目标单据报工状态非未报工（bgzt=${bgzt.value}），拒绝提交`)
  }
  const sfkbg = findField(currentFields, 'sfkbg')
  if (sfkbg && String(sfkbg.value) !== '0') {
    problems.push(`目标单据不可报工（sfkbg=${sfkbg.value}），拒绝提交`)
  }
  return { ok: problems.length === 0, problems }
}
