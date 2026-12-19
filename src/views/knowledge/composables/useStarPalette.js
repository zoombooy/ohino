/**
 * 3D 星图配色方案（纯逻辑 + Vue composable）
 * ===========================================
 * 三套内置配色（冰河 / 炉火 / 双极），按文档类型分组上色。
 * 参考 dsh-WikiBrain（MIT）的三套配色与调色盘思路，按 ohino 的 6 类文档重写。
 *
 * 设计约束：
 * - 颜色只在这里定义，渲染层一律经 colorFor(type) 取色，不硬编码。
 * - 背景固定深色（星图容器），所以配色都按深色底的高对比度挑。
 * - 红/白留给状态（冲突/选中描边），不拿来给类型分类。
 *
 * 纯函数（resolvePalette / colorForType 等）不依赖 Vue，可被 node 单测直接导入；
 * useStarPalette 才用到响应式 API。
 */

import { computed, reactive, ref, watch } from 'vue'

export const TYPE_ORDER = ['pdf', 'word', 'sheet', 'slide', 'text', 'other']

export const TYPE_LABELS = {
  pdf: 'PDF',
  word: 'Word',
  sheet: '表格',
  slide: '演示',
  text: '文本',
  other: '其他'
}

/** 三套内置配色。每套 6 个类型色 + selection（选中描边）。 */
export const BUILTIN_PALETTES = {
  a: {
    label: '冰河',
    colors: { pdf: '#A2D1FF', word: '#4E8FE1', sheet: '#1BD0DC', slide: '#B49FD5', text: '#83BF9B', other: '#7C8A99' },
    selection: '#FFC53D'
  },
  b: {
    label: '炉火',
    colors: { pdf: '#DA8CB1', word: '#DDBD6E', sheet: '#EB895B', slide: '#B8585E', text: '#8BAB6B', other: '#8C827C' },
    selection: '#E3F0FB'
  },
  c: {
    label: '双极',
    colors: { pdf: '#F0ADAA', word: '#CD7443', sheet: '#5CE9EB', slide: '#009BB4', text: '#87A892', other: '#7A7D80' },
    selection: '#F2F8FF'
  }
}

export const BUILTIN_IDS = ['a', 'b', 'c']
export const DEFAULT_SCHEME = 'a'
export const STORAGE_KEY = 'ohino:star-palette'
export const CUSTOM_KEY = 'ohino:star-palette-custom'

/** 未知类型的回落色。 */
export const FALLBACK_COLOR = '#8FA3B8'

/** 校验 hex 颜色，非法返回 null。 */
export function normalizeColor(value) {
  if (typeof value !== 'string') return null
  return /^#[\da-f]{6}$/i.test(value.trim()) ? value.trim() : null
}

/** 取得某方案的完整色表（内置 + 自定义覆盖合并）；覆盖里的非法值被忽略。 */
export function resolvePalette(scheme, custom = null) {
  const base = BUILTIN_PALETTES[scheme] || BUILTIN_PALETTES[DEFAULT_SCHEME]
  const colors = { ...base.colors }
  if (custom && custom.colors) {
    for (const type of TYPE_ORDER) {
      const value = normalizeColor(custom.colors[type])
      if (value) colors[type] = value
    }
  }
  const selection = normalizeColor(custom?.selection) || base.selection
  return { label: base.label, colors, selection }
}

/** 取单个类型色；未知类型回落到 other，再回落到固定色。 */
export function colorForType(scheme, custom, type) {
  const palette = resolvePalette(scheme, custom)
  const key = TYPE_ORDER.includes(type) ? type : 'other'
  return palette.colors[key] || palette.colors.other || FALLBACK_COLOR
}

/** localStorage 安全读写（无 window 时静默降级，便于单测）。 */
function readJson(key) {
  try {
    if (typeof localStorage === 'undefined') return null
    const raw = localStorage.getItem(key)
    return raw ? JSON.parse(raw) : null
  } catch (_e) {
    return null
  }
}

function writeJson(key, value) {
  try {
    if (typeof localStorage === 'undefined') return
    localStorage.setItem(key, JSON.stringify(value))
  } catch (_e) { /* 存储不可用不影响使用 */ }
}

/**
 * Vue composable：管理当前方案、调色盘草稿与持久化。
 * @param {Function} [onChange] 生效色表变化时的回调（渲染层据此重绘）
 */
export function useStarPalette(onChange = null) {
  const savedScheme = readJson(STORAGE_KEY)
  const schemeId = ref(BUILTIN_IDS.includes(savedScheme?.id) ? savedScheme.id : DEFAULT_SCHEME)
  const custom = ref(readJson(CUSTOM_KEY))
  const palette = computed(() => resolvePalette(schemeId.value, custom.value))
  const draft = reactive({
    colors: { ...palette.value.colors },
    selection: palette.value.selection
  })

  function resetDraft() {
    for (const type of TYPE_ORDER) draft.colors[type] = palette.value.colors[type]
    draft.selection = palette.value.selection
  }

  function setScheme(id) {
    if (!BUILTIN_IDS.includes(id)) return
    schemeId.value = id
    writeJson(STORAGE_KEY, { id })
    resetDraft()
  }

  function updateDraftColor(type, value) {
    const color = normalizeColor(value)
    if (!color) return
    if (type === 'selection') draft.selection = color
    else if (TYPE_ORDER.includes(type)) draft.colors[type] = color
  }

  function saveCustom() {
    const colors = {}
    for (const type of TYPE_ORDER) {
      const color = normalizeColor(draft.colors[type])
      if (color) colors[type] = color
    }
    custom.value = { colors, selection: normalizeColor(draft.selection) || palette.value.selection }
    writeJson(CUSTOM_KEY, custom.value)
    return custom.value
  }

  function clearCustom() {
    custom.value = null
    try {
      if (typeof localStorage !== 'undefined') localStorage.removeItem(CUSTOM_KEY)
    } catch (_e) { /* ignore */ }
    resetDraft()
  }

  const draftDirty = computed(() =>
    TYPE_ORDER.some(type => draft.colors[type] !== palette.value.colors[type])
    || draft.selection !== palette.value.selection
  )

  watch(palette, value => {
    if (typeof onChange === 'function') onChange(value)
  }, { deep: true })

  return {
    schemeId,
    schemeLabel: computed(() => palette.value.label),
    palette,
    custom,
    draft,
    draftDirty,
    types: TYPE_ORDER.map(id => ({ id, label: TYPE_LABELS[id] })),
    colorFor: type => colorForType(schemeId.value, custom.value, type),
    setScheme,
    updateDraftColor,
    saveCustom,
    clearCustom,
    resetDraft
  }
}
