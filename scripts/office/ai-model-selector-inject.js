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

  /* ---------------- 快捷提问引导（模型按当前表格动态生成） ---------------- */
  // 固定兜底：拿不到表格上下文或模型调用失败时才用，保证永远有可用引导。
  const FALLBACK_SUGGESTIONS = [
    { icon: '📊', label: '分析数据', prompt: '分析这个表格的数据，总结关键发现、趋势和异常' },
    { icon: '🔍', label: '校验表格', prompt: '检查这个表格的问题：公式错误、引用范围没覆盖全部数据、合计行漏加列；同一列数字和文本混用、日期格式不统一、异常值和重复行；合计与明细对不上。列出发现的问题并给出修复建议' },
    { icon: '🔢', label: '统计汇总', prompt: '按关键字段分组统计，列出数值最高/最低的前几项，并说明分布特征' },
  ]
  const SUGGEST_CACHE = {} // key: 采集到的表格指纹 -> 动态推荐，避免重复调用模型
  const ICONS = ['📊', '🔍', '🔢', '📈', '🧮', '🕳️']

  /**
   * 采集当前文档上下文。用 preload 暴露的全局 API 名判定编辑器（与 aiApi 一致），
   * 比 DOM class 可靠：sheets=desktopApi / docs=desktop / slides=slidesApi。
   * sheets/slides：__genofficeControl({cmd:'context'}) 读表头样本 / 前几页文本（由 patch-* 注入）。
   * docs：selection 命令读选中文本；无选区时退化为空上下文。
   */
  function editorKind() {
    for (const [name, kind] of [['slidesApi', 'slides'], ['desktopApi', 'sheets'], ['desktop', 'docs']]) {
      const api = window[name]
      if (api && typeof api.getAiModels === 'function') return kind
    }
    return document.querySelector('.sheet-body, .sheets-app, [class*="sheet"]') ? 'sheets' : 'docs'
  }

  function collectContextOnce() {
    const control = window.__genofficeControl
    if (typeof control !== 'function') return null
    const kind = editorKind()
    if (kind === 'slides') {
      const res = control({ cmd: 'context', slides: 3 })
      if (!res || res.status !== 'ok' || !res.result) return null
      const r = res.result
      if (!Array.isArray(r.decks) || !r.decks.length) return null
      return { kind: 'slides', total: r.total, current: r.current, decks: r.decks }
    }
    if (kind === 'sheets') {
      const res = control({ cmd: 'context', rows: 8, cols: 12 })
      if (!res || res.status !== 'ok' || !res.result) return null
      const r = res.result
      if (!Array.isArray(r.values) || !r.values.length) return null
      return { kind: 'sheets', sheet: r.sheet, sheets: r.sheetNames, values: r.values }
    }
    const res = control({ cmd: 'selection' })
    if (!res || res.status !== 'ok' || !res.result || !res.result.text) return null
    return { kind: 'docs', text: String(res.result.text).slice(0, 2000) }
  }

  // 注入脚本在 preload 阶段执行，__genofficeControl 由 renderer mount 后才挂到 window；
  // 且打开工作簿需要时间。轮询等待，拿到上下文或超时后再决定是否用固定兜底。
  function collectContext(attempt = 0) {
    try {
      const ctx = collectContextOnce()
      if (ctx) return Promise.resolve(ctx)
    } catch { /* control 抛错视为未就绪 */ }
    if (attempt >= 40) return Promise.resolve(null) // 约 8 秒后放弃
    return new Promise((resolve) => setTimeout(() => resolve(collectContext(attempt + 1)), 200))
  }

  function contextFingerprint(ctx) {
    if (!ctx) return ''
    try {
      const payload = ctx.values || ctx.decks || ctx.text || ''
      return `${ctx.kind}|${ctx.sheet || ctx.total || ''}|${JSON.stringify(payload).slice(0, 400)}`
    } catch { return '' }
  }

  const SUGGEST_SYSTEM = [
    '你是表格/文档/演示文稿助手的快捷操作生成器。',
    '根据用户给出的表格表头样本、文档片段或演示文稿文本，生成恰好 3 条最贴合这份内容的快捷操作建议；演示文稿的建议应围绕内容梳理、要点提炼、排版与表达优化。',
    '每条是一个 JSON 对象：{"label":"≤10字的简短标题","prompt":"点击后发送给AI的完整指令"}。',
    'prompt 必须具体引用真实存在的列名/字段或页面内容，且是用户在这份内容上真正会做的分析、校验、统计或编辑；不要输出与内容无关的泛泛建议。',
    '只输出 JSON 数组，不要任何解释、代码块标记或多余文字。',
  ].join('\n')

  /** 走主进程 ai:chat 通道让模型生成 3 条推荐；失败返回 null（调用方降级）。 */
  function generateSuggestions(ctx) {
    const api = aiApi()
    if (!api || typeof api.aiChat !== 'function') return Promise.resolve(null)
    if (!ctx) return Promise.resolve(null)
    const header = Array.isArray(ctx.values) ? (ctx.values[0] || []).join(' | ') : ''
    const sample = Array.isArray(ctx.values) ? ctx.values.slice(1, 6).map((r) => r.join(' | ')).join('\n') : ''
    let user
    if (ctx.kind === 'sheets') {
      user = `工作表：${ctx.sheet || '未命名'}\n全部工作表：${(ctx.sheets || []).join('、')}\n表头：${header}\n样本行：\n${sample}`
    } else if (ctx.kind === 'slides') {
      const pages = (ctx.decks || []).map((d) => `第${Number(d.index) + 1}页：${String(d.text || '').slice(0, 600)}`).join('\n')
      user = `演示文稿共 ${ctx.total || '?'} 页，当前第 ${Number(ctx.current) + 1} 页。前几页文本：\n${pages}`
    } else {
      user = `文档片段：${ctx.text}`
    }
    const fp = contextFingerprint(ctx)
    if (SUGGEST_CACHE[fp]) return Promise.resolve(SUGGEST_CACHE[fp])
    return Promise.resolve()
      .then(() => api.aiChat({ system: SUGGEST_SYSTEM, user, tier: 'fast' }))
      .then((res) => {
        const text = res && typeof res.content === 'string' ? res.content : (typeof res === 'string' ? res : '')
        if (!text) return null
        const list = parseSuggestions(text)
        if (list.length === 3) {
          SUGGEST_CACHE[fp] = list
          return list
        }
        return null
      })
      .catch(() => null)
  }

  /** 从模型输出里稳健解析 3 条 {label,prompt}：容忍代码块围栏和前后文字。 */
  function parseSuggestions(text) {
    let s = String(text || '').trim()
    s = s.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '')
    const start = s.indexOf('[')
    const end = s.lastIndexOf(']')
    if (start < 0 || end <= start) return []
    let arr
    try { arr = JSON.parse(s.slice(start, end + 1)) } catch { return [] }
    if (!Array.isArray(arr)) return []
    const out = []
    for (const item of arr.slice(0, 3)) {
      const label = String(item && item.label || '').trim().slice(0, 12)
      const prompt = String(item && item.prompt || '').trim().slice(0, 400)
      if (!label || !prompt) continue
      out.push({ icon: ICONS[out.length % ICONS.length], label, prompt })
    }
    return out.length === 3 ? out : []
  }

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

  function makeCard(s) {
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
    // 用 DOM 节点拼装，避免把模型返回的文本当 HTML 解析（防注入）
    const icon = document.createElement('span')
    icon.style.cssText = 'font-size:16px;line-height:1'
    icon.textContent = s.icon || '✨'
    const label = document.createElement('span')
    label.style.cssText = 'flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap'
    label.textContent = s.label
    const arrow = document.createElement('span')
    arrow.style.cssText = `color:var(--color-text-tertiary);font-size:var(--text-caption)`
    arrow.textContent = '→'
    card.appendChild(icon)
    card.appendChild(label)
    card.appendChild(arrow)
    card.addEventListener('mouseenter', () => {
      card.style.borderColor = 'var(--color-border-strong)'
      card.style.background = 'var(--color-bg-page)'
    })
    card.addEventListener('mouseleave', () => {
      card.style.borderColor = 'var(--color-border-default)'
      card.style.background = 'var(--color-bg-subtle)'
    })
    card.addEventListener('click', () => fillAndSend(s.prompt))
    return card
  }

  function renderSuggestions(box, list) {
    // 先清空旧卡片（用 children 副本，避免边删边遍历）
    for (const child of [...box.children]) child.remove && child.remove()
    for (const s of list) box.appendChild(makeCard(s))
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
    renderSuggestions(box, FALLBACK_SUGGESTIONS)

    // 异步：采集表格上下文 → 模型生成 → 替换。失败则保留固定兜底。
    collectContext()
      .then((ctx) => {
        if (!ctx || !box.isConnected) return null
        return generateSuggestions(ctx)
      })
      .then((list) => {
        if (list && list.length === 3 && box.isConnected) renderSuggestions(box, list)
      })
      .catch(() => { /* 保留固定兜底 */ })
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
