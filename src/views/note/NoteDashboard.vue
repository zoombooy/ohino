<template>
  <div class="note-dashboard">
    <div class="dashboard-inner">
      <div class="dash-heading">
        <h1 class="dash-title">{{ t('note.dashboard.title') }}</h1>
        <p class="dash-subtitle">{{ t('note.dashboard.subtitle') }}</p>
      </div>

      <!-- 概览数字：细线分栏，无卡片 -->
      <section class="overview-strip">
        <div class="overview-cell">
          <span class="overview-value">{{ stats.total }}</span>
          <span class="overview-label">{{ t('note.dashboard.totalNotes') }}</span>
        </div>
        <div class="overview-cell">
          <span class="overview-value">{{ stats.words }}</span>
          <span class="overview-label">{{ t('note.dashboard.totalWords') }}</span>
        </div>
        <div class="overview-cell">
          <span class="overview-value">{{ stats.notebooks }}</span>
          <span class="overview-label">{{ t('note.dashboard.notebooks') }}</span>
        </div>
        <div class="overview-cell">
          <span class="overview-value overview-value--muted">{{ stats.updatedToday }}</span>
          <span class="overview-label">{{ t('note.dashboard.updatedToday') }}</span>
        </div>
      </section>

      <div class="dash-columns">
        <!-- 笔记本分布：淡墨横条 + 文字，不用彩色 -->
        <section class="dash-section">
          <h2 class="dash-section-title">{{ t('note.dashboard.distribution') }}</h2>
          <div v-if="distribution.length" class="dist-list">
            <button
              v-for="row in distribution"
              :key="row.id"
              class="dist-row"
              @click="emit('open-notebook', row.id)"
            >
              <span class="dist-name">{{ row.name }}</span>
              <span class="dist-track"><span class="dist-fill" :style="{ width: row.percent + '%' }"></span></span>
              <span class="dist-count">{{ row.count }}</span>
            </button>
          </div>
          <p v-else class="dash-empty">{{ t('note.dashboard.noNotes') }}</p>
        </section>

        <!-- 最近编辑：细线列表 -->
        <section class="dash-section">
          <h2 class="dash-section-title">{{ t('note.dashboard.recent') }}</h2>
          <div v-if="recent.length" class="recent-list">
            <button
              v-for="note in recent"
              :key="note.id"
              class="recent-row"
              @click="emit('open-note', note.id)"
            >
              <span class="recent-dot" aria-hidden="true"></span>
              <span class="recent-title">{{ note.title || t('note.untitledNote') }}</span>
              <span class="recent-time">{{ formatTime(note.updatedAt) }}</span>
            </button>
          </div>
          <p v-else class="dash-empty">{{ t('note.dashboard.noNotes') }}</p>
        </section>
      </div>

      <!-- 继续创作：单一动作，克制 -->
      <div class="dash-actions">
        <button class="dash-primary" @click="emit('create-note')">
          <Plus :size="14" :stroke-width="2" />
          {{ t('note.dashboard.newNote') }}
        </button>
        <span class="dash-hint">{{ t('note.dashboard.hint') }}</span>
      </div>
    </div>
  </div>
</template>

<script setup>
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { Plus } from 'lucide-vue-next'

const props = defineProps({
  notes: { type: Array, default: () => [] },
  notebooks: { type: Array, default: () => [] },
  locale: { type: String, default: 'zh-CN' }
})
const emit = defineEmits(['open-note', 'open-notebook', 'create-note'])
const { t } = useI18n()

const plainText = (html) => {
  if (!html) return ''
  return String(html).replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim()
}

const stats = computed(() => {
  const notes = props.notes || []
  const words = notes.reduce((sum, n) => sum + plainText(n.content).length, 0)
  const today = new Date()
  const updatedToday = notes.filter((n) => {
    if (!n.updatedAt) return false
    const d = new Date(n.updatedAt)
    return d.getFullYear() === today.getFullYear() && d.getMonth() === today.getMonth() && d.getDate() === today.getDate()
  }).length
  return {
    total: notes.length,
    words,
    notebooks: (props.notebooks || []).length,
    updatedToday
  }
})

const distribution = computed(() => {
  const notes = props.notes || []
  const total = notes.length || 1
  const rows = (props.notebooks || []).map((nb) => ({
    id: nb.id,
    name: nb.name || t('note.sidebar.unknownNotebook'),
    count: notes.filter((n) => n.notebookId === nb.id).length
  }))
  const loose = notes.filter((n) => !n.notebookId).length
  if (loose) rows.unshift({ id: '__uncategorized', name: t('note.sidebar.uncategorized'), count: loose })
  return rows
    .filter((r) => r.count > 0)
    .sort((a, b) => b.count - a.count)
    .map((r) => ({ ...r, percent: Math.round((r.count / total) * 100) }))
})

const recent = computed(() => {
  return [...(props.notes || [])]
    .filter((n) => n.updatedAt)
    .sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt))
    .slice(0, 6)
})

