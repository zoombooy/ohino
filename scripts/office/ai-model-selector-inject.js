/* ohino patch: AI 对话框内的模型选择器。由 build-office.mjs 追加到各编辑器 preload 末尾。 */
(() => {
  if (typeof window === 'undefined' || window.__ohinoAiModelSelectorInstalled) return
  window.__ohinoAiModelSelectorInstalled = true

  const SELECT_ID = 'ohino-ai-model-select'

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

  // 样式全部复用编辑器原生 CSS 变量，与主界面同一视觉语言，自动适配明暗主题。
  // 之前用的 --border/--surface-subtle 等变量在本编辑器并不存在，靠硬编码 fallback
  // 才显示，导致样式突兀。
  const STYLE = {
    height: '26px',
    maxWidth: '160px',
    padding: '0 22px 0 8px',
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

  function build(models) {
    if (!models || !Array.isArray(models.items) || !models.items.length) return null
    const select = document.createElement('select')
    select.id = SELECT_ID
    select.title = '选择 AI 模型'
    select.setAttribute('aria-label', '选择 AI 模型')
    Object.assign(select.style, STYLE)

    for (const item of models.items) {
      const opt = document.createElement('option')
      opt.value = String(item.id || '')
      // 下拉项只显示模型名（去掉 "供应商 · " 前缀，避免选项过长撑宽控件）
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
    // hover 时边框高亮，和原生按钮一致
    select.addEventListener('mouseenter', () => { select.style.borderColor = 'var(--color-border-strong)' })
    select.addEventListener('mouseleave', () => { select.style.borderColor = 'var(--color-border-default)' })
    return select
  }

  function target() {
    // 首选：输入框底部工具栏（发送按钮左侧），与 ai-input-hint 同一行
    const footers = document.querySelectorAll('.ai-input-footer')
    if (footers.length) {
      const footer = footers[footers.length - 1]
      return { parent: footer, before: footer.firstChild }
    }
    // 兜底：整个输入区顶部（仍属于对话框，绝不放回顶部标题栏）
    const composer = document.querySelector('.ai-composer')
    if (composer) return { parent: composer, before: composer.firstChild }
    return null
  }

  let attaching = false
  function attach() {
    if (attaching || document.getElementById(SELECT_ID)) return
    const t = target()
    if (!t) return
    attaching = true
    currentModels().then((models) => {
      attaching = false
      if (document.getElementById(SELECT_ID)) return
      const select = build(models)
      if (!select) return
      if (t.before) t.parent.insertBefore(select, t.before)
      else t.parent.appendChild(select)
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
