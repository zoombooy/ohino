/**
 * o-hino 的 OpenUI Lang Vue 组件库。
 * schema 与 src/ai/openui-definitions.js 共用，主进程据此生成系统提示词。
 */
import { h } from 'vue';
import { createLibrary, defineComponent, useIsStreaming, useRenderNode, useTriggerAction } from '@openuidev/vue-lang';
import { openUiSchemas } from './openui-definitions';

const cardStyle = {
  padding: '10px 12px',
  borderRadius: '10px',
  border: '1px solid var(--border-color)',
  background: 'var(--bg-secondary, rgba(127,127,127,0.04))'
};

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
        style: { margin: '0', lineHeight: '1.65', color: 'var(--text-primary)' }
      }, compProps.props.text || '');
    }
  }
});

const Heading = defineComponent({
  name: 'Heading',
  description: '展示一个区块标题。',
  props: openUiSchemas.Heading,
  component: {
    // Renderer 以 { props, renderNode } 形式传参（见 vue-lang RenderNode），
    // 必须声明运行时 props，否则落在 $attrs，setup 拿不到 props 导致整块渲染为空。
    props: ['props', 'renderNode'],
    setup(compProps) {
      return () => h(compProps.props.level === 'h2' ? 'h2' : 'h3', {
        style: { margin: '2px 0 0', fontSize: compProps.props.level === 'h2' ? '16px' : '14px', fontWeight: '600', color: 'var(--text-primary)' }
      }, compProps.props.text || '');
    }
  }
});

const StatCard = defineComponent({
  name: 'StatCard',
  description: '展示一个关键指标卡片，适合数量、日期、金额等短值。',
  props: openUiSchemas.StatCard,
  component: {
    // Renderer 以 { props, renderNode } 形式传参（见 vue-lang RenderNode），
    // 必须声明运行时 props，否则落在 $attrs，setup 拿不到 props 导致整块渲染为空。
    props: ['props', 'renderNode'],
    setup(compProps) {
      return () => h('div', { style: { ...cardStyle, minWidth: '0' } }, [
        h('div', { style: { fontSize: '12px', color: 'var(--text-secondary)' } }, compProps.props.label || ''),
        h('div', { style: { marginTop: '4px', fontSize: '18px', fontWeight: '650', color: 'var(--text-primary)' } }, compProps.props.value || ''),
        compProps.props.note ? h('div', { style: { marginTop: '3px', fontSize: '12px', color: 'var(--text-tertiary, var(--text-secondary))' } }, compProps.props.note) : null
      ]);
    }
  }
});

const DataTable = defineComponent({
  name: 'DataTable',
  description: '展示结构化表格，适合列表、对比、明细数据。',
  props: openUiSchemas.DataTable,
  component: {
    // Renderer 以 { props, renderNode } 形式传参（见 vue-lang RenderNode），
    // 必须声明运行时 props，否则落在 $attrs，setup 拿不到 props 导致整块渲染为空。
    props: ['props', 'renderNode'],
    setup(compProps) {
      return () => {
        const { title, columns = [], rows = [] } = compProps.props;
        const children = [];
        if (title) children.push(h('div', { style: { fontSize: '13px', fontWeight: '600', marginBottom: '6px', color: 'var(--text-primary)' } }, title));
        children.push(h('div', { style: { overflowX: 'auto', border: '1px solid var(--border-color)', borderRadius: '10px' } }, [
          h('table', { style: { width: '100%', borderCollapse: 'collapse', fontSize: '13px' } }, [
            h('thead', {}, [
              h('tr', {}, columns.map(col => h('th', {
                style: { padding: '7px 10px', textAlign: 'left', whiteSpace: 'nowrap', background: 'var(--bg-secondary, rgba(127,127,127,0.05))', borderBottom: '1px solid var(--border-color)', color: 'var(--text-secondary)', fontWeight: '600' }
              }, col.title || col.key || '')))
            ]),
            h('tbody', {}, rows.map(row => h('tr', {}, columns.map(col => h('td', {
              style: { padding: '7px 10px', borderBottom: '1px solid var(--border-color)', color: 'var(--text-primary)', verticalAlign: 'top' }
            }, row?.[col.key] == null ? '' : String(row[col.key]))))))
          ])
        ]));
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
    // Renderer 以 { props, renderNode } 形式传参（见 vue-lang RenderNode），
    // 必须声明运行时 props，否则落在 $attrs，setup 拿不到 props 导致整块渲染为空。
    props: ['props', 'renderNode'],
    setup(compProps) {
      const toneColors = {
        info: '#3b82f6',
        success: '#10b981',
        warning: '#f59e0b'
      };
      return () => {
        const { title, text, tone = 'info' } = compProps.props;
        const color = toneColors[tone] || toneColors.info;
        return h('div', {
          style: {
            padding: '9px 12px',
            borderRadius: '10px',
            borderLeft: `3px solid ${color}`,
            background: 'var(--bg-secondary, rgba(127,127,127,0.04))'
          }
        }, [
          title ? h('div', { style: { fontSize: '13px', fontWeight: '600', color: 'var(--text-primary)' } }, title) : null,
          h('div', { style: { marginTop: title ? '3px' : '0', fontSize: '13px', lineHeight: '1.6', color: 'var(--text-secondary)' } }, text || '')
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
    // Renderer 以 { props, renderNode } 形式传参（见 vue-lang RenderNode），
    // 必须声明运行时 props，否则落在 $attrs，setup 拿不到 props 导致整块渲染为空。
    props: ['props', 'renderNode'],
    setup(compProps) {
      const triggerAction = useTriggerAction();
      const streaming = useIsStreaming();
      return () => {
        const { title, options = [] } = compProps.props;
        const children = [];
        if (title) children.push(h('div', { style: { fontSize: '12px', color: 'var(--text-secondary)', marginBottom: '6px' } }, title));
        children.push(h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '8px' } }, options.map(option => h('button', {
          type: 'button',
          disabled: !!streaming.value,
          style: {
            padding: '5px 11px',
            borderRadius: '999px',
            border: '1px solid var(--border-color)',
            background: 'var(--bg-primary)',
            color: 'var(--text-primary)',
            fontSize: '12px',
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
        }, option.label || option.prompt || ''))));
        return h('div', { style: { display: 'flex', flexDirection: 'column' } }, children);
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
      return () => h('div', { style: { display: 'flex', flexDirection: 'column', gap: '10px', width: '100%', minWidth: '0' } },
        (compProps.props.blocks || []).map(block => renderNode(block) || null));
    }
  }
});

export const ohinoOpenUiLibrary = createLibrary({
  root: 'Stack',
  components: [Stack, TextContent, Heading, StatCard, DataTable, Callout, ActionList]
});
