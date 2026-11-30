/**
 * 判断一段模型输出是否是 OpenUI Lang，并做最小规范化。
 * 普通 Markdown 回答不会命中，避免影响既有对话体验。
 */
const FENCE_RE = /^\s*```[^\n]*\n([\s\S]*?)\n```\s*$/;

export function normalizeOpenUiContent(content) {
  const text = String(content || '').trim();
  if (!text.startsWith('```')) return text;
  const match = text.match(FENCE_RE);
  return match ? match[1].trim() : text;
}

export function looksLikeOpenUi(content) {
  const text = normalizeOpenUiContent(content);
  if (!text) return false;
  return /^root\s*=\s*Stack\s*\(/.test(text);
}
