import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const { officeSidecarFileName } = await import(
  pathToFileURL(path.join(root, 'src-electron', 'office', 'office-files.js')).href
)

test('三平台引擎文件名互不冲突', () => {
  assert.equal(officeSidecarFileName('win32'), 'xlsx-sidecar.exe')
  assert.equal(officeSidecarFileName('darwin'), 'xlsx-sidecar')
  assert.equal(officeSidecarFileName('linux'), 'xlsx-sidecar-linux')
  const names = ['win32', 'darwin', 'linux'].map(officeSidecarFileName)
  assert.equal(new Set(names).size, 3)
})

test('每个引擎目录都包含三平台可执行文件', () => {
  for (const dir of [
    path.join(root, 'resources', 'office', 'sheets', 'sidecar'),
    path.join(root, 'resources', 'office', 'native'),
  ]) {
    for (const platform of ['win32', 'darwin', 'linux']) {
      const file = path.join(dir, officeSidecarFileName(platform))
      assert.ok(fs.existsSync(file), `缺少 ${platform} 引擎: ${file}`)
      assert.ok(fs.statSync(file).size > 1024 * 1024)
    }
  }
})

test('引擎二进制与平台匹配（ELF / PE / Mach-O）', () => {
  const dir = path.join(root, 'resources', 'office', 'sheets', 'sidecar')
  const read = name => fs.readFileSync(path.join(dir, name)).subarray(0, 4).toString('hex')
  assert.equal(read('xlsx-sidecar.exe').startsWith('4d5a'), true) // PE "MZ"
  assert.equal(read('xlsx-sidecar-linux'), '7f454c46') // ELF
  assert.equal(read('xlsx-sidecar').startsWith('cffaedfe'), true) // Mach-O 64-bit LE
})
