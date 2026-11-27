/**
 * NovelLens AI — Manifest V3 Background Service Worker.
 * Coordinates Gemini API calls (keeping API key isolated from page scripts),
 * manages storage, translation caching, context menus, and keyboard shortcuts.
 */

import { ACTIONS, STORAGE_KEYS } from '../shared/constants.js';
import {
  bindSiteToNovel,
  buildCacheKey,
  clearTranslationCache,
  deleteNovel,
  getCachedTranslations,
  getMangaChapterCache,
  getNovels,
  getSettings,
  putCachedTranslations,
  resolveNovelForUrl,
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
import { MangaTranslatorPipeline, parseMangaBatchResponse } from '../manga/pipeline.js';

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

// Zero-quota Domain Change Guard: pauses auto-translate when switching to a different website
async function checkDomainChangeGuard(tabId, rawUrl) {
  const newDomain = extractNormalizedDomain(rawUrl);
  if (!newDomain) return;

  const settings = await getSettings();
  if (!settings.autoDisableOnDomainChange) return;
  if (!settings.activeReadingDomain) return;
  if (newDomain === settings.activeReadingDomain) return;

  const wasActive =
    !settings.webNovelPaused ||
    Boolean(settings.autoTranslateGemini) ||
    Boolean(settings.autoTranslateApi);

  if (!wasActive) return;

  const note = `Tự động tắt dịch khi đổi web truyện (${settings.activeReadingDomain} → ${newDomain})`;
  await saveSettings({
    webNovelPaused: true,
    autoTranslateGemini: false,
    autoTranslateApi: false,
    lastAutoDisableNote: note
  });

  if (tabId) {
    chrome.tabs.sendMessage(tabId, { action: ACTIONS.CONTENT_UPDATE_TOOLBAR }).catch(() => {});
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

async function autoPasteAndSendToGeminiTab(tabId, promptText) {
  if (!tabId || !promptText) return { autoSent: false };
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId },
      args: [promptText],
      func: async (textToSend) => {
        const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
        const findEditor = () =>
          document.querySelector('rich-textarea .ql-editor[contenteditable="true"]') ||
          document.querySelector('div.ql-editor[contenteditable="true"]') ||
          document.querySelector('[role="textbox"][contenteditable="true"]');

        const findSendBtn = () =>
          document.querySelector('button.send-button:not([disabled])') ||
          document.querySelector('button[aria-label*="Send"]:not([disabled])') ||
          document.querySelector('button[aria-label*="Gửi"]:not([disabled])') ||
          document.querySelector('button[data-test-id="send-button"]:not([disabled])');

        let editor = null;
        for (let i = 0; i < 30; i++) {
          editor = findEditor();
          if (editor) break;
          await sleep(300);
        }
        if (!editor) return { ok: false, reason: 'no-editor' };

        editor.focus();
        // Insert text cleanly as paragraphs so Gemini rich-textarea detects it reliably
        editor.textContent = '';
        const lines = textToSend.split('\n');
        for (const line of lines) {
          const p = document.createElement('p');
          if (line.length > 0) {
            p.textContent = line;
          } else {
            p.appendChild(document.createElement('br'));
          }
          editor.appendChild(p);
        }
        editor.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText' }));
        editor.dispatchEvent(new Event('change', { bubbles: true }));

        await sleep(450);

        let sendBtn = null;
        for (let i = 0; i < 10; i++) {
          sendBtn = findSendBtn();
          if (sendBtn && sendBtn.getAttribute('aria-disabled') !== 'true') break;
          await sleep(200);
        }

        if (sendBtn && sendBtn.getAttribute('aria-disabled') !== 'true') {
          sendBtn.click();
          return { ok: true, method: 'button' };
        }

        // Fallback: dispatch Enter key on editor
        editor.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true })
        );
        return { ok: true, method: 'enter' };
      }
    });
    const res = results?.[0]?.result;
    return { autoSent: Boolean(res?.ok), method: res?.method || null };
  } catch (err) {
    console.warn('[NovelLens] Auto-paste into Gemini failed:', err);
    return { autoSent: false };
  }
}

