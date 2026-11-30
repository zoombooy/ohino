import * as db from './db.js'
import { generateFollowUps } from './llm.js'
import { CHAT_SUGGESTIONS } from './events.js'

/**
 * 回答正常结束后异步生成后续建议。
 * 全程静默降级：生成失败、模型未配置或消息体为空时什么都不做，不影响主对话。
 */
export function emitFollowUpSuggestions({
  mainWindow,
  requestId,
  sessionId = null,
  messageId = null,
  model,
  userMessage,
  assistantContent
}) {
  if (!mainWindow || !requestId || !String(assistantContent || '').trim()) return

  setImmediate(async () => {
    try {
      const suggestions = await generateFollowUps(model, userMessage, assistantContent)
      if (!suggestions.length) return
      if (sessionId && messageId) {
        try {
          db.updateMessageMetadata(messageId, { suggestions })
        } catch (_e) {
          // 建议展示失败不能影响主消息
        }
      }
      mainWindow.webContents.send(CHAT_SUGGESTIONS, {
        requestId,
        sessionId,
        messageId,
        suggestions
      })
    } catch (_e) {
      // 静默降级
    }
  })
}
