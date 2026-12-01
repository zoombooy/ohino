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

/**
 * 是否疑似 OpenUI Lang。稍微放宽到「root = <任意组件>(」，
 * 这样模型写错根组件（root = DataTable(...)）时也会进入 OpenUiView，
 * 由校验层判定非法并降级，而不是被当成 Markdown 显示成一段代码。
 */
export function looksLikeOpenUi(content) {
  const text = normalizeOpenUiContent(content);
  if (!text) return false;
  return /^root\s*=\s*[A-Za-z_]\w*\s*\(/.test(text);
}

const COMPONENT_CALL_RE = /\b(?:Stack|TextContent|Heading|StatCard|DataTable|Callout|ActionList)\s*\(/g;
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
  const candidate = balanceOpenUiBrackets(text);
  if (!candidate || candidate === text) {
    return { content: text, repaired: false, ok: false, reason: first.reason };
  }
  if (!validateOpenUiContent(candidate).ok) {
    return { content: text, repaired: false, ok: false, reason: first.reason };
  }
  return { content: candidate, repaired: true, ok: true, reason: first.reason };
}
