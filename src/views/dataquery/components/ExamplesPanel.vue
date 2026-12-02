<template>
  <div>
    <!-- 回流：Agent 跑成功的查询，确认口径后采纳为示例 -->
    <section class="dq-panel">
      <div class="dq-panel-head">
        <div>
          <h2 class="dq-panel-title">{{ t('dataquery.examples.adoptTitle') }}</h2>
          <p class="dq-desc">{{ t('dataquery.examples.adoptDesc') }}</p>
        </div>
        <span class="dq-badge">{{ adoptable.length }}</span>
      </div>

      <div v-if="!adoptable.length" class="dq-empty">{{ t('dataquery.examples.adoptEmpty') }}</div>
      <div v-else class="adopt-list">
        <div v-for="item in adoptable" :key="item.id" class="adopt-item">
          <div class="adopt-meta">
            <span class="dq-badge">{{ datasourceName(item.datasourceId) }}</span>
            <span class="dq-muted">{{ formatTime(item.createdAt) }}</span>
            <span class="dq-muted">{{ t('dataquery.console.rows', { rows: item.rowCount ?? '?' }) }}</span>
          </div>
          <pre class="dq-code adopt-sql">{{ item.sql }}</pre>
          <div class="adopt-actions">
            <input v-model="questions[item.id]" class="dq-input grow" :placeholder="t('dataquery.examples.questionPlaceholder')" />
            <button type="button" class="dq-btn primary small" :disabled="adopting === item.id" @click="adopt(item)">
              {{ t('dataquery.examples.adopt') }}
            </button>
          </div>
        </div>
      </div>
      <p v-if="error" class="dq-error">{{ error }}</p>
    </section>

    <section class="dq-panel">
      <div class="dq-panel-head">
        <div>
          <h2 class="dq-panel-title">{{ t('dataquery.examples.title') }}</h2>
          <p class="dq-desc">{{ t('dataquery.examples.desc') }}</p>
        </div>
        <button type="button" class="dq-btn primary small" @click="adding = !adding">{{ t('dataquery.examples.add') }}</button>
      </div>

      <form v-if="adding" class="add-form" @submit.prevent="add">
        <div class="add-grid">
          <div class="form-row">
            <label class="dq-label">{{ t('dataquery.statDatasources') }}</label>
            <select v-model="draft.datasourceId" class="dq-select">
              <option v-for="ds in datasources" :key="ds.id" :value="ds.id">{{ ds.name }}</option>
            </select>
          </div>
          <div class="form-row">
            <label class="dq-label">{{ t('dataquery.examples.questionShort') }}</label>
            <input v-model="draft.question" class="dq-input" />
          </div>
          <div class="form-row span-2">
            <label class="dq-label">{{ t('dataquery.examples.sql') }}</label>
            <textarea v-model="draft.sql" class="dq-textarea" rows="3"></textarea>
            <span class="dq-hint">{{ t('dataquery.console.sqlPlaceholder') }}</span>
          </div>
        </div>
        <div class="form-actions">
          <button type="button" class="dq-btn" @click="adding = false">{{ t('dataquery.cancel') }}</button>
          <button type="submit" class="dq-btn primary">{{ t('dataquery.save') }}</button>
        </div>
      </form>

      <div v-if="!examples.length" class="dq-empty">{{ t('dataquery.examples.empty') }}</div>
      <div v-else class="table-scroll">
        <table class="dq-table">
          <thead>
            <tr>
              <th>{{ t('dataquery.statDatasources') }}</th>
              <th>{{ t('dataquery.examples.questionShort') }}</th>
              <th>{{ t('dataquery.examples.sql') }}</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="item in examples" :key="item.id">
              <td class="nowrap">{{ datasourceName(item.datasourceId) }}</td>
              <td class="question-cell">
                {{ item.question }}
                <span class="dq-badge" :class="item.source === 'adopted' ? 'ok' : 'muted'">
                  {{ t(item.source === 'adopted' ? 'dataquery.examples.sourceAdopted' : 'dataquery.examples.sourceManual') }}
                </span>
                <span v-if="item.note" class="dq-muted">{{ item.note }}</span>
              </td>
              <td class="dq-code sql-cell">{{ item.sql }}</td>
              <td class="row-actions">
                <button type="button" class="dq-btn small danger" @click="remove(item)">{{ t('dataquery.delete') }}</button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>
  </div>
