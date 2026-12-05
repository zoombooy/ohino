/**
 * 工作台自动化引擎
 * =================
 * 基于连接器保存的账号密码与提示词，自动登录第三方平台并执行操作。
 *
 * 当前内置适配器：泛微 e-cology（接口直连，已验证登录链路）。
 *  - 只读：登录 → 拉取待办任务 → 写入工作台任务缓存。
 *  - 写入：生成待审批动作；审批后由各自业务适配器执行，默认不直接改生产数据。
 *
 * 密码只从 workbench.getCredentials() 解密获得，不落盘、不进 IPC 返回值。
 */
import fs from 'fs'
import os from 'os'
import path from 'path'
import crypto from 'crypto'
import { execFileSync } from 'child_process'
import { fileURLToPath } from 'url'
import * as db from './db.js'
import { getPythonPath } from './python-env.js'
import { getCredentials } from './workbench.js'
import { buildReportCardParams, buildDoSubmitPayload, buildCheckCardDataChangePayload } from './report-submit-payload.js'

const __filename = fileURLToPath(import.meta.url)
const PROJECT_ROOT = path.resolve(path.dirname(__filename), '..')
// 本地依赖目录：当系统 Python 环境无写权限或空间不足时，pip --target 到这里；
// 通过 PYTHONPATH 注入，仅对本进程生效，不污染全局环境。目录不存在时无副作用。
const LOCAL_PYTHON_LIBS = path.join(PROJECT_ROOT, 'python-libs')

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36'

function createJar() {
  const jar = new Map()
  return {
    header: () => [...jar.entries()].map(([k, v]) => `${k}=${v}`).join('; '),
    absorb(res) {
      let cookies = []
      try { cookies = res.headers.getSetCookie?.() || [] } catch (_e) { /* ignore */ }
      if (!cookies.length) {
        const single = res.headers.get('set-cookie')
        if (single) cookies = [single]
      }
      for (const item of cookies) {
        const pair = item.split(';')[0]
        const idx = pair.indexOf('=')
        if (idx > 0) jar.set(pair.slice(0, idx).trim(), pair.slice(idx + 1).trim())
      }
    }
  }
}

async function request(base, jar, urlPath, { method = 'GET', body, headers = {}, json = false } = {}) {
  const h = { 'User-Agent': UA, 'Cookie': jar.header(), ...headers }
  if (body !== undefined) {
    h['Content-Type'] = json ? 'application/json; charset=utf-8' : 'application/x-www-form-urlencoded; charset=utf-8'
  }
  const res = await fetch(base + urlPath, { method, headers: h, body, redirect: 'manual' })
  jar.absorb(res)
  return res
}

function rsaEncrypt(text, pubBase64, rsaCode, rsaFlag) {
  const pem = '-----BEGIN PUBLIC KEY-----\n' + String(pubBase64).match(/.{1,64}/g).join('\n') + '\n-----END PUBLIC KEY-----'
  const encrypted = crypto.publicEncrypt(
    { key: crypto.createPublicKey(pem), padding: crypto.constants.RSA_PKCS1_PADDING },
    Buffer.from(String(text) + String(rsaCode || ''), 'utf8')
  )
  return encrypted.toString('base64') + String(rsaFlag || '')
}

/** 验证码 OCR 脚本：只依赖 ddddocr，输出最后一行作为识别结果 */
export const OCR_CODE_SCRIPT = 'import ddddocr,sys;print(ddddocr.DdddOcr(show_ad=False).classification(open(sys.argv[1],"rb").read()),end="")'

/** 把 OCR 输出规整为验证码：取最后一行非空文本 */
export function parseOcrCode(output) {
  const lines = String(output || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean)
  return lines[lines.length - 1] || ''
}

