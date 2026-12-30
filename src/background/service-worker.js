/**
 * NovelLens AI — Manifest V3 Background Service Worker.
 * Coordinates Gemini API calls (keeping API key isolated from page scripts),
 * manages storage, translation caching, context menus, and keyboard shortcuts.
 */

import { ACTIONS, DEFAULT_CLOUD_DB_API_URL, STORAGE_KEYS } from '../shared/constants.js';
import {
  bindSiteToNovel,
  buildCacheKey,
  clearAuthSessionForUrl,
  clearTranslationCache,
  deleteNovel,
  getAuthSessionForUrl,
  getCachedTranslations,
  getMangaChapterCache,
  getNovels,
  getSanitizedAuthForUrl,
  getSettings,
  isEntitlementsStale,
  isFeatureEnabledClient,
  normalizeOriginKey,
  putCachedTranslations,
  resolveNovelForUrl,
  saveAuthSessionForUrl,
  saveMangaChapterCache,
  saveNovel,
  saveSettings
} from '../shared/storage.js';
import {
  fetchAvailableModels,
  researchNovelContext,
  translateParagraphBatch
} from '../shared/gemini-client.js';
import { extractNormalizedDomain } from '../shared/dom-utils.js';
import {
  MangaTranslatorPipeline,
  parseMangaBatchResponse,
  extractCompletedImagesFromStream,
  filterRegionsByOutsideBubbleSetting
} from '../manga/pipeline.js';
import {
  planVerticalSlices,
  remapSliceRegionsToFullImage,
  deduplicateOverlappingRegions
} from '../manga/slicer.js';
import {
  checkDbHealth,
  deleteChapterInDb,
  deleteReadHistoryInDb,
  fetchMyEntitlements,
  getAdminOverviewInDb,
  getAuthMe,
  getChapterByIdInDb,
  listChaptersInDb,
  listReadHistoryInDb,
  listResumeHistoryInDb,
  listStoriesInDb,
  loginAuth,
  logoutAuth,
  lookupChapterInDb,
  registerAuth,
  saveChapterToDb,
  toggleFeatureFlagInDb,
  updateAuthProfile,
  updateChapterInDb,
  upsertReadHistoryInDb
} from '../shared/db-client.js';
import {
  extractStoryMetadata,
  buildNovelOverlayPayload,
  matchNovelOverlayToItems,
  buildMangaOverlayPayload,
  matchMangaOverlayToImages
} from '../shared/story-metadata.js';
import { installHiddenRafKeepAlive } from '../shared/hidden-raf-patch.js';
import { pcm16Base64ToWavDataUrl } from '../shared/tts-utils.js';

// Register right-click context menus & run one-time settings migration on install/update
chrome.runtime.onInstalled.addListener(() => {
  try {
    chrome.contextMenus.removeAll(() => {
      chrome.contextMenus.create({
        id: 'novellens-translate-selection',
        title: 'Dịch đoạn này bằng NovelLens AI',
        contexts: ['selection']
      });
      chrome.contextMenus.create({
        id: 'novellens-translate-single-image',
        title: 'Dịch lại ảnh truyện này bằng NovelLens AI',
        contexts: ['image']
      });
    });
  } catch (err) {
    console.warn('[NovelLens] Context menu setup skipped:', err);
  }

  // One-time settings upgrade: preserve auto-translate with Gemini ON by default
  // and migrate untouched legacy localhost installs to the Cloud server default.
  (async () => {
    try {
      const stored = await chrome.storage.local.get(STORAGE_KEYS.SETTINGS);
      const raw = stored?.[STORAGE_KEYS.SETTINGS];
      if (!raw || typeof raw !== 'object') return;
      if (Number(raw.settingsSchemaVersion || 0) >= 2) return;

      const patch = { settingsSchemaVersion: 2 };
      if (!raw.autoTranslateApi) {
        patch.autoTranslateGemini = true;
      }
      patch.mangaAutoTranslateGemini = true;
      if (!raw.dbApiUrl || raw.dbApiUrl === 'http://localhost:3845') {
        patch.dbPreset = 'cloud';
        patch.dbApiUrl = DEFAULT_CLOUD_DB_API_URL;
        patch.dbCloudUrl = raw.dbCloudUrl || DEFAULT_CLOUD_DB_API_URL;
      }
      await saveSettings(patch);
    } catch {
      // Non-critical migration failure
    }
  })();
});

// Background-managed Manga chapter jobs (immune to Chrome background tab throttling)
const activeMangaJobs = new Map();

const MAX_DEBUG_LOGS = 200;
let debugLogQueue = Promise.resolve();

function appendDebugLog(stage, detail = '') {
  const ts = new Date().toISOString().slice(11, 23); // HH:MM:SS.mmm
  const text = typeof detail === 'string' ? detail : JSON.stringify(detail);
  const line = `[${ts}] [${stage}] ${text}`;
  debugLogQueue = debugLogQueue
    .then(async () => {
      const stored = await chrome.storage.local.get(STORAGE_KEYS.DEBUG_LOGS);
      const list = Array.isArray(stored[STORAGE_KEYS.DEBUG_LOGS]) ? stored[STORAGE_KEYS.DEBUG_LOGS] : [];
      list.push(line);
      if (list.length > MAX_DEBUG_LOGS) {
        list.splice(0, list.length - MAX_DEBUG_LOGS);
      }
      await chrome.storage.local.set({ [STORAGE_KEYS.DEBUG_LOGS]: list });
    })
    .catch(() => {});
}

async function getDebugLogs() {
  await debugLogQueue;
  const stored = await chrome.storage.local.get(STORAGE_KEYS.DEBUG_LOGS);
  return Array.isArray(stored[STORAGE_KEYS.DEBUG_LOGS]) ? stored[STORAGE_KEYS.DEBUG_LOGS] : [];
}

async function clearDebugLogs() {
  await debugLogQueue;
  await chrome.storage.local.set({ [STORAGE_KEYS.DEBUG_LOGS]: [] });
}

// Zero-quota Domain Change Guard: pauses auto-translate when switching to a different website
async function checkDomainChangeGuard(tabId, rawUrl) {
  // Never interrupt an active background Manga translation job when user switches tabs!
  for (const job of activeMangaJobs.values()) {
    if (job.running) return;
  }

  const newDomain = extractNormalizedDomain(rawUrl);
  if (!newDomain) return;

  const settings = await getSettings();
  const isMangaMode = settings.readerType === 'manga';
  const guardEnabled = isMangaMode
    ? settings.mangaAutoDisableOnDomainChange !== false
    : settings.autoDisableOnDomainChange !== false;

  if (!guardEnabled) return;
  if (!settings.activeReadingDomain) return;
  if (newDomain === settings.activeReadingDomain) return;
  // Never pause Web Novel auto-translation when Hands-Free Audiobook Auto-Next Chapter is ON
  // so users can switch to work tabs while background chapters keep translating & reading!
  if (!isMangaMode && settings.ttsAutoNextChapter) return;

  if (isMangaMode) {
    if (settings.mangaPaused) return;

    const note = `Tự động tạm dừng dịch truyện tranh khi đổi web (${settings.activeReadingDomain} → ${newDomain})`;
    await saveSettings({
      mangaPaused: true,
      lastAutoDisableNote: note
    });
  } else {
    if (settings.webNovelPaused) return;

    const note = `Tự động tạm dừng dịch khi đổi web truyện (${settings.activeReadingDomain} → ${newDomain})`;
    await saveSettings({
      webNovelPaused: true,
      lastAutoDisableNote: note
    });
  }

  // Broadcast toolbar refresh to ALL open tabs so both the new tab AND the previous reading tab
  // immediately hide the floating toolbar and sync webNovelPaused/mangaPaused!
  try {
    const allTabs = await chrome.tabs.query({ url: ['http://*/*', 'https://*/*'] });
    for (const t of allTabs) {
      if (t?.id) {
        chrome.tabs.sendMessage(t.id, { action: ACTIONS.CONTENT_UPDATE_TOOLBAR }).catch(() => {});
      }
    }
  } catch {
    if (tabId) {
      chrome.tabs.sendMessage(tabId, { action: ACTIONS.CONTENT_UPDATE_TOOLBAR }).catch(() => {});
    }
  }
}

chrome.tabs.onActivated.addListener(async ({ tabId }) => {
  try {
    const tab = await chrome.tabs.get(tabId);
    if (tab?.url) {
      await checkDomainChangeGuard(tabId, tab.url);
    }
  } catch {
    // ignore closed/restricted tabs
  }
});

chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  if (changeInfo.url && tab?.active) {
    await checkDomainChangeGuard(tabId, changeInfo.url);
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
  } else if (info.menuItemId === 'novellens-translate-single-image' && tab?.id && info.srcUrl) {
    chrome.tabs
      .sendMessage(tab.id, {
        action: ACTIONS.CONTENT_TRANSLATE_SINGLE_IMAGE,
        srcUrl: info.srcUrl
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

function waitForTabComplete(tabId, timeoutMs = 15000) {
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      chrome.tabs.onUpdated.removeListener(onUpdated);
      clearTimeout(timer);
      resolve();
    };
    const onUpdated = (updatedTabId, info) => {
      if (updatedTabId === tabId && info.status === 'complete') {
        finish();
      }
    };
    const timer = setTimeout(finish, timeoutMs);
    chrome.tabs.onUpdated.addListener(onUpdated);
    chrome.tabs.get(tabId).then((t) => {
      if (t?.status === 'complete') finish();
    }).catch(finish);
  });
}

async function ensureGeminiHiddenKeepAlive(tabId) {
  if (!tabId) return null;
  try {
    const res = await chrome.scripting.executeScript({
      target: { tabId },
      world: 'MAIN',
      func: installHiddenRafKeepAlive
    });
    return res?.[0]?.result || null;
  } catch {
    return null;
  }
}

async function flushGeminiHiddenRaf(tabId) {
  if (!tabId) return null;
  try {
    const res = await chrome.scripting.executeScript({
      target: { tabId },
      world: 'MAIN',
      func: () => {
        if (typeof window.__nlFlushHiddenRaf === 'function') {
          return window.__nlFlushHiddenRaf(3);
        }
        return { flushed: 0, remaining: 0, nativelyHidden: Boolean(document.hidden), uninstalled: true };
      }
    });
    const out = res?.[0]?.result || null;
    if (out?.uninstalled) {
      await ensureGeminiHiddenKeepAlive(tabId);
      const retry = await chrome.scripting.executeScript({
        target: { tabId },
        world: 'MAIN',
        func: () => (typeof window.__nlFlushHiddenRaf === 'function' ? window.__nlFlushHiddenRaf(3) : null)
      });
      return retry?.[0]?.result || out;
    }
    return out;
  } catch {
    return null;
  }
}

async function autoPasteAndSendToGeminiTab(tabId, promptText) {
  if (!tabId || !promptText) return { autoSent: false };
  const swSleep = (ms) => new Promise((r) => setTimeout(r, ms));
  try {
    await ensureGeminiHiddenKeepAlive(tabId);

    // Step 1: Poll from Service Worker until Gemini editor mounts (avoids background-tab setTimeout throttling!)
    let editorReady = false;
    for (let i = 0; i < 36; i++) {
      await flushGeminiHiddenRaf(tabId);
      const check = await chrome.scripting.executeScript({
        target: { tabId },
        func: () =>
          Boolean(
            document.querySelector('rich-textarea .ql-editor[contenteditable="true"]') ||
              document.querySelector('div.ql-editor[contenteditable="true"]') ||
              document.querySelector('[role="textbox"][contenteditable="true"]')
          )
      });
      if (check?.[0]?.result) {
        editorReady = true;
        break;
      }
      await swSleep(250);
    }
    if (!editorReady) return { autoSent: false, reason: 'no-editor' };

    // Step 2: Insert multi-line prompt atomically via <p> DOM nodes + InputEvent (NEVER execCommand('insertText') with \n, which can trigger Gemini Enter-to-send after line 1!)
    const insertPromptIntoEditor = async () => {
      await flushGeminiHiddenRaf(tabId);
      const res = await chrome.scripting.executeScript({
        target: { tabId },
        args: [promptText],
        func: (textToSend) => {
          const editor =
            document.querySelector('rich-textarea .ql-editor[contenteditable="true"]') ||
            document.querySelector('div.ql-editor[contenteditable="true"]') ||
            document.querySelector('[role="textbox"][contenteditable="true"]');
          if (!editor) return { ok: false, len: 0 };

          editor.focus();
          const full = String(textToSend || '');
          const lines = full.split('\n');
          const frag = document.createDocumentFragment();
          for (const line of lines) {
            const p = document.createElement('p');
            if (line.length > 0) {
              p.textContent = line;
            } else {
              p.appendChild(document.createElement('br'));
            }
            frag.appendChild(p);
          }
          editor.textContent = '';
          editor.appendChild(frag);
          editor.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertFromPaste' }));
          editor.dispatchEvent(new Event('change', { bubbles: true }));
          return { ok: true, len: (editor.innerText || editor.textContent || '').trim().length };
        }
      });
      await flushGeminiHiddenRaf(tabId);
      return res?.[0]?.result || { ok: false, len: 0 };
    };

    const expectedMinLen = Math.max(1, Math.floor(String(promptText || '').trim().length * 0.6));
    await insertPromptIntoEditor();

    // Step 3: Pump rAF & poll from Service Worker (250ms) until explicit Send button is ready (NEVER clicking Mic/Voice/Live!)
    for (let i = 0; i < 16; i++) {
      await swSleep(250);
      await flushGeminiHiddenRaf(tabId);
      const sent = await chrome.scripting.executeScript({
        target: { tabId },
        args: [expectedMinLen],
        func: (minExpected) => {
          const editor =
            document.querySelector('rich-textarea .ql-editor[contenteditable="true"]') ||
            document.querySelector('div.ql-editor[contenteditable="true"]') ||
            document.querySelector('[role="textbox"][contenteditable="true"]');
          const editorLen = (editor?.innerText || editor?.textContent || '').trim().length;
          if (editorLen === 0 || editorLen < minExpected) {
            return { ok: false, emptyEditor: true };
          }

          const NON_SEND_RE =
            /(stop|dừng|ngừng|cancel|hủy|mic|micrô|micro|voice|live|talk|speak|speech|audio|dictat|listen|trò chuyện|nói chuyện|giọng nói|thoại|đàm thoại|âm thanh|ghi âm|cuộc gọi|call|waveform|graphic_eq|record|upload|add|plus|thêm|tải|menu|more|tool|công cụ|model|close|đóng|remove|xóa|attach|đính kèm|image|ảnh|file|tệp|canvas|deep research|nghiên cứu)/i;
          const NON_SEND_META_RE =
            /(^|[\s_-])(stop|mic|microphone|voice|live|speech|dictation|waveform|graphic_eq|upload|attach|menu|more|tool|close|remove)([\s_-]|$)/i;

          const isValidSendBtn = (el) => {
            if (!el || el.disabled || el.getAttribute('aria-disabled') === 'true') return false;
            const style = window.getComputedStyle(el);
            if (style.display === 'none' || style.visibility === 'hidden') return false;
            const rect = el.getBoundingClientRect();
            if (!document.hidden && (rect.width < 16 || rect.height < 16)) return false;

            const aria = el.getAttribute('aria-label') || '';
            const tip = el.getAttribute('mattooltip') || '';
            const txt = (el.innerText || el.textContent || '').trim();
            const cls = typeof el.className === 'string' ? el.className : '';
            const testId = el.getAttribute('data-test-id') || '';
            const iconEl = el.querySelector('mat-icon');
            const fontIcon = iconEl?.getAttribute('fonticon') || iconEl?.getAttribute('data-mat-icon-name') || '';

            if (NON_SEND_RE.test(`${aria} ${tip} ${txt}`)) return false;
            if (NON_SEND_META_RE.test(`${cls} ${testId} ${fontIcon}`)) return false;
            if (el.classList.contains('stop') || el.querySelector('.stop-icon, mat-icon[fonticon="stop"]')) {
              return false;
            }
            return true;
          };

          const explicit = Array.from(
            document.querySelectorAll(
              'button.send-button, button[aria-label*="Send"], button[aria-label*="Gửi"], button[aria-label*="Submit"], button[data-test-id="send-button"]'
            )
          ).find(isValidSendBtn);

          if (explicit) {
            explicit.click();
            return { ok: true, method: 'explicit' };
          }

          // Strict icon fallback inside input area (ONLY explicit send / arrow_upward icons, NEVER blind svg or rightmost Mic/Live!)
          const inputRoot =
            editor?.closest('input-area-v2, .input-area-container, .input-area, form') ||
            editor?.parentElement?.parentElement?.parentElement?.parentElement;
          const areaBtns = inputRoot ? Array.from(inputRoot.querySelectorAll('button')) : [];
          const strictIconBtn = areaBtns.find((el) => {
            if (!isValidSendBtn(el)) return false;
            return Boolean(
              el.querySelector(
                'mat-icon[fonticon="send"], mat-icon[data-mat-icon-name="send"], mat-icon[fonticon="arrow_upward"], mat-icon[data-mat-icon-name="arrow_upward"], mat-icon[fonticon*="send"]'
              )
            );
          });

          if (strictIconBtn) {
            strictIconBtn.click();
            return { ok: true, method: 'strict-icon' };
          }
          return { ok: false };
        }
      });

      if (sent?.[0]?.result?.emptyEditor) {
        await insertPromptIntoEditor();
        continue;
      }

      if (sent?.[0]?.result?.ok) {
        await swSleep(350);
        await flushGeminiHiddenRaf(tabId);
        const verify = await chrome.scripting.executeScript({
          target: { tabId },
          func: () => {
            const ed =
              document.querySelector('rich-textarea .ql-editor[contenteditable="true"]') ||
              document.querySelector('div.ql-editor[contenteditable="true"]') ||
              document.querySelector('[role="textbox"][contenteditable="true"]');
            return (ed?.innerText || ed?.textContent || '').trim().length;
          }
        });
        if ((verify?.[0]?.result ?? 0) === 0) {
          return { autoSent: true, method: sent[0].result.method };
        }
      }
    }

    // Fallback: dispatch Enter key on editor
    await chrome.scripting.executeScript({
      target: { tabId },
      func: () => {
        const editor =
          document.querySelector('rich-textarea .ql-editor[contenteditable="true"]') ||
          document.querySelector('div.ql-editor[contenteditable="true"]') ||
          document.querySelector('[role="textbox"][contenteditable="true"]');
        editor?.focus();
        editor?.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true })
        );
      }
    });
    await flushGeminiHiddenRaf(tabId);
    return { autoSent: true, method: 'enter' };
  } catch (err) {
    console.warn('[NovelLens] Auto-paste into Gemini failed:', err);
    return { autoSent: false };
  }
}