const formatTime = (dateStr) => {
  try {
    const date = new Date(dateStr)
    const diffMin = Math.floor((Date.now() - date.getTime()) / 60000)
    if (diffMin < 1) return t('note.time.justNow')
    if (diffMin < 60) return t('note.time.minutesAgo', { count: diffMin })
    const diffHour = Math.floor(diffMin / 60)
    if (diffHour < 24) return t('note.time.hoursAgo', { count: diffHour })
    const diffDay = Math.floor(diffHour / 24)
    if (diffDay < 30) return t('note.time.daysAgo', { count: diffDay })
    return date.toLocaleDateString(props.locale)
  } catch {
    return ''
  }
}
</script>

<style scoped>
.note-dashboard {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  background-color: var(--bg-primary);
}
.dashboard-inner {
  max-width: 860px;
  margin: 0 auto;
  padding: 48px 40px 64px;
}
.dash-heading {
  margin-bottom: 32px;
}
.dash-title {
  font-size: var(--fs-2xl);
  font-weight: var(--fw-medium);
  color: var(--text-primary);
  margin: 0 0 6px;
  letter-spacing: -0.01em;
}
.dash-subtitle {
  font-size: var(--fs-sm);
  color: var(--text-tertiary);
  margin: 0;
}

/* 概览数字：一条细线分隔的连续带，不做独立卡片 */
.overview-strip {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  border-top: 1px solid var(--border-color);
  border-bottom: 1px solid var(--border-color);
  padding: 18px 0;
  margin-bottom: 36px;
}
.overview-cell {
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding: 0 20px;
  border-left: 1px solid var(--border-color);
}
.overview-cell:first-child {
  padding-left: 0;
  border-left: none;
}
.overview-value {
  font-size: 26px;
  font-weight: var(--fw-medium);
  line-height: 1;
  color: var(--accent-color);
  font-variant-numeric: tabular-nums;
}
.overview-value--muted {
  color: var(--text-primary);
}
.overview-label {
  font-size: var(--fs-xs);
  color: var(--text-tertiary);
}

.dash-columns {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 48px;
}
.dash-section-title {
  font-size: var(--fs-sm);
  font-weight: var(--fw-semibold);
  color: var(--text-secondary);
  margin: 0 0 14px;
  padding-bottom: 10px;
  border-bottom: 1px solid var(--border-color);
}

/* 分布：细横条 + 文字，颜色只表达计量不表达分类 */
.dist-list,
.recent-list {
  display: flex;
  flex-direction: column;
}
.dist-row {
  display: grid;
  grid-template-columns: 96px 1fr 28px;
  align-items: center;
  gap: 12px;
  width: 100%;
  padding: 9px 0;
  border: none;
  background: transparent;
  cursor: pointer;
  text-align: left;
  font-family: inherit;
}
.dist-name {
  font-size: var(--fs-sm);
  color: var(--text-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.dist-track {
  height: 4px;
  background-color: var(--bg-hover);
  border-radius: var(--radius-pill);
  overflow: hidden;
}
.dist-fill {
  display: block;
  height: 100%;
  background-color: var(--accent-color);
  opacity: 0.72;
  border-radius: var(--radius-pill);
}
.dist-count {
  font-size: var(--fs-xs);
  color: var(--text-tertiary);
  text-align: right;
  font-variant-numeric: tabular-nums;
}

.recent-row {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  padding: 10px 0;
  border: none;
  border-bottom: 1px solid var(--border-color);
  background: transparent;
  cursor: pointer;
  text-align: left;
  font-family: inherit;
}
.recent-row:last-child {
  border-bottom: none;
}
.recent-dot {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background-color: var(--border-strong);
  flex-shrink: 0;
}
.recent-title {
  flex: 1;
  min-width: 0;
  font-size: var(--fs-base);
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.recent-time {
  flex-shrink: 0;
  font-size: var(--fs-xs);
  color: var(--text-tertiary);
}
.dist-row:hover .dist-name,
.recent-row:hover .recent-title {
  color: var(--accent-color);
}

.dash-empty {
  font-size: var(--fs-sm);
  color: var(--text-tertiary);
  margin: 4px 0;
}

.dash-actions {
  display: flex;
  align-items: center;
  gap: 14px;
  margin-top: 40px;
  padding-top: 24px;
  border-top: 1px solid var(--border-color);
}
.dash-primary {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 8px 14px;
  border: none;
  border-radius: var(--radius-xs);
  background-color: var(--accent-color);
  color: var(--on-accent);
  font-size: var(--fs-sm);
  font-family: inherit;
  cursor: pointer;
}
.dash-primary:hover {
  background-color: var(--accent-hover);
}
.dash-hint {
  font-size: var(--fs-xs);
  color: var(--text-tertiary);
}

@media (max-width: 720px) {
  .dashboard-inner { padding: 32px 20px 48px; }
  .overview-strip { grid-template-columns: repeat(2, 1fr); row-gap: 18px; }
  .overview-cell:nth-child(3) { padding-left: 0; border-left: none; }
  .dash-columns { grid-template-columns: 1fr; gap: 32px; }
}
</style>
