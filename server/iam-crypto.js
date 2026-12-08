/**
 * IAM 密码学内核
 * ==============
 * 借鉴 OWASP ASVS / Password Storage Cheat Sheet 与 Better Auth 的会话实践。
 *
 * 设计要点：
 * 1. 密码用 scrypt（N=16384,r=8,p=1），每用户独立随机 salt，不做快速 MD5/SHA。
 * 2. 校验走 timingSafeEqual；长度不等时也做一次等长比较，避免早退造成时序泄漏。
 * 3. Token 只以 SHA-256 摘要落库，明文仅响应一次；数据库泄露无法直接冒用会话。
 * 4. refresh token 轮换（rotation）+ 家族吊销：旧 token 重用视为盗用，吊销整个家族。
 */

import crypto from 'node:crypto'

const SCRYPT_N = 16384
const SCRYPT_R = 8
const SCRYPT_P = 1
const KEYLEN = 64
const SALT_BYTES = 16

/** 生成密码哈希，格式：scrypt$N$r$p$saltB64$hashB64 */
export function hashPassword(password) {
  if (typeof password !== 'string' || password.length < 8) {
    throw new Error('密码长度至少 8 位')
  }
  const salt = crypto.randomBytes(SALT_BYTES)
  const derived = crypto.scryptSync(password, salt, KEYLEN, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
    maxmem: 64 * 1024 * 1024
  })
  return ['scrypt', SCRYPT_N, SCRYPT_R, SCRYPT_P, salt.toString('base64'), derived.toString('base64')].join('$')
}

/** 恒定时间校验密码，任何格式错误都返回 false（不抛异常） */
export function verifyPassword(password, stored) {
  try {
    const parts = String(stored || '').split('$')
    if (parts.length !== 6 || parts[0] !== 'scrypt') return false
    const N = Number(parts[1]); const r = Number(parts[2]); const p = Number(parts[3])
    const salt = Buffer.from(parts[4], 'base64')
    const expected = Buffer.from(parts[5], 'base64')
    if (!N || !r || !p || !salt.length || !expected.length) return false
    const actual = crypto.scryptSync(String(password), salt, expected.length, {
      N, r, p, maxmem: 64 * 1024 * 1024
    })
    // 长度不等时仍做一次等长比较，避免 early-return 泄漏哈希长度
    if (actual.length !== expected.length) {
      crypto.timingSafeEqual(actual, actual)
      return false
    }
    return crypto.timingSafeEqual(actual, expected)
  } catch {
    return false
  }
}

/** 32 字节随机 opaque token（base64url，无填充） */
export function generateToken() {
  return crypto.randomBytes(32).toString('base64url')
}

/** token 摘要：库中只存摘要，明文不落盘 */
export function tokenDigest(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex')
}

/** 用 timingSafeEqual 比较 token 摘要 */
export function safeEqual(a, b) {
  const left = Buffer.from(String(a || ''))
  const right = Buffer.from(String(b || ''))
  if (left.length !== right.length) {
    crypto.timingSafeEqual(left, left)
    return false
  }
  return crypto.timingSafeEqual(left, right)
}

/** 生成随机 id（用于租户/用户等实体） */
export function generateId(prefix = '') {
  return (prefix ? `${prefix}_` : '') + crypto.randomBytes(12).toString('base64url')
}
