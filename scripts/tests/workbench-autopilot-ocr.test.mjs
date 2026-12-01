import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { OCR_CODE_SCRIPT, parseOcrCode } from '../../src-electron/workbench-autopilot.js'

test('OCR 输出取最后一行非空文本（兼容 Windows 换行与调试日志）', () => {
  assert.equal(parseOcrCode('A7B2\n'), 'A7B2')
  assert.equal(parseOcrCode('warning\r\n3F9K\r\n'), '3F9K')
  assert.equal(parseOcrCode('\n  Q7X2  \n\n'), 'Q7X2')
  assert.equal(parseOcrCode(''), '')
  assert.equal(parseOcrCode(null), '')
})

test('OCR 脚本使用 ddddocr 且不会把临时图片路径写死', () => {
  assert.match(OCR_CODE_SCRIPT, /ddddocr\.DdddOcr/)
  assert.match(OCR_CODE_SCRIPT, /sys\.argv\[1\]/)
  assert.doesNotMatch(OCR_CODE_SCRIPT, /C:\\|D:\\|\/tmp\//)
})

test('requirements.txt 声明了验证码识别依赖 ddddocr', () => {
  const req = fs.readFileSync(new URL('../../python/requirements.txt', import.meta.url), 'utf8')
  assert.match(req, /^ddddocr$/m)
})
