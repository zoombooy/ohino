<template>
  <div class="workbench-page">
    <header class="page-head">
      <div>
        <h1 class="page-title">{{ t('workbench.title') }}</h1>
        <p class="page-desc">{{ t('workbench.desc') }}</p>
      </div>
      <button class="primary-btn" @click="openForm()">+ {{ t('workbench.addSystem') }}</button>
    </header>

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

    <InboxPanel />

    <section class="agent-section">
      <div class="section-head">
        <h2 class="panel-title">{{ t('workbench.myAgents') }}</h2>
        <span class="count-badge">{{ connectors.length }}</span>
      </div>

      <div v-if="connectors.length" class="agent-grid">
        <article v-for="connector in connectors" :key="connector.id" class="agent-card" @click="toggleCard(connector.id)">
          <div class="card-top">
            <div class="agent-icon">{{ iconText(connector) }}</div>
            <div class="agent-title">
              <h3>{{ connector.name }}</h3>
              <p>{{ connector.description || t('workbench.noDescription') }}</p>
            </div>
            <span class="status-badge" :class="statusClass(connector.status)">{{ statusText(connector.status) }}</span>
          </div>

          <div class="prompt-box">
            <span class="prompt-label">{{ t('workbench.prompt') }}</span>
            <p :class="{ empty: !connector.prompt }">{{ connector.prompt || t('workbench.noPrompt') }}</p>
          </div>

          <div v-if="capabilitiesOf(connector.id).length" class="capability-box" @click.stop>
            <div class="capability-head">
              <span class="prompt-label">{{ t('workbench.capabilityActions') }}</span>
              <span class="profile-badge" :class="profileStatusOf(connector.id)">
                {{ profileStatusText(profileStatusOf(connector.id)) }}
              </span>
            </div>
            <div class="capability-list">
              <button
                v-for="cap in capabilitiesOf(connector.id)"
                :key="cap.id"
                class="capability-btn"
                :disabled="runningId === connector.id"
                :title="cap.description"
                @click="runCapability(connector, cap)"
              >
                <span class="cap-access" :class="cap.access">{{ cap.access === 'write' ? '✎' : '⌕' }}</span>
                {{ cap.name }}
              </button>
            </div>
          </div>

          <div class="card-meta">
            <span class="meta-url" :title="connector.loginUrl">{{ connector.loginUrl }}</span>
            <span v-if="connector.username" class="meta-user">@{{ connector.username }}</span>
            <span v-if="connector.hasPassword" class="meta-lock">{{ t('workbench.passwordSaved') }}</span>
          </div>

          <div class="card-actions" @click.stop>
            <button class="primary-btn small" :disabled="runningId === connector.id" @click="runAgent(connector)">
              {{ runningId === connector.id ? t('workbench.running') : t('workbench.runNow') }}
            </button>
            <button class="secondary-btn small" @click="openProfile(connector)">
              {{ profileStatusOf(connector.id) === 'confirmed' ? t('workbench.regenerateProfile') : t('workbench.generateProfile') }}
            </button>
            <button class="secondary-btn small" @click="openForm(connector)">{{ t('workbench.maintain') }}</button>
            <button class="secondary-btn small danger" @click="deleteConnector(connector)">{{ t('workbench.delete') }}</button>
          </div>

          <div v-if="expandedId === connector.id" class="card-log" @click.stop>
            <div class="log-head">{{ t('workbench.runLog') }}</div>
            <div v-if="connectorActions(connector.id).length" class="log-list">
              <div v-for="action in connectorActions(connector.id)" :key="action.id" class="log-item">
                <span class="log-type">{{ typeText(action.type) }}</span>
                <span class="log-title">{{ action.title || action.targetId || '-' }}</span>
                <span class="action-status" :class="statusClass(action.status)">{{ actionStatusText(action.status) }}</span>
                <span class="log-time">{{ action.createdAt?.slice(0, 19) }}</span>
                <span v-if="action.status === 'pending_approval'" class="log-buttons">
                  <button class="primary-btn tiny" @click="approve(action.id)">{{ t('workbench.approve') }}</button>
                  <button class="secondary-btn tiny" @click="reject(action.id)">{{ t('workbench.reject') }}</button>
                </span>
                <span v-else-if="executedReport(action)" class="log-buttons">
                  <span v-if="undoStateOfAction(action)?.active" class="undo-tag">{{ undoStatusText(undoStateOfAction(action).status) }}</span>
                  <button v-else class="secondary-btn tiny" :title="t('workbench.undoHint')" @click="requestUndo(action)">{{ t('workbench.undoRequest') }}</button>
                </span>
              </div>
            </div>
            <p v-else class="empty-hint">{{ t('workbench.noActions') }}</p>
          </div>
        </article>
      </div>

      <div v-else class="empty-card">
        <p>{{ t('workbench.emptyAgents') }}</p>
        <button class="primary-btn" @click="openForm()">{{ t('workbench.addSystem') }}</button>
      </div>
    </section>

    <p v-if="error" class="error-text">{{ error }}</p>
    <p v-if="runMessage" class="sync-note">{{ runMessage }}</p>

    <!-- 维护弹窗 -->
    <div v-if="showForm" class="modal-mask" @click.self="closeForm">
      <div class="modal">
        <div class="modal-head">
          <h2 class="panel-title">{{ form.id ? t('workbench.editSystem') : t('workbench.addSystem') }}</h2>
          <button class="icon-btn" aria-label="close" @click="closeForm">×</button>
        </div>

        <div class="modal-body">
          <div class="form-grid">
            <div class="form-row">
              <label class="field-label" for="wb-name">{{ t('workbench.connectorName') }} *</label>
              <input id="wb-name" ref="nameInput" v-model="form.name" class="text-input" :placeholder="t('workbench.connectorNamePlaceholder')" />
            </div>
            <div class="form-row">
              <label class="field-label" for="wb-url">{{ t('workbench.loginUrl') }} *</label>
              <input id="wb-url" v-model="form.loginUrl" class="text-input" :placeholder="t('workbench.loginUrlPlaceholder')" />
            </div>
            <div class="form-row">
              <label class="field-label" for="wb-kind">{{ t('workbench.connectorKind') }}</label>
              <select id="wb-kind" v-model="form.kind" class="text-input">
                <option value="internal">{{ t('workbench.kindInternal') }}</option>
                <option value="external">{{ t('workbench.kindExternal') }}</option>
              </select>
            </div>
            <div class="form-row">
              <label class="field-label" for="wb-icon">{{ t('workbench.icon') }}</label>
              <input id="wb-icon" v-model="form.icon" class="text-input" maxlength="4" placeholder="OA" />
            </div>
            <div class="form-row">
              <label class="field-label" for="wb-user">{{ t('workbench.username') }}</label>
              <input id="wb-user" v-model="form.username" class="text-input" autocomplete="off" :placeholder="t('workbench.usernamePlaceholder')" />
            </div>
            <div class="form-row">
              <label class="field-label" for="wb-pass">{{ t('workbench.password') }}</label>
              <input id="wb-pass" v-model="form.password" type="password" class="text-input" autocomplete="new-password" :placeholder="form.id ? t('workbench.passwordKeep') : t('workbench.passwordPlaceholder')" />
              <span v-if="form.id && form.hasPassword" class="field-hint">{{ t('workbench.passwordSaved') }} · {{ t('workbench.passwordKeep') }}</span>
            </div>
            <div class="form-row">
              <label class="field-label" for="wb-cred-type">{{ t('workbench.credentialType') }}</label>
              <select id="wb-cred-type" v-model="form.credentialType" class="text-input">
                <option value="password">{{ t('workbench.credentialPassword') }}</option>
                <option value="oauth">{{ t('workbench.credentialOAuth') }}</option>
              </select>
            </div>
            <div class="form-row">
              <label class="field-label" for="wb-provider">{{ t('workbench.providerId') }}</label>
              <input id="wb-provider" v-model="form.providerId" class="text-input" autocomplete="off" :placeholder="t('workbench.providerIdPlaceholder')" />
              <span class="field-hint">{{ t('workbench.providerIdHint') }}</span>
            </div>
            <div class="form-row span-2">
              <label class="field-label" for="wb-desc">{{ t('workbench.description') }}</label>
              <input id="wb-desc" v-model="form.description" class="text-input" :placeholder="t('workbench.descriptionPlaceholder')" />
            </div>
            <div class="form-row span-2">
              <label class="field-label" for="wb-prompt">{{ t('workbench.prompt') }}</label>
              <textarea id="wb-prompt" v-model="form.prompt" class="text-input textarea" rows="4" :placeholder="t('workbench.promptPlaceholder')"></textarea>
              <span class="field-hint">{{ t('workbench.promptHint') }}</span>
            </div>
          </div>

          <div class="option-row">
            <label class="checkbox-row">
              <input v-model="form.autoCheckin" type="checkbox" />
              <span>{{ t('workbench.autoCheckin') }}</span>
            </label>
            <label class="checkbox-row">
              <input id="wb-time" v-model="form.checkinTime" type="time" class="text-input compact" />
              <span>{{ t('workbench.checkinTime') }}</span>
            </label>
            <label class="checkbox-row">
              <input v-model="form.autoReport" type="checkbox" />
              <span>{{ t('workbench.autoReport') }}</span>
            </label>
          </div>

          <!-- Token 凭据：仅编辑已有系统时显示；明文只在写入时上行，绝不回显 -->
          <div v-if="form.id && form.credentialType === 'oauth'" class="credential-box">
            <div class="credential-head">
              <span class="field-label">{{ t('workbench.tokenCredential') }}</span>
              <span class="credential-badge" :class="credentialStatus.configured ? (credentialStatus.expired ? 'warn' : 'ok') : 'muted'">{{ credentialStatusText }}</span>
            </div>
            <p class="field-hint">{{ t('workbench.tokenHint') }}</p>
            <div class="form-grid">
              <div class="form-row">
                <label class="field-label" for="wb-access-token">{{ t('workbench.accessToken') }}</label>
                <input id="wb-access-token" v-model="tokenForm.accessToken" type="password" class="text-input" autocomplete="off" :placeholder="t('workbench.tokenWriteOnly')" />
              </div>
              <div class="form-row">
                <label class="field-label" for="wb-refresh-token">{{ t('workbench.refreshToken') }}</label>
                <input id="wb-refresh-token" v-model="tokenForm.refreshToken" type="password" class="text-input" autocomplete="off" :placeholder="t('workbench.tokenWriteOnly')" />
              </div>
              <div class="form-row">
                <label class="field-label" for="wb-expires">{{ t('workbench.tokenExpiresAt') }}</label>
                <input id="wb-expires" v-model="tokenForm.expiresAt" type="datetime-local" class="text-input" />
              </div>
              <div class="form-row">
                <label class="field-label" for="wb-scope">{{ t('workbench.tokenScope') }}</label>
                <input id="wb-scope" v-model="tokenForm.scope" class="text-input" autocomplete="off" />
              </div>
            </div>
            <p v-if="!refreshProviders.length" class="field-hint">{{ t('workbench.noRefresherRegistered') }}</p>
            <p v-else class="field-hint">{{ t('workbench.refreshersRegistered') }}：{{ refreshProviders.join(', ') }}</p>
            <div class="credential-foot">
              <button class="secondary-btn tiny" :disabled="savingCredential" @click="saveCredential">{{ t('workbench.saveCredential') }}</button>
              <span class="field-hint">{{ credentialMessage }}</span>
            </div>
          </div>

          <p v-if="formError" class="error-text">{{ formError }}</p>
        </div>

        <div class="modal-foot">
          <button class="primary-btn" @click="saveConnector">{{ t('workbench.save') }}</button>
          <button class="secondary-btn" @click="closeForm">{{ t('workbench.cancel') }}</button>
        </div>
      </div>
    </div>

    <!-- 能力画像弹窗：生成 → 预览/编辑 → 确认 -->
    <div v-if="showProfile" class="modal-mask" @click.self="closeProfile">
      <div class="modal profile-modal">
        <div class="modal-head">
          <h2 class="panel-title">{{ t('workbench.capabilityProfile') }} · {{ profileConnector?.name || '' }}</h2>
          <button class="icon-btn" aria-label="close" @click="closeProfile">×</button>
        </div>
        <div class="modal-body">
          <p class="profile-desc">{{ t('workbench.profileDesc') }}</p>

          <div class="profile-actions">
            <button class="primary-btn small" :disabled="generatingProfile" @click="generateProfile">
              {{ generatingProfile ? t('workbench.generating') : (profile?.status === 'confirmed' ? t('workbench.regenerateProfile') : t('workbench.generateProfile')) }}
            </button>
            <span v-if="profile" class="profile-badge" :class="profile.status">
              {{ profileStatusText(profile.status) }}
            </span>
          </div>

          <p v-if="profileError" class="error-text">{{ profileError }}</p>

          <template v-if="profile">
            <div class="form-row span-2 profile-summary">
              <label class="field-label">{{ t('workbench.profileSummary') }}</label>
              <p>{{ profile.summary || '-' }}</p>
            </div>

            <label class="field-label">{{ t('workbench.profileCapabilities') }}</label>
            <div class="cap-edit-list">
              <div v-for="(cap, idx) in profile.capabilities" :key="cap.id" class="cap-edit-item">
                <div class="cap-edit-row">
                  <input v-model="cap.name" class="text-input compact" :placeholder="t('workbench.capabilityName')" />
                  <select v-model="cap.access" class="text-input compact">
                    <option value="read">{{ t('workbench.accessRead') }}</option>
                    <option value="write">{{ t('workbench.accessWrite') }}</option>
                  </select>
                  <button class="secondary-btn tiny danger" @click="removeCapability(idx)">×</button>
                </div>
                <input v-model="cap.description" class="text-input compact" :placeholder="t('workbench.capabilityDesc')" />
                <input v-model="cap.suggestedPrompt" class="text-input compact" :placeholder="t('workbench.capabilityPrompt')" />
              </div>
              <p v-if="!profile.capabilities.length" class="empty-hint">{{ t('workbench.noCapabilities') }}</p>
            </div>

            <p class="field-hint">{{ t('workbench.confirmProfileHint') }}</p>
          </template>
          <p v-else class="empty-hint">{{ t('workbench.profileEmpty') }}</p>
        </div>

        <div v-if="profile" class="modal-foot">
          <button class="primary-btn" @click="confirmProfile">{{ t('workbench.confirmProfile') }}</button>
          <button class="secondary-btn" @click="closeProfile">{{ t('workbench.cancel') }}</button>
        </div>
        <div v-else class="modal-foot">
          <button class="secondary-btn" @click="closeProfile">{{ t('workbench.cancel') }}</button>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, reactive, computed, onMounted, nextTick } from 'vue'