</template>

<script setup>
import { ref, reactive, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { electronService } from '@/services/electron'

const props = defineProps({
  datasources: { type: Array, default: () => [] }
})
const emit = defineEmits(['change'])

const { t } = useI18n()

const adoptable = ref([])
const examples = ref([])
// 每条待采纳查询对应的问题：默认带入 Agent 当时收到的用户提问，采纳前可以修改
const questions = reactive({})
const adopting = ref('')
const adding = ref(false)
const error = ref('')
const draft = reactive({ datasourceId: '', question: '', sql: '' })

watch(() => props.datasources.map(item => item.id).join(','), () => {
  if (!props.datasources.some(item => item.id === draft.datasourceId)) draft.datasourceId = props.datasources[0]?.id || ''
}, { immediate: true })

function datasourceName(id) {
  return props.datasources.find(item => item.id === id)?.name || id
}

function formatTime(value) {
  return value ? String(value).slice(0, 19).replace('T', ' ') : ''
}

async function load() {
  const [adoptableRes, examplesRes] = await Promise.all([
    electronService.invoke('dataquery_list_adoptable', { limit: 50 }),
    electronService.invoke('dataquery_list_examples', {})
  ])
  if (adoptableRes?.success) {
    adoptable.value = adoptableRes.queries || []
    for (const item of adoptable.value) {
      if (!(item.id in questions)) questions[item.id] = item.question || ''
    }
  } else {
    error.value = adoptableRes?.error || ''
  }
  if (examplesRes?.success) examples.value = examplesRes.examples || []
  else error.value = examplesRes?.error || ''
}

async function adopt(item) {
  error.value = ''
  adopting.value = item.id
  try {
    const res = await electronService.invoke('dataquery_adopt_query', { logId: item.id, question: questions[item.id] })
    if (!res?.success) {
      error.value = res?.error || ''
      return
    }
    await load()
    emit('change')
  } finally {
    adopting.value = ''
  }
}

async function add() {
  error.value = ''
  const res = await electronService.invoke('dataquery_save_example', {
    datasourceId: draft.datasourceId,
    question: draft.question.trim(),
    sql: draft.sql
  })
  if (!res?.success) {
    error.value = res?.error || ''
    return
  }
  adding.value = false
  Object.assign(draft, { question: '', sql: '' })
  await load()
  emit('change')
}

async function remove(item) {
  if (!window.confirm(t('dataquery.examples.confirmDelete'))) return
  const res = await electronService.invoke('dataquery_delete_example', { id: item.id })
  if (!res?.success) {
    error.value = res?.error || ''
    return
  }
  await load()
  emit('change')
}

load()
</script>

<style scoped>
.adopt-list { display: flex; flex-direction: column; gap: 10px; }
.adopt-item { border: 1px solid var(--border-color); border-radius: 8px; padding: 10px 12px; background: var(--bg-primary); }
.adopt-meta { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; font-size: 12px; margin-bottom: 6px; }
.adopt-sql { margin: 0 0 8px; max-height: 96px; overflow: auto; }
.adopt-actions { display: flex; gap: 8px; align-items: center; }
.grow { flex: 1; min-width: 200px; }
.add-form { border: 1px solid var(--border-color); border-radius: 8px; padding: 12px 14px; background: var(--bg-primary); margin-bottom: 14px; }
.add-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
.form-row { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
.span-2 { grid-column: 1 / -1; }
.form-actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 12px; }
.table-scroll { overflow-x: auto; }
.nowrap { white-space: nowrap; }
.question-cell { min-width: 200px; }
.sql-cell { min-width: 260px; max-width: 520px; }
.row-actions { white-space: nowrap; text-align: right; }
</style>
