<template>
  <div class="auth-shell">
    <LoginScene />

    <main class="auth-content">
      <header class="auth-brand">
        <h1 class="brand-title" aria-label="o-hino">
          <img :src="wordmarkLight" alt="o-hino" class="brand-wordmark brand-wordmark--light" draggable="false" />
          <img :src="wordmarkDark" alt="o-hino" class="brand-wordmark brand-wordmark--dark" draggable="false" />
        </h1>
        <p class="brand-tagline">{{ t('auth.brand.tagline') }}</p>
      </header>

      <section class="auth-card" :class="{ 'auth-card--setup': mode === 'setup' }">
        <div class="segmented" role="tablist" :aria-label="t('auth.login.title')">
          <button
            type="button"
            class="segment"
            :class="{ 'segment--active': mode === 'login' }"
            role="tab"
            :aria-selected="mode === 'login'"
            @click="mode = 'login'"
          >
            {{ t('auth.login.tabLogin') }}
          </button>
          <button
            type="button"
            class="segment"
            :class="{ 'segment--active': mode === 'setup' }"
            role="tab"
            :aria-selected="mode === 'setup'"
            :disabled="!canSetup"
            :title="canSetup ? '' : t('auth.login.tabSetupHint')"
            @click="mode = 'setup'"
          >
            {{ t('auth.login.tabSetup') }}
          </button>
        </div>

        <template v-if="mode === 'login'">
          <div v-if="status.serverUnavailable" class="notice notice--warn">
            {{ t('auth.status.serverUnavailable') }}
            <button class="notice-action" @click="refreshStatus">{{ t('auth.status.retry') }}</button>
          </div>
          <div v-if="error" class="notice notice--error">{{ error }}</div>

          <form class="auth-form" @submit.prevent="submitLogin">
            <label class="field">
              <span class="sr-only">{{ t('auth.login.tenant') }}</span>
              <input v-model="form.tenantSlug" class="field-input" autocomplete="organization"
                :placeholder="t('auth.login.tenantPlaceholder')" required />
            </label>
            <label class="field">
              <span class="sr-only">{{ t('auth.login.username') }}</span>
              <input v-model="form.username" class="field-input" autocomplete="username"
                :placeholder="t('auth.login.usernamePlaceholder')" required />
            </label>
            <label class="field">
              <span class="sr-only">{{ t('auth.login.password') }}</span>
              <input v-model="form.password" class="field-input" type="password" autocomplete="current-password"
                :placeholder="t('auth.login.passwordPlaceholder')" required />
            </label>
            <button class="primary-btn" type="submit" :disabled="authStore.loading">
              {{ authStore.loading ? t('auth.login.submitting') : t('auth.login.submit') }}
            </button>
          </form>
        </template>

        <template v-else>
          <div v-if="error" class="notice notice--error">{{ error }}</div>

          <form class="auth-form" @submit.prevent="submitSetup">
            <label class="field">
              <span class="sr-only">{{ t('auth.setup.tenantSlug') }}</span>
              <input v-model="setup.tenantSlug" class="field-input" required
                :placeholder="t('auth.setup.tenantSlugPlaceholder')" />
            </label>
            <label class="field">
              <span class="sr-only">{{ t('auth.setup.tenantName') }}</span>
              <input v-model="setup.tenantName" class="field-input" required
                :placeholder="t('auth.setup.tenantNamePlaceholder')" />
            </label>
            <label class="field">
              <span class="sr-only">{{ t('auth.setup.username') }}</span>
              <input v-model="setup.username" class="field-input" autocomplete="username" required
                :placeholder="t('auth.setup.username')" />
            </label>
            <label class="field">
              <span class="sr-only">{{ t('auth.setup.displayName') }}</span>
              <input v-model="setup.displayName" class="field-input"
                :placeholder="t('auth.setup.displayName')" />
            </label>
            <label class="field">
              <span class="sr-only">{{ t('auth.setup.password') }}</span>
              <input v-model="setup.password" class="field-input" type="password" autocomplete="new-password" required
                :placeholder="t('auth.setup.password')" />
              <span class="field-hint">{{ t('auth.setup.passwordHint') }}</span>
            </label>
            <label class="field">
              <span class="sr-only">{{ t('auth.setup.confirmPassword') }}</span>
              <input v-model="setup.confirmPassword" class="field-input" type="password"
                autocomplete="new-password" required :placeholder="t('auth.setup.confirmPassword')" />
            </label>
            <div v-if="passwordMismatch" class="notice notice--error">{{ t('auth.setup.passwordMismatch') }}</div>
            <button class="primary-btn" type="submit" :disabled="authStore.loading || passwordMismatch">
              {{ authStore.loading ? t('auth.setup.submitting') : t('auth.setup.submit') }}
            </button>
            <button class="text-btn" type="button" @click="mode = 'login'">← {{ t('auth.login.tabLogin') }}</button>
          </form>
        </template>
      </section>

      <footer class="auth-footer">{{ t('auth.login.footer') }}</footer>
    </main>
  </div>
