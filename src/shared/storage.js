/**
 * Storage abstraction layer over chrome.storage.local.
 * Handles settings, novel context profiles, URL-to-novel bindings, and bounded LRU translation cache.
 */

import { DEFAULT_SETTINGS, STORAGE_KEYS } from './constants.js';

const MAX_CACHE_ENTRIES = 600;

function getStorageArea() {
  if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
    return chrome.storage.local;
  }
  throw new Error('chrome.storage.local is not available in this environment.');
}

export async function getSettings() {
  const area = getStorageArea();
  const data = await area.get(STORAGE_KEYS.SETTINGS);
  return { ...DEFAULT_SETTINGS, ...(data[STORAGE_KEYS.SETTINGS] || {}) };
}

export async function saveSettings(partial) {
  const area = getStorageArea();
  const current = await getSettings();
  const updated = { ...current, ...partial };
  await area.set({ [STORAGE_KEYS.SETTINGS]: updated });
  return updated;
}

export async function getNovels() {
  const area = getStorageArea();
  const data = await area.get(STORAGE_KEYS.NOVELS);
  return Array.isArray(data[STORAGE_KEYS.NOVELS]) ? data[STORAGE_KEYS.NOVELS] : [];
}

export async function saveNovel(novel) {
  const area = getStorageArea();
  const novels = await getNovels();
  const now = Date.now();
  const normalized = {
    id: novel.id || `novel_${now}_${Math.random().toString(36).slice(2, 8)}`,
    queryTitle: novel.queryTitle || novel.canonicalTitle || 'Truyện chưa đặt tên',
    canonicalTitle: novel.canonicalTitle || novel.queryTitle || 'Truyện chưa đặt tên',
    vietnameseTitle: novel.vietnameseTitle || '',
    genre: novel.genre || '',
    toneAndStyle: novel.toneAndStyle || '',
    summary: novel.summary || '',
    pronounRules: novel.pronounRules || '',
    characters: Array.isArray(novel.characters) ? novel.characters : [],
    glossary: Array.isArray(novel.glossary) ? novel.glossary : [],
    sources: Array.isArray(novel.sources) ? novel.sources : [],
    searchQueries: Array.isArray(novel.searchQueries) ? novel.searchQueries : [],
    updatedAt: now,
    createdAt: novel.createdAt || now
  };

  const idx = novels.findIndex((n) => n.id === normalized.id);
  if (idx >= 0) {
    novels[idx] = normalized;
  } else {
    novels.unshift(normalized);
  }
  await area.set({ [STORAGE_KEYS.NOVELS]: novels });
  return normalized;
}

export async function deleteNovel(novelId) {
  const area = getStorageArea();
  const novels = await getNovels();
  const filtered = novels.filter((n) => n.id !== novelId);
  await area.set({ [STORAGE_KEYS.NOVELS]: filtered });

  const settings = await getSettings();
  if (settings.activeNovelId === novelId) {
    await saveSettings({ activeNovelId: null });
  }

  // Remove stale site bindings
  const bindings = await getSiteBindings();
  let changed = false;
  for (const key of Object.keys(bindings)) {
    if (bindings[key] === novelId) {
      delete bindings[key];
      changed = true;
    }
  }
  if (changed) {
    await area.set({ [STORAGE_KEYS.SITE_BINDINGS]: bindings });
  }
  return filtered;
}

/**
 * Extracts a stable novel-level URL prefix so chapters of the same novel
 * on sites like novelfire.net/book/shadow-slave/chapter-102 auto-match.
 */
export function computeSitePattern(rawUrl) {
  try {
    const url = new URL(rawUrl);
    const segments = url.pathname.split('/').filter(Boolean);
    // Keep up to the first 2 non-chapter path segments if present
    const novelSegments = [];
    for (const seg of segments) {
      if (/^(chapter|ch|chap|chuong|c|ep|episode|part|vol|volume)[-_]?\d+/i.test(seg)) {
        break;
      }
      if (/^\d+$/.test(seg) && novelSegments.length > 0) {
        break;
      }
      novelSegments.push(seg);
      if (novelSegments.length >= 2) break;
    }
    return novelSegments.length > 0
      ? `${url.hostname}/${novelSegments.join('/')}`
      : url.hostname;
  } catch {
    return '';
  }
}

