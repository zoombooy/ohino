<template>
  <section class="inbox-panel">
    <div class="inbox-head">
      <div>
        <h2 class="inbox-title">消息待阅</h2>
        <p class="inbox-desc">只读采集 · 本地打分 · 不回复、不写回任何渠道</p>
      </div>
      <div class="inbox-actions">
        <button class="ib-btn primary" :disabled="busy" @click="loadSample">{{ busy ? '处理中…' : '载入验证快照' }}</button>
        <button class="ib-btn" :disabled="busy" @click="refresh">刷新</button>
        <button class="ib-btn ghost" :disabled="busy" @click="clearAll">清空</button>
        <button class="ib-btn" @click="showProfile = !showProfile">{{ showProfile ? '收起规则' : '筛选规则' }}</button>
      </div>
    </div>

    <div v-if="stats.total" class="ib-stats">
      <span class="ib-chip hot">即时推送 {{ stats.push }}</span>
      <span class="ib-chip warm">待阅折叠 {{ stats.review }}</span>
      <span class="ib-chip">摘要/静默 {{ stats.digest }}</span>
      <span class="ib-chip muted">降噪 {{ stats.noiseReduction }}%</span>
    </div>

    <div v-if="showProfile" class="ib-profile">
      <div class="ib-profile-grid">
        <label>重要人 <span>（逗号分隔）</span><input v-model="profileForm.importantPeople" placeholder="张红扬, 王杜科" /></label>
        <label>重要群 <span>（逗号分隔）</span><input v-model="profileForm.importantGroups" placeholder="云平台申请单问题群" /></label>
        <label>关键词 <span>（逗号分隔）</span><input v-model="profileForm.keywords" placeholder="待阅, 管理员, 风险" /></label>
        <label>免打扰会话 <span>（逗号分隔）</span><input v-model="profileForm.mutedChats" placeholder="考勤提醒" /></label>
      </div>
      <div class="ib-profile-foot">
        <span class="ib-hint">规则保存在本地，修改后立即重新打分</span>
        <button class="ib-btn primary small" :disabled="busy" @click="saveProfile">保存规则</button>
      </div>
    </div>

    <div v-if="!items.length" class="ib-empty">
      <p>还没有采集到消息。点击「载入验证快照」用 14 条真实会话体验完整分流。</p>
    </div>

    <div v-else class="ib-groups">
      <div v-for="group in groups" :key="group.route" class="ib-group">
        <div class="ib-group-head">
          <span class="ib-group-dot" :class="group.route"></span>
          <h3>{{ group.title }}</h3>
          <span class="ib-group-count">{{ group.items.length }}</span>
          <span class="ib-group-hint">{{ group.hint }}</span>
        </div>
        <div v-if="group.items.length" class="ib-list">
          <article v-for="item in group.items" :key="item.msgId" class="ib-card">
            <div class="ib-card-main">
              <div class="ib-card-top">
                <strong class="ib-name">{{ item.name }}</strong>
                <span v-if="item.unread" class="ib-unread">{{ item.unread }} 条未读</span>
                <span v-if="(item.flags || []).includes('hasAt')" class="ib-at">@我</span>
                <span v-if="item.userAction" class="ib-action-tag">{{ actionText(item.userAction) }}</span>
                <span class="ib-score" :class="scoreClass(item.score)">{{ item.score }}</span>
              </div>
              <p class="ib-text">{{ item.lastText || '(无摘要)' }}</p>
              <div class="ib-reasons">
                <span v-for="reason in item.reasons" :key="reason" class="ib-reason">{{ reason }}</span>
                <span class="ib-time">{{ item.timeLabel }}</span>
              </div>
            </div>
            <div class="ib-card-actions">
              <button class="ib-btn tiny" @click="feedback(item, 'read')">已阅</button>
              <button class="ib-btn tiny" @click="feedback(item, 'later')">稍后</button>
              <button class="ib-btn tiny ghost" @click="feedback(item, 'ignore')">忽略</button>
            </div>
          </article>
        </div>
        <p v-else class="ib-empty-inline">暂无</p>
      </div>
    </div>

    <p v-if="error" class="ib-error">{{ error }}</p>
    <p class="ib-footnote">数据只存本机。当前版本只做筛选与提醒，不具备回复能力；采集器可插拔。</p>
  </section>