import { useI18n } from 'vue-i18n'
import { electronService } from '@/services/electron'
import { loadModelConfig } from '@/views/ohino/composables/useModelCatalog'
import { useOhinoStore } from '@/store'
import InboxPanel from '@/components/workbench/InboxPanel.vue'

const ohinoStore = useOhinoStore()

const { t } = useI18n()

const overviewData = ref({ connectors: 0, loggedIn: 0, tasks: 0, pendingApprovals: 0 })
const connectors = ref([])
const actions = ref([])
const expandedId = ref('')
const runningId = ref('')
const showForm = ref(false)
const error = ref('')
const formError = ref('')
const runMessage = ref('')
const nameInput = ref(null)

// 能力画像：按 connectorId 缓存已确认的能力，供卡片渲染定制按钮
const profiles = ref({})
const showProfile = ref(false)
const profileConnector = ref(null)
const profile = ref(null)
const generatingProfile = ref(false)
const profileError = ref('')

const emptyForm = () => ({
  id: '',
  name: '',
  loginUrl: '',
  kind: 'internal',
  icon: '',
  username: '',
  password: '',
  hasPassword: false,
  credentialType: 'oauth',
  providerId: '',
  prompt: '',
  description: '',
  autoCheckin: false,
  checkinTime: '09:00',
  autoReport: false
})
const form = reactive(emptyForm())