export async function getSiteBindings() {
  const area = getStorageArea();
  const data = await area.get(STORAGE_KEYS.SITE_BINDINGS);
  return data[STORAGE_KEYS.SITE_BINDINGS] || {};
}

export async function bindSiteToNovel(rawUrl, novelId) {
  const pattern = computeSitePattern(rawUrl);
  if (!pattern) return {};
  const area = getStorageArea();
  const bindings = await getSiteBindings();
  if (novelId) {
    bindings[pattern] = novelId;
  } else {
    delete bindings[pattern];
  }
  await area.set({ [STORAGE_KEYS.SITE_BINDINGS]: bindings });
  return bindings;
}

export async function resolveNovelForUrl(rawUrl) {
  const [novels, settings, bindings] = await Promise.all([
    getNovels(),
    getSettings(),
    getSiteBindings()
  ]);
  const pattern = computeSitePattern(rawUrl);
  const boundId = pattern ? bindings[pattern] : null;
  const targetId = boundId || settings.activeNovelId;
  const activeNovel = novels.find((n) => n.id === targetId) || null;
  const auth = await getSanitizedAuthForUrl(settings.dbApiUrl);
  return {
    settings,
    novels,
    activeNovel,
    sitePattern: pattern,
    isSiteBound: Boolean(boundId && activeNovel),
    auth
  };
}

/**
 * Normalizes a Bridge Server URL into a stable origin key for session isolation
 * (Local localhost:3845 vs Cloud HTTPS servers never share tokens).
 */
export function normalizeOriginKey(rawUrl) {
  const input = String(rawUrl || '').trim() || DEFAULT_SETTINGS.dbApiUrl;
  try {
    const parsed = new URL(input);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return new URL(DEFAULT_SETTINGS.dbApiUrl).origin;
    }
    return parsed.origin.toLowerCase();
  } catch {
    return new URL(DEFAULT_SETTINGS.dbApiUrl).origin;
  }
}

/**
 * Pure helper to determine whether a stored session record is still valid (non-expired token).
 */
export function isAuthSessionRecordValid(record, now = Date.now()) {
  if (!record || typeof record.token !== 'string' || !record.token.trim()) return false;
  if (record.expiresAt) {
    const exp = Date.parse(record.expiresAt);
    if (Number.isFinite(exp) && exp <= now) return false;
  }
  return true;
}

export function isAdminRoleClient(role) {
  const r = String(role || '').trim().toLowerCase();
  return r === 'admin' || r === 'super_admin';
}

export const ENTITLEMENTS_TTL_MS = 5 * 60 * 1000;

export function isSuperAdminRoleClient(role) {
  return String(role || '').trim().toLowerCase() === 'super_admin';
}

/**
 * Pure helper to check whether a feature flag is enabled for the current session.
 * - Guest mode (!loggedIn) always keeps all local features enabled with 0 server calls.
 * - Admin / Super Admin bypasses feature gates.
 */
export function isFeatureEnabledClient(auth, flagKey, now = Date.now()) {
  if (!auth || !auth.loggedIn) return true;
  if (auth.isAdmin || auth.isSuperAdmin || isAdminRoleClient(auth.user?.role)) return true;
  if (!flagKey) return true;
  const entry = auth.features?.[flagKey];
  if (entry === undefined || entry === null) return true;
  if (typeof entry === 'boolean') return entry;
  if (typeof entry === 'object') {
    const exp = entry.expiresAt || entry.expires_at;
    if (exp) {
      const expMs = Date.parse(exp);
      if (Number.isFinite(expMs) && expMs <= now) {
        return entry.baseEnabled !== undefined ? Boolean(entry.baseEnabled) : true;
      }
    }
    return Boolean(entry.enabled);
  }
  return Boolean(entry);
}

