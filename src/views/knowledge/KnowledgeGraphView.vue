<template>
  <div class="kg-page" :class="{ 'is-embedded': embedded }">
    <header class="page-head">
      <div>
        <h1 class="page-title">{{ embedded ? t('knowledgeGraph.embeddedTitle') : t('knowledgeGraph.title') }}</h1>
        <p v-if="!embedded" class="page-desc">{{ t('knowledgeGraph.subtitle') }}</p>
      </div>
      <div class="head-actions">
        <button v-if="embedded" class="kg-btn ghost" @click="$emit('back-to-files')">{{ t('knowledgeGraph.backToFiles') }}</button>
        <button class="kg-btn ghost" :disabled="busy" @click="exportMarkdown">{{ t('knowledgeGraph.action.export') }}</button>
        <button class="kg-btn ghost" :disabled="busy" @click="reload">{{ t('knowledgeGraph.action.refresh') }}</button>
        <button class="kg-btn primary" :disabled="busy" @click="rebuild">{{ busy ? t('knowledgeGraph.action.building') : t('knowledgeGraph.action.rebuild') }}</button>
      </div>
    </header>

    <div class="index-status" :class="indexStatus.state || 'ok'">
      <span class="index-dot"></span>
      <span class="index-text">{{ indexStatusText }}</span>
      <span class="index-meta">{{ indexStatus.modelName || '—' }} · {{ indexStatus.indexedFiles || 0 }} {{ t('knowledgeGraph.index.files') }} / {{ indexStatus.parentDocs || 0 }} {{ t('knowledgeGraph.index.chunks') }}</span>
    </div>
    <p v-if="notice" class="kg-notice">{{ notice }}</p>

    <div class="stat-grid">
      <div class="stat-card"><div class="stat-icon docs">文</div><div><div class="stat-value">{{ counts.all || 0 }}</div><div class="stat-label">{{ t('knowledgeGraph.stats.docs') }}</div></div></div>
      <div class="stat-card"><div class="stat-icon concept">概</div><div><div class="stat-value">{{ tagCount }}</div><div class="stat-label">{{ t('knowledgeGraph.stats.concepts') }}</div></div></div>
      <div class="stat-card"><div class="stat-icon field">段</div><div><div class="stat-value">{{ chunkCount }}</div><div class="stat-label">{{ t('knowledgeGraph.stats.chunks') }}</div></div></div>
      <div class="stat-card"><div class="stat-icon evidence">证</div><div><div class="stat-value">{{ evidenceCount }}</div><div class="stat-label">{{ t('knowledgeGraph.stats.facts') }}</div></div></div>
    </div>

    <p v-if="error" class="kg-error">{{ t('knowledgeGraph.error', { message: error }) }}</p>

    <!-- 文档与图谱并列：左侧文档浏览，右侧知识图谱 / 治理 -->
    <div class="insight-split">
      <div class="insight-left">
    <section class="doc-explorer">
      <aside class="filter-side">
        <label class="filter-search">
          <span class="search-icon">⌕</span>
          <input v-model="keyword" class="kg-input" :placeholder="t('knowledgeGraph.search.placeholder')" />
        </label>
        <label class="mode-select">
          <select v-model="searchMode" class="kg-input" :title="t('knowledgeGraph.search.mode.hint')">
            <option value="hybrid">{{ t('knowledgeGraph.search.mode.hybrid') }}</option>
            <option value="local">{{ t('knowledgeGraph.search.mode.local') }}</option>
            <option value="global">{{ t('knowledgeGraph.search.mode.global') }}</option>
          </select>
        </label>
        <div class="filter-title">{{ t('knowledgeGraph.action.refresh') }}</div>
        <div class="filter-list">
          <button
            v-for="group in groups"
            :key="group"
            class="filter-item"
            :class="{ active: activeGroup === group }"
            @click="activeGroup = group"
          >
            <span class="filter-label">{{ groupLabel(group) }}</span>
            <span class="filter-count">{{ counts[group] || 0 }}</span>
          </button>
        </div>
        <div class="filter-foot">{{ t('knowledgeGraph.card.emptyHint') }}</div>
      </aside>

      <div class="doc-main">
        <div class="doc-grid" v-if="visibleCards.length">
          <button
            v-for="card in visibleCards"
            :key="card.id"
            class="doc-card"
            :class="{ selected: selected?.id === card.id }"
            @click="selectCard(card)"
          >
            <div class="doc-card-top">
              <span class="file-badge" :class="card.group">{{ card.fileType }}</span>
              <span class="doc-meta">{{ card.chunkCount }} {{ t('knowledgeGraph.card.chunks', { count: card.chunkCount }).replace(/^\d+\s*/, '') }}</span>
            </div>
            <h3 class="doc-title" :title="card.title">{{ card.title }}</h3>
            <p class="doc-summary">{{ card.summary || '—' }}</p>
            <div v-if="card.tags.length" class="doc-tags">
              <span v-for="tag in card.tags.slice(0, 4)" :key="tag.id" class="doc-tag">{{ tag.name }}</span>
            </div>
            <div v-else class="doc-tags"><span class="doc-tag muted">{{ t('knowledgeGraph.card.noTags') }}</span></div>
          </button>
        </div>
        <div v-else-if="!busy" class="doc-empty">
          <div class="empty-mark">▤</div>
          <h3>{{ t('knowledgeGraph.card.empty') }}</h3>
          <p>{{ t('knowledgeGraph.card.emptyHint') }}</p>
        </div>
        <div v-else class="doc-empty"><p>{{ t('knowledgeGraph.card.loading') }}</p></div>
      </div>

      <aside v-if="detail" class="doc-detail">
        <template v-if="detail">
          <div class="detail-hero">
            <button class="detail-close" title="关闭详情" @click="detail = null; selected = null">×</button>
            <span class="file-badge large" :class="detail.group">{{ detail.fileType }}</span>
            <h3 :title="detail.title">{{ detail.title }}</h3>
            <p class="detail-path" :title="detail.sourcePath">{{ detail.sourcePath }}</p>
          </div>

          <div class="detail-section">
            <h4>{{ t('knowledgeGraph.detail.tags') }}</h4>
            <div v-if="detail.tags.length" class="chip-wrap">
              <span v-for="tag in detail.tags" :key="tag.id" class="kg-chip">{{ tag.name }}</span>
            </div>
            <p v-else class="detail-none">{{ t('knowledgeGraph.detail.noTags') }}</p>
          </div>

          <div class="detail-section">
            <h4>{{ t('knowledgeGraph.detail.evidence') }}</h4>
            <button
              v-for="(item, index) in detail.evidence"
              :key="item.id || index"
              class="evidence-card"
              :title="t('knowledgeGraph.detail.openSource')"
              @click="openEvidence(item)"
            >
              <span class="evidence-snippet">{{ item.snippet || '—' }}</span>
              <span v-if="item.sourcePath" class="evidence-path">↗ {{ item.sourcePath }}</span>
            </button>
            <p v-if="!detail.evidence.length" class="detail-none">—</p>
          </div>

          <div class="detail-section">
            <h4>{{ t('knowledgeGraph.detail.factHistory') }}</h4>
            <div v-if="detail.factHistory?.length" class="fact-timeline">
              <div v-for="fact in detail.factHistory" :key="fact.id" class="fact-row" :class="fact.state">
                <span class="fact-badge">{{ fact.state === 'superseded' ? t('knowledgeGraph.detail.superseded') : t('knowledgeGraph.detail.active') }}</span>
                <span class="fact-body">{{ fact.predicate }} = {{ fact.object }}</span>
                <small>{{ fact.observedAt || fact.createdAt || '—' }}<template v-if="fact.validTo"> · {{ t('knowledgeGraph.detail.until') }} {{ fact.validTo }}</template><template v-if="fact.supersededBy"> · {{ t('knowledgeGraph.detail.replaced') }}</template></small>
              </div>
            </div>
            <p v-else class="detail-none">{{ t('knowledgeGraph.detail.noFactHistory') }}</p>
          </div>

          <div class="detail-section">
            <h4>{{ t('knowledgeGraph.detail.related') }}</h4>
            <div v-if="detail.related.length" class="related-list">
              <button v-for="item in detail.related" :key="item.id" class="related-item" @click="selectCard(item)">
                <span class="file-badge small" :class="item.group">{{ item.fileType }}</span>
                <span class="related-name">{{ item.title }}</span>
              </button>
            </div>
            <p v-else class="detail-none">{{ t('knowledgeGraph.detail.noRelated') }}</p>
          </div>
        </template>
      </aside>
    </section>
      </div>

      <aside class="insight-right">
        <div class="pane-head">
          <h2>{{ t('knowledgeGraph.graph.title') }}</h2>
          <nav class="kg-tabs compact">
            <button class="kg-tab" :class="{ active: tab === 'graph' }" @click="tab = 'graph'">{{ t('knowledgeGraph.graph.title') }}</button>
            <button class="kg-tab" :class="{ active: tab === 'governance' }" @click="tab = 'governance'">{{ t('knowledgeGraph.tab.governance') }}</button>
          </nav>
        </div>

        <div v-show="tab === 'graph'" class="graph-pane">
          <template v-if="graphModel.nodes.length">
            <p class="graph-hint">{{ t('knowledgeGraph.graph.hint') }}</p>
            <svg class="graph-svg" viewBox="0 0 560 460" role="img" aria-label="document knowledge graph">
              <g class="graph-edges">
                <line
                  v-for="edge in graphModel.edges"
                  :key="edge.id"
                  :x1="pos(edge.fromId).x" :y1="pos(edge.fromId).y"
                  :x2="pos(edge.toId).x" :y2="pos(edge.toId).y"
                  :class="{ muted: selectedConcept && edge.toId !== selectedConcept }"
                />
              </g>
              <g class="graph-nodes">
                <g
                  v-for="node in graphModel.nodes"
                  :key="node.id"
                  class="graph-node"
                  :class="[node.kind, { active: node.id === selectedConcept || node.id === selected?.id }]"
                  @click="onGraphNodeClick(node)"
                >
                  <template v-if="node.kind === 'concept'">
                    <circle :cx="pos(node.id).x" :cy="pos(node.id).y" r="17" />
                    <text class="concept-text" :x="pos(node.id).x" :y="pos(node.id).y + 31" text-anchor="middle">{{ truncated(node.label, 8) }}</text>
                  </template>
                  <template v-else>
                    <rect :x="pos(node.id).x - 48" :y="pos(node.id).y - 12" width="96" height="24" rx="7" />
                    <text class="doc-text" :x="pos(node.id).x" :y="pos(node.id).y + 4" text-anchor="middle">{{ truncated(node.label, 12) }}</text>
                  </template>
                </g>
              </g>
            </svg>
            <div class="graph-legend">
              <span><i class="legend-dot concept"></i>{{ t('knowledgeGraph.graph.concepts') }} {{ tagCount }}</span>
              <span><i class="legend-dot document"></i>{{ t('knowledgeGraph.graph.documents') }} {{ counts.all || 0 }}</span>
              <button v-if="selectedConcept" class="kg-btn small ghost" @click="selectedConcept = null">清除筛选</button>
            </div>
          </template>
          <div v-else class="graph-empty">
            <div class="empty-mark">◇</div>
            <p>{{ t('knowledgeGraph.graph.empty') }}</p>
          </div>
        </div>

        <section v-show="tab === 'governance'" class="gov-section">
      <div class="gov-grid">
        <div class="gov-column">
          <article class="gov-card">
            <div class="gov-card-head">
              <div><h3>{{ t('knowledgeGraph.governance.status') }}</h3><p>{{ t('knowledgeGraph.governance.hint') }}</p></div>
              <button class="kg-btn primary" :disabled="busy" @click="detectConflicts">{{ busy ? t('knowledgeGraph.governance.detecting') : t('knowledgeGraph.governance.detect') }}</button>
            </div>
            <div class="gov-stats">
              <div><strong>{{ govStatus.facts || 0 }}</strong><span>{{ t('knowledgeGraph.stats.facts') }}</span></div>
              <div><strong class="alert">{{ govStatus.openConflicts || 0 }}</strong><span>{{ t('knowledgeGraph.governance.openConflicts') }}</span></div>
              <div><strong>{{ govStatus.reviews || 0 }}</strong><span>{{ t('knowledgeGraph.governance.reviews') }}</span></div>
              <div><strong>{{ govStatus.decisions || 0 }}</strong><span>{{ t('knowledgeGraph.governance.decisions') }}</span></div>
            </div>
            <p v-if="detectResult" class="gov-notice">{{ t('knowledgeGraph.governance.detected', detectResult) }}</p>
          </article>

          <article class="gov-card">
            <h3>{{ t('knowledgeGraph.governance.conflicts') }}</h3>
            <div v-if="!govData.conflicts?.length" class="gov-empty">{{ t('knowledgeGraph.governance.noConflicts') }}</div>
            <div v-for="conflict in govData.conflicts" :key="conflict.id" class="conflict-card">
              <div class="conflict-top">
                <strong>{{ conflict.summary || conflict.id }}</strong>
                <span class="gov-badge" :class="conflict.status">{{ conflict.status }}</span>
              </div>
              <p class="conflict-meta">{{ conflict.conflictType }} · {{ conflict.predicate }}</p>
              <div v-if="conflict.status === 'open'" class="conflict-actions">
                <button class="kg-btn small" @click="review(conflict, 'accept_a')">{{ t('knowledgeGraph.governance.acceptA') }}</button>
                <button class="kg-btn small" @click="review(conflict, 'accept_b')">{{ t('knowledgeGraph.governance.acceptB') }}</button>
                <button class="kg-btn small ghost" @click="review(conflict, 'dismiss')">{{ t('knowledgeGraph.governance.dismiss') }}</button>
              </div>
            </div>
          </article>

          <article class="gov-card">
            <h3>{{ t('knowledgeGraph.governance.ledger') }}</h3>
            <div v-if="!govData.decisions?.length" class="gov-empty">{{ t('knowledgeGraph.governance.noDecisions') }}</div>
            <div v-for="decision in govData.decisions" :key="decision.id" class="ledger-row">
              <span class="gov-badge">{{ decision.action }}</span>
              <span class="ledger-target">{{ decision.targetType }} / {{ decision.targetId }}</span>
              <small>{{ decision.rationale || decision.actor }}</small>
            </div>
          </article>
        </div>

        <div class="gov-column">
          <article class="gov-card">
            <h3>{{ t('knowledgeGraph.governance.factForm') }}</h3>
            <div class="form-grid">
              <label>{{ t('knowledgeGraph.governance.subjectId') }}<input v-model="factForm.subjectId" class="kg-input" /></label>
              <label>{{ t('knowledgeGraph.governance.predicate') }}<input v-model="factForm.predicate" class="kg-input" placeholder="maps_to" /></label>
              <label>{{ t('knowledgeGraph.governance.object') }}<input v-model="factForm.object" class="kg-input" /></label>
              <label>{{ t('knowledgeGraph.governance.validFrom') }}<input v-model="factForm.validFrom" class="kg-input" placeholder="2026-12-04T00:00:00Z" /></label>
              <label class="span-2">{{ t('knowledgeGraph.governance.rationale') }}<input v-model="factForm.rationale" class="kg-input" /></label>
            </div>
            <button class="kg-btn primary" :disabled="busy" @click="recordFact">{{ t('knowledgeGraph.governance.recordFact') }}</button>
          </article>

          <article class="gov-card">
            <h3>{{ t('knowledgeGraph.governance.merge') }}</h3>
            <div class="form-grid">
              <label class="span-2">{{ t('knowledgeGraph.governance.sourceIds') }}<input v-model="mergeForm.sourceIds" class="kg-input" /></label>
              <label class="span-2">{{ t('knowledgeGraph.governance.targetId') }}<input v-model="mergeForm.targetId" class="kg-input" /></label>
              <label class="span-2">{{ t('knowledgeGraph.governance.rationale') }}<input v-model="mergeForm.rationale" class="kg-input" /></label>
            </div>
            <button class="kg-btn" :disabled="busy" @click="mergeEntities">{{ t('knowledgeGraph.governance.mergeButton') }}</button>
            <p class="gov-hint">{{ t('knowledgeGraph.governance.noPermission') }}</p>
          </article>

          <article class="gov-card">
            <h3>{{ t('knowledgeGraph.governance.facts') }}</h3>
            <div v-if="!govData.facts?.length" class="gov-empty">{{ t('knowledgeGraph.governance.noFacts') }}</div>
            <div v-for="fact in govData.facts" :key="fact.id" class="ledger-row">
              <span class="gov-badge info">事实</span>
              <span class="ledger-target"><strong>{{ fact.subjectId }}</strong> {{ fact.predicate }} = {{ fact.object }}</span>
              <small>observed {{ fact.observedAt }}</small>
            </div>
          </article>
        </div>
      </div>
    </section>
      </aside>
    </div>
  </div>
