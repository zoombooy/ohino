/**
 * 对话请求的会话解析：兼容「标签页还开着、但会话已被删除」的情况。
 *
 * 历史里删除会话后，已打开的标签页仍会带着旧的 sessionId 继续发消息。
 * 以前这会在主进程抛出「Session not found / 会话不存在」，用户只能手动新建对话。
 * 这里统一改为自动创建新会话并标记 isNewSession，让上层按既有逻辑通知前端换绑。
 */

const DEFAULT_TITLES = {
  chat: '新对话',
  agent: '新 Agent 对话',
  arena: '竞技对话'
}

/**
 * @param {object} db 数据库模块（需提供 getSession / createSession / updateSessionFolderPath）
 * @param {string} sessionId 请求携带的会话 ID，空值表示新对话
 * @param {string} message 用户本轮输入，用于生成新会话标题
 * @param {string} mode 会话模式（chat / agent / arena）
 * @param {string} folderPath 工作区目录
 * @returns {{ sessionId: string, isNewSession: boolean }}
 */
export function resolveSessionForMessage(db, sessionId, message, mode = 'chat', folderPath = '') {
  const title = (typeof message === 'string' && message.trim().slice(0, 20)) ||
    DEFAULT_TITLES[mode] || DEFAULT_TITLES.chat

  if (!sessionId) {
    const session = db.createSession(title, mode, folderPath)
    return { sessionId: session.id, isNewSession: true }
  }

  const existing = db.getSession(sessionId)
  if (existing) {
    db.updateSessionFolderPath(sessionId, folderPath)
    return { sessionId, isNewSession: false }
  }

  // 会话已被删除：自动建新会话，走上层既有的 isNewSession 通知流程
  const session = db.createSession(title, mode, folderPath)
  return { sessionId: session.id, isNewSession: true }
}
