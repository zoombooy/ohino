<template>
  <div class="modal-mask" @click.self="$emit('close')">
    <div class="wizard" @keydown.esc="$emit('close')">
      <div class="modal-head">
        <h2 class="panel-title">{{ t(isEdit ? 'dataquery.wizard.titleEdit' : 'dataquery.wizard.titleAdd') }}</h2>
        <button type="button" class="icon-btn" :aria-label="t('dataquery.close')" @click="$emit('close')">×</button>
      </div>

      <!-- 步骤指示 -->
      <div class="steps">
        <div v-for="(label, i) in stepLabels" :key="i" class="step" :class="{ active: step === i, done: step > i }">
          <span class="step-no">{{ step > i ? '✓' : i + 1 }}</span>
          <span>{{ label }}</span>
        </div>
      </div>

      <div class="modal-body wizard-body">
        <!-- 第一步：选数据库类型（DBX 式分类侧栏 + 卡片网格 + 搜索） -->
        <div v-if="step === 0" class="picker">
          <aside class="picker-cats">
            <button type="button" class="cat-btn" :class="{ active: category === '' }" @click="category = ''">
              {{ t('dataquery.wizard.catAll') }}
            </button>
            <button
              v-for="cat in CATEGORIES"
              :key="cat.id"
              type="button"
              class="cat-btn"
              :class="{ active: category === cat.id }"
              @click="category = cat.id"
            >{{ t(cat.labelKey) }}</button>
          </aside>
          <div class="picker-main">
            <div class="picker-toolbar">
              <div class="view-toggle">
                <button type="button" class="view-btn" :class="{ active: viewMode === 'grid' }" :title="t('dataquery.wizard.gridView')" @click="viewMode = 'grid'">▦</button>
                <button type="button" class="view-btn" :class="{ active: viewMode === 'list' }" :title="t('dataquery.wizard.listView')" @click="viewMode = 'list'">☰</button>
              </div>
              <input
                v-model="query"
                type="search"
                class="dq-input picker-search"
                :placeholder="t('dataquery.wizard.searchPlaceholder')"
              />
              <button type="button" class="jdbc-entry" @click="chooseType(getDbType('jdbc'))">
                <img src="/icons/database/jdbcx.svg" alt="" />
                {{ t('dataquery.wizard.jdbcEntry') }}
              </button>
            </div>
            <div class="type-grid" :class="{ list: viewMode === 'list' }">
              <button
                v-for="item in filtered"
                :key="item.id"
                type="button"
                class="type-card"
                :class="{ active: selectedType?.id === item.id, unsupported: !item.supported }"
                :title="item.supported ? '' : t('dataquery.wizard.notSupported')"
                @click="chooseType(item)"
              >
                <span class="type-logo">
                  <img v-if="item.iconFile" :src="item.iconFile" :alt="item.name" />
                  <span v-else class="logo-fallback">{{ item.name.slice(0, 2) }}</span>
                </span>
                <span class="type-name">{{ item.name }}</span>
                <span v-if="!item.supported" class="type-unsupported">{{ t('dataquery.wizard.notSupportedShort') }}</span>
              </button>
            </div>
            <p v-if="!filtered.length" class="dq-empty">{{ t('dataquery.wizard.noType') }}</p>
          </div>
        </div>

        <!-- 第二步：连接参数 -->
        <div v-else-if="step === 1" class="form-grid">
          <div class="form-row span-2">
            <label class="dq-label">{{ t('dataquery.wizard.selectedType') }}</label>
            <div class="chosen-type">
              <span class="type-logo small"><img v-if="selectedType.iconFile" :src="selectedType.iconFile" alt="" /></span>
              <strong>{{ selectedType.name }}</strong>
              <button type="button" class="link-btn" @click="step = 0">{{ t('dataquery.wizard.changeType') }}</button>
            </div>
            <p v-if="!selectedType.supported" class="dq-error">{{ t('dataquery.wizard.notSupportedDetail') }}</p>
          </div>

          <div class="form-row span-2">
            <label class="dq-label" for="wz-name">{{ t('dataquery.fName') }} *</label>
            <input id="wz-name" ref="nameInput" v-model="form.name" class="dq-input" :placeholder="t('dataquery.fNamePlaceholder')" />
          </div>

          <!-- SQLite：选择本地文件 -->
          <template v-if="form.driverId === 'sqlite'">
            <div class="form-row span-2">
              <label class="dq-label" for="wz-file">{{ t('dataquery.fFile') }} *</label>
              <div class="inline-row">
                <input id="wz-file" v-model="form.database" class="dq-input" readonly :placeholder="t('dataquery.fFile')" />
                <button type="button" class="dq-btn small" @click="chooseFile">{{ t('dataquery.fChooseFile') }}</button>
              </div>
            </div>
          </template>

          <!-- ClickHouse：URL -->
          <template v-else-if="form.driverId === 'clickhouse'">
            <div class="form-row span-2">
              <label class="dq-label" for="wz-url">{{ t('dataquery.fUrl') }} *</label>
              <input id="wz-url" v-model="form.host" class="dq-input" :placeholder="selectedType.urlPlaceholder || 'http://host:8123'" />
            </div>
            <div class="form-row span-2">
              <label class="dq-label" for="wz-db">{{ t('dataquery.fDatabase') }}</label>
              <input id="wz-db" v-model="form.database" class="dq-input" :placeholder="t('dataquery.fDatabasePlaceholder')" />
            </div>
            <UserPassFields :form="form" id-prefix="wz" />
          </template>

          <!-- JDBC 通用驱动 -->
          <template v-else-if="form.driverId === 'jdbc'">
            <div class="form-row">
              <label class="dq-label" for="wz-jhost">{{ t('dataquery.wizard.jdbcHost') }}</label>
              <input id="wz-jhost" v-model="jdbcParts.host" class="dq-input" placeholder="host" @input="rebuildJdbcUrl" />
            </div>
            <div class="form-row">
              <label class="dq-label" for="wz-jport">{{ t('dataquery.fPort') }}</label>
              <input id="wz-jport" v-model="jdbcParts.port" class="dq-input" placeholder="port" @input="rebuildJdbcUrl" />
            </div>
            <div class="form-row span-2">
              <label class="dq-label" for="wz-jdb">{{ t('dataquery.fDatabase') }}</label>
              <input id="wz-jdb" v-model="jdbcParts.database" class="dq-input" placeholder="database" @input="rebuildJdbcUrl" />
            </div>
            <div class="form-row span-2">
              <label class="dq-label" for="wz-jurl">{{ t('dataquery.wizard.jdbcUrl') }} *</label>
              <input id="wz-jurl" v-model="form.host" class="dq-input mono" :placeholder="t('dataquery.wizard.jdbcUrlPlaceholder')" />
              <span class="dq-hint">{{ t('dataquery.wizard.jdbcUrlHint') }}</span>
            </div>
            <div class="form-row">
              <label class="dq-label" for="wz-jclass">{{ t('dataquery.wizard.driverClass') }}</label>
              <input id="wz-jclass" v-model="form.jdbcDriverClass" class="dq-input mono" placeholder="org.postgresql.Driver" />
              <span v-if="selectedType?.driverHint" class="dq-hint">{{ selectedType.driverHint }}</span>
            </div>
            <div class="form-row">
              <label class="dq-label" for="wz-dialect">{{ t('dataquery.wizard.dialect') }}</label>
              <select id="wz-dialect" v-model="form.dialect" class="dq-select">
                <option v-for="d in DIALECT_OPTIONS" :key="d.id" :value="d.id">{{ d.name }}</option>
              </select>
            </div>
            <div class="form-row span-2 jar-row">
              <label class="dq-label" for="wz-jar">{{ t('dataquery.wizard.jdbcJar') }}</label>
              <div class="inline-row">
                <select id="wz-jar" v-model="form.jdbcJarId" class="dq-select">
                  <option value="">{{ t('dataquery.wizard.jarNone') }}</option>
                  <option v-for="jar in jars" :key="jar.id" :value="jar.id">
                    {{ jar.label }}{{ jar.exists ? '' : `（${t('dataquery.wizard.jarMissing')}）` }}
                  </option>
                </select>
                <button type="button" class="dq-btn small" :disabled="jarBusy" @click="importJar">
                  {{ jarBusy ? t('dataquery.wizard.jarImporting') : t('dataquery.wizard.jarImport') }}
                </button>
                <button
                  v-if="form.jdbcJarId"
                  type="button"
                  class="dq-btn small danger"
                  @click="deleteJar"
                >{{ t('dataquery.delete') }}</button>
              </div>
              <span class="dq-hint">{{ t('dataquery.wizard.jdbcJarHint') }}</span>
            </div>
            <UserPassFields :form="form" id-prefix="wz" />
          </template>

          <!-- 原生网络驱动（mysql/postgres/mssql） -->
          <template v-else>
            <div class="form-row">
              <label class="dq-label" for="wz-host">{{ t('dataquery.fHost') }} *</label>
              <input id="wz-host" v-model="form.host" class="dq-input" :placeholder="t('dataquery.fHostPlaceholder')" />
            </div>
            <div class="form-row">
              <label class="dq-label" for="wz-port">{{ t('dataquery.fPort') }}</label>
              <input id="wz-port" v-model="form.port" class="dq-input" :placeholder="String(form.port || '')" />
            </div>
            <div class="form-row span-2">
              <label class="dq-label" for="wz-db">{{ t('dataquery.fDatabase') }}</label>
              <input id="wz-db" v-model="form.database" class="dq-input" :placeholder="t('dataquery.fDatabasePlaceholder')" />
            </div>
            <UserPassFields :form="form" id-prefix="wz" />
            <div class="form-row span-2">
              <label class="dq-check"><input v-model="form.ssl" type="checkbox" /><span>{{ t('dataquery.fSsl') }}</span></label>
              <span class="dq-hint">{{ t('dataquery.fSslHint') }}</span>
            </div>
          </template>

          <div v-if="form.driverId !== 'sqlite'" class="form-row span-2">
            <label class="dq-label" for="wz-schemas">{{ t('dataquery.fSchemas') }}</label>
            <input id="wz-schemas" v-model="form.schemaWhitelist" class="dq-input" placeholder="sales, crm" />
            <span class="dq-hint">{{ t('dataquery.fSchemasHint') }}</span>
          </div>
        </div>

        <!-- 第三步：执行与安全 -->
        <div v-else class="form-grid">
          <div class="option-box span-2">
            <div class="option-title">{{ t('dataquery.fOptions') }}</div>
            <div class="form-grid">
              <div class="form-row span-2">
                <label class="dq-label" for="wz-approval">{{ t('dataquery.fApproval') }}</label>
                <select id="wz-approval" v-model="form.approvalMode" class="dq-select">
                  <option value="always">{{ t('dataquery.approvalAlways') }}</option>
                  <option value="auto">{{ t('dataquery.approvalAuto') }}</option>
                </select>
                <span class="dq-hint">
                  {{ form.approvalMode === 'auto'
                    ? t('dataquery.fApprovalHintAuto', { rows: form.maxRows || 100, seconds: form.timeoutSeconds || 15 })
                    : t('dataquery.fApprovalHintAlways') }}
                </span>
              </div>
              <div class="form-row">
                <label class="dq-label" for="wz-maxrows">{{ t('dataquery.fMaxRows') }}</label>
                <input id="wz-maxrows" v-model.number="form.maxRows" type="number" min="1" max="100" class="dq-input" />
              </div>
              <div class="form-row">
                <label class="dq-label" for="wz-timeout">{{ t('dataquery.fTimeout') }}</label>
                <input id="wz-timeout" v-model.number="form.timeoutSeconds" type="number" min="1" max="15" class="dq-input" />
              </div>
              <div class="form-row span-2">
                <label class="dq-check"><input v-model="form.allowSamples" type="checkbox" /><span>{{ t('dataquery.fAllowSamples') }}</span></label>
                <span class="dq-hint">{{ t('dataquery.fAllowSamplesHint') }}</span>
              </div>
              <div class="form-row">
                <label class="dq-check"><input v-model="form.maskContacts" type="checkbox" /><span>{{ t('dataquery.fMaskContacts') }}</span></label>
              </div>
              <div class="form-row">
                <label class="dq-check"><input v-model="form.enabled" type="checkbox" /><span>{{ t('dataquery.dsEnabled') }}</span></label>
              </div>
              <div class="form-row">
                <label class="dq-label" for="wz-sensitive">{{ t('dataquery.fSensitiveColumns') }}</label>
                <input id="wz-sensitive" v-model="form.sensitiveColumns" class="dq-input" placeholder="salary, id_card_no" />
                <span class="dq-hint">{{ t('dataquery.fSensitiveColumnsHint') }}</span>
              </div>
              <div class="form-row">
                <label class="dq-label" for="wz-allowlist">{{ t('dataquery.fTableAllowlist') }}</label>
                <input id="wz-allowlist" v-model="form.tableAllowlist" class="dq-input" placeholder="sales.orders, customers" />
                <span class="dq-hint">{{ t('dataquery.fTableAllowlistHint') }}</span>
              </div>
            </div>
          </div>
          <p class="dq-note span-2">{{ t('dataquery.wizard.securityNote') }}</p>
        </div>

        <p v-if="formError" class="dq-error">{{ formError }}</p>
      </div>

      <div v-if="step === 0" class="picker-status">
        <span>{{ selectedType ? t('dataquery.wizard.selected', { name: selectedType.name }) : t('dataquery.wizard.noneSelected') }}</span>
      </div>
      <!-- 测试结果固定占一行，不挤表单、不撑高弹窗 -->
      <div v-if="step === 1" class="conn-status">
        <span v-if="connTestOk" class="test-result ok">{{ connTestOk }}</span>
        <span v-else-if="connTestError" class="test-result error">{{ connTestError }}</span>
        <span v-else class="dq-hint">{{ t('dataquery.wizard.testConnHint') }}</span>
      </div>
      <div class="modal-foot">
        <button v-if="step === 1" type="button" class="dq-btn test-btn" :disabled="connTesting || saving" @click="testConnection">
          {{ connTesting ? t('dataquery.wizard.testingConn') : t('dataquery.test') }}
        </button>
        <button type="button" class="dq-btn" @click="$emit('close')">{{ t('dataquery.cancel') }}</button>
        <button v-if="step > 0" type="button" class="dq-btn" @click="step -= 1">{{ t('dataquery.wizard.prev') }}</button>
        <button v-if="step === 0" type="button" class="dq-btn primary" :disabled="!selectedType || !selectedType.supported" @click="goStep1">
          {{ t('dataquery.wizard.next') }}
        </button>
        <button v-else-if="step === 1" type="button" class="dq-btn primary" :disabled="saving" @click="goStep2">
          {{ t('dataquery.wizard.next') }}
        </button>
        <button v-else type="button" class="dq-btn primary" :disabled="saving || testing" @click="saveAndFinish">
          {{ saving ? t('dataquery.wizard.saving') : t('dataquery.save') }}
        </button>
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, reactive, computed, nextTick, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { electronService } from '@/services/electron'
import UserPassFields from './UserPassFields.vue'
import {
  CATEGORIES, getDbType, DIALECT_OPTIONS, filterDbTypes,
  buildJdbcUrl, applyDbType, inferDbType
} from '../datasourceCatalog.js'