</template>

<script setup>
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import { electronService } from '@/services/electron'
import { buildDocumentGraph } from '../../../src-electron/knowledge-graph/document-cards.js'
import { radialLayout } from '../../../src-electron/knowledge-graph/layout.js'

const { t } = useI18n()
const router = useRouter()

// 作为「知识库」页面内的洞察视图嵌入时，隐藏独立页面标题并提供返回入口
defineProps({ embedded: { type: Boolean, default: false } })
defineEmits(['back-to-files'])

const tab = ref('graph')
const busy = ref(false)
const error = ref('')
const keyword = ref('')
const activeGroup = ref('all')
const searchMode = ref('hybrid')
const indexStatus = ref({})
const notice = ref('')
const cards = ref([])
const counts = ref({})
const selected = ref(null)
const detail = ref(null)
const selectedConcept = ref(null)
const groups = ['all', 'pdf', 'word', 'sheet', 'slide', 'text', 'other']

const govStatus = ref({})
const govData = reactive({ conflicts: [], facts: [], decisions: [], reviews: [], context: '' })
const detectResult = ref(null)
const factForm = reactive({ subjectId: '', predicate: 'maps_to', object: '', validFrom: '', rationale: '' })
const mergeForm = reactive({ sourceIds: '', targetId: '', rationale: '' })

