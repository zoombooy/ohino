<template>
  <div class="market-view">
    <div class="market-head">
      <div class="market-title-row">
        <div>
          <h2>{{ t('market.title') }}</h2>
          <p class="market-sub">{{ t('market.subtitle') }}</p>
        </div>
        <div class="source-switch" role="tablist">
          <button
            v-for="src in sources"
            :key="src.id"
            type="button"
            class="source-tab"
            :class="{ active: sourceId === src.id }"
            @click="switchSource(src.id)"
          >{{ src.name }}</button>
        </div>
      </div>

      <div class="market-controls">
        <label class="market-search">
          <Search :size="15" :stroke-width="1.8" />
          <input v-model="keyword" type="search" :placeholder="t('market.search')" />
        </label>
        <div class="scope-switch">
          <button type="button" :class="{ active: scope === 'all' }" @click="scope = 'all'">
            {{ t('market.all') }} <span class="count-pill">{{ filtered.length }}</span>
          </button>
          <button type="button" :class="{ active: scope === 'favorites' }" @click="scope = 'favorites'">
            <Star :size="13" :fill="scope === 'favorites' ? 'currentColor' : 'none'" />
            {{ t('market.favorites') }} <span class="count-pill">{{ favorites.length }}</span>
          </button>
        </div>
        <button class="refresh-btn" type="button" :disabled="loading" :title="t('market.refresh')" @click="loadIndex(true)">
          <RefreshCw :size="15" :stroke-width="1.8" :class="{ spinning: loading }" />
        </button>
      </div>

      <div v-if="indexData?.error" class="market-warn">
        {{ t('market.loadError', { error: indexData.error }) }}
      </div>
      <div v-if="loading && !indexData?.plugins?.length" class="market-loading">{{ t('market.loading') }}</div>
    </div>

    <!-- 今日精选：按当天日期确定性挑选，每天自动换一批 -->
    <section v-if="scope === 'all' && dailyPicks.length" class="daily-section">
      <div class="section-head">
        <div class="section-title">
          <Sparkles :size="16" :stroke-width="1.8" />
          <h3>{{ t('market.dailyTitle') }}</h3>
          <span class="date-tag">{{ todayLabel }}</span>
        </div>
        <span class="section-desc">{{ t('market.dailyDesc') }}</span>
      </div>
      <div class="daily-grid">
        <article v-for="plugin in dailyPicks" :key="plugin.name" class="daily-card">
          <div class="card-top">
            <span class="plugin-avatar" :style="avatarStyle(plugin.name)">{{ initialOf(plugin.name) }}</span>
            <div class="card-ident">
              <div class="card-name" :title="plugin.name">{{ plugin.title || plugin.name }}</div>
              <div class="card-pkg" :title="plugin.name">{{ plugin.name }}</div>
            </div>
            <button
              class="star-btn"
              :class="{ on: isFavorite(plugin.name) }"
              type="button"
              :title="t('market.favorite')"
              @click="toggleFavorite(plugin)"
            >
              <Star :size="15" :fill="isFavorite(plugin.name) ? 'currentColor' : 'none'" />
            </button>
          </div>
          <p class="card-desc">{{ plugin.description || t('market.noDescription') }}</p>
          <div class="card-foot">
            <span v-if="categoryLabel(plugin.category)" class="cat-chip">{{ categoryLabel(plugin.category) }}</span>
            <span v-if="heatOf(plugin)" class="metric"><Star :size="11" /> {{ formatNum(heatOf(plugin)) }}</span>
            <span v-if="downloadsOf(plugin)" class="metric"><Download :size="11" /> {{ formatNum(downloadsOf(plugin)) }}</span>
            <button class="copy-cmd" type="button" :title="installCommand(plugin)" @click="copyInstall(plugin)">
              <Copy :size="12" /> {{ t('market.copyInstall') }}
            </button>
          </div>
        </article>
      </div>
    </section>

    <!-- 完整目录 / 收藏 -->
    <section class="catalog-section">
      <div class="section-head">
        <div class="section-title">
          <LayoutGrid :size="16" :stroke-width="1.8" />
          <h3>{{ scope === 'favorites' ? t('market.favorites') : t('market.catalog') }}</h3>
          <span class="count-pill">{{ scope === 'favorites' ? favorites.length : filtered.length }}</span>
        </div>
        <span v-if="indexData?.fetchedAt" class="section-desc">{{ t('market.updated', { time: fetchedLabel }) }}</span>
      </div>

      <div v-if="scope === 'all'" class="category-row">
        <button
          type="button"
          class="cat-filter"
          :class="{ active: category === '' }"
          @click="category = ''"
        >{{ t('market.allCategories') }}</button>
        <button
          v-for="cat in topCategories"
          :key="cat.key"
          type="button"
          class="cat-filter"
          :class="{ active: category === cat.key }"
          @click="category = cat.key"
        >{{ cat.label }} <span>{{ cat.count }}</span></button>
      </div>

      <div class="sort-row">
        <span class="sort-label">{{ t('market.sortBy') }}</span>
        <button
          v-for="opt in sortOptions"
          :key="opt.key"
          type="button"
          class="sort-btn"
          :class="{ active: sortBy === opt.key }"
          @click="sortBy = opt.key"
        >{{ opt.label }}</button>
      </div>

      <div v-if="!loading && !visiblePlugins.length" class="market-empty">
        {{ scope === 'favorites' ? t('market.noFavorites') : t('market.noResults') }}
      </div>

      <div class="plugin-grid">
        <article v-for="plugin in visiblePlugins" :key="plugin.name" class="plugin-card">
          <div class="card-top">
            <span class="plugin-avatar" :style="avatarStyle(plugin.name)">{{ initialOf(plugin.name) }}</span>
            <div class="card-ident">
              <div class="card-name" :title="plugin.title || plugin.name">{{ plugin.title || plugin.name }}</div>
              <div class="card-pkg" :title="plugin.name">{{ plugin.name }}</div>
            </div>
            <button
              class="star-btn"
              :class="{ on: isFavorite(plugin.name) }"
              type="button"
              :title="t('market.favorite')"
              @click="toggleFavorite(plugin)"
            >
              <Star :size="15" :fill="isFavorite(plugin.name) ? 'currentColor' : 'none'" />
            </button>
          </div>
          <p class="card-desc">{{ plugin.description || t('market.noDescription') }}</p>
          <div class="tag-row">
            <span v-if="categoryLabel(plugin.category)" class="cat-chip">{{ categoryLabel(plugin.category) }}</span>
            <span v-for="label in visibleLabels(plugin)" :key="label" class="label-chip" :class="labelClass(label)">{{ label }}</span>
          </div>
          <div class="card-foot">
            <span v-if="plugin.author" class="author" :title="plugin.author">{{ plugin.author }}</span>
            <span v-if="heatOf(plugin)" class="metric" :title="t('market.stars')"><Star :size="11" /> {{ formatNum(heatOf(plugin)) }}</span>
            <span v-if="downloadsOf(plugin)" class="metric" :title="t('market.downloads')"><Download :size="11" /> {{ formatNum(downloadsOf(plugin)) }}</span>
            <span v-if="plugin.version" class="version" :title="plugin.enginesDsh">{{ plugin.version }}</span>
          </div>
          <div class="card-actions">
            <button class="action-btn primary" type="button" @click="copyInstall(plugin)">
              <Copy :size="12" /> {{ t('market.copyInstall') }}
            </button>
            <a v-if="plugin.repo" class="action-btn" :href="plugin.repo" target="_blank" rel="noreferrer">
              <ExternalLink :size="12" /> {{ t('market.repo') }}
            </a>
            <a v-else-if="plugin.homepage" class="action-btn" :href="plugin.homepage" target="_blank" rel="noreferrer">
              <ExternalLink :size="12" /> {{ t('market.homepage') }}
            </a>
          </div>
        </article>
      </div>

      <button v-if="scope === 'all' && visiblePlugins.length < filtered.length" class="load-more" type="button" @click="pageSize += 24">
        {{ t('market.loadMore', { shown: visiblePlugins.length, total: filtered.length }) }}
      </button>
    </section>

    <div v-if="toast" class="market-toast">{{ toast }}</div>
  </div>
