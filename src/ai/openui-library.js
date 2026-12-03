/**
 * o-hino 的 OpenUI Lang Vue 组件库。
 * schema 与 src/ai/openui-definitions.js 共用，主进程据此生成系统提示词。
 *
 * 视觉基于 src/ai/openui-theme.js 的统一设计 token：
 * 标题 / 指标 / 正文有明确层级，语义色克制使用，图表带坐标轴与图例，
 * 表格数字列右对齐且等宽。避免"每个组件各套一个灰框"的拼凑观感。
 */
import { h } from 'vue';
import {
  createLibrary,
  defineComponent,
  useIsStreaming,
  useRenderNode,
  useTriggerAction
} from '@openuidev/vue-lang';
import { openUiSchemas } from './openui-definitions.js';
import {
  SPACE,
  RADIUS,
  TYPE,
  SEMANTIC,
  toneOf,
  NUM_STYLE,
  isNumericCell,
  reportSurface
} from './openui-theme.js';

export { CHART_COLORS } from './openui-theme.js';
import { CHART_COLORS } from './openui-theme.js';

const MUTED = 'var(--text-secondary)';
const PRIMARY = 'var(--text-primary)';
const BORDER = 'var(--border-color)';
const TERTIARY = 'var(--text-tertiary, var(--text-secondary))';

const labelStyle = {
  fontSize: `${TYPE.caption}px`,
  color: MUTED,
  letterSpacing: '0.02em'
};

const numberStyle = {
  fontVariantNumeric: 'tabular-nums',
  letterSpacing: '-0.02em'
};

/** 区块外框：只有真正需要独立成块的组件才使用。 */
const panelStyle = {
  padding: `${SPACE.md}px ${SPACE.lg}px`,
  borderRadius: `${RADIUS.md}px`,
  border: `1px solid ${BORDER}`,
  background: 'var(--bg-primary, transparent)'
};

