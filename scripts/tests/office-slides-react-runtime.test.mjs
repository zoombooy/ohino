import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { patchSlidesReactRuntime } from '../office/patch-slides-react-runtime.mjs'

const FAKE_BUNDLE = `var reactExports = requireReact();
var reactExports$1 = requireReact$1();
const React = getDefaultExportFromCjs(reactExports$1);
const r = /* @__PURE__ */ getDefaultExportFromCjs(reactExports);
function App() { return reactExports.useState(0); }`

test('slides React 运行时补丁统一两份副本且幂等', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ohino-slides-react-'))
  try {
    const file = path.join(dir, 'index.js')
    fs.writeFileSync(file, FAKE_BUNDLE)

    const first = patchSlidesReactRuntime(dir)
    assert.equal(first[0].changed, true)
    const patched = fs.readFileSync(file, 'utf8')
    assert.ok(patched.includes('const r = React;'))
    assert.ok(patched.includes('reactExports$1.useState'))
    assert.ok(!/reactExports\./.test(patched))

    const second = patchSlidesReactRuntime(dir)
    assert.equal(second[0].changed, false, '重复执行不应再次改写')
    assert.equal(fs.readFileSync(file, 'utf8'), patched)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