export function isEntitlementsStale(auth, now = Date.now()) {
  if (!auth || !auth.loggedIn) return false;
  if (!auth.updatedAt) return true;
  return now - Number(auth.updatedAt) > ENTITLEMENTS_TTL_MS;
}

/**
 * Pure projection helper that strips Bearer token before sharing auth state with UI/Content scripts.
 */
export function projectSanitizedAuth(record, serverOrigin, now = Date.now()) {
  if (!isAuthSessionRecordValid(record, now)) {
    return {
      loggedIn: false,
      tier: 'guest',
      isAdmin: false,
      isSuperAdmin: false,
      user: null,
      permissions: [],
      features: {},
      storagePlan: null,
      updatedAt: 0,
      serverOrigin
    };
  }
  const u = record.user || null;
  const role = u?.role || 'user';
  return {
    loggedIn: true,
    tier: 'member',
    isAdmin: isAdminRoleClient(role),
    isSuperAdmin: isSuperAdminRoleClient(role),
    user: u
      ? {
          id: u.id,
          username: u.username,
          email: u.email,
          display_name: u.display_name || u.username,
          role,
          plan_code: u.plan_code || 'standard',
          plan_expires_at: u.plan_expires_at || null
        }
      : null,
    permissions: Array.isArray(record.permissions) ? [...record.permissions] : [],
    features: record.features && typeof record.features === 'object' ? { ...record.features } : {},
    storagePlan: record.storagePlan && typeof record.storagePlan === 'object' ? { ...record.storagePlan } : null,
    updatedAt: Number(record.updatedAt || 0),
    expiresAt: record.expiresAt || null,
    serverOrigin
  };
}

export async function getAllAuthSessions() {
  const area = getStorageArea();
  const data = await area.get(STORAGE_KEYS.AUTH_SESSIONS);
  return data[STORAGE_KEYS.AUTH_SESSIONS] && typeof data[STORAGE_KEYS.AUTH_SESSIONS] === 'object'
    ? data[STORAGE_KEYS.AUTH_SESSIONS]
    : {};
}

export async function getAuthSessionForUrl(apiBaseUrl) {
  const origin = normalizeOriginKey(apiBaseUrl);
  const all = await getAllAuthSessions();
  const rec = all[origin] || null;
  if (!isAuthSessionRecordValid(rec)) {
    return null;
  }
  return { ...rec, serverOrigin: origin };
}

export async function getSanitizedAuthForUrl(apiBaseUrl) {
  const origin = normalizeOriginKey(apiBaseUrl);
  const all = await getAllAuthSessions();
  return projectSanitizedAuth(all[origin] || null, origin);
}

export async function saveAuthSessionForUrl(
  apiBaseUrl,
  { token, expiresAt = null, user = null, permissions = null, features = null, storagePlan = null }
) {
  const origin = normalizeOriginKey(apiBaseUrl);
  const area = getStorageArea();
  const all = await getAllAuthSessions();
  const prev = all[origin] || {};
  all[origin] = {
    token: String(token || '').trim(),
    expiresAt: expiresAt || null,
    user: user
      ? {
          id: user.id,
          username: user.username,
          email: user.email,
          display_name: user.display_name || user.username,
          role: user.role || 'user',
          plan_code: user.plan_code || 'standard',
          plan_expires_at: user.plan_expires_at || null
        }
      : null,
    permissions: Array.isArray(permissions) ? permissions : Array.isArray(prev.permissions) ? prev.permissions : [],
    features:
      features && typeof features === 'object'
        ? features
        : prev.features && typeof prev.features === 'object'
          ? prev.features
          : {},
    storagePlan:
      storagePlan && typeof storagePlan === 'object'
        ? storagePlan
        : prev.storagePlan && typeof prev.storagePlan === 'object'
          ? prev.storagePlan
          : null,
    updatedAt: Date.now()
  };
  await area.set({ [STORAGE_KEYS.AUTH_SESSIONS]: all });
  return projectSanitizedAuth(all[origin], origin);
}