/** 格式化坐标刻度，去掉多余小数。 */
function formatTick(n) {
  if (!Number.isFinite(n)) return '';
  if (Math.abs(n) >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return Number.isInteger(n) ? String(n) : String(Math.round(n * 10) / 10);
}

/** 取一个"好看"的坐标轴上界，而不是最大值本身。 */
function niceMax(value) {
  if (!(value > 0)) return 1;
  const exp = Math.floor(Math.log10(value));
  const base = Math.pow(10, exp);
  const norm = value / base;
  const step = norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10;
  return step * base;
}

/**
 * 归一化图表输入：只接受有限数字，分类与数值按较短的一侧对齐。
 * 抽成纯函数便于单测，避免渲染器里散落隐式转换。
 */
export function normalizeChartData(categories = [], series = []) {
  const cats = Array.isArray(categories) ? categories.map(c => String(c ?? '')) : [];
  const list = Array.isArray(series) ? series : [];
  const size = Math.min(8, cats.length);
  return {
    categories: cats.slice(0, size),
    series: list.slice(0, 2).map(s => ({
      name: String(s?.name ?? ''),
      values: Array.isArray(s?.values)
        ? s.values.slice(0, size).map(v => (Number.isFinite(Number(v)) ? Number(v) : 0))
        : []
    })).map(s => ({ ...s, values: Array.from({ length: size }, (_, i) => s.values[i] ?? 0) }))
  };
}

/** 环形图各段的百分比与起止角度（0 在正上方，顺时针）。 */
export function donutSegments(values = []) {
  const nums = Array.isArray(values) ? values.map(v => (Number.isFinite(Number(v)) ? Math.max(0, Number(v)) : 0)) : [];
  const total = nums.reduce((a, b) => a + b, 0);
  if (total <= 0) return [];
  let angle = 0;
  return nums.map(v => {
    const share = v / total;
    const seg = { percent: share * 100, start: angle * 360, end: (angle + share) * 360 };
    angle += share;
    return seg;
  });
}

/** 图例：带语义色圆点，让多系列图表可读。 */
function renderLegend(series, categories) {
  const items = series.length > 1
    ? series.map((s, i) => ({ label: s.name || `系列 ${i + 1}`, color: CHART_COLORS[i % CHART_COLORS.length] }))
    : categories.slice(0, 4).map((c, i) => ({ label: c, color: CHART_COLORS[i % CHART_COLORS.length] }));
  if (!items.length) return null;
  return h('div', {
    style: { display: 'flex', flexWrap: 'wrap', gap: `${SPACE.md}px`, marginTop: `${SPACE.sm}px` }
  }, items.map(item => h('span', {
    style: { display: 'inline-flex', alignItems: 'center', gap: '5px', fontSize: `${TYPE.caption}px`, color: MUTED }
  }, [
    h('span', { style: { width: '8px', height: '8px', borderRadius: '2px', background: item.color, flex: 'none' } }),
    h('span', {}, item.label)
  ])));
}

const TextContent = defineComponent({
  name: 'TextContent',
  description: '展示一段正文文字。用于解释结论、补充说明。',
  props: openUiSchemas.TextContent,
  component: {
    // Renderer 以 { props, renderNode } 形式传参（见 vue-lang RenderNode），
    // 必须声明运行时 props，否则落在 $attrs，setup 拿不到 props 导致整块渲染为空。
    props: ['props', 'renderNode'],
    setup(compProps) {
      return () => h('p', {
        style: { margin: '0', fontSize: `${TYPE.body}px`, lineHeight: '1.7', color: PRIMARY }
      }, compProps.props.text || '');
    }
  }
});

const Heading = defineComponent({
  name: 'Heading',
  description: '展示一个区块标题。h2 作为报告主标题，h3 作为小节标题。',
  props: openUiSchemas.Heading,
  component: {
    props: ['props', 'renderNode'],
    setup(compProps) {
      return () => {
        const isH2 = compProps.props.level === 'h2';
        // 主标题：大字号 + 强调竖条，确立整份报告的视觉锚点。
        if (isH2) {
          return h('div', {
            style: { display: 'flex', alignItems: 'center', gap: `${SPACE.sm}px`, marginBottom: `${SPACE.xs}px` }
          }, [
            h('span', {
              style: { width: '3px', height: '20px', borderRadius: '2px', background: SEMANTIC.accent.solid, flex: 'none' }
            }),
            h('div', {
              style: {
                fontSize: `${TYPE.display}px`,
                fontWeight: '700',
                lineHeight: '1.3',
                letterSpacing: '-0.02em',
                color: PRIMARY
              }
            }, compProps.props.text || '')
          ]);
        }
        // 小节标题：短下划线，和主标题形成层级差。
        return h('div', { style: { display: 'flex', flexDirection: 'column', gap: '5px' } }, [
          h('div', { style: { fontSize: `${TYPE.h2}px`, fontWeight: '650', color: PRIMARY } }, compProps.props.text || ''),
          h('span', { style: { width: '22px', height: '2px', borderRadius: '1px', background: SEMANTIC.accent.line } })
        ]);
      };
    }
  }
});

const StatCard = defineComponent({
  name: 'StatCard',
  description: '展示一个关键指标卡片，适合数量、日期、金额等短值。',
  props: openUiSchemas.StatCard,
  component: {
    props: ['props', 'renderNode'],
    setup(compProps) {
      return () => {
        const p = compProps.props || {};
        return h('div', { style: { ...panelStyle, position: 'relative', overflow: 'hidden', minWidth: '0' } }, [
          h('span', {
            style: { position: 'absolute', left: '0', top: '0', bottom: '0', width: '3px', background: SEMANTIC.accent.solid }
          }),
          h('div', labelStyle, p.label || ''),
          h('div', {
            style: { marginTop: '6px', ...numberStyle, fontSize: `${TYPE.display}px`, fontWeight: '700', color: PRIMARY }
          }, p.value || ''),
          p.note ? h('div', {
            style: {
              marginTop: `${SPACE.sm}px`, paddingTop: `${SPACE.sm}px`,
              borderTop: `1px solid ${BORDER}`, fontSize: `${TYPE.caption}px`, color: TERTIARY
            }
          }, p.note) : null
        ]);
      };
    }
  }
});

const DataTable = defineComponent({
  name: 'DataTable',
  description: '展示结构化表格，适合列表、对比、明细数据。',
  props: openUiSchemas.DataTable,
  component: {
    props: ['props', 'renderNode'],
    setup(compProps) {
      return () => {
        const { title, columns = [], rows = [] } = compProps.props;
        const children = [];
        if (title) {
          children.push(h('div', {
            style: { display: 'flex', alignItems: 'baseline', gap: `${SPACE.sm}px`, marginBottom: `${SPACE.sm}px` }
          }, [
            h('div', { style: { fontSize: `${TYPE.h2}px`, fontWeight: '650', color: PRIMARY } }, title),
            h('span', {
              style: {
                fontSize: `${TYPE.caption}px`, color: MUTED,
                padding: '1px 7px', borderRadius: RADIUS.pill, background: SEMANTIC.neutral.bg
              }
            }, `${rows.length} 行`)
          ]));
        }
        const head = h('thead', {}, [
          h('tr', {}, columns.map(col => {
            const numeric = rows.some(r => isNumericCell(r?.[col.key]));
            return h('th', {
              style: {
                padding: `${SPACE.sm}px ${SPACE.md}px`,
                textAlign: numeric ? 'right' : 'left',
                whiteSpace: 'nowrap',
                fontSize: `${TYPE.caption}px`,
                fontWeight: '600',
                color: MUTED,
                borderBottom: `1px solid ${BORDER}`,
                background: 'var(--bg-secondary, rgba(127,127,127,0.04))'
              }
            }, col.title || col.key || '');
          }))
        ]);
        const body = h('tbody', {}, rows.map((row, ri) => h('tr', {
          style: { background: ri % 2 ? 'rgba(127,127,127,0.025)' : 'transparent' }
        }, columns.map(col => {
          const raw = row?.[col.key];
          const numeric = isNumericCell(raw);
          return h('td', {
            style: {
              padding: `${SPACE.sm}px ${SPACE.md}px`,
              borderBottom: `1px solid ${BORDER}`,
              color: PRIMARY,
              verticalAlign: 'top',
              fontSize: `${TYPE.body}px`,
              ...(numeric ? NUM_STYLE : {})
            }
          }, raw == null ? '' : String(raw));
        }))));
        children.push(h('div', {
          style: { overflowX: 'auto', border: `1px solid ${BORDER}`, borderRadius: `${RADIUS.md}px` }
        }, [h('table', { style: { width: '100%', borderCollapse: 'collapse' } }, [head, body])]));
        return h('div', { style: { display: 'flex', flexDirection: 'column', minWidth: '0' } }, children);
      };
    }
  }
});

const Callout = defineComponent({
  name: 'Callout',
  description: '展示一条强调提示，适合风险、结论或注意事项。',
  props: openUiSchemas.Callout,
  component: {
    props: ['props', 'renderNode'],
    setup(compProps) {
      return () => {
        const { title, text, tone = 'info' } = compProps.props || {};
        const c = toneOf(tone);
        return h('div', {
          style: {
            display: 'flex', gap: `${SPACE.sm}px`,
            padding: `${SPACE.md}px ${SPACE.lg}px`,
            borderRadius: `${RADIUS.md}px`,
            borderLeft: `3px solid ${c.solid}`,
            background: c.bg
          }
        }, [
          h('span', {
            style: { width: '7px', height: '7px', borderRadius: '50%', background: c.solid, flex: 'none', marginTop: '5px' }
          }),
          h('div', { style: { minWidth: '0' } }, [
            title ? h('div', { style: { fontSize: `${TYPE.body}px`, fontWeight: '650', color: c.fg } }, title) : null,
            h('div', {
              style: {
                marginTop: title ? '4px' : '0', fontSize: `${TYPE.body}px`,
                lineHeight: '1.65', color: PRIMARY
              }
            }, text || '')
          ])
        ]);
      };
    }
  }
});

const ActionList = defineComponent({
  name: 'ActionList',
  description: '展示一组可点击的后续动作按钮，点击会把 prompt 作为下一条用户消息发出。',
  props: openUiSchemas.ActionList,
  component: {
    props: ['props', 'renderNode'],
    setup(compProps) {
      const triggerAction = useTriggerAction();
      const streaming = useIsStreaming();
      return () => {
        const { title, options = [] } = compProps.props || {};
        const children = [];
        if (title) children.push(h('div', { style: { ...labelStyle, marginBottom: `${SPACE.sm}px` } }, title));
        children.push(h('div', {
          style: { display: 'flex', flexWrap: 'wrap', gap: `${SPACE.sm}px` }
        }, options.map((option, i) => {
          const primary = i === 0;
          return h('button', {
            type: 'button',
            disabled: !!streaming.value,
            style: {
              display: 'inline-flex', alignItems: 'center', gap: '5px',
              padding: '7px 13px',
              borderRadius: `${RADIUS.sm}px`,
              border: primary ? `1px solid ${SEMANTIC.accent.solid}` : `1px solid ${BORDER}`,
              background: primary ? SEMANTIC.accent.solid : 'var(--bg-primary, transparent)',
              color: primary ? '#fff' : PRIMARY,
              fontSize: `${TYPE.label}px`,
              fontWeight: primary ? '600' : '400',
              cursor: streaming.value ? 'not-allowed' : 'pointer',
              opacity: streaming.value ? '0.5' : '1'
            },
            onClick: () => {
              const params = {
                prompt: option.prompt,
                intent: option.intent || 'followup',
                connectorId: option.connectorId || '',
                records: Array.isArray(option.records) ? option.records : []
              };
              triggerAction(option.prompt, undefined, { type: 'ohino-followup', params });
            }
          }, [
            h('span', {}, option.label || option.prompt || ''),
            primary ? h('span', { style: { opacity: '0.8' } }, '→') : null
          ]);
        })));
        return h('div', { style: { display: 'flex', flexDirection: 'column' } }, children);
      };
    }
  }
});

const ProgressBar = defineComponent({
  name: 'ProgressBar',
  description: '展示完成率或占比进度条。',
  props: openUiSchemas.ProgressBar,
  component: {
    props: ['props', 'renderNode'],
    setup(compProps) {
      return () => {
        const p = compProps.props || {};
        const max = Number(p.max) > 0 ? Number(p.max) : 100;
        const raw = Number(p.value) || 0;
        const pct = Math.max(0, Math.min(100, (raw / max) * 100));
        const c = toneOf(p.tone === 'normal' ? 'accent' : p.tone);
        return h('div', { style: { ...panelStyle, minWidth: '0' } }, [
          h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: `${SPACE.sm}px` } }, [
            h('span', { style: labelStyle }, p.label || ''),
            h('span', { style: { ...numberStyle, fontSize: `${TYPE.h1}px`, fontWeight: '700', color: c.fg } }, `${Math.round(pct)}%`)
          ]),
          h('div', {
            style: {
              marginTop: `${SPACE.sm}px`, height: '8px', borderRadius: RADIUS.pill,
              background: 'var(--bg-hover, rgba(127,127,127,0.12))', overflow: 'hidden'
            }
          }, [
            h('div', { style: { width: `${pct}%`, height: '100%', borderRadius: RADIUS.pill, background: c.solid } })
          ]),
          p.note ? h('div', { style: { marginTop: '6px', fontSize: `${TYPE.caption}px`, color: TERTIARY } }, p.note) : null
        ]);
      };
    }
  }
});

