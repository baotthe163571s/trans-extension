/**
 * NovelLens AI — Manifest V3 Background Service Worker.
 * Coordinates Gemini API calls (keeping API key isolated from page scripts),
 * manages storage, translation caching, context menus, and keyboard shortcuts.
 */

import { ACTIONS } from '../shared/constants.js';
import {
  bindSiteToNovel,
  buildCacheKey,
  clearTranslationCache,
  deleteNovel,
  getCachedTranslations,
  getNovels,
  getSettings,
  putCachedTranslations,
  resolveNovelForUrl,
  saveNovel,
  saveSettings
} from '../shared/storage.js';
import {
  fetchAvailableModels,
  researchNovelContext,
  translateParagraphBatch
} from '../shared/gemini-client.js';

// Register right-click context menu on install/update
chrome.runtime.onInstalled.addListener(() => {
  try {
    chrome.contextMenus.removeAll(() => {
      chrome.contextMenus.create({
        id: 'novellens-translate-selection',
        title: 'Dịch đoạn này bằng NovelLens AI',
        contexts: ['selection']
      });
    });
  } catch (err) {
    console.warn('[NovelLens] Context menu setup skipped:', err);
  }
});

// Handle context menu click
chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === 'novellens-translate-selection' && tab?.id && info.selectionText) {
    chrome.tabs
      .sendMessage(tab.id, {
        action: ACTIONS.CONTENT_TRANSLATE_SELECTION,
        text: info.selectionText
      })
      .catch(() => {});
  }
});

// Handle keyboard shortcut (Alt+Shift+T)
chrome.commands.onCommand.addListener(async (command) => {
  if (command !== 'toggle-translate') return;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) return;
  chrome.tabs
    .sendMessage(tab.id, { action: ACTIONS.CONTENT_START_TRANSLATE, toggle: true })
    .catch(() => {});
});

async function handleResearchNovel(payload) {
  const settings = await getSettings();
  const apiKey = payload.apiKey || settings.apiKey;
  const model = payload.model || settings.researchModel || settings.model;
  const sourceLang = payload.sourceLang || settings.sourceLang;
  const targetLang = payload.targetLang || settings.targetLang;
  const useSearchGrounding =
    typeof payload.useSearchGrounding === 'boolean'
      ? payload.useSearchGrounding
      : settings.useSearchGrounding;

  const profileData = await researchNovelContext({
    apiKey,
    model,
    title: payload.title,
    sourceLang,
    targetLang,
    useSearchGrounding
  });

  // Merge with existing novel if updating one
  const saved = await saveNovel({
    ...profileData,
    id: payload.existingId || undefined
  });

  await saveSettings({ activeNovelId: saved.id });
  if (payload.pageUrl) {
    await bindSiteToNovel(payload.pageUrl, saved.id);
  }

  return { novel: saved, grounded: profileData.grounded };
}

