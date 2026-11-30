// 诊断入口：仅在 OA_REPORT_VERIFY=1 时由主进程加载。
// 调用 checkCardDataChange 做提交前校验（只读，不写生产数据），结果写系统临时目录。
import fs from 'fs'
import os from 'os'
import path from 'path'
import { listWorkbenchConnectors } from './db.js'
import { verifyReportPayload } from './workbench-autopilot.js'

export async function runReportVerify() {
  const output = path.join(os.tmpdir(), 'oa-report-verify.json')
  try {
    const connectors = listWorkbenchConnectors()
    const connector = connectors.find((c) => /一体化|泛微|oa/i.test(c.name || '')) || connectors[0]
    if (!connector) throw new Error('没有可用的工作台连接器')

    const result = await verifyReportPayload(connector.id)
    fs.writeFileSync(output, JSON.stringify({
      ok: true,
      connector: { id: connector.id, name: connector.name },
      result
    }, null, 2))
    console.log('[OA_VERIFY] written:', output)
  } catch (error) {
    fs.writeFileSync(output, JSON.stringify({
      ok: false,
      error: String(error?.stack || error)
    }, null, 2))
    console.error('[OA_VERIFY] failed:', error)
  }
}
