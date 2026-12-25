<template>
  <div class="home-shell">
    <header class="home-header">
      <div class="home-brand">
        <img :src="logoImage" alt="o-hino" class="brand-mark" draggable="false" />
        <img :src="wordmarkLight" alt="o-hino" class="brand-wordmark brand-wordmark--light" draggable="false" />
        <img :src="wordmarkDark" alt="o-hino" class="brand-wordmark brand-wordmark--dark" draggable="false" />
      </div>
      <button class="signout-btn" @click="signOut">{{ t('auth.home.logout') }}</button>
    </header>

    <main class="home-main">
      <div class="greeting">
        <h1>{{ t('auth.home.greeting') }}<span v-if="displayName">，{{ displayName }}</span></h1>
        <p>{{ t('auth.home.subtitle') }}</p>
      </div>

      <section class="identity-row">
        <div class="identity-item">
          <span class="identity-label">{{ t('auth.home.currentUser') }}</span>
          <span class="identity-value">{{ displayName || '—' }}</span>
        </div>
        <div class="identity-item">
          <span class="identity-label">{{ t('auth.home.organization') }}</span>
          <span class="identity-value">{{ organizationName || '—' }}</span>
        </div>
        <div class="identity-item">
          <span class="identity-label">{{ t('auth.home.permissions') }}</span>
          <span class="identity-value">{{ authStore.abilities.length }}</span>
        </div>
      </section>

      <section class="workspace-section">
        <button
          v-for="item in workspaces"
          :key="item.path"
          class="workspace-row"
          :disabled="!item.allowed"
          @click="openWorkspace(item.path)"
        >
          <span class="workspace-title">{{ t(`auth.home.modules.${item.key}.title`) }}</span>
          <span class="workspace-desc">{{ t(`auth.home.modules.${item.key}.desc`) }}</span>
          <span class="workspace-arrow" aria-hidden="true">→</span>
        </button>
      </section>

      <div v-if="authStore.localMode" class="mode-note">{{ t('auth.status.localMode') }}</div>
    </main>
  </div>
</template>

<script setup>
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import { useAuthStore } from '@/store'

const { t } = useI18n()
const router = useRouter()
const authStore = useAuthStore()
const logoImage = `${import.meta.env.BASE_URL}images/avatar.svg`
const wordmarkLight = new URL('@/assets/images/HPTEXT-b.svg', import.meta.url).href
const wordmarkDark = new URL('@/assets/images/HPTEXT-w.svg', import.meta.url).href

const displayName = computed(() => authStore.user?.displayName || authStore.user?.username || '')
const organizationName = computed(() => authStore.tenant?.name || authStore.org?.name || '')

const workspaces = computed(() => [
  { key: 'chat', path: '/ohino', capability: 'chat:use' },
  { key: 'knowledge', path: '/knowledge', capability: 'knowledge:read' },
  { key: 'note', path: '/note', capability: 'note:read' },
  { key: 'workbench', path: '/workbench', capability: 'workbench:read' },
  { key: 'dataquery', path: '/dataquery', capability: 'dataquery:read' }
].map(item => ({ ...item, allowed: authStore.can(item.capability) })))

function openWorkspace(path) { router.push(path) }

async function signOut() {
  await authStore.logout()
  router.replace('/login')
}
</script>

<style scoped>
.home-shell { min-height: 100vh; background: var(--bg-primary); color: var(--text-primary); }

.home-header {
  height: 56px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 32px;
  border-bottom: 1px solid var(--border-color);
}
.home-brand { display: flex; align-items: center; gap: 9px; }
.brand-mark { width: 26px; height: 26px; object-fit: contain; }
.brand-wordmark {
  display: block;
  width: 84px;
  height: auto;
  object-fit: contain;
  user-select: none;
  -webkit-user-drag: none;
}
.brand-wordmark--dark { display: none; }
:global([data-theme='dark']) .brand-wordmark--light { display: none; }
:global([data-theme='dark']) .brand-wordmark--dark { display: block; }
.signout-btn {
  border: none; background: none; cursor: pointer;
  color: var(--text-tertiary); font-size: var(--fs-sm);
}
.signout-btn:hover { color: var(--text-primary); }

.home-main { max-width: 880px; margin: 0 auto; padding: 64px 32px 80px; }

.greeting { margin-bottom: 36px; }
.greeting h1 { margin: 0 0 6px; font-size: 26px; font-weight: var(--fw-semibold); letter-spacing: .01em; }
.greeting p { margin: 0; font-size: var(--fs-base); color: var(--text-tertiary); }

.identity-row {
  display: flex;
  flex-wrap: wrap;
  gap: 40px;
  padding-bottom: 24px;
  border-bottom: 1px solid var(--border-color);
  margin-bottom: 24px;
}
.identity-item { display: flex; flex-direction: column; gap: 4px; }
.identity-label { font-size: var(--fs-2xs); color: var(--text-tertiary); letter-spacing: .04em; }
.identity-value { font-size: var(--fs-base); color: var(--text-primary); }

.workspace-section { display: flex; flex-direction: column; }
.workspace-row {
  display: grid;
  grid-template-columns: 180px 1fr 24px;
  align-items: center;
  gap: 16px;
  padding: 16px 4px;
  border: none;
  border-bottom: 1px solid var(--border-color);
  background: none;
  text-align: left;
  cursor: pointer;
  transition: background var(--dur-fast) var(--ease-standard);
}
.workspace-row:hover:not(:disabled) { background: var(--bg-hover); }
.workspace-row:disabled { opacity: .45; cursor: default; }
.workspace-title { font-size: var(--fs-md); font-weight: var(--fw-medium); color: var(--text-primary); }
.workspace-desc { font-size: var(--fs-sm); color: var(--text-tertiary); }
.workspace-arrow { font-size: var(--fs-md); color: var(--text-tertiary); text-align: right; }

.mode-note { margin-top: 24px; font-size: var(--fs-xs); color: var(--text-tertiary); }

@media (prefers-reduced-motion: reduce) {
  * { transition: none !important; }
}
</style>
