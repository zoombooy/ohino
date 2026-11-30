/**
 * 生成式 UI 动作按钮 → 报工待审批动作的参数清洗。
 *
 * 安全边界：这里只做参数校验与白名单裁剪，不执行任何写操作。
 * 调用方（workbench_submit_report_from_ui）随后只会调用 submitReport()
 * 生成一条本地待审批记录；绝不调用 doSubmit、绝不写 OA 生产数据。
 */

// 用户已确认「8 小时是平台默认」，动作按钮未带工时时按此值填充。
export const DEFAULT_REPORT_HOURS = '8';

const OPTIONAL_FIELDS = ['billId', 'project', 'taskType', 'cardUrl'];
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function sanitizeReportUiAction(input = {}) {
  const connectorId = String(input?.connectorId || '').trim();
  if (!connectorId) return { ok: false, error: '缺少工作台系统 ID' };

  const raw = Array.isArray(input?.records) ? input.records : [];
  if (!raw.length) return { ok: false, error: '没有可提交的报工记录' };
  if (raw.length > 10) return { ok: false, error: '一次最多提交 10 条报工记录' };

  const records = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const date = String(item.date || '').trim();
    // 日期必须是真实的 YYYY-MM-DD，无效行直接丢弃而不是猜测。
    if (!DATE_RE.test(date)) continue;
    const record = {
      date,
      hours: String(item.hours || '').trim() || DEFAULT_REPORT_HOURS,
      content: String(item.content || '').trim() || '日常开发'
    };
    for (const key of OPTIONAL_FIELDS) {
      const value = item[key];
      if (value != null && String(value).trim()) record[key] = String(value).trim();
    }
    records.push(record);
  }

  if (!records.length) return { ok: false, error: '报工记录缺少有效的报工日期' };
  return { ok: true, connectorId, records };
}