const props = defineProps({
  datasource: { type: Object, default: null },
  drivers: { type: Array, default: () => [] }
})
const emit = defineEmits(['close', 'saved'])
const { t } = useI18n()

const isEdit = computed(() => !!props.datasource?.id)
const step = ref(0)
const category = ref(props.datasource ? '' : 'relational')
const query = ref('')
const viewMode = ref('grid')
const selectedType = ref(null)
const formError = ref('')
const saving = ref(false)
const testing = ref(false)
const connTesting = ref(false)
const connTestOk = ref('')
const connTestError = ref('')
const jars = ref([])
const jarBusy = ref(false)
const nameInput = ref(null)
const jdbcParts = reactive({ host: '', port: '', database: '' })

const stepLabels = computed(() => [
  t('dataquery.wizard.stepType'), t('dataquery.wizard.stepConn'), t('dataquery.wizard.stepSecurity')
])

const filtered = computed(() => filterDbTypes({ category: category.value, query: query.value }))

const form = reactive(emptyForm())
function emptyForm() {
  return {
    id: '', name: '', driverId: '', host: '', port: '', database: '', username: '', password: '', hasPassword: false,
    schemaWhitelist: '', enabled: true,
    approvalMode: 'always', ssl: false, allowSamples: false, maskContacts: true,
    sensitiveColumns: '', tableAllowlist: '', maxRows: 100, timeoutSeconds: 15,
    jdbcDriverClass: '', jdbcJarId: '', dialect: 'generic'
  }
}

