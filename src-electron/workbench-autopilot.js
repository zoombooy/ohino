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
import * as db from './db.js'
import { getCredentials } from './workbench.js'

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

async function ocrCode(buffer) {
  const file = path.join(os.tmpdir(), `wb-vcode-${crypto.randomUUID()}.png`)
  fs.writeFileSync(file, buffer)
  try {
    const py = 'import ddddocr,sys;print(ddddocr.DdddOcr(show_ad=False).classification(open(sys.argv[1],"rb").read()),end="")'
    const out = execFileSync('python', ['-c', py, file], { encoding: 'utf8', timeout: 60000 })
    const lines = out.split(/\r?\n/).map(s => s.trim()).filter(Boolean)
    return lines[lines.length - 1] || ''
  } catch (e) {
    throw new Error(`验证码自动识别失败（需要本机 Python + ddddocr）：${e.message}`)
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

async function syncTasks(session) {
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
export async function run(connectorId) {
  const connector = db.getWorkbenchConnector(connectorId)
  if (!connector) throw new Error('连接器不存在')
  const intents = parseIntent(connector.prompt)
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
      payload: { source: 'autopilot', prompt: connector.prompt, intents }
    })
    messages.push(`${type} 已提交审批`)
  }
  return { success: true, message: messages.join('；') || '未识别出可执行操作', intents }
}

/**
 * 拉取最近一段时间的报工记录（供对话查询"最近一周未报工"等）。
 *
 * 说明：该第三方系统的报工页面为泛微建模（cube）SPA，其数据/提交接口尚未从
 * 真实浏览器抓包确认，因此本函数在接口接入前只返回明确的数据源状态，
 * 绝不编造报工记录。接口接入后在此实现真实拉取并返回
 * { available: true, records: [{ date, hours, content, ... }] }。
 */
export async function fetchReportRecords(connectorId) {
  const connector = db.getWorkbenchConnector(connectorId)
  if (!connector) throw new Error('连接器不存在')
  return {
    available: false,
    connectorId,
    reason: '该系统的报工数据接口尚未接入（需要一次真实报工提交的抓包数据来完成对接）。'
  }
}

/**
 * 提交报工。接口未接入前：把报工请求固化为待审批动作（工作台卡片可见、可批准/拒绝），
 * 并向调用方返回明确状态，供 Agent 如实转述。
 */
export async function submitReport(connectorId, records = []) {
  const connector = db.getWorkbenchConnector(connectorId)
  if (!connector) throw new Error('连接器不存在')
  if (!Array.isArray(records) || records.length === 0) throw new Error('报工记录为空')
  const action = db.createWorkbenchAction({
    connectorId,
    type: 'report',
    title: connector.name,
    payload: { source: 'agent', records }
  })
  return {
    submitted: false,
    actionId: action.id,
    message: '报工提交接口尚未接入：本次报工请求已记录为待审批动作，可在工作台卡片查看。'
  }
}
