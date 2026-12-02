<template>
  <div>
    <div class="dq-toolbar">
      <select v-model="datasourceId" class="dq-select" :disabled="!datasources.length" :aria-label="t('dataquery.metadata.pickDatasource')">
        <option v-if="!datasources.length" value="">{{ t('dataquery.empty') }}</option>
        <option v-for="ds in datasources" :key="ds.id" :value="ds.id">
          {{ ds.name }}{{ ds.enabled ? '' : `（${t('dataquery.dsDisabled')}）` }}
        </option>
      </select>
      <input
        v-model="search"
        class="dq-input grow"
        :placeholder="t('dataquery.metadata.searchPlaceholder')"
        @keydown.enter="reload"
      />
      <button type="button" class="dq-btn small" @click="reload">{{ t('dataquery.search') }}</button>
    </div>

    <p v-if="!datasources.length" class="dq-empty">{{ t('dataquery.emptyHint') }}</p>
    <!-- stale（连接信息改过）时上次的元数据仍然可用，照常展示，提醒重新扫描交给数据源页 -->
    <p v-else-if="current && !['ok', 'stale'].includes(current.scanStatus)" class="dq-empty">{{ t('dataquery.metadata.noScan') }}</p>

    <div v-else-if="current" class="metadata-layout">
      <aside class="dq-panel list-panel">
        <div v-if="!tables.length" class="dq-empty">{{ t('dataquery.metadata.noMatch') }}</div>
        <ul v-else class="table-list">
          <li v-for="table in tables" :key="table.id">
            <button type="button" class="table-item" :class="{ active: selectedId === table.id }" @click="select(table.id)">
              <span class="table-name">
                {{ table.schemaName ? `${table.schemaName}.` : '' }}{{ table.tableName }}
                <em v-if="table.kind === 'view'">{{ t('dataquery.metadata.view') }}</em>
              </span>
              <span class="table-sub">
                <span v-if="displayName(table)">{{ displayName(table) }}</span>
                <span v-if="table.ignored" class="dq-badge muted">{{ t('dataquery.metadata.ignoreTag') }}</span>
                <span v-else-if="isAnnotated(table)" class="dq-badge ok">{{ t('dataquery.metadata.annotated') }}</span>
              </span>
            </button>
          </li>
        </ul>
        <button v-if="tables.length < total" type="button" class="dq-btn small load-more" @click="loadMore">
          {{ t('dataquery.metadata.loadMore', { shown: tables.length, total }) }}
        </button>
      </aside>

      <section v-if="detail" class="dq-panel detail-panel">
        <div class="dq-panel-head">
          <div class="detail-heading">
            <h2 class="dq-panel-title">
              {{ detail.table.schemaName ? `${detail.table.schemaName}.` : '' }}{{ detail.table.tableName }}
              <span v-if="displayName(detail.table)">（{{ displayName(detail.table) }}）</span>
            </h2>
            <p class="dq-desc">
              {{ detail.table.kind === 'view' ? `${t('dataquery.metadata.view')} · ` : '' }}
              {{ t('dataquery.metadata.columns') }} {{ detail.columns.length }} ·
              {{ t('dataquery.metadata.rows', { n: detail.table.rowCount ?? '?' }) }}
              <template v-if="detail.table.primaryKey?.length"> · {{ t('dataquery.metadata.pk') }} {{ detail.table.primaryKey.join(', ') }}</template>
            </p>
            <p v-for="fk in detail.table.foreignKeys" :key="fk.name || fk.columns.join(',')" class="dq-desc fk-line">
              {{ t('dataquery.metadata.fk') }}：{{ fk.columns.join(', ') }} → {{ fk.refSchema ? `${fk.refSchema}.` : '' }}{{ fk.refTable }}({{ fk.refColumns.join(', ') }})
            </p>
          </div>
          <div class="head-actions">
            <button
              type="button"
              class="dq-btn small"
              :disabled="annotating || !detail.columns.length"
              :title="t('dataquery.metadata.aiSuggestHint')"
              @click="runAi"
            >
              {{ annotating ? t('dataquery.metadata.aiWorking') : t('dataquery.metadata.aiSuggest') }}
            </button>
            <button type="button" class="dq-btn small" :disabled="!detail.table.aiSuggestion" @click="applyAi">
              {{ t('dataquery.metadata.aiApply') }}
            </button>
            <button type="button" class="dq-btn small" :disabled="sampling" @click="loadSample">
              {{ t('dataquery.metadata.sample') }}
            </button>
            <label class="dq-check">
              <input v-model="ignored" type="checkbox" @change="saveTable" />
              <span>{{ t('dataquery.metadata.ignore') }}</span>
            </label>
          </div>
        </div>

        <div class="form-grid">
          <div class="form-row">
            <label class="dq-label">{{ t('dataquery.metadata.businessName') }}</label>
            <input v-model="businessName" class="dq-input" :placeholder="detail.table.comment || t('dataquery.metadata.businessNamePlaceholder')" @change="saveTable" />
          </div>
          <div class="form-row">
            <label class="dq-label">{{ t('dataquery.metadata.synonyms') }}</label>
            <input v-model="synonyms" class="dq-input" :placeholder="t('dataquery.metadata.synonymsPlaceholder')" @change="saveTable" />
          </div>
          <div class="form-row">
            <label class="dq-label">{{ t('dataquery.metadata.tags') }}</label>
            <input v-model="tags" class="dq-input" @change="saveTable" />
          </div>
          <div class="form-row span-2">
            <label class="dq-label">{{ t('dataquery.metadata.description') }}</label>
            <input v-model="description" class="dq-input" :placeholder="detail.table.comment" @change="saveTable" />
            <span v-if="detail.table.comment" class="dq-hint">{{ t('dataquery.metadata.dbComment', { comment: detail.table.comment }) }}</span>
          </div>
        </div>

        <p v-if="detail.table.aiSuggestion" class="ai-box">
          <span class="dq-label">{{ t('dataquery.metadata.aiTitle') }}：</span>
          <span>{{ aiSummary }}</span>
        </p>

        <p v-if="note" class="dq-note">{{ note }}</p>
        <p v-if="error" class="dq-error">{{ error }}</p>

        <div class="table-scroll">
          <table class="dq-table">
            <thead>
              <tr>
                <th>{{ t('dataquery.metadata.colName') }}</th>
                <th>{{ t('dataquery.metadata.colType') }}</th>
                <th>{{ t('dataquery.metadata.colRole') }}</th>
                <th>{{ t('dataquery.metadata.colBusinessName') }}</th>
                <th>{{ t('dataquery.metadata.colEnum') }}</th>
                <th>{{ t('dataquery.metadata.colSensitive') }}</th>
                <th>{{ t('dataquery.metadata.colDesc') }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="column in detail.columns" :key="column.id">
                <td class="col-name">
                  <div class="col-head">
                    <span class="dq-code">{{ column.columnName }}</span>
                    <span v-if="column.isPrimaryKey" class="dq-badge info">{{ t('dataquery.metadata.pk') }}</span>
                  </div>
                  <span v-if="column.comment" class="col-comment">{{ column.comment }}</span>
                  <span v-if="!column.nullable" class="dq-muted">{{ t('dataquery.metadata.notNull') }}</span>
                </td>
                <td class="dq-muted">{{ column.dataType }}</td>
                <td class="col-role">
                  <select class="dq-select" :value="column.role" @change="saveColumn(column, { role: $event.target.value })">
                    <option value="">{{ roleLabel(column) }}</option>
                    <option v-for="key in ROLE_KEYS" :key="key" :value="key">{{ t(`dataquery.metadata.role.${key}`) }}</option>
                  </select>
                </td>
                <td class="col-edit">
                  <input class="dq-input" :value="column.businessName" :placeholder="column.comment" @change="saveColumn(column, { businessName: $event.target.value })" />
                </td>
                <td class="col-edit">
                  <input
                    class="dq-input"
                    :value="(column.enumValues || []).join(', ')"
                    :placeholder="t('dataquery.metadata.colEnumPlaceholder')"
                    @change="saveColumn(column, { enumValues: $event.target.value })"
                  />
                </td>
                <td>
                  <input type="checkbox" :checked="column.sensitive" @change="saveColumn(column, { sensitive: $event.target.checked })" />
                </td>
                <td class="col-desc">
                  <input class="dq-input" :value="column.description" :placeholder="column.comment" @change="saveColumn(column, { description: $event.target.value })" />
                </td>
              </tr>
            </tbody>
          </table>
        </div>

        <div v-if="sample" class="sample-box">
          <div class="dq-label">{{ t('dataquery.metadata.sampleTitle') }}</div>
          <div class="table-scroll sample-scroll">
            <table class="dq-table">
              <thead>
                <tr><th v-for="(name, index) in sample.columns" :key="index">{{ name }}</th></tr>
              </thead>
              <tbody>
                <tr v-for="(row, rowIndex) in sample.rows" :key="rowIndex">
                  <td v-for="(cell, cellIndex) in row" :key="cellIndex">{{ cell === null ? '' : cell }}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      </section>
    </div>
  </div>
</template>

<script setup>
import { ref, computed, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { electronService } from '@/services/electron'
import { loadModelConfig } from '@/views/ohino/composables/useModelCatalog'

const props = defineProps({
  datasources: { type: Array, default: () => [] }
})
const emit = defineEmits(['change'])

const { t } = useI18n()

const PAGE_SIZE = 200
// 字段角色可选值；显示文案在 i18n 的 dataquery.metadata.role 下
const ROLE_KEYS = ['id', 'dimension', 'measure', 'time']

const datasourceId = ref('')
const search = ref('')
const tables = ref([])
const total = ref(0)
const selectedId = ref('')
const detail = ref(null)
// 表级标注的本地编辑态：change 时才提交，避免每敲一个字就写库
const businessName = ref('')
const synonyms = ref('')
const tags = ref('')
const description = ref('')
const ignored = ref(false)
const note = ref('')
const error = ref('')
const annotating = ref(false)
const sampling = ref(false)
const sample = ref(null)

const current = computed(() => props.datasources.find(item => item.id === datasourceId.value) || null)
const aiSummary = computed(() => {
  const suggestion = detail.value?.table.aiSuggestion
  if (!suggestion) return ''
  const head = [suggestion.businessName, suggestion.description, ...(suggestion.synonyms || [])].filter(Boolean).join(' · ')
  // 模型可能只给出角色而没给业务名，此时用角色文案代替；角色为空就只显示字段名
  const columns = (suggestion.columns || []).map(item => {
    const roleLabel = item.role ? t(`dataquery.metadata.role.${item.role}`) : ''
    const meaning = item.businessName || roleLabel
    return meaning ? `${item.name} → ${meaning}` : item.name
  })
  if (!head) return columns.join('；')
  return columns.length ? `${head}。字段：${columns.join('；')}` : head
})

function splitList(text) {
  return String(text || '').split(/[,，\n]/).map(item => item.trim()).filter(Boolean)
}

/** 人工业务名优先；没填时直接用数据库里扫描到的中文注释，避免界面看起来“没识别到” */
function displayName(table) {
  return table?.businessName || table?.comment || ''
}

function isAnnotated(table) {
  return !!(table.businessName || table.description || table.synonyms?.length)
}

/** 下拉框第一项显示当前生效的角色；没有人工确认过的角色带“（推断）”后缀 */
function roleLabel(column) {
  const role = column.role || column.inferredRole
  if (!role) return '-'
  const label = t(`dataquery.metadata.role.${role}`)
  return column.role ? label : t('dataquery.metadata.roleAuto', { role: label })
}

// 数据源列表变化（新增、改名、停用）时保持当前选择有效；首次进入也要选定第一个
watch(() => props.datasources.map(item => item.id).join(','), () => {
  if (datasourceId.value && !props.datasources.some(item => item.id === datasourceId.value)) datasourceId.value = ''
  if (!datasourceId.value) datasourceId.value = props.datasources[0]?.id || ''
}, { immediate: true })

watch(datasourceId, () => {
  tables.value = []
  total.value = 0
  detail.value = null
  sample.value = null
  reload()
})

async function fetchPage(offset) {
  const dsId = datasourceId.value
  const res = await electronService.invoke('dataquery_list_tables', {
    datasourceId: dsId, search: search.value.trim(), limit: PAGE_SIZE, offset
  })
  // 请求期间用户可能已经切换了数据源或搜索词
  if (dsId !== datasourceId.value) return null
  if (!res?.success) {
    error.value = res?.error || ''
    return null
  }
  return res.page
}

async function reload() {
  if (!datasourceId.value) return
  const page = await fetchPage(0)
  if (!page) return
  tables.value = page.tables
  total.value = page.total
  if (!page.tables.some(item => item.id === selectedId.value)) await select(page.tables[0]?.id || '')
}

async function loadMore() {
  const page = await fetchPage(tables.value.length)
  if (!page) return
  tables.value = [...tables.value, ...page.tables]
  total.value = page.total
}

async function select(tableId) {
  selectedId.value = tableId
  sample.value = null
  note.value = ''
  error.value = ''
  if (!tableId) {
    detail.value = null
    return
  }
  const res = await electronService.invoke('dataquery_get_table', { tableId })
  if (tableId !== selectedId.value) return
  if (!res?.success) {
    error.value = res?.error || ''
    return
  }
  applyDetail(res.detail)
}

/** 用服务端返回的最新详情刷新本地编辑态，保证界面显示的就是真正落库的值 */
function applyDetail(next) {
  detail.value = next
  businessName.value = next.table.businessName || ''
  synonyms.value = (next.table.synonyms || []).join(', ')
  tags.value = (next.table.tags || []).join(', ')
  description.value = next.table.description || ''
  ignored.value = !!next.table.ignored
}

async function saveTable() {
  if (!detail.value) return
  const res = await electronService.invoke('dataquery_update_table', {
    tableId: selectedId.value,
    patch: {
      businessName: businessName.value,
      synonyms: splitList(synonyms.value),
      tags: splitList(tags.value),
      description: description.value,
      ignored: ignored.value
    }
  })
  if (!res?.success) {
    error.value = res?.error || ''
    return
  }
  applyDetail(res.detail)
  const index = tables.value.findIndex(item => item.id === selectedId.value)
  if (index >= 0) tables.value[index] = res.detail.table
  note.value = t('dataquery.metadata.saved')
  emit('change')
}

async function saveColumn(column, patch) {
  const res = await electronService.invoke('dataquery_update_column', { columnId: column.id, patch })
  if (!res?.success) {
    error.value = res?.error || ''
    return
  }
  applyDetail(res.detail)
  emit('change')
}

async function runAi() {
  error.value = ''
  note.value = ''
  annotating.value = true
  try {
    // 不传 modelId 时取当前选中的模型；未配置模型时服务端会给出明确提示
    const res = await electronService.invoke('dataquery_annotate_table', { tableId: selectedId.value, model: loadModelConfig() })
    if (!res?.success) {
      error.value = res?.error || ''
      return
    }
    await select(selectedId.value)
    if (res.result?.ok === false) error.value = res.result?.error || ''
  } finally {
    annotating.value = false
  }
}

async function applyAi() {
  const res = await electronService.invoke('dataquery_apply_annotation', { tableId: selectedId.value })
  if (!res?.success) {
    error.value = res?.error || ''
    return
  }
  await select(selectedId.value)
  note.value = res.result.changed
    ? t('dataquery.metadata.aiApplied', { n: res.result.changed })
    : t('dataquery.metadata.aiNothing')
  emit('change')
}

async function loadSample() {
  sampling.value = true
  sample.value = null
  error.value = ''
  try {
    const res = await electronService.invoke('dataquery_sample_table', {
      datasourceId: detail.value.table.datasourceId,
      schemaName: detail.value.table.schemaName,
      tableName: detail.value.table.tableName,
      rows: 5
    })
    if (res?.success) sample.value = res.sample
    else error.value = res?.error || ''
  } finally {
    sampling.value = false
  }
}
</script>

<style scoped>
.metadata-layout { display: grid; grid-template-columns: minmax(260px, 340px) 1fr; gap: 16px; align-items: start; }
.list-panel { padding: 8px; max-height: calc(100vh - 300px); overflow-y: auto; }
.table-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 2px; }
.table-item { width: 100%; text-align: left; border: 0; background: transparent; color: var(--text-primary); border-radius: 8px; padding: 8px 10px; cursor: pointer; display: flex; flex-direction: column; gap: 3px; }
.table-item:hover { background: var(--bg-hover); }
.table-item.active { background: var(--bg-hover); box-shadow: inset 2px 0 0 var(--accent-color, #2563eb); }
.table-name { font-size: 13px; font-family: ui-monospace, Consolas, monospace; word-break: break-all; }
.table-name em { font-style: normal; font-size: 11px; color: #2563eb; margin-left: 4px; }
.table-sub { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; font-size: 11px; color: var(--text-tertiary); }
.load-more { width: 100%; margin-top: 8px; }
.detail-panel { min-width: 0; }
.detail-heading { min-width: 0; }
.head-actions { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
.fk-line { margin: 2px 0 0; }
.form-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin: 4px 0 12px; }
.form-row { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
.span-2 { grid-column: 1 / -1; }
.ai-box { font-size: 12px; color: var(--text-secondary); background: var(--bg-primary); border: 1px dashed var(--border-color); border-radius: 8px; padding: 8px 10px; margin: 0 0 10px; line-height: 1.6; word-break: break-all; }
.table-scroll { overflow-x: auto; }
.col-name { min-width: 170px; }
.col-head { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.col-comment { display: block; margin-top: 3px; font-size: 11px; line-height: 1.4; color: var(--text-tertiary); word-break: break-all; max-width: 260px; }
.col-role { min-width: 130px; }
.col-edit { min-width: 130px; }
.col-desc { min-width: 200px; }
.sample-box { margin-top: 14px; }
.sample-scroll { max-height: 240px; overflow: auto; }
</style>