function driverName(driverId) {
  return props.drivers.find(d => d.id === driverId)?.name || driverId
}

function splitList(text) {
  return String(text || '').split(/[,，\n]/).map(item => item.trim()).filter(Boolean)
}

function chooseType(item) {
  selectedType.value = item
}

function goStep1() {
  if (!selectedType.value) return
  const patch = applyDbType(selectedType.value, {
    host: form.host, port: form.port, database: form.database
  })
  form.driverId = patch.driverId
  if (patch.port !== undefined) form.port = patch.port
  if (patch.host) form.host = patch.host
  Object.assign(form, patch.options || {})
  // JDBC URL 三段输入：从预填 URL 反解，方便用户只改其中一段
  if (selectedType.value.jdbcUrlTemplate) {
    jdbcParts.host = ''
    jdbcParts.port = String(patch.port ?? '')
    jdbcParts.database = form.database || ''
  }
  formError.value = ''
  step.value = 1
  nextTick(() => nameInput.value?.focus())
}

function rebuildJdbcUrl() {
  if (!selectedType.value?.jdbcUrlTemplate) {
    // 通用入口：不自动覆盖，用户自己填
    return
  }
  form.host = buildJdbcUrl(selectedType.value, jdbcParts)
}

function goStep2() {
  if (!form.name.trim()) { formError.value = t('dataquery.wizard.nameRequired'); return }
  if (form.driverId === 'sqlite' && !form.database.trim()) {
    formError.value = t('dataquery.wizard.fileRequired'); return
  }
  if (form.driverId === 'jdbc' && !form.host.trim()) {
    formError.value = t('dataquery.wizard.urlRequired'); return
  }
  if (['mysql', 'postgres', 'mssql', 'clickhouse'].includes(form.driverId) && !form.host.trim()) {
    formError.value = t('dataquery.wizard.hostRequired'); return
  }
  formError.value = ''
  step.value = 2
}