const visibleCards = computed(() => {
  if (!selectedConcept.value) return cards.value
  return cards.value.filter(card => (card.tags || []).some(tag => tag.id === selectedConcept.value))
})
const tagCount = computed(() => new Set(cards.value.flatMap(card => card.tags.map(tag => tag.id))).size)
const chunkCount = computed(() => cards.value.reduce((sum, card) => sum + (card.chunkCount || 0), 0))
const evidenceCount = computed(() => cards.value.reduce((sum, card) => sum + (card.evidence?.length || 0), 0))
const groupLabel = id => t(`knowledgeGraph.filter.${id || 'all'}`)
const indexStatusText = computed(() => t(`knowledgeGraph.index.${indexStatus.value.state || 'ok'}`))

// 图谱只由文档卡片派生，不读取问数元数据
const graphModel = computed(() => {
  const graph = buildDocumentGraph(cards.value)
  const positions = radialLayout(graph.nodes, graph.edges, { width: 560, height: 460 })
  return { ...graph, positions }
})
const pos = id => graphModel.value.positions.get(id) || { x: 280, y: 230 }
const truncated = (label, max) => {
  const text = String(label || '')
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}
function onGraphNodeClick(node) {
  if (node.kind === 'concept') {
    selectedConcept.value = selectedConcept.value === node.id ? null : node.id
    return
  }
  const card = cards.value.find(item => item.id === node.id)
  if (card) selectCard(card)
}

