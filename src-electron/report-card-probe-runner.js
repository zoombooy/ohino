// 诊断入口：仅在 OA_CARD_PROBE=1 时由主进程加载。
// 结果写到系统临时目录，便于排查建模卡片字段；不打印凭据、不执行写操作。
import fs from 'fs'
import os from 'os'
import path from 'path'
import { listWorkbenchConnectors } from './db.js'
import { probeReportCard } from './workbench-autopilot.js'

export async function runReportCardProbe() {
  const output = path.join(os.tmpdir(), 'oa-card-probe.json')
  try {
    const connectors = listWorkbenchConnectors()
    const connector = connectors.find((c) => /一体化|泛微|oa/i.test(c.name || '')) || connectors[0]
    if (!connector) throw new Error('没有可用的工作台连接器')

    const result = await probeReportCard(connector.id)
    fs.writeFileSync(output, JSON.stringify({
      ok: true,
      connector: { id: connector.id, name: connector.name },
      result
    }, null, 2))
    console.log('[OA_PROBE] written:', output)
  } catch (error) {
    fs.writeFileSync(output, JSON.stringify({
      ok: false,
      error: String(error?.stack || error)
    }, null, 2))
    console.error('[OA_PROBE] failed:', error)
  }
}
