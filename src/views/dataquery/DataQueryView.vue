<template>
  <div class="dq-page">
    <header class="page-head">
      <div>
        <h1 class="page-title">{{ t('dataquery.title') }}</h1>
        <p class="page-desc">{{ t('dataquery.desc') }}</p>
      </div>
      <button type="button" class="dq-btn primary" @click="openForm()">{{ t('dataquery.addDatasource') }}</button>
    </header>

    <div class="stat-grid">
      <div class="stat-card">
        <div class="stat-value">{{ datasources.length }}</div>
        <div class="stat-label">{{ t('dataquery.statDatasources') }}</div>
      </div>
      <div class="stat-card">
        <div class="stat-value">{{ totalTables }}</div>
        <div class="stat-label">{{ t('dataquery.statTables') }}</div>
      </div>
      <div class="stat-card">
        <div class="stat-value">{{ termsCount }}</div>
        <div class="stat-label">{{ t('dataquery.statTerms') }}</div>
      </div>
      <div class="stat-card">
        <div class="stat-value">{{ adoptableCount }}</div>
        <div class="stat-label">{{ t('dataquery.statAdoptable') }}</div>
      </div>
    </div>

    <nav class="dq-tabs">
      <button
        v-for="item in TABS"
        :key="item.key"
        type="button"
        class="dq-tab"
        :class="{ active: tab === item.key }"
        @click="tab = item.key"
      >
        {{ t(item.label) }}
      </button>
    </nav>

    <p v-if="error" class="error-text">{{ error }}</p>
    <p v-if="message" class="sync-note">{{ message }}</p>

    <section v-if="tab === 'datasources'">
      <div v-if="datasources.length" class="ds-grid">
        <article v-for="ds in datasources" :key="ds.id" class="ds-card">
          <div class="ds-top">
            <div class="ds-icon">{{ ds.name.slice(0, 2) }}</div>
            <div class="ds-title">
              <h3>{{ ds.name }}</h3>
              <p :title="connectionSummary(ds)">{{ connectionSummary(ds) || ds.driverId }}</p>
            </div>
            <span class="dq-badge" :class="ds.enabled ? 'ok' : 'muted'">
              {{ ds.enabled ? t('dataquery.dsEnabled') : t('dataquery.dsDisabled') }}
            </span>
          </div>

          <div class="ds-badges">
            <span class="dq-badge">{{ driverOf(ds)?.name || ds.driverId }}</span>
            <span v-if="driverState(ds)" class="dq-badge" :class="driverState(ds).cls">{{ t(`dataquery.${driverState(ds).key}`) }}</span>
            <span class="dq-badge" :class="scanClass(ds.scanStatus)" :title="ds.scanStatus === 'stale' ? t('dataquery.rescanHint') : ''">
              {{ scanText(ds) }}
            </span>
            <span class="dq-badge">
              {{ ds.options?.approvalMode === 'auto' ? t('dataquery.approvalAuto') : t('dataquery.approvalAlways') }}
            </span>
          </div>

          <p v-if="driverState(ds)?.key === 'driverMissing'" class="field-hint">
            {{ t('dataquery.driverInstall', { pkg: driverOf(ds)?.packageName || '' }) }}
          </p>
          <p v-if="ds.scanStatus === 'error' && ds.lastScanError" class="error-text in-card">{{ ds.lastScanError }}</p>
          <p v-else-if="ds.scanStatus === 'stale'" class="field-hint">{{ t('dataquery.rescanHint') }}</p>

          <div class="ds-meta">
            <span>{{ t('dataquery.tablesColumns', { tables: ds.tableCount, columns: ds.columnCount }) }}</span>
            <span v-if="ds.scanStatus === 'ok' && ds.lastScanAt">{{ ds.lastScanAt.slice(0, 19).replace('T', ' ') }}</span>
          </div>

          <div class="card-actions">
            <button type="button" class="dq-btn primary small" :disabled="busyId === ds.id" @click="testDs(ds)">
              {{ t('dataquery.test') }}
            </button>
            <button type="button" class="dq-btn small" :disabled="busyId === ds.id" @click="scanDs(ds)">
              {{ busyId === ds.id && ds.scanStatus === 'scanning' ? t('dataquery.scanScanning') : t('dataquery.scan') }}
            </button>
            <button type="button" class="dq-btn small" :disabled="busyId === ds.id" @click="openForm(ds)">{{ t('dataquery.edit') }}</button>
            <button type="button" class="dq-btn small" :disabled="busyId === ds.id" @click="toggleEnabled(ds)">
              {{ ds.enabled ? t('dataquery.disable') : t('dataquery.enable') }}
            </button>
            <button type="button" class="dq-btn small danger" :disabled="busyId === ds.id" @click="removeDs(ds)">{{ t('dataquery.delete') }}</button>
          </div>
        </article>
      </div>

      <div v-else class="empty-card">
        <p>{{ t('dataquery.empty') }}</p>
        <p class="field-hint">{{ t('dataquery.emptyHint') }}</p>
        <button type="button" class="dq-btn primary" @click="openForm()">{{ t('dataquery.addDatasource') }}</button>
      </div>
    </section>

    <MetadataPanel v-else-if="tab === 'metadata'" :datasources="datasources" @change="refreshStats" />
    <TermsPanel v-else-if="tab === 'terms'" :datasources="datasources" @change="refreshStats" />
    <ExamplesPanel v-else-if="tab === 'examples'" :datasources="datasources" @change="refreshStats" />
    <BusinessTemplates v-else-if="tab === 'templates'" />
    <QueryConsole v-else-if="tab === 'console'" :datasources="enabledDatasources" />
    <AuditPanel v-else-if="tab === 'audit'" :datasources="datasources" />

    <DatasourceWizard
      v-if="showForm"
      :datasource="editingDs"
      :drivers="drivers"
      @close="closeForm"
      @saved="loadAll"
    />
  </div>