async function readGeminiSnapshot(tabId, { nudgeHidden = false } = {}) {
  try {
    // Pump any queued requestAnimationFrame callbacks inside occluded/hidden Gemini tabs BEFORE reading DOM!
    const flushInfo = await flushGeminiHiddenRaf(tabId);
    const res = await chrome.scripting.executeScript({
      target: { tabId },
      args: [Boolean(nudgeHidden)],
      func: (shouldNudge) => {
        const primary = Array.from(document.querySelectorAll('model-response'));
        const list =
          primary.length > 0
            ? primary
            : Array.from(document.querySelectorAll('.model-response-text, .markdown'));
        const count = list.length;
        let text = '';
        let codeBlocks = [];
        let responseComplete = false;

        if (count > 0) {
          const latest = list[count - 1];
          if (shouldNudge) {
            try {
              latest.scrollIntoView({ block: 'end' });
              const scroller = latest.closest('infinite-scroller, .chat-history, main');
              if (scroller) scroller.scrollTop = scroller.scrollHeight;
            } catch {
              // ignore
            }
          }

          const md =
            latest.querySelector('.markdown, .model-response-text, message-content') || latest;

          // Prefer innerText, with clean block-level textContent fallback when hidden tab pauses layout
          const inner = (md.innerText || '').trim();
          if (inner.length > 0) {
            text = inner;
          } else {
            const clone = md.cloneNode(true);
            clone
              .querySelectorAll('model-thoughts, .thoughts-container, button, mat-icon, style, script')
              .forEach((n) => n.remove());
            const blocks = Array.from(clone.querySelectorAll('p, li, h1, h2, h3, h4, blockquote, pre'));
            text =
              blocks.length > 0
                ? blocks
                    .map((el) => (el.textContent || '').trim())
                    .filter(Boolean)
                    .join('\n\n')
                : (clone.textContent || '').trim();
          }

          codeBlocks = Array.from(latest.querySelectorAll('pre code, code-block code'))
            .map((el) => (el.innerText || el.textContent || '').trim())
            .filter(Boolean);

          // Completion action bar (Copy / Good response / Bad response) appears ONLY once Gemini finishes generating
          responseComplete = Boolean(
            latest.querySelector(
              'message-actions button, copy-button, button[data-test-id="copy-button"], ' +
                'button[aria-label*="Copy"], button[aria-label*="Sao chép"], ' +
                'thumb-up-button, button[aria-label*="Good response"], button[aria-label*="Phản hồi tốt"], ' +
                'button[aria-label*="Share"], button[aria-label*="Chia sẻ"], ' +
                '.response-footer.complete'
            )
          );
        }

        // Expanded stop/generating detection (including Gemini Hydrogen black-square Stop button)
        const inputRoot =
          document.querySelector('input-area-v2, .input-area-container, .input-area') || document;
        const hasSquareStopSvg = Array.from(inputRoot.querySelectorAll('button')).some((btn) => {
          if (btn.disabled || btn.getAttribute('aria-disabled') === 'true') return false;
          const lbl = (btn.getAttribute('aria-label') || btn.getAttribute('mattooltip') || '').toLowerCase();
          if (/stop|dừng|ngừng|cancel|hủy/.test(lbl)) return true;
          if (btn.classList.contains('stop')) return true;
          const rectSvg = btn.querySelector('svg rect');
          if (rectSvg) {
            const w = Number(rectSvg.getAttribute('width') || 0);
            const h = Number(rectSvg.getAttribute('height') || 0);
            if (w > 0 && h > 0 && Math.abs(w - h) <= 3 && w <= 20) return true;
          }
          return false;
        });

        const generating = Boolean(
          hasSquareStopSvg ||
            document.querySelector('button[aria-label*="Stop"]') ||
            document.querySelector('button[aria-label*="Dừng"]') ||
            document.querySelector('button[aria-label*="Ngừng"]') ||
            document.querySelector('button[aria-label*="Cancel"]') ||
            document.querySelector('button[aria-label*="Hủy"]') ||
            document.querySelector('button[data-test-id="stop-button"]') ||
            document.querySelector(
              'button.stop, .stop-icon, mat-icon[fonticon="stop"], mat-icon[data-mat-icon-name="stop"]'
            ) ||
            document.querySelector(
              'model-response:last-of-type .thinking-indicator, model-response:last-of-type mat-progress-bar, model-response:last-of-type mat-progress-spinner, model-response:last-of-type .streaming'
            )
        );

        return {
          ok: true,
          count,
          text,
          codeBlocks,
          generating,
          responseComplete,
          hidden: Boolean(document.hidden)
        };
      }
    });
    const snap = res?.[0]?.result;
    if (!snap) {
      return {
        ok: false,
        count: 0,
        text: '',
        codeBlocks: [],
        generating: false,
        responseComplete: false,
        hidden: false
      };
    }
    // Report true OS occlusion state (since MAIN-world patch presents document.hidden=false to Gemini)
    if (flushInfo && typeof flushInfo.nativelyHidden === 'boolean') {
      snap.hidden = flushInfo.nativelyHidden;
    }
    return snap;
  } catch (err) {
    return {
      ok: false,
      count: 0,
      text: '',
      codeBlocks: [],
      generating: false,
      responseComplete: false,
      hidden: false,
      error: err?.message
    };
  }
}

async function wakeHiddenGeminiTabBriefly(geminiTabId) {
  // Zero-flicker keep-alive: never steals window focus or switches active tab!
  try {
    const gemTab = await chrome.tabs.get(geminiTabId);
    if (!gemTab) return;

    // Prevent Chrome Memory Saver from discarding the background Gemini tab
    if (gemTab.autoDiscardable !== false) {
      await chrome.tabs.update(geminiTabId, { autoDiscardable: false }).catch(() => {});
    }

    // If the user manually minimized the popup window, un-minimize silently WITHOUT stealing focus
    if (gemTab.windowId) {
      const gemWin = await chrome.windows.get(gemTab.windowId).catch(() => null);
      if (gemWin && gemWin.state === 'minimized') {
        await chrome.windows.update(gemTab.windowId, { state: 'normal', focused: false }).catch(() => {});
      }
    }

    // Pump queued requestAnimationFrame callbacks directly inside Gemini's MAIN world
    await flushGeminiHiddenRaf(geminiTabId);
  } catch {
    // Ignore tab/window race conditions
  }
}

const TTS_LOCK_STORAGE_KEY = 'novellens_active_tts_lock';
let activeTtsLockCache = null; // { tabId, title, url, claimedAt } | null

async function getActiveTtsLock() {
  if (activeTtsLockCache) return activeTtsLockCache;
  try {
    const store = chrome.storage?.session || chrome.storage?.local;
    const res = await store?.get?.(TTS_LOCK_STORAGE_KEY);
    activeTtsLockCache = res?.[TTS_LOCK_STORAGE_KEY] || null;
  } catch {
    activeTtsLockCache = null;
  }
  return activeTtsLockCache;
}

async function setActiveTtsLock(nextLock) {
  activeTtsLockCache = nextLock || null;
  try {
    const store = chrome.storage?.session || chrome.storage?.local;
    if (nextLock) {
      await store?.set?.({ [TTS_LOCK_STORAGE_KEY]: nextLock });
    } else {
      await store?.remove?.(TTS_LOCK_STORAGE_KEY);
    }
  } catch {
    // ignore storage errors
  }
}

async function getLiveTtsLockOwner(requestingTabId) {
  const lock = await getActiveTtsLock();
  if (!lock || !lock.tabId || lock.tabId === requestingTabId) return null;
  let ownerTab = null;
  try {
    ownerTab = await chrome.tabs.get(lock.tabId);
  } catch {
    ownerTab = null;
  }
  if (!ownerTab) {
    await setActiveTtsLock(null);
    return null;
  }
  try {
    const status = await chrome.tabs.sendMessage(lock.tabId, { action: ACTIONS.CONTENT_GET_STATUS });
    if (status?.ok && status.data && !status.data.ttsPlaying && !status.data.ttsAutoContinuing) {
      await setActiveTtsLock(null);
      return null;
    }
  } catch {
    // Tab might be navigating to next chapter (briefly unresponsive) or discarded; expire stale lock after 45s
    if (Date.now() - Number(lock.claimedAt || 0) > 45000) {
      await setActiveTtsLock(null);
      return null;
    }
  }
  return {
    ...lock,
    title: ownerTab.title || lock.title || 'Tab khác',
    url: ownerTab.url || lock.url || ''
  };
}

// Clean up orphan streaming/manga jobs when source tab or Gemini tab is closed
if (chrome?.tabs?.onRemoved) {
  chrome.tabs.onRemoved.addListener(async (closedTabId) => {
    activeNovelStreamTokens.delete(closedTabId);
    const ttsLock = await getActiveTtsLock();
    if (ttsLock && ttsLock.tabId === closedTabId) {
      await setActiveTtsLock(null);
    }
    const job = activeMangaJobs.get(closedTabId);
    if (job) {
      job.abort = true;
      activeMangaJobs.delete(closedTabId);
    }
    try {
      const stored = await chrome.storage.local.get(STORAGE_KEYS.ULTRA_SESSION);
      if (stored?.[STORAGE_KEYS.ULTRA_SESSION]?.tabId === closedTabId) {
        await chrome.storage.local.set({
          [STORAGE_KEYS.ULTRA_SESSION]: { tabId: null, windowId: null, sendCount: 0 }
        });
      }
    } catch {
      // ignore
    }
  });
}

// Track latest Web Novel streaming session per tab so Next-Chapter navigation cancels older loops cleanly
const activeNovelStreamTokens = new Map();

async function checkGeminiTabAlive(geminiTabId) {
  try {
    const tab = await chrome.tabs.get(geminiTabId);
    if (!tab) {
      return { alive: false, reason: 'closed', error: 'Tab/cửa sổ Gemini đã bị đóng.' };
    }
    const url = String(tab.url || '');
    if (/^https:\/\/(accounts|consent)\.google\.com/i.test(url)) {
      return {
        alive: false,
        reason: 'auth',
        error: 'Gemini yêu cầu đăng nhập tài khoản Google. Hãy bấm "Hiện Gemini" để đăng nhập.'
      };
    }
    return { alive: true, tab };
  } catch {
    return { alive: false, reason: 'closed', error: 'Tab/cửa sổ Gemini đã bị đóng.' };
  }
}

async function streamGeminiResponseToSourceTab(
  geminiTabId,
  sourceTabId,
  prevCount,
  { expectedMinChars = 0 } = {}
) {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const streamToken = `${Date.now()}_${Math.random()}`;
  activeNovelStreamTokens.set(sourceTabId, streamToken);

  const startedAt = Date.now();
  let lastText = '';
  let stableTicks = 0;
  let silentWhileGeneratingTicks = 0;
  let wakeAttempts = 0;
  let lastWakeAt = 0;

  // Keep MV3 Service Worker alive during long chapter streaming
  const keepalive = setInterval(() => {
    chrome.runtime.getPlatformInfo(() => {});
  }, 20000);

  try {
    await ensureGeminiHiddenKeepAlive(geminiTabId);
    let tick = 0;

    while (Date.now() - startedAt < 210000) {
      if (activeNovelStreamTokens.get(sourceTabId) !== streamToken) {
        return; // Superseded by a newer chapter request on this tab
      }
      await sleep(300);
      tick++;
      if (tick % 6 === 0) {
        const aliveRes = await checkGeminiTabAlive(geminiTabId);
        if (!aliveRes.alive) {
          chrome.tabs
            .sendMessage(sourceTabId, {
              action: ACTIONS.CONTENT_APPLY_ULTRA_TRANSLATION,
              fatal: true,
              error: aliveRes.error
            })
            .catch(() => {});
          return;
        }
      }
      const shouldNudge = stableTicks >= 4 || silentWhileGeneratingTicks >= 8;
      const snap = await readGeminiSnapshot(geminiTabId, { nudgeHidden: shouldNudge });
      if (!snap.ok) {
        const aliveRes = await checkGeminiTabAlive(geminiTabId);
        if (!aliveRes.alive) {
          chrome.tabs
            .sendMessage(sourceTabId, {
              action: ACTIONS.CONTENT_APPLY_ULTRA_TRANSLATION,
              fatal: true,
              error: aliveRes.error
            })
            .catch(() => {});
          return;
        }
        continue;
      }

      const hasNew = snap.count > prevCount && snap.text.length >= 4;
      if (!hasNew) {
        // If hidden/occluded tab hasn't rendered first tokens after 4.5s, trigger backup paint-wake
        if (snap.hidden && Date.now() - startedAt > 4500 && Date.now() - lastWakeAt > 5000 && wakeAttempts < 3) {
          wakeAttempts++;
          lastWakeAt = Date.now();
          await wakeHiddenGeminiTabBriefly(geminiTabId, sourceTabId);
        }
        continue;
      }

      // Ignore intermediate "Thinking..." placeholder text so it never cuts off streaming
      if (/^(show thinking|thinking|đang suy nghĩ|hiển thị quá trình suy nghĩ)[\s.]*$/i.test(snap.text)) {
        stableTicks = 0;
        silentWhileGeneratingTicks++;
        continue;
      }

      if (snap.text !== lastText) {
        lastText = snap.text;
        stableTicks = 0;
        silentWhileGeneratingTicks = 0;
        chrome.tabs
          .sendMessage(sourceTabId, {
            action: ACTIONS.CONTENT_APPLY_ULTRA_TRANSLATION,
            text: snap.text,
            streaming: true
          })
          .catch(() => {});
      } else if (snap.responseComplete && !snap.generating) {
        stableTicks++;
        if (stableTicks >= 4) {
          chrome.tabs
            .sendMessage(sourceTabId, {
              action: ACTIONS.CONTENT_APPLY_ULTRA_TRANSLATION,
              text: snap.text,
              streaming: false
            })
            .catch(() => {});
          return;
        }
      } else if (snap.generating) {
        stableTicks = 0;
        silentWhileGeneratingTicks++;
        if (snap.hidden && silentWhileGeneratingTicks >= 14 && Date.now() - lastWakeAt > 5000 && wakeAttempts < 4) {
          wakeAttempts++;
          lastWakeAt = Date.now();
          silentWhileGeneratingTicks = 0;
          await wakeHiddenGeminiTabBriefly(geminiTabId, sourceTabId);
        }
      } else {
        stableTicks++;
        const looksTruncated = expectedMinChars > 0 && snap.text.length < expectedMinChars;

        if (snap.hidden && stableTicks === 10 && Date.now() - lastWakeAt > 5000 && wakeAttempts < 4) {
          wakeAttempts++;
          lastWakeAt = Date.now();
          await wakeHiddenGeminiTabBriefly(geminiTabId, sourceTabId);
          continue;
        }

        const requiredTicks = looksTruncated ? 45 : 20;
        if (stableTicks >= requiredTicks) {
          chrome.tabs
            .sendMessage(sourceTabId, {
              action: ACTIONS.CONTENT_APPLY_ULTRA_TRANSLATION,
              text: snap.text,
              streaming: false
            })
            .catch(() => {});
          return;
        }
      }
    }

    if (lastText && activeNovelStreamTokens.get(sourceTabId) === streamToken) {
      chrome.tabs
        .sendMessage(sourceTabId, {
          action: ACTIONS.CONTENT_APPLY_ULTRA_TRANSLATION,
          text: lastText,
          streaming: false
        })
        .catch(() => {});
    }
  } finally {
    clearInterval(keepalive);
    if (activeNovelStreamTokens.get(sourceTabId) === streamToken) {
      activeNovelStreamTokens.delete(sourceTabId);
    }
  }
}