let queryTimer = 0
async function loadDocs() {
  busy.value = true
  error.value = ''
  try {
    const response = await electronService.invoke('knowledge_docs_list', {
      keyword: keyword.value.trim(),
      group: activeGroup.value,
      mode: searchMode.value,
      limit: 200
    })
    if (!response?.success) throw new Error(response?.error || 'no response')
    cards.value = response.result?.cards || []
    counts.value = response.result?.counts || {}
    if (selected.value) {
      const refreshed = cards.value.find(card => card.id === selected.value.id)
      if (refreshed) await selectCard(refreshed, false)
    }
  } catch (e) {
    error.value = e.message
  } finally {
    busy.value = false
  }
}

async function selectCard(card, loadDetail = true) {
  selected.value = card
  if (!loadDetail) return
  detail.value = { ...card, evidence: card.evidence || [], related: [] }
  try {
    const response = await electronService.invoke('knowledge_docs_detail', {
      nodeId: card.nodeId,
      sourcePath: card.sourcePath
    })
    if (response?.success && response.result) detail.value = response.result
  } catch (_e) {
    // 详情加载失败时保留卡片自带的摘要与证据
  }
}

function reload() {
  keyword.value = ''
  activeGroup.value = 'all'
  selected.value = null
  detail.value = null
  selectedConcept.value = null
  notice.value = ''
  loadIndexStatus()
  return loadDocs()
}

/** 索引状态：把原本静默的 embedding 模型变更清理行为摊开显示 */
async function loadIndexStatus() {
  try {
    const response = await electronService.invoke('rag_index_status')
    if (response?.success) indexStatus.value = response.result || {}
  } catch (_e) { /* 状态条是可选信息，失败不阻塞主视图 */ }
}

/** 导出为可带走的双链 Markdown，落盘位置由用户选择 */
async function exportMarkdown() {
  busy.value = true
  notice.value = ''
  error.value = ''
  try {
    const response = await electronService.invoke('knowledge_docs_export', {})
    if (!response?.success) throw new Error(response?.error || 'export failed')
    if (!response.canceled) notice.value = t('knowledgeGraph.notice.exported', { path: response.filePath })
  } catch (e) {
    error.value = e.message
  } finally {
    busy.value = false
  }
}

