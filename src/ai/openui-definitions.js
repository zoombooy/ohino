/**
 * OpenUI Lang 组件契约（Node 端安全，可在主进程里生成系统提示词）。
 *
 * 这里只放 schema 与描述，不引入 Vue / .vue 文件；浏览器端会复用同一批 schema
 * 挂上真实 Vue 渲染器。这样主进程和渲染进程看到的是同一套组件白名单。
 */
import { z } from 'zod/v4';
import { createLibrary, defineComponent, generateSystemPrompt } from '@openuidev/lang-core';

const TextContentSchema = z.object({
  text: z.string().describe('正文文字，简洁完整的一句话或一段话')
});

const HeadingSchema = z.object({
  text: z.string().describe('标题文字'),
  level: z.enum(['h2', 'h3']).optional().describe('标题级别，默认 h3')
});

const StatCardSchema = z.object({
  label: z.string().describe('指标名称，例如「待报工天数」'),
  value: z.string().describe('指标值，例如「5 天」'),
  note: z.string().optional().describe('补充说明，可省略')
});

const TableColumnSchema = z.object({
  key: z.string().describe('对应 rows 里的字段名'),
  title: z.string().describe('表格列标题')
});

const DataTableSchema = z.object({
  title: z.string().optional().describe('表格标题，可省略'),
  columns: z.array(TableColumnSchema).describe('列定义，最多 8 列'),
  rows: z.array(z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()]))).describe('数据行，最多 20 行')
});

const CalloutSchema = z.object({
  title: z.string().optional().describe('提示标题，可省略'),
  text: z.string().describe('提示正文'),
  tone: z.enum(['info', 'success', 'warning']).optional().describe('语气，默认 info')
});

const ActionOptionSchema = z.object({
  label: z.string().describe('按钮上显示的文字'),
  prompt: z.string().describe('点击后作为下一条用户消息发出的完整提示词')
});

const ActionListSchema = z.object({
  title: z.string().optional().describe('动作区标题，可省略'),
  options: z.array(ActionOptionSchema).describe('可点击的后续动作，最多 5 个')
});

const noRenderer = () => null;

const TextContent = defineComponent({
  name: 'TextContent',
  description: '展示一段正文文字。用于解释结论、补充说明。',
  props: TextContentSchema,
  component: noRenderer
});

const Heading = defineComponent({
  name: 'Heading',
  description: '展示一个区块标题。',
  props: HeadingSchema,
  component: noRenderer
});

const StatCard = defineComponent({
  name: 'StatCard',
  description: '展示一个关键指标卡片，适合数量、日期、金额等短值。',
  props: StatCardSchema,
  component: noRenderer
});

const DataTable = defineComponent({
  name: 'DataTable',
  description: '展示结构化表格，适合列表、对比、明细数据。',
  props: DataTableSchema,
  component: noRenderer
});

const Callout = defineComponent({
  name: 'Callout',
  description: '展示一条强调提示，适合风险、结论或注意事项。',
  props: CalloutSchema,
  component: noRenderer
});

const ActionList = defineComponent({
  name: 'ActionList',
  description: '展示一组可点击的后续动作按钮，点击会把 prompt 作为下一条用户消息发出。',
  props: ActionListSchema,
  component: noRenderer
});

const StackSchema = z.object({
  blocks: z.array(z.union([
    TextContent.ref,
    Heading.ref,
    StatCard.ref,
    DataTable.ref,
    Callout.ref,
    ActionList.ref
  ])).describe('按展示顺序排列的 UI 区块，最多 8 个')
});

const Stack = defineComponent({
  name: 'Stack',
  description: '根容器，按顺序纵向排列所有 UI 区块。每次回答必须只输出一个 root = Stack(...)。',
  props: StackSchema,
  component: noRenderer
});

export const openUiSchemas = {
  Stack: StackSchema,
  TextContent: TextContentSchema,
  Heading: HeadingSchema,
  StatCard: StatCardSchema,
  DataTable: DataTableSchema,
  Callout: CalloutSchema,
  ActionList: ActionListSchema
};

const library = createLibrary({
  root: 'Stack',
  components: [Stack, TextContent, Heading, StatCard, DataTable, Callout, ActionList]
});

export const openUiLibrarySpec = library.toSpec();

const OUTPUT_RULES = [
  '',
  '## 本次回答的输出协议（最高优先级）',
  '- 用户已开启「生成式 UI」。本次回答必须只输出 OpenUI Lang，不要输出 Markdown、代码块标记、解释性前后缀或寒暄。',
  '- 第一行必须是 `root = Stack(...)`，整个回答只能有一个 root 赋值。',
  '- 只能使用上面声明过的组件；不要发明组件名，不要引用外部文件、HTML、CSS 或脚本。',
  '- 优先把结果做成表格、指标卡或提示块；纯文本只作为补充说明，不要输出大段连续文字。',
  '- 需要给用户下一步操作时，使用 ActionList；每个 prompt 写成用户可以直接发送的中文指令。',
  '- 如果问题确实不适合结构化展示（例如闲聊或需要长篇推理），仍可正常用中文回答，但不要混入半截 OpenUI Lang。'
].join('\n');

export const OPENUI_SYSTEM_PROMPT = generateSystemPrompt({
  library: openUiLibrarySpec,
  promptOptions: {
    preamble: '下面是 o-hino 本次回答允许使用的 UI 组件协议。',
    additionalRules: [
      '每次输出必须从 root 赋值开始。',
      '所有字符串使用双引号，对象键使用合法标识符或字符串。',
      '定义的中间变量必须被后续语句引用，否则会被丢弃。'
    ]
  }
}) + OUTPUT_RULES;

export function buildGenerativeUiPrompt(enabled) {
  return enabled ? `\n\n${OPENUI_SYSTEM_PROMPT}` : '';
}
