/**
 * NovelLens AI — Content Script Orchestrator.
 * Connects Extractor, Renderer, Floating Toolbar, Popup, and Background Service Worker.
 */
(() => {
  if (window.__NOVELLENS_CONTENT_LOADED__) return;
  window.__NOVELLENS_CONTENT_LOADED__ = true;

  const { Extractor, Renderer, Toolbar } = window.NovelLens;

  const ACTIONS = {
    GET_STATE_FOR_URL: 'GET_STATE_FOR_URL',
    TRANSLATE_BATCH: 'TRANSLATE_BATCH',
    SAVE_SETTINGS: 'SAVE_SETTINGS',
    CONTENT_PING: 'CONTENT_PING',
    CONTENT_GET_STATUS: 'CONTENT_GET_STATUS',
    CONTENT_START_TRANSLATE: 'CONTENT_START_TRANSLATE',
    CONTENT_STOP_TRANSLATE: 'CONTENT_STOP_TRANSLATE',
    CONTENT_SET_DISPLAY_MODE: 'CONTENT_SET_DISPLAY_MODE',
    CONTENT_RESTORE_ORIGINAL: 'CONTENT_RESTORE_ORIGINAL',
    CONTENT_START_PICKER: 'CONTENT_START_PICKER',
    CONTENT_UPDATE_TOOLBAR: 'CONTENT_UPDATE_TOOLBAR',
    CONTENT_TRANSLATE_SELECTION: 'CONTENT_TRANSLATE_SELECTION'
  };

  let customContainer = null;
  let translating = false;
  let abortFlag = false;
  let lastProgress = { done: 0, total: 0 };
  let lastError = '';
  let cachedState = null;

  function sendBackgroundMessage(action, payload = {}) {
    return new Promise((resolve, reject) => {
      chrome.runtime.sendMessage({ action, payload }, (response) => {
        if (chrome.runtime.lastError) {
          reject(new Error(chrome.runtime.lastError.message));
          return;
        }
        if (!response || !response.ok) {
          reject(new Error(response?.error || 'Không nhận được phản hồi từ tiện ích.'));
          return;
        }
        resolve(response.data);
      });
    });
  }

  function chunkItems(items, maxChars = 1600, maxCount = 14) {
    const batches = [];
    let current = [];
    let chars = 0;

    for (const item of items) {
      const len = item.text.length;
      if (current.length > 0 && (chars + len > maxChars || current.length >= maxCount)) {
        batches.push(current);
        current = [];
        chars = 0;
      }
      current.push(item);
      chars += len;
    }
    if (current.length > 0) batches.push(current);
    return batches;
  }

  async function refreshStateAndToolbar() {
    try {
      cachedState = await sendBackgroundMessage(ACTIONS.GET_STATE_FOR_URL, {
        url: window.location.href
      });
      const { settings, activeNovel } = cachedState;
      const show = settings.showFloatingToolbar !== false;
      Toolbar.setVisible(show);
      if (show) {
        const stats = Renderer.getStats();
        Toolbar.update({
          novelTitle: activeNovel
            ? activeNovel.vietnameseTitle || activeNovel.canonicalTitle
            : '',
          displayMode: settings.displayMode || 'replace',
          status: translating
            ? 'translating'
            : stats.isShowingTranslation
              ? 'translated'
              : 'idle'
        });
      }
    } catch (err) {
      console.warn('[NovelLens] Failed to fetch state:', err);
    }
  }

  async function startTranslation({ forceFresh = false, overrideMode = null } = {}) {
    if (translating) return;

    const state = await sendBackgroundMessage(ACTIONS.GET_STATE_FOR_URL, {
      url: window.location.href
    });
    cachedState = state;
    const { settings, activeNovel } = state;
    const mode = overrideMode || settings.displayMode || 'replace';

    // Instant re-apply if already translated in memory and not forcing fresh
    const stats = Renderer.getStats();
    if (!forceFresh && stats.translatedCount > 0 && !stats.isShowingTranslation) {
      Renderer.reapplyCachedTranslations(mode);
      Toolbar.update({
        status: 'translated',
        displayMode: mode,
        progressText: `Đã khôi phục ${stats.translatedCount} đoạn đã dịch`,
        errorText: ''
      });
      return;
    }

    if (!settings.apiKey || !settings.apiKey.trim()) {
      const msg = 'Chưa có Gemini API Key. Hãy mở biểu tượng NovelLens → Cài đặt để nhập API Key.';
      lastError = msg;
      Toolbar.update({ status: 'error', errorText: msg, expand: true });
      return;
    }

    if (forceFresh) {
      Renderer.restoreOriginal({ clearMemory: true });
    }

    const { items } = Extractor.extractParagraphNodes(customContainer);
    if (items.length === 0) {
      const msg = 'Không tự tìm thấy nội dung chương truyện. Hãy bấm "Chọn vùng" để chọn trực tiếp!';
      lastError = msg;
      Toolbar.update({ status: 'error', errorText: msg, expand: true });
      return;
    }

    translating = true;
    abortFlag = false;
    lastError = '';
    lastProgress = { done: 0, total: items.length };

    const batches = chunkItems(items, settings.batchCharLimit || 1600, 14);
    const rollingContext = [];

    Toolbar.update({
      status: 'translating',
      displayMode: mode,
      novelTitle: activeNovel
        ? activeNovel.vietnameseTitle || activeNovel.canonicalTitle
        : '',
      progressText: `Đang dịch 0/${items.length} đoạn...`,
      errorText: ''
    });

    try {
      for (let i = 0; i < batches.length; i++) {
        if (abortFlag) break;

        const batch = batches[i];
        const batchElements = batch.map((b) => b.element);
        Renderer.setBatchLoading(batchElements, true);

        const response = await sendBackgroundMessage(ACTIONS.TRANSLATE_BATCH, {
          pageUrl: window.location.href,
          paragraphs: batch.map((b) => ({ id: b.id, text: b.text })),
          previousContext: rollingContext.slice(-3),
          bypassCache: forceFresh
        });

        Renderer.setBatchLoading(batchElements, false);

        if (abortFlag) break;

        const map = response.translations || {};
        for (const item of batch) {
          const translated = map[item.id];
          if (translated) {
            Renderer.renderTranslation(item.element, translated, mode);
            rollingContext.push({ original: item.text, translated });
          }
          lastProgress.done++;
        }

        const pct = Math.round((lastProgress.done / lastProgress.total) * 100);
        Toolbar.update({
          status: 'translating',
          progressText: `Đang dịch ${lastProgress.done}/${lastProgress.total} đoạn (${pct}%)...`
        });
      }

      translating = false;
      if (abortFlag) {
        Toolbar.update({
          status: Renderer.getStats().translatedCount > 0 ? 'translated' : 'idle',
          progressText: `Đã dừng tại ${lastProgress.done}/${lastProgress.total} đoạn.`
        });
      } else {
        Toolbar.update({
          status: 'translated',
          progressText: `Hoàn tất ${lastProgress.done}/${lastProgress.total} đoạn (nhấp đúp đoạn để xem câu gốc).`,
          errorText: ''
        });
      }
    } catch (err) {
      translating = false;
      // Clear loading markers on any remaining paragraphs
      document.querySelectorAll('.nl-translating').forEach((el) => el.classList.remove('nl-translating'));
      lastError = err.message || 'Lỗi trong quá trình dịch.';
      Toolbar.update({
        status: 'error',
        errorText: lastError,
        expand: true
      });
    }
  }

  function stopTranslation() {
    abortFlag = true;
    translating = false;
    document.querySelectorAll('.nl-translating').forEach((el) => el.classList.remove('nl-translating'));
    Toolbar.update({
      status: Renderer.getStats().translatedCount > 0 ? 'translated' : 'idle',
      progressText: 'Đã dừng dịch.'
    });
  }

  async function changeDisplayMode(mode) {
    const cleanMode = mode === 'bilingual' ? 'bilingual' : 'replace';
    Renderer.setDisplayMode(cleanMode);
    Toolbar.update({ displayMode: cleanMode });
    try {
      await sendBackgroundMessage(ACTIONS.SAVE_SETTINGS, { displayMode: cleanMode });
    } catch {
      // ignore storage error
    }
  }

  function restoreOriginal() {
    stopTranslation();
    Renderer.restoreOriginal({ clearMemory: false });
    Toolbar.update({
      status: 'idle',
      progressText: 'Đang hiển thị bản gốc.',
      errorText: ''
    });
  }

  function startRegionPicker() {
    Extractor.startElementPicker(
      (chosenEl) => {
        customContainer = chosenEl;
        Renderer.restoreOriginal({ clearMemory: true });
        Toolbar.update({
          status: 'idle',
          progressText: 'Đã chọn vùng truyện! Đang bắt đầu dịch...',
          errorText: '',
          expand: true
        });
        startTranslation({ forceFresh: false });
      },
      () => {
        Toolbar.update({ progressText: 'Đã hủy chọn vùng.' });
      }
    );
  }

  async function translateSelectionText(text) {
    if (!text || !text.trim()) return;
    Toolbar.showSelectionResult('NovelLens AI — Đang dịch đoạn đã chọn...', 'Đang gọi Gemini với ngữ cảnh truyện...');
    try {
      const res = await sendBackgroundMessage(ACTIONS.TRANSLATE_BATCH, {
        pageUrl: window.location.href,
        paragraphs: [{ id: 'sel_0', text: text.trim() }]
      });
      const translated = res?.translations?.sel_0 || '(Không nhận được bản dịch)';
      const title = res?.usedNovelTitle
        ? `NovelLens AI (${res.usedNovelTitle})`
        : 'NovelLens AI — Bản dịch';
      Toolbar.showSelectionResult(title, translated);
    } catch (err) {
      Toolbar.showSelectionResult('NovelLens AI — Lỗi', err.message || 'Không thể dịch đoạn văn.');
    }
  }

  // Initialize floating toolbar
  Toolbar.init({
    onTranslate: (opts) => startTranslation(opts),
    onStop: () => stopTranslation(),
    onRestore: () => restoreOriginal(),
    onChangeMode: (mode) => changeDisplayMode(mode),
    onPickRegion: () => startRegionPicker()
  });
  refreshStateAndToolbar();

  // Listen to messages from Popup / Service Worker
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    const { action } = message || {};

    switch (action) {
      case ACTIONS.CONTENT_PING:
        sendResponse({ ok: true, loaded: true });
        return false;

      case ACTIONS.CONTENT_GET_STATUS: {
        const stats = Renderer.getStats();
        sendResponse({
          ok: true,
          data: {
            translating,
            ...stats,
            progress: lastProgress,
            lastError,
            guessedTitle: Extractor.guessPageNovelTitle(),
            pageUrl: window.location.href
          }
        });
        return false;
      }

      case ACTIONS.CONTENT_START_TRANSLATE: {
        if (message.toggle && (translating || Renderer.getStats().isShowingTranslation)) {
          restoreOriginal();
          sendResponse({ ok: true, action: 'restored' });
          return false;
        }
        startTranslation({
          forceFresh: Boolean(message.forceFresh),
          overrideMode: message.displayMode || null
        });
        sendResponse({ ok: true, action: 'started' });
        return false;
      }

      case ACTIONS.CONTENT_STOP_TRANSLATE:
        stopTranslation();
        sendResponse({ ok: true });
        return false;

      case ACTIONS.CONTENT_SET_DISPLAY_MODE:
        changeDisplayMode(message.displayMode);
        sendResponse({ ok: true });
        return false;

      case ACTIONS.CONTENT_RESTORE_ORIGINAL:
        restoreOriginal();
        sendResponse({ ok: true });
        return false;

      case ACTIONS.CONTENT_START_PICKER:
        startRegionPicker();
        sendResponse({ ok: true });
        return false;

      case ACTIONS.CONTENT_UPDATE_TOOLBAR:
        refreshStateAndToolbar();
        sendResponse({ ok: true });
        return false;

      case ACTIONS.CONTENT_TRANSLATE_SELECTION:
        translateSelectionText(message.text);
        sendResponse({ ok: true });
        return false;

      default:
        return false;
    }
  });
})();
