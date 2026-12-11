/**
 * NovelLens AI — Popup Controller (ES Module).
 */

import {
  ACTIONS,
  DEFAULT_CLOUD_DB_API_URL,
  DEFAULT_MODELS,
  SOURCE_LANGUAGES,
  STORAGE_KEYS,
  TARGET_LANGUAGES,
  TRANSLATION_STYLES
} from '../shared/constants.js';
import { extractNormalizedDomain } from '../shared/dom-utils.js';
import { isFeatureEnabledClient } from '../shared/storage.js';

const $ = (id) => document.getElementById(id);

let currentTab = null;
let appState = null; // { settings, novels, activeNovel, sitePattern, isSiteBound, auth }
let availableModels = [...DEFAULT_MODELS];
let resumeFilterType = '';

function openOptionsSection(hash = '') {
  const path = hash ? `src/options/options.html#${hash}` : 'src/options/options.html';
  chrome.tabs.create({ url: chrome.runtime.getURL(path) });
}

function formatRelativeTime(iso) {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '';
  const diffMin = Math.max(0, Math.floor((Date.now() - ts) / 60000));
  if (diffMin < 1) return 'vừa xong';
  if (diffMin < 60) return `${diffMin} phút trước`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr} giờ trước`;
  const diffDay = Math.floor(diffHr / 24);
  return `${diffDay} ngày trước`;
}

function sendBg(action, payload = {}) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage({ action, payload }, (res) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }
      if (!res || !res.ok) {
        reject(new Error(res?.error || 'Lỗi kết nối background service worker.'));
        return;
      }
      resolve(res.data);
    });
  });
}

function isInjectableUrl(url) {
  return typeof url === 'string' && /^https?:\/\//i.test(url);
}

/**
 * Sends a message to the active tab's content script, auto-injecting scripts
 * if the tab was opened prior to extension installation/reload.
 */
async function sendToActiveTab(message) {
  if (!currentTab?.id || !isInjectableUrl(currentTab.url)) {
    throw new Error('Hãy mở một trang web đọc truyện (http/https) để dịch.');
  }
  if (/^https?:\/\/gemini\.google\.com/i.test(currentTab.url)) {
    throw new Error('Bạn đang đứng trên trang Gemini — hãy chuyển sang tab truyện để dịch.');
  }

  try {
    return await chrome.tabs.sendMessage(currentTab.id, message);
  } catch {
    // Auto-inject content scripts once and retry
    await chrome.scripting.insertCSS({
      target: { tabId: currentTab.id },
      files: ['src/content/content.css']
    });
    await chrome.scripting.executeScript({
      target: { tabId: currentTab.id },
      files: [
        'src/content/extractor.js',
        'src/content/renderer.js',
        'src/content/manga-extractor.js',
        'src/content/manga-renderer.js',
        'src/content/toolbar.js',
        'src/content/reading-tracker.js',
        'src/content/content.js'
      ]
    });
    return await chrome.tabs.sendMessage(currentTab.id, message);
  }
}

function showInlineStatus(el, text, type = '') {
  if (!text) {
    el.classList.add('hidden');
    el.textContent = '';
    return;
  }
  el.textContent = text;
  el.className = `inline-status${type ? ` ${type}` : ''}`;
}

function setPageStatus(text, isError = false) {
  const el = $('pageStatus');
  el.textContent = text || '';
  el.className = `status-bar${isError ? ' error' : ''}`;
}

function setMangaStatus(text, isError = false) {
  const el = $('mangaStatus');
  if (!el) return;
  el.textContent = text || '';
  el.className = `status-bar${isError ? ' error' : ''}`;
}

function switchTab(tabName) {
  document.querySelectorAll('#webNovelScreen .tab-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === tabName);
  });
  document.querySelectorAll('#webNovelScreen .tab-panel').forEach((panel) => {
    panel.classList.toggle('active', panel.id === `tab-${tabName}`);
  });
}

function switchMangaTab(tabName) {
  document.querySelectorAll('#mangaScreen .manga-tab-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.mangaTab === tabName);
  });
  document.querySelectorAll('#mangaScreen .manga-tab-panel').forEach((panel) => {
    panel.classList.toggle('active', panel.id === `manga-tab-${tabName}`);
  });
}

function populateStaticSelects() {
  const fillLangSelect = (el, list) => {
    if (!el) return;
    el.textContent = '';
    for (const lang of list) {
      const opt = document.createElement('option');
      opt.value = lang.code;
      opt.textContent = `${lang.name}`;
      el.appendChild(opt);
    }
  };

  fillLangSelect($('sourceLangSelect'), SOURCE_LANGUAGES);
  fillLangSelect($('targetLangSelect'), TARGET_LANGUAGES);
  fillLangSelect($('mangaSourceLangSelect'), SOURCE_LANGUAGES);
  fillLangSelect($('mangaTargetLangSelect'), TARGET_LANGUAGES);

  const styleSelect = $('styleSelect');
  styleSelect.textContent = '';
  for (const st of TRANSLATION_STYLES) {
    const opt = document.createElement('option');
    opt.value = st.id;
    opt.textContent = st.label;
    styleSelect.appendChild(opt);
  }
}

function populateModelSelects(selectedModel, selectedResearchModel) {
  const buildOptions = (selectEl, currentVal) => {
    selectEl.textContent = '';
    const hasCurrent = availableModels.some((m) => m.id === currentVal);
    const list = hasCurrent
      ? availableModels
      : [{ id: currentVal, label: `${currentVal} (Đang dùng)` }, ...availableModels];
    for (const m of list) {
      const opt = document.createElement('option');
      opt.value = m.id;
      opt.textContent = m.label || m.id;
      selectEl.appendChild(opt);
    }
    selectEl.value = currentVal;
  };
  buildOptions($('modelSelect'), selectedModel);
  buildOptions($('researchModelSelect'), selectedResearchModel);
}

function renderActiveNovelSummary(novel, isSiteBound) {
  const box = $('novelContextSummary');
  const tag = $('siteBoundTag');
  tag.classList.toggle('hidden', !isSiteBound);

  if (!novel) {
    box.classList.add('hidden');
    return;
  }

  box.classList.remove('hidden');
  $('ctxTitle').textContent = novel.vietnameseTitle
    ? `${novel.vietnameseTitle} (${novel.canonicalTitle})`
    : novel.canonicalTitle;

  const charCount = Array.isArray(novel.characters) ? novel.characters.length : 0;
  const termCount = Array.isArray(novel.glossary) ? novel.glossary.length : 0;
  const parts = [];
  if (novel.genre) parts.push(novel.genre);
  parts.push(`${charCount} nhân vật`);
  parts.push(`${termCount} thuật ngữ`);
  $('ctxMeta').textContent = parts.join(' • ');

  $('ctxTone').textContent = novel.toneAndStyle || novel.pronounRules || novel.summary || '';

  const srcEl = $('ctxSources');
  if (Array.isArray(novel.sources) && novel.sources.length > 0) {
    srcEl.textContent = `Nguồn Search: ${novel.sources.slice(0, 2).map((s) => s.title).join(', ')}`;
  } else {
    srcEl.textContent = '';
  }
}

function renderLibrary(novels, activeNovelId) {
  $('libraryCount').textContent = String(novels.length);
  const list = $('novelList');
  list.textContent = '';

  if (novels.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'muted';
    empty.textContent = 'Chưa có hồ sơ truyện nào. Hãy nhập tên truyện ở tab "Dịch truyện" rồi bấm "Tìm AI".';
    list.appendChild(empty);
    return;
  }

  for (const novel of novels) {
    const item = document.createElement('div');
    item.className = `novel-item${novel.id === activeNovelId ? ' active' : ''}`;

    const title = document.createElement('div');
    title.className = 'novel-item-title';
    title.textContent = novel.vietnameseTitle
      ? `${novel.vietnameseTitle} — ${novel.canonicalTitle}`
      : novel.canonicalTitle;

    const meta = document.createElement('div');
    meta.className = 'novel-item-meta';
    meta.textContent = `${novel.characters?.length || 0} nhân vật • ${novel.glossary?.length || 0} thuật ngữ${novel.genre ? ` • ${novel.genre}` : ''}`;

    const actions = document.createElement('div');
    actions.className = 'novel-item-actions';

    const useBtn = document.createElement('button');
    useBtn.className = 'btn btn-accent small-btn flex-1';
    useBtn.textContent = novel.id === activeNovelId ? 'Đang áp dụng ✓' : 'Gắn cho trang này';
    useBtn.addEventListener('click', async () => {
      await bindNovel(novel.id);
      switchTab('translate');
    });

    const editBtn = document.createElement('button');
    editBtn.className = 'btn btn-ghost small-btn';
    editBtn.textContent = 'Sửa';
    editBtn.addEventListener('click', () => {
      chrome.tabs.create({ url: chrome.runtime.getURL(`src/options/options.html?novelId=${encodeURIComponent(novel.id)}`) });
    });

    const delBtn = document.createElement('button');
    delBtn.className = 'btn btn-danger-ghost small-btn';
    delBtn.textContent = 'Xóa';
    delBtn.addEventListener('click', async () => {
      await sendBg(ACTIONS.DELETE_NOVEL, { novelId: novel.id });
      await loadState();
    });

    actions.append(useBtn, editBtn, delBtn);
    item.append(title, meta, actions);
    list.appendChild(item);
  }
}

function renderState() {
  if (!appState) return;
  const { settings, novels, activeNovel, isSiteBound } = appState;

  // 3-Screen Flow: Off Screen -> 2-Option Mode Picker -> Manga / Web Novel
  const enabled = settings.extensionEnabled !== false;
  const readerType = settings.readerType; // null | 'web-novel' | 'manga'
  const paused = Boolean(settings.webNovelPaused);

  const powerBtn = $('btnPowerToggle');
  powerBtn.textContent = enabled ? '⏻ Tắt' : '⚡ Bật';
  powerBtn.className = `btn-power ${enabled ? 'on' : 'off'}`;
  powerBtn.title = enabled ? 'Tắt tiện ích NovelLens AI' : 'Bật lại tiện ích NovelLens AI';

  renderAccountBar(appState.auth, settings, enabled);

  $('offScreen').classList.toggle('hidden', enabled);
  $('modePickerScreen').classList.toggle('hidden', !enabled || Boolean(readerType));
  $('mangaScreen').classList.toggle('hidden', !enabled || readerType !== 'manga');
  $('webNovelScreen').classList.toggle('hidden', !enabled || readerType !== 'web-novel');

  const domain = extractNormalizedDomain(currentTab?.url || '') || 'Trang cục bộ';
  $('pickerDomainPill').textContent = domain;
  $('currentDomainPill').textContent = domain;
  if ($('mangaDomainPill')) $('mangaDomainPill').textContent = domain;

  // Web Novel in-page "Vô hiệu hóa" switch
  $('chkWebNovelDisabled').checked = paused;
  $('pausedNotice').classList.toggle('hidden', !paused);
  $('webNovelControls').classList.toggle('disabled-dim', paused);

  const note = settings.lastAutoDisableNote || '';
  $('domainGuardBanner').classList.toggle('hidden', !note);
  $('domainGuardText').textContent = note;

  // API key banner stays hidden by default since Gemini Web mode requires no API key
  $('apiKeyBanner').classList.add('hidden');

  // Novel select (shared between Web Novel and Manga screens)
  const populateNovelSelect = (selectEl) => {
    if (!selectEl) return;
    selectEl.textContent = '';
    const noneOpt = document.createElement('option');
    noneOpt.value = '';
    noneOpt.textContent = '— Không dùng hồ sơ ngữ cảnh riêng —';
    selectEl.appendChild(noneOpt);

    for (const n of novels) {
      const opt = document.createElement('option');
      opt.value = n.id;
      opt.textContent = n.vietnameseTitle
        ? `${n.vietnameseTitle} (${n.canonicalTitle})`
        : n.canonicalTitle;
      selectEl.appendChild(opt);
    }
    selectEl.value = activeNovel ? activeNovel.id : '';
  };
  populateNovelSelect($('activeNovelSelect'));
  populateNovelSelect($('mangaNovelSelect'));

  renderActiveNovelSummary(activeNovel, isSiteBound);
  renderLibrary(novels, activeNovel?.id || null);

  // Language & display controls
  $('sourceLangSelect').value = settings.sourceLang || 'auto';
  $('targetLangSelect').value = settings.targetLang || 'vi';
  $('styleSelect').value = settings.translationStyle || 'natural-ln';

  // Manga screen controls (independent from Web Novel settings)
  const mangaPaused = Boolean(settings.mangaPaused);
  if ($('chkMangaDisabled')) $('chkMangaDisabled').checked = mangaPaused;
  if ($('mangaPausedNotice')) $('mangaPausedNotice').classList.toggle('hidden', !mangaPaused);
  if ($('mangaControls')) $('mangaControls').classList.toggle('disabled-dim', mangaPaused);
  if ($('mangaDomainGuardBanner')) {
    $('mangaDomainGuardBanner').classList.toggle('hidden', !(note && readerType === 'manga'));
  }
  if ($('mangaDomainGuardText')) $('mangaDomainGuardText').textContent = note;

  if ($('mangaSourceLangSelect')) $('mangaSourceLangSelect').value = settings.mangaSourceLang || 'auto';
  if ($('mangaTargetLangSelect')) $('mangaTargetLangSelect').value = settings.mangaTargetLang || 'vi';
  if ($('mangaMaskModeSelect')) $('mangaMaskModeSelect').value = settings.mangaMaskMode || 'smart';
  if ($('mangaBatchSizeSelect')) $('mangaBatchSizeSelect').value = String(settings.mangaBatchSize || 4);
  if ($('chkMangaTranslateSfx')) $('chkMangaTranslateSfx').checked = settings.mangaTranslateSfx !== false;
  if ($('mangaGemUrlInput')) $('mangaGemUrlInput').value = settings.mangaGemUrl || 'https://gemini.google.com/app';
  if ($('mangaOpenModeSelect')) $('mangaOpenModeSelect').value = settings.mangaOpenMode || 'popup';
  if ($('mangaResetEveryInput')) $('mangaResetEveryInput').value = settings.mangaResetEvery || 4;
  if ($('chkMangaHideGemini')) $('chkMangaHideGemini').checked = settings.mangaHideAfterFirst !== false;
  if ($('chkMangaCompactPrompt')) $('chkMangaCompactPrompt').checked = Boolean(settings.mangaCompactPrompt);
  if ($('chkMangaGrayscaleAi')) $('chkMangaGrayscaleAi').checked = settings.mangaGrayscaleForAi !== false;
  if ($('chkMangaAutoDetectNav')) $('chkMangaAutoDetectNav').checked = settings.mangaAutoDetectNav !== false;
  if ($('chkMangaAutoInfiniteScroll')) $('chkMangaAutoInfiniteScroll').checked = settings.mangaAutoInfiniteScroll !== false;
  if ($('chkMangaAutoTranslateGemini')) $('chkMangaAutoTranslateGemini').checked = Boolean(settings.mangaAutoTranslateGemini);
  if ($('chkMangaAutoDisableDomain')) $('chkMangaAutoDisableDomain').checked = settings.mangaAutoDisableOnDomainChange !== false;
  if ($('chkMangaFloatingToolbar')) $('chkMangaFloatingToolbar').checked = settings.mangaShowFloatingToolbar !== false;

  const mode = settings.displayMode || 'replace';
  $('modeReplaceBtn').classList.toggle('active', mode === 'replace');
  $('modeBilingualBtn').classList.toggle('active', mode === 'bilingual');

  // Settings tab values
  $('geminiGemUrlInput').value = settings.geminiGemUrl || 'https://gemini.google.com/app';
  $('geminiOpenModeSelect').value = settings.geminiOpenMode || 'popup';
  $('geminiResetEveryInput').value = settings.geminiResetEvery || 3;
  $('chkAutoPasteSend').checked = settings.geminiAutoPasteSend !== false;
  $('chkAutoPullBack').checked = settings.geminiAutoPullBack !== false;
  if ($('chkHideGeminiAfterFirst')) {
    $('chkHideGeminiAfterFirst').checked = settings.geminiHideAfterFirst !== false;
  }
  $('chkAutoDetectNav').checked = settings.autoDetectChapterNav !== false;
  $('chkAutoInfiniteScroll').checked = settings.autoTranslateInfiniteScroll !== false;
  $('chkAutoTranslateGemini').checked = Boolean(settings.autoTranslateGemini);
  $('chkAutoTranslateApi').checked = Boolean(settings.autoTranslateApi) && !settings.autoTranslateGemini;
  $('chkAutoDisableDomain').checked = settings.autoDisableOnDomainChange !== false;
  $('apiKeyInput').value = settings.apiKey || '';
  populateModelSelects(
    settings.model || 'gemini-3.5-flash-lite',
    settings.researchModel || 'gemini-3.8-flash'
  );
  $('chkSearchGrounding').checked = settings.useSearchGrounding !== false;
  $('chkFloatingToolbar').checked = settings.showFloatingToolbar !== false;
  if ($('customTtsUrlInput')) $('customTtsUrlInput').value = settings.customTtsUrl || '';
  if ($('customTtsVoiceInput')) $('customTtsVoiceInput').value = settings.customTtsVoice || '';
  if ($('customTtsModelInput')) $('customTtsModelInput').value = settings.customTtsModel || 'vieneu-tts';
  if ($('customTtsApiKeyInput')) $('customTtsApiKeyInput').value = settings.customTtsApiKey || '';
}

async function bindNovel(novelId) {
  if (currentTab?.url && isInjectableUrl(currentTab.url)) {
    appState = await sendBg(ACTIONS.BIND_SITE_TO_NOVEL, {
      url: currentTab.url,
      novelId: novelId || null
    });
  } else {
    await sendBg(ACTIONS.SAVE_SETTINGS, { activeNovelId: novelId || null });
    await loadState();
    return;
  }
  renderState();
  // Notify content script toolbar
  sendToActiveTab({ action: ACTIONS.CONTENT_UPDATE_TOOLBAR }).catch(() => {});
}

async function loadState() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  currentTab = tab || null;

  appState = await sendBg(ACTIONS.GET_STATE_FOR_URL, {
    url: currentTab?.url || ''
  });
  renderState();

  // Try to read status and title hint from active tab
  if (currentTab?.id && isInjectableUrl(currentTab.url) && !/^https?:\/\/gemini\.google\.com/i.test(currentTab.url)) {
    try {
      const res = await chrome.tabs.sendMessage(currentTab.id, {
        action: ACTIONS.CONTENT_GET_STATUS
      });
      if (res?.ok && res.data) {
        const st = res.data;
        if (!$('novelTitleInput').value && !appState.activeNovel && st.guessedTitle) {
          $('novelTitleInput').value = st.guessedTitle;
        }
        if (st.translating) {
          setPageStatus(`Đang dịch ${st.progress?.done || 0}/${st.progress?.total || 0} đoạn...`);
        } else if (st.isShowingTranslation) {
          setPageStatus(
            st.lastTranslationSource === 'db'
              ? `⚡ Đã đắp trực tiếp ${st.translatedCount} đoạn từ MySQL DB (0 gọi AI)!`
              : `Đã dịch ${st.translatedCount} đoạn trên trang này.`
          );
        }

        if ($('mangaImageCountBadge')) {
          $('mangaImageCountBadge').textContent = `${st.mangaImageCount || 0} ảnh`;
        }
        if ($('btnStopManga')) {
          $('btnStopManga').classList.toggle('hidden', !st.mangaTranslating);
        }
        if (st.mangaTranslating) {
          setMangaStatus(
            `⏳ Đang dịch ảnh ${st.mangaProgress?.done || 0}/${st.mangaProgress?.total || 0}...`
          );
        } else if (st.renderedImages > 0) {
          setMangaStatus(
            st.lastTranslationSource === 'db'
              ? `⚡ Đã đắp trực tiếp ${st.renderedImages} ảnh từ MySQL DB (0 gọi AI)!`
              : `✓ Đã đắp lớp dịch lên ${st.renderedImages} ảnh trong chapter này.`
          );
        }
      }
    } catch {
      // Content script not injected yet; will auto-inject when user clicks Translate
    }
  }
}

function wireEvents() {
  // Power On/Off button: turning ON opens the 2-Option Mode Picker Screen!
  const setPower = async (enabled) => {
    const domain = extractNormalizedDomain(currentTab?.url || '');
    const patch = {
      extensionEnabled: enabled,
      lastAutoDisableNote: ''
    };
    if (enabled) {
      patch.readerType = null; // Show 2-option picker when turning back on
      patch.webNovelPaused = false;
      if (domain) patch.activeReadingDomain = domain;
    }
    await sendBg(ACTIONS.SAVE_SETTINGS, patch);
    await loadState();
    sendToActiveTab({ action: ACTIONS.CONTENT_UPDATE_TOOLBAR }).catch(() => {});
  };

  $('btnPowerToggle').addEventListener('click', () => {
    const currentlyEnabled = appState?.settings?.extensionEnabled !== false;
    setPower(!currentlyEnabled);
  });

  $('btnPowerOnBig').addEventListener('click', () => setPower(true));

  // 2-Option Mode Picker cards
  const chooseMode = async (mode) => {
    const domain = extractNormalizedDomain(currentTab?.url || '');
    const patch = { readerType: mode };
    if (mode === 'web-novel') {
      patch.webNovelPaused = false;
      patch.lastAutoDisableNote = '';
      if (domain) patch.activeReadingDomain = domain;
    } else if (mode === 'manga') {
      patch.mangaPaused = false;
      patch.lastAutoDisableNote = '';
      if (domain) patch.activeReadingDomain = domain;
    }
    await sendBg(ACTIONS.SAVE_SETTINGS, patch);
    await loadState();
    sendToActiveTab({ action: ACTIONS.CONTENT_UPDATE_TOOLBAR }).catch(() => {});
  };

  $('cardChooseWebNovel').addEventListener('click', () => chooseMode('web-novel'));
  $('cardChooseManga').addEventListener('click', () => chooseMode('manga'));
  $('btnBackFromManga').addEventListener('click', () => chooseMode(null));
  $('btnChangeMode').addEventListener('click', () => chooseMode(null));

  // Manga internal tabs (Dịch ảnh | Cài đặt riêng)
  document.querySelectorAll('#mangaScreen .manga-tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => switchMangaTab(btn.dataset.mangaTab));
  });

  // Manga in-page "Vô hiệu hóa" switch
  const setMangaPaused = async (paused) => {
    const domain = extractNormalizedDomain(currentTab?.url || '');
    const patch = { mangaPaused: paused, lastAutoDisableNote: '' };
    if (!paused && domain) patch.activeReadingDomain = domain;
    await sendBg(ACTIONS.SAVE_SETTINGS, patch);
    await loadState();
    sendToActiveTab({ action: ACTIONS.CONTENT_UPDATE_TOOLBAR }).catch(() => {});
  };
  $('chkMangaDisabled')?.addEventListener('change', (e) => setMangaPaused(Boolean(e.target.checked)));
  $('btnReenableMangaDomain')?.addEventListener('click', () => setMangaPaused(false));

  // Focus hidden Gemini window/tab buttons
  const focusGemini = async (statusSetter) => {
    try {
      await sendBg(ACTIONS.FOCUS_GEMINI_ULTRA);
      statusSetter?.('Đã mở lại cửa sổ/tab Gemini.');
    } catch (err) {
      statusSetter?.(err.message, true);
    }
  };
  $('btnFocusGeminiManga')?.addEventListener('click', () =>
    focusGemini((msg, isErr) => showInlineStatus($('mangaSettingsStatus'), msg, isErr ? 'error' : 'ok'))
  );
  $('btnFocusGeminiSettings')?.addEventListener('click', () =>
    focusGemini((msg, isErr) => showInlineStatus($('settingsStatus'), msg, isErr ? 'error' : 'ok'))
  );

  // Manga screen controls (all save to independent manga* settings)
  $('mangaNovelSelect')?.addEventListener('change', async (e) => {
    await bindNovel(e.target.value || null);
  });

  $('mangaSourceLangSelect')?.addEventListener('change', async (e) => {
    await sendBg(ACTIONS.SAVE_SETTINGS, { mangaSourceLang: e.target.value });
    await loadState();
  });

  $('mangaTargetLangSelect')?.addEventListener('change', async (e) => {
    await sendBg(ACTIONS.SAVE_SETTINGS, { mangaTargetLang: e.target.value });
    await loadState();
  });

  $('btnSwapMangaLang')?.addEventListener('click', async () => {
    const src = $('mangaSourceLangSelect').value;
    const tgt = $('mangaTargetLangSelect').value;
    if (src === 'auto') return;
    await sendBg(ACTIONS.SAVE_SETTINGS, { mangaSourceLang: tgt, mangaTargetLang: src });
    await loadState();
  });

  $('mangaMaskModeSelect')?.addEventListener('change', async (e) => {
    await sendBg(ACTIONS.SAVE_SETTINGS, { mangaMaskMode: e.target.value });
  });

  $('mangaBatchSizeSelect')?.addEventListener('change', async (e) => {
    await sendBg(ACTIONS.SAVE_SETTINGS, { mangaBatchSize: Number(e.target.value) || 4 });
  });

  $('chkMangaTranslateSfx')?.addEventListener('change', async (e) => {
    await sendBg(ACTIONS.SAVE_SETTINGS, { mangaTranslateSfx: Boolean(e.target.checked) });
  });

  $('btnSaveMangaSettings')?.addEventListener('click', async () => {
    try {
      const gemUrl = $('mangaGemUrlInput').value.trim() || 'https://gemini.google.com/app';
      const openMode = $('mangaOpenModeSelect').value || 'popup';
      const resetEvery = Math.max(1, Math.min(20, Number($('mangaResetEveryInput').value) || 4));
      await sendBg(ACTIONS.SAVE_SETTINGS, {
        mangaGemUrl: gemUrl,
        mangaOpenMode: openMode,
        mangaResetEvery: resetEvery,
        mangaHideAfterFirst: $('chkMangaHideGemini').checked,
        mangaCompactPrompt: $('chkMangaCompactPrompt').checked,
        mangaGrayscaleForAi: $('chkMangaGrayscaleAi') ? $('chkMangaGrayscaleAi').checked : true,
        mangaAutoDetectNav: $('chkMangaAutoDetectNav').checked,
        mangaAutoInfiniteScroll: $('chkMangaAutoInfiniteScroll') ? $('chkMangaAutoInfiniteScroll').checked : true,
        mangaAutoTranslateGemini: $('chkMangaAutoTranslateGemini').checked,
        mangaAutoDisableOnDomainChange: $('chkMangaAutoDisableDomain').checked,
        mangaShowFloatingToolbar: $('chkMangaFloatingToolbar').checked
      });
      await loadState();
      showInlineStatus($('mangaSettingsStatus'), '✓ Đã lưu cài đặt Truyện Tranh!', 'ok');
      sendToActiveTab({ action: ACTIONS.CONTENT_UPDATE_TOOLBAR }).catch(() => {});
    } catch (err) {
      showInlineStatus($('mangaSettingsStatus'), err.message, 'error');
    }
  });

  $('btnClearMangaCache')?.addEventListener('click', async () => {
    await sendBg(ACTIONS.CLEAR_CACHE);
    showInlineStatus($('mangaSettingsStatus'), '✓ Đã xóa bộ nhớ đệm bản dịch.', 'ok');
  });

  $('btnCopyDebugLogs')?.addEventListener('click', async () => {
    try {
      const res = await sendBg(ACTIONS.GET_DEBUG_LOGS);
      const logs = Array.isArray(res?.logs) ? res.logs : [];
      if (logs.length === 0) {
        showInlineStatus($('mangaSettingsStatus'), 'Chưa có log nào được ghi lại.', 'error');
        return;
      }
      await navigator.clipboard.writeText(logs.join('\n'));
      showInlineStatus(
        $('mangaSettingsStatus'),
        `✓ Đã copy ${logs.length} dòng log! Dán trực tiếp vào khung chat để kiểm tra lỗi.`,
        'ok'
      );
    } catch (err) {
      showInlineStatus($('mangaSettingsStatus'), err.message, 'error');
    }
  });

  $('btnClearDebugLogs')?.addEventListener('click', async () => {
    await sendBg(ACTIONS.CLEAR_DEBUG_LOGS);
    showInlineStatus($('mangaSettingsStatus'), '✓ Đã xóa log debug.', 'ok');
  });

  const runMangaTranslate = async (forceFresh = false) => {
    setMangaStatus('⏳ Đang khởi chạy dịch ngầm chapter ảnh (0 API)...');
    $('btnStopManga')?.classList.remove('hidden');
    try {
      const res = await sendToActiveTab({
        action: ACTIONS.CONTENT_START_MANGA_TRANSLATE,
        forceFresh
      });
      if (!res?.ok || !res?.data?.ok) {
        throw new Error(res?.error || res?.data?.error || 'Không thể dịch chapter truyện tranh.');
      }
      if (res.data.started) {
        setMangaStatus(
          `🚀 Đang dịch ngầm ${res.data.total} ảnh — bạn có thể đóng popup hoặc chuyển tab khác, truyện vẫn tiếp tục dịch!`
        );
      } else {
        $('btnStopManga')?.classList.add('hidden');
        setMangaStatus(
          res.data.fromCache
            ? `✓ Đã khôi phục tức thì ${res.data.total} ảnh từ bộ nhớ đệm!`
            : `✓ Hoàn tất dịch ${res.data.done || res.data.total}/${res.data.total} ảnh!`
        );
      }
    } catch (err) {
      $('btnStopManga')?.classList.add('hidden');
      setMangaStatus(err.message, true);
    }
  };

  $('btnTranslateManga')?.addEventListener('click', () => runMangaTranslate(false));
  $('btnRetranslateManga')?.addEventListener('click', () => runMangaTranslate(true));

  $('btnStopManga')?.addEventListener('click', async () => {
    try {
      await sendToActiveTab({ action: ACTIONS.CONTENT_STOP_MANGA_TRANSLATE });
      setMangaStatus('Đã gửi lệnh dừng dịch ảnh.');
      $('btnStopManga')?.classList.add('hidden');
    } catch (err) {
      setMangaStatus(err.message, true);
    }
  });

  $('btnToggleMangaOverlay')?.addEventListener('click', async () => {
    try {
      const res = await sendToActiveTab({ action: ACTIONS.CONTENT_TOGGLE_MANGA_OVERLAY });
      const visible = res?.data?.visible !== false;
      setMangaStatus(visible ? 'Đang hiện bản dịch trên ảnh.' : 'Đang ẩn bản dịch (soi ảnh gốc).');
    } catch (err) {
      setMangaStatus(err.message, true);
    }
  });

  $('btnExportMangaChapter')?.addEventListener('click', async () => {
    setMangaStatus('⏳ Đang tổng hợp các trang đã dịch để xuất PDF...');
    try {
      const res = await sendToActiveTab({ action: ACTIONS.CONTENT_EXPORT_MANGA_CHAPTER });
      if (!res?.ok || !res?.data) {
        throw new Error(res?.error || 'Không thể xuất chapter đã dịch.');
      }
      setMangaStatus(`✓ Đã mở bản in/lưu PDF gồm ${res.data.exportedPages} ảnh!`);
    } catch (err) {
      setMangaStatus(err.message, true);
    }
  });

  // Web Novel in-page "Vô hiệu hóa" switch
  const setWebNovelPaused = async (paused) => {
    const domain = extractNormalizedDomain(currentTab?.url || '');
    const patch = { webNovelPaused: paused, lastAutoDisableNote: '' };
    if (!paused && domain) patch.activeReadingDomain = domain;
    await sendBg(ACTIONS.SAVE_SETTINGS, patch);
    await loadState();
    sendToActiveTab({ action: ACTIONS.CONTENT_UPDATE_TOOLBAR }).catch(() => {});
  };

  $('chkWebNovelDisabled').addEventListener('change', (e) => {
    setWebNovelPaused(Boolean(e.target.checked));
  });

  $('btnReenableDomain').addEventListener('click', () => {
    setWebNovelPaused(false);
  });

  // Web Novel Tabs
  document.querySelectorAll('#webNovelScreen .tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  $('btnGoSettings').addEventListener('click', () => {
    switchTab('settings');
    $('apiKeyInput').focus();
  });

  $('btnOpenOptions').addEventListener('click', () => {
    chrome.runtime.openOptionsPage();
  });

  $('btnManageAllNovels').addEventListener('click', () => {
    chrome.runtime.openOptionsPage();
  });

  $('btnEditActiveNovel').addEventListener('click', () => {
    const id = appState?.activeNovel?.id;
    const url = id
      ? chrome.runtime.getURL(`src/options/options.html?novelId=${encodeURIComponent(id)}`)
      : chrome.runtime.getURL('src/options/options.html');
    chrome.tabs.create({ url });
  });

  // Research novel with Gemini + Search Grounding
  $('btnResearchNovel').addEventListener('click', async () => {
    const title = $('novelTitleInput').value.trim();
    if (!title) {
      showInlineStatus($('researchStatus'), 'Hãy nhập tên truyện (tiếng Việt hoặc tiếng Anh).', 'error');
      return;
    }

    const btn = $('btnResearchNovel');
    btn.disabled = true;
    btn.textContent = 'Đang tìm...';
    showInlineStatus(
      $('researchStatus'),
      'Gemini đang tìm kiếm thông tin nhân vật, cách xưng hô & giọng điệu truyện...'
    );

    try {
      const res = await sendBg(ACTIONS.RESEARCH_NOVEL, {
        title,
        sourceLang: $('sourceLangSelect').value,
        targetLang: $('targetLangSelect').value,
        pageUrl: currentTab?.url || ''
      });
      await loadState();
      const groundedNote = res.grounded ? ' (đã đối chiếu Google Search)' : '';
      showInlineStatus(
        $('researchStatus'),
        `✓ Đã tạo hồ sơ "${res.novel.vietnameseTitle || res.novel.canonicalTitle}" với ${res.novel.characters.length} nhân vật${groundedNote}!`,
        'ok'
      );
      sendToActiveTab({ action: ACTIONS.CONTENT_UPDATE_TOOLBAR }).catch(() => {});
    } catch (err) {
      showInlineStatus($('researchStatus'), err.message, 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Tìm AI';
    }
  });

  $('novelTitleInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') $('btnResearchNovel').click();
  });

  // 0-API Manual Context Input helper (shared for Web Novel & Manga)
  const parseManualGlossary = (raw) => {
    if (!raw || !raw.trim()) return [];
    const lines = raw
      .split(/[\n,;]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    return lines.map((line) => {
      const sep = line.match(/^([^=:->]+?)\s*(?:=|->|:)\s*(.+)$/);
      if (sep) {
        return { term: sep[1].trim(), translation: sep[2].trim(), note: '' };
      }
      return { term: line, translation: line, note: '' };
    });
  };

  // Web Novel Manual Context toggle & save
  $('btnToggleManualContext')?.addEventListener('click', () => {
    const form = $('manualContextForm');
    const opening = form.classList.toggle('hidden') === false;
    if (opening) {
      const active = appState?.activeNovel;
      if (active) {
        $('manualNovelTitle').value = active.vietnameseTitle || active.canonicalTitle || '';
        $('manualNovelTone').value = active.toneAndStyle || '';
        $('manualNovelPronouns').value = active.pronounRules || '';
        $('manualNovelGlossary').value = (active.glossary || [])
          .map((g) => (g.term && g.translation && g.term !== g.translation ? `${g.term} = ${g.translation}` : g.translation || g.term || ''))
          .filter(Boolean)
          .join('\n');
      } else {
        $('manualNovelTitle').value = $('novelTitleInput').value.trim();
        $('manualNovelTone').value = '';
        $('manualNovelPronouns').value = '';
        $('manualNovelGlossary').value = '';
      }
      $('manualNovelTitle').focus();
    }
  });

  $('btnCancelManualContext')?.addEventListener('click', () => {
    $('manualContextForm')?.classList.add('hidden');
  });

  $('btnSaveManualContext')?.addEventListener('click', async () => {
    const title = $('manualNovelTitle').value.trim();
    if (!title) {
      showInlineStatus($('researchStatus'), 'Hãy nhập Tên truyện để lưu ngữ cảnh.', 'error');
      return;
    }
    const existing =
      appState?.activeNovel &&
      (appState.activeNovel.vietnameseTitle === title || appState.activeNovel.canonicalTitle === title)
        ? appState.activeNovel
        : null;

    const novelPayload = {
      ...(existing ? { id: existing.id, createdAt: existing.createdAt, characters: existing.characters } : {}),
      queryTitle: title,
      canonicalTitle: title,
      vietnameseTitle: title,
      toneAndStyle: $('manualNovelTone').value.trim(),
      pronounRules: $('manualNovelPronouns').value.trim(),
      glossary: parseManualGlossary($('manualNovelGlossary').value)
    };

    try {
      await sendBg(ACTIONS.SAVE_NOVEL, {
        novel: novelPayload,
        setActive: true,
        bindUrl: currentTab?.url && isInjectableUrl(currentTab.url) ? currentTab.url : ''
      });
      $('manualContextForm')?.classList.add('hidden');
      await loadState();
      showInlineStatus($('researchStatus'), `✓ Đã nạp ngữ cảnh thủ công "${title}" (0 tốn API)!`, 'ok');
      sendToActiveTab({ action: ACTIONS.CONTENT_UPDATE_TOOLBAR }).catch(() => {});
    } catch (err) {
      showInlineStatus($('researchStatus'), err.message, 'error');
    }
  });

  // Manga Manual Context toggle & save
  $('btnToggleMangaManualContext')?.addEventListener('click', () => {
    const form = $('mangaManualContextForm');
    const opening = form.classList.toggle('hidden') === false;
    if (opening) {
      const active = appState?.activeNovel;
      if (active) {
        $('mangaManualTitle').value = active.vietnameseTitle || active.canonicalTitle || '';
        $('mangaManualTone').value = [active.toneAndStyle, active.pronounRules].filter(Boolean).join('\n');
        $('mangaManualGlossary').value = (active.glossary || [])
          .map((g) => (g.term && g.translation && g.term !== g.translation ? `${g.term} = ${g.translation}` : g.translation || g.term || ''))
          .filter(Boolean)
          .join('\n');
      } else {
        $('mangaManualTitle').value = '';
        $('mangaManualTone').value = '';
        $('mangaManualGlossary').value = '';
      }
      $('mangaManualTitle').focus();
    }
  });

  $('btnCancelMangaManualContext')?.addEventListener('click', () => {
    $('mangaManualContextForm')?.classList.add('hidden');
  });

  $('btnSaveMangaManualContext')?.addEventListener('click', async () => {
    const title = $('mangaManualTitle').value.trim();
    if (!title) {
      setMangaStatus('Hãy nhập Tên truyện để lưu ngữ cảnh.', true);
      return;
    }
    const existing =
      appState?.activeNovel &&
      (appState.activeNovel.vietnameseTitle === title || appState.activeNovel.canonicalTitle === title)
        ? appState.activeNovel
        : null;

    const toneAndPronouns = $('mangaManualTone').value.trim();
    const novelPayload = {
      ...(existing ? { id: existing.id, createdAt: existing.createdAt, characters: existing.characters } : {}),
      queryTitle: title,
      canonicalTitle: title,
      vietnameseTitle: title,
      toneAndStyle: toneAndPronouns,
      pronounRules: toneAndPronouns,
      glossary: parseManualGlossary($('mangaManualGlossary').value)
    };

    try {
      await sendBg(ACTIONS.SAVE_NOVEL, {
        novel: novelPayload,
        setActive: true,
        bindUrl: currentTab?.url && isInjectableUrl(currentTab.url) ? currentTab.url : ''
      });
      $('mangaManualContextForm')?.classList.add('hidden');
      await loadState();
      setMangaStatus(`✓ Đã nạp ngữ cảnh thủ công "${title}" cho truyện tranh!`);
      sendToActiveTab({ action: ACTIONS.CONTENT_UPDATE_TOOLBAR }).catch(() => {});
    } catch (err) {
      setMangaStatus(err.message, true);
    }
  });

  // Switch active novel dropdown
  $('activeNovelSelect').addEventListener('change', async (e) => {
    await bindNovel(e.target.value || null);
  });

  // Language pair & swap
  const saveLangPrefs = async () => {
    await sendBg(ACTIONS.SAVE_SETTINGS, {
      sourceLang: $('sourceLangSelect').value,
      targetLang: $('targetLangSelect').value,
      translationStyle: $('styleSelect').value
    });
  };
  $('sourceLangSelect').addEventListener('change', saveLangPrefs);
  $('targetLangSelect').addEventListener('change', saveLangPrefs);
  $('styleSelect').addEventListener('change', saveLangPrefs);

  $('btnSwapLang').addEventListener('click', async () => {
    const src = $('sourceLangSelect').value;
    const tgt = $('targetLangSelect').value;
    if (src === 'auto') {
      // If source was auto, set source = old target, target = vi (or en if already vi)
      $('sourceLangSelect').value = tgt;
      $('targetLangSelect').value = tgt === 'vi' ? 'en' : 'vi';
    } else {
      $('sourceLangSelect').value = tgt;
      $('targetLangSelect').value = src;
    }
    await saveLangPrefs();
  });

  // Display mode toggle (instant switch!)
  const setMode = async (mode) => {
    $('modeReplaceBtn').classList.toggle('active', mode === 'replace');
    $('modeBilingualBtn').classList.toggle('active', mode === 'bilingual');
    await sendBg(ACTIONS.SAVE_SETTINGS, { displayMode: mode });
    sendToActiveTab({ action: ACTIONS.CONTENT_SET_DISPLAY_MODE, displayMode: mode }).catch(() => {});
  };
  $('modeReplaceBtn').addEventListener('click', () => setMode('replace'));
  $('modeBilingualBtn').addEventListener('click', () => setMode('bilingual'));

  // Page translation actions
  $('btnTranslatePage').addEventListener('click', async () => {
    setPageStatus('Đang khởi chạy dịch chương truyện...');
    try {
      await sendToActiveTab({
        action: ACTIONS.CONTENT_START_TRANSLATE,
        displayMode: $('modeBilingualBtn').classList.contains('active') ? 'bilingual' : 'replace'
      });
      setPageStatus('Đã bắt đầu dịch trực tiếp trên trang!');
    } catch (err) {
      setPageStatus(err.message, true);
    }
  });

  $('btnSendGeminiUltra').addEventListener('click', async () => {
    setPageStatus('Đang kiểm tra MySQL DB & trích xuất chương...');
    try {
      const res = await sendToActiveTab({
        action: ACTIONS.CONTENT_EXTRACT_FOR_GEMINI_ULTRA,
        fromPopup: true
      });
      if (!res?.ok || !res?.data?.ok) {
        throw new Error(res?.error || res?.data?.error || 'Không trích xuất được chương truyện.');
      }

      // Direct overlay hit from local MySQL DB -> done immediately (0 Gemini calls!)
      if (res.data.fromDb) {
        setPageStatus(
          `⚡ Đã đắp trực tiếp ${res.data.applied || res.data.count}/${res.data.count} đoạn từ MySQL DB (0 gọi AI)!`
        );
        return;
      }

      if (!res.data.fullText) {
        throw new Error('Không trích xuất được nội dung chương truyện.');
      }

      // Copy while Popup has active window focus (guaranteed to work in Chrome as backup)
      await navigator.clipboard.writeText(res.data.fullText);

      const openRes = await sendBg(ACTIONS.OPEN_GEMINI_ULTRA, {
        promptText: res.data.fullText,
        sourceTabId: currentTab?.id || null,
        pageUrl: currentTab?.url || ''
      });
      const fresh = openRes.startedFreshChat ? ' (đã tạo chat mới)' : '';
      setPageStatus(
        openRes.pullingBack
          ? `⏳ Đã gửi ${res.data.count} đoạn (${openRes.sendCount}/${openRes.resetEvery})${fresh} — đang đắp trực tiếp lên trang!`
          : openRes.autoSent
            ? `✓ Đã tự dán & gửi ${res.data.count} đoạn (${openRes.sendCount}/${openRes.resetEvery})${fresh}!`
            : `✓ Đã copy ${res.data.count} đoạn (${openRes.sendCount}/${openRes.resetEvery})${fresh} → Dán Ctrl+V vào Gemini!`
      );
    } catch (err) {
      setPageStatus(err.message, true);
    }
  });

  $('btnRestorePage').addEventListener('click', async () => {
    try {
      await sendToActiveTab({ action: ACTIONS.CONTENT_RESTORE_ORIGINAL });
      setPageStatus('Đã khôi phục văn bản gốc.');
    } catch (err) {
      setPageStatus(err.message, true);
    }
  });

  $('btnPickRegion').addEventListener('click', async () => {
    try {
      await sendToActiveTab({ action: ACTIONS.CONTENT_START_PICKER });
      window.close();
    } catch (err) {
      setPageStatus(err.message, true);
    }
  });

  // Expandable API translation drawer under primary Gemini button
  $('btnToggleApiOption').addEventListener('click', () => {
    const drawer = $('apiTranslateDrawer');
    const isHidden = drawer.classList.toggle('hidden');
    $('btnToggleApiOption').textContent = isHidden ? '▾' : '▴';
    $('btnToggleApiOption').setAttribute('aria-expanded', String(!isHidden));
  });

  // Expandable "Lấy API key ở đâu?" guide in Settings
  $('btnToggleKeyGuide').addEventListener('click', () => {
    const box = $('apiKeyGuideBox');
    const isHidden = box.classList.toggle('hidden');
    $('keyGuideArrow').textContent = isHidden ? '▾' : '▴';
  });

  // Settings tab actions
  $('btnToggleKey').addEventListener('click', () => {
    const input = $('apiKeyInput');
    const hidden = input.type === 'password';
    input.type = hidden ? 'text' : 'password';
    $('btnToggleKey').textContent = hidden ? 'Ẩn' : 'Hiện';
  });

  $('btnTestKey').addEventListener('click', async () => {
    const key = $('apiKeyInput').value.trim();
    if (!key) {
      showInlineStatus($('settingsStatus'), 'Hãy dán Gemini API Key trước.', 'error');
      return;
    }
    showInlineStatus($('settingsStatus'), 'Đang kết nối Google Gemini API...');
    try {
      const res = await sendBg(ACTIONS.TEST_API_KEY, { apiKey: key });
      if (Array.isArray(res.models) && res.models.length > 0) {
        // Merge defaults + live models uniquely
        const seen = new Set(DEFAULT_MODELS.map((m) => m.id));
        const extra = res.models.filter((m) => !seen.has(m.id));
        availableModels = [...DEFAULT_MODELS, ...extra];
        populateModelSelects($('modelSelect').value, $('researchModelSelect').value);
      }
      showInlineStatus(
        $('settingsStatus'),
        `✓ API Key hợp lệ! Tìm thấy ${res.modelCount} model Gemini khả dụng.`,
        'ok'
      );
    } catch (err) {
      showInlineStatus($('settingsStatus'), err.message, 'error');
    }
  });

  // Mutually exclusive switches: turning on Auto Gemini turns off Auto API, and vice versa
  $('chkAutoTranslateGemini').addEventListener('change', (e) => {
    if (e.target.checked) {
      $('chkAutoTranslateApi').checked = false;
    }
  });
  $('chkAutoTranslateApi').addEventListener('change', (e) => {
    if (e.target.checked) {
      $('chkAutoTranslateGemini').checked = false;
    }
  });

  $('btnSaveSettings').addEventListener('click', async () => {
    try {
      const gemUrl = $('geminiGemUrlInput').value.trim() || 'https://gemini.google.com/app';
      const openMode = $('geminiOpenModeSelect').value || 'popup';
      const resetEvery = Math.max(1, Math.min(20, Number($('geminiResetEveryInput').value) || 3));
      const autoGemini = $('chkAutoTranslateGemini').checked;
      const autoApi = !autoGemini && $('chkAutoTranslateApi').checked;
      await sendBg(ACTIONS.SAVE_SETTINGS, {
        geminiGemUrl: gemUrl,
        geminiOpenMode: openMode,
        geminiResetEvery: resetEvery,
        geminiAutoPasteSend: $('chkAutoPasteSend').checked,
        geminiAutoPullBack: $('chkAutoPullBack').checked,
        geminiHideAfterFirst: $('chkHideGeminiAfterFirst') ? $('chkHideGeminiAfterFirst').checked : true,
        autoDetectChapterNav: $('chkAutoDetectNav').checked,
        autoTranslateInfiniteScroll: $('chkAutoInfiniteScroll').checked,
        autoTranslateGemini: autoGemini,
        autoTranslateApi: autoApi,
        autoDisableOnDomainChange: $('chkAutoDisableDomain').checked,
        apiKey: $('apiKeyInput').value.trim(),
        model: $('modelSelect').value,
        researchModel: $('researchModelSelect').value,
        useSearchGrounding: $('chkSearchGrounding').checked,
        showFloatingToolbar: $('chkFloatingToolbar').checked,
        customTtsUrl: $('customTtsUrlInput')?.value.trim() || '',
        customTtsVoice: $('customTtsVoiceInput')?.value.trim() || '',
        customTtsModel: $('customTtsModelInput')?.value.trim() || 'vieneu-tts',
        customTtsApiKey: $('customTtsApiKeyInput')?.value.trim() || ''
      });
      await loadState();
      showInlineStatus($('settingsStatus'), '✓ Đã lưu cài đặt thành công!', 'ok');
      sendToActiveTab({ action: ACTIONS.CONTENT_UPDATE_TOOLBAR }).catch(() => {});
    } catch (err) {
      showInlineStatus($('settingsStatus'), err.message, 'error');
    }
  });

  $('btnSaveCustomTts')?.addEventListener('click', async () => {
    try {
      const url = $('customTtsUrlInput')?.value.trim() || '';
      if (url && !/^https?:\/\/.+/i.test(url)) {
        showInlineStatus($('customTtsStatus'), 'URL phải bắt đầu bằng http:// hoặc https://', 'error');
        return;
      }
      await sendBg(ACTIONS.SAVE_SETTINGS, {
        customTtsUrl: url,
        customTtsVoice: $('customTtsVoiceInput')?.value.trim() || '',
        customTtsModel: $('customTtsModelInput')?.value.trim() || 'vieneu-tts',
        customTtsApiKey: $('customTtsApiKeyInput')?.value.trim() || ''
      });
      await loadState();
      showInlineStatus(
        $('customTtsStatus'),
        url ? '✓ Đã lưu cấu hình VieNeu / Custom TTS!' : '✓ Đã tắt Custom TTS (dùng Gemini / Google TTS).',
        'ok'
      );
      sendToActiveTab({ action: ACTIONS.CONTENT_UPDATE_TOOLBAR }).catch(() => {});
    } catch (err) {
      showInlineStatus($('customTtsStatus'), err.message, 'error');
    }
  });

  $('btnTestCustomTts')?.addEventListener('click', async () => {
    const url = $('customTtsUrlInput')?.value.trim() || '';
    if (!/^https?:\/\/.+/i.test(url)) {
      showInlineStatus($('customTtsStatus'), 'Hãy nhập URL Custom TTS (VD: http://127.0.0.1:8000/v1/audio/speech).', 'error');
      return;
    }
    showInlineStatus($('customTtsStatus'), '⏳ Đang gọi Custom TTS tạo mẫu âm thanh...');
    try {
      const data = await sendBg(ACTIONS.TTS_SYNTHESIZE, {
        text: 'Đôi tai dài và nhọn hoắt khẽ rung lên trong gió đêm, ánh mắt sắc lạnh nhìn thẳng về phía trước.',
        customTtsUrl: url,
        customTtsVoice: $('customTtsVoiceInput')?.value.trim() || '',
        customTtsModel: $('customTtsModelInput')?.value.trim() || 'vieneu-tts',
        customTtsApiKey: $('customTtsApiKeyInput')?.value.trim() || '',
        testOnly: true
      });
      if (!data?.audioDataUrl) {
        showInlineStatus($('customTtsStatus'), 'Server không trả về dữ liệu âm thanh.', 'error');
        return;
      }
      const audio = new Audio(data.audioDataUrl);
      await audio.play();
      showInlineStatus($('customTtsStatus'), `✓ Kết nối thành công (${data.voice || 'Custom TTS'})! Đang phát thử...`, 'ok');
    } catch (err) {
      showInlineStatus($('customTtsStatus'), err.message || 'Không kết nối được Custom TTS.', 'error');
    }
  });

  $('btnClearCache').addEventListener('click', async () => {
    await sendBg(ACTIONS.CLEAR_CACHE);
    showInlineStatus($('settingsStatus'), '✓ Đã xóa toàn bộ bộ nhớ đệm bản dịch.', 'ok');
  });

  // =========================================================================
  // Phase 2: Account Bar, Auth Drawer & Continue Reading ("Đọc tiếp")
  // =========================================================================
  wirePhase2PopupEvents();
}

function renderAccountBar(auth, settings, extensionEnabled) {
  const bar = $('accountBar');
  if (!bar) return;
  bar.classList.toggle('hidden', !extensionEnabled);
  if (!extensionEnabled) {
    $('authDrawer')?.classList.add('hidden');
    $('resumeDrawer')?.classList.add('hidden');
    return;
  }

  const loggedIn = Boolean(auth?.loggedIn);
  const badge = $('accountTierBadge');
  const serverPill = $('serverModeBadge');
  const btnResume = $('btnToggleResumeDrawer');
  const btnLibrary = $('btnOpenDbLibraryShortcut');
  const btnAuth = $('btnToggleAuthDrawer');

  const isCloud = settings?.dbPreset !== 'local';
  if (serverPill) {
    serverPill.textContent = isCloud ? 'Cloud DB' : 'Local DB';
    serverPill.className = `server-pill${isCloud ? ' cloud' : ''}`;
    serverPill.classList.toggle('hidden', !loggedIn);
  }

  if (loggedIn) {
    const label = auth.user?.display_name || auth.user?.username || 'Thành viên';
    badge.textContent = `✨ ${label}`;
    badge.className = 'tier-badge member';
    badge.title = `Đã đăng nhập (@${auth.user?.username || ''}) — Đang bật đồng bộ MySQL DB & Lịch sử đọc`;
    btnResume?.classList.remove('hidden');
    btnLibrary?.classList.remove('hidden');
    btnAuth.textContent = 'Tài khoản';
    btnAuth.className = 'mini-pill-btn';
  } else {
    badge.textContent = '👤 Khách • Cache trình duyệt';
    badge.className = 'tier-badge guest';
    badge.title = 'Đọc không cần tài khoản — lưu cache trình duyệt đầy đủ tính năng';
    btnResume?.classList.add('hidden');
    btnLibrary?.classList.add('hidden');
    $('resumeDrawer')?.classList.add('hidden');
    btnAuth.textContent = 'Đăng nhập';
    btnAuth.className = 'mini-pill-btn accent';
  }

  $('authGuestPane')?.classList.toggle('hidden', loggedIn);
  $('authMemberPane')?.classList.toggle('hidden', !loggedIn);
  if ($('authDrawerTitle')) {
    $('authDrawerTitle').textContent = loggedIn ? '✨ Tài khoản Thành viên' : '✨ Đăng nhập Thành viên';
  }
  const isAdmin = Boolean(loggedIn && auth?.isAdmin);
  $('btnOpenAccountOptionsGuest')?.classList.toggle('hidden', !isAdmin);
  $('btnOpenServerOptionsMember')?.classList.toggle('hidden', !isAdmin);
  if ($('authOriginHint')) {
    $('authOriginHint').textContent = isAdmin
      ? `Máy chủ: ${auth?.serverOrigin || settings?.dbApiUrl || DEFAULT_CLOUD_DB_API_URL}`
      : isCloud
        ? 'Đồng bộ an toàn qua Cloud DB'
        : 'Đồng bộ qua Local MySQL';
  }
  if (loggedIn && $('authMemberName')) {
    $('authMemberName').textContent = `${auth.user?.display_name || auth.user?.username} (@${auth.user?.username || ''})`;
    const roleTag = auth.isSuperAdmin ? 'Super Admin' : auth.isAdmin ? 'Admin' : 'Thành viên';
    $('authMemberMeta').textContent = `${auth.user?.email || ''} • ${roleTag} • ${isCloud ? 'Cloud DB' : 'Local DB'}`;
  }

  // Dual Enforcement: apply client-side feature flag locks for logged-in non-admin members
  const gateFeatureBtn = (el, flagKey, label) => {
    if (!el) return;
    const allowed = !loggedIn || isFeatureEnabledClient(auth, flagKey);
    el.disabled = !allowed;
    el.classList.toggle('feature-locked', !allowed);
    if (!allowed) {
      el.title = `${label} đang tạm tắt bởi Quản trị viên.`;
    }
  };
  if (loggedIn && !isFeatureEnabledClient(auth, 'reading_history_sync')) {
    btnResume?.classList.add('hidden');
  }
  if (loggedIn && !isFeatureEnabledClient(auth, 'db_chapter_library_read')) {
    btnLibrary?.classList.add('hidden');
  }
  gateFeatureBtn($('btnChooseModeNovel'), 'web_novel_translate', 'Dịch Web Novel');
  gateFeatureBtn($('btnSendGeminiUltra'), 'web_novel_translate', 'Dịch Web Novel');
  gateFeatureBtn($('btnChooseModeManga'), 'manga_translate', 'Dịch Truyện tranh');
  gateFeatureBtn($('btnTranslateManga'), 'manga_translate', 'Dịch Truyện tranh');
  gateFeatureBtn($('btnExportMangaPdf'), 'manga_pdf_export', 'Xuất PDF truyện tranh');
  gateFeatureBtn($('btnResearchNovel'), 'gemini_api_mode', 'Chế độ Gemini API Key');
  gateFeatureBtn($('btnTranslatePage'), 'gemini_api_mode', 'Chế độ Gemini API Key');
}

async function loadPopupResumeList() {
  const listEl = $('popupResumeList');
  const statusEl = $('popupResumeStatus');
  if (!listEl) return;
  listEl.textContent = '';
  showInlineStatus(statusEl, 'Đang tải danh sách đọc tiếp...');

  try {
    const res = await sendBg(ACTIONS.HISTORY_RESUME_LIST, {
      storyType: resumeFilterType || '',
      limit: 12
    });
    const items = Array.isArray(res?.items) ? res.items : [];
    showInlineStatus(statusEl, '');

    if (items.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'muted tiny-text';
      empty.textContent = 'Chưa có lịch sử đọc nào. Hãy dịch hoặc cuộn đọc một chapter truyện để tự động lưu tại đây!';
      listEl.appendChild(empty);
      return;
    }

    for (const item of items) {
      const row = document.createElement('div');
      row.className = 'resume-item';

      const info = document.createElement('div');
      info.className = 'resume-item-info';

      const title = document.createElement('div');
      title.className = 'resume-item-title';
      title.textContent = `${item.story_type === 'manga' ? '🖼️' : '📖'} ${item.story_name}`;
      title.title = item.story_name;

      const meta = document.createElement('div');
      meta.className = 'resume-item-meta';
      const unit = item.story_type === 'manga' ? 'ảnh' : 'đoạn';
      const progressStr = item.is_completed
        ? '✓ Đã xong'
        : `Đọc dở ${unit} #${Number(item.last_page_index || 0) + 1}`;
      const timeStr = formatRelativeTime(item.read_at);
      meta.textContent = `Chap ${item.chapter} • ${progressStr} • ${item.website}${timeStr ? ` • ${timeStr}` : ''}`;

      info.append(title, meta);

      const actions = document.createElement('div');
      actions.className = 'resume-item-actions';

      if (item.chapter_url) {
        const openBtn = document.createElement('button');
        openBtn.type = 'button';
        openBtn.className = 'mini-pill-btn accent';
        openBtn.textContent = 'Đọc tiếp';
        openBtn.addEventListener('click', () => {
          chrome.tabs.create({ url: item.chapter_url });
        });
        actions.appendChild(openBtn);
      }

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'close-x-btn';
      delBtn.textContent = '×';
      delBtn.title = 'Xóa khỏi lịch sử đọc';
      delBtn.addEventListener('click', async () => {
        try {
          await sendBg(ACTIONS.HISTORY_DELETE, { id: item.id });
          await loadPopupResumeList();
        } catch (err) {
          showInlineStatus(statusEl, err.message, 'error');
        }
      });
      actions.appendChild(delBtn);

      row.append(info, actions);
      listEl.appendChild(row);
    }
  } catch (err) {
    showInlineStatus(statusEl, err.message, 'error');
  }
}

