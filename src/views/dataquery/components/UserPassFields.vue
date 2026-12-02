<template>
  <div class="upf-group">
    <div class="form-row">
      <label class="dq-label" :for="idPrefix + '-user'">{{ t('dataquery.fUsername') }}</label>
      <input :id="idPrefix + '-user'" v-model="form.username" class="dq-input" autocomplete="off" />
    </div>
    <div class="form-row">
      <label class="dq-label" :for="idPrefix + '-pass'">{{ t('dataquery.fPassword') }}</label>
      <input
        :id="idPrefix + '-pass'"
        v-model="form.password"
        type="password"
        class="dq-input"
        autocomplete="new-password"
        :placeholder="form.id && form.hasPassword ? t('dataquery.fPasswordKeep') : t('dataquery.fPasswordPlaceholder')"
      />
      <span v-if="form.id && form.hasPassword" class="dq-hint">{{ t('dataquery.fPasswordSaved') }}</span>
    </div>
  </div>
</template>

<script setup>
import { useI18n } from 'vue-i18n'

defineProps({
  form: { type: Object, required: true },
  idPrefix: { type: String, default: 'wz' }
})
const { t } = useI18n()
</script>

<style scoped>
.upf-group { display: contents; }
</style>