// Token 凭据：输入框只写不读（明文绝不回显），状态只展示元数据
const tokenForm = reactive({ accessToken: '', refreshToken: '', expiresAt: '', scope: '' })
const credentialStatus = ref({ configured: false, expired: true, hasRefreshToken: false, expiresAt: null, scope: '' })
const refreshProviders = ref([])
const savingCredential = ref(false)
const credentialMessage = ref('')

async function loadAll() {
  const [overviewRes, connectorRes, actionRes] = await Promise.all([
    electronService.invoke('workbench_overview'),
    electronService.invoke('workbench_list_connectors'),
    electronService.invoke('workbench_list_actions')
  ])
  if (overviewRes?.success) overviewData.value = overviewRes.data
  if (connectorRes?.success) connectors.value = connectorRes.connectors || []
  if (actionRes?.success) actions.value = actionRes.actions || []
  await loadProfiles()
}

async function loadProfiles() {
  const entries = await Promise.all(
    connectors.value.map(async (c) => {
      const res = await electronService.invoke('workbench_get_profile', { connectorId: c.id })
      return [c.id, res?.success ? res.profile : null]
    })
  )
  profiles.value = Object.fromEntries(entries)
}

function capabilitiesOf(connectorId) {
  const p = profiles.value[connectorId]
  return p?.status === 'confirmed' ? (p.capabilities || []) : []
}

