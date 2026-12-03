/**
 * OpenUI Lang 内容识别与合法性校验。
 *
 * - 识别层（looksLikeOpenUi）：轻量正则，用于决定「这段回答该不该尝试按生成式 UI 渲染」。
 * - 校验层（validateOpenUiContent）：用官方 parser 解析，判断内容是否真的合法可渲染。
 *
 * 校验只应在流式结束后调用；流式过程中内容不完整是正常状态（meta.incomplete=true），
 * 交给官方 Renderer 边收边渲染。若解析失败，调用方会静默降级回 Markdown。
 */
import { createParser } from '@openuidev/lang-core';
import { openUiLibrarySpec } from './openui-definitions.js';

const FENCE_RE = /^\s*```[^\n]*\n([\s\S]*?)\n```\s*$/;

export function normalizeOpenUiContent(content) {
  const text = String(content || '').trim();
  if (!text.startsWith('```')) return text;
  const match = text.match(FENCE_RE);
  return match ? match[1].trim() : text;
}

// root 赋值：不限行首——实测 deepseek-flash 会输出
// 「我先查一下工作台里配置了哪些系统。root = Stack(...)」这种同行前缀。
const ROOT_ASSIGN_RE = /\broot\s*=\s*[A-Za-z_]\w*\s*\(/;
// 合法的变量定义行，用于剥离前缀时保留 root 之前的变量声明。
const VAR_LINE_RE = /^[ \t]*[A-Za-z_]\w*[ \t]*=[ \t]*[A-Za-z_]\w*[ \t]*\(/;

/**
 * 剥离模型加在 OpenUI Lang 前面的自然语言前缀。
 * - 只处理确实含有 root 赋值的文本，普通 Markdown 原样返回。
 * - root 之前的中文寒暄行删掉；root 之前的变量定义行保留。
 * - root 行内如果前缀与 root 同行（"……。root = Stack("），从 root 处截断。
 */
export function stripOpenUiPreamble(content) {
  const text = normalizeOpenUiContent(content);
  const lines = text.split('\n');
  const rootIndex = lines.findIndex(line => ROOT_ASSIGN_RE.test(line));
  if (rootIndex < 0) return text;

  const rootLine = lines[rootIndex];
  const rootAt = rootLine.search(ROOT_ASSIGN_RE);
  lines[rootIndex] = rootLine.slice(rootAt);
  const kept = lines.slice(0, rootIndex).filter(line => VAR_LINE_RE.test(line));
  return [...kept, ...lines.slice(rootIndex)].join('\n').trim();
}

/**
 * 是否疑似 OpenUI Lang。放宽为「文本任意位置出现 root = <组件>(」，
 * 不再要求它在开头——模型经常在前面加一句中文过渡语，若仍按开头匹配
 * 就会整段当 Markdown 显示，把源码裸奔给用户（真实客户端截图中出现过）。
 */
export function looksLikeOpenUi(content) {
  return ROOT_ASSIGN_RE.test(normalizeOpenUiContent(content));
}

const COMPONENT_CALL_RE = /\b(?:Stack|TextContent|Heading|StatCard|StatGrid|DataTable|Callout|ActionList|ProgressBar|Chart|Timeline|KeyValueList|BadgeRow|FilterChips)\s*\(/g;
// 真实模型在长文场景会把内容拆成上百个组件；超过这个数量直接判非法，避免 Renderer 卡死。
export const MAX_OPENUI_COMPONENT_CALLS = 40;
const CLOSE_FOR = { '(': ')', '[': ']', '{': '}' };
const OPEN_FOR = { ')': '(', ']': '[', '}': '{' };

export function countOpenUiComponentCalls(content) {
  const matches = normalizeOpenUiContent(content).match(COMPONENT_CALL_RE);
  return matches ? matches.length : 0;
}

/**
 * 保守的括号修复：只处理「末尾漏闭合」与「闭合符错配」两种情况。
 * 扫描时跳过字符串字面量，遇到无法解释的多余闭合符就放弃，绝不猜测语义。
 */
function balanceOpenUiBrackets(text) {
  const stack = [];
  const inserts = [];
  let inString = false;
  let quote = '';
  let escaped = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) { escaped = false; continue; }
      if (ch === '\\') { escaped = true; continue; }
      if (ch === quote) inString = false;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') { inString = true; quote = ch; continue; }
    if (ch === '(' || ch === '[' || ch === '{') { stack.push(ch); continue; }
    if (ch === ')' || ch === ']' || ch === '}') {
      const want = OPEN_FOR[ch];
      if (stack.length && stack[stack.length - 1] === want) { stack.pop(); continue; }
      // 例如 ActionList 的 options 数组漏了 `]`，却在末尾直接写了 `)`：
      // 在此处补上栈顶对应的闭合符，再尝试用当前闭合符收尾。
      if (stack.length && stack.includes(want)) {
        inserts.push({ pos: i, ch: CLOSE_FOR[stack.pop()] });
        if (stack.length && stack[stack.length - 1] === want) stack.pop();
        continue;
      }
      return null;
    }
  }
  if (inString || escaped) return null;
  while (stack.length) inserts.push({ pos: text.length, ch: CLOSE_FOR[stack.pop()] });
  if (!inserts.length) return text;
  let out = text;
  for (const ins of inserts.sort((a, b) => b.pos - a.pos)) {
    out = out.slice(0, ins.pos) + ins.ch + out.slice(ins.pos);
  }
  return out;
}

function buildParser() {
  return createParser(openUiLibrarySpec.schema, 'Stack');
}

/**
 * 校验一段已完成（streaming=false）的 OpenUI Lang。
 * @returns {{ok: boolean, reason?: string, errors?: Array, unresolved?: Array, meta?: Object}}
 */
export function validateOpenUiContent(content) {
  const text = normalizeOpenUiContent(content);
  if (!text) return { ok: false, reason: 'empty' };
  if (countOpenUiComponentCalls(text) > MAX_OPENUI_COMPONENT_CALLS) {
    return { ok: false, reason: 'too-many-components' };
  }
  try {
    const result = buildParser().parse(text);
    const meta = result?.meta || {};
    if (meta.errors?.length) return { ok: false, reason: 'errors', errors: meta.errors };
    if (meta.unresolved?.length) return { ok: false, reason: 'unresolved', unresolved: meta.unresolved };
    if (!result?.root) return { ok: false, reason: 'no-root' };
    if (result.root.typeName !== 'Stack') {
      return { ok: false, reason: 'wrong-root', root: result.root.typeName };
    }
    // 流式已结束却仍不完整 / 根节点 partial，说明模型输出被截断或语法破损。
    if (meta.incomplete || result.root.partial) return { ok: false, reason: 'incomplete' };
    return { ok: true, meta };
  } catch (error) {
    return { ok: false, reason: 'throw', error: String(error?.message || error) };
  }
}

/**
 * 供诊断脚本统计「模型原始输出合法率」使用：不做任何修复，只关心是否会被降级。
 */
export function isRenderableOpenUi(content) {
  return looksLikeOpenUi(content) && validateOpenUiContent(content).ok;
}

/**
 * 渲染前的最后一道处理：合法则原样使用；仅当「看起来是 OpenUI 但括号没闭合/错配」
 * 时尝试保守补全，且补全结果必须重新通过官方 parser 的全量校验才会被采用。
 *
 * 其余非法情况（未知组件、命名参数、错误根组件、被截断的字符串、病态长输出）
 * 一律不修，交给调用方静默降级 Markdown。
 *
 * @returns {{content: string, repaired: boolean, ok: boolean, reason: string}}
 */
export function repairOpenUiContent(content) {
  const text = normalizeOpenUiContent(content);
  const first = validateOpenUiContent(text);
  if (first.ok) return { content: text, repaired: false, ok: true, reason: '' };
  if (!looksLikeOpenUi(text)) {
    return { content: text, repaired: false, ok: false, reason: first.reason };
  }
  // 病态长输出不参与修复，避免把 200+ 组件的回答硬凑成可渲染内容。
  if (first.reason === 'too-many-components' || first.reason === 'unresolved') {
    return { content: text, repaired: false, ok: false, reason: first.reason };
  }

  // 修复 1：模型在 root 前加了中文过渡语 / 寒暄。剥离后必须重新通过全量校验。
  const stripped = stripOpenUiPreamble(text);
  if (stripped !== text && validateOpenUiContent(stripped).ok) {
    return { content: stripped, repaired: true, ok: true, reason: first.reason };
  }

  // 修复 2：已知字段别名笔误（实测 billId 被写成 billid）。
  // 只在剥离后的候选上做精确 token 替换，避免动到字符串内容；同样必须重新校验。
  const aliasFixed = stripped.replace(/\bbillid\b/g, 'billId');
  if (aliasFixed !== stripped && validateOpenUiContent(aliasFixed).ok) {
    return { content: aliasFixed, repaired: true, ok: true, reason: first.reason };
  }

  // 修复 3：末尾漏闭合括号 / 闭合符错配。
  const candidate = balanceOpenUiBrackets(aliasFixed);
  if (candidate && candidate !== aliasFixed && validateOpenUiContent(candidate).ok) {
    return { content: candidate, repaired: true, ok: true, reason: first.reason };
  }
  return { content: text, repaired: false, ok: false, reason: first.reason };
}