async function chooseFile() {
  const file = await electronService.invoke('open-file-dialog', {
    filters: [{ name: 'SQLite', extensions: ['db', 'sqlite', 'sqlite3', 'db3'] }]
  })
  if (file) form.database = file
}

async function loadJars() {
  const res = await electronService.invoke('dataquery_list_jdbc_jars')
  if (res?.success) jars.value = res.jars || []
}

async function importJar() {
  jarBusy.value = true
  formError.value = ''
  try {
    const file = await electronService.invoke('dataquery_choose_jdbc_jar')
    if (!file) return
    const res = await electronService.invoke('dataquery_import_jdbc_jar', { file })
    if (!res?.success) { formError.value = res?.error || ''; return }
    await loadJars()
    form.jdbcJarId = res.jar?.id || form.jdbcJarId
  } finally {
    jarBusy.value = false
  }
}

async function deleteJar() {
  if (!form.jdbcJarId) return
  if (!window.confirm(t('dataquery.wizard.confirmDeleteJar'))) return
  const res = await electronService.invoke('dataquery_delete_jdbc_jar', { id: form.jdbcJarId })
  if (!res?.success) { formError.value = res?.error || ''; return }
  form.jdbcJarId = ''
  await loadJars()
}

/** 保存与“测试连接”共用同一份参数，保证测通的配置落库后行为一致 */
function buildPayload() {
  return {
    id: form.id || undefined,
    name: form.name.trim(),
    driverId: form.driverId,
    host: form.host.trim(),
    port: form.driverId === 'jdbc' || form.driverId === 'sqlite' || form.driverId === 'clickhouse'
      ? '' : (form.port === '' ? '' : Number(form.port)),
    database: form.database.trim(),
    username: form.username.trim(),
    password: form.password,
    schemaWhitelist: splitList(form.schemaWhitelist),
    enabled: form.enabled,
    options: {
      approvalMode: form.approvalMode,
      ssl: form.ssl,
      allowSamples: form.allowSamples,
      maskContacts: form.maskContacts,
      sensitiveColumns: splitList(form.sensitiveColumns),
      tableAllowlist: splitList(form.tableAllowlist),
      maxRows: Number(form.maxRows) || 100,
      queryTimeoutMs: (Number(form.timeoutSeconds) || 15) * 1000,
      jdbcDriverClass: form.jdbcDriverClass.trim(),
      jdbcJarId: form.jdbcJarId,
      dialect: form.driverId === 'jdbc' ? form.dialect : ''
    }
  }
}