function profileStatusOf(connectorId) {
  return profiles.value[connectorId]?.status || ''
}

function profileStatusText(status) {
  if (status === 'confirmed') return t('workbench.profileConfirmed')
  if (status === 'draft') return t('workbench.profileDraft')
  return ''
}

async function openForm(connector) {
  formError.value = ''
  const source = connector || emptyForm()
  Object.assign(form, {
    id: source.id || '',
    name: source.name || '',
    loginUrl: source.loginUrl || '',
    kind: source.kind || 'internal',
    icon: source.icon || '',
    username: source.username || '',
    password: '',
    hasPassword: !!source.hasPassword,
    credentialType: source.credentialType === 'password' ? 'password' : 'oauth',
    providerId: source.providerId || '',
    prompt: source.prompt || '',
    description: source.description || '',
    autoCheckin: !!source.autoCheckin,
    checkinTime: source.checkinTime || '09:00',
    autoReport: !!source.autoReport
  })
  Object.assign(tokenForm, { accessToken: '', refreshToken: '', expiresAt: '', scope: '' })
  credentialMessage.value = ''
  if (source.id) await loadCredential(source.id)
  else {
    credentialStatus.value = { configured: false, expired: true, hasRefreshToken: false, expiresAt: null, scope: '' }
    refreshProviders.value = []
  }
  showForm.value = true
  await nextTick()
  nameInput.value?.focus()
}