function renderBarChart(p) {
  const { categories, series } = normalizeChartData(p.categories, p.series);
  if (!categories.length) return h('div', { style: labelStyle }, '暂无图表数据');
  const ceiling = niceMax(Math.max(1, ...series.flatMap(s => s.values)));
  const W = Math.max(320, categories.length * 58 + 56);
  const H = 176;
  const padL = 40; const padR = 14; const padT = 12; const padB = 32;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const band = plotW / categories.length;
  const maxBarW = 26;
  const barW = Math.max(6, Math.min(maxBarW, (band - 14) / series.length));
  const children = [];

  // 水平网格线与 Y 轴刻度
  for (let i = 0; i <= 4; i++) {
    const y = padT + (plotH / 4) * i;
    const value = ceiling * (1 - i / 4);
    children.push(h('line', {
      x1: String(padL), y1: String(y), x2: String(W - padR), y2: String(y),
      stroke: BORDER, 'stroke-width': '1',
      'stroke-dasharray': i === 4 ? '0' : '3 3', opacity: i === 4 ? '1' : '0.7'
    }));
    children.push(h('text', {
      x: String(padL - 7), y: String(y + 3), 'text-anchor': 'end',
      style: { fontSize: `${TYPE.caption}px`, fill: MUTED }
    }, formatTick(value)));
  }

  series.forEach((s, si) => {
    s.values.forEach((value, i) => {
      const barH = (value / ceiling) * plotH;
      const x = padL + i * band + (band - barW * series.length) / 2 + si * barW;
      const y = padT + plotH - barH;
      if (barH > 0) {
        children.push(h('rect', {
          x: String(x), y: String(y), width: String(barW - 2), height: String(barH),
          rx: '3', fill: CHART_COLORS[si % CHART_COLORS.length]
        }));
      }
      if (series.length === 1 && value > 0) {
        children.push(h('text', {
          x: String(x + (barW - 2) / 2), y: String(y - 4), 'text-anchor': 'middle',
          style: { fontSize: `${TYPE.caption}px`, fill: PRIMARY, fontVariantNumeric: 'tabular-nums' }
        }, formatTick(value)));
      }
    });
  });

  categories.forEach((cat, i) => {
    children.push(h('text', {
      x: String(padL + i * band + band / 2), y: String(H - 11), 'text-anchor': 'middle',
      style: { fontSize: `${TYPE.caption}px`, fill: MUTED }
    }, cat.length > 6 ? `${cat.slice(0, 5)}…` : cat));
  });

  return h('div', {}, [
    h('svg', {
      viewBox: `0 0 ${W} ${H}`,
      style: { width: '100%', height: '180px', display: 'block' },
      role: 'img', 'aria-label': '柱状图'
    }, children),
    renderLegend(series, categories)
  ]);
}