async function testConnection() {
  connTestOk.value = ''
  connTestError.value = ''
  formError.value = ''
  // 与“下一步”相同的必填校验，避免测一个明显不完整的配置
  if (!form.name.trim()) { formError.value = t('dataquery.wizard.nameRequired'); return }
  if (form.driverId === 'sqlite' && !form.database.trim()) {
    formError.value = t('dataquery.wizard.fileRequired'); return
  }
  if (form.driverId === 'jdbc' && !form.host.trim()) {
    formError.value = t('dataquery.wizard.urlRequired'); return
  }
  if (['mysql', 'postgres', 'mssql', 'clickhouse'].includes(form.driverId) && !form.host.trim()) {
    formError.value = t('dataquery.wizard.hostRequired'); return
  }
  connTesting.value = true
  try {
    // JAR 可能在向导打开后才导入，测试前刷新一次列表
    await loadJars()
    // Java 桥是独立进程，classpath 里没有驱动：只有一个候选 JAR 时自动选中
    if (form.driverId === 'jdbc' && !form.jdbcJarId && jars.value.length === 1) {
      form.jdbcJarId = jars.value[0].id
    }
    const res = await electronService.invoke('dataquery_test_config', buildPayload())
    if (!res) { connTestError.value = t('dataquery.wizard.testUnavailable'); return }
    if (!res.success) { connTestError.value = res.error || t('dataquery.wizard.testFailed'); return }
    const result = res.result
    if (result?.ok) {
      connTestOk.value = t(result.driverVerified ? 'dataquery.testOk' : 'dataquery.testOkExperimental', { ms: result.elapsedMs })
    } else {
      connTestError.value = result?.error || t('dataquery.wizard.testFailed')
    }
  } finally {
    connTesting.value = false
  }
}

