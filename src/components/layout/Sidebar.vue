<template>
  <aside :class="['sidebar', { hidden: !appStore.sidebarVisible }]">
    <div class="sidebar-inner">
      <nav class="sidebar-menu">
        <router-link
          v-for="item in visibleSidebarMenuConfig"
          :key="item.key"
          v-slot="{ isActive }"
          :to="item.path"
          class="menu-item"
          active-class="active"
          @mouseenter="showTooltip($event, t(item.i18nKey))"
          @mouseleave="hideTooltip"
        >
          <ColorMenuIcon v-if="isActive" :name="item.key" :size="22" />
          <component :is="item.iconComponent" v-else :size="22" :stroke-width="1.6" />
        </router-link>
      </nav>

      <div class="sidebar-bottom">
        <router-link
          v-for="item in visibleSidebarBottomMenuConfig"
          :key="item.key"
          v-slot="{ isActive }"
          :to="item.path"
          class="menu-item"
          active-class="active"
          @mouseenter="showTooltip($event, t(item.i18nKey))"
          @mouseleave="hideTooltip"
        >
          <ColorMenuIcon v-if="isActive" :name="item.key" :size="22" />
          <component :is="item.iconComponent" v-else :size="22" :stroke-width="1.6" />
        </router-link>

        <span class="sidebar-separator"></span>

        <button
          ref="avatarBtnRef"
          class="sidebar-avatar"
          :class="{ active: showDrawer }"
          @click="toggleDrawer"
          @mouseenter="showTooltip($event, avatarLabel)"
          @mouseleave="hideTooltip"
        >
          <span class="avatar-ring"></span>
          <img :src="avatarSrc" alt="avatar" class="avatar-img" />
          <span class="status-dot" :title="t('common.user.online')"></span>
        </button>
      </div>
    </div>

    <Teleport to="body">
      <div ref="tooltipEl" class="floating-tooltip" style="display: none"></div>
    </Teleport>

    <AvatarDrawer v-model="showDrawer" />
  </aside>
</template>

<script setup>
import { ref, computed, onMounted } from 'vue';
import { useRouter } from 'vue-router';
import { useAppStore, useAuthStore } from '@/store';
import { useI18n } from 'vue-i18n';
import { sidebarMenuConfig, sidebarBottomMenuConfig } from '@/config/menu';
import ColorMenuIcon from '@/components/icons/ColorMenuIcon.vue';
import AvatarDrawer from './AvatarDrawer.vue';

const appStore = useAppStore();
const authStore = useAuthStore();
const router = useRouter();
const { t } = useI18n();

// 头像悬浮提示显示当前登录用户名（优先显示名，其次账号）
const avatarLabel = computed(() =>
  authStore.user?.displayName || authStore.user?.username || t('common.user.name')
);

const isModuleVisible = (item) => item.key === 'settings' || appStore.sidebarModules[item.key] !== false;
const visibleSidebarMenuConfig = computed(() => sidebarMenuConfig.filter(isModuleVisible));
const visibleSidebarBottomMenuConfig = computed(() => sidebarBottomMenuConfig.filter(isModuleVisible));

// Use Vite's base URL so the avatar also resolves from Electron's file:// build.
const avatarSrc = `${import.meta.env.BASE_URL}images/avatar.svg`;

// 悬浮提示直接用 DOM 操作更新，避免鼠标扫过菜单时反复触发 Sidebar 重渲染
const tooltipEl = ref(null);

const showTooltip = (event, text) => {
  const el = tooltipEl.value;
  if (!el) return;
  const rect = event.currentTarget.getBoundingClientRect();
  el.textContent = text;
  el.style.top = `${rect.top + rect.height / 2}px`;
  el.style.left = `${rect.right + 10}px`;
  el.style.transform = 'translateY(-50%)';
  el.style.display = '';
  // 重新触发淡入动画（元素常驻，不依赖 v-if 重建）
  el.style.animation = 'none';
  void el.offsetWidth;
  el.style.animation = '';
};

const hideTooltip = () => {
  if (tooltipEl.value) tooltipEl.value.style.display = 'none';
};

// ========== Avatar drawer ==========
const showDrawer = ref(false);

const toggleDrawer = () => {
  hideTooltip();
  showDrawer.value = !showDrawer.value;
};