function renderLineChart(p) {
  const { categories, series } = normalizeChartData(p.categories, p.series);
  if (!categories.length) return h('div', { style: labelStyle }, '暂无图表数据');
  const values = series.flatMap(s => s.values);
  const rawMin = Math.min(0, ...values);
  const rawMax = Math.max(1, ...values);
  const floor = rawMin < 0 ? -niceMax(-rawMin) : 0;
  const ceiling = niceMax(rawMax);
  const W = 360; const H = 176;
  const padL = 40; const padR = 14; const padT = 12; const padB = 32;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const pointY = v => padT + plotH - ((v - floor) / (ceiling - floor)) * plotH;
  const pointX = i => padL + (categories.length === 1 ? plotW / 2 : (i / (categories.length - 1)) * plotW);
  const children = [];

  for (let i = 0; i <= 4; i++) {
    const y = padT + (plotH / 4) * i;
    const value = ceiling - ((ceiling - floor) / 4) * i;
    children.push(h('line', {
      x1: String(padL), y1: String(y), x2: String(W - padR), y2: String(y),
      stroke: BORDER, 'stroke-width': '1', 'stroke-dasharray': i === 4 ? '0' : '3 3'
    }));
    children.push(h('text', {
      x: String(padL - 7), y: String(y + 3), 'text-anchor': 'end',
      style: { fontSize: `${TYPE.caption}px`, fill: MUTED }
    }, formatTick(value)));
  }

  series.forEach((s, si) => {
    const color = CHART_COLORS[si % CHART_COLORS.length];
    children.push(h('polyline', {
      points: s.values.map((v, i) => `${pointX(i)},${pointY(v)}`).join(' '),
      fill: 'none', stroke: color, 'stroke-width': '2',
      'stroke-linejoin': 'round', 'stroke-linecap': 'round'
    }));
    s.values.forEach((v, i) => {
      children.push(h('circle', { cx: String(pointX(i)), cy: String(pointY(v)), r: '3.5', fill: color, stroke: 'var(--bg-primary, #fff)', 'stroke-width': '1.5' }));
    });
  });

  categories.forEach((cat, i) => {
    children.push(h('text', {
      x: String(pointX(i)), y: String(H - 11), 'text-anchor': 'middle',
      style: { fontSize: `${TYPE.caption}px`, fill: MUTED }
    }, cat.length > 6 ? `${cat.slice(0, 5)}…` : cat));
  });

  return h('div', {}, [
    h('svg', {
      viewBox: `0 0 ${W} ${H}`,
      style: { width: '100%', height: '180px', display: 'block' },
      role: 'img', 'aria-label': '折线图'
    }, children),
    renderLegend(series, categories)
  ]);
}

