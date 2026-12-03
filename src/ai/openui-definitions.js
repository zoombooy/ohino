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

// ── 富展示组件 ──────────────────────────────────────────────────────────────
// 所有组件都接受普通字面量或引用，因此可以在 DSL 里和 @Filter/@Sort/@Sum 组合。
// 图表用纯 SVG/CSS 绘制（不引入 ECharts 等重型依赖），保证离线桌面端可用。

const ProgressBarSchema = z.object({
  label: z.string().describe('进度名称，例如「本月派工率」'),
  value: z.number().describe('当前值（数字，与 max 同单位），例如 85'),
  max: z.number().optional().describe('最大值，默认 100'),
  note: z.string().optional().describe('补充说明，可省略'),
  tone: z.enum(['info', 'success', 'warning']).optional().describe('语气色，默认 info')
});

const ChartSeriesSchema = z.object({
  name: z.string().describe('系列名称，例如「已派工」'),
  values: z.array(z.number()).describe('各分类对应的数值，顺序与 categories 一致')
});

const ChartSchema = z.object({
  title: z.string().optional().describe('图表标题，可省略'),
  type: z.enum(['bar', 'line', 'donut']).describe('图表类型：bar 柱状、line 折线、donut 环形占比'),
  categories: z.array(z.string()).describe('分类名称数组，例如 ["禅城", "南海", "顺德"]'),
  series: z.array(ChartSeriesSchema).describe('数据系列，单系列最稳妥，最多 2 个'),
  unit: z.string().optional().describe('数值单位，例如 "%" 或 "户"，默认不显示')
});

// 注意：这里必须用独立的 plain object，不能用 StatCard.ref / StatCardSchema，
// 否则 parser 会要求传入 StatCard 组件调用而不是 { label, value } 字面量。
const StatGridItemSchema = z.object({
  label: z.string().describe('指标名称'),
  value: z.string().describe('指标值'),
  note: z.string().optional().describe('补充说明，可省略')
});

const StatGridSchema = z.object({
  cards: z.array(StatGridItemSchema).describe('指标卡数组，2 到 4 个，每项含 label 与 value')
});

const TimelineItemSchema = z.object({
  time: z.string().describe('时间点，例如「2026-12-01」或「第 1 周」'),
  title: z.string().describe('该时间点的事件标题'),
  detail: z.string().optional().describe('事件说明，可省略')
});

const TimelineSchema = z.object({
  title: z.string().optional().describe('时间线标题，可省略'),
  items: z.array(TimelineItemSchema).describe('时间线节点，按时间顺序，最多 8 个')
});

const KeyValueSchema = z.object({
  label: z.string().describe('字段名称'),
  value: z.string().describe('字段值'),
  tone: z.enum(['normal', 'warning', 'success']).optional().describe('值的语气色，默认 normal')
});

const KeyValueListSchema = z.object({
  title: z.string().optional().describe('列表标题，可省略'),
  items: z.array(KeyValueSchema).describe('键值对数组，最多 10 项')
});

const BadgeSchema = z.object({
  text: z.string().describe('标签文字'),
  tone: z.enum(['info', 'success', 'warning', 'danger']).optional().describe('标签语气色，默认 info')
});

const BadgeRowSchema = z.object({
  title: z.string().optional().describe('标签行标题，可省略'),
  badges: z.array(BadgeSchema).describe('标签数组，最多 8 个')
});

// 当前 vue-lang 0.4.2 的 reactive 写回链路不完整（组件拿不到 state store），
// 因此 FilterChips 只做静态状态展示，不承诺点击写回 $state；真正的筛选由 @Filter
// 在渲染时对工具数据做派生计算。selected 用普通 string，避免传入 reactive 标记对象。
const FilterChipSchema = z.object({
  label: z.string().describe('筛选项显示文字'),
  value: z.string().describe('该筛选项对应的值')
});

