/* ohino patch: AI 对话框内的模型选择器 + 快捷提问引导。由 build-office.mjs 追加到各编辑器 preload 末尾。 */
(() => {
  if (typeof window === 'undefined' || window.__ohinoAiModelSelectorInstalled) return
  window.__ohinoAiModelSelectorInstalled = true

  const SELECT_ID = 'ohino-ai-model-select'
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

  /* ---------------- 模型下拉框 ---------------- */
  const SELECT_STYLE = {
    height: '26px',
    maxWidth: '160px',
    padding: '0 8px',
    border: '1px solid var(--color-border-default)',
    borderRadius: 'var(--radius-6)',
    background: 'var(--color-bg-subtle)',
    color: 'var(--color-text-secondary)',
    fontFamily: 'inherit',
    fontSize: 'var(--text-caption)',
    lineHeight: '1',
    cursor: 'pointer',
    outline: 'none',
    flexShrink: '0',
    transition: 'border-color var(--transition-fast)',
    appearance: 'none',
    WebkitAppearance: 'none',
  }

  function buildSelect(models) {
    if (!models || !Array.isArray(models.items) || !models.items.length) return null
    const select = document.createElement('select')
    select.id = SELECT_ID
    select.title = '选择 AI 模型'
    select.setAttribute('aria-label', '选择 AI 模型')
    Object.assign(select.style, SELECT_STYLE)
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
    select.addEventListener('mouseenter', () => { select.style.borderColor = 'var(--color-border-strong)' })
    select.addEventListener('mouseleave', () => { select.style.borderColor = 'var(--color-border-default)' })
    return select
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
    if (document.getElementById(SELECT_ID)) return
    const footers = document.querySelectorAll('.ai-input-footer')
    if (!footers.length) return
    const footer = footers[footers.length - 1]
    currentModels().then((models) => {
      if (document.getElementById(SELECT_ID)) return
      const sel = buildSelect(models)
      if (!sel) return
      footer.insertBefore(sel, footer.firstChild)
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
