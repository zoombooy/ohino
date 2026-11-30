import test from 'node:test'
import assert from 'node:assert/strict'
import { computeDropdownPlacement } from '../../src/utils/viewportDropdown.js'

test('下方空间足够时向下展开', () => {
  const result = computeDropdownPlacement(
    { top: 100, bottom: 120, left: 40 },
    { width: 200, height: 300, viewportWidth: 1080, viewportHeight: 738 }
  )
  assert.equal(result.placement, 'down')
  assert.equal(result.style.top, '128px')
  assert.equal(result.maxHeight, 300)
})

test('下方空间不足且上方充足时向上翻转', () => {
  const result = computeDropdownPlacement(
    { top: 500, bottom: 520, left: 40 },
    { width: 200, height: 300, viewportWidth: 1080, viewportHeight: 738 }
  )
  assert.equal(result.placement, 'up')
  assert.equal(result.style.bottom, '246px')
  assert.equal(result.maxHeight, 300)
})

test('空间不足时限制高度并保留滚动空间', () => {
  const result = computeDropdownPlacement(
    { top: 20, bottom: 460, left: 40 },
    { width: 200, height: 300, viewportWidth: 1080, viewportHeight: 500 }
  )
  assert.equal(result.placement, 'down')
  assert.equal(result.maxHeight, 24)
  assert.equal(result.style['--dropdown-max-height'], '24px')
})

test('左右越界时把菜单收进视口', () => {
  const result = computeDropdownPlacement(
    { top: 100, bottom: 120, left: 1000 },
    { width: 200, height: 300, viewportWidth: 1080, viewportHeight: 738 }
  )
  assert.equal(result.style.left, '872px')
})

test('preferred=up 时上方可用仍优先向上', () => {
  const result = computeDropdownPlacement(
    { top: 400, bottom: 420, left: 40 },
    { width: 200, height: 300, viewportWidth: 1080, viewportHeight: 738, preferred: 'up' }
  )
  assert.equal(result.placement, 'up')
  assert.equal(result.style.bottom, '346px')
})