async function ensureGeminiSessionTab(settings, payload = {}) {
  const gemUrl = (payload.gemUrl || settings.geminiGemUrl || 'https://gemini.google.com/app').trim();
  const openMode = payload.openMode || settings.geminiOpenMode || 'popup';
  const resetEvery = Math.max(1, Number(payload.resetEvery || settings.geminiResetEvery) || 3);
  const hideAfterFirst =
    typeof payload.hideAfterFirst === 'boolean'
      ? payload.hideAfterFirst
      : settings.geminiHideAfterFirst !== false;

  const stored = await chrome.storage.local.get(STORAGE_KEYS.ULTRA_SESSION);
  const session = stored[STORAGE_KEYS.ULTRA_SESSION] || {
    tabId: null,
    windowId: null,
    sendCount: 0
  };

  let existingTab = null;
  if (session.tabId) {
    try {
      existingTab = await chrome.tabs.get(session.tabId);
    } catch {
      existingTab = null;
    }
  }

  let nextCount = session.sendCount + 1;
  let startedFreshChat = false;
  let targetTabId = null;
  let hiddenInBackground = false;

  if (!existingTab) {
    // First time or user closed the previous Gemini window/tab -> always show once so user sees it
    nextCount = 1;
    startedFreshChat = true;

    if (openMode === 'popup') {
      let winLeft;
      let winTop;
      let winHeight = 820;
      const winWidth = 440;
      try {
        const currentWin = await chrome.windows.getLastFocused();
        if (currentWin && typeof currentWin.left === 'number' && typeof currentWin.width === 'number') {
          winLeft = Math.max(0, currentWin.left + currentWin.width - winWidth - 12);
          winTop = Math.max(0, (currentWin.top || 0) + 40);
          winHeight = Math.max(600, Math.min(920, (currentWin.height || 860) - 60));
        }
      } catch {
        // fallback to default OS positioning
      }

      const createdWin = await chrome.windows.create({
        url: gemUrl,
        type: 'popup',
        width: winWidth,
        height: winHeight,
        ...(typeof winLeft === 'number' ? { left: winLeft, top: winTop } : {})
      });
      const tab = createdWin.tabs?.[0];
      targetTabId = tab?.id || null;
      if (targetTabId) {
        await chrome.tabs.update(targetTabId, { autoDiscardable: false }).catch(() => {});
      }
      await chrome.storage.local.set({
        [STORAGE_KEYS.ULTRA_SESSION]: {
          tabId: targetTabId,
          windowId: createdWin.id || null,
          sendCount: nextCount
        }
      });
    } else {
      const createdTab = await chrome.tabs.create({ url: gemUrl, active: true });
      targetTabId = createdTab.id || null;
      if (targetTabId) {
        await chrome.tabs.update(targetTabId, { autoDiscardable: false }).catch(() => {});
      }
      await chrome.storage.local.set({
        [STORAGE_KEYS.ULTRA_SESSION]: {
          tabId: targetTabId,
          windowId: createdTab.windowId || null,
          sendCount: nextCount
        }
      });
    }
  } else {
    // Reuse the existing Gemini tab/window, verifying URL matches target gemUrl!
    targetTabId = existingTab.id;
    await chrome.tabs.update(existingTab.id, { autoDiscardable: false }).catch(() => {});
    const existingUrl = String(existingTab.url || '');
    const needsAuthOrMismatch =
      !existingUrl.startsWith('https://gemini.google.com') ||
      (/\/gem\/[^/?#]+/i.test(gemUrl) && !existingUrl.includes(gemUrl.split('?')[0]));
    if (needsAuthOrMismatch) {
      await chrome.tabs.update(existingTab.id, { url: gemUrl }).catch(() => {});
      startedFreshChat = true;
    }
    const shouldFocus = !hideAfterFirst;
    hiddenInBackground = hideAfterFirst;

    if (payload.forceFresh || nextCount > resetEvery) {
      nextCount = 1;
      startedFreshChat = true;
      await chrome.tabs.update(
        existingTab.id,
        shouldFocus ? { url: gemUrl, active: true } : { url: gemUrl }
      );
    } else if (shouldFocus) {
      await chrome.tabs.update(existingTab.id, { active: true });
    }

    if (shouldFocus && existingTab.windowId) {
      await chrome.windows.update(existingTab.windowId, { focused: true }).catch(() => {});
    }

    await chrome.storage.local.set({
      [STORAGE_KEYS.ULTRA_SESSION]: {
        tabId: existingTab.id,
        windowId: existingTab.windowId || null,
        sendCount: nextCount
      }
    });
  }

  return {
    targetTabId,
    nextCount,
    resetEvery,
    startedFreshChat,
    openMode,
    gemUrl,
    hiddenInBackground
  };
}

async function handleFocusGeminiUltra() {
  const settings = await getSettings();
  const stored = await chrome.storage.local.get(STORAGE_KEYS.ULTRA_SESSION);
  const session = stored[STORAGE_KEYS.ULTRA_SESSION];
  if (session?.tabId) {
    try {
      const tab = await chrome.tabs.get(session.tabId);
      if (tab?.id) {
        await chrome.tabs.update(tab.id, { active: true });
        if (tab.windowId) {
          await chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
        }
        return { focused: true, reopened: false };
      }
    } catch {
      // Fall through and open fresh
    }
  }
  await ensureGeminiSessionTab(settings, { hideAfterFirst: false });
  return { focused: true, reopened: true };
}

async function handleOpenGeminiUltra(payload = {}, sender = null) {
  const sourceDomain = extractNormalizedDomain(payload.pageUrl || sender?.tab?.url || '');
  if (sourceDomain) {
    await saveSettings({ activeReadingDomain: sourceDomain, lastAutoDisableNote: '' });
  }
  const settings = await getSettings();
  const autoPasteSend =
    typeof payload.autoPasteSend === 'boolean'
      ? payload.autoPasteSend
      : settings.geminiAutoPasteSend !== false;
  const autoPullBack =
    typeof payload.autoPullBack === 'boolean'
      ? payload.autoPullBack
      : settings.geminiAutoPullBack !== false;
  const sourceTabId = payload.sourceTabId || sender?.tab?.id || null;

  const sessionRes = await ensureGeminiSessionTab(settings, payload);
  const { targetTabId, nextCount, resetEvery, startedFreshChat, openMode, gemUrl, hiddenInBackground } =
    sessionRes;

  let autoSent = false;
  let pullingBack = false;
  if (autoPasteSend && targetTabId && payload.promptText) {
    if (startedFreshChat) {
      await waitForTabComplete(targetTabId, 15000);
    }
    await ensureGeminiHiddenKeepAlive(targetTabId);
    const prevSnap = startedFreshChat ? { count: 0 } : await readGeminiSnapshot(targetTabId);
    const sendRes = await autoPasteAndSendToGeminiTab(targetTabId, payload.promptText);
    autoSent = Boolean(sendRes?.autoSent);

    if (autoSent && autoPullBack && sourceTabId) {
      pullingBack = true;
      const expectedMinChars = Math.min(800, Math.floor(String(payload.promptText || '').length * 0.2));
      // Stream translated paragraphs live onto the novel page as Gemini generates them
      streamGeminiResponseToSourceTab(targetTabId, sourceTabId, prevSnap.count || 0, {
        expectedMinChars
      }).catch(() => {});
    }
  }

  return {
    sendCount: nextCount,
    resetEvery,
    startedFreshChat,
    openMode,
    gemUrl,
    autoSent,
    pullingBack,
    hiddenInBackground
  };
}

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const sub = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode.apply(null, sub);
  }
  return btoa(binary);
}

const MANGA_REFERER_RULE_ID = 9001;
let lastRefererOrigin = '';

async function setMangaFetchRefererRule(pageUrl) {
  if (!pageUrl || !chrome?.declarativeNetRequest?.updateSessionRules) return;
  let origin = '';
  try {
    const u = new URL(pageUrl);
    if (!/^https?:$/i.test(u.protocol)) return;
    origin = `${u.origin}/`;
  } catch {
    return;
  }
  if (!origin || origin === lastRefererOrigin) return;

  try {
    await chrome.declarativeNetRequest.updateSessionRules({
      removeRuleIds: [MANGA_REFERER_RULE_ID],
      addRules: [
        {
          id: MANGA_REFERER_RULE_ID,
          priority: 1,
          action: {
            type: 'modifyHeaders',
            requestHeaders: [{ header: 'Referer', operation: 'set', value: origin }]
          },
          condition: {
            initiatorDomains: [chrome.runtime.id],
            excludedRequestDomains: [
              'generativelanguage.googleapis.com',
              'gemini.google.com',
              'localhost',
              '127.0.0.1'
            ],
            resourceTypes: ['xmlhttprequest', 'other', 'image']
          }
        }
      ]
    });
    lastRefererOrigin = origin;
    appendDebugLog('REFERER_RULE', `set Referer=${origin}`);
  } catch (err) {
    appendDebugLog('REFERER_RULE_ERR', err?.message || String(err));
  }
}

async function fetchImageAsDataUrl(
  imageUrl,
  { maxWidth = 960, quality = 0.78, grayscaleForAi = false, allowSlice = false, pageUrl = '' } = {}
) {
  if (!imageUrl || typeof imageUrl !== 'string') {
    throw new Error('Thiếu URL ảnh để tải.');
  }
  if (imageUrl.startsWith('data:image/')) {
    return { dataUrl: imageUrl, aiDataUrl: imageUrl, aiSlices: null, mimeType: 'image/jpeg' };
  }

  if (pageUrl) {
    await setMangaFetchRefererRule(pageUrl);
  }

  const res = await fetch(imageUrl, { credentials: 'include' });
  if (!res.ok) {
    throw new Error(`Không thể tải ảnh (HTTP ${res.status}).`);
  }
  const blob = await res.blob();
  const rawMime = blob.type && blob.type.startsWith('image/') ? blob.type : 'image/jpeg';

  const checkCanvasBlank = (canvasRef) => {
    try {
      const sampleW = 48;
      const sampleH = 48;
      const sampleCanvas = new OffscreenCanvas(sampleW, sampleH);
      const sampleCtx = sampleCanvas.getContext('2d', { willReadFrequently: true });
      sampleCtx.drawImage(canvasRef, 0, 0, sampleW, sampleH);
      const pixels = sampleCtx.getImageData(0, 0, sampleW, sampleH).data;
      let minLum = 255;
      let maxLum = 0;
      let highContrastEdges = 0;
      for (let i = 0; i < pixels.length; i += 4) {
        const lum = 0.299 * pixels[i] + 0.587 * pixels[i + 1] + 0.114 * pixels[i + 2];
        if (lum < minLum) minLum = lum;
        if (lum > maxLum) maxLum = lum;
        if (i >= 4) {
          const prevLum = 0.299 * pixels[i - 4] + 0.587 * pixels[i - 3] + 0.114 * pixels[i - 2];
          if (Math.abs(lum - prevLum) > 28) highContrastEdges++;
        }
      }
      return maxLum - minLum < 24 || highContrastEdges < 6;
    } catch {
      return false;
    }
  };

  // Resize oversized webtoon images using OffscreenCanvas; optionally slice tall strips (> 2200px) & create grayscale AI copies
  if (typeof createImageBitmap === 'function' && typeof OffscreenCanvas !== 'undefined') {
    try {
      const bitmap = await createImageBitmap(blob);
      const scale = bitmap.width > maxWidth ? maxWidth / bitmap.width : 1;
      const outW = Math.max(1, Math.round(bitmap.width * scale));
      const outH = Math.max(1, Math.round(bitmap.height * scale));

      // Color copy for accurate Canvas bubble color sampling & artwork blur
      const colorCanvas = new OffscreenCanvas(outW, outH);
      const colorCtx = colorCanvas.getContext('2d');
      colorCtx.drawImage(bitmap, 0, 0, outW, outH);
      const colorBlob = await colorCanvas.convertToBlob({ type: 'image/jpeg', quality });
      const colorBuf = await colorBlob.arrayBuffer();
      const dataUrl = `data:image/jpeg;base64,${arrayBufferToBase64(colorBuf)}`;

      const isBlankPanel = checkCanvasBlank(colorCanvas);

      // Slice tall vertical webtoon strips (> 2200px) into overlapping slices for razor-sharp OCR
      let aiSlices = null;
      const slicePlans = allowSlice && !isBlankPanel ? planVerticalSlices(outH) : [];
      if (slicePlans.length > 1) {
        aiSlices = [];
        for (const sl of slicePlans) {
          const slCanvas = new OffscreenCanvas(outW, sl.height);
          const slCtx = slCanvas.getContext('2d');
          if (grayscaleForAi) {
            slCtx.filter = 'grayscale(100%) contrast(115%)';
          }
          slCtx.drawImage(colorCanvas, 0, sl.yStart, outW, sl.height, 0, 0, outW, sl.height);
          const slBlank = checkCanvasBlank(slCanvas);
          const slBlob = await slCanvas.convertToBlob({
            type: 'image/jpeg',
            quality: Math.max(0.72, quality - 0.04)
          });
          const slBuf = await slBlob.arrayBuffer();
          aiSlices.push({
            slice: sl,
            aiDataUrl: `data:image/jpeg;base64,${arrayBufferToBase64(slBuf)}`,
            isBlankPanel: slBlank
          });
        }
      }

      let aiDataUrl = dataUrl;
      if (!aiSlices && grayscaleForAi && !isBlankPanel) {
        const grayCanvas = new OffscreenCanvas(outW, outH);
        const grayCtx = grayCanvas.getContext('2d');
        grayCtx.filter = 'grayscale(100%) contrast(115%)';
        grayCtx.drawImage(bitmap, 0, 0, outW, outH);
        const grayBlob = await grayCanvas.convertToBlob({
          type: 'image/jpeg',
          quality: Math.max(0.72, quality - 0.04)
        });
        const grayBuf = await grayBlob.arrayBuffer();
        aiDataUrl = `data:image/jpeg;base64,${arrayBufferToBase64(grayBuf)}`;
      }

      bitmap.close?.();
      return {
        dataUrl,
        aiDataUrl,
        aiSlices,
        isBlankPanel,
        mimeType: 'image/jpeg',
        width: outW,
        height: outH
      };
    } catch {
      // Fallback to raw blob base64
    }
  }

  const buf = await blob.arrayBuffer();
  const dataUrl = `data:${rawMime};base64,${arrayBufferToBase64(buf)}`;
  return {
    dataUrl,
    aiDataUrl: dataUrl,
    aiSlices: null,
    isBlankPanel: false,
    mimeType: rawMime
  };
}

/**
 * Zero-sleep-in-tab image attachment + send orchestration driven entirely by Service Worker timers.
 * Immune to Chrome background-tab setTimeout throttling when user switches to another tab.
 */
