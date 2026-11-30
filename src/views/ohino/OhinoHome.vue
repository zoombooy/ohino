<template>
  <div class="ohino-home">
    <div class="ohino-content">
      <div class="logo-section">
        <div class="logo-main">
          <img :src="logoImage" alt="o-hino" class="logo-image" draggable="false" />
          <img :src="oHinoTextImage" alt="o-hino" class="o-hino-text-image" draggable="false" />
        </div>
        <p class="logo-subtitle">{{ t('ohino.greeting') }}</p>
      </div>

      <div class="input-section">
        <OhinoComposer
          :model-binding="composerBinding"
          variant="home"
          @send="handleSend"
        />
      </div>
    </div>
  </div>
</template>

<script setup>
import { computed, inject, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRoute, useRouter } from 'vue-router';
import { useAppStore, useOhinoStore, useTabStore } from '@/store';
import { NEW_SESSION_ID, ohinoChatLocation, getOhinoTabId } from '@/utils/ohinoNavigation';
import OhinoComposer from '@/views/ohino/components/OhinoComposer.vue';
import { loadModelConfig } from '@/views/ohino/composables/useModelCatalog';

// OhinoLayout 会注入本 Tab 自己的路由，避免多 Tab 场景下误读其它 Tab 的全局路由
const injectedRoute = inject('ohinoRoute', null);
const injectedNavigate = inject('ohinoNavigate', null);
const route = injectedRoute || useRoute();
const router = useRouter();
const navigate = injectedNavigate || ((location) => router.push(location));
const { t } = useI18n();
const appStore = useAppStore();
const ohinoStore = useOhinoStore();
const tabStore = useTabStore();
const inputText = ref('');
// 输入文本通过稳定对象交给输入框组件承载，页面模板不读取其值
const composerBinding = { ref: inputText };

const isDark = computed(() => appStore.theme === 'dark');
const logoImage = `${import.meta.env.BASE_URL}images/avatar.svg`;
const oHinoTextImage = computed(() => (
  isDark.value
    ? new URL('@/assets/images/HPTEXT-w.png', import.meta.url).href
    : new URL('@/assets/images/HPTEXT-b.png', import.meta.url).href
));

function handleSend(payload) {
  if (!loadModelConfig(payload.modelId)) {
    window.alert(t('ohino.modelRequired'));
    router.push('/settings/model');
    return;
  }
  const tabId = getOhinoTabId(route, tabStore);
  ohinoStore.setPendingLaunch(tabId, payload);
  inputText.value = '';
  navigate(ohinoChatLocation(route, { sessionId: NEW_SESSION_ID }, tabStore));
}
</script>

<style scoped>
.ohino-home {
  display: flex;
  justify-content: center;
  align-items: center;
  height: 100%;
  width: 100%;
  padding: 40px 20px;
  background-color: var(--bg-primary);
  overflow: hidden;
}

.ohino-content {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 40px;
  max-width: 800px;
  width: 100%;
}

.logo-section {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
}

.logo-main {
  display: flex;
  align-items: center;
  gap: 8px;
}

.logo-image {
  height: 100px;
  width: auto;
  object-fit: contain;
  user-select: none;
  -webkit-user-drag: none;
}

.o-hino-text-image {
  width: min(360px, 88vw);
  height: auto;
  object-fit: contain;
  user-select: none;
  -webkit-user-drag: none;
}

.logo-subtitle {
  font-size: 20px;
  font-weight: 400;
  color: var(--text-primary);
  letter-spacing: 3px;
  margin: 0;
}

.input-section {
  width: 100%;
}
</style>