async function readGeminiSnapshot(tabId) {
  try {
    const res = await chrome.scripting.executeScript({
      target: { tabId },
      func: () => {
        const primary = Array.from(document.querySelectorAll('model-response'));
        const list =
          primary.length > 0
            ? primary
            : Array.from(document.querySelectorAll('.model-response-text, .markdown'));
        const count = list.length;
        let text = '';
        if (count > 0) {
          const latest = list[count - 1];
          const md =
            latest.querySelector('.markdown, .model-response-text, message-content') || latest;
          text = (md.innerText || '').trim();
        }
        const generating = Boolean(
          document.querySelector('button[aria-label*="Stop"]') ||
            document.querySelector('button[aria-label*="Dừng"]') ||
            document.querySelector('.stop-icon')
        );
        return { ok: true, count, text, generating };
      }
    });
    return res?.[0]?.result || { ok: false, count: 0, text: '', generating: false };
  } catch (err) {
    return { ok: false, count: 0, text: '', generating: false, error: err?.message };
  }
}

async function streamGeminiResponseToSourceTab(geminiTabId, sourceTabId, prevCount) {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const startedAt = Date.now();
  let lastText = '';
  let stableTicks = 0;

  while (Date.now() - startedAt < 120000) {
    await sleep(800);
    const snap = await readGeminiSnapshot(geminiTabId);
    if (!snap.ok) continue;

    const hasNew = snap.count > prevCount && snap.text.length >= 10;
    if (!hasNew) continue;

    if (snap.text !== lastText) {
      lastText = snap.text;
      stableTicks = 0;
      // Live-stream partial translation onto the novel page as Gemini types!
      chrome.tabs
        .sendMessage(sourceTabId, {
          action: ACTIONS.CONTENT_APPLY_ULTRA_TRANSLATION,
          text: snap.text,
          streaming: true
        })
        .catch(() => {});
    } else if (!snap.generating) {
      stableTicks++;
      if (stableTicks >= 2) {
        // Final complete apply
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
      await chrome.storage.local.set({
        [STORAGE_KEYS.ULTRA_SESSION]: {
          tabId: targetTabId,
          windowId: createdTab.windowId || null,
          sendCount: nextCount
        }
      });
    }
  } else {
    // Reuse the existing Gemini tab/window!
    targetTabId = existingTab.id;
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
    const prevSnap = startedFreshChat ? { count: 0 } : await readGeminiSnapshot(targetTabId);
    const sendRes = await autoPasteAndSendToGeminiTab(targetTabId, payload.promptText);
    autoSent = Boolean(sendRes?.autoSent);

    if (autoSent && autoPullBack && sourceTabId) {
      pullingBack = true;
      // Stream translated paragraphs live onto the novel page as Gemini generates them
      streamGeminiResponseToSourceTab(targetTabId, sourceTabId, prevSnap.count || 0).catch(() => {});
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

async function fetchImageAsDataUrl(imageUrl, { maxWidth = 1280 } = {}) {
  if (!imageUrl || typeof imageUrl !== 'string') {
    throw new Error('Thiếu URL ảnh để tải.');
  }
  if (imageUrl.startsWith('data:image/')) {
    return { dataUrl: imageUrl, mimeType: 'image/jpeg' };
  }

  const res = await fetch(imageUrl, { credentials: 'include' });
  if (!res.ok) {
    throw new Error(`Không thể tải ảnh (HTTP ${res.status}).`);
  }
  const blob = await res.blob();
  const rawMime = blob.type && blob.type.startsWith('image/') ? blob.type : 'image/jpeg';

  // Resize oversized webtoon images using OffscreenCanvas to keep Gemini upload fast & crisp
  if (typeof createImageBitmap === 'function' && typeof OffscreenCanvas !== 'undefined') {
    try {
      const bitmap = await createImageBitmap(blob);
      const scale = bitmap.width > maxWidth ? maxWidth / bitmap.width : 1;
      const outW = Math.max(1, Math.round(bitmap.width * scale));
      const outH = Math.max(1, Math.round(bitmap.height * scale));
      const canvas = new OffscreenCanvas(outW, outH);
      const ctx = canvas.getContext('2d');
      ctx.drawImage(bitmap, 0, 0, outW, outH);
      bitmap.close?.();
      const jpegBlob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.88 });
      const buf = await jpegBlob.arrayBuffer();
      return {
        dataUrl: `data:image/jpeg;base64,${arrayBufferToBase64(buf)}`,
        mimeType: 'image/jpeg',
        width: outW,
        height: outH
      };
    } catch {
      // Fallback to raw blob base64
    }
  }

  const buf = await blob.arrayBuffer();
  return {
    dataUrl: `data:${rawMime};base64,${arrayBufferToBase64(buf)}`,
    mimeType: rawMime
  };
}

async function autoAttachImagesAndSendToGeminiTab(tabId, imageDataUrls, promptText) {
  if (!tabId || !Array.isArray(imageDataUrls) || imageDataUrls.length === 0) {
    return { autoSent: false, reason: 'no-images' };
  }
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId },
      args: [imageDataUrls, promptText],
      func: async (dataUrls, textToSend) => {
        const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
        const findEditor = () =>
          document.querySelector('rich-textarea .ql-editor[contenteditable="true"]') ||
          document.querySelector('div.ql-editor[contenteditable="true"]') ||
          document.querySelector('[role="textbox"][contenteditable="true"]');

        const findSendBtn = () =>
          document.querySelector('button.send-button:not([disabled])') ||
          document.querySelector('button[aria-label*="Send"]:not([disabled])') ||
          document.querySelector('button[aria-label*="Gửi"]:not([disabled])') ||
          document.querySelector('button[data-test-id="send-button"]:not([disabled])');

        let editor = null;
        for (let i = 0; i < 30; i++) {
          editor = findEditor();
          if (editor) break;
          await sleep(300);
        }
        if (!editor) return { ok: false, reason: 'no-editor' };

        // Convert DataURLs into File objects for DataTransfer
        const dt = new DataTransfer();
        for (let i = 0; i < dataUrls.length; i++) {
          const url = dataUrls[i];
          const res = await fetch(url);
          const blob = await res.blob();
          const mime = blob.type || 'image/jpeg';
          const ext = mime.includes('png') ? 'png' : mime.includes('webp') ? 'webp' : 'jpg';
          const file = new File([blob], `manga_page_${i}.${ext}`, { type: mime });
          dt.items.add(file);
        }

        // Method 1: Dispatch synthetic paste event with image files onto the Gemini editor
        editor.focus();
        const pasteEvt = new ClipboardEvent('paste', {
          bubbles: true,
          cancelable: true,
          clipboardData: dt
        });
        editor.dispatchEvent(pasteEvt);

        await sleep(900);

        // Method 2 fallback: populate hidden <input type="file"> if paste didn't attach previews
        const hasPreview = Boolean(
          document.querySelector('uploader-file-preview, .file-preview-container, img[src^="blob:"]')
        );
        if (!hasPreview) {
          const fileInput = document.querySelector('input[type="file"]');
          if (fileInput) {
            try {
              fileInput.files = dt.files;
              fileInput.dispatchEvent(new Event('change', { bubbles: true }));
              await sleep(1000);
            } catch {
              // ignore restricted file input
            }
          }
        }

        // Wait a bit for image upload preview chips to finish attaching
        await sleep(1200);

        // Insert batch prompt text
        editor.focus();
        editor.textContent = '';
        const lines = String(textToSend || '').split('\n');
        for (const line of lines) {
          const p = document.createElement('p');
          if (line.length > 0) {
            p.textContent = line;
          } else {
            p.appendChild(document.createElement('br'));
          }
          editor.appendChild(p);
        }
        editor.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText' }));
        editor.dispatchEvent(new Event('change', { bubbles: true }));

        await sleep(500);

        let sendBtn = null;
        for (let i = 0; i < 15; i++) {
          sendBtn = findSendBtn();
          if (sendBtn && sendBtn.getAttribute('aria-disabled') !== 'true') break;
          await sleep(250);
        }

        if (sendBtn && sendBtn.getAttribute('aria-disabled') !== 'true') {
          sendBtn.click();
          return { ok: true, method: 'button' };
        }

        editor.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true })
        );
        return { ok: true, method: 'enter' };
      }
    });
    const res = results?.[0]?.result;
    return { autoSent: Boolean(res?.ok), method: res?.method || null, reason: res?.reason || null };
  } catch (err) {
    console.warn('[NovelLens] Auto-attach manga images into Gemini failed:', err);
    return { autoSent: false, reason: err?.message || 'script-error' };
  }
}