async function autoAttachImagesAndSendToGeminiTab(tabId, imageDataUrls, promptText) {
  if (!tabId || !Array.isArray(imageDataUrls) || imageDataUrls.length === 0) {
    return { autoSent: false, reason: 'no-images' };
  }
  const swSleep = (ms) => new Promise((r) => setTimeout(r, ms));

  try {
    await ensureGeminiHiddenKeepAlive(tabId);

    // Step 1: Wait (from Service Worker!) until Gemini editor exists in DOM (up to 18s for background tab reloads)
    let editorReady = false;
    for (let i = 0; i < 60; i++) {
      await flushGeminiHiddenRaf(tabId);
      const check = await chrome.scripting.executeScript({
        target: { tabId },
        func: () =>
          Boolean(
            document.querySelector('rich-textarea .ql-editor[contenteditable="true"]') ||
              document.querySelector('div.ql-editor[contenteditable="true"]') ||
              document.querySelector('[role="textbox"][contenteditable="true"]')
          )
      });
      if (check?.[0]?.result) {
        editorReady = true;
        break;
      }
      await swSleep(300);
    }
    if (!editorReady) return { autoSent: false, reason: 'no-editor' };

    // Step 2: Attach all batch images immediately (no sleep inside tab)
    await chrome.scripting.executeScript({
      target: { tabId },
      args: [imageDataUrls],
      func: async (dataUrls) => {
        const editor =
          document.querySelector('rich-textarea .ql-editor[contenteditable="true"]') ||
          document.querySelector('div.ql-editor[contenteditable="true"]') ||
          document.querySelector('[role="textbox"][contenteditable="true"]');
        if (!editor) return { ok: false };

        const dt = new DataTransfer();
        for (let i = 0; i < dataUrls.length; i++) {
          const res = await fetch(dataUrls[i]);
          const blob = await res.blob();
          const mime = blob.type || 'image/jpeg';
          const ext = mime.includes('png') ? 'png' : mime.includes('webp') ? 'webp' : 'jpg';
          dt.items.add(new File([blob], `manga_page_${i}.${ext}`, { type: mime }));
        }

        editor.focus();
        editor.dispatchEvent(
          new ClipboardEvent('paste', {
            bubbles: true,
            cancelable: true,
            clipboardData: dt
          })
        );
        return { ok: true };
      }
    });

    // Step 3: Poll from Service Worker (250ms) until image preview appears (usually 300-600ms)
    let previewFound = false;
    for (let i = 0; i < 14; i++) {
      await swSleep(250);
      const check = await chrome.scripting.executeScript({
        target: { tabId },
        func: () =>
          Boolean(
            document.querySelector('uploader-file-preview, .file-preview-container, img[src^="blob:"]')
          )
      });
      if (check?.[0]?.result) {
        previewFound = true;
        break;
      }
      // On tick 3 (~750ms), try hidden <input type="file"> fallback once if paste wasn't picked up
      if (i === 2) {
        await chrome.scripting.executeScript({
          target: { tabId },
          args: [imageDataUrls],
          func: async (dataUrls) => {
            const fileInput = document.querySelector('input[type="file"]');
            if (!fileInput) return;
            const dt = new DataTransfer();
            for (let k = 0; k < dataUrls.length; k++) {
              const res = await fetch(dataUrls[k]);
              const blob = await res.blob();
              dt.items.add(new File([blob], `manga_page_${k}.jpg`, { type: blob.type || 'image/jpeg' }));
            }
            try {
              fileInput.files = dt.files;
              fileInput.dispatchEvent(new Event('change', { bubbles: true }));
            } catch {
              // ignore restricted file input
            }
          }
        });
      }
    }

    if (previewFound) {
      await swSleep(300);
    }

    // Step 4: Insert multi-line prompt atomically via <p> DOM nodes + InputEvent (avoids execCommand newline Enter-submit)
    const insertMangaPromptText = async () => {
      await flushGeminiHiddenRaf(tabId);
      const res = await chrome.scripting.executeScript({
        target: { tabId },
        args: [promptText],
        func: (textToSend) => {
          const editor =
            document.querySelector('rich-textarea .ql-editor[contenteditable="true"]') ||
            document.querySelector('div.ql-editor[contenteditable="true"]') ||
            document.querySelector('[role="textbox"][contenteditable="true"]');
          if (!editor) return { ok: false, len: 0 };

          editor.focus();
          const lines = String(textToSend || '').split('\n');
          const frag = document.createDocumentFragment();
          for (const line of lines) {
            const p = document.createElement('p');
            if (line.length > 0) {
              p.textContent = line;
            } else {
              p.appendChild(document.createElement('br'));
            }
            frag.appendChild(p);
          }
          editor.textContent = '';
          editor.appendChild(frag);
          editor.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertFromPaste' }));
          editor.dispatchEvent(new Event('change', { bubbles: true }));
          return { ok: true, len: (editor.innerText || editor.textContent || '').trim().length };
        }
      });
      await flushGeminiHiddenRaf(tabId);
      return res?.[0]?.result || { ok: false, len: 0 };
    };

    await insertMangaPromptText();

    // Step 5: Poll from Service Worker (250ms) until genuine Send button is enabled — strictly NEVER clicking Mic/Voice/Live ("Thoại")!
    let lastButtonsDebug = '';
    for (let i = 0; i < 16; i++) {
      await swSleep(250);
      await flushGeminiHiddenRaf(tabId);
      const sent = await chrome.scripting.executeScript({
        target: { tabId },
        func: () => {
          const editor =
            document.querySelector('rich-textarea .ql-editor[contenteditable="true"]') ||
            document.querySelector('div.ql-editor[contenteditable="true"]') ||
            document.querySelector('[role="textbox"][contenteditable="true"]');
          const editorLen = (editor?.innerText || editor?.textContent || '').trim().length;
          if (editorLen === 0) {
            return { ok: false, emptyEditor: true };
          }

          const NON_SEND_RE =
            /(stop|dừng|ngừng|cancel|hủy|mic|micrô|micro|voice|live|talk|speak|speech|audio|dictat|listen|trò chuyện|nói chuyện|giọng nói|thoại|đàm thoại|âm thanh|ghi âm|cuộc gọi|call|waveform|graphic_eq|record|upload|add|plus|thêm|tải|menu|more|tool|công cụ|model|close|đóng|remove|xóa|attach|đính kèm|image|ảnh|file|tệp|canvas|deep research|nghiên cứu)/i;
          const NON_SEND_META_RE =
            /(^|[\s_-])(stop|mic|microphone|voice|live|speech|dictation|waveform|graphic_eq|upload|attach|menu|more|tool|close|remove)([\s_-]|$)/i;

          const isValidSendBtn = (el) => {
            if (!el || el.disabled || el.getAttribute('aria-disabled') === 'true') return false;
            const style = window.getComputedStyle(el);
            if (style.display === 'none' || style.visibility === 'hidden') return false;
            const rect = el.getBoundingClientRect();
            if (!document.hidden && (rect.width < 16 || rect.height < 16)) return false;

            const aria = el.getAttribute('aria-label') || '';
            const tip = el.getAttribute('mattooltip') || '';
            const txt = (el.innerText || el.textContent || '').trim();
            const cls = typeof el.className === 'string' ? el.className : '';
            const testId = el.getAttribute('data-test-id') || '';
            const iconEl = el.querySelector('mat-icon');
            const fontIcon = iconEl?.getAttribute('fonticon') || iconEl?.getAttribute('data-mat-icon-name') || '';

            if (NON_SEND_RE.test(`${aria} ${tip} ${txt}`)) return false;
            if (NON_SEND_META_RE.test(`${cls} ${testId} ${fontIcon}`)) return false;
            if (el.classList.contains('stop') || el.querySelector('.stop-icon, mat-icon[fonticon="stop"]')) {
              return false;
            }
            return true;
          };

          // 1) Explicit Send selectors
          const explicit = Array.from(
            document.querySelectorAll(
              'button.send-button, button[aria-label*="Send"], button[aria-label*="Gửi"], button[aria-label*="Submit"], button[data-test-id="send-button"]'
            )
          ).find(isValidSendBtn);

          if (explicit) {
            explicit.click();
            return {
              ok: true,
              method: 'explicit',
              label: explicit.getAttribute('aria-label') || explicit.className
            };
          }

          // 2) Strict Gemini icon fallback inside input area (ONLY send / arrow_upward icon, NEVER blind svg or rightmost Mic/Live!)
          const inputRoot =
            editor?.closest('input-area-v2, .input-area-container, .input-area, form') ||
            editor?.parentElement?.parentElement?.parentElement?.parentElement;

          const areaBtns = inputRoot ? Array.from(inputRoot.querySelectorAll('button')) : [];
          const strictIconBtn = areaBtns.find((el) => {
            if (!isValidSendBtn(el)) return false;
            return Boolean(
              el.querySelector(
                'mat-icon[fonticon="send"], mat-icon[data-mat-icon-name="send"], mat-icon[fonticon="arrow_upward"], mat-icon[data-mat-icon-name="arrow_upward"], mat-icon[fonticon*="send"]'
              )
            );
          });

          if (strictIconBtn) {
            strictIconBtn.click();
            return {
              ok: true,
              method: 'strict-icon',
              label: strictIconBtn.getAttribute('aria-label') || strictIconBtn.className
            };
          }

          const debugList = areaBtns
            .map((b) => `${b.getAttribute('aria-label') || ''}|${b.className}|dis=${b.disabled || b.getAttribute('aria-disabled')}`)
            .join(' ; ');
          return { ok: false, debugList };
        }
      });

      const r = sent?.[0]?.result;
      if (r?.debugList) lastButtonsDebug = r.debugList;
      if (r?.emptyEditor) {
        appendDebugLog('SEND_REINSERT', `editor cleared before send on tick ${i}, re-inserting prompt`);
        await insertMangaPromptText();
        continue;
      }

      if (r?.ok) {
        // Verify after 350ms that the prompt was actually submitted (editor cleared or generating started)
        await swSleep(350);
        const verify = await chrome.scripting.executeScript({
          target: { tabId },
          func: () => {
            const ed =
              document.querySelector('rich-textarea .ql-editor[contenteditable="true"]') ||
              document.querySelector('div.ql-editor[contenteditable="true"]') ||
              document.querySelector('[role="textbox"][contenteditable="true"]');
            const remaining = (ed?.innerText || '').trim().length;
            return { remaining };
          }
        });
        const remaining = verify?.[0]?.result?.remaining ?? 0;
        if (remaining === 0) {
          appendDebugLog('SEND_OK', `method=${r.method} label=${r.label || ''}`);
          return { autoSent: true, method: r.method };
        }
        appendDebugLog('SEND_RETRY', `clicked ${r.method} (${r.label}) but editor still has ${remaining} chars`);
      }
    }

    // Fallback: dispatch Enter
    appendDebugLog('SEND_FALLBACK_ENTER', `buttons=[${lastButtonsDebug.slice(0, 300)}]`);
    await chrome.scripting.executeScript({
      target: { tabId },
      func: () => {
        const editor =
          document.querySelector('rich-textarea .ql-editor[contenteditable="true"]') ||
          document.querySelector('div.ql-editor[contenteditable="true"]') ||
          document.querySelector('[role="textbox"][contenteditable="true"]');
        editor?.focus();
        editor?.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true })
        );
      }
    });
    return { autoSent: true, method: 'enter' };
  } catch (err) {
    appendDebugLog('SEND_ERROR', err?.message || String(err));
    console.warn('[NovelLens] Auto-attach manga images into Gemini failed:', err);
    return { autoSent: false, reason: err?.message || 'script-error' };
  }
}

async function waitForGeminiCompleteResponse(
  geminiTabId,
  prevCount,
  {
    timeoutMs = 120000,
    expectMangaJson = false,
    expectedImageCount = 1,
    shouldAbort = null,
    onImageReady = null
  } = {}
) {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const startedAt = Date.now();
  let lastText = '';
  let stableTicks = 0;
  let silentTicks = 0;
  let wakeAttempts = 0;
  let lastWakeAt = 0;
  let tick = 0;
  const emittedIndexes = new Set();

  await ensureGeminiHiddenKeepAlive(geminiTabId);

  while (Date.now() - startedAt < timeoutMs) {
    if (shouldAbort && shouldAbort()) {
      return { ok: false, aborted: true, text: lastText };
    }
    await sleep(250);
    tick++;
    if (tick % 8 === 0) {
      const aliveRes = await checkGeminiTabAlive(geminiTabId);
      if (!aliveRes.alive) {
        return { ok: false, fatal: true, text: lastText, error: aliveRes.error };
      }
    }
    const shouldNudge = stableTicks >= 3 || silentTicks >= 8;
    const snap = await readGeminiSnapshot(geminiTabId, { nudgeHidden: shouldNudge });
    if (!snap.ok) {
      const aliveRes = await checkGeminiTabAlive(geminiTabId);
      if (!aliveRes.alive) {
        return { ok: false, fatal: true, text: lastText, error: aliveRes.error };
      }
      continue;
    }

    const hasNew = snap.count > prevCount && snap.text.length >= 2;
    if (!hasNew) {
      silentTicks++;
      if (snap.hidden && Date.now() - startedAt > 4500 && Date.now() - lastWakeAt > 5000 && wakeAttempts < 3) {
        wakeAttempts++;
        lastWakeAt = Date.now();
        await wakeHiddenGeminiTabBriefly(geminiTabId);
      }
      continue;
    }

    // Ignore intermediate "Thinking..." placeholder text
    if (/^(show thinking|thinking|đang suy nghĩ|hiển thị quá trình suy nghĩ)[\s.]*$/i.test(snap.text)) {
      stableTicks = 0;
      continue;
    }

    // Live Per-Image Streaming: emit each completed imageIndex while Gemini is still typing the rest of the batch!
    if (expectMangaJson && typeof onImageReady === 'function') {
      const streamSource =
        Array.isArray(snap.codeBlocks) && snap.codeBlocks.length > 0
          ? snap.codeBlocks.join('\n')
          : snap.text;
      const readyList = extractCompletedImagesFromStream(streamSource);
      for (const imgObj of readyList) {
        if (!emittedIndexes.has(imgObj.imageIndex)) {
          emittedIndexes.add(imgObj.imageIndex);
          try {
            onImageReady(imgObj);
          } catch {
            // ignore callback errors
          }
        }
      }
    }

    // Fast early-exit for Manga JSON: as soon as generation stops AND valid JSON parses cleanly, return immediately!
    if (expectMangaJson && !snap.generating && (snap.text.includes('}') || (snap.codeBlocks && snap.codeBlocks.length > 0))) {
      const parsed = parseMangaBatchResponse(snap.text, expectedImageCount, snap.codeBlocks);
      if (parsed.length > 0) {
        return { ok: true, text: snap.text, codeBlocks: snap.codeBlocks, parsed };
      }
    }

    if (snap.text !== lastText) {
      lastText = snap.text;
      stableTicks = 0;
    } else if (!snap.generating) {
      stableTicks++;
      // Require 6 stable ticks (~1.5s) for non-JSON responses so brief tab-switch render pauses never cut off generation
      const requiredTicks = expectMangaJson ? 6 : 3;
      if (stableTicks >= requiredTicks) {
        return { ok: true, text: snap.text, codeBlocks: snap.codeBlocks };
      }
    }
  }
  return { ok: false, text: lastText, error: 'Hết thời gian chờ Gemini phản hồi bản dịch ảnh.' };
}

async function handleTranslateMangaBatchUltra(payload = {}, sender = null) {
  const sourceDomain = extractNormalizedDomain(payload.pageUrl || sender?.tab?.url || '');
  if (sourceDomain) {
    await saveSettings({ activeReadingDomain: sourceDomain, lastAutoDisableNote: '' });
  }

  const settings = await getSettings();
  const imageDataUrls = Array.isArray(payload.imageDataUrls) ? payload.imageDataUrls : [];
  if (imageDataUrls.length === 0) {
    throw new Error('Không có ảnh nào trong lô để gửi lên Gemini.');
  }

  const mangaGemUrl = (settings.mangaGemUrl || settings.geminiGemUrl || 'https://gemini.google.com/app').trim();
  const isCustomGem = /\/gem\//i.test(mangaGemUrl);
  // Safety: only use 1-line compact prompt when user is actually using a custom Gem URL with instructions
  const compactPrompt = Boolean(settings.mangaCompactPrompt) && isCustomGem;
  const mangaOpenMode = settings.mangaOpenMode || 'popup';
  const mangaResetEvery = Math.max(1, Number(payload.resetEvery || settings.mangaResetEvery) || 999);
  const mangaHideAfterFirst = settings.mangaHideAfterFirst !== false;

  const pipeline = new MangaTranslatorPipeline({
    style: { maskMode: settings.mangaMaskMode || 'smart' }
  });
  const promptText = pipeline.buildBatchVisionPrompt({
    imageCount: imageDataUrls.length,
    sourceLang: payload.sourceLang || settings.mangaSourceLang || 'auto',
    targetLang: payload.targetLang || settings.mangaTargetLang || 'vi',
    novelProfile: payload.novelProfile || null,
    translateSfx: settings.mangaTranslateSfx !== false,
    compactPrompt,
    totalChapterImages: payload.totalChapterImages || 0,
    batchIndex: payload.batchIndex || 0,
    totalBatches: payload.totalBatches || 0
  });

  const sessionRes = await ensureGeminiSessionTab(settings, {
    ...payload,
    gemUrl: mangaGemUrl,
    openMode: mangaOpenMode,
    resetEvery: mangaResetEvery,
    hideAfterFirst: mangaHideAfterFirst,
    forceFresh: Boolean(payload.forceFresh)
  });
  const { targetTabId, nextCount, resetEvery, startedFreshChat, hiddenInBackground } = sessionRes;

  if (!targetTabId) {
    throw new Error('Không mở được cửa sổ/tab Gemini.');
  }

  if (startedFreshChat) {
    await waitForTabComplete(targetTabId, 20000);
    // Give Gemini SPA a brief moment to clear old model-response nodes after URL navigation
    const clearStart = Date.now();
    while (Date.now() - clearStart < 6000) {
      const snap = await readGeminiSnapshot(targetTabId);
      if (snap.ok && snap.count === 0) break;
      await new Promise((r) => setTimeout(r, 300));
    }
  }

  const prevSnap = await readGeminiSnapshot(targetTabId);
  const sendRes = await autoAttachImagesAndSendToGeminiTab(targetTabId, imageDataUrls, promptText);
  if (!sendRes.autoSent) {
    throw new Error(
      `Không tự đính kèm & gửi ảnh lên Gemini được (${sendRes.reason || 'unknown'}). Hãy bấm "Hiện Gemini" để kiểm tra đăng nhập.`
    );
  }

  const waitRes = await waitForGeminiCompleteResponse(targetTabId, prevSnap.count || 0, {
    timeoutMs: 120000,
    expectMangaJson: true,
    expectedImageCount: imageDataUrls.length,
    shouldAbort: payload.shouldAbort,
    onImageReady: payload.onImageReady
  });
  if (waitRes.aborted) {
    return { aborted: true, images: [] };
  }
  if (!waitRes.ok && !waitRes.text) {
    throw new Error(waitRes.error || 'Gemini không trả về dữ liệu bản dịch ảnh.');
  }

  const parsedImages =
    waitRes.parsed || parseMangaBatchResponse(waitRes.text, imageDataUrls.length, waitRes.codeBlocks);
  return {
    images: parsedImages,
    rawText: waitRes.text,
    sendCount: nextCount,
    resetEvery,
    startedFreshChat,
    hiddenInBackground
  };
}

/**
 * Full chapter Manga translation job orchestrated inside the Service Worker:
 * - Keeps MV3 Service Worker alive across long 50-100+ image chapters via periodic keepalive
 * - Keeps running seamlessly even when user switches to other browser tabs
 * - Pre-fetches & compresses the next batch in parallel while Gemini translates the current batch
 * - Auto-retries a failed batch once (with a fresh chat) and never aborts the rest of the chapter on a transient error
 * - Streams each translated batch back to the manga tab via CONTENT_APPLY_MANGA_BATCH
 */