const FilterChipsSchema = z.object({
  title: z.string().optional().describe('状态标签区标题，可省略'),
  chips: z.array(FilterChipSchema).describe('状态项数组，最多 6 个'),
  selected: z.string().optional().describe('当前选中的值，与 chips 的 value 对应，用于高亮')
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

const defineUi = (name, description, schema) => defineComponent({
  name,
  description,
  props: schema,
  component: noRenderer
});

const ProgressBar = defineUi('ProgressBar', '展示完成率或占比进度条，适合派工率、完成率、达成率。', ProgressBarSchema);
const Chart = defineUi('Chart', '展示柱状图、折线图或环形占比图，适合分组对比、趋势、构成分析。', ChartSchema);
const StatGrid = defineUi('StatGrid', '并排展示 2 到 4 个关键指标卡，适合一屏给出多个汇总数字。', StatGridSchema);
const Timeline = defineUi('Timeline', '按时间顺序展示事件节点，适合检查计划进度、历史沿革。', TimelineSchema);
const KeyValueList = defineUi('KeyValueList', '展示字段名与字段值的清单，适合明细属性、核查结论。', KeyValueListSchema);
const BadgeRow = defineUi('BadgeRow', '展示一组状态标签，适合风险等级、状态分类、关键标记。', BadgeRowSchema);
const FilterChips = defineUi('FilterChips', '一组带高亮的状态标签，用于展示当前口径、筛选条件或分类标记。', FilterChipsSchema);

const StackSchema = z.object({
  blocks: z.array(z.union([
    TextContent.ref,
    Heading.ref,
    StatCard.ref,
    StatGrid.ref,
    DataTable.ref,
    Callout.ref,
    ActionList.ref,
    ProgressBar.ref,
    Chart.ref,
    Timeline.ref,
    KeyValueList.ref,
    BadgeRow.ref,
    FilterChips.ref
  ])).describe('按展示顺序排列的 UI 区块，最多 8 个')
});

const Stack = defineComponent({
  name: 'Stack',
  description: '根容器，按顺序纵向排列所有 UI 区块。每次回答必须只输出一个 root = Stack(...)。',
  props: StackSchema,
  component: noRenderer
});

const allComponents = [
  Stack, TextContent, Heading, StatCard, StatGrid, DataTable, Callout,
  ActionList, ProgressBar, Chart, Timeline, KeyValueList, BadgeRow, FilterChips
];

export const openUiSchemas = {
  Stack: StackSchema,
  TextContent: TextContentSchema,
  Heading: HeadingSchema,
  StatCard: StatCardSchema,
  StatGrid: StatGridSchema,
  DataTable: DataTableSchema,
  Callout: CalloutSchema,
  ActionList: ActionListSchema,
  ProgressBar: ProgressBarSchema,
  Chart: ChartSchema,
  Timeline: TimelineSchema,
  KeyValueList: KeyValueListSchema,
  BadgeRow: BadgeRowSchema,
  FilterChips: FilterChipsSchema
};

const library = createLibrary({ root: 'Stack', components: allComponents });

// parser 用的规格：不含 toolCalls/bindings，避免把模型输出当成可执行程序校验。
export const openUiLibrarySpec = library.toSpec();

// 生成系统提示词用的规格：打开 bindings 让模型学会 @Filter/@Sort/@Sum/@Each 与 $state，
// 但**保持 toolCalls 关闭**——Query()/Mutation() 会触发工具执行，桌面端一律不允许模型绕过审批。
export const openUiPromptSpec = { ...openUiLibrarySpec, bindings: true, toolCalls: false };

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
  '## 富展示组件的选用',
  '- 有完成率/占比且只有一个数字，用 ProgressBar(label, value, max, note, tone)。',
  '- 有分组对比、趋势或构成且数据成组，用 Chart(title, type, categories, series, unit)；type 只能是 "bar"、"line"、"donut"；series 每项形如 { name: "已派工", values: [94, 88, 73] }，values 与 categories 一一对应。',
  '- 同时给出 2 到 4 个汇总数字时，用 StatGrid([{ label: "计划户数", value: "1284" }, ...])，不要拆成多个 StatCard。',
  '- 有时间先后顺序的事件，用 Timeline(title, [{ time: "2026-12-01", title: "派工", detail: "..." }])。',
  '- 字段与值的核查结论，用 KeyValueList(title, [{ label: "口径", value: "按 wo_no 去重" }])。',
  '- 风险等级、状态分类等短标签，用 BadgeRow(title, [{ text: "逾期", tone: "warning" }])。',
  '- 图表数据必须来自工具返回的真实数字，不要编造；分类不超过 8 个，系列不超过 2 个。',
  '',
  '## 浏览器端计算语法（已启用，纯本地派生）',
  '- 可以使用 @Filter、@Sort、@Sum、@Avg、@Count、@Min、@Max、@Round、@Each 等内置函数；它们全部在浏览器里对数组做即时计算，不访问数据库、不触发工具。',
  '- 推荐范式：把工具结果存成 `rows = [...]`，再用 `view = @Filter(rows, "type", "==", "专项检查")` 或 `view = @Sort(rows, "rate", "desc")` 派生展示数据；最后把基于 view 的 DataTable/Chart 放进 root。汇总数字用 `@Count(view)`、`@Sum(view.rate)` 计算，不要写死数字。',
  '- FilterChips 只用于展示当前口径与状态标签，点击不会改变数据；需要多口径对比时，直接输出多张表或多个图表。',
  '- $变量可以声明，但当前 Vue 渲染器不支持界面点击写回；不要依赖 $变量做交互筛选，只用内置函数做静态派生。',
  '- 禁止输出 Query(...) 与 Mutation(...)；本客户端不允许模型直接查询或写入外部系统，数据只能来自本轮工具结果。',
  '- 计算语法必须建立在真实数据上：先从工具结果里取 rows，再用 @Filter/@Sort 派生展示数据，不要把汇总数字写死。',
  '- 若不确定语法，宁可输出静态表格或图表，也不要输出半截表达式导致整段降级。',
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
  library: openUiPromptSpec,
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
