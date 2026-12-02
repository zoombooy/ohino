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
          </tr>
        </tbody>
      </table>
      <div class="load-row">
        <span class="dq-muted">{{ t('dataquery.audit.limitHint', { n: logs.length }) }}</span>
        <button type="button" class="dq-btn small" @click="loadMore">{{ t('dataquery.audit.loadMore') }}</button>
      </div>
    </div>
  </section>
</template>

<script setup>
import { ref, watch } from 'vue'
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
</style>