function closeForm() {
  showForm.value = false
  formError.value = ''
}

async function loadCredential(connectorId) {
  const type = form.credentialType === 'password' ? 'password' : 'oauth'
  const [statusRes, providersRes] = await Promise.all([
    electronService.invoke('workbench_get_credential_status', { connectorId, type }),
    electronService.invoke('workbench_list_token_refreshers')
  ])
  if (statusRes?.success) credentialStatus.value = statusRes.status || credentialStatus.value
  if (providersRes?.success) refreshProviders.value = providersRes.providers || []
}

const credentialStatusText = computed(() => {
  const s = credentialStatus.value
  if (!s.configured) return t('workbench.credentialNotConfigured')
  return s.expired ? t('workbench.credentialExpired') : t('workbench.credentialActive')
})

async function saveCredential() {
  if (!form.id) return
  savingCredential.value = true
  credentialMessage.value = ''
  try {
    const res = await electronService.invoke('workbench_save_credential', {
      connectorId: form.id,
      type: form.credentialType === 'password' ? 'password' : 'oauth',
      accessToken: tokenForm.accessToken,
      refreshToken: tokenForm.refreshToken,
      expiresAt: tokenForm.expiresAt || null,
      scope: tokenForm.scope
    })
    if (!res?.success) {
      credentialMessage.value = res?.error || t('workbench.credentialSaveFailed')
      return
    }
    // 写入成功后清空明文输入框，只刷新状态元数据
    Object.assign(tokenForm, { accessToken: '', refreshToken: '', expiresAt: '', scope: '' })
    await loadCredential(form.id)
    credentialMessage.value = t('workbench.credentialSaved')
  } catch (e) {
    credentialMessage.value = e?.message || t('workbench.credentialSaveFailed')
  } finally {
    savingCredential.value = false
  }
}

async function openProfile(connector) {
  profileConnector.value = connector
  profileError.value = ''
  const res = await electronService.invoke('workbench_get_profile', { connectorId: connector.id })
  profile.value = res?.success ? (res.profile || null) : null
  showProfile.value = true
}

function closeProfile() {
  showProfile.value = false
  profileError.value = ''
  profileConnector.value = null
}

async function generateProfile() {
  const connector = profileConnector.value
  if (!connector) return
  const model = loadModelConfig(ohinoStore.modelId)
  if (!model) {
    profileError.value = t('workbench.noModel')
    return
  }
  generatingProfile.value = true
  profileError.value = ''
  try {
    const res = await electronService.invoke('workbench_generate_profile', {
      connectorId: connector.id,
      model: plainValue(model)
    })
    if (!res?.ok) {
      profileError.value = res?.error || t('workbench.profileGenerateFailed')
      return
    }
    profile.value = res.profile
    runMessage.value = t('workbench.profileGenerated')
  } catch (e) {
    profileError.value = e?.message || t('workbench.profileGenerateFailed')
  } finally {
    generatingProfile.value = false
  }
}

function removeCapability(index) {
  if (!profile.value) return
  profile.value.capabilities.splice(index, 1)
}

// IPC 走结构化克隆，Vue 的响应式代理对象不能直接传；确认前先转成普通对象
function plainValue(value) {
  return JSON.parse(JSON.stringify(value))
}

