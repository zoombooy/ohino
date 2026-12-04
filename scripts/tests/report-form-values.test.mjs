import test from 'node:test'
import assert from 'node:assert/strict'

const {
  TEMPLATE_FIELDS,
  findField,
  isMigratableValue,
  toJsonEntry,
  buildTemplateFormValues,
  mergeWithCurrent,
  flattenFormValues,
  applyStateTransition,
  STATE_TRANSITION_FIELDS,
  validateMappedValues
} = await import('../../src-electron/report-form-values.js')

const ALL_FIELD_IDS = {
  ...TEMPLATE_FIELDS,
  job_date: '19943', person_id: '19942', work_stand: '19958',
  bgzt: '169272', sfkbg: '169274', year_month: '19952', work_month: '28443'
}

function fieldsFrom(map) {
  return Object.entries(map).map(([fieldname, v]) => ({
    fieldid: ALL_FIELD_IDS[fieldname] || v.fieldid || '999',
    fieldname,
    value: v.value,
    replaceDatas: v.replaceDatas
  }))
}

test('字段查找与可迁移判断', () => {
  const fields = {
    a: { fieldid: '19944', fieldname: 'project_id', value: '42850' },
    b: { fieldid: '50445', fieldname: 'dept_unit_jx_xm', value: '0' },
    c: { fieldid: '19950', fieldname: 'job_task', value: '' }
  }
  assert.equal(findField(fields, 'project_id').value, '42850')
  assert.equal(findField(fields, 'not_exist'), null)
  assert.equal(isMigratableValue(findField(fields, 'project_id')), true)
  assert.equal(isMigratableValue(findField(fields, 'dept_unit_jx_xm')), false)
  assert.equal(isMigratableValue(findField(fields, 'job_task')), false)
})

test('toJsonEntry 以 field+fieldid 为 key 并携带 replaceDatas', () => {
  const entry = toJsonEntry({
    fieldid: '19946', fieldname: 'app_oper', value: '1400',
    replaceDatas: [{ id: 1400, name: '黄凯', tips: '' }]
  })
  assert.equal(entry.key, 'field19946')
  assert.equal(entry.entry.value, '1400')
  assert.deepEqual(entry.entry.replaceDatas, [{ id: '1400', name: '黄凯', tips: '' }])
})

test('从历史表单构造模板 formValues', () => {
  const hist = fieldsFrom({
    project_id: { value: '42850', replaceDatas: [{ id: '42850', name: 'K260148' }] },
    xmbhscj: { value: '94452' },
    dept_unit_jx_xm: { value: '-43' },
    dept_id_jx_xm: { value: '-58545' },
    app_oper: { value: '1400' }
  })
  const { formValues, applied, skipped } = buildTemplateFormValues(hist)
  assert.equal(formValues.field19944.value, '42850')
  assert.equal(formValues.field19944.replaceDatas[0].name, 'K260148')
  assert.equal(formValues.field84942.value, '94452')
  assert.equal(formValues.field50445.value, '-43')
  assert.equal(formValues.field50446.value, '-58545')
  assert.equal(formValues.field19946.value, '1400')
  assert.ok(applied.includes('project_id'))
  assert.ok(skipped.includes('job_task'))
})

test('override 覆盖工作内容与报工日期', () => {
  const hist = fieldsFrom({
    project_id: { value: '42850' }, xmbhscj: { value: '94452' },
    dept_unit_jx_xm: { value: '-43' }, dept_id_jx_xm: { value: '-58545' },
    app_oper: { value: '1400' }
  })
  const current = {
    a: { fieldid: '19943', fieldname: 'job_date', value: '2026-12-11' },
    b: { fieldid: '169272', fieldname: 'bgzt', value: '0' },
    c: { fieldid: '169274', fieldname: 'sfkbg', value: '0' }
  }
  const { formValues } = buildTemplateFormValues(hist, { job_task: '完成营销管理平台开发' })
  const merged = mergeWithCurrent(formValues, current, { job_date: '2026-12-03' })
  assert.equal(merged.field19950, '完成营销管理平台开发')
  assert.equal(merged.field19943, '2026-12-03')
  assert.equal(merged.field169272.value, '0')
  assert.equal(merged.field169274.value, '0')
})

