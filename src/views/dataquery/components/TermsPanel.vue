<template>
  <section class="dq-panel">
    <div class="dq-panel-head">
      <div>
        <h2 class="dq-panel-title">{{ t('dataquery.terms.title') }}</h2>
        <p class="dq-desc">{{ t('dataquery.terms.desc') }}</p>
      </div>
      <button type="button" class="dq-btn primary small" @click="startEdit()">{{ t('dataquery.terms.add') }}</button>
    </div>

    <div class="dq-toolbar">
      <select v-model="filter" class="dq-select filter-select">
        <option value="">{{ t('dataquery.allDatasources') }}</option>
        <option v-for="ds in datasources" :key="ds.id" :value="ds.id">{{ ds.name }}</option>
      </select>
    </div>

    <form v-if="editing" class="edit-form" @submit.prevent="save">
      <div class="form-grid">
        <div class="form-row">
          <label class="dq-label">{{ t('dataquery.terms.kind') }}</label>
          <select v-model="draft.kind" class="dq-select">
            <option value="metric">{{ t('dataquery.terms.kindMetric') }}</option>
            <option value="term">{{ t('dataquery.terms.kindTerm') }}</option>
            <option value="mapping">{{ t('dataquery.terms.kindMapping') }}</option>
          </select>
        </div>
        <div class="form-row">
          <label class="dq-label">{{ t('dataquery.terms.scope') }}</label>
          <select v-model="draft.datasourceId" class="dq-select">
            <option value="">{{ t('dataquery.terms.scopeGlobal') }}</option>
            <option v-for="ds in datasources" :key="ds.id" :value="ds.id">{{ ds.name }}</option>
          </select>
        </div>
        <div class="form-row">
          <label class="dq-label">{{ t('dataquery.terms.name') }} *</label>
          <input v-model="draft.name" class="dq-input" :placeholder="t('dataquery.terms.namePlaceholder')" />
        </div>
        <div class="form-row">
          <label class="dq-label">{{ t('dataquery.terms.aliases') }}</label>
          <input v-model="draft.aliases" class="dq-input" :placeholder="t('dataquery.terms.aliasesHint')" />
        </div>
        <div class="form-row span-2">
          <label class="dq-label">{{ t('dataquery.terms.definition') }}</label>
          <textarea v-model="draft.definition" class="dq-textarea" rows="2" :placeholder="t('dataquery.terms.definitionPlaceholder')"></textarea>
        </div>
        <div class="form-row">
          <label class="dq-label">{{ t('dataquery.terms.unit') }}</label>
          <input v-model="draft.unit" class="dq-input" />
        </div>
        <div class="form-row">
          <label class="dq-label">{{ t('dataquery.terms.tables') }}</label>
          <input v-model="draft.tables" class="dq-input" :placeholder="t('dataquery.terms.tablesHint')" />
        </div>
        <div class="form-row span-2">
          <label class="dq-label">{{ t('dataquery.terms.notes') }}</label>
          <input v-model="draft.notes" class="dq-input" />
        </div>
      </div>
      <label class="dq-check enabled-check">
        <input v-model="draft.enabled" type="checkbox" />
        <span>{{ t('dataquery.terms.enabled') }}</span>
      </label>
      <p v-if="error" class="dq-error">{{ error }}</p>
      <div class="form-actions">
        <button type="button" class="dq-btn" @click="cancel">{{ t('dataquery.cancel') }}</button>
        <button type="submit" class="dq-btn primary">{{ t('dataquery.save') }}</button>
      </div>
    </form>

    <p v-if="!editing && error" class="dq-error">{{ error }}</p>
    <div v-if="!terms.length" class="dq-empty">{{ t('dataquery.terms.empty') }}</div>
    <div v-else class="table-scroll">
      <table class="dq-table">
        <thead>
          <tr>
            <th>{{ t('dataquery.terms.kind') }}</th>
            <th>{{ t('dataquery.terms.scope') }}</th>
            <th>{{ t('dataquery.terms.name') }}</th>
            <th>{{ t('dataquery.terms.definition') }}</th>
            <th>{{ t('dataquery.terms.aliases') }}</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="term in terms" :key="term.id">
            <td><span class="dq-badge">{{ kindLabel(term.kind) }}</span></td>
            <td>{{ scopeLabel(term.datasourceId) }}</td>
            <td>
              <span class="term-name">{{ term.name }}</span>
              <span v-if="term.unit" class="dq-muted">（{{ term.unit }}）</span>
              <span v-if="!term.enabled" class="dq-badge muted">{{ t('dataquery.dsDisabled') }}</span>
            </td>
            <td class="dq-code">{{ term.definition || term.notes }}</td>
            <td class="dq-muted">{{ (term.aliases || []).join('、') }}</td>
            <td class="row-actions">
              <button type="button" class="dq-btn small" @click="startEdit(term)">{{ t('dataquery.edit') }}</button>
              <button type="button" class="dq-btn small danger" @click="remove(term)">{{ t('dataquery.delete') }}</button>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </section>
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

