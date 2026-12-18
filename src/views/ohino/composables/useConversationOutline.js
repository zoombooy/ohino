import { computed, ref } from 'vue';
import { getAssistantContent } from '@/views/ohino/utils/messages';

const STORAGE_PREFIX = 'ohino:outline:starred:';

function stripInlineMarkdown(text = '') {
  return String(text)
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]+>/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function firstLine(text = '', max = 48) {
  const clean = stripInlineMarkdown(text);
  const line = clean.split('\n')[0] || clean;
  return line.length > max ? `${line.slice(0, max)}…` : line;
}

/**
 * 从 Markdown 正文中抽取 h1/h2/h3 标题，跳过围栏代码块内的 # 行。
 * 返回 [{ level, label }]，顺序与渲染后的 DOM 标题一致。
 */
export function extractOutlineHeadings(content = '') {
  const lines = String(content || '').split('\n');
  const result = [];
  let inFence = false;
  for (const line of lines) {
    if (/^\s*(```|~~~)/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const match = line.match(/^(#{1,3})\s+(.+?)\s*#*\s*$/);
    if (!match) continue;
    const label = stripInlineMarkdown(match[2]);
    if (label) result.push({ level: match[1].length, label });
  }
  return result;
}

function loadStarred(sessionKey) {
  try {
    const raw = localStorage.getItem(`${STORAGE_PREFIX}${sessionKey || '_'}`);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch (_e) {
    return [];
  }
}

/**
 * 对话大纲：每轮用户提问为一级节点，回答内的 Markdown 标题为子节点。
 * 锚点契约：用户提问 = turn-<index>；回答标题 = h-<消息index>-<标题序号>，
 * 与 OhinoConversation 里注入到 DOM 的 id 一一对应。
 */
export function useConversationOutline({ displayMessages, streamingContent, isStreaming, sessionKey }) {
  const starred = ref(loadStarred(sessionKey?.value || ''));
  const activeId = ref('');

  const nodes = computed(() => {
    const list = [];
    const msgs = displayMessages.value || [];
    for (let i = 0; i < msgs.length; i++) {
      const msg = msgs[i];
      if (msg.role !== 'user') continue;
      const children = [];
      for (let j = i + 1; j < msgs.length && msgs[j].role !== 'user'; j++) {
        const content = getAssistantContent(msgs[j]);
        const headings = extractOutlineHeadings(content);
        headings.forEach((heading, hi) => {
          children.push({
            id: `h-${j}-${hi}`,
            label: heading.label,
            level: heading.level + 1,
            turnIndex: i,
            anchor: `h-${j}-${hi}`
          });
        });
      }
      list.push({
        id: `turn-${i}`,
        label: firstLine(msg.content || ''),
        fullLabel: stripInlineMarkdown(msg.content || ''),
        level: 1,
        turnIndex: i,
        anchor: `turn-${i}`,
        children
      });
    }
    if (isStreaming.value) {
      const headings = extractOutlineHeadings(streamingContent.value || '');
      if (headings.length) {
        list.push({
          id: 'turn-streaming',
          label: '…',
          level: 1,
          turnIndex: -1,
          streaming: true,
          anchor: '',
          children: headings.map((heading, hi) => ({
            id: `h-streaming-${hi}`,
            label: heading.label,
            level: heading.level + 1,
            turnIndex: -1,
            streaming: true,
            anchor: ''
          }))
        });
      }
    }
    return list;
  });

  const count = computed(() => nodes.value.length);
  const headingCount = computed(() => nodes.value.reduce((sum, node) => sum + (node.children?.length || 0), 0));

  function isStarred(id) {
    return starred.value.includes(id);
  }

  function toggleStar(id) {
    const next = new Set(starred.value);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    starred.value = Array.from(next);
    try {
      localStorage.setItem(`${STORAGE_PREFIX}${sessionKey?.value || '_'}`, JSON.stringify(starred.value));
    } catch (_e) { /* 本地存储失败不影响使用 */ }
  }

  function toMarkdown() {
    const lines = [];
    for (const node of nodes.value) {
      lines.push(`- ${node.fullLabel || node.label}`);
      for (const child of node.children || []) {
        lines.push(`  ${'  '.repeat(Math.max(0, child.level - 2))}- ${child.label}`);
      }
    }
    return lines.join('\n');
  }

  return {
    nodes,
    count,
    headingCount,
    activeId,
    starred,
    isStarred,
    toggleStar,
    toMarkdown
  };
}
