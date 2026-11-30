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
 * 供诊断脚本统计「模型输出合法率」使用：只关心是否会被降级。
 */
export function isRenderableOpenUi(content) {
  return looksLikeOpenUi(content) && validateOpenUiContent(content).ok;
}
