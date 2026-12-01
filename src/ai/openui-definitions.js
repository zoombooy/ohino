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

const ReportRecordSchema = z.object({
  billId: z.string().describe('报工单据 ID，必须来自工具返回的真实结果，不得编造'),
  date: z.string().describe('报工日期，格式 YYYY-MM-DD'),
  hours: z.string().describe('工时，默认填 "8"'),
  content: z.string().describe('工作内容，例如「日常开发」')
});

const ActionOptionSchema = z.object({
  label: z.string().describe('按钮上显示的文字'),
  prompt: z.string().describe('followup 动作点击后作为下一条用户消息发出的完整中文指令'),
  intent: z.enum(['followup', 'submit_report', 'workbench_capability']).optional().describe('followup=发消息继续对话（默认）；submit_report=生成报工待审批动作；workbench_capability=调用工作台系统已确认画像里的一个能力'),
  connectorId: z.string().optional().describe('intent=submit_report / workbench_capability 时必填：工作台系统 ID，来自工具调用参数'),
  capabilityId: z.string().optional().describe('intent=workbench_capability 时必填：能力 ID，必须来自 get_workbench_capabilities 返回的真实能力，不得编造'),
  records: z.array(ReportRecordSchema).optional().describe('intent=submit_report 时必填：来自查询结果的真实待报工记录')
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
  '## 最高优先级：先判断问题是否适合结构化展示',
  '- 若用户要的是原理解释、长篇推理、文章写作、润色翻译或代码实现，直接用中文正常回答；不要输出 root 赋值，不要输出任何 OpenUI Lang 片段。',
  '- 严禁把一段长文本拆成大量 TextContent / Heading 组件；Stack 中最多放 6 个区块，超过视为错误并会被丢弃。',
  '- 只有适合用表格、指标卡、清单、对比展示的问题，才按下面的协议输出。',
  '',
  '## 本次回答的输出协议',
  '- 当问题适合结构化展示时，必须只输出 OpenUI Lang，不要输出 Markdown、代码块标记、解释性前后缀或寒暄。',
  '- 绝对禁止在 root 前输出任何文字，包括「我先查一下……」「好的，我来帮你……」这类过渡语；第一个字符必须是 `root`。',
  '- 第一行必须是 `root = Stack(...)`，整个回答只能有一个 root 赋值，且根组件只能是 Stack。',
  '- 只能使用上面声明过的组件；不要发明组件名，不要引用外部文件、HTML、CSS 或脚本。',
  '- 优先把结果做成表格、指标卡或提示块；纯文本只作为补充说明，不要输出大段连续文字。',
  '- 需要给用户下一步操作时，使用 ActionList；每个 prompt 写成用户可以直接发送的中文指令。',
  '',
  '## 语法硬性约束（违反会直接导致渲染降级）',
  '- 组件一律用位置参数，禁止命名参数：写 `Heading("标题", "h2")`，不要写 `Heading(text="标题")`。',
  '- 对象字面量的键后用冒号：`{ key: "date", title: "日期" }`；禁止 `key="date"` 这种赋值写法。',
  '- 数组直接内联即可；若使用中间变量，每个变量都必须被引用。',
  '- 输出结束前逐个检查括号：每个 `(` 有 `)`、每个 `[` 有 `]`、每个 `{` 有 `}`。括号不闭合会直接导致渲染降级，这是最常见的错误。',
  '- 每个组件的参数个数固定，多传参数会被丢弃并导致校验失败。',
  '- Stack 内最多 6 个区块、DataTable 最多 20 行；宁可精简也不要堆砌，输出过长会被判为非法并降级。',
  '',
  '## 报工查询场景的固定模板',
  '- 调用 query_workbench_report 拿到待报工日后，依次输出：Heading 标题、StatCard（待报工天数）、DataTable（列至少含日期与单据 ID）、ActionList。',
  '- DataTable 每行必须是真实数据：date 与 billId 取自工具返回，不得编造日期、单据 ID 或系统 ID。',
  '- 字段名大小写必须精确：是 `billId`（大写 I），不要写成 `billid` 或 `billID`；写错会导致整段渲染失败。',
  '- 「生成报工审批」按钮用 intent="submit_report"，connectorId 填工具调用时的系统 ID，records 逐条取自表格真实行（hours 用 "8"，content 用 "日常开发"）。该按钮只生成本地待审批动作，不会写入第三方系统。',
  '- 可照抄这个结构（替换成真实值）：',
  '  root = Stack([h, s, t, a])',
  '  h = Heading("最近一周待报工", "h2")',
  '  s = StatCard("待报工天数", "5 天", "截止 2026-12-07")',
  '  t = DataTable("明细", [{ key: "date", title: "日期" }, { key: "billId", title: "单据 ID" }], [{ date: "2026-12-07", billId: "16027174" }])',
  '  a = ActionList("下一步", [{ label: "生成报工审批", prompt: "生成这 5 天的报工审批", intent: "submit_report", connectorId: "<系统ID>", records: [{ billId: "16027174", date: "2026-12-07", hours: "8", content: "日常开发" }] }])',
  '- 若查询失败、没有真实 billId 或没有拿到系统 ID，不要输出提交动作；只用 Callout 如实说明原因。',
  '',
  '## 工作台能力画像场景',
  '- 调用 get_workbench_capabilities 拿到某系统已确认的能力清单后，若用户要执行其中某个能力，可用 ActionList 的 intent="workbench_capability"，connectorId 填系统 ID，capabilityId 填能力清单里的真实 ID（不得编造）。',
  '- capabilityId 必须逐字取自 get_workbench_capabilities 的输出；写操作能力只会生成待审批动作，不会写入第三方系统，需在文字里如实告知用户。',
  '- 不能凭空构造 capabilityId；画像里没有的能力不要输出该 intent。',
  '',
  '- 再次强调：不适合结构化展示时按第一节直接纯文本回答；不要为了凑协议而生成大量组件，也不要混入半截 OpenUI Lang。'
].join('\n');

export const OPENUI_SYSTEM_PROMPT = generateSystemPrompt({
  library: openUiLibrarySpec,
  promptOptions: {
    preamble: '下面是 o-hino 本次回答允许使用的 UI 组件协议。',
    additionalRules: [
      '每次输出必须从 root 赋值开始，root 之前不得有任何文字（含中文过渡语），且根组件只能是 Stack。',
      '字段名大小写严格：billId 不能写成 billid。',
      '所有字符串使用双引号，对象键使用合法标识符或字符串。',
      '组件调用只用位置参数，禁止 title="..." 这类命名参数。',
      '对象字面量写成 { key: "date", title: "日期" }，键与值之间用冒号，禁止 key="date"。',
      '定义的中间变量必须被后续语句引用，否则会被丢弃。'
    ]
  }
}) + OUTPUT_RULES;

export function buildGenerativeUiPrompt(enabled) {
  return enabled ? `\n\n${OPENUI_SYSTEM_PROMPT}` : '';
}
