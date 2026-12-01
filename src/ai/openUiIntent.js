/**
 * 生成式 UI 的启用策略。
 *
 * 旧实现是「用户手动开一个全局开关」，开启后连闲聊都会被要求按 OpenUI Lang 输出，
 * 决策成本转嫁给用户、且容易翻车。这里改成三态：
 *   - auto（默认）：按用户消息意图自动判断，只有结构化查询才注入 UI 提示词；
 *   - force：始终注入（相当于旧的「开启」）；
 *   - off：始终不注入（相当于旧的「关闭」）。
 *
 * 兼容历史 payload 里的 boolean：true → force，false → auto。
 * 纯函数，主进程与渲染进程共用，不依赖 Vue / Electron。
 */

export const UI_MODES = ['auto', 'force', 'off'];

export function normalizeUiMode(value) {
  if (value === 'force' || value === true || value === 'on') return 'force';
  if (value === 'off') return 'off';
  // 旧的 false（关闭）升级后按新的默认策略走 auto，让结构化问题自动获得 UI。
  return 'auto';
}

const CHITCHAT_RE = /^(你好|您好|hi|hello|嗨|哈喽|谢谢|多谢|感谢|辛苦了|早上好|下午好|晚上好|在吗|在么|你是谁|你叫什么|拜拜|再见|ok|好的|嗯|哦)[，。！!?~、\s]*$/i;

// 按优先级排列：命中任一即认为需要结构化展示。强关键词优先于写作/解释类排除规则，
// 因为用户明确说「做成表格」时，即使同时出现「解释」也应该出表格。
const INTENT_RULES = [
  {
    name: 'explicit-ui',
    re: /(做成|以|用|生成|输出|展示成|渲染成|整理成|列成|转成|画成|给[我]?[一]?[张个份]?)?\s*(表格|对比表|对照表|清单|列表|报表|看板|图表|柱状图|折线图|饼图|指标卡|卡片|可视化)/
  },
  { name: 'compare', re: /(对比|比较|区别|差异|优缺点|对照|哪个更|哪个更好|vs\.?)/i },
  { name: 'list', re: /(列出|列一下|列个|列出来|有哪些|哪几|有哪|明细|逐条|分别是什么|都包括|一一列)/ },
  { name: 'stats', re: /(统计|汇总|合计|总共|一共|多少(条|天|个|项|次|人)|几天|几条|占比|分布|趋势|排名|排行|完成率)/ },
  { name: 'workbench', re: /(报工|待报工|未报工|待办|签到记录|审批记录|任务列表|任务清单|日程列表|打卡记录)/ }
];

// 明确的长文写作 / 原理讲解 / 编码任务，不适合结构化组件。
const EXCLUDE_RE = /(写一(篇|段|首|个)|帮我写|润色|改写|续写|扩写|翻译|解释一下|解释下|为什么|为啥|原理|说清楚|讲清楚|来龙去脉|底层机制|是怎么(回|实)事|如何实现|写代码|实现一(个|下)|写段代码|详细讲讲|详细解释|展开说说|深入(讲|分析)|长篇|创作|编一个?故事|逐字|全文)/;

function normalizeMessage(message) {
  return String(message || '')
    .replace(/@[^\s]+\s*/g, ' ') // 去掉 @ 附件引用，避免附件正文误命中
    .slice(0, 400)
    .trim();
}

/**
 * 是否属于「明显不适合生成式 UI」的长文/原理/编码类问题。
 *
 * 真实模型探针（Qwen3-14B）里，force 模式硬给「解释 HTTPS 原理」注入 UI 协议后，
 * 模型把长文拆成了 248 个变量并触发 finish_reason=length / unresolved，整段回答报废。
 * 所以 force 也要有护栏：这类问题直接退回纯文本，而不是让模型硬凑组件。
 */
export function isLongFormExcluded(message) {
  const text = normalizeMessage(message);
  if (!text) return false;
  // 用户明确要表格/清单时优先出 UI，即使句子里同时出现「解释」。
  for (const rule of INTENT_RULES) {
    if (rule.re.test(text)) return false;
  }
  return EXCLUDE_RE.test(text);
}

export function detectStructuredIntent(message) {
  const text = normalizeMessage(message);
  if (!text) return null;
  if (CHITCHAT_RE.test(text)) return null;
  for (const rule of INTENT_RULES) {
    if (rule.re.test(text)) return rule.name;
  }
  return null;
}

export function resolveUiMode(mode, message) {
  const normalized = normalizeUiMode(mode);
  if (normalized === 'off') return { enabled: false, mode: 'off', reason: 'off' };
  if (normalized === 'force') {
    if (isLongFormExcluded(message)) {
      return { enabled: false, mode: 'force', reason: 'force-guard:long-form' };
    }
    return { enabled: true, mode: 'force', reason: 'force' };
  }
  const intent = detectStructuredIntent(message);
  if (intent) return { enabled: true, mode: 'auto', reason: `intent:${intent}` };
  return { enabled: false, mode: 'auto', reason: 'plain' };
}

/** 主进程注入提示词时用的便捷入口。 */
export function shouldInjectGenerativeUiPrompt(mode, message) {
  return resolveUiMode(mode, message).enabled;
}