function renderDonutChart(p) {
  const { categories, series } = normalizeChartData(p.categories, p.series);
  const values = (series[0]?.values || []).map(v => Math.max(0, Number(v) || 0));
  const segs = donutSegments(values);
  if (!segs.length) return h('div', { style: labelStyle }, '暂无图表数据');
  const r = 44;
  const c = 2 * Math.PI * r;
  const center = 56;
  const total = values.reduce((a, b) => a + b, 0);
  const children = [];
  for (const [i, seg] of segs.entries()) {
    const len = (seg.percent / 100) * c;
    children.push(h('circle', {
      cx: String(center), cy: String(center), r: String(r), fill: 'none',
      stroke: CHART_COLORS[i % CHART_COLORS.length], 'stroke-width': '16',
      'stroke-dasharray': `${len} ${c - len}`,
      'stroke-dashoffset': String(-(seg.start / 360) * c),
      transform: `rotate(-90 ${center} ${center})`
    }));
  }
  children.push(h('text', {
    x: String(center), y: String(center - 2), 'text-anchor': 'middle',
    style: { fontSize: `${TYPE.h1}px`, fontWeight: '700', fill: PRIMARY, fontVariantNumeric: 'tabular-nums' }
  }, formatTick(total)));
  children.push(h('text', {
    x: String(center), y: String(center + 14), 'text-anchor': 'middle',
    style: { fontSize: `${TYPE.caption}px`, fill: MUTED }
  }, '合计'));

  const legend = categories.slice(0, values.length).map((cat, i) => h('div', {
    style: { display: 'flex', alignItems: 'center', gap: '6px', fontSize: `${TYPE.body}px`, color: PRIMARY }
  }, [
    h('span', { style: { width: '9px', height: '9px', borderRadius: '2px', background: CHART_COLORS[i % CHART_COLORS.length], flex: 'none' } }),
    h('span', { style: { flex: '1' } }, cat),
    h('span', { style: { color: MUTED, fontVariantNumeric: 'tabular-nums' } }, `${Math.round(segs[i].percent)}%`)
  ]));

  return h('div', { style: { display: 'flex', alignItems: 'center', gap: `${SPACE.lg}px`, flexWrap: 'wrap' } }, [
    h('svg', { viewBox: '0 0 112 112', style: { width: '112px', height: '112px', flex: 'none' }, role: 'img', 'aria-label': '环形图' }, children),
    h('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px', minWidth: '120px', flex: '1' } }, legend)
  ]);
}