const onRouteChange = () => {
  showDrawer.value = false;
};

onMounted(() => {
  router.afterEach(onRouteChange);
});
</script>

<style scoped>
.sidebar {
  width: var(--sidebar-width);
  height: 100%;
  background-color: var(--bg-sidebar);
  flex-shrink: 0;
  overflow: hidden;
  transition: width 0.25s cubic-bezier(0.4, 0, 0.2, 1);
}

.sidebar.hidden {
  width: 0;
}

.sidebar-inner {
  width: var(--sidebar-width);
  height: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 12px 0;
}

.sidebar-avatar {
  position: relative;
  width: 32px;
  height: 32px;
  border-radius: 50%;
  overflow: visible;
  flex-shrink: 0;
  margin-top: 2px;
  padding: 0;
  border: none;
  background: transparent;
  cursor: pointer;
  transition: transform 0.2s cubic-bezier(0.34, 1.56, 0.64, 1);
}

.sidebar-avatar:hover {
  transform: scale(1.12);
}

.sidebar-avatar:active {
  transform: scale(1.05);
}

.sidebar-avatar.active {
  transform: scale(1.08);
}

.avatar-img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  border-radius: 50%;
  display: block;
  position: relative;
  z-index: 2;
}

.avatar-ring {
  position: absolute;
  inset: -3px;
  border-radius: 50%;
  border: 1.5px solid var(--accent-color);
  opacity: 0;
  z-index: 1;
  pointer-events: none;
  animation: avatar-breathe 3.2s ease-in-out infinite;
}

.sidebar-avatar:hover .avatar-ring {
  opacity: 0.5;
  border-color: var(--accent-color);
}

.sidebar-avatar.active .avatar-ring {
  opacity: 0.7;
}

@keyframes avatar-breathe {
  0%, 100% {
    opacity: 0;
    transform: scale(0.92);
  }
  50% {
    opacity: 0.35;
    transform: scale(1.08);
  }
}

.status-dot {
  position: absolute;
  bottom: 1px;
  right: 1px;
  width: 8px;
  height: 8px;
  background: #10b981;
  border-radius: 50%;
  border: 2px solid var(--bg-sidebar);
  z-index: 3;
  box-shadow: 0 0 0 0 rgba(16, 185, 129, 0.6);
  animation: status-pulse 2.4s ease-in-out infinite;
}

@keyframes status-pulse {
  0%, 100% {
    box-shadow: 0 0 0 0 rgba(16, 185, 129, 0.5);
  }
  50% {
    box-shadow: 0 0 0 4px rgba(16, 185, 129, 0);
  }
}

.sidebar-menu {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 18px;
  width: 100%;
}

.sidebar-bottom {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  width: 100%;
  padding-top: 8px;
}

.sidebar-separator {
  width: 24px;
  height: 1px;
  background-color: var(--border-color, rgba(23, 28, 39, 0.1));
  flex-shrink: 0;
}

.menu-item {
  width: 40px;
  height: 40px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 10px;
  color: var(--text-primary);
  opacity: 0.85;
  transition: background-color 0.15s, opacity 0.15s, color 0.15s;
}

.menu-item:hover {
  background-color: var(--bg-hover);
  opacity: 1;
}

.menu-item.active {
  background-color: color-mix(in srgb, var(--accent-color) 10%, transparent);
  color: var(--text-primary);
  opacity: 1;
  box-shadow: 0 2px 10px color-mix(in srgb, var(--accent-color) 10%, transparent);
}
</style>

<style>
.floating-tooltip {
  position: fixed;
  background-color: var(--text-primary);
  color: var(--bg-primary);
  font-size: 12px;
  font-weight: 500;
  padding: 4px 10px;
  border-radius: 6px;
  white-space: nowrap;
  pointer-events: none;
  z-index: 99999;
  animation: tooltip-fade-in 0.12s ease-out;
}

.floating-tooltip::before {
  content: '';
  position: absolute;
  left: -5px;
  top: 50%;
  transform: translateY(-50%);
  border: 5px solid transparent;
  border-right-color: var(--text-primary);
  border-left: none;
}

@keyframes tooltip-fade-in {
  from { opacity: 0; transform: translateY(-50%) translateX(-2px); }
  to { opacity: 1; transform: translateY(-50%) translateX(0); }
}

</style>
