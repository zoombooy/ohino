<template>
  <section class="dq-panel">
    <div class="dq-panel-head">
      <div>
        <h2 class="dq-panel-title">{{ t('dataquery.console.title') }}</h2>
        <p class="dq-desc">{{ t('dataquery.console.desc') }}</p>
      </div>
    </div>

    <div class="dq-toolbar">
      <select v-model="datasourceId" class="dq-select ds-select" :disabled="!datasources.length" :aria-label="t('dataquery.console.pickDatasource')">
        <option v-if="!datasources.length" value="">{{ t('dataquery.empty') }}</option>
        <option v-for="ds in datasources" :key="ds.id" :value="ds.id">{{ ds.name }}</option>
      </select>
      <button type="button" class="dq-btn primary small" :disabled="!ready" @click="run">
        {{ running ? t('dataquery.console.running') : t('dataquery.console.run') }}
      </button>
      <button type="button" class="dq-btn small" :disabled="!ready" @click="check">{{ t('dataquery.console.check') }}</button>
    </div>

    <textarea
      v-model="sql"
      class="dq-textarea sql-input"
      rows="7"
      spellcheck="false"
      :placeholder="t('dataquery.console.sqlPlaceholder')"
      @keydown.ctrl.enter="run"
      @keydown.meta.enter="run"
    ></textarea>

    <p v-if="error" class="dq-error">{{ error }}</p>

    <div v-if="checkResult" class="result-box">
      <div class="result-head">
        <span class="dq-badge" :class="checkResult.ok ? 'ok' : 'warn'">
          {{ t(checkResult.ok ? 'dataquery.console.passed' : 'dataquery.console.rejected') }}
        </span>
      </div>
      <ul v-if="checkResult.errors?.length" class="error-list">
        <li v-for="(item, index) in checkResult.errors" :key="index">{{ item.message }}</li>
      </ul>
      <template v-if="checkResult.ok">
        <div v-if="checkResult.tables?.length" class="dq-label">{{ t('dataquery.console.tables') }}</div>
        <ul class="stat-list">
          <li v-for="item in checkResult.tables" :key="item.table">
            <span class="dq-code">{{ item.table }}</span>
            <span v-if="item.businessName">{{ item.businessName }}</span>
            <span class="dq-muted">
              {{ item.rowCount === null ? t('dataquery.console.unknownRows') : t('dataquery.metadata.rows', { n: item.rowCount }) }}
              · {{ item.columnCount ?? '?' }} {{ t('dataquery.metadata.columns') }}
            </span>
          </li>
        </ul>
        <template v-if="checkResult.plan">
          <div class="dq-label">{{ t('dataquery.console.plan') }}</div>
          <pre class="dq-code plan">{{ checkResult.plan }}</pre>
        </template>
        <p v-if="checkResult.note" class="dq-muted">{{ checkResult.note }}</p>
      </template>
    </div>

    <div v-if="result" class="result-box">
      <div class="result-head">
        <span>{{ t('dataquery.console.rows', { rows: result.rows.length }) }}</span>
        <span class="dq-muted">{{ t('dataquery.console.elapsed', { ms: result.durationMs }) }}</span>
        <span v-if="result.truncated" class="dq-badge warn">{{ t('dataquery.console.truncated') }}</span>
      </div>
      <p v-if="!result.rows.length" class="dq-muted">{{ t('dataquery.console.empty') }}</p>
      <div v-else class="table-scroll result-scroll">
        <table class="dq-table">
          <thead>
            <tr><th v-for="(name, index) in result.columns" :key="index">{{ name }}</th></tr>
          </thead>
          <tbody>
            <tr v-for="(row, rowIndex) in result.rows" :key="rowIndex">
              <td v-for="(cell, cellIndex) in row" :key="cellIndex">{{ cell === null ? '' : cell }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <p v-if="!running && !result && !checkResult && !error" class="dq-empty">{{ t('dataquery.console.empty') }}</p>
  </section>
</template>

<script setup>
import { ref, computed, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { electronService } from '@/services/electron'

const props = defineProps({
  // 只传入已启用的数据源：停用的数据源不允许查询
  datasources: { type: Array, default: () => [] }
})

const { t } = useI18n()

const datasourceId = ref('')
const sql = ref('')
const running = ref(false)
const result = ref(null)
const checkResult = ref(null)
const error = ref('')

const ready = computed(() => !!datasourceId.value && !!sql.value.trim() && !running.value)

watch(() => props.datasources.map(item => item.id).join(','), () => {
  if (!props.datasources.some(item => item.id === datasourceId.value)) datasourceId.value = props.datasources[0]?.id || ''
}, { immediate: true })

// 改动 SQL 或数据源后，上一次的结果与校验就不再对应当前输入
watch([sql, datasourceId], () => {
  result.value = null
  checkResult.value = null
  error.value = ''
})

async function run() {
  if (!ready.value) return
  running.value = true
  result.value = null
  checkResult.value = null
  error.value = ''
  try {
    const res = await electronService.invoke('dataquery_run_query', { datasourceId: datasourceId.value, sql: sql.value })
    if (res?.success) result.value = res.result
    else error.value = res?.error || ''
  } finally {
    running.value = false
  }
}

async function check() {
  if (!ready.value) return
  result.value = null
  checkResult.value = null
  error.value = ''
  const res = await electronService.invoke('dataquery_explain_sql', { datasourceId: datasourceId.value, sql: sql.value })
  if (res?.success) checkResult.value = res.result
  else error.value = res?.error || ''
}
</script>

<style scoped>
.ds-select { max-width: 280px; }
.sql-input { width: 100%; box-sizing: border-box; }
.result-box { margin-top: 14px; border-top: 1px solid var(--border-color); padding-top: 12px; }
.result-head { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; font-size: 13px; color: var(--text-primary); margin-bottom: 8px; }
.error-list { margin: 6px 0 0; padding-left: 18px; font-size: 12px; color: #dc2626; }
.stat-list { list-style: none; margin: 6px 0 10px; padding: 0; display: flex; flex-direction: column; gap: 4px; font-size: 12px; }
.stat-list li { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
.plan { margin: 6px 0 0; padding: 10px; background: var(--bg-primary); border: 1px solid var(--border-color); border-radius: 8px; max-height: 260px; overflow: auto; }
.result-scroll { max-height: 440px; overflow: auto; }
.result-scroll th { position: sticky; top: 0; background: var(--bg-secondary); }
</style>
