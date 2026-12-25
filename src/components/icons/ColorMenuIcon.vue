<template>
  <!-- 侧栏选中态彩色图标：主色描边 + 低透明度同色填充，深浅主题均可辨识 -->
  <svg v-if="name === 'note'" :width="size" :height="size" viewBox="0 0 24 24" fill="none">
    <rect x="3.5" y="3" width="14" height="18" rx="2.6" fill="#F59E0B" fill-opacity="0.14" stroke="#F59E0B" stroke-width="1.7" />
    <path d="M7.5 3v18" stroke="#F59E0B" stroke-width="1.5" />
    <circle cx="5.5" cy="8" r="0.9" fill="#F59E0B" />
    <circle cx="5.5" cy="12" r="0.9" fill="#F59E0B" />
    <path d="m13.6 13.6 4.2-4.2a1.4 1.4 0 0 1 2 2l-4.2 4.2-2.4.6z" fill="#FB7185" fill-opacity="0.28" stroke="#F43F5E" stroke-width="1.3" stroke-linejoin="round" />
  </svg>

  <svg v-else-if="name === 'knowledge'" :width="size" :height="size" viewBox="0 0 24 24" fill="none">
    <path d="M12 6.4c-2.2-1.6-5.1-2-8.2-1.5v12.6c3.1-.5 6 0 8.2 1.6 2.2-1.6 5.1-2.1 8.2-1.6V4.9c-3.1-.5-6 0-8.2 1.5z" fill="#6366F1" fill-opacity="0.14" stroke="#6366F1" stroke-width="1.7" stroke-linejoin="round" />
    <path d="M12 6.4v12.7" stroke="#6366F1" stroke-width="1.6" />
    <path d="M6.3 9.2c1.4-.1 2.7.2 3.7.8M6.3 12.4c1.4-.1 2.7.2 3.7.8" stroke="#818CF8" stroke-width="1.4" stroke-linecap="round" />
    <path d="M17.7 9.2c-1.4-.1-2.7.2-3.7.8M17.7 12.4c-1.4-.1-2.7.2-3.7.8" stroke="#A855F7" stroke-width="1.4" stroke-linecap="round" />
  </svg>

  <svg v-else-if="name === 'office'" :width="size" :height="size" viewBox="0 0 24 24" fill="none">
    <path d="M4.5 7.5v11A2.5 2.5 0 0 0 7 21h8.5" stroke="#14B8A6" stroke-width="1.7" stroke-linecap="round" />
    <rect x="7" y="3" width="11.5" height="14.5" rx="2.2" fill="#10B981" fill-opacity="0.15" stroke="#10B981" stroke-width="1.7" />
    <path d="M10 8h5.5M10 11.5h5.5" stroke="#10B981" stroke-width="1.5" stroke-linecap="round" />
  </svg>

  <svg v-else-if="name === 'automation'" :width="size" :height="size" viewBox="0 0 24 24" fill="none">
    <rect x="2.8" y="3.5" width="6.4" height="5" rx="1.6" fill="#EC4899" fill-opacity="0.16" stroke="#EC4899" stroke-width="1.6" />
    <rect x="14.8" y="3.5" width="6.4" height="5" rx="1.6" fill="#6366F1" fill-opacity="0.16" stroke="#6366F1" stroke-width="1.6" />
    <rect x="8.8" y="15.5" width="6.4" height="5" rx="1.6" fill="#A855F7" fill-opacity="0.18" stroke="#A855F7" stroke-width="1.6" />
    <path d="M6 8.5v3a2 2 0 0 0 2 2h1M18 8.5v3a2 2 0 0 1-2 2h-1M12 13.5v2" stroke="#A855F7" stroke-width="1.5" stroke-linecap="round" />
  </svg>

  <svg v-else-if="name === 'construction'" :width="size" :height="size" viewBox="0 0 24 24" fill="none">
    <path d="m10.8 2.8 1.9 5.3 5.3 1.9-5.3 1.9-1.9 5.3-1.9-5.3-5.3-1.9 5.3-1.9z" fill="#F59E0B" fill-opacity="0.2" stroke="#F59E0B" stroke-width="1.6" stroke-linejoin="round" />
    <path d="m18.4 14.2.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8z" fill="#EC4899" fill-opacity="0.22" stroke="#EC4899" stroke-width="1.3" stroke-linejoin="round" />
  </svg>

  <svg v-else-if="name === 'workbench'" :width="size" :height="size" viewBox="0 0 24 24" fill="none">
    <rect x="3.5" y="3.5" width="7" height="7" rx="1.7" fill="#3B82F6" fill-opacity="0.18" stroke="#3B82F6" stroke-width="1.6" />
    <rect x="13.5" y="3.5" width="7" height="7" rx="1.7" fill="#06B6D4" fill-opacity="0.18" stroke="#06B6D4" stroke-width="1.6" />
    <rect x="3.5" y="13.5" width="7" height="7" rx="1.7" fill="#F97316" fill-opacity="0.18" stroke="#F97316" stroke-width="1.6" />
    <rect x="13.5" y="13.5" width="7" height="7" rx="1.7" fill="#22C55E" fill-opacity="0.18" stroke="#22C55E" stroke-width="1.6" />
  </svg>

  <svg v-else-if="name === 'dataquery'" :width="size" :height="size" viewBox="0 0 24 24" fill="none">
    <ellipse cx="12" cy="6" rx="7.5" ry="3" fill="#0EA5E9" fill-opacity="0.18" stroke="#0EA5E9" stroke-width="1.7" />
    <path d="M4.5 6v12c0 1.66 3.36 3 7.5 3s7.5-1.34 7.5-3V6" fill="#0EA5E9" fill-opacity="0.08" stroke="#0EA5E9" stroke-width="1.7" />
    <path d="M4.5 12c0 1.66 3.36 3 7.5 3s7.5-1.34 7.5-3" stroke="#38BDF8" stroke-width="1.5" />
  </svg>

  <svg v-else-if="name === 'harness'" :width="size" :height="size" viewBox="0 0 24 24" fill="none">
    <path d="M9 4h2.1a1.8 1.8 0 1 1 3.8 0H18a1 1 0 0 1 1 1v3.1a1.8 1.8 0 1 0 0 3.8V17a1 1 0 0 1-1 1h-3.1a1.8 1.8 0 1 0-3.8 0H7a1 1 0 0 1-1-1v-3.1a1.8 1.8 0 1 1 0-3.8V5a1 1 0 0 1 1-1z" fill="#8B5CF6" fill-opacity="0.15" stroke="#8B5CF6" stroke-width="1.6" stroke-linejoin="round" />
    <circle cx="12" cy="11.5" r="1.8" fill="#EC4899" fill-opacity="0.5" stroke="#EC4899" stroke-width="1.2" />
  </svg>

  <svg v-else-if="name === 'history'" :width="size" :height="size" viewBox="0 0 24 24" fill="none">
    <circle cx="12" cy="12" r="8.5" fill="#6366F1" fill-opacity="0.08" />
    <path d="M3.5 11a8.5 8.5 0 1 1 2.2 6.3" stroke="#6366F1" stroke-width="1.8" stroke-linecap="round" />
    <path d="M3.5 6.5V11H8" stroke="#6366F1" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />
    <path d="M12 7.5V12l3 1.8" stroke="#F97316" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />
  </svg>

  <svg v-else :width="size" :height="size" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
    <circle cx="12" cy="12" r="9" />
  </svg>
</template>

<script setup>
defineProps({
  name: { type: String, default: '' },
  size: { type: [Number, String], default: 22 }
});
</script>