test('flattenFormValues 把对象结构扁平化为纯值（泛微 doSubmit 格式）', () => {
  const flat = flattenFormValues({
    field19944: { value: '42850', replaceDatas: [{ id: '42850', name: 'K260148' }] },
    field19946: { value: '1400', replaceDatas: [{ id: '1400', name: '黄凯' }] },
    field19943: '2026-12-03',
    field169272: { value: '0' },
    fieldEmpty: { value: '', replaceDatas: [{ id: '999', name: 'X' }] }
  })
  assert.equal(flat.field19944, '42850')
  assert.equal(flat.field19946, '1400')
  assert.equal(flat.field19943, '2026-12-03')
  assert.equal(flat.field169272, '0')
  // value 为空但有 replaceDatas 时取首项 id
  assert.equal(flat.fieldEmpty, '999')
  // 不应遗留任何对象值
  assert.ok(Object.values(flat).every((v) => typeof v === 'string'))
  // 幂等：再扁平一次不变
  assert.deepEqual(flattenFormValues(flat), flat)
})

test('applyStateTransition 复现前端状态流转：报工人≠审核人置待审批 bgzt=2', () => {
  const base = { field19944: '42850', field19946: '1400', field169272: '0', field169274: '0' }
  const now = new Date(2026, 11, 4, 9, 45, 30)
  const r = applyStateTransition(base, { personId: '6761', approverId: '1400', now })
  assert.equal(r['field' + STATE_TRANSITION_FIELDS.bgzt], '2', '报工人≠审核人必须为待审批，不得自动通过')
  assert.equal(r['field' + STATE_TRANSITION_FIELDS.sfkbg], '1')
  assert.equal(r['field' + STATE_TRANSITION_FIELDS.sfbh], '0')
  assert.equal(r['field' + STATE_TRANSITION_FIELDS.app_date], undefined, '非自动审批不设审核时间')
  assert.equal(r['field' + STATE_TRANSITION_FIELDS.ipodz], '2026-12-04 09:45:30')
})

test('applyStateTransition 报工人=审核人时才自动通过 bgzt=3', () => {
  const now = new Date(2026, 11, 4, 9, 45, 30)
  const r = applyStateTransition({}, { personId: '1400', approverId: '1400', now })
  assert.equal(r['field' + STATE_TRANSITION_FIELDS.bgzt], '3')
  assert.equal(r['field' + STATE_TRANSITION_FIELDS.spfs], '0')
  assert.equal(r['field' + STATE_TRANSITION_FIELDS.app_date], '2026-12-04')
})

test('校验必填字段与非未报工状态拦截', () => {
  const hist = fieldsFrom({
    project_id: { value: '42850' }, xmbhscj: { value: '94452' },
    dept_unit_jx_xm: { value: '-43' }, dept_id_jx_xm: { value: '-58545' },
    app_oper: { value: '1400' }
  })
  const current = {
    a: { fieldid: '169272', fieldname: 'bgzt', value: '0' },
    b: { fieldid: '169274', fieldname: 'sfkbg', value: '0' }
  }
  const ok = buildTemplateFormValues(hist).formValues
  assert.equal(validateMappedValues(ok, current).ok, true)

  const missing = { ...ok }
  delete missing.field19946
  const r1 = validateMappedValues(missing, current)
  assert.equal(r1.ok, false)
  assert.ok(r1.problems.some((p) => p.includes('app_oper')))

  const reported = {
    a: { fieldid: '169272', fieldname: 'bgzt', value: '3' },
    b: { fieldid: '169274', fieldname: 'sfkbg', value: '0' }
  }
  const r2 = validateMappedValues(ok, reported)
  assert.equal(r2.ok, false)
  assert.ok(r2.problems.some((p) => p.includes('bgzt')))
})
