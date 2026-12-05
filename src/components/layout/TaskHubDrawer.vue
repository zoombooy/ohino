<template>
  <Teleport to="body">
    <div v-if="open" class="task-hub-overlay" @click.self="close">
      <aside class="task-hub-panel" role="dialog" aria-label="任务中枢">
        <header class="hub-head">
          <div>
            <h2>任务中枢</h2>
            <p>一个入口跟进所有任务 · 点任意一条回到原模块续做</p>
          </div>
          <div class="hub-head-actions">
            <button class="hub-icon-btn" title="刷新" :disabled="busy" @click="load">
              <RefreshCw :size="15" :class="{ spinning: busy }" />
            </button>
            <button class="hub-icon-btn" title="关闭 (Esc)" @click="close"><X :size="16" /></button>
          </div>
        </header>

        <div class="hub-toolbar">
          <label class="hub-search">
            <Search :size="14" />
            <input v-model="keyword" placeholder="搜索任务、模块或结果…" />
          </label>
          <div class="hub-filters">
            <button
              v-for="item in filters"
              :key="item.id"
              class="hub-chip ui-chip"
              :class="{ active: activeModule === item.id }"
              @click="activeModule = item.id"
            >
              {{ item.label }}<span class="hub-chip-count">{{ counts[item.id] ?? 0 }}</span>
            </button>
          </div>
        </div>

        <div class="hub-body">
          <p v-if="error" class="hub-error">{{ error }}</p>
          <div v-else-if="busy && !items.length" class="hub-empty">正在汇总各模块运行态…</div>
          <div v-else-if="!visibleItems.length" class="hub-empty">没有匹配的运行记录。先去问数、报工、消息或知识洞察里跑点什么，这里就会出现。</div>
          <template v-else>
            <button
              v-for="item in visibleItems"
              :key="item.id"
              class="hub-item"
              @click="resume(item)"
            >
              <span class="hub-status" :class="item.status"></span>
              <span class="hub-item-main">
                <span class="hub-item-top">
                  <span class="hub-item-meta">
                    <span class="hub-module">{{ item.moduleLabel }}</span>
                    <span class="hub-state" :class="item.status">{{ statusLabel(item.status) }}</span>
                  </span>
                  <span class="hub-time">{{ formatAt(item.at) }}</span>
                </span>
                <span class="hub-title">{{ item.title }}</span>
                <span v-if="item.summary" class="hub-summary">{{ item.summary }}</span>
              </span>
              <ArrowUpRight :size="15" class="hub-arrow" />
            </button>
          </template>
        </div>

        <footer class="hub-foot">
          <span>只读聚合本地运行态 · 不写外部系统</span>
          <span>{{ total }} 条</span>
        </footer>
      </aside>
    </div>
  </Teleport>
</template>

<script setup>
import { computed, onMounted, onBeforeUnmount, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { X, Search, RefreshCw, ArrowUpRight } from 'lucide-vue-next'
import { electronService } from '@/services/electron'

const props = defineProps({ open: { type: Boolean, default: false } })
const emit = defineEmits(['update:open', 'close'])
const router = useRouter()

const MODULE_FILTERS = [
  { id: 'all', label: '全部' },
  { id: 'dataquery', label: '智能问数' },
  { id: 'report', label: '报工' },
  { id: 'inbox', label: '消息待阅' },
  { id: 'automation', label: '定时任务' },
  { id: 'knowledge', label: '知识洞察' }
]
const filters = MODULE_FILTERS
const keyword = ref('')
const activeModule = ref('all')
const items = ref([])
const counts = ref({})
const total = ref(0)
const busy = ref(false)
const error = ref('')

const visibleItems = computed(() => {
  const text = keyword.value.trim().toLowerCase()
  return items.value.filter(item => {
    if (activeModule.value !== 'all' && item.module !== activeModule.value) return false
    if (!text) return true
    return `${item.title} ${item.summary} ${item.moduleLabel}`.toLowerCase().includes(text)
  })
})

const STATUS_LABELS = {
  pending: '待处理',
  running: '进行中',
  done: '已完成',
  error: '异常',
  ok: '已记录'
}
const statusLabel = status => STATUS_LABELS[status] || '已记录'

function formatAt(value) {
  const text = String(value || '')
  if (!text) return '—'
  const date = new Date(text)
  if (Number.isNaN(date.getTime())) return text
  const pad = n => String(n).padStart(2, '0')
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

async function load() {
  busy.value = true
  error.value = ''
  try {
    const response = await electronService.invoke('task_hub_list', { keyword: '', module: 'all', limit: 120 })
    if (!response?.success) throw new Error(response?.error || '无响应')
    items.value = response.result?.items || []
    counts.value = response.result?.counts || {}
    total.value = response.result?.total || 0
  } catch (e) {
    error.value = `加载失败：${e.message}`
  } finally {
    busy.value = false
  }
}

/** 回到原模块续做：把上下文标识写进会话，再跳到对应路由 */
function resume(item) {
  try {
    sessionStorage.setItem('ohino:task-resume', JSON.stringify({
      module: item.module,
      title: item.title,
      path: item.resume?.path,
      query: item.resume?.query || {},
      at: new Date().toISOString()
    }))
  } catch (_e) { /* 会话存储不可用时仍可跳转 */ }
  router.push({ path: item.resume?.path || '/knowledge', query: item.resume?.query || {} })
  close()
}

function close() {
  emit('update:open', false)
  emit('close')
}

function onKeydown(event) {
  if (props.open && event.key === 'Escape') close()
}

watch(() => props.open, value => { if (value) load() })
onMounted(() => window.addEventListener('keydown', onKeydown))
onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown))
</script>

