<template>
  <div class="workbench-page">
    <h1 class="page-title">{{ t('workbench.title') }}</h1>
    <p class="page-desc">{{ t('workbench.desc') }}</p>

    <div class="workbench-content">
      <section class="panel">
        <h2 class="panel-title">{{ t('workbench.overview') }}</h2>
        <div class="stat-grid">
          <div class="stat-card">
            <div class="stat-value">{{ overviewData.connectors || 0 }}</div>
            <div class="stat-label">{{ t('workbench.statConnectors') }}</div>
          </div>
          <div class="stat-card">
            <div class="stat-value">{{ overviewData.loggedIn || 0 }}</div>
            <div class="stat-label">{{ t('workbench.statLoggedIn') }}</div>
          </div>
          <div class="stat-card">
            <div class="stat-value">{{ overviewData.tasks || 0 }}</div>
            <div class="stat-label">{{ t('workbench.statTasks') }}</div>
          </div>
          <div class="stat-card">
            <div class="stat-value">{{ overviewData.pendingApprovals || 0 }}</div>
            <div class="stat-label">{{ t('workbench.statPending') }}</div>
          </div>
        </div>
      </section>

      <section class="panel">
        <div class="panel-head">
          <h2 class="panel-title">{{ t('workbench.connectors') }}</h2>
          <button class="primary-btn" @click="openForm()">{{ t('workbench.addConnector') }}</button>
        </div>
        <p class="panel-hint">{{ t('workbench.connectorHint') }}</p>

        <div v-if="showForm" class="connector-form">
          <div class="form-row">
            <label class="field-label" for="wb-name">{{ t('workbench.connectorName') }}</label>
            <input id="wb-name" ref="nameInput" v-model="form.name" class="text-input" :placeholder="t('workbench.connectorNamePlaceholder')" />
          </div>
          <div class="form-row">
            <label class="field-label" for="wb-url">{{ t('workbench.loginUrl') }}</label>
            <input id="wb-url" v-model="form.loginUrl" class="text-input" :placeholder="t('workbench.loginUrlPlaceholder')" />
          </div>
          <div class="form-row inline">
            <label class="field-label" for="wb-kind">{{ t('workbench.connectorKind') }}</label>
            <select id="wb-kind" v-model="form.kind" class="text-input">
              <option value="internal">{{ t('workbench.kindInternal') }}</option>
              <option value="external">{{ t('workbench.kindExternal') }}</option>
            </select>
          </div>
          <label class="checkbox-row">
            <input v-model="form.autoCheckin" type="checkbox" />
            <span>{{ t('workbench.autoCheckin') }}</span>
          </label>
          <div class="form-row inline">
            <label class="field-label" for="wb-time">{{ t('workbench.checkinTime') }}</label>
            <input id="wb-time" v-model="form.checkinTime" type="time" class="text-input" />
          </div>
          <label class="checkbox-row">
            <input v-model="form.autoReport" type="checkbox" />
            <span>{{ t('workbench.autoReport') }}</span>
          </label>
          <div class="form-actions">
            <button class="primary-btn" @click="saveConnector">{{ t('workbench.save') }}</button>
            <button class="secondary-btn" @click="closeForm">{{ t('workbench.cancel') }}</button>
          </div>
        </div>

        <div v-if="connectors.length" class="connector-list">
          <button
            v-for="connector in connectors"
            :key="connector.id"
            class="connector-item"
            :class="{ selected: connector.id === activeId }"
            @click="selectConnector(connector)"
          >
            <span class="connector-name">{{ connector.name }}</span>
            <span class="connector-status" :class="statusClass(connector.status)">{{ statusText(connector.status) }}</span>
            <span class="connector-url">{{ connector.loginUrl }}</span>
          </button>
        </div>
        <p v-else class="empty-hint">{{ t('workbench.selectConnectorFirst') }}</p>
        <p v-if="error" class="error-text">{{ error }}</p>
      </section>

      <section v-if="activeConnector" class="panel">
        <div class="panel-head">
          <h2 class="panel-title">{{ t('workbench.loginArea') }} · {{ activeConnector.name }}</h2>
          <div class="head-actions">
            <button class="secondary-btn" @click="setLoginStatus('connected')">{{ t('workbench.markLoggedIn') }}</button>
            <button class="secondary-btn" @click="setLoginStatus('expired')">{{ t('workbench.markExpired') }}</button>
            <button class="secondary-btn danger" @click="deleteConnector(activeConnector)">{{ t('workbench.delete') }}</button>
          </div>
        </div>
        <p class="panel-hint">{{ t('workbench.loginHint') }}</p>
        <div v-if="activeConnector.loginUrl" ref="webviewHost" class="webview-host"></div>
        <p v-else class="empty-hint">{{ t('workbench.loginEmpty') }}</p>
      </section>

      <section class="panel">
        <div class="panel-head">
          <h2 class="panel-title">{{ t('workbench.tasks') }}</h2>
          <button class="secondary-btn" @click="syncTasks">{{ t('workbench.syncTasks') }}</button>
        </div>
        <p class="panel-hint">{{ t('workbench.taskHint') }}</p>
        <p v-if="syncMessage" class="sync-note">{{ syncMessage }}</p>
        <div v-if="tasks.length" class="table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th>{{ t('workbench.colTitle') }}</th>
                <th>{{ t('workbench.colStatus') }}</th>
                <th>{{ t('workbench.colAssignee') }}</th>
                <th>{{ t('workbench.colPriority') }}</th>
                <th>{{ t('workbench.colDue') }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="task in tasks" :key="task.id">
                <td>{{ task.title }}</td>
                <td>{{ task.status }}</td>
                <td>{{ task.assignee }}</td>
                <td>{{ task.priority }}</td>
                <td>{{ task.dueAt || '-' }}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <p v-else class="empty-hint">{{ t('workbench.noTasks') }}</p>
      </section>

      <section class="panel">
        <h2 class="panel-title">{{ t('workbench.actions') }}</h2>
        <p class="panel-hint">{{ t('workbench.actionHint') }}</p>
        <div class="action-grid">
          <button class="secondary-btn" @click="requestAction('checkin')">{{ t('workbench.actionCheckin') }}</button>
          <button class="secondary-btn" @click="requestAction('report')">{{ t('workbench.actionReport') }}</button>
          <button class="secondary-btn" @click="requestAction('claim')">{{ t('workbench.actionClaim') }}</button>
          <button class="secondary-btn" @click="requestAction('develop')">{{ t('workbench.actionDevelop') }}</button>
        </div>

        <h3 class="sub-title">{{ t('workbench.approvalRecords') }}</h3>
        <div v-if="actions.length" class="action-list">
          <div v-for="action in actions" :key="action.id" class="action-item">
            <div class="action-main">
              <span class="action-type">{{ typeText(action.type) }}</span>
              <span class="action-title">{{ action.title || action.targetId || '-' }}</span>
              <span class="action-status" :class="statusClass(action.status)">{{ actionStatusText(action.status) }}</span>
              <span class="action-time">{{ action.createdAt?.slice(0, 19) }}</span>
            </div>
            <div v-if="action.status === 'pending_approval'" class="action-buttons">
              <button class="primary-btn small" @click="approve(action.id)">{{ t('workbench.approve') }}</button>
              <button class="secondary-btn small" @click="reject(action.id)">{{ t('workbench.reject') }}</button>
            </div>
          </div>
        </div>
        <p v-else class="empty-hint">{{ t('workbench.noActions') }}</p>
      </section>
    </div>
  </div>
</template>

<script setup>
import { ref, computed, reactive, onMounted, onBeforeUnmount, nextTick } from 'vue'
import { useI18n } from 'vue-i18n'
import { electronService } from '@/services/electron'

const { t } = useI18n()

const overviewData = ref({ connectors: 0, loggedIn: 0, tasks: 0, pendingApprovals: 0 })
const connectors = ref([])
const tasks = ref([])
const actions = ref([])
const activeId = ref('')
const showForm = ref(false)
const syncMessage = ref('')
const error = ref('')
const webviewHost = ref(null)
const nameInput = ref(null)
let webviewEl = null

const emptyForm = () => ({
  id: '',
  name: '',
  loginUrl: '',
  kind: 'internal',
  autoCheckin: false,
  checkinTime: '09:00',
  autoReport: false
})
const form = reactive(emptyForm())

const activeConnector = computed(() => connectors.value.find(c => c.id === activeId.value) || null)

async function loadAll() {
  const [overviewRes, connectorRes, taskRes, actionRes] = await Promise.all([
    electronService.invoke('workbench_overview'),
    electronService.invoke('workbench_list_connectors'),
    electronService.invoke('workbench_list_tasks'),
    electronService.invoke('workbench_list_actions')
  ])
  if (overviewRes?.success) overviewData.value = overviewRes.data
  if (connectorRes?.success) connectors.value = connectorRes.connectors || []
  if (taskRes?.success) tasks.value = taskRes.tasks || []
  if (actionRes?.success) actions.value = actionRes.actions || []
  if (!activeId.value && connectors.value.length) activeId.value = connectors.value[0].id
  await nextTick()
  mountWebview()
}

async function openForm(connector) {
  error.value = ''
  const source = connector || emptyForm()
  Object.assign(form, {
    id: source.id || '',
    name: source.name || '',
    loginUrl: source.loginUrl || '',
    kind: source.kind || 'internal',
    autoCheckin: !!source.autoCheckin,
    checkinTime: source.checkinTime || '09:00',
    autoReport: !!source.autoReport
  })
  showForm.value = true
  await nextTick()
  nameInput.value?.focus()
}

function closeForm() {
  showForm.value = false
}

async function saveConnector() {
  error.value = ''
  const res = await electronService.invoke('workbench_save_connector', { ...form })
  if (!res?.success) {
    error.value = res?.error || t('workbench.saveFailed')
    return
  }
  showForm.value = false
  activeId.value = res.connector.id
  await loadAll()
}

async function deleteConnector(connector) {
  if (!window.confirm(`${t('workbench.delete')}：${connector.name}？`)) return
  const res = await electronService.invoke('workbench_delete_connector', { id: connector.id })
  if (!res?.success) {
    error.value = res?.error || ''
    return
  }
  if (activeId.value === connector.id) activeId.value = ''
  await loadAll()
}

async function selectConnector(connector) {
  activeId.value = connector.id
  await nextTick()
  mountWebview()
}

function mountWebview() {
  if (webviewEl) {
    webviewEl.remove()
    webviewEl = null
  }
  const host = webviewHost.value
  if (!host || !activeConnector.value?.loginUrl) return
  const wv = document.createElement('webview')
  wv.setAttribute('src', activeConnector.value.loginUrl)
  wv.setAttribute('partition', `persist:workbench-${activeConnector.value.id}`)
  wv.setAttribute('allowpopups', '')
  // 企业 OA（如泛微 e-cology）会对 UserAgent 做分支判断，Electron 默认 UA 会被判为低版本浏览器
  // 伪装成常规 Chrome，避免页面走 sysRemind 拦截分支或加载失败。
  wv.setAttribute(
    'useragent',
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
  )
  wv.addEventListener('did-fail-load', (event) => {
    if (event.errorCode !== -3) {
      error.value = `页面加载失败：${event.errorDescription || event.errorCode}`
    }
  })
  wv.addEventListener('dom-ready', () => { error.value = '' })
  wv.style.width = '100%'
  wv.style.height = '100%'
  wv.style.border = '0'
  wv.style.background = 'var(--bg-primary)'
  host.appendChild(wv)
  webviewEl = wv
}

async function setLoginStatus(status) {
  if (!activeConnector.value) return
  const res = await electronService.invoke('workbench_set_login_status', {
    id: activeConnector.value.id,
    status
  })
  if (res?.success) await loadAll()
}

async function syncTasks() {
  syncMessage.value = ''
  const res = await electronService.invoke('workbench_sync_tasks', { connectorId: activeId.value || undefined })
  if (res?.success) {
    syncMessage.value = res.result?.message || ''
    tasks.value = res.result?.tasks || []
  }
}

async function requestAction(type) {
  if (!activeConnector.value) {
    error.value = t('workbench.selectConnectorFirst')
    return
  }
  error.value = ''
  const res = await electronService.invoke('workbench_request_action', {
    connectorId: activeConnector.value.id,
    type,
    title: activeConnector.value.name,
    payload: { source: 'workbench' }
  })
  if (res?.success) await loadAll()
  else error.value = res?.error || ''
}

async function approve(id) {
  const res = await electronService.invoke('workbench_approve_action', { id })
  if (res?.success) await loadAll()
}

async function reject(id) {
  const res = await electronService.invoke('workbench_reject_action', { id })
  if (res?.success) await loadAll()
}

function statusClass(status) {
  if (status === 'connected' || status === 'approved') return 'ok'
  if (status === 'expired' || status === 'rejected') return 'warn'
  if (status === 'pending_approval') return 'info'
  return 'muted'
}

function statusText(status) {
  const map = {
    connected: 'workbench.statusConnected',
    disconnected: 'workbench.statusDisconnected',
    expired: 'workbench.statusExpired'
  }
  return map[status] ? t(map[status]) : status
}

function actionStatusText(status) {
  const map = {
    pending_approval: 'workbench.stPending',
    approved: 'workbench.stApproved',
    rejected: 'workbench.stRejected',
    success: 'workbench.stSuccess',
    failed: 'workbench.stFailed'
  }
  return map[status] ? t(map[status]) : status
}

function typeText(type) {
  const map = {
    checkin: 'workbench.typeCheckin',
    report: 'workbench.typeReport',
    claim: 'workbench.typeClaim',
    develop: 'workbench.typeDevelop'
  }
  return map[type] ? t(map[type]) : type
}

onMounted(loadAll)
onBeforeUnmount(() => {
  if (webviewEl) webviewEl.remove()
})
</script>

<style scoped>
.workbench-page {
  padding: 32px 36px 48px;
  height: 100%;
  overflow-y: auto;
  box-sizing: border-box;
}
.page-title { font-size: 22px; font-weight: 500; color: var(--text-primary); margin: 0 0 8px; }
.page-desc { font-size: 14px; color: var(--text-secondary); margin: 0 0 28px; line-height: 1.6; }
.workbench-content { display: flex; flex-direction: column; gap: 20px; }
.panel { background: var(--bg-secondary); border: 1px solid var(--border-color); border-radius: 12px; padding: 20px; }
.panel-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.panel-title { font-size: 15px; font-weight: 500; color: var(--text-primary); margin: 0; }
.sub-title { font-size: 13px; font-weight: 500; color: var(--text-primary); margin: 20px 0 10px; }
.panel-hint { font-size: 13px; color: var(--text-tertiary); margin: 8px 0 14px; }
.head-actions { display: flex; gap: 8px; flex-wrap: wrap; }
.stat-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 14px; margin-top: 14px; }
.stat-card { background: var(--bg-primary); border: 1px solid var(--border-color); border-radius: 8px; padding: 16px; }
.stat-value { font-size: 22px; color: var(--text-primary); }
.stat-label { font-size: 12px; color: var(--text-tertiary); margin-top: 4px; }
.primary-btn, .secondary-btn { border-radius: 8px; padding: 8px 14px; font-size: 13px; cursor: pointer; border: 1px solid var(--border-color); }
.primary-btn { background: var(--accent-color, #2563eb); color: #fff; border-color: transparent; }
.secondary-btn { background: var(--bg-hover); color: var(--text-primary); }
.secondary-btn.danger { color: #dc2626; }
.primary-btn.small, .secondary-btn.small { padding: 4px 10px; font-size: 12px; }
.connector-form { display: flex; flex-direction: column; gap: 10px; background: var(--bg-primary); border: 1px solid var(--border-color); border-radius: 8px; padding: 14px; margin-bottom: 14px; }
.form-row { display: flex; flex-direction: column; gap: 6px; }
.form-row.inline { flex-direction: row; align-items: center; gap: 12px; }
.field-label { font-size: 13px; color: var(--text-secondary); }
.text-input { background: var(--bg-primary); color: var(--text-primary); border: 1px solid var(--border-color); border-radius: 6px; padding: 7px 10px; font-size: 13px; outline: none; }
.text-input:focus { border-color: var(--accent-color, #2563eb); box-shadow: 0 0 0 2px rgba(37, 99, 235, 0.18); }
.checkbox-row { display: flex; align-items: center; gap: 8px; font-size: 13px; color: var(--text-secondary); cursor: pointer; }
.form-actions { display: flex; gap: 8px; margin-top: 4px; }
.connector-list { display: flex; flex-direction: column; gap: 8px; }
.connector-item { display: grid; grid-template-columns: 1fr auto; gap: 4px 12px; text-align: left; background: var(--bg-primary); border: 1px solid var(--border-color); border-radius: 8px; padding: 12px; cursor: pointer; color: var(--text-primary); }
.connector-item.selected { border-color: var(--accent-color, #2563eb); }
.connector-name { font-size: 14px; }
.connector-url { grid-column: 1 / -1; font-size: 12px; color: var(--text-tertiary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.connector-status, .action-status { font-size: 12px; padding: 2px 8px; border-radius: 10px; background: var(--bg-hover); }
.ok { color: #16a34a; }
.warn { color: #d97706; }
.info { color: #2563eb; }
.muted { color: var(--text-tertiary); }
.webview-host { width: 100%; height: 420px; border: 1px solid var(--border-color); border-radius: 8px; overflow: hidden; background: var(--bg-primary); }
.table-wrap { overflow-x: auto; }
.data-table { width: 100%; border-collapse: collapse; font-size: 13px; }
.data-table th, .data-table td { text-align: left; padding: 8px 12px; border-bottom: 1px solid var(--border-color); color: var(--text-primary); }
.data-table th { color: var(--text-tertiary); font-weight: 500; }
.action-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 10px; }
.action-list { display: flex; flex-direction: column; gap: 8px; }
.action-item { display: flex; align-items: center; justify-content: space-between; gap: 12px; background: var(--bg-primary); border: 1px solid var(--border-color); border-radius: 8px; padding: 10px 12px; }
.action-main { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; font-size: 13px; color: var(--text-primary); }
.action-type { color: var(--text-secondary); }
.action-time { color: var(--text-tertiary); font-size: 12px; }
.action-buttons { display: flex; gap: 6px; }
.empty-hint { font-size: 13px; color: var(--text-tertiary); margin: 8px 0 0; }
.error-text { font-size: 13px; color: #dc2626; margin: 8px 0 0; }
.sync-note { font-size: 13px; color: var(--text-secondary); margin: 0 0 12px; }
</style>