async function runMangaChapterJob(sourceTabId, payload = {}) {
  const pageUrl = payload.pageUrl || '';
  const imageUrls = Array.isArray(payload.imageUrls) ? payload.imageUrls : [];
  if (!sourceTabId || imageUrls.length === 0) {
    throw new Error('Không có ảnh truyện tranh nào để dịch.');
  }

  // Cancel any existing job on this tab
  const prevJob = activeMangaJobs.get(sourceTabId);
  if (prevJob) prevJob.abort = true;

  const settings = await getSettings();
  const state = await resolveNovelForUrl(pageUrl);
  const activeNovel = state?.activeNovel || null;
  const maskMode = settings.mangaMaskMode || 'smart';
  const batchSize = Math.max(1, Math.min(6, Number(settings.mangaBatchSize) || 4));

  const job = {
    abort: false,
    running: true,
    url: pageUrl,
    total: imageUrls.length,
    done: 0,
    translatedRegions: 0
  };
  activeMangaJobs.set(sourceTabId, job);
  appendDebugLog('JOB_START', `url=${pageUrl} imgs=${imageUrls.length} batchSize=${batchSize} gray=${settings.mangaGrayscaleForAi !== false} compact=${Boolean(settings.mangaCompactPrompt)}`);

  // MV3 Service Worker keepalive: prevents Chrome from terminating long 5+ minute chapter jobs (~26+ images)
  const keepaliveTimer = setInterval(() => {
    chrome.runtime.getPlatformInfo(() => {});
  }, 20000);

  const notifyTab = (msg) => {
    chrome.tabs
      .sendMessage(sourceTabId, { action: ACTIONS.CONTENT_APPLY_MANGA_BATCH, ...msg })
      .catch((err) => {
        appendDebugLog('NOTIFY_TAB_ERR', err?.message || String(err));
      });
  };

  const grayscaleForAi = settings.mangaGrayscaleForAi !== false;
  const translateOutsideBubbles = settings.mangaTranslateSfx !== false;
  const isIncremental = Boolean(payload.incremental);
  const filterRegions = (regs) =>
    filterRegionsByOutsideBubbleSetting(regs, { translateOutsideBubbles });

  const fetchBatchImages = async (urls) => {
    let loggedFetchErr = false;
    const results = await Promise.all(
      urls.map(async (src) => {
        try {
          const res = await fetchImageAsDataUrl(src, {
            maxWidth: 960,
            quality: 0.78,
            grayscaleForAi,
            allowSlice: true,
            pageUrl
          });
          return {
            src,
            dataUrl: res.dataUrl,
            aiDataUrl: res.aiDataUrl || res.dataUrl,
            aiSlices: res.aiSlices || null,
            fullHeight: res.height || 0,
            isBlankPanel: Boolean(res.isBlankPanel)
          };
        } catch (err) {
          if (!loggedFetchErr) {
            loggedFetchErr = true;
            appendDebugLog('FETCH_ERR', `${err?.message || err} url=${String(src).slice(0, 100)}`);
          }
          console.warn('[NovelLens] Failed to fetch manga image:', src, err);
          return {
            src,
            dataUrl: null,
            aiDataUrl: null,
            aiSlices: null,
            fullHeight: 0,
            isBlankPanel: false,
            error: err?.message || String(err)
          };
        }
      })
    );
    return results;
  };

  /**
   * Sends a batch to Gemini (auto-slicing tall >2200px strips & live-streaming each completed image
   * directly onto the page Canvas as Gemini types). If rejected or malformed, splits in the same chat.
   */
  const translateValidBatchWithFallback = async (
    validItems,
    { forceFresh = false, batchIndex = 0, totalBatches = 1, retried = false } = {}
  ) => {
    if (job.abort || validItems.length === 0) return [];

    // Expand images into AI upload units (tall >2200px webtoon images become overlapping slices)
    const aiUnits = [];
    let skippedBlankCount = 0;
    for (const entry of validItems) {
      if (entry.isBlankPanel) {
        skippedBlankCount++;
        continue;
      }
      if (Array.isArray(entry.aiSlices) && entry.aiSlices.length > 1) {
        appendDebugLog(
          'TALL_SLICE',
          `src sliced into ${entry.aiSlices.length} vertical parts (h=${entry.fullHeight}px)`
        );
        for (const slObj of entry.aiSlices) {
          if (slObj.isBlankPanel) {
            skippedBlankCount++;
            continue;
          }
          aiUnits.push({
            parentEntry: entry,
            aiDataUrl: slObj.aiDataUrl,
            slice: slObj.slice,
            fullHeight: entry.fullHeight
          });
        }
      } else {
        aiUnits.push({
          parentEntry: entry,
          aiDataUrl: entry.aiDataUrl || entry.dataUrl,
          slice: null,
          fullHeight: entry.fullHeight
        });
      }
    }

    if (skippedBlankCount > 0) {
      appendDebugLog('SKIP_BLANK', `batch=${batchIndex + 1}/${totalBatches} skipped ${skippedBlankCount} blank panels/slices locally`);
    }
    if (aiUnits.length === 0) {
      return validItems.map((entry) => ({
        src: entry.src,
        dataUrl: null,
        regions: [],
        ok: true
      }));
    }

    // Track per-image accumulated regions for live streaming!
    const liveRegionsBySrc = new Map();
    const mapUnitRegions = (unit, rawRegions) => {
      const filtered = filterRegions(rawRegions);
      if (filtered.length === 0) return [];
      if (unit.slice && unit.fullHeight > 0) {
        return remapSliceRegionsToFullImage(filtered, unit.slice, unit.fullHeight);
      }
      return filtered;
    };

    let batchRes = null;
    try {
      batchRes = await handleTranslateMangaBatchUltra(
        {
          imageDataUrls: aiUnits.map((u) => u.aiDataUrl),
          sourceLang: settings.mangaSourceLang || 'auto',
          targetLang: settings.mangaTargetLang || 'vi',
          novelProfile: activeNovel,
          pageUrl,
          forceFresh,
          resetEvery: 999, // Keep 1 single Gemini chat for the entire chapter!
          totalChapterImages: job.total,
          batchIndex,
          totalBatches,
          shouldAbort: () => job.abort,
          onImageReady: (imgObj) => {
            const unit = aiUnits[imgObj.imageIndex];
            if (!unit || !Array.isArray(imgObj.regions) || imgObj.regions.length === 0) return;
            const remapped = mapUnitRegions(unit, imgObj.regions);
            if (remapped.length === 0) return;
            const src = unit.parentEntry.src;
            const merged = deduplicateOverlappingRegions([...(liveRegionsBySrc.get(src) || []), ...remapped]);
            liveRegionsBySrc.set(src, merged);
            // Stream live onto the manga page immediately while Gemini is still typing the next image!
            notifyTab({
              items: [{ src, dataUrl: unit.parentEntry.dataUrl, regions: merged }],
              maskMode,
              done: job.done,
              total: job.total,
              translatedRegions: job.translatedRegions + merged.length,
              streaming: true,
              finished: false
            });
          }
        },
        { tab: { id: sourceTabId, url: pageUrl } }
      );
    } catch (err) {
      appendDebugLog('BATCH_ERR', `batch=${batchIndex + 1}/${totalBatches} units=${aiUnits.length} err=${err?.message || err}`);
      console.warn(`[NovelLens] Batch (${aiUnits.length} units) error:`, err?.message || err);
    }

    if (job.abort || batchRes?.aborted) return [];

    const parsedList = Array.isArray(batchRes?.images) ? batchRes.images : [];
    const totalRegions = parsedList.reduce((s, x) => s + (x.regions?.length || 0), 0);
    const rawStr = String(batchRes?.rawText || '').trim();
    appendDebugLog(
      'BATCH_RES',
      `batch=${batchIndex + 1}/${totalBatches} units=${aiUnits.length} parsedImgs=${parsedList.length} regions=${totalRegions} rawLen=${rawStr.length}`
    );

    const isExplicitNoText =
      batchRes &&
      parsedList.length === 0 &&
      (/"images"\s*:\s*\[\s*\]/.test(rawStr) ||
        /không có chữ|không tìm thấy chữ|không chứa chữ|no text|no dialogue|no speech/i.test(rawStr));

    if (parsedList.length > 0 || isExplicitNoText) {
      if (isExplicitNoText) {
        appendDebugLog('NO_TEXT_OK', `batch=${batchIndex + 1}/${totalBatches} Gemini confirmed no text — skipping retries`);
      }
      const combinedBySrc = new Map();
      aiUnits.forEach((unit, idx) => {
        const match = parsedList.find((p) => p.imageIndex === idx) || parsedList[idx];
        const remapped = mapUnitRegions(unit, match?.regions || []);
        const prev = combinedBySrc.get(unit.parentEntry.src) || [];
        combinedBySrc.set(unit.parentEntry.src, [...prev, ...remapped]);
      });

      return validItems.map((entry) => {
        const regions = deduplicateOverlappingRegions(combinedBySrc.get(entry.src) || []);
        return {
          src: entry.src,
          dataUrl: regions.length > 0 ? entry.dataUrl : null,
          regions,
          ok: true
        };
      });
    }

    // Batch genuinely failed or returned refused/malformed response -> Smart Split Fallback in SAME chat!
    const nonBlankEntries = validItems.filter((it) => !it.isBlankPanel);
    if (nonBlankEntries.length > 1) {
      appendDebugLog(
        'SPLIT_FALLBACK',
        `batch=${batchIndex + 1}/${totalBatches} splitting ${nonBlankEntries.length} imgs (same chat); rawSample=${rawStr.slice(0, 120)}`
      );
      const mid = Math.ceil(nonBlankEntries.length / 2);
      const left = nonBlankEntries.slice(0, mid);
      const right = nonBlankEntries.slice(mid);
      await new Promise((r) => setTimeout(r, 600));
      const leftOut = await translateValidBatchWithFallback(left, {
        forceFresh: false,
        batchIndex,
        totalBatches,
        retried: true
      });
      if (job.abort) return leftOut;
      const rightOut = await translateValidBatchWithFallback(right, {
        forceFresh: false,
        batchIndex,
        totalBatches,
        retried: true
      });
      return [...leftOut, ...rightOut];
    }

    // Single image failed once -> retry once in the SAME chat
    if (!retried && nonBlankEntries.length === 1) {
      await new Promise((r) => setTimeout(r, 800));
      return translateValidBatchWithFallback(nonBlankEntries, {
        forceFresh: false,
        batchIndex,
        totalBatches,
        retried: true
      });
    }

    return nonBlankEntries.map((e) => ({ src: e.src, dataUrl: null, regions: [], ok: false }));
  };

  const storyMeta = extractStoryMetadata({
    pageUrl,
    pageTitle: payload.pageTitle || '',
    activeNovel,
    isSiteBound: Boolean(state?.isSiteBound),
    readerType: 'manga',
    domHints: payload.domHints || {}
  });
  const memberCtx = await getActiveMemberContext(settings);
  const dbEnabled = memberCtx.isMember && settings.dbSyncEnabled !== false;

  try {
    // Ensure Referer header rule is active for hotlink-protected CDNs (webtoons.com, comic.naver.com, etc.)
    await setMangaFetchRefererRule(pageUrl);

    // 0. Member Tier ONLY: Check MySQL DB first by (story_name + chapter + website + story_type='manga').
    // Guests bypass DB completely and use browser cache (step 1).
    if (!payload.forceFresh && !isIncremental && dbEnabled && storyMeta.isValid) {
      const dbRes = await lookupChapterInDb(settings.dbApiUrl, storyMeta, { token: memberCtx.token });
      if (dbRes.unauthorized) {
        await clearAuthSessionForUrl(settings.dbApiUrl);
      }
      if (dbRes.found && dbRes.chapter && !job.abort) {
        const { regionsBySrc, totalRegions: rawTotalRegions } = matchMangaOverlayToImages(dbRes.chapter, imageUrls);
        let filteredTotalRegions = 0;
        const filteredBySrc = {};
        for (const src of imageUrls) {
          const regs = filterRegions(regionsBySrc[src] || []);
          filteredBySrc[src] = regs;
          filteredTotalRegions += regs.length;
        }
        if (rawTotalRegions > 0) {
          const withBitmaps = await Promise.all(
            imageUrls.map(async (src) => {
              const regions = filteredBySrc[src] || [];
              if (regions.length === 0) return { src, dataUrl: null, regions: [] };
              try {
                const fetched = await fetchImageAsDataUrl(src, {
                  maxWidth: 960,
                  quality: 0.82,
                  pageUrl
                });
                return { src, dataUrl: fetched.dataUrl, regions };
              } catch {
                return { src, dataUrl: null, regions };
              }
            })
          );
          job.done = job.total;
          job.translatedRegions = filteredTotalRegions;
          appendDebugLog(
            'DB_HIT_MANGA',
            `${storyMeta.storyName} | ch.${storyMeta.chapter} | ${storyMeta.website} (${filteredTotalRegions} regions)`
          );
          fireAndForgetReadHistory(settings, memberCtx.token, storyMeta, {
            lastPageIndex: 0,
            isCompleted: 0
          });
          notifyTab({
            items: withBitmaps,
            maskMode,
            done: job.done,
            total: job.total,
            translatedRegions: job.translatedRegions,
            fromDb: true,
            dbMeta: storyMeta,
            finished: true
          });
          return;
        }
      }
    }

    // Silent DB-only probe on chapter navigation: exit quietly if not in DB
    if (payload.dbOnly) {
      return;
    }

    // 1. Check 5-chapter LRU cache next
    const cachedMap = {};
    if (!payload.forceFresh) {
      const cacheEntry = await getMangaChapterCache(pageUrl).catch(() => null);
      if (cacheEntry?.images) {
        Object.assign(cachedMap, cacheEntry.images);
      }
    }

    const pendingUrls = [];
    const cachedToRender = [];
    for (const src of imageUrls) {
      if (Array.isArray(cachedMap[src])) {
        cachedToRender.push({ src, regions: filterRegions(cachedMap[src]) });
      } else {
        pendingUrls.push(src);
      }
    }

    if (cachedToRender.length > 0 && !job.abort) {
      const withBitmaps = await Promise.all(
        cachedToRender.map(async (c) => {
          if (c.regions.length === 0) return { src: c.src, dataUrl: null, regions: [] };
          try {
            const fetched = await fetchImageAsDataUrl(c.src, {
              maxWidth: 960,
              quality: 0.82,
              pageUrl
            });
            return { src: c.src, dataUrl: fetched.dataUrl, regions: c.regions };
          } catch {
            return { src: c.src, dataUrl: null, regions: c.regions };
          }
        })
      );
      job.done += cachedToRender.length;
      job.translatedRegions += cachedToRender.reduce((s, c) => s + c.regions.length, 0);
      notifyTab({
        items: withBitmaps,
        maskMode,
        done: job.done,
        total: job.total,
        translatedRegions: job.translatedRegions,
        fromCache: pendingUrls.length === 0,
        finished: pendingUrls.length === 0
      });
      if (pendingUrls.length === 0) {
        // Member Tier ONLY: Backfill MySQL DB silently if chapter existed in browser cache
        if (dbEnabled && storyMeta.isValid && job.translatedRegions > 0) {
          const { content, overlayData } = buildMangaOverlayPayload(imageUrls, cachedMap);
          saveChapterToDb(
            settings.dbApiUrl,
            {
              ...storyMeta,
              content,
              overlayData,
              sourceLang: settings.mangaSourceLang || 'auto',
              targetLang: settings.mangaTargetLang || 'vi'
            },
            { token: memberCtx.token }
          )
            .then((saveRes) => {
              if (saveRes?.unauthorized) clearAuthSessionForUrl(settings.dbApiUrl).catch(() => {});
            })
            .catch(() => {});
          fireAndForgetReadHistory(settings, memberCtx.token, storyMeta, {
            lastPageIndex: 0,
            isCompleted: 0
          });
        }
        return;
      }
    }

    // 2. Split remaining URLs into batches and pipeline pre-fetching!
    const batches = [];
    for (let i = 0; i < pendingUrls.length; i += batchSize) {
      batches.push(pendingUrls.slice(i, i + batchSize));
    }

    const isSingleImageRetry = Boolean(payload.singleImageOnly);
    let currentFetchPromise = fetchBatchImages(batches[0]);
    let totalFetchedOk = 0;
    let lastFetchError = '';

    for (let bIdx = 0; bIdx < batches.length; bIdx++) {
      if (job.abort) break;

      const batchUrls = batches[bIdx];
      const fetchedBatch = await currentFetchPromise;

      // Immediately start pre-fetching the NEXT batch in parallel while Gemini translates this one!
      if (bIdx + 1 < batches.length && !job.abort) {
        currentFetchPromise = fetchBatchImages(batches[bIdx + 1]);
      }

      const validBatch = fetchedBatch.filter((b) => Boolean(b.dataUrl));
      if (validBatch.length === 0) {
        lastFetchError = fetchedBatch.find((b) => b.error)?.error || 'Không tải được ảnh từ trang truyện.';
        job.done += batchUrls.length;
        continue;
      }
      totalFetchedOk += validBatch.length;

      // 1 Chapter = 1 Dedicated Gemini Chat: start fresh on batch 0 of a new chapter (keep same chat for incremental infinite-scroll batches!)
      const startNewChapterChat = bIdx === 0 && !isSingleImageRetry && !isIncremental;
      const translatedItems = await translateValidBatchWithFallback(validBatch, {
        forceFresh: startNewChapterChat,
        batchIndex: bIdx,
        totalBatches: batches.length
      });
      if (job.abort) break;

      const renderedItems = [];
      const batchRegionCount = translatedItems.reduce((sum, it) => sum + (it.regions?.length || 0), 0);
      for (const item of translatedItems) {
        if (item.ok && batchRegionCount > 0) {
          cachedMap[item.src] = item.regions;
        }
        job.translatedRegions += item.regions.length;
        renderedItems.push({ src: item.src, dataUrl: item.dataUrl, regions: item.regions });
      }

      job.done += batchUrls.length;

      // Save incremental chapter cache only when we have actual translated regions
      if (job.translatedRegions > 0) {
        saveMangaChapterCache(pageUrl, cachedMap).catch(() => {});
      }

      notifyTab({
        items: renderedItems,
        maskMode,
        done: job.done,
        total: job.total,
        translatedRegions: job.translatedRegions,
        finished: bIdx === batches.length - 1
      });
    }

    // 3. Member Tier ONLY: Persist completed manga chapter translation to MySQL DB + auto-record history
    if (!job.abort && job.translatedRegions > 0 && dbEnabled && storyMeta.isValid) {
      let saveUrls = imageUrls;
      let saveRegionsMap = cachedMap;

      // For single image retry or infinite-scroll incremental batches, merge with existing DB record instead of overwriting earlier pages
      if (isSingleImageRetry || isIncremental) {
        const existingDb = await lookupChapterInDb(settings.dbApiUrl, storyMeta, {
          token: memberCtx.token
        }).catch(() => null);
        const existingImages = existingDb?.chapter?.overlay_data?.images;
        if (Array.isArray(existingImages) && existingImages.length > 0) {
          saveUrls = existingImages.map((im) => im.src);
          const merged = {};
          for (const im of existingImages) {
            merged[im.src] = im.regions || [];
          }
          for (const [src, regs] of Object.entries(cachedMap)) {
            if (!saveUrls.includes(src)) saveUrls.push(src);
            merged[src] = regs;
          }
          saveRegionsMap = merged;
        }
      }

      const { content, overlayData } = buildMangaOverlayPayload(saveUrls, saveRegionsMap);
      saveChapterToDb(
        settings.dbApiUrl,
        {
          ...storyMeta,
          content,
          overlayData,
          sourceLang: settings.mangaSourceLang || 'auto',
          targetLang: settings.mangaTargetLang || 'vi'
        },
        { token: memberCtx.token }
      )
        .then((res) => {
          if (res?.unauthorized) {
            clearAuthSessionForUrl(settings.dbApiUrl).catch(() => {});
            return;
          }
          if (res?.saved) {
            appendDebugLog(
              'DB_SAVE_MANGA',
              `${storyMeta.storyName} | ch.${storyMeta.chapter} | ${storyMeta.website} (id=${res.id})`
            );
          }
          fireAndForgetReadHistory(settings, memberCtx.token, storyMeta, {
            lastPageIndex: Math.max(0, imageUrls.length - 1),
            isCompleted: 1
          });
        })
        .catch(() => {});
    }

    if (!job.abort && totalFetchedOk === 0 && pendingUrls.length > 0) {
      const msg = `Không tải được ảnh nào trên trang này (${lastFetchError || 'bị chặn truy cập ảnh'}).`;
      appendDebugLog('JOB_FAIL_FETCH', msg);
      notifyTab({
        items: [],
        done: job.done,
        total: job.total,
        error: msg,
        finished: true
      });
    }

    if (job.abort) {
      notifyTab({
        items: [],
        done: job.done,
        total: job.total,
        translatedRegions: job.translatedRegions,
        aborted: true,
        finished: true
      });
    }
  } catch (err) {
    notifyTab({
      items: [],
      done: job.done,
      total: job.total,
      error: err?.message || 'Lỗi dịch chapter truyện tranh.',
      finished: true
    });
  } finally {
    clearInterval(keepaliveTimer);
    job.running = false;
  }
}