</template>

<script setup>
import { ref, computed, onMounted } from 'vue'
import { useI18n } from 'vue-i18n'
import { electronService } from '@/services/electron'
import MetadataPanel from './components/MetadataPanel.vue'
import TermsPanel from './components/TermsPanel.vue'
import ExamplesPanel from './components/ExamplesPanel.vue'
import BusinessTemplates from './components/BusinessTemplates.vue'
import QueryConsole from './components/QueryConsole.vue'
import AuditPanel from './components/AuditPanel.vue'
import DatasourceWizard from './components/DatasourceWizard.vue'

const { t } = useI18n()

const TABS = [
  { key: 'datasources', label: 'dataquery.tabDatasources' },
  { key: 'metadata', label: 'dataquery.tabMetadata' },
  { key: 'terms', label: 'dataquery.tabTerms' },
  { key: 'examples', label: 'dataquery.tabExamples' },
  { key: 'templates', label: 'dataquery.tabTemplates' },
  { key: 'console', label: 'dataquery.tabConsole' },
  { key: 'audit', label: 'dataquery.tabAudit' }
]
const datasources = ref([])
const drivers = ref([])
const termsCount = ref(0)
const adoptableCount = ref(0)
const tab = ref('datasources')
const error = ref('')
const message = ref('')
// 正在测试 / 扫描的数据源 ID，期间禁用该卡片的全部操作
const busyId = ref('')
const showForm = ref(false)
const editingDs = ref(null)

const enabledDatasources = computed(() => datasources.value.filter(item => item.enabled))
const totalTables = computed(() => datasources.value.reduce((sum, item) => sum + (item.tableCount || 0), 0))

function driverOf(ds) {
  return drivers.value.find(item => item.id === ds.driverId) || null
}

/** 驱动状态徽标：未安装 / 实验性 / 已验证 */
function driverState(ds) {
  const driver = driverOf(ds)
  if (!driver) return null
  if (driver.available === false) return { key: 'driverMissing', cls: 'warn' }
  if (!driver.verified) return { key: 'driverExperimental', cls: 'warn' }
  return { key: 'driverVerified', cls: 'ok' }
}

function connectionSummary(ds) {
  if (ds.driverId === 'sqlite') return ds.database || ''
  const host = ds.port ? `${ds.host}:${ds.port}` : ds.host
  return [host, ds.database].filter(Boolean).join(' / ')
}