/** 证据点回原文：跳到内置文件查看器并带上路径 */
function openEvidence(item) {
  const sourcePath = item?.sourcePath || detail.value?.sourcePath
  if (!sourcePath) return
  const name = String(sourcePath).split(/[\\/]/).pop() || '文档'
  const type = String(name).includes('.') ? String(name).split('.').pop().toLowerCase() : 'unknown'
  router.push({ path: '/file-viewer', query: { path: sourcePath, name, type } })
}

watch([keyword, activeGroup, searchMode], () => {
  window.clearTimeout(queryTimer)
  queryTimer = window.setTimeout(loadDocs, 220)
})

async function rebuild() {
  busy.value = true
  error.value = ''
  try {
    const response = await electronService.invoke('knowledge_graph_rebuild', { maxDocs: 300 })
    if (!response?.success) throw new Error(response?.error || 'rebuild failed')
    await loadDocs()
    await loadGovernance()
  } catch (e) {
    error.value = e.message
  } finally {
    busy.value = false
  }
}

// ---------- 治理面板 ----------
async function loadGovernance() {
  try {
    const [status, query] = await Promise.all([
      electronService.invoke('kg_governance_status'),
      electronService.invoke('kg_governance_query', { limit: 50 })
    ])
    if (status?.success) govStatus.value = status.result || {}
    if (query?.success) Object.assign(govData, query.result || {})
  } catch (e) {
    error.value = e.message
  }
}

async function detectConflicts() {
  busy.value = true
  try {
    const response = await electronService.invoke('kg_governance_detect', {})
    if (response?.success) {
      detectResult.value = response.result
      await loadGovernance()
    }
  } finally {
    busy.value = false
  }
}

async function review(conflict, decision) {
  if (!window.confirm(t('knowledgeGraph.governance.confirmReview'))) return
  busy.value = true
  try {
    await electronService.invoke('kg_governance_review', { conflictId: conflict.id, decision })
    await loadGovernance()
  } finally {
    busy.value = false
  }
}

async function recordFact() {
  if (!factForm.subjectId || !factForm.predicate || !factForm.object) return
  busy.value = true
  try {
    await electronService.invoke('kg_governance_record_fact', { ...factForm })
    factForm.object = ''
    factForm.rationale = ''
    await loadGovernance()
  } finally {
    busy.value = false
  }
}

async function mergeEntities() {
  if (!mergeForm.targetId || !mergeForm.sourceIds) return
  if (!window.confirm(t('knowledgeGraph.governance.confirmMerge'))) return
  busy.value = true
  try {
    await electronService.invoke('kg_governance_merge', {
      sourceIds: mergeForm.sourceIds.split(',').map(item => item.trim()).filter(Boolean),
      targetId: mergeForm.targetId,
      rationale: mergeForm.rationale
    })
    mergeForm.sourceIds = ''
    await Promise.all([loadGovernance(), loadDocs()])
  } finally {
    busy.value = false
  }
}

watch(tab, value => { if (value === 'governance') loadGovernance() })

onMounted(() => {
  loadDocs()
  loadGovernance()
  loadIndexStatus()
})
</script>

<style scoped>
.kg-page { padding: 28px 32px 48px; height: 100%; overflow-y: auto; box-sizing: border-box; color: var(--text-primary); }
.kg-page.is-embedded { padding: 22px 28px 32px; }
.kg-page.is-embedded .page-head { align-items: center; margin-bottom: 16px; }
.kg-page.is-embedded .page-title { font-size: 18px; margin: 0; }
.kg-page.is-embedded { display: flex; flex-direction: column; overflow: hidden; }

/* 文档与图谱并列 */
.insight-split { display: grid; grid-template-columns: minmax(340px, 1.05fr) minmax(320px, 0.95fr); gap: 14px; flex: 1; min-height: 0; }
.insight-left, .insight-right { min-width: 0; min-height: 0; position: relative; }
.insight-left { display: flex; flex-direction: column; }
.insight-left .doc-explorer { display: flex; flex-direction: column; gap: 12px; height: 100%; min-height: 0; }
.insight-left .filter-side { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; padding: 10px 12px; }
.insight-left .filter-search { flex: 1; min-width: 180px; margin-bottom: 0; }
.insight-left .filter-list { display: flex; flex-direction: row; flex-wrap: wrap; gap: 6px; flex: 1; justify-content: flex-end; }
.insight-left .filter-title, .insight-left .filter-foot { display: none; }
.insight-left .filter-item { padding: 5px 9px; white-space: nowrap; }
.insight-left .doc-main { flex: 1; min-height: 0; overflow-y: auto; padding-right: 4px; }
.insight-left .doc-grid { grid-template-columns: repeat(auto-fill, minmax(190px, 1fr)); }
.insight-left .doc-detail { position: absolute; inset: 0 0 0 auto; width: min(360px, 78%); z-index: 5; box-shadow: -10px 0 32px rgba(0, 0, 0, .14); }
.detail-close { position: absolute; top: 8px; right: 10px; border: none; background: transparent; color: var(--text-tertiary); font-size: 20px; line-height: 1; cursor: pointer; }
.detail-close:hover { color: var(--text-primary); }