function wirePhase2PopupEvents() {
  $('btnToggleAuthDrawer')?.addEventListener('click', () => {
    $('resumeDrawer')?.classList.add('hidden');
    $('authDrawer')?.classList.toggle('hidden');
    showInlineStatus($('popupAuthStatus'), '');
  });

  $('btnCloseAuthDrawer')?.addEventListener('click', () => {
    $('authDrawer')?.classList.add('hidden');
  });

  $('btnToggleResumeDrawer')?.addEventListener('click', () => {
    $('authDrawer')?.classList.add('hidden');
    const opening = $('resumeDrawer')?.classList.toggle('hidden') === false;
    if (opening) {
      loadPopupResumeList();
    }
  });

  $('btnCloseResumeDrawer')?.addEventListener('click', () => {
    $('resumeDrawer')?.classList.add('hidden');
  });

  $('btnOpenDbLibraryShortcut')?.addEventListener('click', () => openOptionsSection('library'));
  $('btnOpenFullLibrary')?.addEventListener('click', () => openOptionsSection('library'));
  $('btnOpenFullHistory')?.addEventListener('click', () => openOptionsSection('history'));
  $('btnOpenAccountOptions')?.addEventListener('click', () => openOptionsSection('account'));
  $('btnOpenServerOptionsMember')?.addEventListener('click', () => openOptionsSection('server'));
  $('btnOpenAccountOptionsGuest')?.addEventListener('click', () => openOptionsSection('server'));

  // Auth Login / Register tab switch
  const setAuthTab = (mode) => {
    const isLogin = mode === 'login';
    $('btnAuthTabLogin')?.classList.toggle('active', isLogin);
    $('btnAuthTabRegister')?.classList.toggle('active', !isLogin);
    $('popupLoginForm')?.classList.toggle('hidden', !isLogin);
    $('popupRegisterForm')?.classList.toggle('hidden', isLogin);
    showInlineStatus($('popupAuthStatus'), '');
  };
  $('btnAuthTabLogin')?.addEventListener('click', () => setAuthTab('login'));
  $('btnAuthTabRegister')?.addEventListener('click', () => setAuthTab('register'));

  $('popupLoginForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const identifier = $('popupLoginIdentifier').value.trim();
    const password = $('popupLoginPassword').value;
    if (!identifier || !password) {
      showInlineStatus($('popupAuthStatus'), 'Vui lòng nhập đầy đủ tài khoản và mật khẩu.', 'error');
      return;
    }
    showInlineStatus($('popupAuthStatus'), 'Đang đăng nhập...');
    try {
      await sendBg(ACTIONS.AUTH_LOGIN, { identifier, password });
      $('popupLoginPassword').value = '';
      await loadState();
      showInlineStatus($('popupAuthStatus'), '✓ Đăng nhập thành công! Đã mở khóa đồng bộ DB & Lịch sử đọc.', 'ok');
      sendToActiveTab({ action: ACTIONS.CONTENT_UPDATE_TOOLBAR }).catch(() => {});
    } catch (err) {
      showInlineStatus($('popupAuthStatus'), err.message, 'error');
    }
  });

  $('popupRegisterForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const username = $('popupRegUsername').value.trim();
    const email = $('popupRegEmail').value.trim();
    const displayName = $('popupRegDisplayName').value.trim();
    const password = $('popupRegPassword').value;
    if (!username || !email || !password) {
      showInlineStatus($('popupAuthStatus'), 'Vui lòng nhập Username, Email và Mật khẩu.', 'error');
      return;
    }
    showInlineStatus($('popupAuthStatus'), 'Đang tạo tài khoản...');
    try {
      await sendBg(ACTIONS.AUTH_REGISTER, { username, email, displayName, password });
      $('popupRegPassword').value = '';
      await loadState();
      showInlineStatus($('popupAuthStatus'), '✓ Tạo tài khoản & đăng nhập thành công!', 'ok');
      sendToActiveTab({ action: ACTIONS.CONTENT_UPDATE_TOOLBAR }).catch(() => {});
    } catch (err) {
      showInlineStatus($('popupAuthStatus'), err.message, 'error');
    }
  });

  $('btnPopupLogout')?.addEventListener('click', async () => {
    try {
      await sendBg(ACTIONS.AUTH_LOGOUT, { allDevices: false });
      await loadState();
      showInlineStatus($('popupAuthStatus'), 'Đã đăng xuất — tiện ích đã chuyển về Chế độ Khách (cache trình duyệt).', 'ok');
      sendToActiveTab({ action: ACTIONS.CONTENT_UPDATE_TOOLBAR }).catch(() => {});
    } catch (err) {
      showInlineStatus($('popupAuthStatus'), err.message, 'error');
    }
  });

  document.querySelectorAll('#resumeFilterChips .chip-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      resumeFilterType = btn.dataset.resumeType || '';
      document.querySelectorAll('#resumeFilterChips .chip-btn').forEach((b) =>
        b.classList.toggle('active', b === btn)
      );
      loadPopupResumeList();
    });
  });

  // Live sync if user logs in/out from Options Dashboard
  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName === 'local' && (changes[STORAGE_KEYS.AUTH_SESSIONS] || changes[STORAGE_KEYS.SETTINGS])) {
      loadState().catch(() => {});
    }
  });
}

populateStaticSelects();
wireEvents();
loadState().catch((err) => setPageStatus(err.message, true));