async function confirmProfile() {
  const connector = profileConnector.value
  if (!connector || !profile.value) return
  profileError.value = ''
  try {
    const res = await electronService.invoke('workbench_confirm_profile', {
      connectorId: connector.id,
      capabilities: plainValue(profile.value.capabilities)
    })
    if (!res?.ok) {
      profileError.value = res?.error || t('workbench.profileConfirmFailed')
      return
    }
    profile.value = res.profile
    runMessage.value = t('workbench.profileConfirmedDone')
    closeProfile()
    await loadAll()
  } catch (e) {
    profileError.value = e?.message || t('workbench.profileConfirmFailed')
  }
}

async function runCapability(connector, cap) {
  if (cap.access === 'write' && !window.confirm(t('workbench.capabilityWriteConfirm'))) return
  error.value = ''
  runMessage.value = ''
  runningId.value = connector.id
  try {
    const res = await electronService.invoke('workbench_run_agent', {
      connectorId: connector.id,
      prompt: cap.suggestedPrompt,
      capabilityId: cap.id
    })
    if (!res?.success) {
      error.value = res?.error || t('workbench.runFailed')
      return
    }
    runMessage.value = res.result?.message || t('workbench.runDone')
    expandedId.value = connector.id
    await loadAll()
  } finally {
    runningId.value = ''
  }
}

async function saveConnector() {
  formError.value = ''
  const res = await electronService.invoke('workbench_save_connector', { ...form })
  if (!res?.success) {
    formError.value = res?.error || t('workbench.saveFailed')
    return
  }
  showForm.value = false
  await loadAll()
}

async function deleteConnector(connector) {
  if (!window.confirm(`${t('workbench.delete')}「${connector.name}」？`)) return
  const res = await electronService.invoke('workbench_delete_connector', { id: connector.id })
  if (!res?.success) {
    error.value = res?.error || ''
    return
  }
  if (expandedId.value === connector.id) expandedId.value = ''
  await loadAll()
}

function toggleCard(id) {
  expandedId.value = expandedId.value === id ? '' : id
}

async function runAgent(connector) {
  error.value = ''
  runMessage.value = ''
  runningId.value = connector.id
  try {
    const res = await electronService.invoke('workbench_run_agent', { connectorId: connector.id })
    if (!res?.success) {
      error.value = res?.error || t('workbench.runFailed')
      return
    }
    runMessage.value = res.result?.message || t('workbench.runDone')
    expandedId.value = connector.id
    await loadAll()
  } finally {
    runningId.value = ''
  }
}

function connectorActions(id) {
  return actions.value.filter(a => a.connectorId === id).slice(0, 8)
}

function executedReport(action) {
  return action?.type === 'report' && action.status === 'success' && action.result?.executed === true
}

function undoStateOfAction(action) {
  const undo = actions.value.find(a => a.type === 'report_undo' && a.payload?.targetActionId === action?.id)
  if (!undo) return null
  return {
    id: undo.id,
    status: undo.status,
    active: ['pending_approval', 'approved', 'success'].includes(undo.status)
  }
}

function undoStatusText(status) {
  const map = {
    pending_approval: 'workbench.undoPending',
    approved: 'workbench.undoApproved',
    success: 'workbench.undoDone'
  }
  return map[status] ? t(map[status]) : status
}

async function requestUndo(action) {
  const res = await electronService.invoke('workbench_request_undo', { actionId: action.id })
  if (!res?.success) error.value = res?.error || ''
  else await loadAll()
}

async function approve(id) {
  const res = await electronService.invoke('workbench_approve_action', { id })
  if (!res?.success) error.value = res?.error || ''
  else await loadAll()
}

async function reject(id) {
  const res = await electronService.invoke('workbench_reject_action', { id })
  if (!res?.success) error.value = res?.error || ''
  else await loadAll()
}

function iconText(connector) {
  const icon = String(connector.icon || '').trim()
  if (icon) return icon.slice(0, 2)
  return String(connector.name || '?').slice(0, 1).toUpperCase()
}

function statusClass(status) {
  if (status === 'connected' || status === 'approved' || status === 'success') return 'ok'
  if (status === 'expired' || status === 'rejected' || status === 'failed') return 'warn'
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
    report_undo: 'workbench.typeReportUndo',
    claim: 'workbench.typeClaim',
    develop: 'workbench.typeDevelop',
    inspect: 'workbench.typeInspect'
  }
  return map[type] ? t(map[type]) : type
}

onMounted(loadAll)
</script>

