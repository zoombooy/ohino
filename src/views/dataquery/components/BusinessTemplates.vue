<template>
  <div>
    <section class="dq-panel">
      <div class="dq-panel-head">
        <div>
          <h2 class="dq-panel-title">{{ t('dataquery.templates.title') }}</h2>
          <p class="dq-desc">{{ t('dataquery.templates.desc') }}</p>
        </div>
        <span class="dq-badge">{{ templates.length }}</span>
      </div>

      <div class="template-grid">
        <article v-for="item in templates" :key="item.id" class="template-card">
          <div class="template-head">
            <span class="dq-badge">{{ item.id }}</span>
            <h3 class="template-title">{{ item.title }}</h3>
          </div>
          <p class="template-question">{{ item.question }}</p>
          <div class="template-tags">
            <span v-for="tag in item.focus" :key="tag" class="dq-badge muted">{{ tag }}</span>
          </div>
          <div class="template-actions">
            <button type="button" class="dq-btn primary small" @click="ask(item)">
              {{ t('dataquery.templates.ask') }}
            </button>
            <button type="button" class="dq-btn small" @click="copy(item)">
              {{ copiedId === item.id ? t('dataquery.templates.copied') : t('dataquery.templates.copy') }}
            </button>
          </div>
        </article>
      </div>
      <p v-if="error" class="dq-error">{{ error }}</p>
    </section>
  </div>
</template>

<script setup>
import { ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { useTabStore } from '@/store/modules/tabs'
import { useOhinoStore } from '@/store/modules/ohino'
import { getOhinoTabId, ohinoChatLocation, NEW_SESSION_ID } from '@/utils/ohinoNavigation'
import { BUSINESS_TEMPLATES } from '../businessTemplates'

const { t } = useI18n()
const route = useRoute()
const router = useRouter()
const tabStore = useTabStore()
const ohinoStore = useOhinoStore()
const templates = BUSINESS_TEMPLATES
const copiedId = ref('')
const error = ref('')

/**
 * 点击模板：复用首页输入框的 pendingLaunch 机制——把问题排入当前对话 tab 的待发送队列，
 * 再切到新会话的对话页，由对话页挂载后自动发送。用户无需再点一次发送。
 */
function ask(item) {
  error.value = ''
  const tabId = getOhinoTabId(route, tabStore)
  ohinoStore.setPendingLaunch(tabId, {
    userMessage: item.question,
    text: item.question,
    mode: 'agent'
  })
  router.push(ohinoChatLocation(route, { sessionId: NEW_SESSION_ID }, tabStore))
}

async function copy(item) {
  error.value = ''
  try {
    await navigator.clipboard.writeText(item.question)
    copiedId.value = item.id
    setTimeout(() => { if (copiedId.value === item.id) copiedId.value = '' }, 1600)
  } catch {
    error.value = t('dataquery.templates.copyFailed')
  }
}
</script>

<style scoped>
.template-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(320px, 1fr));
  gap: 12px;
}
.template-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
  border: 1px solid var(--border-color);
  border-radius: 10px;
  padding: 12px 14px;
  background: var(--bg-primary);
}
.template-head {
  display: flex;
  align-items: center;
  gap: 8px;
}
.template-title {
  font-size: 14px;
  font-weight: 600;
  margin: 0;
  color: var(--text-primary);
}
.template-question {
  font-size: 12px;
  line-height: 1.6;
  color: var(--text-secondary);
  margin: 0;
  display: -webkit-box;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.template-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.template-actions {
  display: flex;
  gap: 8px;
  margin-top: auto;
}
</style>