</template>

<script setup>
import { computed, onMounted, reactive, ref } from 'vue'
import { electronService } from '@/services/electron'

const items = ref([])
const profile = ref({ importantPeople: [], importantGroups: [], keywords: [], mutedChats: [], quietHours: [] })
const stats = ref({ push: 0, review: 0, digest: 0, total: 0, noiseReduction: 0 })
const busy = ref(false)
const error = ref('')
const showProfile = ref(false)
const profileForm = reactive({ importantPeople: '', importantGroups: '', keywords: '', mutedChats: '' })

const groups = computed(() => [
  { route: 'push', title: '即时推送', hint: '命中重要规则，弹系统通知', items: items.value.filter((i) => i.route === 'push') },
  { route: 'review', title: '待阅折叠', hint: '进收件箱，不弹通知', items: items.value.filter((i) => i.route === 'review') },
  { route: 'digest', title: '摘要/静默', hint: '低优先，可折叠进每日摘要', items: items.value.filter((i) => i.route === 'digest') }
])

function split(value) {
  return String(value || '').split(/[,，]/).map((s) => s.trim()).filter(Boolean)
}

function applyResult(result) {
  if (!result) return
  items.value = result.items || []
  stats.value = result.stats || stats.value
  if (result.profile) profile.value = result.profile
  Object.assign(profileForm, {
    importantPeople: (profile.value.importantPeople || []).join(', '),
    importantGroups: (profile.value.importantGroups || []).join(', '),
    keywords: (profile.value.keywords || []).join(', '),
    mutedChats: (profile.value.mutedChats || []).join(', ')
  })
}

async function refresh() {
  error.value = ''
  applyResult(await electronService.invoke('inbox_get'))
}

async function loadSample() {
  busy.value = true
  error.value = ''
  try {
    applyResult(await electronService.invoke('inbox_load_sample'))
  } catch (e) {
    error.value = e.message || '载入失败'
  } finally {
    busy.value = false
  }
}

async function clearAll() {
  busy.value = true
  try {
    applyResult(await electronService.invoke('inbox_clear'))
  } finally {
    busy.value = false
  }
}

async function saveProfile() {
  busy.value = true
  try {
    applyResult(await electronService.invoke('inbox_profile', {
      importantPeople: split(profileForm.importantPeople),
      importantGroups: split(profileForm.importantGroups),
      keywords: split(profileForm.keywords),
      mutedChats: split(profileForm.mutedChats)
    }))
    showProfile.value = false
  } finally {
    busy.value = false
  }
}

async function feedback(item, action) {
  applyResult(await electronService.invoke('inbox_feedback', item.msgId, action))
}

function scoreClass(score) {
  return score >= 60 ? 'high' : score >= 25 ? 'mid' : 'low'
}

function actionText(action) {
  return { read: '已阅', ignore: '已忽略', later: '稍后' }[action] || ''
}

onMounted(refresh)
</script>

