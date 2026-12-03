/* ohino patch: AI 对话框内的模型选择器 + 快捷提问引导。由 build-office.mjs 追加到各编辑器 preload 末尾。 */
(() => {
  if (typeof window === 'undefined' || window.__ohinoAiModelSelectorInstalled) return
  window.__ohinoAiModelSelectorInstalled = true

  const SELECT_ID = 'ohino-ai-model-select'
  const CHIP_ID = 'ohino-ai-model-chip'
  const CSS_ID = 'ohino-ai-composer-style'
  const SUGGEST_ID = 'ohino-ai-suggestions'

  // 各编辑器的 API 全局名不同：sheets=desktopApi / docs=desktop / slides=slidesApi
  function aiApi() {
    for (const name of ['desktopApi', 'desktop', 'slidesApi', 'pdfApi']) {
      const api = window[name]
      if (api && typeof api.getAiModels === 'function') return api
    }
    return null
  }

  function currentModels() {
    const api = aiApi()
    if (!api) return Promise.resolve(null)
    return Promise.resolve(api.getAiModels()).then((r) => r).catch(() => null)
  }

  /* ---------------- 输入框整体美化（幂等注入一段作用域 CSS） ---------------- */
  // 只作用于 AI 面板输入区，不碰编辑器其它部分；颜色/圆角/过渡全部复用原生变量。
  const COMPOSER_CSS = `
#${CHIP_ID} {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 28px;
  max-width: 190px;
  padding: 0 8px 0 10px;
  border: 1px solid var(--color-border-default);
  border-radius: 999px;
  background: var(--color-bg-subtle);
  color: var(--color-text-secondary);
  font-family: inherit;
  font-size: var(--text-caption);
  line-height: 1;
  cursor: pointer;
  flex-shrink: 0;
  transition: background var(--transition-fast), border-color var(--transition-fast), box-shadow var(--transition-fast);
}
#${CHIP_ID}:hover {
  background: var(--color-bg-page);
  border-color: var(--color-border-strong);
}
#${CHIP_ID}:focus-within {
  border-color: var(--accent, var(--color-border-strong));
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--accent, var(--color-border-strong)) 18%, transparent);
}
#${CHIP_ID} .ohino-chip-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--accent, var(--color-text-tertiary));
  flex-shrink: 0;
}
#${SELECT_ID} {
  appearance: none;
  -webkit-appearance: none;
  border: none;
  outline: none;
  background: transparent;
  color: inherit;
  font-family: inherit;
  font-size: inherit;
  font-weight: 500;
  line-height: 1;
  cursor: pointer;
  max-width: 140px;
  padding: 0;
  text-overflow: ellipsis;
}
#${CHIP_ID} .ohino-chip-caret {
  font-size: 9px;
  line-height: 1;
  opacity: 0.7;
  transform: translateY(-1px);
}
.ai-input-box:focus-within {
  border-color: var(--accent, var(--color-border-strong)) !important;
  box-shadow: 0 6px 30px rgb(0 0 0 / 10%), 0 0 0 1px var(--accent, var(--color-border-strong)) !important;
}
.ai-input-box textarea::placeholder {
  color: var(--color-text-tertiary);
  font-weight: 400;
}
.ai-input-box textarea {
  margin: 9px 0 2px !important;
  min-height: 40px !important;
}
.ai-input-footer {
  gap: 8px;
  padding-top: 2px !important;
}
`.replace(/\n\s*/g, ' ')

  function injectComposerCss() {
    if (document.getElementById(CSS_ID)) return
    const style = document.createElement('style')
    style.id = CSS_ID
    style.textContent = COMPOSER_CSS
    const head = document.head || (document.getElementsByTagName && document.getElementsByTagName('head')[0])
    if (head) head.appendChild(style)
  }

  /* ---------------- 模型下拉框（精致 chip） ---------------- */
  function buildSelect(models) {
    if (!models || !Array.isArray(models.items) || !models.items.length) return null
    const chip = document.createElement('span')
    chip.id = CHIP_ID
    const dot = document.createElement('span')
    dot.className = 'ohino-chip-dot'
    const select = document.createElement('select')
    select.id = SELECT_ID
    select.title = '选择 AI 模型'
    select.setAttribute('aria-label', '选择 AI 模型')
    for (const item of models.items) {
      const opt = document.createElement('option')
      opt.value = String(item.id || '')
      const label = String(item.label || item.id || '')
      opt.textContent = label.includes(' · ') ? label.split(' · ').pop() : label
      if (item.id === models.currentId) opt.selected = true
      select.appendChild(opt)
    }
    select.addEventListener('change', () => {
      const api = aiApi()
      if (api && typeof api.selectAiModel === 'function') {
        Promise.resolve(api.selectAiModel(select.value)).catch(() => {})
      }
    })
    const caret = document.createElement('span')
    caret.className = 'ohino-chip-caret'
    caret.textContent = '▾'
    chip.appendChild(dot)
    chip.appendChild(select)
    chip.appendChild(caret)
    return chip
  }

  /* ---------------- 快捷提问引导 ---------------- */
  // 用编辑器既有的 prompt 语义，避免自造口径。点击后填入输入框并发送。
  const SUGGESTIONS = [
    { icon: '📊', label: '分析数据', prompt: '分析这个表格的数据，总结关键发现、趋势和异常' },
    { icon: '🔍', label: '校验表格', prompt: '检查这个表格的问题：公式错误、引用范围没覆盖全部数据、合计行漏加列；同一列数字和文本混用、日期格式不统一、异常值和重复行；合计与明细对不上。列出发现的问题并给出修复建议' },
    { icon: '🔢', label: '统计命中数', prompt: '按用户编号分组，统计每个用户的命中计数总和，并列出命中计划数最多的前 5 个用户' },
  ]

  function fillAndSend(text) {
    const ta = document.querySelector('.ai-input-box textarea')
    if (!ta) return
    // React 受控组件：用原生 setter 绕过 value 追踪，再派发 input 事件
    const proto = Object.getPrototypeOf(ta)
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
    if (setter) setter.call(ta, text)
    else ta.value = text
    ta.dispatchEvent(new Event('input', { bubbles: true }))
    // 等 React state 更新后触发 Enter 发送（编辑器 onKeyDown: Enter && !shiftKey 发送）
    setTimeout(() => {
      ta.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'Enter', code: 'Enter', bubbles: true, cancelable: true,
      }))
    }, 60)
  }

  function buildSuggestions() {
    const box = document.createElement('div')
    box.id = SUGGEST_ID
    Object.assign(box.style, {
      display: 'grid',
      gridTemplateColumns: '1fr',
      gap: '8px',
      margin: '20px 10px 0',
      textAlign: 'left',
    })
    for (const s of SUGGESTIONS) {
      const card = document.createElement('button')
      card.type = 'button'
      Object.assign(card.style, {
        display: 'flex',
        alignItems: 'center',
        gap: '10px',
        width: '100%',
        padding: '10px 12px',
        border: '1px solid var(--color-border-default)',
        borderRadius: 'var(--radius-8)',
        background: 'var(--color-bg-subtle)',
        color: 'var(--color-text-primary)',
        fontFamily: 'inherit',
        fontSize: 'var(--text-small)',
        textAlign: 'left',
        cursor: 'pointer',
        transition: 'all var(--transition-fast)',
      })
      card.innerHTML = `<span style="font-size:16px;line-height:1">${s.icon}</span><span style="flex:1">${s.label}</span><span style="color:var(--color-text-tertiary);font-size:var(--text-caption)">→</span>`
      card.addEventListener('mouseenter', () => {
        card.style.borderColor = 'var(--color-border-strong)'
        card.style.background = 'var(--color-bg-page)'
      })
      card.addEventListener('mouseleave', () => {
        card.style.borderColor = 'var(--color-border-default)'
        card.style.background = 'var(--color-bg-subtle)'
      })
      card.addEventListener('click', () => fillAndSend(s.prompt))
      box.appendChild(card)
    }
    return box
  }

  /* ---------------- 挂载 ---------------- */
  function insertSelect() {
    if (document.getElementById(CHIP_ID)) return
    const footers = document.querySelectorAll('.ai-input-footer')
    if (!footers.length) return
    const footer = footers[footers.length - 1]
    currentModels().then((models) => {
      if (document.getElementById(CHIP_ID)) return
      const chip = buildSelect(models)
      if (!chip) return
      footer.insertBefore(chip, footer.firstChild)
    })
  }

  function insertSuggestions() {
    const empty = document.querySelector('.ai-chat-empty')
    const existing = document.getElementById(SUGGEST_ID)
    if (!empty) {
      // 对话已开始，空状态消失 → 移除引导卡片，避免残留
      if (existing) existing.remove()
      return
    }
    if (existing) return
    // 只在空状态（无对话）时显示
    empty.parentNode.insertBefore(buildSuggestions(), empty.nextSibling)
  }

  function attach() {
    injectComposerCss()
    insertSelect()
    insertSuggestions()
  }

  const start = () => {
    attach()
    const observer = new MutationObserver(() => attach())
    observer.observe(document.documentElement, { childList: true, subtree: true })
    window.addEventListener('ohino:ai-models-changed', attach)
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start, { once: true })
  } else {
    start()
  }
})()