</template>

<script setup>
import { computed, onMounted, reactive, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import { useAuthStore } from '@/store'
import LoginScene from './LoginScene.vue'

const { t } = useI18n()
const router = useRouter()
const authStore = useAuthStore()
const wordmarkLight = new URL('@/assets/images/HPTEXT-b.svg', import.meta.url).href
const wordmarkDark = new URL('@/assets/images/HPTEXT-w.svg', import.meta.url).href

const mode = ref('login')
const form = reactive({ tenantSlug: '', username: '', password: '' })
const setup = reactive({
  tenantSlug: '', tenantName: '', username: '', displayName: '', password: '', confirmPassword: ''
})
const error = ref('')
const status = computed(() => ({
  initialized: authStore.initialized,
  serverUnavailable: authStore.serverUnavailable
}))
const canSetup = computed(() => authStore.initialized === false)
const passwordMismatch = computed(() =>
  !!setup.confirmPassword && setup.password !== setup.confirmPassword
)

onMounted(async () => {
  await authStore.init()
  if (authStore.authenticated) router.replace('/home')
  else if (canSetup.value) mode.value = 'setup'
})

async function refreshStatus() {
  await authStore.init()
}

async function submitLogin() {
  error.value = ''
  try {
    await authStore.login({ ...form })
    router.replace('/home')
  } catch (e) {
    error.value = e?.message || t('auth.login.error')
  }
}

async function submitSetup() {
  if (passwordMismatch.value) return
  error.value = ''
  try {
    await authStore.bootstrap({
      tenantSlug: setup.tenantSlug,
      tenantName: setup.tenantName,
      username: setup.username,
      displayName: setup.displayName,
      password: setup.password
    })
    router.replace('/home')
  } catch (e) {
    error.value = e?.message || t('auth.setup.title')
  }
}
</script>

<style scoped>
.auth-shell {
  --auth-primary: #0f766e;
  --auth-primary-hover: #0b5f59;
  --auth-primary-text: #ffffff;
  --auth-card-bg: rgba(255, 255, 255, 0.9);
  --auth-card-border: rgba(23, 28, 39, 0.07);
  --auth-track: rgba(23, 28, 39, 0.055);
  --auth-input-border: rgba(23, 28, 39, 0.12);

  position: relative;
  min-height: 100vh;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  padding: 40px 20px;
  background: #fbfaf8;
}

:global([data-theme='dark']) .auth-shell {
  --auth-primary: #2dd4bf;
  --auth-primary-hover: #5eead4;
  --auth-primary-text: #10201e;
  --auth-card-bg: rgba(30, 30, 33, 0.92);
  --auth-card-border: rgba(255, 255, 255, 0.08);
  --auth-track: rgba(255, 255, 255, 0.06);
  --auth-input-border: rgba(255, 255, 255, 0.14);

  background: #161618;
}

.auth-content {
  position: relative;
  z-index: 1;
  width: 100%;
  max-width: 320px;
  display: flex;
  flex-direction: column;
  align-items: center;
}

.auth-brand {
  text-align: center;
  margin-bottom: 28px;
  user-select: none;
}
.brand-title {
  margin: 0;
  line-height: 0;
}
.brand-wordmark {
  display: block;
  width: 210px;
  height: auto;
  object-fit: contain;
  user-select: none;
  -webkit-user-drag: none;
}
.brand-wordmark--dark { display: none; }
:global([data-theme='dark']) .brand-wordmark--light { display: none; }
:global([data-theme='dark']) .brand-wordmark--dark { display: block; }
.brand-tagline {
  margin: 9px 0 0;
  font-size: 11px;
  line-height: 1.5;
  letter-spacing: 0.01em;
  color: var(--text-secondary);
}

.auth-card {
  width: 100%;
  padding: 18px;
  border: 1px solid var(--auth-card-border);
  border-radius: 12px;
  background: var(--auth-card-bg);
  box-shadow: 0 14px 44px rgba(23, 28, 39, 0.08);
  backdrop-filter: blur(16px) saturate(0.35);
  -webkit-backdrop-filter: blur(16px) saturate(0.35);
}
.auth-card--setup {
  max-width: 360px;
}

.segmented {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 2px;
  padding: 3px;
  margin-bottom: 16px;
  border-radius: 8px;
  background: var(--auth-track);
}
.segment {
  height: 28px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--text-secondary);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  transition: background var(--dur-fast) var(--ease-standard), color var(--dur-fast) var(--ease-standard);
}
.segment:hover:not(:disabled):not(.segment--active) {
  color: var(--text-primary);
}
.segment--active {
  background: var(--bg-surface);
  color: var(--text-primary);
  box-shadow: var(--shadow-xs);
}
.segment:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.auth-form {
  display: flex;
  flex-direction: column;
  gap: 9px;
}
.field {
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}
.field-input {
  width: 100%;
  height: 34px;
  padding: 0 11px;
  border: 1px solid var(--auth-input-border);
  border-radius: 8px;
  outline: none;
  background: var(--bg-surface);
  color: var(--text-primary);
  font-size: 12px;
  transition: border-color var(--dur-fast) var(--ease-standard), box-shadow var(--dur-fast) var(--ease-standard);
}
.field-input::placeholder {
  color: var(--text-tertiary);
}
.field-input:focus {
  border-color: var(--auth-primary);
  box-shadow: 0 0 0 2px rgba(15, 118, 110, 0.16);
}
.field-hint {
  font-size: 10.5px;
  line-height: 1.4;
  color: var(--text-tertiary);
}