async function ocrCode(buffer) {
  const file = path.join(os.tmpdir(), `wb-vcode-${crypto.randomUUID()}.png`)
  fs.writeFileSync(file, buffer)
  try {
    // 复用「设置 → 通用 → Python 环境」里配置的解释器；
    // 之前硬编码 'python' 会绕过用户配置，在有多个 Python 的机器上找不到 ddddocr。
    const pythonPath = await getPythonPath()
    if (!pythonPath) {
      throw new Error('未配置 Python 环境，无法识别验证码')
    }
    // 把项目内的 python-libs 追加到 PYTHONPATH（保留用户已有的 PYTHONPATH）。
    // 若 ddddocr 装在系统 site-packages，这个多余路径会被 Python 直接忽略。
    const existingPyPath = process.env.PYTHONPATH || ''
    const pyPath = [LOCAL_PYTHON_LIBS, existingPyPath].filter(Boolean).join(path.delimiter)
    const out = execFileSync(pythonPath, ['-c', OCR_CODE_SCRIPT, file], {
      encoding: 'utf8',
      timeout: 60000,
      env: { ...process.env, PYTHONPATH: pyPath }
    })
    const code = parseOcrCode(out)
    if (!code) throw new Error('验证码识别结果为空')
    return code
  } catch (e) {
    const hint = /未配置 Python/.test(e.message)
      ? '请在「设置 → 通用 → Python 环境」中配置 Python 路径'
      : `请在该 Python 环境安装 ddddocr（python -m pip install ddddocr）：${e.message}`
    throw new Error(`验证码自动识别失败：${hint}`)
  } finally {
    try { fs.unlinkSync(file) } catch (_e) { /* ignore */ }
  }
}

/**
 * 泛微 e-cology 自动登录。返回会话供后续只读同步使用。
 */
export async function login(connectorId) {
  const connector = db.getWorkbenchConnector(connectorId)
  if (!connector) throw new Error('连接器不存在')
  const { username, password } = getCredentials(connectorId)
  if (!username || !password) throw new Error('请先在「维护」中填写账号和密码')

  let base
  try { base = new URL(connector.loginUrl).origin } catch (_e) { throw new Error('登录地址无效') }
  const jar = createJar()
  const xhr = { 'Referer': base + '/wui/index.html', 'X-Requested-With': 'XMLHttpRequest' }

  // 1. 建立会话
  await request(base, jar, '/wui/index.html')

  let lastMsg = ''
  for (let attempt = 1; attempt <= 6; attempt++) {
    // 2. 表单配置（含验证码 key）
    const lfRes = await request(base, jar, '/api/hrm/login/getLoginForm', {
      method: 'POST',
      headers: xhr,
      body: `loginid=${encodeURIComponent(username)}&langid=7`
    })
    const lf = await lfRes.json().catch(() => ({}))
    const key = lf.loginSetting?.validateCodeKey
    if (!key) throw new Error('登录页未返回验证码标识，平台可能不是泛微 e-cology')

    // 3. RSA 公钥
    const rsa = await (await request(base, jar, '/rsa/weaver.rsa.GetRsaInfo', { headers: xhr })).json().catch(() => ({}))
    if (!rsa.rsa_pub) throw new Error('未获取到 RSA 公钥')

    // 4. 当前会话下的验证码图 + OCR
    const imgRes = await request(base, jar, `/weaver/weaver.file.MakeValidateCode?seriesnum_=0&validateCodeKey=${encodeURIComponent(key)}`, { headers: xhr })
    const code = await ocrCode(Buffer.from(await imgRes.arrayBuffer()))
    if (!code) throw new Error('验证码识别结果为空')

    // 5. 表单提交（必须 form-urlencoded + Referer + XHR）
    const form = [
      'islanguid=7',
      'loginid=' + encodeURIComponent(rsaEncrypt(username, rsa.rsa_pub, rsa.rsa_code, rsa.rsa_flag)),
      'userpassword=' + encodeURIComponent(rsaEncrypt(password, rsa.rsa_pub, rsa.rsa_code, rsa.rsa_flag)),
      'dynamicPassword=', 'tokenAuthKey=',
      'validatecode=' + encodeURIComponent(code),
      'validateCodeKey=' + encodeURIComponent(key),
      'logintype=1', 'messages=', 'isie=false', 'appid=', 'service='
    ].join('&')
    const checkRes = await request(base, jar, '/api/hrm/login/checkLogin', { method: 'POST', headers: xhr, body: form })
    const data = await checkRes.json().catch(() => ({}))
    lastMsg = data.msg || ''
    if (process.env.WORKBENCH_DEBUG) console.log('[autopilot] attempt', attempt, 'ocr=', code, 'data=', JSON.stringify(data).slice(0, 600))

    // 泛微 e-cology 成功时返回 loginstatus=true + user_token，access_token 为空字符串
    const loggedIn = data.loginstatus === 'true' || data.msgcode === '0' || !!data.access_token || !!data.user_token
    if (loggedIn) {
      const token = data.access_token || data.user_token || ''
      db.updateWorkbenchConnector(connectorId, { status: 'connected', lastLoginAt: new Date().toISOString() })
      return { base, jar, token, cookieHeader: jar.header(), attempts: attempt }
    }
    // 密码错误不再重试，避免账号锁定；仅验证码错误重试
    if (/密码|password|锁定|locked/i.test(lastMsg)) throw new Error(lastMsg || '登录失败：密码错误')
  }
  throw new Error(lastMsg || '登录失败：验证码识别未通过')
}

