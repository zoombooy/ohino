/**
 * 收件箱本地存储。只写应用数据目录，不接触 IM 进程、不访问网络。
 */
import fs from 'fs'
import path from 'path'
import { getDataDir } from '../config.js'

const FILE_NAME = 'inbox.json'

export function defaultState() {
  return {
    version: 1,
    profile: {
      importantPeople: [],
      importantGroups: [],
      keywords: [],
      mutedChats: [],
      quietHours: []
    },
    feedback: { ignoredChats: [], openedChats: [], laterChats: [] },
    items: [],
    lastCollectedAt: null
  }
}

function filePath() {
  const dir = getDataDir()
  if (!dir) throw new Error('数据目录尚未初始化，无法读写收件箱')
  return path.join(dir, FILE_NAME)
}

function sanitize(value) {
  const base = defaultState()
  if (!value || typeof value !== 'object') return base
  return {
    version: 1,
    profile: { ...base.profile, ...(value.profile || {}) },
    feedback: { ...base.feedback, ...(value.feedback || {}) },
    items: Array.isArray(value.items) ? value.items : [],
    lastCollectedAt: value.lastCollectedAt || null
  }
}

export function readState() {
  const file = filePath()
  if (!fs.existsSync(file)) return defaultState()
  try {
    return sanitize(JSON.parse(fs.readFileSync(file, 'utf8')))
  } catch (error) {
    console.error('[inbox] 读取状态失败，使用空白状态:', error.message)
    return defaultState()
  }
}

export function writeState(state) {
  const file = filePath()
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.tmp`
  fs.writeFileSync(tmp, `${JSON.stringify(sanitize(state), null, 2)}\n`, 'utf8')
  fs.renameSync(tmp, file)
  return true
}