async function handleTranslateBatch(payload, sender) {
  const pageUrl = payload.pageUrl || sender?.tab?.url || '';
  const { settings, activeNovel } = await resolveNovelForUrl(pageUrl);

  const novelProfile =
    payload.novelId === null
      ? null
      : payload.novelProfile || activeNovel;

  const sourceLang = payload.sourceLang || settings.sourceLang;
  const targetLang = payload.targetLang || settings.targetLang;
  const styleId = payload.translationStyle || settings.translationStyle;
  const model = payload.model || settings.model;
  const customInstructions = settings.customInstructions || '';
  const paragraphs = Array.isArray(payload.paragraphs) ? payload.paragraphs : [];

  if (paragraphs.length === 0) {
    return { translations: {}, fromCacheCount: 0, apiCount: 0 };
  }

  // Check cache first (unless explicitly bypassed)
  const keyById = {};
  for (const p of paragraphs) {
    keyById[String(p.id)] = buildCacheKey({
      text: p.text,
      sourceLang,
      targetLang,
      novelId: novelProfile?.id || 'none',
      novelUpdatedAt: novelProfile?.updatedAt || 0,
      style: styleId
    });
  }

  const cachedHits = payload.bypassCache
    ? {}
    : await getCachedTranslations(Object.values(keyById));

  const translations = {};
  const uncached = [];
  let fromCacheCount = 0;

  for (const p of paragraphs) {
    const id = String(p.id);
    const cacheKey = keyById[id];
    if (cachedHits[cacheKey]) {
      translations[id] = cachedHits[cacheKey];
      fromCacheCount++;
    } else {
      uncached.push({ id, text: p.text });
    }
  }

  if (uncached.length > 0) {
    const freshMap = await translateParagraphBatch({
      apiKey: settings.apiKey,
      model,
      paragraphs: uncached,
      sourceLang,
      targetLang,
      novelProfile,
      styleId,
      customInstructions,
      previousContext: payload.previousContext || []
    });

    const toCache = {};
    for (const p of uncached) {
      const translated = freshMap[p.id];
      if (typeof translated === 'string' && translated.length > 0) {
        translations[p.id] = translated;
        toCache[keyById[p.id]] = translated;
      }
    }
    await putCachedTranslations(toCache);
  }

  return {
    translations,
    fromCacheCount,
    apiCount: uncached.length,
    usedNovelTitle: novelProfile ? novelProfile.canonicalTitle : null
  };
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const { action, payload = {} } = message || {};

  (async () => {
    switch (action) {
      case ACTIONS.GET_STATE_FOR_URL: {
        const url = payload.url || sender?.tab?.url || '';
        const state = await resolveNovelForUrl(url);
        return { ok: true, data: state };
      }

      case ACTIONS.SAVE_SETTINGS: {
        const updated = await saveSettings(payload);
        return { ok: true, data: updated };
      }

      case ACTIONS.SAVE_NOVEL: {
        const saved = await saveNovel(payload.novel || payload);
        if (payload.setActive) {
          await saveSettings({ activeNovelId: saved.id });
        }
        if (payload.bindUrl) {
          await bindSiteToNovel(payload.bindUrl, saved.id);
        }
        const novels = await getNovels();
        return { ok: true, data: { novel: saved, novels } };
      }

      case ACTIONS.DELETE_NOVEL: {
        const novels = await deleteNovel(payload.novelId);
        return { ok: true, data: { novels } };
      }

      case ACTIONS.BIND_SITE_TO_NOVEL: {
        await bindSiteToNovel(payload.url, payload.novelId);
        if (payload.novelId) {
          await saveSettings({ activeNovelId: payload.novelId });
        }
        const state = await resolveNovelForUrl(payload.url);
        return { ok: true, data: state };
      }

      case ACTIONS.RESEARCH_NOVEL: {
        const result = await handleResearchNovel(payload);
        return { ok: true, data: result };
      }

      case ACTIONS.TRANSLATE_BATCH: {
        const result = await handleTranslateBatch(payload, sender);
        return { ok: true, data: result };
      }

      case ACTIONS.FETCH_MODELS: {
        const settings = await getSettings();
        const key = payload.apiKey || settings.apiKey;
        const models = await fetchAvailableModels(key);
        return { ok: true, data: { models } };
      }

      case ACTIONS.TEST_API_KEY: {
        const models = await fetchAvailableModels(payload.apiKey);
        return { ok: true, data: { valid: true, modelCount: models.length, models } };
      }

      case ACTIONS.CLEAR_CACHE: {
        await clearTranslationCache();
        return { ok: true, data: { cleared: true } };
      }

      default:
        return { ok: false, error: `Unknown action: ${action}` };
    }
  })()
    .then(sendResponse)
    .catch((err) => {
      console.error('[NovelLens SW Error]', action, err);
      sendResponse({ ok: false, error: err?.message || 'Lỗi không xác định từ Service Worker.' });
    });

  // Keep message channel open for async response
  return true;
});
