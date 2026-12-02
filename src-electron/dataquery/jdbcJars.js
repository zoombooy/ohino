/**
 * JDBC 驱动 JAR 管理
 * =================
 * 借鉴 DBX：导入的驱动 JAR 复制到应用数据目录统一管理，数据源只保存 JAR id，
 * 不依赖用户机器上的绝对路径（换机器 / 打包后仍然可用）。
 *
 * 本模块不 import electron，数据目录由调用方通过 setJdbcJarDir() 注入，
 * 便于 node:test 离线验证。生产环境由 main 在启动时把它指向
 * <dataDir>/dataquery/jdbc-jars。
 */

import fs from 'fs'
import path from 'path'
import crypto from 'crypto'

let jarDir = null

/** 由主进程注入驱动 JAR 存放目录；未注入时所有操作抛出明确错误 */
export function setJdbcJarDir(dir) {
  if (!dir || typeof dir !== 'string') throw new Error('JDBC 驱动目录不能为空')
  jarDir = path.resolve(dir)
  fs.mkdirSync(jarDir, { recursive: true })
}

export function getJdbcJarDir() {
  return jarDir
}

function requireDir() {
  if (!jarDir) throw new Error('JDBC 驱动目录尚未初始化')
  return jarDir
}

function safeName(name) {
  const base = path.basename(String(name || ''))
  // 只允许字母数字点划线与下划线，避免路径穿越与特殊字符
  if (!base || !/^[\w.\-]+$/.test(base)) throw new Error('JAR 文件名不合法')
  return base
}

function manifestPath() {
  return path.join(requireDir(), 'manifest.json')
}

function readManifest() {
  const file = manifestPath()
  if (!fs.existsSync(file)) return { jars: [] }
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'))
    return { jars: Array.isArray(data?.jars) ? data.jars : [] }
  } catch (_e) {
    return { jars: [] }
  }
}

function writeManifest(manifest) {
  fs.writeFileSync(manifestPath(), JSON.stringify(manifest, null, 2) + '\n', 'utf8')
}

function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
}

/**
 * 导入一个 JAR：复制进数据目录，按内容哈希命名（同名同内容不重复存）。
 * @param {string} sourceFile 用户选择的本机 JAR 绝对路径
 * @param {string} [label] 展示名，默认取文件名
 */
export function importJdbcJar(sourceFile, label) {
  const dir = requireDir()
  const source = path.resolve(String(sourceFile || ''))
  if (!fs.existsSync(source) || !fs.statSync(source).isFile()) throw new Error('JAR 文件不存在')
  const original = safeName(path.basename(source))
  if (!original.toLowerCase().endsWith('.jar')) throw new Error('请选择 .jar 文件')

  const hash = sha256(source)
  const id = `${hash.slice(0, 16)}-${original}`
  const dest = path.join(dir, id)
  if (!fs.existsSync(dest)) fs.copyFileSync(source, dest)

  const manifest = readManifest()
  const existing = manifest.jars.find(j => j.id === id)
  if (!existing) {
    manifest.jars.push({
      id,
      fileName: original,
      label: String(label || original).trim().slice(0, 120) || original,
      sha256: hash,
      size: fs.statSync(source).size,
      importedAt: new Date().toISOString()
    })
    writeManifest(manifest)
  }
  return { id, path: dest, label: label || original }
}

export function listJdbcJars() {
  const dir = requireDir()
  return readManifest().jars.map(j => ({ ...j, path: path.join(dir, j.id), exists: fs.existsSync(path.join(dir, j.id)) }))
}

export function getJdbcJar(id) {
  const jar = readManifest().jars.find(j => j.id === String(id || ''))
  if (!jar) return null
  const full = path.join(requireDir(), jar.id)
  return { ...jar, path: full, exists: fs.existsSync(full) }
}

export function deleteJdbcJar(id) {
  const dir = requireDir()
  const manifest = readManifest()
  const index = manifest.jars.findIndex(j => j.id === String(id || ''))
  if (index === -1) return false
  const [jar] = manifest.jars.splice(index, 1)
  writeManifest(manifest)
  const full = path.join(dir, jar.id)
  if (fs.existsSync(full)) fs.unlinkSync(full)
  return true
}
