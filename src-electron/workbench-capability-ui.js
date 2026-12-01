/**
 * 能力画像 UI 动作的参数清洗。
 *
 * 安全边界：只做白名单裁剪与类型校验，绝不执行能力。
 * 能力是否存在、是否 confirmed、是读是写，全部由 workbench-capability.js
 * 在服务端从数据库重新判定；前端传来的 access / intent 一律不采信。
 */

export function sanitizeCapabilityUiAction(input = {}) {
  const connectorId = String(input?.connectorId || '').trim()
  const capabilityId = String(input?.capabilityId || '').trim()
  if (!connectorId) return { ok: false, error: '缺少工作台系统 ID' }
  if (!capabilityId) return { ok: false, error: '缺少能力 ID' }
  // 能力 ID 生成规则：字母数字下划线连字符；长度上限防止塞入提示词注入载荷
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(capabilityId)) {
    return { ok: false, error: '能力 ID 格式非法' }
  }
  const daysRaw = Number(input?.days)
  const days = Number.isFinite(daysRaw) && daysRaw > 0 ? Math.min(31, Math.floor(daysRaw)) : 7
  return { ok: true, connectorId, capabilityId, days }
}
