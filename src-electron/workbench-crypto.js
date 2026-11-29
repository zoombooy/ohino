/**
 * 工作台第三方系统凭据加密
 * =========================
 * 优先使用 Electron safeStorage（系统凭据库）；在 Node/测试环境下降级为
 * 本机 AES-256-GCM，密钥保存在数据目录的隐藏文件中，不写入数据库或 git。
 */
import fs from 'fs'
import path from 'path'
import crypto from 'crypto'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
let safeStorage = null
try {
  const electron = require('electron')
  if (electron && electron.safeStorage) safeStorage = electron.safeStorage
} catch (_e) {
  // Node 测试环境没有 Electron，走 AES 降级
}

let keyDir = null
export function setCredentialKeyDir(dir) { keyDir = dir }

function localKey() {
  if (!keyDir) throw new Error('凭据密钥目录未初始化')
  const file = path.join(keyDir, '.workbench-credential-key')
  if (fs.existsSync(file)) return Buffer.from(fs.readFileSync(file, 'utf8').trim(), 'base64')
  const key = crypto.randomBytes(32)
  fs.writeFileSync(file, key.toString('base64'), { mode: 0o600 })
  try { fs.chmodSync(file, 0o600) } catch (_e) { /* Windows 忽略 */ }
  return key
}

function safeAvailable() {
  try { return !!safeStorage?.isEncryptionAvailable?.() } catch (_e) { return false }
}

export function encryptSecret(plain) {
  if (!plain) return ''
  const text = String(plain)
  if (safeAvailable()) return 'safe:' + safeStorage.encryptString(text).toString('base64')
  const iv = crypto.randomBytes(12)
  const cipher = crypto.createCipheriv('aes-256-gcm', localKey(), iv)
  const enc = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()])
  return ['aes', iv.toString('base64'), cipher.getAuthTag().toString('base64'), enc.toString('base64')].join(':')
}

export function decryptSecret(value) {
  if (!value) return ''
  if (value.startsWith('safe:')) {
    if (!safeAvailable()) return ''
    try { return safeStorage.decryptString(Buffer.from(value.slice(5), 'base64')) } catch (_e) { return '' }
  }
  const parts = String(value).split(':')
  if (parts.length !== 4 || parts[0] !== 'aes') return ''
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', localKey(), Buffer.from(parts[1], 'base64'))
    decipher.setAuthTag(Buffer.from(parts[2], 'base64'))
    return Buffer.concat([decipher.update(Buffer.from(parts[3], 'base64')), decipher.final()]).toString('utf8')
  } catch (_e) {
    return ''
  }
}
