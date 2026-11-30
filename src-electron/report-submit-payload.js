// 泛微建模卡片提交的纯参数构造函数。
// 结构来自前端脚本静态逆向：new/card/doSubmit 调用前先 checkCardDataChange，
// 然后提交 card.params + token/layoutid/pageexpandid/JSONStr/btntype/issystemflag。

export const REPORT_CARD_BASE_PARAMS = Object.freeze({
  type: '2',
  customid: '52013',
  modeId: '44005',
  formId: '-38',
  menuIds: '-24,-163',
  menuPathIds: '-24,-163',
  guid: 'search'
})

export function buildReportCardParams(record = {}) {
  return {
    ...REPORT_CARD_BASE_PARAMS,
    billid: String(record.billId ?? ''),
    ...(record.pageexpandid ? { pageexpandid: String(record.pageexpandid) } : {})
  }
}

/**
 * 构造 /api/cube/new/card/doSubmit 的请求体。
 * formValues 为建模卡片字段值（key -> value），由卡片初始化接口按字段元数据填充，
 * 不能凭列表行静态猜测；这里只固化请求结构与平台固定字段。
 */
export function buildDoSubmitPayload({
  cardParams = {},
  token = '',
  layoutid = '',
  pageexpandid = '',
  formValues = {},
  changeDataTime = '',
  modeDataStatus = '',
  btntype = '0',
  issystemflag = '0',
  iscreate = '2',
  src = 'submit',
  submitParam = {}
} = {}) {
  return {
    ...cardParams,
    token,
    layoutid: String(layoutid),
    isFormMode: '1',
    iscreate,
    src,
    currentLayoutId: String(layoutid),
    pageexpandid: String(pageexpandid),
    JSONStr: JSON.stringify(formValues),
    btntype,
    issystemflag,
    oldmodedatastatus: String(modeDataStatus) === '1' ? 1 : 0,
    changeDataTime,
    ...submitParam
  }
}

export function buildCheckCardDataChangePayload({ cardParams = {}, changeDataTime = '' } = {}) {
  return { ...cardParams, changeDataTime }
}