.insight-right { border: 1px solid var(--border-color); border-radius: 12px; background: var(--bg-primary); display: flex; flex-direction: column; overflow: hidden; }
.pane-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 10px 14px 0; border-bottom: 1px solid var(--border-color); }
.pane-head h2 { font-size: 13px; font-weight: 600; margin: 0; white-space: nowrap; }
.kg-tabs.compact { margin: 0; border-bottom: none; }
.graph-pane { flex: 1; min-height: 0; overflow: auto; padding: 12px 14px 16px; }
.graph-hint { font-size: 11px; color: var(--text-tertiary); margin: 0 0 8px; }
.graph-svg { width: 100%; max-height: 460px; display: block; }
.graph-edges line { stroke: var(--border-color); stroke-width: 1.4; }
.graph-edges line.muted { opacity: .12; }
.graph-node { cursor: pointer; }
.graph-node circle { fill: #eef2ff; stroke: #6366f1; stroke-width: 2; transition: fill .15s; }
.graph-node.concept.active circle { fill: #6366f1; }
.graph-node rect { fill: var(--bg-secondary); stroke: var(--border-color); stroke-width: 1.2; }
.graph-node.document.active rect { stroke: var(--accent-color, #2563eb); stroke-width: 2; }
.graph-node text { font-size: 11px; fill: var(--text-secondary); pointer-events: none; }
.graph-node.concept text { font-weight: 600; fill: var(--text-primary); }
.graph-legend { display: flex; align-items: center; gap: 14px; flex-wrap: wrap; margin-top: 8px; font-size: 11px; color: var(--text-tertiary); }
.legend-dot { display: inline-block; width: 8px; height: 8px; border-radius: 50%; margin-right: 5px; }
.legend-dot.concept { background: #6366f1; }
.legend-dot.document { background: var(--accent-color, #2563eb); border-radius: 2px; }
.graph-empty { height: 100%; min-height: 260px; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 12px; color: var(--text-tertiary); font-size: 12px; text-align: center; }
.insight-right .gov-section { flex: 1; min-height: 0; overflow: auto; padding: 14px; }

@media (max-width: 820px) {
  .insight-split { grid-template-columns: 1fr; }
  .insight-right { min-height: 420px; }
}
.page-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; margin-bottom: 22px; }
.page-title { font-size: 22px; font-weight: 500; margin: 0 0 8px; }
.page-desc { font-size: 13px; color: var(--text-secondary); margin: 0; line-height: 1.6; max-width: 760px; }
.head-actions { display: flex; gap: 8px; }

.stat-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 14px; margin-bottom: 20px; }
.stat-card { display: flex; align-items: center; gap: 13px; background: var(--bg-secondary); border: 1px solid var(--border-color); border-radius: 12px; padding: 15px 16px; }
.stat-icon { width: 38px; height: 38px; border-radius: 10px; display: grid; place-items: center; font-size: 14px; font-weight: 600; }
.stat-icon.docs { background: #e3edff; color: #2563eb; }
.stat-icon.concept { background: #eeeaff; color: #6d5ce7; }
.stat-icon.field { background: #dcf5f1; color: #0d9488; }
.stat-icon.evidence { background: #fdf0d9; color: #d97706; }
.stat-value { font-size: 21px; font-weight: 500; }
.stat-label { font-size: 12px; color: var(--text-tertiary); margin-top: 2px; }

.kg-tabs { display: flex; gap: 4px; border-bottom: 1px solid var(--border-color); margin-bottom: 18px; }
.kg-tab { border: 0; background: transparent; color: var(--text-secondary); font-size: 13px; padding: 8px 14px; cursor: pointer; border-bottom: 2px solid transparent; margin-bottom: -1px; }
.kg-tab:hover { color: var(--text-primary); }
.kg-tab.active { color: var(--accent-color, #2563eb); border-bottom-color: var(--accent-color, #2563eb); font-weight: 500; }

.kg-btn { border: 1px solid var(--border-color); background: var(--bg-hover); color: var(--text-primary); border-radius: 8px; padding: 8px 14px; font-size: 13px; cursor: pointer; font-family: inherit; }
.kg-btn:hover:not(:disabled) { border-color: var(--accent-color, #2563eb); }
.kg-btn:disabled { opacity: .55; cursor: default; }
.kg-btn.primary { background: var(--accent-color, #2563eb); color: #fff; border-color: transparent; }
.kg-btn.ghost { background: transparent; }
.kg-btn.small { padding: 5px 10px; font-size: 12px; }
.kg-input { width: 100%; background: var(--bg-primary); color: var(--text-primary); border: 1px solid var(--border-color); border-radius: 8px; padding: 8px 10px; font-size: 13px; outline: none; font-family: inherit; box-sizing: border-box; }
.kg-input:focus { border-color: var(--accent-color, #2563eb); box-shadow: 0 0 0 2px rgba(37, 99, 235, .16); }
.kg-error { font-size: 13px; padding: 10px 12px; border-radius: 8px; background: rgba(244, 63, 94, .1); color: #e11d48; margin: 0 0 16px; }

/* ---------- 文档浏览 ---------- */
.doc-explorer { display: grid; grid-template-columns: 150px minmax(0, 1fr) 250px; gap: 12px; align-items: start; }
.filter-side { background: var(--bg-primary); border: 1px solid var(--border-color); border-radius: 12px; padding: 14px; }
.filter-search { position: relative; display: block; margin-bottom: 16px; }
.filter-search .kg-input { padding-left: 30px; }
.search-icon { position: absolute; left: 10px; top: 6px; font-size: 18px; color: var(--text-tertiary); }
.filter-title { display: none; }
.filter-list { display: flex; flex-direction: column; gap: 2px; }
.filter-item { display: flex; align-items: center; justify-content: space-between; gap: 8px; border: 1px solid transparent; background: transparent; border-radius: 7px; padding: 7px 9px; cursor: pointer; color: var(--text-secondary); font-size: 12px; font-family: inherit; text-align: left; }
.filter-item:hover { background: var(--bg-hover); }
.filter-item.active { background: rgba(37, 99, 235, .09); color: var(--accent-color, #2563eb); border-color: rgba(37, 99, 235, .22); font-weight: 500; }
.filter-count { font-size: 11px; color: var(--text-tertiary); background: var(--bg-secondary); border-radius: 9px; min-width: 20px; text-align: center; padding: 1px 6px; }
.filter-foot { font-size: 11px; color: var(--text-tertiary); line-height: 1.55; margin-top: 14px; padding-top: 12px; border-top: 1px solid var(--border-color); }

.doc-main { min-width: 0; }
.doc-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 12px; }
.doc-card { display: block; text-align: left; border: 1px solid var(--border-color); background: var(--bg-primary); border-radius: 12px; padding: 14px; cursor: pointer; font-family: inherit; color: var(--text-primary); transition: border-color .16s, transform .16s; min-height: 148px; }
.doc-card:hover { border-color: var(--accent-color, #2563eb); transform: translateY(-2px); }
.doc-card.selected { border-color: var(--accent-color, #2563eb); box-shadow: 0 0 0 2px rgba(37, 99, 235, .12); }
.doc-card-top { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 10px; }
.file-badge { font-size: 10px; font-weight: 500; padding: 2px 7px; border-radius: 5px; white-space: nowrap; }
.file-badge.pdf { background: #fee2e2; color: #b91c1c; }
.file-badge.word { background: #dbeafe; color: #1d4ed8; }
.file-badge.sheet { background: #dcf5f1; color: #0f766e; }
.file-badge.slide { background: #fef3c7; color: #b45309; }
.file-badge.text { background: #eeeaff; color: #6d5ce7; }
.file-badge.other { background: var(--bg-hover); color: var(--text-secondary); }
.file-badge.large { font-size: 12px; padding: 4px 9px; }
.file-badge.small { font-size: 9px; padding: 2px 5px; }
.doc-meta { font-size: 11px; color: var(--text-tertiary); }
.doc-title { font-size: 13px; font-weight: 500; margin: 0 0 7px; line-height: 1.45; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.doc-summary { font-size: 12px; color: var(--text-secondary); line-height: 1.55; margin: 0 0 11px; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; min-height: 36px; }
.doc-tags { display: flex; gap: 5px; flex-wrap: wrap; }
.doc-tag { font-size: 10px; padding: 2px 7px; border-radius: 9px; background: var(--bg-secondary); color: var(--text-secondary); border: 1px solid var(--border-color); }
.doc-tag.muted { color: var(--text-tertiary); border-style: dashed; }
.doc-empty { grid-column: 1 / -1; text-align: center; padding: 80px 20px; color: var(--text-tertiary); }
.empty-mark { font-size: 40px; color: var(--border-color); }
.doc-empty h3 { font-size: 14px; font-weight: 500; color: var(--text-secondary); margin: 14px 0 6px; }
.doc-empty p { font-size: 12px; margin: 0; line-height: 1.6; }

.doc-detail { background: var(--bg-primary); border: 1px solid var(--border-color); border-radius: 12px; padding: 16px; max-height: 660px; overflow-y: auto; }
.detail-hero { padding-bottom: 14px; border-bottom: 1px solid var(--border-color); }
.detail-hero h3 { font-size: 14px; font-weight: 500; margin: 10px 0 5px; word-break: break-word; }
.detail-path { font-size: 11px; color: var(--text-tertiary); margin: 0; word-break: break-all; line-height: 1.5; }
.detail-section { padding: 14px 0; border-bottom: 1px solid var(--border-color); }
.detail-section:last-child { border-bottom: 0; }
.detail-section h4 { font-size: 12px; font-weight: 600; margin: 0 0 9px; color: var(--text-secondary); }
.chip-wrap { display: flex; flex-wrap: wrap; gap: 5px; }
.kg-chip { font-size: 11px; padding: 3px 8px; border-radius: 12px; background: var(--bg-secondary); border: 1px solid var(--border-color); }
.evidence-card { font-size: 11px; line-height: 1.6; padding: 9px 10px; margin: 0 0 6px; border-radius: 7px; background: var(--bg-secondary); color: var(--text-secondary); }
.detail-none { font-size: 11px; color: var(--text-tertiary); margin: 0; }
.related-list { display: flex; flex-direction: column; gap: 4px; }
.related-item { display: flex; align-items: center; gap: 7px; border: 0; background: transparent; border-radius: 6px; padding: 5px 6px; cursor: pointer; text-align: left; color: var(--text-primary); font-family: inherit; font-size: 12px; }
.related-item:hover { background: var(--bg-hover); }
.related-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.detail-placeholder { text-align: center; padding: 70px 12px; color: var(--text-tertiary); }
.placeholder-mark { font-size: 34px; color: var(--border-color); }
.detail-placeholder h3 { font-size: 14px; font-weight: 500; color: var(--text-secondary); margin: 12px 0 6px; }
.detail-placeholder p { font-size: 12px; margin: 0; line-height: 1.6; }

/* ---------- 治理 ---------- */
.gov-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 14px; }
.gov-column { display: flex; flex-direction: column; gap: 14px; }
.gov-card { background: var(--bg-primary); border: 1px solid var(--border-color); border-radius: 12px; padding: 16px; }
.gov-card h3 { font-size: 14px; font-weight: 600; margin: 0 0 12px; }
.gov-card-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; }
.gov-card-head h3 { margin-bottom: 4px; }
.gov-card-head p { font-size: 12px; color: var(--text-tertiary); margin: 0; }
.gov-stats { display: grid; grid-template-columns: repeat(4, 1fr); gap: 10px; margin-top: 14px; }
.gov-stats div { background: var(--bg-secondary); border-radius: 8px; padding: 10px; text-align: center; }
.gov-stats strong { display: block; font-size: 18px; }
.gov-stats strong.alert { color: #d97706; }
.gov-stats span { font-size: 11px; color: var(--text-tertiary); }
.gov-notice { font-size: 12px; color: #0d9488; background: #dcf5f1; padding: 8px 10px; border-radius: 7px; margin: 12px 0 0; }
.gov-empty { font-size: 12px; color: var(--text-tertiary); padding: 16px 0; text-align: center; }
.conflict-card { border: 1px solid var(--border-color); border-radius: 9px; padding: 11px; margin-bottom: 8px; }
.conflict-top { display: flex; justify-content: space-between; gap: 8px; font-size: 13px; }
.conflict-meta { font-size: 11px; color: var(--text-tertiary); margin: 5px 0 9px; }
.conflict-actions { display: flex; gap: 6px; flex-wrap: wrap; }
.gov-badge { font-size: 10px; padding: 2px 8px; border-radius: 9px; background: var(--bg-hover); color: var(--text-secondary); white-space: nowrap; }
.gov-badge.open { background: #fdf0d9; color: #d97706; }
.gov-badge.resolved { background: #dcf5f1; color: #0d9488; }
.gov-badge.info { background: #e3edff; color: #2563eb; }
.ledger-row { display: flex; align-items: center; gap: 8px; padding: 8px 0; border-bottom: 1px solid var(--border-color); font-size: 12px; flex-wrap: wrap; }
.ledger-target { flex: 1; min-width: 0; word-break: break-all; }
.ledger-row small { width: 100%; color: var(--text-tertiary); font-size: 11px; }
.form-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; margin-bottom: 12px; }
.form-grid label { display: flex; flex-direction: column; gap: 5px; font-size: 11px; color: var(--text-secondary); }
.form-grid .span-2 { grid-column: span 2; }
.gov-hint { font-size: 11px; color: var(--text-tertiary); margin: 9px 0 0; line-height: 1.5; }

@media (max-width: 1180px) {
  .doc-explorer { grid-template-columns: 170px minmax(0, 1fr); }
  .doc-detail { grid-column: 1 / -1; max-height: none; }
}

/* ---------- 索引状态 / 检索模式 / 证据回溯 / 事实历史 ---------- */
.index-status { display: flex; align-items: center; gap: 9px; padding: 8px 12px; margin: 0 0 14px; border: 1px solid var(--border-color); border-radius: 9px; background: var(--bg-secondary); font-size: 11.5px; color: var(--text-secondary); }
.index-dot { width: 7px; height: 7px; border-radius: 50%; background: #3aa675; flex: none; }
.index-status.model_changed .index-dot { background: #e0a33a; }
.index-status.unconfigured .index-dot, .index-status.empty .index-dot { background: #c2c7d0; }
.index-text { flex: 1; min-width: 0; color: var(--text-primary); }
.index-meta { font-variant-numeric: tabular-nums; opacity: .85; white-space: nowrap; }
.kg-notice { margin: -6px 0 12px; font-size: 11.5px; color: #2f8c63; word-break: break-all; }
.mode-select { display: block; flex: none; }
.mode-select .kg-input { min-width: 104px; height: 30px; padding: 0 6px; font-size: 11.5px; cursor: pointer; }
.insight-left .mode-select { margin: 0; }
/* 并列视图里：第一行 = 搜索框 + 检索模式，第二行 = 横向紧凑类型筛选 */
.insight-left .filter-side { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 8px 10px; align-items: center; }
.insight-left .filter-search { grid-column: 1; min-width: 0; margin: 0; flex: none; }
.insight-left .mode-select { grid-column: 2; }
.insight-left .filter-list { grid-column: 1 / -1; display: flex; flex-direction: row; flex-wrap: wrap; justify-content: flex-start; gap: 6px; flex: none; }
.evidence-card { display: flex; flex-direction: column; gap: 4px; width: 100%; text-align: left; padding: 8px 10px; margin: 0 0 6px; border: 1px solid var(--border-color); border-radius: 7px; background: var(--bg-secondary); color: var(--text-secondary); font-size: 11px; line-height: 1.6; cursor: pointer; font-family: inherit; }
.evidence-card:hover { border-color: #3b6cf6; background: var(--bg-hover); }
.evidence-snippet { word-break: break-word; }
.evidence-path { font-size: 10px; color: var(--text-tertiary); word-break: break-all; }
.fact-timeline { display: flex; flex-direction: column; gap: 6px; }
.fact-row { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; padding: 7px 9px; border-radius: 7px; background: var(--bg-secondary); font-size: 11.5px; }
.fact-row.superseded { opacity: .72; }
.fact-badge { padding: 1px 6px; border-radius: 4px; font-size: 10px; background: rgba(58, 166, 117, .12); color: #2f8c63; white-space: nowrap; }
.fact-row.superseded .fact-badge { background: rgba(224, 163, 58, .14); color: #b57c20; }
.fact-body { flex: 1; min-width: 0; word-break: break-word; }
.fact-row small { width: 100%; font-size: 10px; color: var(--text-tertiary); }
</style>