export async function clearAuthSessionForUrl(apiBaseUrl) {
  const origin = normalizeOriginKey(apiBaseUrl);
  const area = getStorageArea();
  const all = await getAllAuthSessions();
  if (all[origin]) {
    delete all[origin];
    await area.set({ [STORAGE_KEYS.AUTH_SESSIONS]: all });
  }
  return projectSanitizedAuth(null, origin);
}

/**
 * Simple deterministic string hash for paragraph cache keys.
 */
export function hashString(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

export function buildCacheKey({ text, sourceLang, targetLang, novelId, novelUpdatedAt, style }) {
  return hashString(`${sourceLang}|${targetLang}|${novelId || 'none'}|${novelUpdatedAt || 0}|${style}|${text}`);
}

export async function getCachedTranslations(keys) {
  const area = getStorageArea();
  const data = await area.get(STORAGE_KEYS.TRANSLATION_CACHE);
  const cache = data[STORAGE_KEYS.TRANSLATION_CACHE] || {};
  const hits = {};
  for (const k of keys) {
    if (cache[k] && typeof cache[k].t === 'string') {
      hits[k] = cache[k].t;
    }
  }
  return hits;
}

export async function putCachedTranslations(entries) {
  if (!entries || Object.keys(entries).length === 0) return;
  const area = getStorageArea();
  const data = await area.get(STORAGE_KEYS.TRANSLATION_CACHE);
  const cache = data[STORAGE_KEYS.TRANSLATION_CACHE] || {};
  const now = Date.now();
  for (const [k, translated] of Object.entries(entries)) {
    cache[k] = { t: translated, ts: now };
  }

  // Prune oldest entries if exceeding limit
  const allKeys = Object.keys(cache);
  if (allKeys.length > MAX_CACHE_ENTRIES) {
    allKeys
      .sort((a, b) => (cache[a].ts || 0) - (cache[b].ts || 0))
      .slice(0, allKeys.length - MAX_CACHE_ENTRIES)
      .forEach((k) => delete cache[k]);
  }
  await area.set({ [STORAGE_KEYS.TRANSLATION_CACHE]: cache });
}

const MAX_MANGA_CHAPTER_CACHE = 5;

export async function getMangaChapterCache(chapterUrl) {
  if (!chapterUrl) return null;
  const area = getStorageArea();
  const data = await area.get(STORAGE_KEYS.MANGA_CHAPTER_CACHE);
  const cache = data[STORAGE_KEYS.MANGA_CHAPTER_CACHE] || {};
  const key = hashString(chapterUrl.split('#')[0]);
  const entry = cache[key];
  if (!entry || !entry.images) return null;
  return entry;
}

export async function saveMangaChapterCache(chapterUrl, imagesMap) {
  if (!chapterUrl || !imagesMap) return;
  const area = getStorageArea();
  const data = await area.get(STORAGE_KEYS.MANGA_CHAPTER_CACHE);
  const cache = data[STORAGE_KEYS.MANGA_CHAPTER_CACHE] || {};
  const key = hashString(chapterUrl.split('#')[0]);
  cache[key] = {
    url: chapterUrl.split('#')[0],
    images: imagesMap,
    ts: Date.now()
  };

  const keys = Object.keys(cache);
  if (keys.length > MAX_MANGA_CHAPTER_CACHE) {
    keys
      .sort((a, b) => (cache[a].ts || 0) - (cache[b].ts || 0))
      .slice(0, keys.length - MAX_MANGA_CHAPTER_CACHE)
      .forEach((k) => delete cache[k]);
  }
  await area.set({ [STORAGE_KEYS.MANGA_CHAPTER_CACHE]: cache });
}

export async function clearTranslationCache() {
  const area = getStorageArea();
  await area.set({
    [STORAGE_KEYS.TRANSLATION_CACHE]: {},
    [STORAGE_KEYS.MANGA_CHAPTER_CACHE]: {}
  });
}
