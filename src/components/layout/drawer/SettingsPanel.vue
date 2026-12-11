<template>
  <div class="settings-panel">
    <div class="panel-header">
      <h2 class="section-title">{{ t('drawer.settings.title') }}</h2>
      <button class="close-btn" :title="t('drawer.settings.close')" @click="emit('close')">
        <X :size="16" :stroke-width="2" />
      </button>
    </div>

    <div class="tab-section">
      <div class="tab-row">
        <span class="tab-row-label">{{ t('drawer.settings.groupPreferences') }}</span>
        <button
          v-for="tab in preferenceTabs"
          :key="tab.key"
          :class="['tab-btn', { active: activeTab === tab.key }]"
          @click="activeTab = tab.key"
        >{{ tab.label }}</button>
      </div>
      <div class="tab-row">
        <span class="tab-row-label">{{ t('drawer.settings.groupAdmin') }}</span>
        <button
          v-for="tab in adminTabs"
          :key="tab.key"
          :class="['tab-btn', { active: activeTab === tab.key }]"
          :disabled="tab.key !== 'account' && !canManage"
          @click="activeTab = tab.key"
        >{{ tab.label }}</button>
      </div>
    </div>

    <div class="panel-body" :class="{ 'panel-body--embed': isPreferenceTab }">
      <div v-if="loadError && !isPreferenceTab" class="notice notice--error">{{ loadError }}</div>

      <!-- 原设置页以子页形式嵌入弹窗 -->
      <component :is="preferenceComponent" v-if="isPreferenceTab && !childError" />
      <div v-if="childError" class="notice notice--error">设置页加载失败：{{ childError }}</div>

      <!-- 账户设置 -->
      <template v-if="activeTab === 'account'">
        <div class="info-card">
          <div class="info-avatar">{{ (me?.displayName || me?.username || '?').slice(0, 1) }}</div>
          <div class="info-grid">
            <div class="info-row"><span class="info-label">{{ t('drawer.settings.username') }}</span><span class="info-value">{{ me?.username || '-' }}</span></div>
            <div class="info-row"><span class="info-label">{{ t('drawer.settings.displayName') }}</span><span class="info-value">{{ me?.displayName || '-' }}</span></div>
            <div class="info-row"><span class="info-label">{{ t('drawer.settings.tenant') }}</span><span class="info-value">{{ tenant?.name || '-' }}</span></div>
            <div class="info-row"><span class="info-label">{{ t('drawer.settings.department') }}</span><span class="info-value">{{ org?.name || '-' }}</span></div>
          </div>
        </div>
        <div class="ability-block">
          <div class="block-title">{{ t('drawer.settings.abilities') }}</div>
          <div class="ability-list">
            <span v-for="a in abilities" :key="a.key" class="ability-chip">{{ a.key }}</span>
          </div>
        </div>
      </template>

      <!-- API Keys -->
      <template v-else-if="activeTab === 'apikeys'">
        <div class="section-head">
          <p class="section-desc">{{ t('drawer.settings.apikeyDesc') }}</p>
          <button class="primary-btn" @click="openKeyDialog"><Plus :size="14" /> {{ t('drawer.settings.createKey') }}</button>
        </div>
        <div v-if="!apiKeys.length" class="empty-state">{{ t('drawer.settings.noKeys') }}</div>
        <div v-else class="table">
          <div class="table-head">
            <span>{{ t('drawer.settings.keyName') }}</span>
            <span>{{ t('drawer.settings.prefix') }}</span>
            <span>{{ t('drawer.settings.status') }}</span>
            <span>{{ t('drawer.settings.actions') }}</span>
          </div>
          <div v-for="k in apiKeys" :key="k.id" class="table-row">
            <span class="cell-strong">{{ k.name }}</span>
            <span class="cell-mono">{{ k.prefix }}…</span>
            <span>
              <button :class="['switch', { on: k.status === 'active' }]" :disabled="busy" @click="toggleKey(k)"></button>
            </span>
            <span class="row-actions">
              <button class="icon-btn danger" :title="t('drawer.settings.delete')" :disabled="busy" @click="removeKey(k)"><Trash2 :size="14" /></button>
            </span>
          </div>
        </div>
      </template>

      <!-- 用户管理 -->
      <template v-else-if="activeTab === 'users'">
        <div class="section-head">
          <p class="section-desc">{{ t('drawer.settings.usersDesc') }}</p>
          <button class="primary-btn" @click="openUserDialog"><Plus :size="14" /> {{ t('drawer.settings.addUser') }}</button>
        </div>
        <div v-if="!users.length" class="empty-state">{{ t('drawer.settings.noUsers') }}</div>
        <div v-else class="table">
          <div class="table-head">
            <span>{{ t('drawer.settings.user') }}</span>
            <span>{{ t('drawer.settings.department') }}</span>
            <span>{{ t('drawer.settings.status') }}</span>
            <span>{{ t('drawer.settings.actions') }}</span>
          </div>
          <div v-for="u in users" :key="u.id" class="table-row">
            <span class="cell-strong">{{ u.displayName }} <small class="cell-muted">{{ u.username }}</small></span>
            <span>{{ orgName(u.orgUnitId) }}</span>
            <span :class="['status-text', { off: u.status !== 'active' }]">{{ u.status === 'active' ? t('drawer.settings.enabled') : t('drawer.settings.disabled') }}</span>
            <span class="row-actions">
              <button class="icon-btn" :title="t('drawer.settings.resetPassword')" :disabled="busy || u.id === me?.id" @click="openResetDialog(u)"><KeyRound :size="14" /></button>
              <button class="icon-btn danger" :title="t('drawer.settings.delete')" :disabled="busy || u.id === me?.id" @click="removeUser(u)"><Trash2 :size="14" /></button>
            </span>
          </div>
        </div>
      </template>

      <!-- 部门管理 -->
      <template v-else-if="activeTab === 'departments'">
        <div class="section-head">
          <p class="section-desc">{{ t('drawer.settings.deptDesc') }}</p>
          <button class="primary-btn" @click="openOrgDialog"><Plus :size="14" /> {{ t('drawer.settings.addDept') }}</button>
        </div>
        <div v-if="!orgs.length" class="empty-state">{{ t('drawer.settings.noDepts') }}</div>
        <div v-else class="table">
          <div class="table-head">
            <span>{{ t('drawer.settings.deptName') }}</span>
            <span>{{ t('drawer.settings.parentDept') }}</span>
            <span>{{ t('drawer.settings.userCount') }}</span>
            <span>{{ t('drawer.settings.actions') }}</span>
          </div>
          <div v-for="o in orgs" :key="o.id" class="table-row">
            <span class="cell-strong">{{ o.name }}</span>
            <span>{{ orgName(o.parent_id) || '-' }}</span>
            <span>{{ users.filter(u => u.orgUnitId === o.id).length }}</span>
            <span class="row-actions">
              <button class="icon-btn danger" :title="t('drawer.settings.delete')" :disabled="busy || !o.parent_id" @click="removeOrg(o)"><Trash2 :size="14" /></button>
            </span>
          </div>
        </div>
      </template>
    </div>

    <!-- 简易对话框 -->
    <Teleport to="body">
      <div v-if="dialog" class="dialog-overlay" @click.self="dialog = null">
        <div class="dialog">
          <div class="dialog-title">{{ dialog.title }}</div>
          <div class="dialog-body">
            <template v-if="dialog.type === 'key'">
              <label class="dialog-field">
                <span>{{ t('drawer.settings.keyName') }}</span>
                <input v-model="dialog.form.name" class="dialog-input" :placeholder="t('drawer.settings.keyNamePlaceholder')" />
              </label>
              <div class="dialog-field">
                <span>{{ t('drawer.settings.permissions') }}</span>
                <div class="perm-grid">
                  <label v-for="p in permissions" :key="p.key" class="perm-item">
                    <input type="checkbox" :value="p.key" v-model="dialog.form.permissions" />
                    <span>{{ p.description }} <small>{{ p.key }}</small></span>
                  </label>
                </div>
              </div>
            </template>
            <template v-else-if="dialog.type === 'user'">
              <label class="dialog-field"><span>{{ t('drawer.settings.username') }}</span><input v-model="dialog.form.username" class="dialog-input" /></label>
              <label class="dialog-field"><span>{{ t('drawer.settings.displayName') }}</span><input v-model="dialog.form.displayName" class="dialog-input" /></label>
              <label class="dialog-field"><span>{{ t('drawer.settings.password') }}</span><input v-model="dialog.form.password" type="password" class="dialog-input" /></label>
              <label class="dialog-field"><span>{{ t('drawer.settings.department') }}</span>
                <select v-model="dialog.form.orgUnitId" class="dialog-input"><option :value="''">-</option><option v-for="o in orgs" :key="o.id" :value="o.id">{{ o.name }}</option></select>
              </label>
              <label class="dialog-field"><span>{{ t('drawer.settings.role') }}</span>
                <select v-model="dialog.form.roleKey" class="dialog-input"><option :value="''">-</option><option v-for="r in roles" :key="r.key" :value="r.key">{{ r.name }}</option></select>
              </label>
            </template>
            <template v-else-if="dialog.type === 'org'">
              <label class="dialog-field"><span>{{ t('drawer.settings.deptName') }}</span><input v-model="dialog.form.name" class="dialog-input" /></label>
              <label class="dialog-field"><span>{{ t('drawer.settings.parentDept') }}</span>
                <select v-model="dialog.form.parentId" class="dialog-input"><option v-for="o in orgs" :key="o.id" :value="o.id">{{ o.name }}</option></select>
              </label>
            </template>
            <template v-else-if="dialog.type === 'password'">
              <label class="dialog-field"><span>{{ t('drawer.settings.newPassword') }}</span><input v-model="dialog.form.password" type="password" class="dialog-input" /></label>
            </template>
            <template v-else-if="dialog.type === 'secret'">
              <div class="secret-box">{{ dialog.secret }}</div>
              <p class="secret-hint">{{ t('drawer.settings.secretHint') }}</p>
            </template>
            <div v-if="dialogError" class="notice notice--error">{{ dialogError }}</div>
          </div>
          <div class="dialog-actions">
            <button class="ghost-btn" @click="dialog = null">{{ dialog.type === 'secret' ? t('drawer.settings.close') : t('drawer.settings.cancel') }}</button>
            <button v-if="dialog.type !== 'secret'" class="primary-btn" :disabled="busy" @click="submitDialog">{{ t('drawer.settings.confirm') }}</button>
          </div>
        </div>
      </div>
    </Teleport>
  </div>