async function saveAndFinish() {
  formError.value = ''
  saving.value = true
  try {
    const res = await electronService.invoke('dataquery_save', buildPayload())
    if (!res?.success) { formError.value = res?.error || ''; return }
    emit('saved')
    emit('close')
  } finally {
    saving.value = false
  }
}

function initFromDatasource() {
  const source = props.datasource || {}
  const options = source.options || {}
  // 新增：停在关系型数据库分类，不预选任何卡片；编辑：按已有连接反推类型
  const type = isEdit.value ? inferDbType(source) : null
  category.value = isEdit.value ? (type ? type.category : '') : 'relational'
  selectedType.value = type
  Object.assign(form, emptyForm(), {
    id: source.id || '', name: source.name || '',
    driverId: source.driverId || '', host: source.host || '',
    port: source.port ?? '', database: source.database || '',
    username: source.username || '', hasPassword: !!source.hasPassword,
    schemaWhitelist: (source.schemaWhitelist || []).join(', '),
    enabled: source.enabled !== false,
    approvalMode: options.approvalMode === 'auto' ? 'auto' : 'always',
    ssl: options.ssl === true,
    allowSamples: options.allowSamples === true,
    maskContacts: options.maskContacts !== false,
    sensitiveColumns: (options.sensitiveColumns || []).join(', '),
    tableAllowlist: (options.tableAllowlist || []).join(', '),
    maxRows: options.maxRows || 100,
    timeoutSeconds: Math.round((options.queryTimeoutMs || 15000) / 1000),
    jdbcDriverClass: options.jdbcDriverClass || '',
    jdbcJarId: options.jdbcJarId || '',
    dialect: options.dialect || type?.dialect || 'generic'
  })
  if (source.driverId === 'jdbc') {
    jdbcParts.host = ''
    jdbcParts.port = ''
    jdbcParts.database = source.database || ''
  }
  step.value = isEdit.value ? 1 : 0
}