function scanText(ds) {
  const key = { never: 'scanNever', ok: 'scanOk', stale: 'scanStale', scanning: 'scanScanning', error: 'scanError' }[ds.scanStatus] || 'scanNever'
  return t(`dataquery.${key}`)
}

function scanClass(status) {
  return { ok: 'ok', stale: 'warn', error: 'warn', scanning: 'info' }[status] || 'muted'
}

async function loadAll() {
  error.value = ''
  const res = await electronService.invoke('dataquery_list')
  if (res?.success) {
    datasources.value = res.data.datasources || []
    drivers.value = res.data.drivers || []
  } else {
    error.value = res?.error || 'load failed'
  }
  await refreshStats()
}

async function refreshStats() {
  const [termsRes, adoptableRes] = await Promise.all([
    electronService.invoke('dataquery_list_terms', { enabledOnly: true }),
    electronService.invoke('dataquery_list_adoptable', { limit: 500 })
  ])
  if (termsRes?.success) termsCount.value = (termsRes.terms || []).length
  if (adoptableRes?.success) adoptableCount.value = (adoptableRes.queries || []).length
}

async function runBusy(ds, fn) {
  busyId.value = ds.id
  message.value = ''
  error.value = ''
  try {
    await fn()
  } finally {
    busyId.value = ''
  }
}

async function testDs(ds) {
  await runBusy(ds, async () => {
    const res = await electronService.invoke('dataquery_test', { id: ds.id })
    // 先刷新再写提示：loadAll 会清空错误与消息
    await loadAll()
    if (!res?.success) {
      error.value = res?.error || ''
      return
    }
    const result = res.result
    if (result.ok) {
      message.value = t(result.driverVerified ? 'dataquery.testOk' : 'dataquery.testOkExperimental', { ms: result.elapsedMs })
    } else {
      error.value = result.error
    }
  })
}

async function scanDs(ds) {
  // 立即更新本地卡片：清掉上次的报错并显示“扫描中”，大库扫描可能耗时数十秒，
  // 若等 IPC 返回后再 loadAll，期间卡片一直停留在旧错误状态。
  const card = datasources.value.find(item => item.id === ds.id)
  if (card) {
    card.scanStatus = 'scanning'
    card.lastScanError = null
  }
  await runBusy(ds, async () => {
    const res = await electronService.invoke('dataquery_scan', { id: ds.id })
    await loadAll()
    if (!res?.success) {
      error.value = res?.error || ''
      return
    }
    const result = res.result
    if (result.ok) message.value = t('dataquery.scanOkMsg', { tables: result.tableCount, columns: result.columnCount })
    else error.value = result.error
  })
}

async function toggleEnabled(ds) {
  const res = await electronService.invoke('dataquery_save', { id: ds.id, enabled: !ds.enabled })
  if (!res?.success) error.value = res?.error || ''
  await loadAll()
}

async function removeDs(ds) {
  if (!window.confirm(t('dataquery.confirmDelete', { name: ds.name }))) return
  await runBusy(ds, async () => {
    const res = await electronService.invoke('dataquery_delete', { id: ds.id })
    if (!res?.success) error.value = res?.error || ''
    await loadAll()
  })
}

function openForm(ds) {
  editingDs.value = ds || null
  showForm.value = true
}

function closeForm() {
  showForm.value = false
  editingDs.value = null
}

onMounted(loadAll)
</script>