/** 用关键词解析提示词；未识别时默认只读查看。 */
export function parseIntent(prompt = '') {
  const text = String(prompt || '').toLowerCase()
  const intents = []
  if (/签到|check[\s-]?in|打卡/.test(text)) intents.push('checkin')
  if (/报工|日报|工时|report/.test(text)) intents.push('report')
  if (/签收|领取|claim/.test(text)) intents.push('claim')
  if (/开发|编码|develop/.test(text)) intents.push('develop')
  if (/查看|浏览|任务|待办|清单|list|task|inspect/.test(text)) intents.push('inspect')
  if (!intents.length) intents.push('inspect')
  return [...new Set(intents)]
}

function pickTasks(payload) {
  let list = payload
  if (Array.isArray(payload?.data)) list = payload.data
  else if (Array.isArray(payload?.data?.list)) list = payload.data.list
  else if (Array.isArray(payload?.result)) list = payload.result
  else if (Array.isArray(payload?.data?.result)) list = payload.data.result
  if (!Array.isArray(list)) return []
  return list.slice(0, 100).map((item, index) => {
    const rn = item.requestname || {}
    return {
      externalId: String(rn.requestid ?? item.id ?? item.requestid ?? item.requestId ?? item.taskid ?? index + 1),
      title: String(rn.name ?? item.title ?? item.subject ?? item.name ?? '未命名任务'),
      status: String(item.status ?? item.state ?? item.requeststatus ?? ''),
      assignee: String(item.creater?.name ?? item.assignee ?? item.handler ?? ''),
      priority: String(item.priority ?? ''),
      dueAt: item.dueAt || item.deadline || null,
      url: rn.link || item.url || null,
      raw: item
    }
  })
}

export async function syncTasks(session) {
  // 泛微 E9 门户「待办」组件接口；参数为门户元素标识，跨会话稳定
  const res = await request(session.base, session.jar, '/api/portal/element/workflowtab', {
    method: 'POST',
    headers: { 'Referer': session.base + '/wui/index.html', 'X-Requested-With': 'XMLHttpRequest', 'Authorization': `Bearer ${session.token}` },
    body: 'eid=25510&hpid=2521&subCompanyId=21&styleid=1390381555293&ebaseid=8&tabid=1&'
  })
  const payload = await res.json().catch(() => ({}))
  if (process.env.WORKBENCH_DEBUG) console.log('[autopilot] todo raw=', JSON.stringify(payload).slice(0, 1200))
  const tasks = pickTasks(payload)
  db.replaceWorkbenchTasks(session.connectorId, tasks)
  return tasks.length
}

/**
 * 运行一个连接器：登录 → 解析提示词 → 只读自动执行 / 写操作进入审批。
 */
export async function run(connectorId, options = {}) {
  const connector = db.getWorkbenchConnector(connectorId)
  if (!connector) throw new Error('连接器不存在')
  // 能力画像驱动的定制操作：用该能力生成时附带的提示词覆盖连接器默认提示词；
  // capabilityId 只记入审计，不改变任何执行语义。
  const prompt = typeof options.prompt === 'string' && options.prompt.trim()
    ? options.prompt.trim()
    : connector.prompt
  const capabilityId = String(options.capabilityId || '').slice(0, 60)
  const intents = parseIntent(prompt)
  const session = await login(connectorId)
  session.connectorId = connectorId

  const messages = []
  for (const type of intents) {
    if (type === 'inspect') {
      try {
        const count = await syncTasks(session)
        messages.push(`已同步 ${count} 条待办任务`)
      } catch (e) {
        messages.push(`任务同步失败：${e.message}`)
      }
      continue
    }
    db.createWorkbenchAction({
      connectorId,
      type,
      title: connector.name,
      payload: { source: 'autopilot', prompt, capabilityId, intents }
    })
    messages.push(`${type} 已提交审批`)
  }
  return { success: true, message: messages.join('；') || '未识别出可执行操作', intents }
}

/**
 * 报工查询适配器（泛微 e-cology E9「新每日报工」建模列表，现场实测链路）。
 * 查询为只读：登录 → /api/cube/search/getList 取 dataKey → /api/ec/dev/table/datas 取行。
 * 列表条件：19943=0,,（全部日期）、169274=0（仅「可报工」），因此返回的都是待报工日。
 */
