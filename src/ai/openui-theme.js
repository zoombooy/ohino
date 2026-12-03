/**
 * o-hino OpenUI 设计系统 token。
 *
 * 所有富组件共享同一套间距、字号、语义色、圆角与描边规则。
 * 目的：让生成式 UI 看起来像一份统一设计过的报告，
 * 而不是一堆各自为政、样式雷同的灰底方块。
 */

export const SPACE = Object.freeze({ xs: 4, sm: 8, md: 12, lg: 16, xl: 22, xxl: 28 });

export const RADIUS = Object.freeze({ sm: 6, md: 10, lg: 14, pill: 999 });

/** 字号阶梯：拉开主标题 / 区块标题 / 正文 / 注释的层级。 */
export const TYPE = Object.freeze({
  display: 28,
  h1: 19,
  h2: 15,
  body: 13,
  label: 12,
  caption: 11
});

/**
 * 语义色：低饱和背景 + 清晰前景 + 淡描边。
 * 优先走主题 CSS 变量，fallback 到浅色主题的具体值。
 */
const semantic = (fg, bg, line, solid) => Object.freeze({ fg, bg, line, solid });

export const SEMANTIC = Object.freeze({
  accent: semantic(
    'var(--accent-color, #2563eb)',
    'rgba(37, 99, 235, 0.07)',
    'rgba(37, 99, 235, 0.20)',
    'var(--accent-color, #2563eb)'
  ),
  info: semantic(
    'var(--accent-color, #2563eb)',
    'rgba(37, 99, 235, 0.07)',
    'rgba(37, 99, 235, 0.20)',
    'var(--accent-color, #2563eb)'
  ),
  success: semantic('#0d9668', 'rgba(16, 185, 129, 0.10)', 'rgba(16, 185, 129, 0.24)', '#10b981'),
  warning: semantic('#b8730b', 'rgba(245, 158, 11, 0.11)', 'rgba(245, 158, 11, 0.28)', '#f59e0b'),
  danger: semantic('#d13b3b', 'rgba(239, 68, 68, 0.10)', 'rgba(239, 68, 68, 0.24)', '#ef4444'),
  neutral: semantic(
    'var(--text-secondary)',
    'var(--bg-secondary, rgba(127,127,127,0.05))',
    'var(--border-color)',
    'var(--text-secondary)'
  )
});

export const toneOf = (tone) => SEMANTIC[tone] || SEMANTIC.neutral;

/** 图表系列配色：保持与语义色一致的低饱和观感。 */
export const CHART_COLORS = Object.freeze([
  'var(--accent-color, #3b82f6)',
  '#10b981',
  '#f59e0b',
  '#8b5cf6'
]);

/** 表格数字列用等宽数字，避免对齐时数字左右跳动。 */
export const NUM_STYLE = Object.freeze({
  fontVariantNumeric: 'tabular-nums',
  textAlign: 'right'
});

/** 判断单元格是否应作为数字处理（含千分位、正负号、百分号）。 */
export function isNumericCell(value) {
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value !== 'string') return false;
  const s = value.trim();
  // 带前导零的定长串是业务编码（用户编号 / 供电单位编码 / 工单号），不是数值。
  // 这类字段右对齐并按 tabular-nums 排版反而会破坏可读性，保持左对齐文本。
  if (/^0\d/.test(s)) return false;
  return /^[+-]?\d[\d,]*(?:\.\d+)?%?$/.test(s);
}

/** 报告主容器：区块之间留足呼吸感。 */
export const reportSurface = Object.freeze({
  display: 'flex',
  flexDirection: 'column',
  gap: `${SPACE.xl}px`,
  width: '100%',
  minWidth: '0'
});

/** 独立面板：只给真正需要分组的区块用，不是所有组件都套。 */
export const panel = Object.freeze({
  padding: `${SPACE.md}px ${SPACE.lg}px`,
  borderRadius: `${RADIUS.lg}px`,
  border: '1px solid var(--border-color)',
  background: 'var(--bg-primary, transparent)'
});