const Chart = defineComponent({
  name: 'Chart',
  description: '展示柱状图、折线图或环形占比图。',
  props: openUiSchemas.Chart,
  component: {
    props: ['props', 'renderNode'],
    setup(compProps) {
      return () => {
        const p = compProps.props || {};
        const body = p.type === 'line' ? renderLineChart(p) : p.type === 'donut' ? renderDonutChart(p) : renderBarChart(p);
        return h('div', { style: { ...panelStyle, minWidth: '0' } }, [
          p.title ? h('div', {
            style: { fontSize: `${TYPE.h2}px`, fontWeight: '650', marginBottom: `${SPACE.md}px`, color: PRIMARY }
          }, p.title) : null,
          body
        ]);
      };
    }
  }
});

const StatGrid = defineComponent({
  name: 'StatGrid',
  description: '并排展示多个指标卡。',
  props: openUiSchemas.StatGrid,
  component: {
    props: ['props', 'renderNode'],
    setup(compProps) {
      return () => {
        const cards = Array.isArray(compProps.props?.cards) ? compProps.props.cards.slice(0, 4) : [];
        if (!cards.length) return null;
        return h('div', {
          style: {
            display: 'grid',
            gridTemplateColumns: `repeat(${Math.min(4, Math.max(1, cards.length))}, minmax(0, 1fr))`,
            gap: '0',
            border: `1px solid ${BORDER}`,
            borderRadius: `${RADIUS.md}px`,
            overflow: 'hidden'
          }
        }, cards.map((c, i) => h('div', {
          style: {
            padding: `${SPACE.md}px ${SPACE.lg}px`,
            minWidth: '0',
            borderRight: i === cards.length - 1 ? 'none' : `1px solid ${BORDER}`
          }
        }, [
          h('div', { style: { ...labelStyle, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' } }, String(c?.label ?? '')),
          h('div', {
            style: { marginTop: '7px', ...numberStyle, fontSize: `${TYPE.display}px`, fontWeight: '700', color: PRIMARY, wordBreak: 'break-all' }
          }, String(c?.value ?? '')),
          c?.note ? h('div', { style: { marginTop: '5px', fontSize: `${TYPE.caption}px`, color: TERTIARY } }, String(c.note)) : null
        ])));
      };
    }
  }
});

const Timeline = defineComponent({
  name: 'Timeline',
  description: '按时间顺序展示事件节点。',
  props: openUiSchemas.Timeline,
  component: {
    props: ['props', 'renderNode'],
    setup(compProps) {
      return () => {
        const p = compProps.props || {};
        const items = Array.isArray(p.items) ? p.items.slice(0, 8) : [];
        const children = [];
        if (p.title) children.push(h('div', {
          style: { fontSize: `${TYPE.h2}px`, fontWeight: '650', marginBottom: `${SPACE.md}px`, color: PRIMARY }
        }, p.title));
        children.push(h('div', { style: { display: 'flex', flexDirection: 'column', marginLeft: '5px' } }, items.map((item, i) => h('div', {
          style: { display: 'flex', gap: `${SPACE.md}px`, position: 'relative', paddingBottom: i === items.length - 1 ? '0' : `${SPACE.lg}px` }
        }, [
          h('div', { style: { display: 'flex', flexDirection: 'column', alignItems: 'center', flex: 'none', width: '12px' } }, [
            h('span', {
              style: {
                width: '11px', height: '11px', borderRadius: '50%',
                background: 'var(--bg-primary, #fff)', border: `2.5px solid ${SEMANTIC.accent.solid}`,
                marginTop: '2px', flex: 'none'
              }
            }),
            i < items.length - 1 ? h('span', { style: { width: '1px', flex: '1', background: BORDER, marginTop: '3px' } }) : null
          ]),
          h('div', { style: { minWidth: '0', flex: '1' } }, [
            h('div', { style: { ...labelStyle, fontVariantNumeric: 'tabular-nums' } }, String(item?.time ?? '')),
            h('div', { style: { fontSize: `${TYPE.body}px`, fontWeight: '600', color: PRIMARY, marginTop: '2px' } }, String(item?.title ?? '')),
            item?.detail ? h('div', { style: { fontSize: `${TYPE.label}px`, color: MUTED, marginTop: '3px', lineHeight: '1.6' } }, String(item.detail)) : null
          ])
        ]))));
        return h('div', { style: { ...panelStyle, minWidth: '0' } }, children);
      };
    }
  }
});

const KeyValueList = defineComponent({
  name: 'KeyValueList',
  description: '展示字段名与字段值的清单。',
  props: openUiSchemas.KeyValueList,
  component: {
    props: ['props', 'renderNode'],
    setup(compProps) {
      return () => {
        const p = compProps.props || {};
        const items = Array.isArray(p.items) ? p.items.slice(0, 10) : [];
        const children = [];
        if (p.title) children.push(h('div', {
          style: { fontSize: `${TYPE.h2}px`, fontWeight: '650', marginBottom: `${SPACE.sm}px`, color: PRIMARY }
        }, p.title));
        children.push(h('div', {}, items.map((item, i) => h('div', {
          style: {
            display: 'flex', gap: `${SPACE.md}px`, alignItems: 'baseline',
            padding: `${SPACE.sm}px 0`,
            borderBottom: i === items.length - 1 ? 'none' : `1px solid ${BORDER}`
          }
        }, [
          h('span', { style: { flex: '0 0 36%', color: MUTED, fontSize: `${TYPE.body}px`, wordBreak: 'break-all' } }, String(item?.label ?? '')),
          h('span', {
            style: {
              flex: '1', minWidth: '0', wordBreak: 'break-all', fontSize: `${TYPE.body}px`,
              color: toneOf(item?.tone).fg,
              fontWeight: item?.tone && item.tone !== 'normal' ? '600' : '400'
            }
          }, String(item?.value ?? ''))
        ]))));
        return h('div', { style: { ...panelStyle, minWidth: '0' } }, children);
      };
    }
  }
});

const BadgeRow = defineComponent({
  name: 'BadgeRow',
  description: '展示一组状态标签。',
  props: openUiSchemas.BadgeRow,
  component: {
    props: ['props', 'renderNode'],
    setup(compProps) {
      return () => {
        const p = compProps.props || {};
        const badges = Array.isArray(p.badges) ? p.badges.slice(0, 8) : [];
        const children = [];
        if (p.title) children.push(h('div', { style: { ...labelStyle, marginBottom: `${SPACE.sm}px` } }, p.title));
        children.push(h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '6px' } }, badges.map(b => {
          const c = toneOf(b?.tone);
          return h('span', {
            style: {
              padding: '4px 10px', borderRadius: RADIUS.pill,
              fontSize: `${TYPE.label}px`, fontWeight: '600',
              border: `1px solid ${c.line}`, color: c.fg, background: c.bg
            }
          }, String(b?.text ?? ''));
        })));
        return h('div', { style: { display: 'flex', flexDirection: 'column', minWidth: '0' } }, children);
      };
    }
  }
});