<style scoped>
.inbox-panel { border: 1px solid var(--border-color); border-radius: 10px; padding: 16px 18px; margin: 0 0 24px; background: var(--bg-primary); }
.inbox-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; flex-wrap: wrap; }
.inbox-title { font-size: 16px; font-weight: 650; margin: 0; color: var(--text-primary); }
.inbox-desc { font-size: 12px; color: var(--text-secondary); margin: 4px 0 0; }
.inbox-actions { display: flex; gap: 8px; flex-wrap: wrap; }
.ib-btn { border: 1px solid var(--border-color); background: var(--bg-secondary); color: var(--text-primary); border-radius: 6px; padding: 6px 11px; font-size: 12px; cursor: pointer; }
.ib-btn:hover:not(:disabled) { border-color: var(--primary-color, #2563eb); }
.ib-btn:disabled { opacity: .55; cursor: default; }
.ib-btn.primary { background: #2563eb; border-color: #2563eb; color: #fff; }
.ib-btn.ghost { background: transparent; color: var(--text-secondary); }
.ib-btn.small { padding: 5px 10px; }
.ib-btn.tiny { padding: 3px 8px; font-size: 11px; }
.ib-stats { display: flex; gap: 8px; flex-wrap: wrap; margin: 14px 0 0; }
.ib-chip { font-size: 11px; padding: 3px 9px; border-radius: 12px; border: 1px solid var(--border-color); color: var(--text-secondary); }
.ib-chip.hot { color: #dc2626; border-color: #dc2626; }
.ib-chip.warm { color: #d97706; border-color: #d97706; }
.ib-chip.muted { color: var(--text-tertiary); }
.ib-profile { margin-top: 14px; padding: 12px 14px; border: 1px solid var(--border-color); border-radius: 8px; background: var(--bg-secondary); }
.ib-profile-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(230px, 1fr)); gap: 10px 14px; }
.ib-profile-grid label { display: flex; flex-direction: column; gap: 5px; font-size: 12px; color: var(--text-primary); }
.ib-profile-grid label span { font-size: 11px; color: var(--text-tertiary); }
.ib-profile-grid input { border: 1px solid var(--border-color); border-radius: 6px; padding: 6px 9px; font-size: 12px; background: var(--bg-primary); color: var(--text-primary); }
.ib-profile-foot { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-top: 12px; }
.ib-hint, .ib-footnote { font-size: 11px; color: var(--text-tertiary); }
.ib-footnote { margin: 14px 0 0; }
.ib-empty { margin: 18px 0 4px; padding: 18px; text-align: center; border: 1px dashed var(--border-color); border-radius: 8px; color: var(--text-secondary); font-size: 12px; }
.ib-empty p { margin: 0; }
.ib-empty-inline { margin: 6px 0 0; font-size: 11px; color: var(--text-tertiary); }
.ib-groups { display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 14px; margin-top: 16px; align-items: start; }
.ib-group { border: 1px solid var(--border-color); border-radius: 8px; padding: 12px; background: var(--bg-secondary); }
.ib-group-head { display: flex; align-items: center; gap: 7px; margin-bottom: 10px; flex-wrap: wrap; }
.ib-group-head h3 { font-size: 13px; margin: 0; color: var(--text-primary); }
.ib-group-dot { width: 8px; height: 8px; border-radius: 50%; }
.ib-group-dot.push { background: #dc2626; }
.ib-group-dot.review { background: #d97706; }
.ib-group-dot.digest { background: #9ca3af; }
.ib-group-count { font-size: 11px; padding: 1px 7px; border-radius: 10px; border: 1px solid var(--border-color); color: var(--text-secondary); }
.ib-group-hint { font-size: 11px; color: var(--text-tertiary); flex: 1 1 100%; }
.ib-list { display: flex; flex-direction: column; gap: 8px; }
.ib-card { border: 1px solid var(--border-color); border-radius: 7px; padding: 9px 10px; background: var(--bg-primary); }
.ib-card-top { display: flex; align-items: center; gap: 7px; flex-wrap: wrap; }
.ib-name { font-size: 12px; color: var(--text-primary); }
.ib-unread, .ib-at { font-size: 10px; padding: 1px 6px; border-radius: 8px; border: 1px solid var(--border-color); color: var(--text-secondary); }
.ib-at { color: #dc2626; border-color: #dc2626; }
.ib-action-tag { font-size: 10px; color: var(--text-tertiary); }
.ib-score { margin-left: auto; font-size: 12px; font-weight: 650; font-variant-numeric: tabular-nums; }
.ib-score.high { color: #dc2626; }
.ib-score.mid { color: #d97706; }
.ib-score.low { color: var(--text-tertiary); }
.ib-text { font-size: 11px; color: var(--text-secondary); margin: 6px 0 0; line-height: 1.5; word-break: break-all; }
.ib-reasons { display: flex; gap: 5px; flex-wrap: wrap; margin-top: 7px; align-items: center; }
.ib-reason { font-size: 10px; padding: 1px 6px; border-radius: 8px; background: var(--bg-secondary); color: var(--text-secondary); }
.ib-time { margin-left: auto; font-size: 10px; color: var(--text-tertiary); }
.ib-card-actions { display: flex; gap: 6px; margin-top: 9px; }
.ib-error { font-size: 12px; color: #dc2626; margin: 12px 0 0; }
</style>