<style scoped>
.dq-page { padding: 28px 32px 48px; height: 100%; overflow-y: auto; box-sizing: border-box; }
.page-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; margin-bottom: 22px; }
.page-title { font-size: 22px; font-weight: 500; color: var(--text-primary); margin: 0 0 8px; }
.page-desc { font-size: 13px; color: var(--text-secondary); margin: 0; line-height: 1.6; max-width: 760px; }
.stat-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 14px; margin-bottom: 20px; }
.stat-card { background: var(--bg-secondary); border: 1px solid var(--border-color); border-radius: 12px; padding: 16px; }
.stat-value { font-size: 22px; color: var(--text-primary); }
.stat-label { font-size: 12px; color: var(--text-tertiary); margin-top: 4px; }
.dq-tabs { display: flex; gap: 4px; flex-wrap: wrap; border-bottom: 1px solid var(--border-color); margin-bottom: 18px; }
.dq-tab { border: 0; background: transparent; color: var(--text-secondary); font-size: 13px; padding: 8px 14px; cursor: pointer; border-bottom: 2px solid transparent; margin-bottom: -1px; }
.dq-tab:hover { color: var(--text-primary); }
.dq-tab.active { color: var(--accent-color, #2563eb); border-bottom-color: var(--accent-color, #2563eb); font-weight: 500; }
.ds-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(360px, 1fr)); gap: 16px; }
.ds-card { background: var(--bg-secondary); border: 1px solid var(--border-color); border-radius: 12px; padding: 16px; display: flex; flex-direction: column; gap: 10px; }
.ds-top { display: flex; align-items: flex-start; gap: 12px; }
.ds-icon { width: 40px; height: 40px; flex: none; border-radius: 10px; display: flex; align-items: center; justify-content: center; font-size: 13px; font-weight: 600; color: #fff; background: linear-gradient(135deg, #0d9488, #0891b2); }
.ds-title { flex: 1; min-width: 0; }
.ds-title h3 { font-size: 15px; font-weight: 500; color: var(--text-primary); margin: 0 0 4px; }
.ds-title p { font-size: 12px; color: var(--text-tertiary); margin: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ds-badges { display: flex; gap: 6px; flex-wrap: wrap; }
.ds-meta { display: flex; justify-content: space-between; gap: 8px; font-size: 12px; color: var(--text-secondary); }
.card-actions { display: flex; gap: 8px; flex-wrap: wrap; }
.empty-card { border: 1px dashed var(--border-color); border-radius: 12px; padding: 40px; text-align: center; color: var(--text-tertiary); display: flex; flex-direction: column; align-items: center; gap: 8px; }
.empty-card p { margin: 0; font-size: 13px; }
.error-text { font-size: 12px; color: #dc2626; margin: 12px 0 0; word-break: break-all; }
.error-text.in-card { margin: 0; }
.sync-note { font-size: 12px; color: var(--text-secondary); margin: 12px 0 0; }
.icon-btn { border: 0; background: transparent; color: var(--text-tertiary); font-size: 20px; cursor: pointer; line-height: 1; }
.modal-mask { position: fixed; inset: 0; background: rgba(0, 0, 0, .45); display: flex; align-items: center; justify-content: center; z-index: 100; padding: 20px; }
.modal { width: min(760px, 100%); max-height: 90vh; display: flex; flex-direction: column; background: var(--bg-secondary); border: 1px solid var(--border-color); border-radius: 14px; overflow: hidden; }
.modal-head { display: flex; align-items: center; justify-content: space-between; padding: 16px 20px; border-bottom: 1px solid var(--border-color); }
.panel-title { font-size: 15px; font-weight: 500; color: var(--text-primary); margin: 0; }
.modal-body { padding: 18px 20px; overflow-y: auto; }
.modal-foot { display: flex; gap: 8px; justify-content: flex-end; padding: 14px 20px; border-top: 1px solid var(--border-color); }
.form-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; }
.form-row { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
.span-2 { grid-column: 1 / -1; }
.inline-row { display: flex; gap: 8px; align-items: center; }
.inline-row .dq-input { flex: 1; }
.option-box { margin-top: 18px; padding: 12px 14px; border: 1px solid var(--border-color); border-radius: 8px; background: var(--bg-primary); }
.option-title { font-size: 12px; color: var(--text-secondary); margin-bottom: 12px; font-weight: 500; }
.field-hint { font-size: 11px; color: var(--text-tertiary); margin: 0; line-height: 1.5; }

/* 以下基础控件样式供各面板（子组件）共用，统一加 dq- 前缀避免与全局样式冲突 */
.dq-page :deep(.dq-btn) { border-radius: 8px; padding: 8px 14px; font-size: 13px; cursor: pointer; border: 1px solid var(--border-color); background: var(--bg-hover); color: var(--text-primary); }
.dq-page :deep(.dq-btn.primary) { background: var(--accent-color, #2563eb); color: #fff; border-color: transparent; }
.dq-page :deep(.dq-btn.danger) { color: #dc2626; }
.dq-page :deep(.dq-btn.small) { padding: 5px 10px; font-size: 12px; }
.dq-page :deep(.dq-btn:disabled) { opacity: .6; cursor: default; }
.dq-page :deep(.dq-input), .dq-page :deep(.dq-select), .dq-page :deep(.dq-textarea) { background: var(--bg-primary); color: var(--text-primary); border: 1px solid var(--border-color); border-radius: 6px; padding: 8px 10px; font-size: 13px; outline: none; font-family: inherit; box-sizing: border-box; min-width: 0; }
.dq-page :deep(.dq-input:focus), .dq-page :deep(.dq-select:focus), .dq-page :deep(.dq-textarea:focus) { border-color: var(--accent-color, #2563eb); box-shadow: 0 0 0 2px rgba(37, 99, 235, .18); }
.dq-page :deep(.dq-input[readonly]) { color: var(--text-secondary); }
.dq-page :deep(.dq-select) { appearance: auto; }
.dq-page :deep(.dq-textarea) { resize: vertical; line-height: 1.5; font-family: ui-monospace, Consolas, monospace; }
.dq-page :deep(.dq-label) { font-size: 12px; color: var(--text-secondary); }
.dq-page :deep(.dq-hint) { font-size: 11px; color: var(--text-tertiary); line-height: 1.5; }
.dq-page :deep(.dq-check) { display: flex; align-items: center; gap: 8px; font-size: 12px; color: var(--text-secondary); cursor: pointer; }
.dq-page :deep(.dq-badge) { font-size: 11px; padding: 2px 8px; border-radius: 10px; background: var(--bg-hover); color: var(--text-secondary); white-space: nowrap; }
.dq-page :deep(.dq-badge.ok) { color: #16a34a; }
.dq-page :deep(.dq-badge.warn) { color: #d97706; }
.dq-page :deep(.dq-badge.info) { color: #2563eb; }
.dq-page :deep(.dq-badge.muted) { color: var(--text-tertiary); }
.dq-page :deep(.dq-panel) { background: var(--bg-secondary); border: 1px solid var(--border-color); border-radius: 12px; padding: 16px; }
.dq-page :deep(.dq-panel + .dq-panel) { margin-top: 16px; }
.dq-page :deep(.dq-panel-head) { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 12px; flex-wrap: wrap; }
.dq-page :deep(.dq-panel-title) { font-size: 15px; font-weight: 500; color: var(--text-primary); margin: 0; }
.dq-page :deep(.dq-desc) { font-size: 12px; color: var(--text-tertiary); margin: 4px 0 12px; line-height: 1.6; }
.dq-page :deep(.dq-toolbar) { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-bottom: 12px; }
.dq-page :deep(.dq-toolbar .grow) { flex: 1; min-width: 160px; }
.dq-page :deep(.dq-table) { width: 100%; border-collapse: collapse; font-size: 12px; }
.dq-page :deep(.dq-table th) { text-align: left; font-weight: 500; color: var(--text-tertiary); padding: 6px 8px; border-bottom: 1px solid var(--border-color); white-space: nowrap; }
.dq-page :deep(.dq-table td) { padding: 6px 8px; border-bottom: 1px solid var(--border-color); color: var(--text-primary); vertical-align: middle; }
.dq-page :deep(.dq-table tr:hover td) { background: var(--bg-hover); }
.dq-page :deep(.dq-table .dq-input), .dq-page :deep(.dq-table .dq-select) { padding: 4px 6px; font-size: 12px; width: 100%; }
.dq-page :deep(.dq-code) { font-family: ui-monospace, Consolas, monospace; font-size: 12px; white-space: pre-wrap; word-break: break-all; color: var(--text-primary); }
.dq-page :deep(.dq-muted) { color: var(--text-tertiary); }
.dq-page :deep(.dq-empty) { color: var(--text-tertiary); font-size: 13px; padding: 20px 0; text-align: center; }
.dq-page :deep(.dq-error) { font-size: 12px; color: #dc2626; margin: 10px 0 0; word-break: break-all; }
.dq-page :deep(.dq-note) { font-size: 12px; color: var(--text-secondary); margin: 10px 0 0; }
</style>
