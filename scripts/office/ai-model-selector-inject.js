/* ohino patch: AI 对话框内的模型选择器。由 build-office.mjs 追加到各编辑器 preload 末尾。 */
(() => {
  if (typeof window === 'undefined' || window.__ohinoAiModelSelectorInstalled) return
  window.__ohinoAiModelSelectorInstalled = true

  const SELECT_ID = 'ohino-ai-model-select'
  const WRAP_ID = 'ohino-ai-model-selector'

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

  function build(models) {
    if (!models || !Array.isArray(models.items) || !models.items.length) return null

    // 外层 wrapper 承载布局；用 CSS 变量适配明暗主题（编辑器自带 --border/--text-secondary 等）
    const wrap = document.createElement('div')
    wrap.id = WRAP_ID
    wrap.title = '选择 AI 模型'
    Object.assign(wrap.style, {
      display: 'inline-flex',
      alignItems: 'center',
      minWidth: '0',
      maxWidth: '150px',
      height: '24px',
      padding: '0 6px',
      marginRight: '4px',
      borderRadius: '6px',
      border: '1px solid var(--border, rgba(127,127,127,0.3))',
      background: 'var(--surface-subtle, transparent)',
      color: 'var(--text-secondary, inherit)',
      fontSize: '11px',
      lineHeight: '1',
      cursor: 'pointer',
      whiteSpace: 'nowrap',
      overflow: 'hidden',
    })

    const select = document.createElement('select')
    select.id = SELECT_ID
    select.setAttribute('aria-label', '选择 AI 模型')
    Object.assign(select.style, {
      width: '100%',
      height: '100%',
      border: 'none',
      outline: 'none',
      background: 'transparent',
      color: 'inherit',
      fontSize: 'inherit',
      fontFamily: 'inherit',
      cursor: 'pointer',
      padding: '0',
    })
    for (const item of models.items) {
      const opt = document.createElement('option')
      opt.value = String(item.id || '')
      opt.textContent = String(item.label || item.id || '')
      if (item.id === models.currentId) opt.selected = true
      select.appendChild(opt)
    }
    select.addEventListener('change', () => {
      const api = aiApi()
      if (api && typeof api.selectAiModel === 'function') {
        Promise.resolve(api.selectAiModel(select.value)).catch(() => {})
      }
    })
    wrap.appendChild(select)
    return wrap
  }

  function target() {
    // 首选：输入框底部工具栏（发送按钮左侧），最符合对话输入习惯
    const footers = document.querySelectorAll('.ai-input-footer')
    if (footers.length) {
      const footer = footers[footers.length - 1]
      return { parent: footer, before: footer.firstChild }
    }
    // 兜底：整个输入区顶部（仍属于对话框，不再放回标题栏）
    const composer = document.querySelector('.ai-composer')
    if (composer) return { parent: composer, before: composer.firstChild }
    return null
  }

  let attaching = false
  function attach() {
    if (attaching || document.getElementById(WRAP_ID)) return
    const t = target()
    if (!t) return
    attaching = true
    currentModels().then((models) => {
      attaching = false
      if (document.getElementById(WRAP_ID)) return
      const wrap = build(models)
      if (!wrap) return
      if (t.before) t.parent.insertBefore(wrap, t.before)
      else t.parent.appendChild(wrap)
    })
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