async function getActiveMemberContext(settings) {
  const apiUrl = settings?.dbApiUrl || DEFAULT_CLOUD_DB_API_URL;
  const session = await getAuthSessionForUrl(apiUrl);
  return {
    isMember: Boolean(session?.token),
    token: session?.token || '',
    session,
    apiUrl,
    serverOrigin: normalizeOriginKey(apiUrl)
  };
}

async function getAuthTokenForOrigin(apiUrl) {
  const session = await getAuthSessionForUrl(apiUrl || DEFAULT_CLOUD_DB_API_URL);
  return session?.token || '';
}

function fireAndForgetReadHistory(settings, token, meta, { lastPageIndex = 0, isCompleted = 1 } = {}) {
  if (!token || settings?.dbSyncEnabled === false || settings?.autoTrackReadHistory === false) return;
  if (!meta?.isValid) return;
  upsertReadHistoryInDb(settings.dbApiUrl, token, {
    storyName: meta.storyName,
    storyType: meta.storyType,
    chapter: meta.chapter,
    website: meta.website,
    chapterUrl: meta.sourceUrl || '',
    lastPageIndex,
    isCompleted
  })
    .then((res) => {
      if (res?.unauthorized) {
        clearAuthSessionForUrl(settings.dbApiUrl).catch(() => {});
      }
    })
    .catch(() => {});
}

async function refreshEntitlementsIfNeeded(apiUrl, session, { force = false } = {}) {
  if (!session?.token) return null;
  if (!force && !isEntitlementsStale(session)) {
    return getSanitizedAuthForUrl(apiUrl);
  }
  const entRes = await fetchMyEntitlements(apiUrl, session.token);
  if (entRes?.unauthorized) {
    await clearAuthSessionForUrl(apiUrl);
    return null;
  }
  if (entRes?.ok && entRes.data) {
    return saveAuthSessionForUrl(apiUrl, {
      token: session.token,
      expiresAt: session.expiresAt,
      user: entRes.data.user || session.user,
      permissions: entRes.data.permissions || session.permissions,
      features: entRes.data.features || session.features,
      storagePlan: entRes.data.storagePlan || session.storagePlan
    });
  }
  return getSanitizedAuthForUrl(apiUrl);
}

async function ensureFeatureAllowed(flagKey, settings = null) {
  const resolvedSettings = settings || (await getSettings());
  const ctx = await getActiveMemberContext(resolvedSettings);
  // Guest mode keeps all local features enabled with 0 server calls
  if (!ctx.isMember) {
    return { ok: true, settings: resolvedSettings, ctx };
  }
  const auth = await refreshEntitlementsIfNeeded(ctx.apiUrl, ctx.session);
  if (auth && !isFeatureEnabledClient(auth, flagKey)) {
    return {
      ok: false,
      featureDisabled: true,
      code: 'FEATURE_DISABLED',
      error: `Tính năng (${flagKey}) đang tạm tắt bởi Quản trị viên cho tài khoản của bạn.`
    };
  }
  return { ok: true, settings: resolvedSettings, ctx };
}

async function ensureMemberAuth() {
  const settings = await getSettings();
  const ctx = await getActiveMemberContext(settings);
  if (!ctx.isMember) {
    return {
      ok: false,
      requiresAuth: true,
      error: 'Tính năng này yêu cầu đăng nhập tài khoản Thành viên. Chế độ Khách đang sử dụng cache trình duyệt.',
      settings,
      ctx
    };
  }
  return { ok: true, settings, ctx };
}

async function ensureAdminAuth() {
  const guard = await ensureMemberAuth();
  if (!guard.ok) return guard;
  const role = String(guard.ctx.session?.user?.role || '').toLowerCase();
  if (role !== 'admin' && role !== 'super_admin') {
    return {
      ok: false,
      forbidden: true,
      error: 'Khu vực này chỉ dành cho tài khoản có quyền Admin hoặc Super Admin.'
    };
  }
  return guard;
}

async function normalizeProtectedApiResponse(apiUrl, res, fallbackError) {
  if (res?.unauthorized) {
    await clearAuthSessionForUrl(apiUrl);
    return {
      ok: false,
      unauthorized: true,
      error:
        'Phiên đăng nhập đã hết hạn — tiện ích đã chuyển về chế độ Khách (cache trình duyệt). Vui lòng đăng nhập lại.'
    };
  }
  if (res?.featureDisabled || (res?.forbidden && res?.code === 'PERMISSION_DENIED')) {
    const session = await getAuthSessionForUrl(apiUrl);
    if (session?.token) {
      await refreshEntitlementsIfNeeded(apiUrl, session, { force: true }).catch(() => {});
    }
  }
  if (!res?.ok) {
    return {
      ok: false,
      offline: Boolean(res?.offline),
      forbidden: Boolean(res?.forbidden),
      featureDisabled: Boolean(res?.featureDisabled),
      code: res?.code || '',
      rateLimited: Boolean(res?.rateLimited),
      error: res?.error || fallbackError
    };
  }
  return { ok: true, data: res.data };
}

async function handleDbLookupChapter(payload = {}, sender = null) {
  const pageUrl = payload.pageUrl || sender?.tab?.url || '';
  const state = await resolveNovelForUrl(pageUrl);
  const { settings, activeNovel, isSiteBound } = state;
  const memberCtx = await getActiveMemberContext(settings);
  if (!memberCtx.isMember) {
    return { found: false, skipped: true, requiresAuth: true };
  }
  if (settings.dbSyncEnabled === false) {
    return { found: false, disabled: true };
  }
  const fg = await ensureFeatureAllowed('db_chapter_sync', settings);
  if (!fg.ok) {
    return { found: false, disabled: true, featureDisabled: true, error: fg.error };
  }

  const readerType = payload.readerType || (settings.readerType === 'manga' ? 'manga' : 'novel');
  const meta = extractStoryMetadata({
    pageUrl,
    pageTitle: payload.pageTitle || '',
    activeNovel,
    isSiteBound,
    readerType,
    domHints: payload.domHints || {}
  });

  if (!meta.isValid) {
    return { found: false, meta };
  }

  const dbRes = await lookupChapterInDb(settings.dbApiUrl, meta, { token: memberCtx.token });
  if (dbRes.unauthorized) {
    await clearAuthSessionForUrl(settings.dbApiUrl);
    return { found: false, unauthorized: true, meta };
  }
  if (!dbRes.found || !dbRes.chapter) {
    return { found: false, offline: Boolean(dbRes.offline), meta };
  }

  if (meta.storyType === 'novel' && Array.isArray(payload.paragraphs)) {
    const { translationsByIndex, matchedCount } = matchNovelOverlayToItems(
      dbRes.chapter,
      payload.paragraphs
    );
    if (matchedCount > 0) {
      appendDebugLog(
        'DB_HIT_NOVEL',
        `${meta.storyName} | ch.${meta.chapter} | ${meta.website} (${matchedCount}/${payload.paragraphs.length} đoạn)`
      );
      fireAndForgetReadHistory(settings, memberCtx.token, meta, {
        lastPageIndex: 0,
        isCompleted: 0
      });
      return {
        found: true,
        translationsByIndex,
        matchedCount,
        meta,
        savedAt: dbRes.chapter.saved_at || null
      };
    }
    return { found: false, meta };
  }

  return { found: true, chapter: dbRes.chapter, meta };
}