const FilterChips = defineComponent({
  name: 'FilterChips',
  description: '展示当前口径与状态标签，selected 对应的标签高亮。',
  props: openUiSchemas.FilterChips,
  component: {
    props: ['props', 'renderNode'],
    setup(compProps) {
      return () => {
        const p = compProps.props || {};
        const chips = Array.isArray(p.chips) ? p.chips.slice(0, 6) : [];
        const selected = String(p.selected ?? '');
        const children = [];
        if (p.title) children.push(h('div', { style: { ...labelStyle, marginBottom: `${SPACE.sm}px` } }, p.title));
        children.push(h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '6px' } }, chips.map(chip => {
          const active = String(chip?.value ?? '') === selected;
          const c = active ? SEMANTIC.accent : SEMANTIC.neutral;
          return h('span', {
            style: {
              padding: '4px 10px', borderRadius: RADIUS.pill,
              fontSize: `${TYPE.label}px`, fontWeight: active ? '600' : '400',
              border: `1px solid ${c.line}`, color: c.fg, background: c.bg
            }
          }, String(chip?.label ?? chip?.value ?? ''));
        })));
        return h('div', { style: { display: 'flex', flexDirection: 'column', minWidth: '0' } }, children);
      };
    }
  }
});

const Stack = defineComponent({
  name: 'Stack',
  description: '根容器，按顺序纵向排列所有 UI 区块。每次回答必须只输出一个 root = Stack(...)。',
  props: openUiSchemas.Stack,
  component: {
    // Renderer 以 { props, renderNode } 形式传参（见 vue-lang RenderNode），
    // 必须声明运行时 props，否则落在 $attrs，setup 拿不到 props 导致整块渲染为空。
    props: ['props', 'renderNode'],
    setup(compProps) {
      const renderNode = useRenderNode();
      return () => h('div', { style: reportSurface },
        (compProps.props.blocks || []).map(block => renderNode(block) || null));
    }
  }
});

export const ohinoOpenUiLibrary = createLibrary({
  root: 'Stack',
  components: [
    Stack, TextContent, Heading, StatCard, StatGrid, DataTable, Callout, ActionList,
    ProgressBar, Chart, Timeline, KeyValueList, BadgeRow, FilterChips
  ]
});