</template>

<script setup>
import { computed, onErrorCaptured, onMounted, provide, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import SettingsGeneral from '@/views/settings/SettingsGeneral.vue'
import SettingsModel from '@/views/settings/SettingsModel.vue'
import SettingsModules from '@/views/settings/SettingsModules.vue'
import SettingsFileOpen from '@/views/settings/SettingsFileOpen.vue'
import SettingsBundles from '@/views/settings/SettingsBundles.vue'
import SettingsFlywheel from '@/views/settings/SettingsFlywheel.vue'
import { SETTINGS_DRAWER_NAV } from '@/composables/useSettingsNav'
import { Plus, Trash2, KeyRound, X } from 'lucide-vue-next'
import { useAuthStore } from '@/store'
import { iamApi } from '@/services/iam'

const emit = defineEmits(['close'])
const { t } = useI18n()
const authStore = useAuthStore()

const activeTab = ref('account')
const busy = ref(false)
const loadError = ref('')
const childError = ref('')
const dialog = ref(null)
const dialogError = ref('')
const users = ref([])
const orgs = ref([])
const roles = ref([])
const permissions = ref([])
const apiKeys = ref([])

const me = computed(() => authStore.user)
const tenant = computed(() => authStore.tenant)
const org = computed(() => authStore.org)
const abilities = computed(() => (authStore.abilities || []).map(a => (typeof a === 'string' ? a : a.key)))
const canManage = computed(() => abilities.value.includes('user:manage') || abilities.value.includes('settings:write'))

const preferenceTabs = computed(() => [
  { key: 'general', label: t('settings.general') },
  { key: 'model', label: t('settings.modelSettings') },
  { key: 'modules', label: t('settings.sidebarModulesTitle') },
  { key: 'fileOpen', label: t('settings.fileOpen') },
  { key: 'bundles', label: t('settings.bundlesTitle') },
  { key: 'flywheel', label: t('settings.flywheelTitle') }
])

const adminTabs = computed(() => [
  { key: 'account', label: t('drawer.settings.tabAccount') },
  { key: 'apikeys', label: t('drawer.settings.tabKeys') },
  { key: 'users', label: t('drawer.settings.tabUsers') },
  { key: 'departments', label: t('drawer.settings.tabDepartments') }
])

const preferenceComponents = {
  general: SettingsGeneral,
  model: SettingsModel,
  modules: SettingsModules,
  fileOpen: SettingsFileOpen,
  bundles: SettingsBundles,
  flywheel: SettingsFlywheel
}
const pathToPreferenceTab = {
  '/settings': 'general',
  '/settings/model': 'model',
  '/settings/modules': 'modules',
  '/settings/file-open': 'fileOpen',
  '/settings/bundles': 'bundles',
  '/settings/flywheel': 'flywheel'
}
const isPreferenceTab = computed(() => !!preferenceComponents[activeTab.value])
const preferenceComponent = computed(() => preferenceComponents[activeTab.value])

// 嵌入的设置页一旦渲染/挂载失败，只让该子页降级，不拖空整个弹窗内容区。
watch(activeTab, () => { childError.value = '' })
onErrorCaptured((err, _instance, info) => {
  childError.value = `${err?.message || err}${info ? ` · ${info}` : ''}`
  return false
})

// 子页内部跳转由弹窗接管，避免弹出层与路由页面互相干扰
provide(SETTINGS_DRAWER_NAV, (path) => {
  const key = pathToPreferenceTab[path]
  if (!key) return false
  activeTab.value = key
  return true
})

const orgName = (id) => orgs.value.find(o => o.id === id)?.name || ''

async function loadAll() {
  loadError.value = ''
  try {
    const [u, o, r, p, k] = await Promise.all([
      iamApi.listUsers(), iamApi.listOrgs(), iamApi.listRoles().catch(() => ({ items: [] })),
      iamApi.listPermissions().catch(() => ({ items: [] })), iamApi.listApiKeys().catch(() => ({ items: [] }))
    ])
    users.value = u.items || []
    orgs.value = o.items || []
    roles.value = r.items || []
    permissions.value = p.items || []
    apiKeys.value = k.items || []
  } catch (e) {
    loadError.value = e?.message || t('drawer.settings.loadFailed')
  }
}

onMounted(loadAll)

function openKeyDialog() {
  dialogError.value = ''
  dialog.value = { type: 'key', title: t('drawer.settings.createKey'), form: { name: '', permissions: [] } }
}
function openUserDialog() {
  dialogError.value = ''
  dialog.value = { type: 'user', title: t('drawer.settings.addUser'), form: { username: '', displayName: '', password: '', orgUnitId: '', roleKey: '' } }
}
function openOrgDialog() {
  dialogError.value = ''
  dialog.value = { type: 'org', title: t('drawer.settings.addDept'), form: { name: '', parentId: orgs.value[0]?.id || '' } }
}
function openResetDialog(user) {
  dialogError.value = ''
  dialog.value = { type: 'password', title: `${t('drawer.settings.resetPassword')} · ${user.username}`, userId: user.id, form: { password: '' } }
}

async function run(fn) {
  busy.value = true
  dialogError.value = ''
  try { await fn(); await loadAll() }
  catch (e) { dialogError.value = e?.message || t('drawer.settings.error') }
  finally { busy.value = false }
}

function submitDialog() {
  const d = dialog.value
  if (!d) return
  if (d.type === 'key') {
    if (!d.form.name || !d.form.permissions.length) { dialogError.value = t('drawer.settings.keyFormHint'); return }
    run(async () => {
      const r = await iamApi.createApiKey({ name: d.form.name, permissions: d.form.permissions })
      dialog.value = { type: 'secret', title: t('drawer.settings.keyCreated'), secret: r.secret }
    })
  } else if (d.type === 'user') {
    run(async () => {
      await iamApi.createUser({
        username: d.form.username, displayName: d.form.displayName, password: d.form.password,
        orgUnitId: d.form.orgUnitId || null, roleKeys: d.form.roleKey ? [d.form.roleKey] : []
      })
      dialog.value = null
    })
  } else if (d.type === 'org') {
    run(async () => { await iamApi.createOrg({ name: d.form.name, parentId: d.form.parentId || null }); dialog.value = null })
  } else if (d.type === 'password') {
    run(async () => { await iamApi.resetPassword(d.userId, d.form.password); dialog.value = null })
  }
}

async function toggleKey(k) {
  await run(() => iamApi.setApiKeyStatus(k.id, k.status !== 'active'))
}
async function removeKey(k) {
  if (!window.confirm(t('drawer.settings.deleteConfirm'))) return
  await run(() => iamApi.deleteApiKey(k.id))
}
async function removeUser(u) {
  if (!window.confirm(t('drawer.settings.deleteConfirm'))) return
  await run(() => iamApi.deleteUser(u.id))
}
async function removeOrg(o) {
  if (!window.confirm(t('drawer.settings.deleteConfirm'))) return
  await run(() => iamApi.deleteOrg(o.id))
}
</script>

<style scoped>
.settings-panel { display: flex; flex-direction: column; height: 100%; min-height: 0; }
.panel-header { display: flex; align-items: center; justify-content: space-between; padding: 12px 14px 8px; flex-shrink: 0; border-bottom: 1px solid var(--border-color); }
.section-title { font-size: 14px; font-weight: 600; color: var(--text-primary); margin: 0; }
.close-btn { width: 22px; height: 22px; display: flex; align-items: center; justify-content: center; border: none; background: transparent; border-radius: 5px; color: var(--text-tertiary); cursor: pointer; }
.close-btn:hover { background: var(--bg-hover); color: var(--text-primary); }

/* 两组 tab 各占一行，标签列对齐，避免混排换行 */
.tab-section {
  flex-shrink: 0;
  padding: 2px 14px 10px;
  border-bottom: 1px solid var(--border-color);
}
.tab-row { display: flex; align-items: center; gap: 4px; padding: 3px 0; }
.tab-row-label {
  width: 60px;
  flex-shrink: 0;
  font-size: 11px;
  color: var(--text-tertiary);
}
.tab-btn {
  padding: 4px 9px;
  border: none;
  background: transparent;
  border-radius: 5px;
  font-size: 12px;
  font-family: inherit;
  color: var(--text-secondary);
  cursor: pointer;
  white-space: nowrap;
}
.tab-btn:hover:not(:disabled) { background: var(--bg-hover); color: var(--text-primary); }
.tab-btn.active { background: var(--bg-hover); color: var(--text-primary); font-weight: 500; }
.tab-btn:disabled { opacity: 0.4; cursor: not-allowed; }

.panel-body { flex: 1; min-height: 0; overflow-y: auto; padding: 12px 16px 16px; }
.panel-body--embed { padding: 0; overflow: hidden; display: flex; flex-direction: column; }
.panel-body--embed > * { flex: 1; min-height: 0; overflow-y: auto !important; padding: 16px 20px 24px !important; box-sizing: border-box; }
.panel-body--embed :deep(.back-btn) { display: none; }
/* 嵌入页内部标题层级收敛，避免与弹窗标题重复 */
.panel-body--embed :deep(h1) { font-size: 15px; margin: 0 0 12px; }
.notice { padding: 8px 10px; border-radius: 6px; font-size: 12px; margin-bottom: 10px; }
.notice--error { background: var(--state-danger-soft, #fef2f2); color: var(--state-danger, #b91c1c); }
.info-card { display: flex; gap: 14px; padding: 14px; background: var(--bg-secondary); border-radius: 10px; }
.info-avatar { width: 44px; height: 44px; border-radius: 50%; background: var(--accent-color); color: #fff; display: flex; align-items: center; justify-content: center; font-size: 18px; font-weight: 600; flex-shrink: 0; }
.info-grid { flex: 1; display: grid; grid-template-columns: 1fr 1fr; gap: 8px 16px; }
.info-row { display: flex; flex-direction: column; gap: 2px; }
.info-label { font-size: 11px; color: var(--text-tertiary); }
.info-value { font-size: 13px; color: var(--text-primary); }
.ability-block { margin-top: 16px; }
.block-title { font-size: 12px; font-weight: 600; color: var(--text-secondary); margin-bottom: 8px; }
.ability-list { display: flex; flex-wrap: wrap; gap: 6px; }
.ability-chip { font-size: 11px; padding: 3px 8px; background: var(--bg-secondary); color: var(--text-secondary); border-radius: 5px; }
.section-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-bottom: 12px; }
.section-desc { font-size: 12px; color: var(--text-tertiary); margin: 0; }
.primary-btn { display: inline-flex; align-items: center; gap: 5px; padding: 6px 11px; border: none; border-radius: 6px; background: var(--accent-color); color: #fff; font-size: 12px; cursor: pointer; font-family: inherit; flex-shrink: 0; }
.primary-btn:disabled { opacity: 0.5; cursor: not-allowed; }
.empty-state { padding: 28px; text-align: center; font-size: 12px; color: var(--text-tertiary); }
.table { border: 1px solid var(--border-color); border-radius: 8px; overflow: hidden; }
.table-head, .table-row { display: grid; grid-template-columns: 1.6fr 1.2fr 0.8fr 0.7fr; gap: 8px; align-items: center; padding: 8px 10px; font-size: 12px; }
.table-head { background: var(--bg-secondary); color: var(--text-tertiary); font-size: 11px; }
.table-row { border-top: 1px solid var(--border-color); color: var(--text-secondary); }
.cell-strong { color: var(--text-primary); font-weight: 500; }
.cell-muted { color: var(--text-tertiary); font-weight: 400; margin-left: 4px; }
.cell-mono { font-family: ui-monospace, monospace; font-size: 11px; }
.status-text.off { color: var(--text-tertiary); }
.row-actions { display: flex; gap: 4px; }
.icon-btn { width: 24px; height: 24px; display: flex; align-items: center; justify-content: center; border: none; background: transparent; border-radius: 5px; color: var(--text-tertiary); cursor: pointer; }
.icon-btn:hover:not(:disabled) { background: var(--bg-hover); color: var(--text-primary); }
.icon-btn.danger:hover:not(:disabled) { color: var(--state-danger, #b91c1c); }
.icon-btn:disabled { opacity: 0.35; cursor: not-allowed; }
.switch { width: 30px; height: 17px; border-radius: 9px; border: none; background: var(--border-color); position: relative; cursor: pointer; transition: background 0.15s; }
.switch::after { content: ''; position: absolute; top: 2px; left: 2px; width: 13px; height: 13px; border-radius: 50%; background: #fff; transition: transform 0.15s; }
.switch.on { background: var(--accent-color); }
.switch.on::after { transform: translateX(13px); }
.dialog-overlay { position: fixed; inset: 0; z-index: 99999; display: flex; align-items: center; justify-content: center; background: rgba(0, 0, 0, 0.32); }
.dialog { width: 400px; max-width: 92vw; background: var(--bg-primary); border-radius: 10px; box-shadow: 0 20px 60px rgba(0,0,0,0.2); overflow: hidden; }
.dialog-title { padding: 14px 16px 8px; font-size: 14px; font-weight: 600; color: var(--text-primary); }
.dialog-body { padding: 4px 16px 12px; max-height: 52vh; overflow-y: auto; }
.dialog-field { display: flex; flex-direction: column; gap: 5px; margin-top: 10px; font-size: 12px; color: var(--text-secondary); }
.dialog-input { width: 100%; box-sizing: border-box; padding: 7px 9px; border: 1px solid var(--border-color); border-radius: 6px; background: var(--bg-primary); color: var(--text-primary); font-size: 12px; font-family: inherit; }
.perm-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 4px 10px; max-height: 180px; overflow-y: auto; }
.perm-item { display: flex; align-items: center; gap: 6px; font-size: 11px; cursor: pointer; }
.perm-item small { color: var(--text-tertiary); }
.secret-box { margin-top: 12px; padding: 10px; background: var(--bg-secondary); border-radius: 6px; font-family: ui-monospace, monospace; font-size: 12px; word-break: break-all; color: var(--text-primary); }
.secret-hint { font-size: 11px; color: var(--state-warning, #b45309); }
.dialog-actions { display: flex; justify-content: flex-end; gap: 8px; padding: 10px 16px 14px; }
.ghost-btn { padding: 6px 12px; border: 1px solid var(--border-color); background: transparent; border-radius: 6px; font-size: 12px; color: var(--text-secondary); cursor: pointer; font-family: inherit; }
</style>