async function handleDbSaveChapter(payload = {}, sender = null) {
  const pageUrl = payload.pageUrl || sender?.tab?.url || '';
  const state = await resolveNovelForUrl(pageUrl);
  const { settings, activeNovel, isSiteBound } = state;
  const memberCtx = await getActiveMemberContext(settings);
  if (!memberCtx.isMember) {
    return { saved: false, skipped: true, requiresAuth: true };
  }
  if (settings.dbSyncEnabled === false) {
    return { saved: false, disabled: true };
  }
  const fg = await ensureFeatureAllowed('db_chapter_sync', settings);
  if (!fg.ok) {
    return { saved: false, disabled: true, featureDisabled: true, error: fg.error };
  }

  const readerType = payload.readerType || (settings.readerType === 'manga' ? 'manga' : 'novel');
  const meta = extractStoryMetadata({
    pageUrl,
    pageTitle: payload.pageTitle || '',
    activeNovel,
    isSiteBound,
    readerType,
    domHints: payload.domHints || {}
  });

  if (!meta.isValid) {
    return { saved: false, skipped: true, meta };
  }

  let content = typeof payload.content === 'string' ? payload.content.trim() : '';
  let overlayData = payload.overlayData || null;

  if (meta.storyType === 'novel' && Array.isArray(payload.paragraphs) && payload.paragraphs.length > 0) {
    const built = buildNovelOverlayPayload(payload.paragraphs);
    content = built.content;
    overlayData = built.overlayData;
  }

  if (!content) {
    return { saved: false, skipped: true, meta };
  }

  const res = await saveChapterToDb(
    settings.dbApiUrl,
    {
      ...meta,
      content,
      overlayData,
      sourceLang: payload.sourceLang || (meta.storyType === 'manga' ? settings.mangaSourceLang : settings.sourceLang) || 'auto',
      targetLang: payload.targetLang || (meta.storyType === 'manga' ? settings.mangaTargetLang : settings.targetLang) || 'vi'
    },
    { token: memberCtx.token }
  );

  if (res.unauthorized) {
    await clearAuthSessionForUrl(settings.dbApiUrl);
    return { saved: false, unauthorized: true, meta };
  }

  if (res.saved) {
    appendDebugLog(
      'DB_SAVE_NOVEL',
      `${meta.storyName} | ch.${meta.chapter} | ${meta.website} (id=${res.id})`
    );
    const totalCount = Array.isArray(payload.paragraphs) ? Math.max(0, payload.paragraphs.length - 1) : 0;
    fireAndForgetReadHistory(settings, memberCtx.token, meta, {
      lastPageIndex: totalCount,
      isCompleted: 1
    });
  }
  return { ...res, meta };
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
        const mutatesServerConfig =
          payload &&
          (Object.prototype.hasOwnProperty.call(payload, 'dbPreset') ||
            Object.prototype.hasOwnProperty.call(payload, 'dbApiUrl') ||
            Object.prototype.hasOwnProperty.call(payload, 'dbCloudUrl'));
        if (mutatesServerConfig) {
          const adminGuard = await ensureAdminAuth();
          if (!adminGuard.ok) return adminGuard;
        }
        // When user explicitly turns OFF Auto-Next Chapter from a reading tab, ensure activeReadingDomain
        // is anchored to this tab so switching to another website immediately pauses the extension!
        const nextPayload = { ...(payload || {}) };
        if (nextPayload.ttsAutoNextChapter === false && !nextPayload.activeReadingDomain && sender?.tab?.url) {
          const curDomain = extractNormalizedDomain(sender.tab.url);
          if (curDomain) nextPayload.activeReadingDomain = curDomain;
        }
        const updated = await saveSettings(nextPayload);
        const auth = await getSanitizedAuthForUrl(updated.dbApiUrl);
        return { ok: true, data: { ...updated, _auth: auth } };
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
        const fg = await ensureFeatureAllowed('gemini_api_mode');
        if (!fg.ok) return fg;
        const result = await handleResearchNovel(payload);
        return { ok: true, data: result };
      }

      case ACTIONS.TRANSLATE_BATCH: {
        const fgNovel = await ensureFeatureAllowed('web_novel_translate');
        if (!fgNovel.ok) return fgNovel;
        const fgApi = await ensureFeatureAllowed('gemini_api_mode');
        if (!fgApi.ok) return fgApi;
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

      case ACTIONS.RESET_GEMINI_ULTRA_SESSION: {
        await chrome.storage.local.set({
          [STORAGE_KEYS.ULTRA_SESSION]: { tabId: null, windowId: null, sendCount: 0 }
        });
        return { ok: true, data: { reset: true } };
      }

      case ACTIONS.OPEN_GEMINI_ULTRA: {
        const result = await handleOpenGeminiUltra(payload, sender);
        return { ok: true, data: result };
      }

      case ACTIONS.FOCUS_GEMINI_ULTRA: {
        const result = await handleFocusGeminiUltra();
        return { ok: true, data: result };
      }

      case ACTIONS.FETCH_IMAGE_DATA_URL: {
        const result = await fetchImageAsDataUrl(payload.url, {
          maxWidth: payload.maxWidth || 960,
          quality: payload.quality || 0.78,
          pageUrl: payload.pageUrl || sender?.tab?.url || ''
        });
        return { ok: true, data: result };
      }

      case ACTIONS.TRANSLATE_MANGA_BATCH_ULTRA: {
        const fg = await ensureFeatureAllowed('manga_translate');
        if (!fg.ok) return fg;
        const result = await handleTranslateMangaBatchUltra(payload, sender);
        return { ok: true, data: result };
      }

      case ACTIONS.START_MANGA_CHAPTER_JOB: {
        const fg = await ensureFeatureAllowed('manga_translate');
        if (!fg.ok) return fg;
        const tabId = payload.sourceTabId || sender?.tab?.id;
        if (!tabId) return { ok: false, error: 'Không xác định được tab truyện tranh.' };
        // Launch background job asynchronously so it survives tab switches & popup close
        runMangaChapterJob(tabId, payload).catch((err) => {
          console.error('[NovelLens Manga Job Error]', err);
        });
        return {
          ok: true,
          data: { started: true, total: Array.isArray(payload.imageUrls) ? payload.imageUrls.length : 0 }
        };
      }

      case ACTIONS.STOP_MANGA_CHAPTER_JOB: {
        const tabId = payload.sourceTabId || sender?.tab?.id;
        if (tabId && activeMangaJobs.has(tabId)) {
          activeMangaJobs.get(tabId).abort = true;
        } else {
          for (const job of activeMangaJobs.values()) job.abort = true;
        }
        return { ok: true, data: { stopped: true } };
      }

      case ACTIONS.GET_MANGA_JOB_STATUS: {
        const tabId = payload.sourceTabId || sender?.tab?.id;
        const job = tabId ? activeMangaJobs.get(tabId) : null;
        return {
          ok: true,
          data: job
            ? {
                running: job.running,
                done: job.done,
                total: job.total,
                translatedRegions: job.translatedRegions
              }
            : { running: false, done: 0, total: 0, translatedRegions: 0 }
        };
      }

      case ACTIONS.GET_MANGA_CHAPTER_CACHE: {
        const entry = await getMangaChapterCache(payload.url || sender?.tab?.url || '');
        return { ok: true, data: entry };
      }

      case ACTIONS.SAVE_MANGA_CHAPTER_CACHE: {
        await saveMangaChapterCache(payload.url || sender?.tab?.url || '', payload.images || {});
        return { ok: true, data: { saved: true } };
      }

      case ACTIONS.DB_TEST_CONNECTION: {
        // Testing a custom server URL is restricted strictly to Admin / Super Admin.
        // Reading health/quota stats of the already-configured server is allowed for signed-in members (#library).
        const guard = payload?.dbApiUrl ? await ensureAdminAuth() : await ensureMemberAuth();
        if (!guard.ok) return guard;
        const apiUrl = payload?.dbApiUrl || guard.settings.dbApiUrl;
        const info = await checkDbHealth(apiUrl);
        return { ok: true, data: info };
      }

      case ACTIONS.DB_LOOKUP_CHAPTER: {
        const result = await handleDbLookupChapter(payload, sender);
        return { ok: true, data: result };
      }

      case ACTIONS.DB_SAVE_CHAPTER: {
        const result = await handleDbSaveChapter(payload, sender);
        return { ok: true, data: result };
      }

      // ---------------------------------------------------------------------
      // Phase 2 Auth & Session Management (Origin-Scoped)
      // ---------------------------------------------------------------------
      case ACTIONS.AUTH_GET_STATUS: {
        const settings = await getSettings();
        const apiUrl = payload.dbApiUrl || settings.dbApiUrl;
        const origin = normalizeOriginKey(apiUrl);
        let auth = await getSanitizedAuthForUrl(apiUrl);
        let serverInfo = null;
        let offline = false;
        let expired = false;

        if (payload.verifyRemote) {
          try {
            serverInfo = await checkDbHealth(apiUrl);
          } catch {
            offline = true;
          }

          if (auth.loggedIn && !offline) {
            const session = await getAuthSessionForUrl(apiUrl);
            if (session?.token) {
              const meRes = await getAuthMe(apiUrl, session.token);
              if (meRes.unauthorized) {
                auth = await clearAuthSessionForUrl(apiUrl);
                expired = true;
              } else if (meRes.ok && meRes.data?.user) {
                auth = await saveAuthSessionForUrl(apiUrl, {
                  token: session.token,
                  expiresAt: session.expiresAt,
                  user: meRes.data.user,
                  permissions: meRes.data.permissions || null,
                  features: meRes.data.features || null,
                  storagePlan: meRes.data.storagePlan || null
                });
              }
            }
          }
        }

        return {
          ok: true,
          data: {
            ...auth,
            serverOrigin: origin,
            serverInfo,
            offline,
            expired
          }
        };
      }

      case ACTIONS.AUTH_REGISTER: {
        const settings = await getSettings();
        const apiUrl = payload.dbApiUrl || settings.dbApiUrl;
        const res = await registerAuth(apiUrl, {
          username: payload.username,
          email: payload.email,
          password: payload.password,
          displayName: payload.displayName || payload.display_name || ''
        });
        if (!res.ok) {
          return { ok: false, offline: Boolean(res.offline), rateLimited: Boolean(res.rateLimited), error: res.error };
        }
        let token = res.data?.token || '';
        let expiresAt = res.data?.expires_at || null;
        let user = res.data?.user || null;
        let permissions = res.data?.permissions || null;
        let features = res.data?.features || null;
        // Fallback login if an older server didn't return token on register
        if (!token && user) {
          const loginRes = await loginAuth(apiUrl, {
            identifier: payload.username || payload.email,
            password: payload.password
          });
          if (loginRes.ok && loginRes.data?.token) {
            token = loginRes.data.token;
            expiresAt = loginRes.data.expires_at || null;
            user = loginRes.data.user || user;
            permissions = loginRes.data.permissions || permissions;
            features = loginRes.data.features || features;
          }
        }
        const auth = token
          ? await saveAuthSessionForUrl(apiUrl, {
              token,
              expiresAt,
              user,
              permissions,
              features,
              storagePlan: res.data?.storagePlan || null
            })
          : await getSanitizedAuthForUrl(apiUrl);
        return { ok: true, data: auth };
      }

      case ACTIONS.AUTH_LOGIN: {
        const settings = await getSettings();
        const apiUrl = payload.dbApiUrl || settings.dbApiUrl;
        const res = await loginAuth(apiUrl, {
          identifier: payload.identifier || payload.username || payload.email,
          password: payload.password
        });
        if (!res.ok) {
          return {
            ok: false,
            offline: Boolean(res.offline),
            unauthorized: Boolean(res.unauthorized),
            rateLimited: Boolean(res.rateLimited),
            error: res.error
          };
        }
        const auth = await saveAuthSessionForUrl(apiUrl, {
          token: res.data.token,
          expiresAt: res.data.expires_at || null,
          user: res.data.user,
          permissions: res.data.permissions || null,
          features: res.data.features || null,
          storagePlan: res.data.storagePlan || null
        });
        return { ok: true, data: auth };
      }

      case ACTIONS.AUTH_UPDATE_PROFILE: {
        const guard = await ensureMemberAuth();
        if (!guard.ok) return guard;
        const res = await updateAuthProfile(guard.ctx.apiUrl, guard.ctx.token, {
          displayName: payload.displayName ?? payload.display_name,
          currentPassword: payload.currentPassword ?? payload.current_password,
          newPassword: payload.newPassword ?? payload.new_password
        });
        // Wrong current_password returns 401 — do NOT wipe active session unless token itself was rejected!
        if (res.unauthorized && !payload.newPassword && !payload.new_password) {
          await clearAuthSessionForUrl(guard.ctx.apiUrl);
          return { ok: false, unauthorized: true, error: res.error };
        }
        if (!res.ok) {
          return { ok: false, offline: Boolean(res.offline), error: res.error };
        }
        const updatedAuth = await saveAuthSessionForUrl(guard.ctx.apiUrl, {
          token: guard.ctx.token,
          expiresAt: guard.ctx.session?.expiresAt || null,
          user: res.data.user
        });
        return {
          ok: true,
          data: {
            ...updatedAuth,
            revokedOtherSessions: Number(res.data?.revoked_other_sessions || 0)
          }
        };
      }

      case ACTIONS.ADMIN_GET_OVERVIEW: {
        const guard = await ensureAdminAuth();
        if (!guard.ok) return guard;
        const res = await getAdminOverviewInDb(guard.ctx.apiUrl, guard.ctx.token);
        return normalizeProtectedApiResponse(
          guard.ctx.apiUrl,
          res,
          'Không thể tải thông tin quản trị quyền & chức năng từ DB.'
        );
      }

      case ACTIONS.ADMIN_TOGGLE_FEATURE: {
        const guard = await ensureAdminAuth();
        if (!guard.ok) return guard;
        const res = await toggleFeatureFlagInDb(guard.ctx.apiUrl, guard.ctx.token, payload.flagKey, {
          defaultEnabled: payload.defaultEnabled,
          roleCode: payload.roleCode || null,
          enabled: payload.enabled
        });
        return normalizeProtectedApiResponse(
          guard.ctx.apiUrl,
          res,
          'Không thể cập nhật trạng thái chức năng.'
        );
      }

      case ACTIONS.AUTH_LOGOUT: {
        const settings = await getSettings();
        const apiUrl = payload.dbApiUrl || settings.dbApiUrl;
        const session = await getAuthSessionForUrl(apiUrl);
        let revokedSessions = 0;
        if (session?.token) {
          const res = await logoutAuth(apiUrl, session.token, {
            allDevices: Boolean(payload.allDevices)
          }).catch(() => null);
          revokedSessions = Number(res?.data?.revoked_sessions || (res?.ok ? 1 : 0));
        }
        const guestAuth = await clearAuthSessionForUrl(apiUrl);
        return {
          ok: true,
          data: { loggedOut: true, revokedSessions, auth: guestAuth }
        };
      }

      // ---------------------------------------------------------------------
      // Phase 2 Reading History (Member Tier Only)
      // ---------------------------------------------------------------------
      case ACTIONS.HISTORY_UPSERT: {
        const pageUrl = payload.pageUrl || sender?.tab?.url || '';
        const state = await resolveNovelForUrl(pageUrl);
        const { settings, activeNovel, isSiteBound } = state;
        const ctx = await getActiveMemberContext(settings);
        if (!ctx.isMember || settings.dbSyncEnabled === false || settings.autoTrackReadHistory === false) {
          return { ok: true, data: { saved: false, skipped: true, requiresAuth: !ctx.isMember } };
        }

        const readerType = payload.readerType || (settings.readerType === 'manga' ? 'manga' : 'novel');
        const meta = payload.storyName && payload.chapter && payload.website
          ? {
              storyName: payload.storyName,
              storyType: readerType === 'manga' ? 'manga' : 'novel',
              chapter: payload.chapter,
              website: payload.website,
              sourceUrl: pageUrl,
              isValid: true
            }
          : extractStoryMetadata({
              pageUrl,
              pageTitle: payload.pageTitle || '',
              activeNovel,
              isSiteBound,
              readerType,
              domHints: payload.domHints || {}
            });

        if (!meta.isValid) {
          return { ok: true, data: { saved: false, skipped: true } };
        }

        const res = await upsertReadHistoryInDb(ctx.apiUrl, ctx.token, {
          storyName: meta.storyName,
          storyType: meta.storyType,
          chapter: meta.chapter,
          website: meta.website,
          chapterUrl: meta.sourceUrl || pageUrl,
          lastPageIndex: Math.max(0, Number(payload.lastPageIndex ?? payload.last_page_index ?? 0)),
          isCompleted: payload.isCompleted === undefined ? 0 : payload.isCompleted ? 1 : 0
        });
        if (res.unauthorized) {
          await clearAuthSessionForUrl(ctx.apiUrl);
          return { ok: true, data: { saved: false, unauthorized: true } };
        }
        return {
          ok: true,
          data: {
            saved: Boolean(res.ok && res.data?.saved),
            record: res.data?.record || null,
            offline: Boolean(res.offline)
          }
        };
      }

      case ACTIONS.HISTORY_LOOKUP_CURRENT: {
        const pageUrl = payload.pageUrl || sender?.tab?.url || '';
        const state = await resolveNovelForUrl(pageUrl);
        const { settings, activeNovel, isSiteBound } = state;
        const ctx = await getActiveMemberContext(settings);
        if (!ctx.isMember || settings.dbSyncEnabled === false) {
          return { ok: true, data: { found: false, skipped: true, requiresAuth: !ctx.isMember } };
        }

        const readerType = payload.readerType || (settings.readerType === 'manga' ? 'manga' : 'novel');
        const meta = extractStoryMetadata({
          pageUrl,
          pageTitle: payload.pageTitle || '',
          activeNovel,
          isSiteBound,
          readerType,
          domHints: payload.domHints || {}
        });
        if (!meta.isValid) {
          return { ok: true, data: { found: false, skipped: true } };
        }

        const res = await listReadHistoryInDb(ctx.apiUrl, ctx.token, {
          storyType: meta.storyType,
          storyName: meta.storyName,
          website: meta.website,
          chapter: meta.chapter,
          limit: 5,
          offset: 0
        });
        if (res.unauthorized) {
          await clearAuthSessionForUrl(ctx.apiUrl);
          return { ok: true, data: { found: false, unauthorized: true } };
        }
        if (!res.ok) {
          return { ok: true, data: { found: false, offline: Boolean(res.offline) } };
        }
        const rows = Array.isArray(res.data?.history) ? res.data.history : [];
        const exact =
          rows.find(
            (r) =>
              r.story_name.toLowerCase() === meta.storyName.toLowerCase() &&
              r.chapter.toLowerCase() === meta.chapter.toLowerCase() &&
              r.website.toLowerCase() === meta.website.toLowerCase()
          ) || rows[0] || null;

        return { ok: true, data: { found: Boolean(exact), record: exact, meta } };
      }

      case ACTIONS.HISTORY_LIST: {
        const guard = await ensureMemberAuth();
        if (!guard.ok) return guard;
        const res = await listReadHistoryInDb(guard.ctx.apiUrl, guard.ctx.token, payload);
        return normalizeProtectedApiResponse(guard.ctx.apiUrl, res, 'Không thể tải lịch sử đọc.');
      }

      case ACTIONS.HISTORY_RESUME_LIST: {
        const guard = await ensureMemberAuth();
        if (!guard.ok) return guard;
        const res = await listResumeHistoryInDb(guard.ctx.apiUrl, guard.ctx.token, payload);
        return normalizeProtectedApiResponse(guard.ctx.apiUrl, res, 'Không thể tải danh sách đọc tiếp.');
      }

      case ACTIONS.HISTORY_DELETE: {
        const guard = await ensureMemberAuth();
        if (!guard.ok) return guard;
        const res = await deleteReadHistoryInDb(guard.ctx.apiUrl, guard.ctx.token, payload.id);
        return normalizeProtectedApiResponse(guard.ctx.apiUrl, res, 'Không thể xóa mục lịch sử đọc.');
      }

      // ---------------------------------------------------------------------
      // Phase 2 Saved Chapter DB Library (Member Tier Only)
      // ---------------------------------------------------------------------
      case ACTIONS.DB_LIST_CHAPTERS: {
        const guard = await ensureMemberAuth();
        if (!guard.ok) return guard;
        const fg = await ensureFeatureAllowed('db_chapter_library_read', guard.settings);
        if (!fg.ok) return fg;
        const res = await listChaptersInDb(guard.ctx.apiUrl, payload, { token: guard.ctx.token });
        return normalizeProtectedApiResponse(guard.ctx.apiUrl, res, 'Không thể tải Kho Chapter DB.');
      }

      case ACTIONS.DB_LIST_STORIES: {
        const guard = await ensureMemberAuth();
        if (!guard.ok) return guard;
        const fg = await ensureFeatureAllowed('db_chapter_library_read', guard.settings);
        if (!fg.ok) return fg;
        const res = await listStoriesInDb(guard.ctx.apiUrl, payload, { token: guard.ctx.token });
        return normalizeProtectedApiResponse(guard.ctx.apiUrl, res, 'Không thể tải danh sách bộ truyện trong DB.');
      }

      case ACTIONS.DB_GET_CHAPTER: {
        const guard = await ensureMemberAuth();
        if (!guard.ok) return guard;
        const fg = await ensureFeatureAllowed('db_chapter_library_read', guard.settings);
        if (!fg.ok) return fg;
        const res = await getChapterByIdInDb(guard.ctx.apiUrl, payload.id, { token: guard.ctx.token });
        return normalizeProtectedApiResponse(guard.ctx.apiUrl, res, 'Không thể tải chi tiết chapter.');
      }

      case ACTIONS.DB_UPDATE_CHAPTER: {
        const guard = await ensureMemberAuth();
        if (!guard.ok) return guard;
        const fg = await ensureFeatureAllowed('db_chapter_library_edit', guard.settings);
        if (!fg.ok) return fg;
        const res = await updateChapterInDb(
          guard.ctx.apiUrl,
          payload.id,
          {
            content: payload.content,
            overlayData: payload.overlayData ?? payload.overlay_data,
            sourceUrl: payload.sourceUrl ?? payload.source_url
          },
          { token: guard.ctx.token }
        );
        return normalizeProtectedApiResponse(guard.ctx.apiUrl, res, 'Không thể lưu bản chỉnh sửa chapter.');
      }

      case ACTIONS.DB_DELETE_CHAPTER: {
        const guard = await ensureMemberAuth();
        if (!guard.ok) return guard;
        const fg = await ensureFeatureAllowed('db_chapter_library_delete', guard.settings);
        if (!fg.ok) return fg;
        const res = await deleteChapterInDb(guard.ctx.apiUrl, payload.id, { token: guard.ctx.token });
        return normalizeProtectedApiResponse(guard.ctx.apiUrl, res, 'Không thể xóa chapter khỏi DB.');
      }

      case ACTIONS.GET_DEBUG_LOGS: {
        const logs = await getDebugLogs();
        return { ok: true, data: { logs } };
      }

      case ACTIONS.CLEAR_DEBUG_LOGS: {
        await clearDebugLogs();
        return { ok: true, data: { cleared: true } };
      }

      case ACTIONS.R2_GET_AUDIO_CHUNK: {
        const settings = await getSettings();
        const apiBase = String(settings.dbApiUrl || DEFAULT_CLOUD_DB_API_URL).replace(/\/+$/, '');
        const token = await getAuthTokenForOrigin(apiBase);
        if (!token) return { ok: false, error: 'Chưa đăng nhập' };
        const q = new URLSearchParams({
          chapterKey: String(payload.chapterKey || ''),
          chunkIndex: String(payload.chunkIndex ?? 0)
        });
        const r2Ctrl = new AbortController();
        const r2Timer = setTimeout(() => r2Ctrl.abort(), 1400);
        try {
          const resp = await fetch(`${apiBase}/api/audio/chunk?${q.toString()}`, {
            headers: { Authorization: `Bearer ${token}` },
            signal: r2Ctrl.signal
          });
          if (!resp.ok) return { ok: false, error: `HTTP ${resp.status}`, notFound: resp.status === 404 };
          const json = await resp.json().catch(() => null);
          return json?.ok && json.audioDataUrl
            ? { ok: true, data: { audioDataUrl: json.audioDataUrl } }
            : { ok: false, error: 'Not found', notFound: true };
        } catch {
          return { ok: false, error: 'R2 lookup timeout' };
        } finally {
          clearTimeout(r2Timer);
        }
      }

      case ACTIONS.R2_PUT_AUDIO_CHUNK: {
        const settings = await getSettings();
        const apiBase = String(settings.dbApiUrl || DEFAULT_CLOUD_DB_API_URL).replace(/\/+$/, '');
        const token = await getAuthTokenForOrigin(apiBase);
        if (!token) return { ok: false, error: 'Chưa đăng nhập' };
        const resp = await fetch(`${apiBase}/api/audio/chunk`, {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`
          },
          body: JSON.stringify({
            chapterKey: payload.chapterKey,
            chunkIndex: payload.chunkIndex,
            audioDataUrl: payload.audioDataUrl
          })
        });
        return { ok: resp.ok, data: { synced: resp.ok } };
      }

      case ACTIONS.R2_AUDIO_CHAPTER_STATUS: {
        const settings = await getSettings();
        const apiBase = String(settings.dbApiUrl || DEFAULT_CLOUD_DB_API_URL).replace(/\/+$/, '');
        const token = await getAuthTokenForOrigin(apiBase);
        if (!token) return { ok: true, data: { r2Enabled: false, statuses: {} } };
        const urls = Array.isArray(payload.urls) ? payload.urls : [];
        if (urls.length === 0) return { ok: true, data: { r2Enabled: true, statuses: {} } };
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 12000);
        try {
          const resp = await fetch(`${apiBase}/api/audio/chapter-status`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${token}`
            },
            body: JSON.stringify({ urls }),
            signal: ctrl.signal
          });
          if (!resp.ok) return { ok: false, error: `HTTP ${resp.status}` };
          const json = await resp.json().catch(() => null);
          return {
            ok: true,
            data: {
              r2Enabled: Boolean(json?.r2Enabled),
              statuses: json?.statuses || {}
            }
          };
        } catch (err) {
          return { ok: false, error: err?.message || 'Không kiểm tra được trạng thái giọng đọc R2.' };
        } finally {
          clearTimeout(timer);
        }
      }

      case ACTIONS.R2_AUDIO_CHAPTER_DOWNLOAD: {
        const settings = await getSettings();
        const apiBase = String(settings.dbApiUrl || DEFAULT_CLOUD_DB_API_URL).replace(/\/+$/, '');
        const token = await getAuthTokenForOrigin(apiBase);
        if (!token) return { ok: false, error: 'Vui lòng đăng nhập để tải giọng đọc.' };
        const q = new URLSearchParams();
        if (payload.url) q.set('url', String(payload.url));
        if (payload.chapterKey) q.set('chapterKey', String(payload.chapterKey));
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 45000);
        try {
          const resp = await fetch(`${apiBase}/api/audio/chapter-download?${q.toString()}`, {
            headers: { Authorization: `Bearer ${token}` },
            signal: ctrl.signal
          });
          if (!resp.ok) {
            const errJson = await resp.json().catch(() => null);
            return { ok: false, error: errJson?.error || `Không tải được giọng đọc (HTTP ${resp.status}).` };
          }
          const ct = (resp.headers.get('content-type') || 'audio/mpeg').split(';')[0].trim();
          const chunkCount = Number(resp.headers.get('x-audio-chunks') || 0);
          const buf = await resp.arrayBuffer();
          if (!buf || buf.byteLength === 0) {
            return { ok: false, error: 'Dữ liệu âm thanh rỗng.' };
          }
          const bytes = new Uint8Array(buf);
          let binary = '';
          const step = 0x8000;
          for (let i = 0; i < bytes.length; i += step) {
            binary += String.fromCharCode(...bytes.subarray(i, i + step));
          }
          const ext = ct.includes('wav') ? 'wav' : 'mp3';
          return {
            ok: true,
            data: {
              audioDataUrl: `data:${ct};base64,${btoa(binary)}`,
              mime: ct,
              ext,
              bytes: buf.byteLength,
              chunkCount
            }
          };
        } catch (err) {
          return { ok: false, error: err?.message || 'Lỗi tải file giọng đọc từ Cloud R2.' };
        } finally {
          clearTimeout(timer);
        }
      }

      case ACTIONS.OPEN_OPTIONS_SECTION: {
        const section = String(payload.section || 'library').replace(/[^a-z0-9_-]/gi, '') || 'library';
        const targetUrl = chrome.runtime.getURL(`src/options/options.html#${section}`);
        await chrome.tabs.create({ url: targetUrl });
        return { ok: true, data: { url: targetUrl } };
      }

      case ACTIONS.R2_AUDIO_CHAPTER_DELETE: {
        const settings = await getSettings();
        const apiBase = String(settings.dbApiUrl || DEFAULT_CLOUD_DB_API_URL).replace(/\/+$/, '');
        const token = await getAuthTokenForOrigin(apiBase);
        if (!token) return { ok: true, data: { deletedCount: 0, skipped: 'guest' } };
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 15000);
        try {
          const resp = await fetch(`${apiBase}/api/audio/chapter-cache`, {
            method: 'DELETE',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${token}`
            },
            body: JSON.stringify({
              sourceUrl: payload.sourceUrl || '',
              chapterKey: payload.chapterKey || ''
            }),
            signal: ctrl.signal
          });
          const data = await resp.json().catch(() => ({}));
          if (!resp.ok) return { ok: false, error: data?.error || `HTTP ${resp.status}` };
          return { ok: true, data };
        } catch (err) {
          return { ok: false, error: err?.message || 'Không xóa được cache R2.' };
        } finally {
          clearTimeout(timer);
        }
      }

      case ACTIONS.FAST_VIDEO_RENDER: {
        const settings = await getSettings();
        const apiBase = String(settings.dbApiUrl || DEFAULT_CLOUD_DB_API_URL).replace(/\/+$/, '');
        const token = await getAuthTokenForOrigin(apiBase);
        if (!token) return { ok: false, error: 'Chưa đăng nhập.' };
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 125000);
        try {
          const resp = await fetch(`${apiBase}/api/video/render`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${token}`
            },
            body: JSON.stringify({
              title: payload.title || 'NovelLens Audiobook',
              text: payload.text || '',
              sourceUrl: payload.sourceUrl || '',
              chapterKey: payload.chapterKey || '',
              audioDataUrl: payload.audioDataUrl || '',
              chunksBase64: Array.isArray(payload.chunksBase64) ? payload.chunksBase64 : undefined,
              chunkTexts: Array.isArray(payload.chunkTexts) ? payload.chunkTexts : undefined,
              audioMime: payload.audioMime || undefined,
              playbackRate: payload.playbackRate || 1.15
            }),
            signal: ctrl.signal
          });
          if (!resp.ok) {
            const errJson = await resp.json().catch(() => null);
            return { ok: false, error: errJson?.error || `HTTP ${resp.status}` };
          }
          const buf = await resp.arrayBuffer();
          if (!buf || buf.byteLength < 256) {
            return { ok: false, error: 'File video rỗng.' };
          }
          const bytes = new Uint8Array(buf);
          let binary = '';
          const step = 0x8000;
          for (let i = 0; i < bytes.length; i += step) {
            binary += String.fromCharCode(...bytes.subarray(i, i + step));
          }
          return {
            ok: true,
            data: {
              videoDataUrl: `data:video/mp4;base64,${btoa(binary)}`,
              ext: 'mp4',
              bytes: buf.byteLength,
              durationSec: Number(resp.headers.get('x-video-duration') || 0),
              renderMs: Number(resp.headers.get('x-video-render-ms') || 0)
            }
          };
        } catch (err) {
          return { ok: false, error: err?.message || 'FFmpeg worker không phản hồi.' };
        } finally {
          clearTimeout(timer);
        }
      }

      case ACTIONS.TTS_LOCK_CLAIM: {
        const reqTabId = sender?.tab?.id || null;
        if (!reqTabId) return { ok: true, data: { granted: true } };
        const owner = await getLiveTtsLockOwner(reqTabId);
        if (owner) {
          const shortTitle = String(owner.title || 'Tab khác').slice(0, 46);
          return {
            ok: false,
            lockedByOtherTab: true,
            ownerTabId: owner.tabId,
            error: `🔇 Giọng đọc đang phát ở tab khác ("${shortTitle}"). Hãy dừng ở tab kia trước khi bật đọc ở tab này!`
          };
        }
        await setActiveTtsLock({
          tabId: reqTabId,
          title: sender?.tab?.title || payload?.title || '',
          url: sender?.tab?.url || payload?.url || '',
          claimedAt: Date.now()
        });
        return { ok: true, data: { granted: true, tabId: reqTabId } };
      }

      case ACTIONS.TTS_LOCK_RELEASE: {
        const reqTabId = sender?.tab?.id || null;
        const lock = await getActiveTtsLock();
        if (lock && (!reqTabId || lock.tabId === reqTabId)) {
          await setActiveTtsLock(null);
        }
        return { ok: true, data: { released: true } };
      }

      case ACTIONS.TTS_SYNTHESIZE: {
        if (!payload.testOnly && sender?.tab?.id) {
          const owner = await getLiveTtsLockOwner(sender.tab.id);
          if (owner) {
            const shortTitle = String(owner.title || 'Tab khác').slice(0, 46);
            return {
              ok: false,
              noFallback: true,
              lockedByOtherTab: true,
              error: `🔇 Giọng đọc đang phát ở tab khác ("${shortTitle}"). Hãy dừng ở tab kia trước khi bật đọc ở tab này!`
            };
          }
        }
        const settings = await getSettings();
        const apiBase = String(settings.dbApiUrl || DEFAULT_CLOUD_DB_API_URL).replace(/\/+$/, '');
        const text = String(payload.text || '').replace(/\s+/g, ' ').trim();
        const voice = String(payload.voice || 'vi-VN-NamMinhNeural').trim();
        const rate = Number(payload.rate || 1.12);
        const pitch = Number(payload.pitch || 0);
        if (!text) return { ok: false, error: 'Không có nội dung để đọc.' };

        const toBase64Audio = (arrayBuffer, mimeType = 'audio/mpeg') => {
          const bytes = new Uint8Array(arrayBuffer);
          let binary = '';
          const chunkSize = 0x8000;
          for (let i = 0; i < bytes.length; i += chunkSize) {
            binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
          }
          return `data:${mimeType};base64,${btoa(binary)}`;
        };

        // 1. Custom TTS Endpoint (VieNeu Cloud / Local OpenAI-compatible /v1/audio/speech)
        const isVieNeuPrefixed = /^vieneu:/i.test(voice);
        const isVieNeuSelected = isVieNeuPrefixed || voice === 'custom';
        const rawVieNeuName = isVieNeuPrefixed ? voice.slice('vieneu:'.length).trim() : '';
        const customUrl = String(
          payload.customTtsUrl !== undefined ? payload.customTtsUrl : settings.customTtsUrl || ''
        ).trim();
        const configuredVoice = String(
          payload.customTtsVoice !== undefined ? payload.customTtsVoice : settings.customTtsVoice || ''
        ).trim();
        // Only route to Custom TTS URL when user explicitly picked 'custom' voice or clicked Test.
        // Built-in 'vieneu:*' voices go straight to the fast Bridge/RTX GPU proxy without wasting 5-10s on stale custom URLs!
        const shouldUseCustomTts = Boolean(payload.testOnly || voice === 'custom');
        if (shouldUseCustomTts && /^https?:\/\/.+/i.test(customUrl)) {
          const customKey = String(
            payload.customTtsApiKey !== undefined ? payload.customTtsApiKey : settings.customTtsApiKey || ''
          ).trim();
          const customModel = String(
            payload.customTtsModel !== undefined ? payload.customTtsModel : settings.customTtsModel || 'vieneu-tts'
          ).trim() || 'vieneu-tts';
          const mappedVoice =
            rawVieNeuName || configuredVoice || (voice === 'vi-VN-HoaiMyNeural' ? 'Ngọc Huyền' : 'Hải Đăng');

          const cHeaders = { 'Content-Type': 'application/json' };
          if (customKey) {
            cHeaders.Authorization = `Bearer ${customKey}`;
            cHeaders['X-API-Key'] = customKey;
          }
          const maxCustomAttempts = payload.testOnly ? 1 : 2;
          for (let cAttempt = 0; cAttempt < maxCustomAttempts; cAttempt++) {
            const cController = new AbortController();
            const cTimer = setTimeout(() => cController.abort(), 30000);
            try {
              const cResp = await fetch(customUrl, {
                method: 'POST',
                headers: cHeaders,
                body: JSON.stringify({
                  model: customModel,
                  input: text.slice(0, 1200),
                  voice: mappedVoice,
                  response_format: 'mp3',
                  speed: 1.0
                }),
                signal: cController.signal
              });
              if (cResp.ok) {
                const ct = (cResp.headers.get('content-type') || 'audio/mpeg').split(';')[0].trim();
                const buf = await cResp.arrayBuffer();
                if (buf.byteLength > 128) {
                  const mime = ct.startsWith('audio/') ? ct : 'audio/mpeg';
                  return {
                    ok: true,
                    data: {
                      audioDataUrl: toBase64Audio(buf, mime),
                      voice: mappedVoice,
                      rate,
                      baseRate: 1.0,
                      engine: 'custom-tts'
                    }
                  };
                }
              }
              if (payload.testOnly) {
                const errTxt = await cResp.text().catch(() => '');
                return {
                  ok: false,
                  error: `Custom TTS HTTP ${cResp.status}${errTxt ? `: ${errTxt.slice(0, 140)}` : ''}`
                };
              }
              if (cResp.status === 401 || cResp.status === 403 || cResp.status === 400) {
                break;
              }
            } catch (cErr) {
              if (payload.testOnly) {
                return {
                  ok: false,
                  error: `Không kết nối được Custom TTS (${customUrl}): ${cErr?.message || 'timeout'}`
                };
              }
            } finally {
              clearTimeout(cTimer);
            }
            if (cAttempt === 0 && maxCustomAttempts > 1) {
              await new Promise((r) => setTimeout(r, 900));
            }
          }
        } else if (payload.testOnly) {
          return { ok: false, error: 'URL Custom TTS phải bắt đầu bằng http:// hoặc https://' };
        }

        // 1b. Render / Local Bridge Server VieNeu GPU Proxy (passes Bearer token for VIENEU_REQUIRE_AUTH=true)
        // Retries on transient timeout/5xx and NEVER silently morphs into Gemini AI voice mid-chapter!
        if (isVieNeuSelected) {
          const bridgeVoice = isVieNeuPrefixed
            ? voice
            : configuredVoice
              ? `vieneu:${configuredVoice}`
              : 'vieneu:Ngọc Huyền';
          const memberCtx = await getActiveMemberContext(settings);
          const vHeaders = { 'Content-Type': 'application/json' };
          if (memberCtx.token) {
            vHeaders.Authorization = `Bearer ${memberCtx.token}`;
          }
          let lastBridgeErr = '';
          for (let attempt = 0; attempt < 3; attempt++) {
            const vController = new AbortController();
            const vTimer = setTimeout(() => vController.abort(), 35000);
            try {
              const vResp = await fetch(`${apiBase}/api/tts/speak`, {
                method: 'POST',
                headers: vHeaders,
                body: JSON.stringify({ text: text.slice(0, 1550), voice: bridgeVoice, rate: 1.0, pitch }),
                signal: vController.signal
              });
              if (vResp.ok) {
                const ct = (vResp.headers.get('content-type') || 'audio/mpeg').split(';')[0].trim();
                const buf = await vResp.arrayBuffer();
                if (buf.byteLength > 128) {
                  const mime = ct.startsWith('audio/') ? ct : 'audio/mpeg';
                  const eng = vResp.headers.get('x-tts-engine') || 'vieneu-gpu';
                  return {
                    ok: true,
                    data: { audioDataUrl: toBase64Audio(buf, mime), voice: bridgeVoice, rate, baseRate: 1.0, engine: eng }
                  };
                }
              }
              lastBridgeErr = `HTTP ${vResp.status}`;
              if (vResp.status === 401 || vResp.status === 403 || vResp.status === 400) {
                break; // Do not retry auth/validation errors
              }
            } catch (vErr) {
              lastBridgeErr = vErr?.message || 'timeout';
            } finally {
              clearTimeout(vTimer);
            }
            if (attempt < 2) {
              await new Promise((r) => setTimeout(r, (attempt + 1) * 1000));
            }
          }
          // Strict Voice Lock: never abruptly switch a VieNeu voice to Gemini AI / Google / Browser mid-chapter!
          return {
            ok: false,
            noFallback: true,
            error: `Giọng VieNeu tạm không phản hồi (${lastBridgeErr || 'server bận/offline'}). Tạm dừng để giữ đúng giọng đọc — bấm Nghe đọc để tiếp tục!`
          };
        }

        // 2. Official Gemini 2.5 Flash Expressive TTS (when user has Gemini API Key — genuine storytelling emotion, 0 403!)
        if (settings.apiKey && settings.apiKey.trim()) {
          const geminiVoice = voice === 'vi-VN-HoaiMyNeural' ? 'Kore' : 'Charon';
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), 16000);
          try {
            const gResp = await fetch(
              'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-preview-tts:generateContent',
              {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  'x-goog-api-key': settings.apiKey.trim()
                },
                body: JSON.stringify({
                  contents: [
                    {
                      parts: [
                        {
                          text: `Đọc đoạn truyện sau bằng tiếng Việt theo phong cách kể chuyện review phim truyền cảm, nhấn nhá tự nhiên theo ngữ cảnh, ngắt nghỉ đúng dấu câu, chỉ đọc nội dung:\n${text.slice(0, 800)}`
                        }
                      ]
                    }
                  ],
                  generationConfig: {
                    responseModalities: ['AUDIO'],
                    speechConfig: {
                      voiceConfig: {
                        prebuiltVoiceConfig: { voiceName: geminiVoice }
                      }
                    }
                  }
                }),
                signal: controller.signal
              }
            );
            if (gResp.ok) {
              const gJson = await gResp.json();
              const inlineData = gJson?.candidates?.[0]?.content?.parts?.[0]?.inlineData;
              if (inlineData?.data) {
                const mime = String(inlineData.mimeType || 'audio/L16;rate=24000');
                const rateMatch = mime.match(/rate=(\d+)/i);
                const sampleRate = rateMatch ? Number(rateMatch[1]) : 24000;
                const audioDataUrl = mime.includes('L16') || mime.includes('pcm')
                  ? pcm16Base64ToWavDataUrl(inlineData.data, sampleRate)
                  : `data:${mime};base64,${inlineData.data}`;
                return { ok: true, data: { audioDataUrl, voice, rate, baseRate: 1.0, engine: 'gemini' } };
              }
            }
          } catch {
            // Fall through to Edge Neural TTS
          } finally {
            clearTimeout(timer);
          }
        }

        // 2. Direct Free Google TTS MP3 (0 API key, 0 server needed, smooth full-sentence Vietnamese audio!)
        const gTtsText = text.slice(0, 195);
        const gTtsController = new AbortController();
        const gTtsTimer = setTimeout(() => gTtsController.abort(), 10000);
        try {
          const gTtsUrl =
            `https://translate.google.com/translate_tts?ie=UTF-8&tl=vi&client=tw-ob&q=${encodeURIComponent(gTtsText)}`;
          const gTtsResp = await fetch(gTtsUrl, {
            method: 'GET',
            headers: { 'User-Agent': 'Mozilla/5.0' },
            signal: gTtsController.signal
          });
          if (gTtsResp.ok) {
            const buf = await gTtsResp.arrayBuffer();
            if (buf.byteLength > 256) {
              const bytes = new Uint8Array(buf);
              let binary = '';
              const chunkSize = 0x8000;
              for (let i = 0; i < bytes.length; i += chunkSize) {
                binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
              }
              const audioDataUrl = `data:audio/mpeg;base64,${btoa(binary)}`;
              return { ok: true, data: { audioDataUrl, voice, rate, baseRate: 1.0, engine: 'google-tts' } };
            }
          }
        } catch {
          // Fall through to Bridge Server / Browser fallback
        } finally {
          clearTimeout(gTtsTimer);
        }

        // 3. Edge Neural TTS via Bridge Server (optional)
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 8000);
        try {
          const resp = await fetch(`${apiBase}/api/tts/speak`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ text: text.slice(0, 1550), voice, rate: 1.0, pitch }),
            signal: controller.signal
          });
          if (!resp.ok) {
            const errJson = await resp.json().catch(() => ({}));
            return {
              ok: false,
              fallbackBrowser: true,
              error: errJson?.error || `TTS HTTP ${resp.status}`
            };
          }
          const buf = await resp.arrayBuffer();
          const bytes = new Uint8Array(buf);
          let binary = '';
          const chunkSize = 0x8000;
          for (let i = 0; i < bytes.length; i += chunkSize) {
            binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
          }
          const audioDataUrl = `data:audio/mpeg;base64,${btoa(binary)}`;
          return { ok: true, data: { audioDataUrl, voice, rate, baseRate: 1.0, engine: 'edge' } };
        } catch (err) {
          return {
            ok: false,
            fallbackBrowser: true,
            error: err?.message || 'Không kết nối được máy chủ TTS.'
          };
        } finally {
          clearTimeout(timer);
        }
      }

      case ACTIONS.PULL_GEMINI_ULTRA_TRANSLATION: {
        const stored = await chrome.storage.local.get(STORAGE_KEYS.ULTRA_SESSION);
        const tabId = stored[STORAGE_KEYS.ULTRA_SESSION]?.tabId;
        if (!tabId) {
          return { ok: false, error: 'Chưa có cửa sổ/tab Gemini Ultra nào đang mở.' };
        }
        const snap = await readGeminiSnapshot(tabId);
        if (!snap?.ok || !snap.text) {
          return { ok: false, error: snap?.error || 'Chưa có bản dịch nào trong cửa sổ Gemini Ultra.' };
        }
        return { ok: true, data: { text: snap.text, streaming: snap.generating } };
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