.primary-btn {
  height: 34px;
  margin-top: 3px;
  border: 0;
  border-radius: 8px;
  background: var(--auth-primary);
  color: var(--auth-primary-text);
  font-size: 12px;
  font-weight: 600;
  letter-spacing: 0.02em;
  cursor: pointer;
  transition: background var(--dur-fast) var(--ease-standard), opacity var(--dur-fast) var(--ease-standard);
}
.primary-btn:hover:not(:disabled) {
  background: var(--auth-primary-hover);
}
.primary-btn:disabled {
  opacity: 0.6;
  cursor: default;
}

.text-btn {
  align-self: center;
  margin-top: 1px;
  padding: 2px 0;
  border: 0;
  background: none;
  color: var(--text-tertiary);
  font-size: 11px;
  cursor: pointer;
}
.text-btn:hover {
  color: var(--text-secondary);
}

.notice {
  padding: 8px 10px;
  margin-bottom: 12px;
  border-radius: 7px;
  font-size: 11px;
  line-height: 1.5;
}
.notice--warn {
  background: var(--state-warning-soft);
  color: var(--state-warning);
}
.notice--error {
  background: var(--state-danger-soft);
  color: var(--state-danger);
}
.notice-action {
  display: inline-block;
  margin-left: 6px;
  border: 0;
  background: none;
  color: inherit;
  font-size: inherit;
  text-decoration: underline;
  cursor: pointer;
}

.auth-footer {
  margin-top: 18px;
  color: var(--text-tertiary);
  font-size: 10px;
  line-height: 1.5;
  text-align: center;
  user-select: none;
}

@media (max-width: 480px) {
  .auth-shell {
    padding: 28px 16px;
  }
  .auth-content {
    max-width: 100%;
  }
  .brand-wordmark {
    width: 176px;
  }
  .auth-card {
    padding: 16px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .segment,
  .field-input,
  .primary-btn {
    transition: none;
  }
}
</style>
