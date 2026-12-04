/**
 * 收件箱 IPC 注册。系统通知只提示本地已打分的高优先级项，
 * 通知点击只聚焦 ohino 窗口，不会跳转或操作 IM。
 */
import { BrowserWindow, ipcMain, Notification } from 'electron'
import { SAMPLE_CONVERSATIONS, SAMPLE_PROFILE, SAMPLE_FEEDBACK } from './sample-snapshot.js'
import * as service from './service.js'
import { ROUTES } from './model.js'

function notifyHigh(result) {
  if (!Notification.isSupported() || !result.newHigh || !result.newHigh.length) return
  for (const item of result.newHigh.slice(0, 3)) {
    const notification = new Notification({
      title: `重要消息 · ${item.name}`,
      body: `${item.lastText || '(无摘要)'}  [${item.score}分: ${item.reasons.join('+') || '规则命中'}]`,
      silent: false
    })
    notification.on('click', () => {
      const windows = BrowserWindow.getAllWindows()
      if (windows.length) {
        windows[0].show()
        windows[0].focus()
      }
    })
    notification.show()
  }
}

export function registerInboxCommands() {
  ipcMain.handle('inbox_get', () => service.inboxGet())

  ipcMain.handle('inbox_ingest', (_event, conversations) => {
    const result = service.inboxIngest(conversations)
    notifyHigh(result)
    return result
  })

  ipcMain.handle('inbox_load_sample', () => {
    const current = service.inboxGet()
    let profile = current.profile
    let feedback = current.feedback
    // 只在首次载入时播种示例规则，避免覆盖用户已经调整过的画像
    if (!current.items || !current.items.length) {
      profile = service.inboxSetProfile(SAMPLE_PROFILE).profile
      feedback = service.inboxSeedFeedback(SAMPLE_FEEDBACK).feedback
    }
    const result = service.inboxIngest(SAMPLE_CONVERSATIONS)
    notifyHigh(result)
    return { ...result, profile, feedback }
  })

  ipcMain.handle('inbox_profile', (_event, patch) => service.inboxSetProfile(patch))

  ipcMain.handle('inbox_feedback', (_event, msgId, action) => service.inboxFeedback(msgId, action))

  ipcMain.handle('inbox_clear', () => service.inboxClear())
}

export const INBOX_ROUTES = ROUTES