</template>

<script setup>
import { computed, onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { Copy, Download, ExternalLink, LayoutGrid, RefreshCw, Search, Sparkles, Star } from 'lucide-vue-next';
import { electronService } from '@/services/electron';

const { t } = useI18n();

const sources = ref([]);
const sourceId = ref('official');
const indexData = ref(null);
const favorites = ref([]);
const loading = ref(false);
const keyword = ref('');
const category = ref('');
const scope = ref('all');
const sortBy = ref('hot');
const pageSize = ref(24);
const toast = ref('');
let toastTimer = null;

const todayLabel = computed(() => new Date().toLocaleDateString('zh-CN', { month: 'long', day: 'numeric' }));
const fetchedLabel = computed(() => {
  if (!indexData.value?.fetchedAt) return '';
  return new Date(indexData.value.fetchedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
});

const allPlugins = computed(() => indexData.value?.plugins || []);

function heatOf(p) {
  return p.sortKeys?.github_stars || p.sortKeys?.stars || p.sortKeys?.recommended || 0;
}
function downloadsOf(p) {
  return p.sortKeys?.downloads_30d || 0;
}
function categoryLabel(key) {
  return indexData.value?.categories?.[key] || key || '';
}
function formatNum(n) {
  if (!n) return '';
  if (n >= 10000) return `${(n / 1000).toFixed(0)}k`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}
function initialOf(name) {
  return String(name || '?').replace(/^@/, '').charAt(0).toUpperCase();
}
const AVATAR_COLORS = [
  ['#5B8CFF', '#A56DFF'], ['#10B981', '#34D399'], ['#F59E0B', '#FB7185'],
  ['#06B6D4', '#3B82F6'], ['#8B5CF6', '#EC4899'], ['#F97316', '#FBBF24']
];
function avatarStyle(name) {
  let hash = 0;
  for (const ch of String(name || '')) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  const [a, b] = AVATAR_COLORS[hash % AVATAR_COLORS.length];
  return { background: `linear-gradient(135deg, ${a}, ${b})` };
}
function installCommand(p) {
  return `dsh plugin --profile desktop add ${p.name}`;
}
function visibleLabels(p) {
  return (p.labels || []).filter((l) => !l.startsWith('top-rank-') && !l.startsWith('random-')).slice(0, 3);
}
function labelClass(label) {
  if (label.includes('risk-low') || label.includes('verified')) return 'good';
  if (label.includes('risk-high') || label.includes('risk-critical')) return 'bad';
  return '';
}
function isFavorite(name) {
  return favorites.value.some((f) => f.name === name);
}

const topCategories = computed(() => {
  const counts = {};
  for (const p of allPlugins.value) {
    if (p.category) counts[p.category] = (counts[p.category] || 0) + 1;
  }
  return Object.entries(counts)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 12)
    .map(([key, count]) => ({ key, count, label: categoryLabel(key) }));
});

const sortOptions = computed(() => [
  { key: 'hot', label: t('market.sortHot') },
  { key: 'stars', label: t('market.sortStars') },
  { key: 'downloads', label: t('market.sortDownloads') },
  { key: 'new', label: t('market.sortNew') }
]);

const filtered = computed(() => {
  const base = scope.value === 'favorites'
    ? favorites.value.map((f) => allPlugins.value.find((p) => p.name === f.name) || {
      ...f, sortKeys: {}, category: f.category || '', labels: [], version: '', repo: '', homepage: ''
    })
    : allPlugins.value;
  const kw = keyword.value.trim().toLowerCase();
  const cat = scope.value === 'all' ? category.value : '';
  let list = base.filter((p) => {
    if (cat && p.category !== cat) return false;
    if (!kw) return true;
    return [p.name, p.title, p.description, p.author, ...(p.keywords || [])]
      .some((v) => String(v || '').toLowerCase().includes(kw));
  });
  const score = (p) => heatOf(p) + downloadsOf(p) * 3;
  list = [...list].sort((a, b) => {
    if (sortBy.value === 'stars') return heatOf(b) - heatOf(a);
    if (sortBy.value === 'downloads') return downloadsOf(b) - downloadsOf(a);
    if (sortBy.value === 'new') return (b.publishTimestamp || 0) - (a.publishTimestamp || 0);
    return score(b) - score(a);
  });
  return list;
});

const visiblePlugins = computed(() => filtered.value.slice(0, pageSize.value));

/** 每日精选：当天日期做种子，从热度前 400 中按分类多样性挑 8 个，次日自动轮换。 */
const dailyPicks = computed(() => {
  const pool = [...allPlugins.value]
    .filter((p) => p.description && heatOf(p) > 0)
    .sort((a, b) => heatOf(b) - heatOf(a))
    .slice(0, 400);
  if (!pool.length) return [];
  const now = new Date();
  const seed = now.getFullYear() * 10000 + (now.getMonth() + 1) * 100 + now.getDate();
  let rand = seed >>> 0;
  const nextRand = () => {
    rand = (rand * 1664525 + 1013904223) >>> 0;
    return rand / 4294967296;
  };
  const shuffled = [...pool].sort(() => nextRand() - 0.5);
  const picked = [];
  const usedCat = {};
  const usedName = new Set();
  for (const p of shuffled) {
    if (picked.length >= 8) break;
    const cat = p.category || '_';
    if ((usedCat[cat] || 0) >= 2) continue;
    if (usedName.has(p.name)) continue;
    usedCat[cat] = (usedCat[cat] || 0) + 1;
    usedName.add(p.name);
    picked.push(p);
  }
  return picked;
});

async function loadIndex(refresh = false) {
  loading.value = true;
  try {
    const data = await electronService.invoke('harness-market-get', { sourceId: sourceId.value, refresh });
    if (data) indexData.value = data;
  } finally {
    loading.value = false;
  }
}

async function switchSource(id) {
  if (id === sourceId.value) return;
  sourceId.value = id;
  category.value = '';
  pageSize.value = 24;
  indexData.value = null;
  await loadIndex();
}

async function toggleFavorite(plugin) {
  const item = {
    name: plugin.name,
    title: plugin.title || '',
    description: plugin.description || '',
    author: plugin.author || '',
    category: plugin.category || '',
    sourceId: sourceId.value
  };
  const list = await electronService.invoke('harness-market-favorite-toggle', item);
  if (Array.isArray(list)) favorites.value = list;
}

function showToast(msg) {
  toast.value = msg;
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toast.value = ''; }, 2200);
}