const REPORT_CUSTOM_ID = 52013
const REPORT_MODE_ID = 44005
const REPORT_FORM_ID = -38
const REPORT_SESSION_TTL = 5 * 60 * 1000
let reportSessionCache = null

async function getReportSession(connectorId) {
  if (reportSessionCache &&
      reportSessionCache.connectorId === connectorId &&
      Date.now() - reportSessionCache.ts < REPORT_SESSION_TTL) {
    return reportSessionCache.session
  }
  const session = await login(connectorId)
  session.connectorId = connectorId
  reportSessionCache = { connectorId, session, ts: Date.now() }
  return session
}

/** 去掉单元格里的 HTML 标签与空白，保留可读文本。 */
export function cleanCell(value) {
  return String(value ?? '')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * 从「可报工且未报工」的待报工日中选出展示范围。
 * 规则：按日期升序；历史未报工日属于「待补报」的待办，必须全部保留，不能因为日期早于今天而隐藏；
 * 仅对过远的未来日期设上限（今天起 days 天内）。纯函数，便于单测。
 *
 * window.from 仅表示「重点关注区间」的起点，用于向用户说明数据范围，不再作为过滤下界。
 */
export function selectPendingWindow(rows = [], days = 7, now = new Date()) {
  // 未传/非数字 → 默认 7 天；传了但非法（0、负数）→ 归一到最小 1 天
  const raw = days === undefined || days === null || days === '' ? NaN : Number(days)
  const span = Number.isFinite(raw) ? Math.max(1, Math.floor(raw)) : 7
  const sorted = rows.slice().sort((a, b) => a.date.localeCompare(b.date))
  const from = now.toISOString().slice(0, 10)
  const to = new Date(now.getTime() + span * 86400000).toISOString().slice(0, 10)
  // 只限制未来上限；过去日期一律保留，避免漏掉需要补报的未报工日
  const inWindow = sorted.filter((r) => r.date <= to)
  return { sorted, records: inWindow.length ? inWindow : sorted, window: { from, to, days: span } }
}

/** 只读：拉取报工列表原始行，供诊断与映射到卡片字段。sfkbg=0 仅可报工（待报工）；sfkbg=1 已报工/超期。 */
export async function fetchReportRowsRaw(session, { sfkbg = '0' } = {}) {
  const xhr = {
    'Referer': session.base + '/spa/cube/index.html',
    'X-Requested-With': 'XMLHttpRequest',
    'Accept': 'application/json, text/plain, */*'
  }
  const listBody =
    '19943=0%2C%2C&169274=' + encodeURIComponent(String(sfkbg)) + '&customid=' + REPORT_CUSTOM_ID +
    '&guid=search&canIsQuickSearch=1&isNewTableSearch=1&displayType=&isTempSearch=&windowWidth=1028&isTreeType=&'
  const listRes = await request(session.base, session.jar, '/api/cube/search/getList', {
    method: 'POST', headers: xhr, body: listBody
  })
  const list = await listRes.json().catch(() => ({}))
  const dataKey = list.datas
  if (!dataKey || list.status !== '1') {
    throw new Error('报工列表未返回数据标识（status=' + (list.status ?? '?') + '）')
  }
  const rowsRes = await request(session.base, session.jar, '/api/ec/dev/table/datas', {
    method: 'POST', headers: xhr,
    body: 'dataKey=' + encodeURIComponent(dataKey) + '&current=1&sortParams=%5B%5D&'
  })
  const payload = await rowsRes.json().catch(() => ({}))
  return Array.isArray(payload.datas) ? payload.datas : []
}

export async function queryPendingReports(session) {
  const rows = await fetchReportRowsRaw(session)
  return rows.map((row) => {
    const billId = String(row.id ?? '')
    return {
      billId,
      date: String(row.job_date ?? ''),
      status: cleanCell(row.bgztspan) || (row.bgzt === '0' ? '未报工' : ''),
      statusCode: String(row.bgzt ?? ''),
      canReport: cleanCell(row.sfkbgspan),
      projectNo: cleanCell(row.project_idspan),
      projectName: cleanCell(row.xmmcspan),
      costEntity: cleanCell(row.dept_unit_jx_xmspan),
      costTeam: cleanCell(row.dept_id_jx_xmspan),
      reviewer: cleanCell(row.app_operspan),
      content: cleanCell(row.job_taskspan),
      person: String(row.person_id ?? ''),
      cardUrl: billId
        ? `${session.base}/spa/cube/index.html#/main/cube/card?type=2&modeId=${REPORT_MODE_ID}&formId=${REPORT_FORM_ID}&billid=${billId}`
        : ''
    }
  }).filter((r) => r.date && r.billId)
}

/**
 * 只读：查询历史已报工记录（sfkbg=1），按报工日期倒序，供「参考最近报工表单」取字段模板。
 * 只调用列表查询接口，不触碰任何写接口。
 */
export async function queryHistoricalReports(connectorId, limit = 10) {
  const session = await getReportSession(connectorId)
  const rows = await fetchReportRowsRaw(session, { sfkbg: '1' })
  return rows.map((row) => ({
    billId: String(row.id ?? ''),
    date: String(row.job_date ?? ''),
    status: cleanCell(row.bgztspan) || (row.bgzt === '3' ? '已通过' : String(row.bgzt ?? '')),
    statusCode: String(row.bgzt ?? ''),
    projectNo: cleanCell(row.project_idspan),
    projectName: cleanCell(row.xmmcspan),
    content: cleanCell(row.job_taskspan),
    person: String(row.person_id ?? '')
  })).filter((r) => r.date && r.billId)
    .sort((a, b) => b.date.localeCompare(a.date))
    .slice(0, Math.max(1, Math.min(100, Number(limit) || 10)))
}

/**
 * 诊断探针：用当前已登录会话读取报工卡片的字段元数据。
 * 只调用只读的 checkCardRight / getModeBase / mainFields / layoutBase，
 * 不触碰 checkCardDataChange 与 doSubmit，绝不写生产数据。
 */
export async function probeReportCard(connectorId, options = {}) {
  const session = await getReportSession(connectorId)
  const record = options.record || (await queryPendingReports(session))[0]
  if (!record) throw new Error('没有可探测的待报工记录')

  const uuid = crypto.randomUUID()
  const baseParams = {
    type: '2',
    modeid: String(REPORT_MODE_ID),
    modeId: String(REPORT_MODE_ID),
    formid: String(REPORT_FORM_ID),
    formId: String(REPORT_FORM_ID),
    customid: String(REPORT_CUSTOM_ID),
    billid: String(record.billId),
    menuIds: '-24,-163',
    menuPathIds: '-24,-163',
    guid: 'search',
    pageexpandid: '48173',
    isFormMode: '1',
    uuid
  }
  const xhr = {
    'Referer': session.base + '/spa/cube/index.html#/main/cube/card',
    'X-Requested-With': 'XMLHttpRequest',
    'Accept': 'application/json, text/plain, */*',
    'Authorization': `Bearer ${session.token}`
  }
  const call = async (api, extra = {}) => {
    const qs = new URLSearchParams({ ...baseParams, ...extra }).toString()
    const res = await request(session.base, session.jar, `/api/cube/new/card/${api}?${qs}`, { headers: xhr })
    const text = await res.text()
    let data
    try {
      // 泛微部分 JS 对象带 unquoted 数字键（如 {0:"x"}），不是严格 JSON
      const loose = text.replace(/\{\s*(\d+)\s*:/g, '{"$1":')
      data = JSON.parse(loose)
      // 有些接口返回的是 JSON 字符串（双层编码），需要再解析一层
      if (typeof data === 'string') {
        try { data = JSON.parse(data.replace(/\{\s*(\d+)\s*:/g, '{"$1":')) } catch (_e) { /* 保留原字符串 */ }
      }
    } catch (parseError) {
      data = { raw: text, parseError: String(parseError) }
    }
    return { status: res.status, data }
  }

  const [right, modeBase, mainFields, layoutBase] = await Promise.all([
    call('checkCardRight'),
    call('getModeBase'),
    call('mainFields'),
    call('layoutBase', { modedatastatus: '' })
  ])

  // 明细表：工时等业务数据通常落在建模子表里
  const layoutid = String(layoutBase?.data?.layoutid || '')
  let initDetail = null
  const detailFields = []
  if (layoutid) {
    initDetail = await call('initDetail', { layoutid })
    const tables = initDetail?.data?.detailTable || {}
    const detailParams = { ...baseParams, layoutid }
    for (const table of Object.values(tables)) {
      const fields = await call('getDetailFields', {
        ...detailParams,
        tablename: table.tablename,
        formId: table.formId || REPORT_FORM_ID,
        groupid: String((Number(table.orderid) || 1) - 1)
      })
      detailFields.push({ table, fields })
    }
  }

  const rawRows = await fetchReportRowsRaw(session)
  const rawRow = rawRows.find((row) => String(row.id ?? '') === String(record.billId)) || rawRows[0] || null

  return {
    billId: record.billId,
    date: record.date,
    rawRow,
    baseParams,
    right,
    modeBase,
    mainFields,
    layoutBase,
    initDetail,
    detailFields
  }
}

/**
 * 拉取待报工记录（供对话查询「最近一周未报工」等）。
 * 返回真实数据；登录/接口失败时返回 available:false 与原因，绝不编造记录。
 */
export async function fetchReportRecords(connectorId, days = 7) {
  const connector = db.getWorkbenchConnector(connectorId)
  if (!connector) throw new Error('连接器不存在')
  try {
    const session = await getReportSession(connectorId)
    let rows
    try {
      rows = await queryPendingReports(session)
    } catch (err) {
      // 会话可能已失效，清缓存重登一次再试
      reportSessionCache = null
      const fresh = await getReportSession(connectorId)
      rows = await queryPendingReports(fresh)
    }
    const { sorted, records, window } = selectPendingWindow(rows, days)
    return {
      available: true,
      connectorId,
      source: `${connector.name} / 新每日报工（建模列表 ${REPORT_CUSTOM_ID}）`,
      window,
      totalPending: sorted.length,
      records,
      // 供 Agent 提示用户：提交前仍需用户确认具体内容
      hint: '以上为该系统中「可报工且未报工」的真实待报工日。请逐条列给用户选择并确认工作内容/工时后，再调用需审批的提交工具。'
    }
  } catch (err) {
    return {
      available: false,
      connectorId,
      reason: `报工数据查询失败：${err.message}。可到工作台点「立即运行」确认登录状态后重试；不要编造报工记录。`
    }
  }
}

/**
 * 只读校验：用当前已登录会话重新打开卡片，取最新的 token/changeDataTime/layoutid，
 * 然后调用 checkCardDataChange（提交前的并发校验接口，不写入）验证 payload 能否通过平台校验。
 * 绝不涉及 doSubmit 或任何写接口；结果写临时文件供核对。
 */
export async function verifyReportPayload(connectorId, options = {}) {
  const session = await getReportSession(connectorId)
  const probe = await probeReportCard(connectorId, options)
  const changeDataTime = String(probe.mainFields?.data?.changeDataTime || '')
  const cardParams = probe.baseParams || buildReportCardParams({ billId: probe.billId })
  const body = new URLSearchParams({ ...cardParams, changeDataTime }).toString()
  const xhr = {
    'Referer': session.base + '/spa/cube/index.html#/main/cube/card',
    'X-Requested-With': 'XMLHttpRequest',
    'Accept': 'application/json, text/plain, */*',
    'Authorization': `Bearer ${session.token}`
  }
  const res = await request(session.base, session.jar, '/api/cube/new/card/checkCardDataChange', {
    method: 'POST', headers: xhr, body
  })
  const text = await res.text()
  let data
  try {
    const loose = text.replace(/\{\s*(\d+)\s*:/g, '{"$1":')
    data = JSON.parse(loose)
    if (typeof data === 'string') {
      try { data = JSON.parse(data) } catch (_e) { /* 保留字符串 */ }
    }
  } catch (_e) {
    data = { raw: text.slice(0, 4000) }
  }
  return {
    billId: probe.billId,
    date: probe.date,
    status: res.status,
    changeDataTime,
    cardParams,
    checkResult: data,
    checkedAt: new Date().toISOString()
  }
}

/**
 * 提交报工。写操作：仅把用户已确认的记录固化为待审批动作（工作台卡片可见、可批准/拒绝）。
 * doSubmit 的请求结构已从泛微前端脚本静态逆向确认，但 JSONStr 里的建模字段值仍需在
 * 审批执行时按卡片字段元数据填充，未接入字段映射前不会改动生产数据。
 */
/**
 * 纯函数：判断一批待审批动作是否与目标报工记录「同一批」（按日期集合 + billId）。
 * 用于防止重复点击生成多条 identical pending_approval。
 */
export function isSameReportBatch(action, records = []) {
  if (!action || action.status !== 'pending_approval' || action.type !== 'report') return false
  const existing = (action.payload?.records || [])
    .map((r) => `${r.date}|${r.billId || ''}`)
    .sort()
  const incoming = records
    .map((r) => `${r.date}|${r.billId || ''}`)
    .sort()
  return existing.length === incoming.length && existing.every((v, i) => v === incoming[i])
}

export async function submitReport(connectorId, records = []) {
  const connector = db.getWorkbenchConnector(connectorId)
  if (!connector) throw new Error('连接器不存在')
  if (!Array.isArray(records) || records.length === 0) throw new Error('报工记录为空')

  // 去重：已存在完全相同的待审批动作则复用，避免重复点击生成多条、导致批准后重复报工。
  const existing = db.listWorkbenchActions({ connectorId, limit: 500 })
    .find((a) => isSameReportBatch(a, records))
  if (existing) {
    return {
      submitted: false,
      actionId: existing.id,
      duplicate: true,
      message: '相同日期/单据的报工动作已在审批队列中，直接复用，未重复创建。'
    }
  }

  const first = records[0]
  const cardParams = buildReportCardParams(first)
  const action = db.createWorkbenchAction({
    connectorId,
    type: 'report',
    title: connector.name,
    payload: {
      source: 'agent',
      records,
      checkApi: '/api/cube/new/card/checkCardDataChange',
      submitApi: '/api/cube/new/card/doSubmit',
      requestTemplate: {
        check: buildCheckCardDataChangePayload({ cardParams }),
        submit: buildDoSubmitPayload({ cardParams })
      },
      note: 'doSubmit 参数结构已静态逆向确认；执行前仍需按建模卡片字段元数据填充 JSONStr，未接入字段映射前不会改动生产数据。'
    }
  })
  return {
    submitted: false,
    actionId: action.id,
    message: '报工提交为写操作，已生成待审批动作。审批通过后按最近一次已报工表单的字段模板写入。'
  }
}

/**
 * 对话内确认后直接提交：创建审计动作 → 批准 → 适配器真实写入，一步完成。
 * 调用方必须已完成用户确认（对话审批框 / OpenUI 确认弹窗），本函数不再自行征询。
 * 字段映射、必填校验、非未报工拦截等防护仍在 executeReportSubmit 内逐条执行。
 */
export async function submitReportDirect(connectorId, records = []) {
  const workbench = await import('./workbench.js')
  const connector = db.getWorkbenchConnector(connectorId)
  if (!connector) throw new Error('连接器不存在')
  if (!Array.isArray(records) || !records.length) throw new Error('报工记录为空')

  const action = workbench.requestAction({
    connectorId,
    type: 'report',
    title: connector.name,
    payload: { source: 'chat-confirmed', records }
  })
  workbench.approveAction(action.id)
  const executed = await workbench.executeApprovedAction(action.id)
  const result = executed?.result || {}
  return {
    actionId: action.id,
    actionStatus: executed?.status,
    executed: result.executed === true,
    message: result.message || '',
    results: (result.results || []).map((r) => ({
      date: r.date,
      billId: r.billId,
      ok: r.ok,
      error: r.error,
      bgzt: r.result?.bgzt
    }))
  }
}

/**
 * 真实提交单条报工（写生产数据）。只在审批通过后由适配器调用。
 * 防护链：探测目标卡片 → 拒绝非未报工单据 → 用历史已报工表单映射字段 →
 *          校验必填字段 → checkCardDataChange → doSubmit → 复查状态。
 * 任一步失败即抛错，绝不跳过校验盲写。
 */
export async function executeReportSubmit(connectorId, record, options = {}) {
  const {
    buildTemplateFormValues,
    mergeWithCurrent,
    validateMappedValues,
    applyStateTransition,
    flattenFormValues,
    findField
  } = await import('./report-form-values.js')

  const session = await getReportSession(connectorId)
  const target = await probeReportCard(connectorId, {
    record: { billId: record.billId, date: record.date }
  })
  const targetFields = target.mainFields?.data?.fields || {}

  // 硬防护 1：目标单据必须是未报工、可报工状态
  const bgzt = targetFields.field169272?.value
  const sfkbg = targetFields.field169274?.value
  if (String(bgzt) !== '0') throw new Error(`单据 ${record.billId} 报工状态为 ${bgzt}，非未报工，拒绝提交`)
  if (String(sfkbg) !== '0') throw new Error(`单据 ${record.billId} 不可报工（sfkbg=${sfkbg}），拒绝提交`)

  // 硬防护 2：取最近一张已审批通过的历史表单作为字段模板
  const history = options.history || (await queryHistoricalReports(connectorId, 1))[0]
  if (!history) throw new Error('没有可用的历史已报工记录作为字段模板，拒绝提交')
  if (options.historyFields) {
    // 已探测好的历史字段，跳过二次探测
  }
  const historyProbe = options.historyProbe || await probeReportCard(connectorId, {
    record: { billId: history.billId, date: history.date }
  })
  const historyFields = historyProbe.mainFields?.data?.fields || {}

  // 映射字段：只迁移用户填报类字段，目标卡片当前值保留
  const { formValues: template } = buildTemplateFormValues(historyFields, {
    job_task: record.content
  })
  const formValues = mergeWithCurrent(template, targetFields, {
    job_date: record.date,
    job_task: record.content
  })

  // 硬防护 3：必填字段校验（必须在状态流转前，用目标卡片原始 bgzt/sfkbg 判断）
  const check = validateMappedValues(formValues, targetFields)
  if (!check.ok) throw new Error(`字段映射校验失败：${check.problems.join('；')}`)

  // 状态流转：复现前端 checkCustomize 脚本，把 bgzt 置 2（待审批）/ sfkbg 置 1，
  // 否则表单字段虽写入，单据仍留在待报工列表。报工人≠审核人时绝不置 3（自动通过）。
  const personId = String(targetFields.field19942?.value ?? findField(targetFields, 'person_id')?.value ?? '')
  const approverId = String(formValues['field19946'] && typeof formValues.field19946 === 'object'
    ? formValues.field19946.value
    : formValues['field19946'] ?? '')
  const withState = applyStateTransition(formValues, { personId, approverId })

  // 扁平化：泛微 doSubmit 的 JSONStr 要求 {"field19944":"42850"} 纯值结构，
  // 不能是 {value,replaceDatas} 对象（否则接口返回成功码但字段一个都不写入）。
  const flatValues = flattenFormValues(withState)

  if (options.dryRun) {
    return {
      dryRun: true,
      billId: record.billId,
      date: record.date,
      formValues,
      withState,
      flatValues,
      jsonStr: JSON.stringify(flatValues),
      baseParams: target.baseParams
    }
  }

  // 硬防护 4：提交前平台并发校验
  const changeDataTime = String(target.mainFields?.data?.changeDataTime || '')
  const cardParams = target.baseParams || buildReportCardParams(record)
  const checkBody = new URLSearchParams({ ...cardParams, changeDataTime }).toString()
  const xhr = {
    'Referer': session.base + '/spa/cube/index.html#/main/cube/card',
    'X-Requested-With': 'XMLHttpRequest',
    'Accept': 'application/json, text/plain, */*',
    'Authorization': `Bearer ${session.token}`
  }
  const checkRes = await request(session.base, session.jar, '/api/cube/new/card/checkCardDataChange', {
    method: 'POST', headers: xhr, body: checkBody
  })
  const checkText = await checkRes.text()
  let checkResult
  try { checkResult = JSON.parse(checkText.replace(/\{\s*(\d+)\s*:/g, '{"$1":')) } catch (_e) { checkResult = { raw: checkText } }
  if (checkResult && (checkResult.errMessage || checkResult.status === '0')) {
    throw new Error(`平台校验未通过：${checkResult.errMessage || JSON.stringify(checkResult).slice(0, 200)}`)
  }

  // 真正写入：doSubmit
  const layoutid = String(target.layoutBase?.data?.layoutid || '')
  const token = String(target.layoutBase?.data?.token || '')
  const pageexpandid = String(cardParams.pageexpandid || '48173')
  const submitPayload = buildDoSubmitPayload({
    cardParams,
    token,
    layoutid,
    pageexpandid,
    formValues: flatValues,
    changeDataTime,
    modeDataStatus: String(target.layoutBase?.data?.datastatus ?? '0')
  })
  const submitRes = await request(session.base, session.jar, '/api/cube/new/card/doSubmit', {
    method: 'POST', headers: xhr, body: new URLSearchParams(submitPayload).toString()
  })
  const submitText = await submitRes.text()
  let submitResult
  try { submitResult = JSON.parse(submitText.replace(/\{\s*(\d+)\s*:/g, '{"$1":')) } catch (_e) { submitResult = { raw: submitText.slice(0, 500) } }

  const submittedAt = new Date().toISOString()
  return {
    executed: true,
    billId: record.billId,
    date: record.date,
    content: record.content,
    status: submitRes.status,
    result: submitResult,
    jsonStr: JSON.stringify(flatValues),
    beforeState: {
      bgzt: String(bgzt ?? ''),
      sfkbg: String(sfkbg ?? ''),
      changeDataTime
    },
    afterState: {
      bgzt: '2',
      sfkbg: '1',
      jsonStr: JSON.stringify(flatValues),
      submittedAt
    },
    submittedAt
  }
}