<style scoped>
.task-hub-overlay {
  position: fixed; inset: 0; z-index: var(--z-drawer);
  background: rgba(15, 18, 24, 0.32);
  backdrop-filter: blur(3px);
  display: flex; justify-content: flex-end;
}
.task-hub-panel {
  width: min(470px, 92vw); height: 100%;
  display: flex; flex-direction: column;
  background: var(--bg-elevated);
  border-left: 1px solid var(--border-color);
  box-shadow: var(--shadow-drawer);
  color: var(--text-primary);
  animation: hub-in var(--dur-base) var(--ease-standard);
}
@keyframes hub-in { from { transform: translateX(18px); opacity: 0.4; } to { transform: none; opacity: 1; } }
.hub-head {
  display: flex; align-items: flex-start; justify-content: space-between; gap: var(--sp-3);
  padding: var(--sp-5) 22px var(--sp-4); border-bottom: 1px solid var(--border-color);
}
.hub-head h2 { margin: 0 0 5px; font-size: var(--fs-lg); font-weight: var(--fw-semibold); letter-spacing: 0.2px; }
.hub-head p { margin: 0; font-size: var(--fs-sm); color: var(--text-tertiary); }
.hub-head-actions { display: flex; gap: var(--sp-1); }
.hub-icon-btn {
  width: 28px; height: 28px; display: grid; place-items: center;
  border: none; background: transparent; border-radius: var(--radius-sm); cursor: pointer;
  color: var(--text-tertiary);
}
.hub-icon-btn:hover { background: var(--bg-hover); color: var(--text-primary); }
.spinning { animation: hub-spin 0.9s linear infinite; }
@keyframes hub-spin { to { transform: rotate(360deg); } }

.hub-toolbar { padding: var(--sp-4) 22px var(--sp-3); border-bottom: 1px solid var(--border-color); }
.hub-search {
  display: flex; align-items: center; gap: var(--sp-2); padding: 0 10px; height: 34px;
  border: 1px solid var(--border-color); border-radius: var(--radius-sm);
  color: var(--text-tertiary); background: var(--bg-sunken);
}
.hub-search:focus-within { border-color: var(--accent-color); box-shadow: var(--focus-ring); }
.hub-search input { flex: 1; border: none; outline: none; background: transparent; font-size: var(--fs-base); color: var(--text-primary); }
.hub-filters { display: flex; flex-wrap: nowrap; gap: 6px; margin-top: 10px; overflow-x: auto; padding-bottom: 2px; scrollbar-width: none; }
.hub-filters::-webkit-scrollbar { display: none; }
/* 基础外观由 main.css 的 .ui-chip 提供，这里只保留抽屉特有的布局 */
.hub-chip { flex: none; cursor: pointer; white-space: nowrap; }
.hub-chip.active { border-color: var(--accent-color); color: var(--accent-color); background: var(--accent-soft); font-weight: var(--fw-medium); }
.hub-chip-count { opacity: 0.7; font-variant-numeric: tabular-nums; }

.hub-body { flex: 1; overflow-y: auto; padding: var(--sp-2) 14px var(--sp-4); }
.hub-empty { padding: 40px 24px; text-align: center; font-size: var(--fs-base); line-height: 1.7; color: var(--text-tertiary); }
.hub-error { padding: var(--sp-3); font-size: var(--fs-sm); color: var(--state-danger); background: var(--state-danger-soft); border-radius: var(--radius-sm); }
.hub-item {
  display: flex; align-items: flex-start; gap: 10px; width: 100%; text-align: left;
  padding: 11px 10px; margin: 2px 0; border: none; border-radius: var(--radius-sm);
  background: transparent; cursor: pointer; color: inherit;
}
.hub-item:hover { background: var(--bg-hover); }
/* 状态：颜色只表达状态，且配有文字标签，不靠猜 */
.hub-status { width: 7px; height: 7px; border-radius: 50%; margin-top: 6px; flex: none; background: var(--state-neutral); }
.hub-status.pending { background: var(--state-warning); }
.hub-status.running { background: var(--state-info); }
.hub-status.done { background: var(--state-success); }
.hub-status.error { background: var(--state-danger); }
.hub-item-main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 3px; }
.hub-item-top { display: flex; align-items: center; justify-content: space-between; gap: var(--sp-2); }
.hub-item-meta { display: flex; align-items: center; gap: 6px; min-width: 0; }
.hub-module { font-size: var(--fs-2xs); padding: 1px 6px; border-radius: var(--radius-xs); background: var(--bg-sunken); color: var(--text-secondary); white-space: nowrap; }
.hub-state { font-size: var(--fs-2xs); padding: 1px 6px; border-radius: var(--radius-xs); background: var(--state-neutral-soft); color: var(--text-tertiary); white-space: nowrap; }
.hub-state.pending { background: var(--state-warning-soft); color: var(--state-warning); }
.hub-state.running { background: var(--state-info-soft); color: var(--state-info); }
.hub-state.done { background: var(--state-success-soft); color: var(--state-success); }
.hub-state.error { background: var(--state-danger-soft); color: var(--state-danger); }
.hub-time { font-size: var(--fs-2xs); color: var(--text-tertiary); font-variant-numeric: tabular-nums; white-space: nowrap; }
.hub-title { font-size: var(--fs-base); font-weight: var(--fw-semibold); line-height: 1.45; word-break: break-word; }
.hub-summary { font-size: var(--fs-xs); color: var(--text-secondary); line-height: 1.5; word-break: break-word; }
.hub-arrow { flex: none; margin-top: 4px; color: var(--text-tertiary); }

.hub-foot {
  display: flex; justify-content: space-between; padding: 10px 22px;
  border-top: 1px solid var(--border-color);
  font-size: var(--fs-xs); color: var(--text-tertiary);
}
</style>