<style scoped>
.workbench-page { padding: 28px 32px 48px; height: 100%; overflow-y: auto; box-sizing: border-box; }
.page-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; margin-bottom: 22px; }
.page-title { font-size: 22px; font-weight: 500; color: var(--text-primary); margin: 0 0 8px; }
.page-desc { font-size: 13px; color: var(--text-secondary); margin: 0; line-height: 1.6; }
.stat-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 14px; margin-bottom: 24px; }
.stat-card { background: var(--bg-secondary); border: 1px solid var(--border-color); border-radius: 12px; padding: 16px; }
.stat-value { font-size: 22px; color: var(--text-primary); }
.stat-label { font-size: 12px; color: var(--text-tertiary); margin-top: 4px; }
.section-head { display: flex; align-items: center; gap: 10px; margin-bottom: 14px; }
.panel-title { font-size: 15px; font-weight: 500; color: var(--text-primary); margin: 0; }
.count-badge { font-size: 12px; color: var(--text-tertiary); background: var(--bg-hover); border-radius: 10px; padding: 2px 8px; }
.agent-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(320px, 1fr)); gap: 16px; }
.agent-card { background: var(--bg-secondary); border: 1px solid var(--border-color); border-radius: 12px; padding: 16px; cursor: pointer; display: flex; flex-direction: column; gap: 12px; transition: border-color .15s, transform .15s; }
.agent-card:hover { border-color: var(--accent-color, #2563eb); transform: translateY(-1px); }
.card-top { display: flex; align-items: flex-start; gap: 12px; }
.agent-icon { width: 40px; height: 40px; flex: none; border-radius: 10px; display: flex; align-items: center; justify-content: center; font-size: 14px; font-weight: 600; color: #fff; background: linear-gradient(135deg, #2563eb, #7c3aed); }
.agent-title { flex: 1; min-width: 0; }
.agent-title h3 { font-size: 15px; font-weight: 500; color: var(--text-primary); margin: 0 0 4px; }
.agent-title p { font-size: 12px; color: var(--text-tertiary); margin: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.status-badge, .action-status { font-size: 11px; padding: 2px 8px; border-radius: 10px; background: var(--bg-hover); white-space: nowrap; }
.ok { color: #16a34a; }
.warn { color: #d97706; }
.info { color: #2563eb; }
.muted { color: var(--text-tertiary); }
.prompt-box { background: var(--bg-primary); border: 1px solid var(--border-color); border-radius: 8px; padding: 10px 12px; }
.prompt-label { font-size: 11px; color: var(--text-tertiary); }
.prompt-box p { font-size: 12px; color: var(--text-secondary); margin: 4px 0 0; line-height: 1.5; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.prompt-box p.empty { color: var(--text-tertiary); font-style: italic; }
.card-meta { display: flex; flex-wrap: wrap; gap: 8px; font-size: 11px; color: var(--text-tertiary); }
.meta-url { max-width: 200px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.meta-lock { color: #16a34a; }
.card-actions { display: flex; gap: 8px; flex-wrap: wrap; }
.card-log { border-top: 1px solid var(--border-color); padding-top: 10px; }
.log-head { font-size: 12px; color: var(--text-secondary); margin-bottom: 8px; }
.log-list { display: flex; flex-direction: column; gap: 6px; }
.log-item { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; font-size: 12px; color: var(--text-primary); }
.log-type { color: var(--text-secondary); }
.log-title { flex: 1; min-width: 80px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.log-time { color: var(--text-tertiary); font-size: 11px; }
.log-buttons { display: flex; gap: 4px; align-items: center; }
.undo-tag { font-size: 11px; color: var(--text-tertiary); border: 1px solid var(--border-color); border-radius: 10px; padding: 1px 7px; white-space: nowrap; }
.empty-card { border: 1px dashed var(--border-color); border-radius: 12px; padding: 40px; text-align: center; color: var(--text-tertiary); }
.empty-card p { margin: 0 0 16px; font-size: 13px; }
.primary-btn, .secondary-btn { border-radius: 8px; padding: 8px 14px; font-size: 13px; cursor: pointer; border: 1px solid var(--border-color); }
.primary-btn { background: var(--accent-color, #2563eb); color: #fff; border-color: transparent; }
.primary-btn:disabled { opacity: .6; cursor: default; }
.secondary-btn { background: var(--bg-hover); color: var(--text-primary); }
.secondary-btn.danger { color: #dc2626; }
.small { padding: 5px 10px; font-size: 12px; }
.tiny { padding: 2px 7px; font-size: 11px; }
.icon-btn { border: 0; background: transparent; color: var(--text-tertiary); font-size: 20px; cursor: pointer; line-height: 1; }
.modal-mask { position: fixed; inset: 0; background: rgba(0, 0, 0, .45); display: flex; align-items: center; justify-content: center; z-index: 100; padding: 20px; }
.modal { width: min(680px, 100%); max-height: 90vh; display: flex; flex-direction: column; background: var(--bg-secondary); border: 1px solid var(--border-color); border-radius: 14px; overflow: hidden; }
.modal-head { display: flex; align-items: center; justify-content: space-between; padding: 16px 20px; border-bottom: 1px solid var(--border-color); }
.modal-body { padding: 18px 20px; overflow-y: auto; }
.modal-foot { display: flex; gap: 8px; justify-content: flex-end; padding: 14px 20px; border-top: 1px solid var(--border-color); }
.form-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; }
.form-row { display: flex; flex-direction: column; gap: 6px; }
.span-2 { grid-column: 1 / -1; }
.field-label { font-size: 12px; color: var(--text-secondary); }
.field-hint { font-size: 11px; color: var(--text-tertiary); }
.text-input { background: var(--bg-primary); color: var(--text-primary); border: 1px solid var(--border-color); border-radius: 6px; padding: 8px 10px; font-size: 13px; outline: none; font-family: inherit; }
.text-input:focus { border-color: var(--accent-color, #2563eb); box-shadow: 0 0 0 2px rgba(37, 99, 235, .18); }
.text-input.compact { padding: 3px 8px; }
.textarea { resize: vertical; line-height: 1.5; }
.option-row { display: flex; gap: 20px; flex-wrap: wrap; margin-top: 16px; }
.checkbox-row { display: flex; align-items: center; gap: 8px; font-size: 12px; color: var(--text-secondary); cursor: pointer; }
.error-text { font-size: 12px; color: #dc2626; margin: 12px 0 0; }
.sync-note { font-size: 12px; color: var(--text-secondary); margin: 16px 0 0; }
.empty-hint { font-size: 12px; color: var(--text-tertiary); margin: 0; }
.capability-box { border: 1px solid var(--border-color); border-radius: 8px; padding: 10px 12px; background: var(--bg-primary); }
.capability-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 8px; }
.capability-list { display: flex; gap: 6px; flex-wrap: wrap; }
.capability-btn { display: inline-flex; align-items: center; gap: 5px; border: 1px solid var(--border-color); border-radius: 6px; background: var(--bg-secondary); color: var(--text-primary); padding: 4px 9px; font-size: 11px; cursor: pointer; }
.capability-btn:disabled { opacity: .6; cursor: default; }
.cap-access { font-size: 12px; color: var(--text-tertiary); }
.profile-badge { font-size: 11px; padding: 2px 7px; border-radius: 10px; border: 1px solid var(--border-color); color: var(--text-tertiary); }
.profile-badge.confirmed { color: #16a34a; border-color: #16a34a; }
.profile-badge.draft { color: #d97706; border-color: #d97706; }
.profile-modal { width: min(760px, 100%); }
.profile-desc { font-size: 12px; color: var(--text-secondary); line-height: 1.5; margin: 0 0 14px; }
.profile-actions { display: flex; align-items: center; gap: 10px; margin-bottom: 14px; }
.profile-summary p { font-size: 13px; color: var(--text-primary); margin: 2px 0 0; line-height: 1.5; }
.cap-edit-list { display: flex; flex-direction: column; gap: 10px; margin: 8px 0 12px; }
.cap-edit-item { display: flex; flex-direction: column; gap: 6px; border: 1px solid var(--border-color); border-radius: 8px; padding: 10px; }
.cap-edit-row { display: flex; gap: 8px; align-items: center; }
.cap-edit-row .text-input:first-child { flex: 1; }
.credential-box { margin-top: 18px; padding: 12px 14px; border: 1px solid var(--border-color); border-radius: 8px; background: var(--bg-primary); }
.credential-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 8px; }
.credential-badge { font-size: 11px; padding: 2px 7px; border-radius: 10px; border: 1px solid var(--border-color); color: var(--text-tertiary); }
.credential-badge.ok { color: #16a34a; border-color: #16a34a; }
.credential-badge.warn { color: #d97706; border-color: #d97706; }
.credential-foot { display: flex; align-items: center; gap: 10px; margin-top: 10px; }
</style>
