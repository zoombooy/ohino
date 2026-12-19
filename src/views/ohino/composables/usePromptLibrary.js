import { computed, ref } from 'vue'

// 提示词模板库：内置一组通用模板，用户自建模板存本地 localStorage。
// 只负责数据的读取/增删与筛选，不触碰任何业务系统或外部数据。

const CUSTOM_KEY = 'ohino:prompt-library:custom'

export const BUILTIN_PROMPTS = [
  // 写作润色
  { id: 'bp-polish', category: 'writing', name: '润色这段文字', content: '请润色下面这段文字，改善用词与句式，保持原意和风格，使其更流畅自然：\n\n' },
  { id: 'bp-summary', category: 'writing', name: '提炼要点', content: '请把下面的内容提炼成 3-5 条要点，每条一句话，简洁清晰：\n\n' },
  { id: 'bp-rewrite', category: 'writing', name: '换个说法重写', content: '请用另一种表达方式重写下面的内容，语义不变，语气更正式：\n\n' },
  { id: 'bp-outline', category: 'writing', name: '生成大纲', content: '请为下面的主题生成一份结构化大纲，包含引言、主体分节和结论：\n\n' },
  // 分析决策
  { id: 'bp-proscons', category: 'analysis', name: '利弊分析', content: '请对下面的方案做利弊分析，分别列出优势、劣势和风险，并给出建议：\n\n' },
  { id: 'bp-compare', category: 'analysis', name: '对比分析', content: '请对比下面两个选项，从多个维度列表说明差异，并给出选择建议：\n\n' },
  { id: 'bp-why', category: 'analysis', name: '解释原因', content: '请深入解释下面的现象为什么会发生，列出主要原因并说明逻辑关系：\n\n' },
  // 办公效率
  { id: 'bp-email', category: 'office', name: '写一封邮件', content: '请帮我写一封邮件，主题是：\n收件人：\n要点：\n语气：正式/简洁\n' },
  { id: 'bp-meeting', category: 'office', name: '整理会议纪要', content: '请把下面的会议记录整理成结构化纪要，包含议题、结论、待办事项和负责人：\n\n' },
  { id: 'bp-plan', category: 'office', name: '制定工作计划', content: '请为下面的目标制定一份可执行的工作计划，分步骤列出，标注优先级和预期产出：\n\n' },
  // 代码技术
  { id: 'bp-explain-code', category: 'code', name: '解释这段代码', content: '请逐段解释下面的代码在做什么，说明关键逻辑和可能的注意点：\n\n' },
  { id: 'bp-optimize', category: 'code', name: '优化建议', content: '请审查下面的代码，指出可优化的地方，并给出改进后的实现：\n\n' },
  { id: 'bp-bug', category: 'code', name: '排查问题', content: '请帮我排查下面的问题，列出可能的原因和对应的验证方法：\n现象：\n相关代码/日志：\n' }
]

function loadCustom() {
  try {
    const parsed = JSON.parse(localStorage.getItem(CUSTOM_KEY) || '[]')
    if (!Array.isArray(parsed)) return []
    return parsed
      .filter((item) => item && typeof item.content === 'string')
      .map((item) => ({
        id: String(item.id || `cp-${Date.now()}`),
        category: 'custom',
        name: String(item.name || '未命名模板').slice(0, 60),
        content: String(item.content).slice(0, 4000)
      }))
  } catch {
    return []
  }
}

function saveCustom(list) {
  try {
    localStorage.setItem(CUSTOM_KEY, JSON.stringify(list))
  } catch { /* 本地存储不可用则忽略 */ }
}

export function usePromptLibrary() {
  const custom = ref(loadCustom())
  const keyword = ref('')
  const category = ref('all')

  const all = computed(() => [...BUILTIN_PROMPTS, ...custom.value])
  const categories = computed(() => {
    const labels = {
      all: 'promptCatAll',
      writing: 'promptCatWriting',
      analysis: 'promptCatAnalysis',
      office: 'promptCatOffice',
      code: 'promptCatCode',
      custom: 'promptCatCustom'
    }
    const keys = []
    for (const item of all.value) if (!keys.includes(item.category)) keys.push(item.category)
    return keys.map((key) => ({ key, labelKey: labels[key] || key }))
  })
  const filtered = computed(() => {
    const kw = keyword.value.trim().toLowerCase()
    return all.value.filter((item) => {
      if (category.value !== 'all' && item.category !== category.value) return false
      if (!kw) return true
      return item.name.toLowerCase().includes(kw) || item.content.toLowerCase().includes(kw)
    })
  })

  function addPrompt(name, content) {
    const cleanName = String(name || '').trim()
    const cleanContent = String(content || '').trim()
    if (!cleanName || !cleanContent) return false
    const item = {
      id: `cp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      category: 'custom',
      name: cleanName.slice(0, 60),
      content: cleanContent.slice(0, 4000)
    }
    custom.value = [...custom.value, item]
    saveCustom(custom.value)
    return true
  }

  function removePrompt(id) {
    custom.value = custom.value.filter((item) => item.id !== id)
    saveCustom(custom.value)
  }

  return {
    all,
    custom,
    categories,
    category,
    keyword,
    filtered,
    addPrompt,
    removePrompt
  }
}
