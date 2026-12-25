/**
 * DeepSeek Harness 插件市场只读浏览：拉取公开 format 1 索引、精简并本地缓存。
 * 只做浏览与收藏，不执行任何安装或修改本机 DSH 环境。
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { getDataDir } from '../config.js';

export const MARKET_SOURCES = {
  official: {
    id: 'official',
    name: '官方社区目录',
    url: 'https://cdn.jsdelivr.net/npm/dsh-plugin-catalog/index.json',
    note: 'Awesome DSH Plugin 社区精选，含 GitHub Star 与近 30 天下载量'
  },
  curated: {
    id: 'curated',
    name: 'DSH.SO 精选榜单',
    url: 'https://cdn.dsh.so/market/top-rank.json',
    note: '六榜各前 200，带安全等级与安装验证标签'
  }
};

const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 30000;

function marketDir() {
  const base = getDataDir() || path.join(os.homedir(), '.ohino-harness-market');
  return path.join(base, 'harness-market');
}

function cachePath(sourceId) {
  return path.join(marketDir(), `${sourceId}.json`);
}

function favoritesPath() {
  return path.join(marketDir(), 'favorites.json');
}

function ensureDir() {
  fs.mkdirSync(marketDir(), { recursive: true });
}

function localText(value, lang = 'zh') {
  if (!value) return '';
  if (typeof value === 'string') return value;
  return value[lang] || value.zh || value.en || Object.values(value)[0] || '';
}

function compactIcon(icon) {
  if (typeof icon === 'string' && icon.startsWith('https://') && icon.length < 600) return icon;
  return '';
}

/** 只保留浏览所需字段，避免把 8~20 MB 的完整版本历史搬进渲染进程。 */
function compactIndex(raw, source) {
  const metadata = raw.metadata || {};
  const categories = {};
  for (const [key, value] of Object.entries(metadata.categories || {})) {
    categories[key] = localText(value?.title);
  }
  const sortKeys = {};
  for (const [key, value] of Object.entries(metadata.sortKeys || {})) {
    sortKeys[key] = { title: localText(value?.title), order: value?.order || 'desc' };
  }
  const plugins = (raw.plugins || []).map((p) => {
    const latest = p.versions?.[0] || {};
    return {
      name: p.name,
      title: localText(p.title),
      description: localText(p.description),
      author: p.author || '',
      icon: compactIcon(p.icon),
      homepage: p.homepage || '',
      repo: p.repository?.url || '',
      category: p.metadata?.category || '',
      labels: p.metadata?.labels || [],
      keywords: p.metadata?.keywords || [],
      sortKeys: p.metadata?.sortKeys || {},
      version: latest.version || '',
      enginesDsh: latest.engines?.dsh || '',
      publishTimestamp: latest.publishTimestamp || 0,
      sourceType: latest.source?.type || ''
    };
  });
  return {
    sourceId: source.id,
    sourceName: source.name,
    sourceUrl: source.url,
    title: localText(raw.title) || source.name,
    description: localText(raw.description),
    categories,
    sortKeys,
    plugins,
    fetchedAt: Date.now()
  };
}

function readCache(sourceId) {
  try {
    const data = JSON.parse(fs.readFileSync(cachePath(sourceId), 'utf8'));
    if (data && Array.isArray(data.plugins)) return data;
  } catch (_e) { /* 缓存不存在或损坏时重新拉取 */ }
  return null;
}

function writeCache(sourceId, data) {
  try {
    ensureDir();
    fs.writeFileSync(cachePath(sourceId), JSON.stringify(data), 'utf8');
  } catch (e) {
    console.error('[Market] 缓存写入失败:', e.message);
  }
}

export async function fetchMarketIndex(sourceId = 'official', options = {}) {
  const source = MARKET_SOURCES[sourceId] || MARKET_SOURCES.official;
  const cached = readCache(source.id);
  const age = cached ? Date.now() - cached.fetchedAt : Infinity;
  if (!options.refresh && cached && age < CACHE_TTL_MS) {
    return { ...cached, stale: false, fromCache: true };
  }

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    let resp;
    try {
      resp = await fetch(source.url, { signal: controller.signal });
    } finally {
      clearTimeout(timer);
    }
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const raw = await resp.json();
    if (raw?.format !== 1 || !Array.isArray(raw.plugins)) {
      throw new Error('索引格式不是 format 1');
    }
    const compacted = compactIndex(raw, source);
    writeCache(source.id, compacted);
    return { ...compacted, stale: false, fromCache: false };
  } catch (e) {
    console.error(`[Market] 拉取 ${source.id} 失败:`, e.message);
    if (cached) return { ...cached, stale: true, fromCache: true, error: e.message };
    return {
      sourceId: source.id,
      sourceName: source.name,
      sourceUrl: source.url,
      title: source.name,
      description: '',
      categories: {},
      sortKeys: {},
      plugins: [],
      fetchedAt: 0,
      stale: false,
      fromCache: false,
      error: e.message
    };
  }
}

export function loadMarketFavorites() {
  try {
    const data = JSON.parse(fs.readFileSync(favoritesPath(), 'utf8'));
    return Array.isArray(data) ? data : [];
  } catch (_e) {
    return [];
  }
}

export function toggleMarketFavorite(item) {
  if (!item?.name) return loadMarketFavorites();
  const list = loadMarketFavorites();
  const idx = list.findIndex((x) => x.name === item.name);
  if (idx >= 0) list.splice(idx, 1);
  else {
    list.unshift({
      name: item.name,
      title: item.title || '',
      description: item.description || '',
      author: item.author || '',
      category: item.category || '',
      sourceId: item.sourceId || 'official',
      addedAt: Date.now()
    });
  }
  try {
    ensureDir();
    fs.writeFileSync(favoritesPath(), JSON.stringify(list), 'utf8');
  } catch (e) {
    console.error('[Market] 收藏写入失败:', e.message);
  }
  return list;
}