// 参数变更后旧结果不再可信，清空提示
watch(form, () => { connTestOk.value = ''; connTestError.value = '' }, { deep: true })

initFromDatasource()
loadJars()
</script>

<style scoped>
.wizard { width: min(880px, 100%); max-height: 92vh; display: flex; flex-direction: column; background: var(--bg-secondary); border: 1px solid var(--border-color); border-radius: 14px; overflow: hidden; }
.modal-head { display: flex; align-items: center; justify-content: space-between; padding: 16px 20px; border-bottom: 1px solid var(--border-color); }
.panel-title { font-size: 15px; font-weight: 500; color: var(--text-primary); margin: 0; }
.icon-btn { border: 0; background: transparent; color: var(--text-tertiary); font-size: 20px; cursor: pointer; line-height: 1; }
.steps { display: flex; gap: 8px; padding: 12px 20px; border-bottom: 1px solid var(--border-color); }
.step { display: flex; align-items: center; gap: 6px; font-size: 12px; color: var(--text-tertiary); }
.step.active { color: var(--accent-color, #2563eb); font-weight: 500; }
.step.done { color: #16a34a; }
.step-no { width: 18px; height: 18px; border-radius: 50%; border: 1px solid currentColor; display: inline-flex; align-items: center; justify-content: center; font-size: 11px; }
.modal-body { padding: 18px 20px; overflow-y: auto; }
.wizard-body { min-height: 380px; }
.modal-foot { display: flex; gap: 8px; justify-content: flex-end; padding: 14px 20px; border-top: 1px solid var(--border-color); }

.wizard { width: min(980px, 100%); }
.picker { display: flex; gap: 16px; min-height: 460px; }
.picker-cats { width: 148px; flex: none; display: flex; flex-direction: column; gap: 2px; border-right: 1px solid var(--border-color); padding-right: 12px; overflow-y: auto; }
.cat-btn { text-align: left; border: 0; background: transparent; color: var(--text-secondary); font-size: 12px; padding: 9px 10px; border-radius: 6px; cursor: pointer; white-space: nowrap; }
.cat-btn:hover { background: var(--bg-hover); }
.cat-btn.active { background: var(--bg-hover); color: var(--accent-color, #2563eb); font-weight: 500; }
.picker-main { flex: 1; min-width: 0; display: flex; flex-direction: column; }
.picker-toolbar { display: flex; align-items: center; gap: 10px; margin-bottom: 14px; }
.view-toggle { display: flex; border: 1px solid var(--border-color); border-radius: 6px; overflow: hidden; flex: none; }
.view-btn { border: 0; background: var(--bg-primary); color: var(--text-tertiary); font-size: 15px; width: 30px; height: 30px; cursor: pointer; line-height: 1; }
.view-btn.active { background: var(--bg-hover); color: var(--accent-color, #2563eb); }
.picker-search { flex: 1; }
.jdbc-entry { display: flex; align-items: center; gap: 6px; border: 1px solid var(--border-color); background: var(--bg-primary); border-radius: 6px; padding: 5px 10px; font-size: 12px; color: var(--text-secondary); cursor: pointer; white-space: nowrap; }
.jdbc-entry:hover { border-color: var(--accent-color, #2563eb); }
.jdbc-entry img { width: 20px; height: 20px; object-fit: contain; }
.type-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(104px, 1fr)); gap: 8px; overflow-y: auto; max-height: 430px; padding-right: 4px; align-content: start; }
.type-grid.list { grid-template-columns: repeat(auto-fill, minmax(190px, 1fr)); }
.type-card { display: flex; flex-direction: column; align-items: center; gap: 6px; padding: 12px 6px 8px; border: 1px solid var(--border-color); border-radius: 10px; background: var(--bg-primary); cursor: pointer; text-align: center; min-height: 100px; }
.type-card:hover { border-color: var(--accent-color, #2563eb); }
.type-card.active { border-color: var(--accent-color, #2563eb); box-shadow: 0 0 0 2px rgba(37,99,235,.15); background: var(--bg-hover); }
.type-card.unsupported { opacity: .6; }
.type-logo { width: 36px; height: 36px; display: inline-flex; align-items: center; justify-content: center; }
.type-logo img { max-width: 100%; max-height: 100%; object-fit: contain; }
.type-logo.small { width: 30px; height: 30px; }
.logo-fallback { font-size: 11px; font-weight: 600; color: var(--text-secondary); }
.type-name { font-size: 12px; color: var(--text-primary); line-height: 1.3; word-break: break-word; }
.type-unsupported { font-size: 10px; color: var(--text-tertiary); }
.type-grid.list .type-card { flex-direction: row; justify-content: flex-start; text-align: left; min-height: 58px; padding: 10px 12px; }
.type-grid.list .type-logo { width: 32px; height: 32px; flex: none; }
.chosen-type { display: flex; align-items: center; gap: 10px; }
.chosen-type strong { font-size: 13px; color: var(--text-primary); }
.link-btn { border: 0; background: transparent; color: var(--accent-color, #2563eb); font-size: 12px; cursor: pointer; padding: 0; }
.picker-status { display: flex; justify-content: flex-start; padding: 8px 20px; font-size: 12px; color: var(--text-secondary); background: var(--bg-primary); border-top: 1px solid var(--border-color); }

.form-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; }
.form-row { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
.span-2 { grid-column: 1 / -1; }
.inline-row { display: flex; gap: 8px; align-items: center; }
.inline-row .dq-input, .inline-row .dq-select { flex: 1; }
.mono { font-family: ui-monospace, Consolas, monospace; }
.jar-row .dq-hint { font-size: 11px; }
.option-box { padding: 12px 14px; border: 1px solid var(--border-color); border-radius: 8px; background: var(--bg-primary); }
.option-title { font-size: 12px; color: var(--text-secondary); margin-bottom: 12px; font-weight: 500; }
.test-btn { margin-right: auto; }
.conn-status { display: flex; align-items: center; min-height: 34px; padding: 6px 20px; border-top: 1px solid var(--border-color); background: var(--bg-primary); overflow: hidden; }
.test-result { font-size: 12px; line-height: 1.4; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.test-result.ok { color: #16a34a; }
.test-result.error { color: #dc2626; }
/* 子组件里的 dq-* 控件使用 DataQueryView 的 :deep 样式，这里确保输入框铺满所在列 */
.form-row > .dq-input, .form-row > .dq-select { width: 100%; }
</style>
