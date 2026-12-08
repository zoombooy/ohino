import { defineStore } from 'pinia'
import { ref, computed } from 'vue'
import { electronService } from '@/services/electron'
import { httpHealth, httpLogin, httpBootstrap, httpLogout } from '@/services/auth-http'

/**
 * 认证调用统一入口：优先走主进程 IPC（token 不进渲染层）；
 * 当 IPC 不可用（浏览器预览 / 主进程未升级）时回退到 HTTP API。
 */
async function invokeAuth(command, payload, fallback) {
  const r = await electronService.invoke(command, ...(payload === undefined ? [] : [payload]))
  return r || fallback()
}

/**
 * 认证状态（渲染层）
 * 注意：这里只保存「展示用」的用户信息与能力 key，不含任何 token。
 * token 只存在于主进程的加密 vault 中，渲染进程无法读取。
 */
export const useAuthStore = defineStore('auth', () => {
  const enabled = ref(true)
  const authenticated = ref(false)
  const initialized = ref(false)
  const localMode = ref(false)
  const serverUnavailable = ref(false)
  const user = ref(null)
  const tenant = ref(null)
  const org = ref(null)
  const abilities = ref([])
  const loading = ref(false)
  const error = ref('')

  const can = computed(() => (key) => {
    if (!enabled.value) return true
    if (!authenticated.value) return false
    return abilities.value.includes(key)
  })

  function applyState(state) {
    enabled.value = state.enabled !== false
    authenticated.value = !!state.authenticated
    initialized.value = !!state.initialized
    localMode.value = !!state.localMode
    serverUnavailable.value = !!state.serverUnavailable
    user.value = state.user || null
    tenant.value = state.tenant || null
    org.value = state.org || null
    abilities.value = state.abilities || []
  }

  async function init() {
    const r = await invokeAuth('auth-status', undefined, async () => {
      try {
        const health = await httpHealth()
        return { enabled: true, authenticated: false, initialized: !!health.initialized }
      } catch {
        return { enabled: true, authenticated: false, serverUnavailable: true }
      }
    })
    if (r) applyState(r)
    return r
  }

  async function login(payload) {
    loading.value = true
    error.value = ''
    try {
      const r = await invokeAuth('auth-login', payload, () => httpLogin(payload))
      applyState(r)
      return r
    } catch (e) {
      error.value = e?.message || '登录失败'
      throw e
    } finally {
      loading.value = false
    }
  }

  async function bootstrap(payload) {
    loading.value = true
    error.value = ''
    try {
      const r = await invokeAuth('auth-bootstrap', payload, () => httpBootstrap(payload))
      applyState(r)
      return r
    } catch (e) {
      error.value = e?.message || '初始化失败'
      throw e
    } finally {
      loading.value = false
    }
  }

  async function logout() {
    await invokeAuth('auth-logout', undefined, () => httpLogout())
    applyState({ enabled: enabled.value, authenticated: false })
  }

  return {
    enabled, authenticated, initialized, localMode, serverUnavailable,
    user, tenant, org, abilities, loading, error, can,
    init, login, bootstrap, logout, applyState
  }
})