const filter = ref('')
const terms = ref([])
const editing = ref(false)
const error = ref('')
const draft = reactive(emptyDraft())

function emptyDraft() {
  return {
    id: '', datasourceId: '', kind: 'metric', name: '', aliases: '', definition: '', unit: '', tables: '', notes: '', enabled: true
  }
}

function splitList(text) {
  return String(text || '').split(/[,，\n]/).map(item => item.trim()).filter(Boolean)
}

function kindLabel(kind) {
  const key = { metric: 'kindMetric', term: 'kindTerm', mapping: 'kindMapping' }[kind]
  return key ? t(`dataquery.terms.${key}`) : kind
}

function scopeLabel(datasourceId) {
  if (!datasourceId) return t('dataquery.terms.scopeGlobal')
  return props.datasources.find(item => item.id === datasourceId)?.name || datasourceId
}

// 筛选变化时退出编辑，避免把一个数据源的条目改到另一个数据源的语境里
watch(filter, () => {
  cancel()
  load()
})

async function load() {
  const res = await electronService.invoke('dataquery_list_terms', { datasourceId: filter.value || undefined })
  if (res?.success) terms.value = res.terms || []
  else error.value = res?.error || ''
}

function startEdit(term) {
  error.value = ''
  Object.assign(draft, emptyDraft(), {
    id: term?.id || '',
    datasourceId: term?.datasourceId || filter.value || '',
    kind: term?.kind || 'metric',
    name: term?.name || '',
    aliases: (term?.aliases || []).join(', '),
    definition: term?.definition || '',
    unit: term?.unit || '',
    tables: (term?.tables || []).join(', '),
    notes: term?.notes || '',
    enabled: term ? term.enabled !== false : true
  })
  editing.value = true
}

function cancel() {
  editing.value = false
  error.value = ''
}

async function save() {
  error.value = ''
  const res = await electronService.invoke('dataquery_save_term', {
    id: draft.id || undefined,
    datasourceId: draft.datasourceId,
    kind: draft.kind,
    name: draft.name.trim(),
    aliases: splitList(draft.aliases),
    definition: draft.definition.trim(),
    unit: draft.unit.trim(),
    tables: splitList(draft.tables),
    notes: draft.notes.trim(),
    enabled: draft.enabled
  })
  if (!res?.success) {
    error.value = res?.error || ''
    return
  }
  editing.value = false
  await load()
  emit('change')
}

async function remove(term) {
  if (!window.confirm(t('dataquery.terms.confirmDelete', { name: term.name }))) return
  const res = await electronService.invoke('dataquery_delete_term', { id: term.id })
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
.filter-select { max-width: 260px; }
.edit-form { border: 1px solid var(--border-color); border-radius: 8px; padding: 12px 14px; background: var(--bg-primary); margin-bottom: 14px; }
.form-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
.form-row { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
.span-2 { grid-column: 1 / -1; }
.enabled-check { margin-top: 12px; }
.form-actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 12px; }
.table-scroll { overflow-x: auto; }
.term-name { font-weight: 500; }
.row-actions { white-space: nowrap; text-align: right; }
</style>
