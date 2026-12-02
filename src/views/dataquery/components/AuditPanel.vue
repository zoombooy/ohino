<template>
  <section class="dq-panel">
    <div class="dq-panel-head">
      <div>
        <h2 class="dq-panel-title">{{ t('dataquery.audit.title') }}</h2>
        <p class="dq-desc">{{ t('dataquery.audit.desc') }}</p>
      </div>
      <select v-model="filter" class="dq-select filter-select">
        <option value="">{{ t('dataquery.audit.all') }}</option>
        <option v-for="ds in datasources" :key="ds.id" :value="ds.id">{{ ds.name }}</option>
      </select>
    </div>

    <p v-if="error" class="dq-error">{{ error }}</p>
    <p v-if="!logs.length" class="dq-empty">{{ t('dataquery.audit.empty') }}</p>
    <div v-else class="table-scroll">
      <table class="dq-table">
        <thead>
          <tr>
            <th>{{ t('dataquery.audit.time') }}</th>
            <th>{{ t('dataquery.audit.source') }}</th>
            <th>{{ t('dataquery.audit.status') }}</th>
            <th>{{ t('dataquery.audit.approval') }}</th>
            <th>{{ t('dataquery.audit.sql') }}</th>
            <th>{{ t('dataquery.audit.rows') }}</th>
            <th>{{ t('dataquery.audit.duration') }}</th>
            <th>{{ t('dataquery.audit.detail') }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="item in logs" :key="item.id">
            <td class="nowrap dq-muted">{{ formatTime(item.createdAt) }}</td>
            <td>{{ t(item.source === 'ui' ? 'dataquery.audit.sourceUi' : 'dataquery.audit.sourceAgent') }}</td>
            <td>
              <span class="dq-badge" :class="statusClass(item.status)">{{ statusLabel(item.status) }}</span>
            </td>
            <td class="nowrap dq-muted">{{ t(item.approval ? 'dataquery.audit.approvalYes' : 'dataquery.audit.approvalNo') }}</td>
            <td class="sql-cell">
              <pre class="dq-code">{{ item.sql }}</pre>
              <span v-if="item.error" class="dq-error in-cell">{{ t('dataquery.audit.error') }}：{{ item.error }}</span>
            </td>
            <td class="dq-muted">{{ item.rowCount ?? '-' }}</td>
            <td class="dq-muted">{{ item.durationMs != null ? `${item.durationMs} ms` : '-' }}</td>
            <td><button type="button" class="dq-btn small" @click="selected = item">{{ t('dataquery.audit.detail') }}</button></td>
          </tr>
        </tbody>
      </table>
      <div class="load-row">
        <span class="dq-muted">{{ t('dataquery.audit.limitHint', { n: logs.length }) }}</span>
        <button type="button" class="dq-btn small" @click="loadMore">{{ t('dataquery.audit.loadMore') }}</button>
      </div>
    </div>

    <div v-if="selected" class="audit-mask" @click.self="selected = null">
      <aside class="audit-drawer">
        <div class="audit-drawer-head">
          <div>
            <h3>{{ t('dataquery.audit.detailTitle') }}</h3>
            <p class="dq-muted">{{ formatTime(selected.createdAt) }} · {{ datasourceName(selected.datasourceId) }}</p>
          </div>
          <button type="button" class="dq-btn small" @click="selected = null">{{ t('dataquery.audit.close') }}</button>
        </div>
        <div class="audit-drawer-body">
          <section v-if="ctx.question" class="audit-block">
            <h4>{{ t('dataquery.audit.question') }}</h4>
            <p class="audit-text">{{ ctx.question }}</p>
          </section>

          <section class="audit-block">
            <h4>{{ t('dataquery.audit.why') }}</h4>
            <template v-if="ctx.terms?.length">
              <div v-for="(term, index) in ctx.terms" :key="index" class="audit-item">
                <strong>{{ term.name || String(term) }}</strong>
                <p v-if="term.definition || term.notes">{{ clip(term.definition || term.notes, 400) }}</p>
              </div>
            </template>
            <p v-else class="dq-muted">{{ t('dataquery.audit.noContext') }}</p>
          </section>

          <section v-if="ctx.examples?.length" class="audit-block">
            <h4>{{ t('dataquery.audit.examples') }}</h4>
            <ul class="audit-list">
              <li v-for="(example, index) in ctx.examples" :key="index">{{ typeof example === 'string' ? example : (example.question || '') }}</li>
            </ul>
          </section>

          <section class="audit-block">
            <h4>{{ t('dataquery.audit.tables') }}</h4>
            <p class="audit-text">{{ (ctx.tables?.length ? ctx.tables : selected.tables || []).join('、') || '-' }}</p>
          </section>

          <section class="audit-block">
            <h4>{{ t('dataquery.audit.checks') }}</h4>
            <ul v-if="ctx.warnings?.length" class="audit-list warnings">
              <li v-for="(warning, index) in ctx.warnings" :key="index">{{ warning }}</li>
            </ul>
            <p v-else class="dq-muted">{{ t('dataquery.audit.noWarnings') }}</p>
          </section>

          <section class="audit-block">
            <h4>{{ t('dataquery.audit.sqlFull') }}</h4>
            <pre class="dq-code audit-sql">{{ selected.sql }}</pre>
          </section>

          <section class="audit-block audit-meta">
            <span>{{ t('dataquery.audit.status') }}: {{ statusLabel(selected.status) }}</span>
            <span>{{ t('dataquery.audit.rows') }}: {{ selected.rowCount ?? '-' }}</span>
            <span>{{ t('dataquery.audit.duration') }}: {{ selected.durationMs != null ? `${selected.durationMs} ms` : '-' }}</span>
            <span>{{ t('dataquery.audit.approval') }}: {{ t(selected.approval ? 'dataquery.audit.approvalYes' : 'dataquery.audit.approvalNo') }}</span>
            <span v-if="selected.error">{{ t('dataquery.audit.error') }}: {{ selected.error }}</span>
          </section>
        </div>
      </aside>
    </div>
  </section>
</template>

<script setup>
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { electronService } from '@/services/electron'

const props = defineProps({
  datasources: { type: Array, default: () => [] }
})

const { t } = useI18n()

const STEP = 100
const filter = ref('')
const limit = ref(STEP)
const logs = ref([])
const error = ref('')
const selected = ref(null)
const ctx = computed(() => selected.value?.context || {})

function datasourceName(id) {
  return props.datasources.find(item => item.id === id)?.name || id || '-'
}

function clip(text, max) {
  const value = String(text || '')
  return value.length > max ? `${value.slice(0, max)}…` : value
}

// 状态 → i18n 键 / 徽标颜色。只认这三个已知值，避免把任意字符串拼进文案键
const STATUS = {
  success: { key: 'statusSuccess', cls: 'ok' },
  rejected: { key: 'statusRejected', cls: 'warn' },
  error: { key: 'statusError', cls: 'warn' }
}

function statusLabel(status) {
  const entry = STATUS[status]
  return entry ? t(`dataquery.audit.${entry.key}`) : status || '-'
}

function statusClass(status) {
  return STATUS[status]?.cls || 'muted'
}

function formatTime(value) {
  return value ? String(value).slice(0, 19).replace('T', ' ') : ''
}

async function load() {
  const dsId = filter.value
  const res = await electronService.invoke('dataquery_list_query_logs', { datasourceId: dsId || undefined, limit: limit.value })
  if (dsId !== filter.value) return
  if (res?.success) logs.value = res.logs || []
  else error.value = res?.error || ''
}

watch(filter, () => {
  limit.value = STEP
  load()
})

function loadMore() {
  limit.value += STEP
  load()
}

load()
</script>

<style scoped>
.filter-select { max-width: 260px; }
.table-scroll { overflow-x: auto; }
.nowrap { white-space: nowrap; }
.sql-cell { min-width: 260px; max-width: 560px; }
.sql-cell pre { margin: 0; }
.in-cell { margin-top: 4px; }
.load-row { display: flex; justify-content: space-between; align-items: center; gap: 12px; margin-top: 10px; }
.audit-mask { position: fixed; inset: 0; background: rgba(0, 0, 0, 0.42); z-index: 90; display: flex; justify-content: flex-end; }
.audit-drawer { width: min(640px, 94vw); height: 100%; background: var(--bg-panel, var(--bg-primary, #fff)); color: var(--text-primary); box-shadow: -8px 0 32px rgba(0, 0, 0, 0.18); display: flex; flex-direction: column; }
.audit-drawer-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; padding: 18px 20px 12px; border-bottom: 1px solid var(--border-color); }
.audit-drawer-head h3 { margin: 0 0 4px; font-size: 15px; }
.audit-drawer-head p { margin: 0; font-size: 12px; }
.audit-drawer-body { overflow-y: auto; padding: 6px 20px 24px; }
.audit-block { padding: 12px 0; border-bottom: 1px solid var(--border-color); }
.audit-block h4 { margin: 0 0 8px; font-size: 12px; color: var(--text-tertiary); font-weight: 600; letter-spacing: 0.03em; }
.audit-text { margin: 0; font-size: 13px; line-height: 1.6; white-space: pre-wrap; word-break: break-word; }
.audit-item { margin-bottom: 10px; font-size: 13px; line-height: 1.55; }
.audit-item p { margin: 3px 0 0; color: var(--text-secondary); white-space: pre-wrap; }
.audit-list { margin: 0; padding-left: 18px; font-size: 13px; line-height: 1.7; }
.audit-list.warnings { color: #b45309; }
.audit-sql { max-height: 260px; overflow: auto; white-space: pre-wrap; word-break: break-all; font-size: 12px; }
.audit-meta { display: flex; flex-wrap: wrap; gap: 8px 18px; font-size: 12px; color: var(--text-secondary); }
</style>