async function copyInstall(plugin) {
  const cmd = installCommand(plugin);
  try {
    await navigator.clipboard.writeText(cmd);
    showToast(t('market.copied') + ': ' + cmd);
  } catch (_e) {
    showToast(cmd);
  }
}

onMounted(async () => {
  const [srcs, favs] = await Promise.all([
    electronService.invoke('harness-market-sources'),
    electronService.invoke('harness-market-favorites')
  ]);
  if (Array.isArray(srcs)) sources.value = srcs;
  if (Array.isArray(favs)) favorites.value = favs;
  await loadIndex();
});
</script>

<style scoped>
.market-view {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 22px;
  padding: 16px 16px 28px;
}
.market-title-row {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
}
.market-title-row h2 {
  margin: 0;
  font-size: 18px;
  font-weight: 600;
  color: var(--text-primary);
}
.market-sub {
  margin: 4px 0 0;
  font-size: 12px;
  color: var(--text-tertiary);
}
.source-switch {
  display: flex;
  gap: 4px;
  padding: 3px;
  background: var(--bg-secondary);
  border: 1px solid var(--border-color);
  border-radius: 9px;
}
.source-tab {
  padding: 6px 12px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--text-secondary);
  font-size: 12.5px;
  cursor: pointer;
}
.source-tab.active {
  background: var(--bg-primary);
  color: var(--accent-color);
  font-weight: 600;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.06);
}
.market-controls {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-top: 14px;
  flex-wrap: wrap;
}
.market-search {
  display: flex;
  align-items: center;
  gap: 7px;
  flex: 1;
  min-width: 220px;
  padding: 8px 11px;
  border: 1px solid var(--border-color);
  border-radius: 8px;
  background: var(--bg-primary);
  color: var(--text-tertiary);
}
.market-search input {
  flex: 1;
  min-width: 0;
  border: none;
  outline: none;
  background: transparent;
  color: var(--text-primary);
  font-size: 13px;
}
.scope-switch {
  display: flex;
  gap: 3px;
  padding: 3px;
  border: 1px solid var(--border-color);
  border-radius: 8px;
  background: var(--bg-secondary);
}
.scope-switch button {
  display: flex;
  align-items: center;
  gap: 5px;
  padding: 5px 10px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--text-secondary);
  font-size: 12px;
  cursor: pointer;
}
.scope-switch button.active { background: var(--bg-primary); color: var(--text-primary); font-weight: 600; }
.count-pill {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 20px;
  padding: 1px 6px;
  border-radius: 10px;
  background: color-mix(in srgb, var(--accent-color) 12%, transparent);
  color: var(--accent-color);
  font-size: 11px;
  font-weight: 600;
}
.refresh-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 34px;
  height: 34px;
  border: 1px solid var(--border-color);
  border-radius: 8px;
  background: var(--bg-primary);
  color: var(--text-secondary);
  cursor: pointer;
}
.refresh-btn:hover { color: var(--accent-color); border-color: var(--accent-color); }
.spinning { animation: spin 0.9s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }
.market-warn, .market-loading {
  padding: 10px 12px;
  border-radius: 8px;
  font-size: 12px;
}
.market-warn { background: rgba(245, 158, 11, 0.1); color: #d97706; }
.market-loading { color: var(--text-tertiary); }

.section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 12px;
}
.section-title { display: flex; align-items: center; gap: 8px; color: var(--accent-color); }
.section-title h3 { margin: 0; font-size: 14.5px; font-weight: 600; color: var(--text-primary); }
.section-desc, .date-tag { font-size: 11.5px; color: var(--text-tertiary); }
.date-tag { padding: 2px 8px; border-radius: 10px; background: var(--bg-secondary); }
.daily-section, .catalog-section {
  padding: 16px;
  border: 1px solid var(--border-color);
  border-radius: 12px;
  background: var(--bg-primary);
}
.daily-grid, .plugin-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(290px, 1fr));
  gap: 12px;
}
.daily-card, .plugin-card {
  display: flex;
  flex-direction: column;
  gap: 9px;
  padding: 13px;
  border: 1px solid var(--border-color);
  border-radius: 10px;
  background: var(--bg-secondary);
  transition: border-color 0.15s, transform 0.15s;
}
.daily-card:hover, .plugin-card:hover {
  border-color: color-mix(in srgb, var(--accent-color) 45%, var(--border-color));
  transform: translateY(-1px);
}
.card-top { display: flex; align-items: center; gap: 9px; min-width: 0; }
.plugin-avatar {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  flex: 0 0 32px;
  border-radius: 8px;
  color: #fff;
  font-size: 14px;
  font-weight: 700;
}
.card-ident { flex: 1; min-width: 0; }
.card-name {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.card-pkg {
  font-size: 10.5px;
  color: var(--text-tertiary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.star-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  flex: 0 0 26px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--text-tertiary);
  cursor: pointer;
}
.star-btn:hover { background: var(--bg-hover); color: #e0a800; }
.star-btn.on { color: #e0a800; }
.card-desc {
  margin: 0;
  font-size: 12px;
  line-height: 1.55;
  color: var(--text-secondary);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  min-height: 37px;
}
.tag-row { display: flex; flex-wrap: wrap; gap: 5px; }
.cat-chip, .label-chip {
  padding: 2px 7px;
  border-radius: 10px;
  font-size: 10.5px;
  background: color-mix(in srgb, var(--accent-color) 10%, transparent);
  color: var(--accent-color);
}
.label-chip { background: var(--bg-primary); color: var(--text-tertiary); border: 1px solid var(--border-color); }
.label-chip.good { color: #059669; border-color: rgba(5, 150, 105, 0.3); }
.label-chip.bad { color: #dc2626; border-color: rgba(220, 38, 38, 0.3); }
.card-foot {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  margin-top: auto;
  font-size: 11px;
  color: var(--text-tertiary);
}
.author { max-width: 110px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.metric { display: inline-flex; align-items: center; gap: 3px; }
.version { margin-left: auto; font-family: ui-monospace, monospace; }
.copy-cmd {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  margin-left: auto;
  padding: 4px 8px;
  border: 1px solid var(--border-color);
  border-radius: 6px;
  background: var(--bg-primary);
  color: var(--text-secondary);
  font-size: 11px;
  cursor: pointer;
}
.copy-cmd:hover { color: var(--accent-color); border-color: var(--accent-color); }
.card-actions { display: flex; gap: 6px; padding-top: 2px; }
.action-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  flex: 1;
  padding: 6px 8px;
  border: 1px solid var(--border-color);
  border-radius: 7px;
  background: var(--bg-primary);
  color: var(--text-secondary);
  font-size: 11.5px;
  text-decoration: none;
  cursor: pointer;
}
.action-btn:hover { color: var(--accent-color); border-color: var(--accent-color); }
.action-btn.primary {
  background: color-mix(in srgb, var(--accent-color) 10%, transparent);
  border-color: color-mix(in srgb, var(--accent-color) 30%, transparent);
  color: var(--accent-color);
}
.category-row, .sort-row { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; margin-bottom: 12px; }
.cat-filter {
  padding: 5px 10px;
  border: 1px solid var(--border-color);
  border-radius: 14px;
  background: transparent;
  color: var(--text-secondary);
  font-size: 11.5px;
  cursor: pointer;
}
.cat-filter span { margin-left: 3px; font-size: 10px; color: var(--text-tertiary); }
.cat-filter.active { background: var(--accent-color); border-color: var(--accent-color); color: #fff; }
.cat-filter.active span { color: rgba(255, 255, 255, 0.75); }
.sort-row { padding-bottom: 10px; border-bottom: 1px solid var(--border-color); }
.sort-label { font-size: 11.5px; color: var(--text-tertiary); margin-right: 4px; }
.sort-btn {
  padding: 4px 9px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--text-secondary);
  font-size: 11.5px;
  cursor: pointer;
}
.sort-btn.active { color: var(--accent-color); background: color-mix(in srgb, var(--accent-color) 10%, transparent); font-weight: 600; }
.market-empty { padding: 36px 0; text-align: center; font-size: 13px; color: var(--text-tertiary); }
.load-more {
  display: block;
  margin: 16px auto 0;
  padding: 8px 20px;
  border: 1px solid var(--border-color);
  border-radius: 8px;
  background: var(--bg-secondary);
  color: var(--text-secondary);
  font-size: 12px;
  cursor: pointer;
}
.load-more:hover { color: var(--accent-color); border-color: var(--accent-color); }
.market-toast {
  position: fixed;
  bottom: 24px;
  left: 50%;
  transform: translateX(-50%);
  max-width: 80vw;
  padding: 9px 16px;
  border-radius: 8px;
  background: var(--text-primary);
  color: var(--bg-primary);
  font-size: 12px;
  z-index: 1000;
}
</style>