async function waitForGeminiCompleteResponse(geminiTabId, prevCount, timeoutMs = 120000) {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const startedAt = Date.now();
  let lastText = '';
  let stableTicks = 0;

  while (Date.now() - startedAt < timeoutMs) {
    await sleep(900);
    const snap = await readGeminiSnapshot(geminiTabId);
    if (!snap.ok) continue;

    const hasNew = snap.count > prevCount && snap.text.length >= 2;
    if (!hasNew) continue;

    if (snap.text !== lastText) {
      lastText = snap.text;
      stableTicks = 0;
    } else if (!snap.generating) {
      stableTicks++;
      if (stableTicks >= 2) {
        return { ok: true, text: snap.text };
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

  const compactPrompt = Boolean(settings.mangaCompactPrompt);
  const mangaGemUrl = (settings.mangaGemUrl || '').trim();

  const pipeline = new MangaTranslatorPipeline({
    style: { maskMode: settings.mangaMaskMode || 'smart' }
  });
  const promptText = pipeline.buildBatchVisionPrompt({
    imageCount: imageDataUrls.length,
    sourceLang: payload.sourceLang || settings.sourceLang || 'auto',
    targetLang: payload.targetLang || settings.targetLang || 'vi',
    novelProfile: payload.novelProfile || null,
    translateSfx: settings.mangaTranslateSfx !== false,
    compactPrompt
  });

  const sessionRes = await ensureGeminiSessionTab(settings, {
    ...payload,
    ...(mangaGemUrl ? { gemUrl: mangaGemUrl } : {}),
    forceFresh: Boolean(payload.forceFresh)
  });
  const { targetTabId, nextCount, resetEvery, startedFreshChat, hiddenInBackground } = sessionRes;

  if (!targetTabId) {
    throw new Error('Không mở được cửa sổ/tab Gemini.');
  }

  if (startedFreshChat) {
    await waitForTabComplete(targetTabId, 15000);
  }

  const prevSnap = startedFreshChat ? { count: 0 } : await readGeminiSnapshot(targetTabId);
  const sendRes = await autoAttachImagesAndSendToGeminiTab(targetTabId, imageDataUrls, promptText);
  if (!sendRes.autoSent) {
    throw new Error(
      `Không tự đính kèm & gửi ảnh lên Gemini được (${sendRes.reason || 'unknown'}). Hãy bấm "Hiện Gemini" để kiểm tra đăng nhập.`
    );
  }

  const waitRes = await waitForGeminiCompleteResponse(targetTabId, prevSnap.count || 0, 120000);
  if (!waitRes.ok && !waitRes.text) {
    throw new Error(waitRes.error || 'Gemini không trả về dữ liệu bản dịch ảnh.');
  }

  const parsedImages = parseMangaBatchResponse(waitRes.text, imageDataUrls.length);
  return {
    images: parsedImages,
    rawText: waitRes.text,
    sendCount: nextCount,
    resetEvery,
    startedFreshChat,
    hiddenInBackground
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
          maxWidth: payload.maxWidth || 1280
        });
        return { ok: true, data: result };
      }

      case ACTIONS.TRANSLATE_MANGA_BATCH_ULTRA: {
        const result = await handleTranslateMangaBatchUltra(payload, sender);
        return { ok: true, data: result };
      }

      case ACTIONS.GET_MANGA_CHAPTER_CACHE: {
        const entry = await getMangaChapterCache(payload.url || sender?.tab?.url || '');
        return { ok: true, data: entry };
      }

      case ACTIONS.SAVE_MANGA_CHAPTER_CACHE: {
        await saveMangaChapterCache(payload.url || sender?.tab?.url || '', payload.images || {});
        return { ok: true, data: { saved: true } };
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
