/**
 * NovelLens AI — Content Script Orchestrator.
 * Connects Extractor, Renderer, Floating Toolbar, Popup, and Background Service Worker.
 */
(() => {
  if (window.__NOVELLENS_CONTENT_LOADED__) return;
  window.__NOVELLENS_CONTENT_LOADED__ = true;

  const { Extractor, Renderer, Toolbar, MangaExtractor, MangaRenderer, ReadingTracker } = window.NovelLens;

  const ACTIONS = {
    GET_STATE_FOR_URL: 'GET_STATE_FOR_URL',
    TRANSLATE_BATCH: 'TRANSLATE_BATCH',
    SAVE_SETTINGS: 'SAVE_SETTINGS',
    SAVE_NOVEL: 'SAVE_NOVEL',
    OPEN_GEMINI_ULTRA: 'OPEN_GEMINI_ULTRA',
    PULL_GEMINI_ULTRA_TRANSLATION: 'PULL_GEMINI_ULTRA_TRANSLATION',
    FETCH_IMAGE_DATA_URL: 'FETCH_IMAGE_DATA_URL',
    TRANSLATE_MANGA_BATCH_ULTRA: 'TRANSLATE_MANGA_BATCH_ULTRA',
    START_MANGA_CHAPTER_JOB: 'START_MANGA_CHAPTER_JOB',
    STOP_MANGA_CHAPTER_JOB: 'STOP_MANGA_CHAPTER_JOB',
    GET_MANGA_CHAPTER_CACHE: 'GET_MANGA_CHAPTER_CACHE',
    SAVE_MANGA_CHAPTER_CACHE: 'SAVE_MANGA_CHAPTER_CACHE',
    DB_LOOKUP_CHAPTER: 'DB_LOOKUP_CHAPTER',
    DB_SAVE_CHAPTER: 'DB_SAVE_CHAPTER',
    HISTORY_UPSERT: 'HISTORY_UPSERT',
    HISTORY_LOOKUP_CURRENT: 'HISTORY_LOOKUP_CURRENT',
    TTS_LOCK_CLAIM: 'TTS_LOCK_CLAIM',
    TTS_LOCK_RELEASE: 'TTS_LOCK_RELEASE',
    OPEN_OPTIONS_SECTION: 'OPEN_OPTIONS_SECTION',
    CONTENT_PING: 'CONTENT_PING',
    CONTENT_GET_STATUS: 'CONTENT_GET_STATUS',
    CONTENT_START_TRANSLATE: 'CONTENT_START_TRANSLATE',
    CONTENT_STOP_TRANSLATE: 'CONTENT_STOP_TRANSLATE',
    CONTENT_SET_DISPLAY_MODE: 'CONTENT_SET_DISPLAY_MODE',
    CONTENT_RESTORE_ORIGINAL: 'CONTENT_RESTORE_ORIGINAL',
    CONTENT_START_PICKER: 'CONTENT_START_PICKER',
    CONTENT_UPDATE_TOOLBAR: 'CONTENT_UPDATE_TOOLBAR',
    CONTENT_TRANSLATE_SELECTION: 'CONTENT_TRANSLATE_SELECTION',
    CONTENT_EXTRACT_FOR_GEMINI_ULTRA: 'CONTENT_EXTRACT_FOR_GEMINI_ULTRA',
    CONTENT_APPLY_ULTRA_TRANSLATION: 'CONTENT_APPLY_ULTRA_TRANSLATION',
    CONTENT_START_MANGA_TRANSLATE: 'CONTENT_START_MANGA_TRANSLATE',
    CONTENT_STOP_MANGA_TRANSLATE: 'CONTENT_STOP_MANGA_TRANSLATE',
    CONTENT_TOGGLE_MANGA_OVERLAY: 'CONTENT_TOGGLE_MANGA_OVERLAY',
    CONTENT_CLEAR_MANGA_OVERLAY: 'CONTENT_CLEAR_MANGA_OVERLAY',
    CONTENT_APPLY_MANGA_BATCH: 'CONTENT_APPLY_MANGA_BATCH',
    CONTENT_TRANSLATE_SINGLE_IMAGE: 'CONTENT_TRANSLATE_SINGLE_IMAGE',
    CONTENT_EXPORT_MANGA_CHAPTER: 'CONTENT_EXPORT_MANGA_CHAPTER',
    CONTENT_RESUME_POSITION: 'CONTENT_RESUME_POSITION'
  };

  let customContainer = null;
  let translating = false;
  let abortFlag = false;
  let mangaTranslating = false;
  let mangaAbortFlag = false;
  let mangaProgress = { done: 0, total: 0 };
  let lastProgress = { done: 0, total: 0 };
  let lastError = '';
  let cachedState = null;
  let lastTranslationSource = ''; // '' | 'db' | 'cache' | 'ai'
  let lastUltraWasPartial = false;
  let ultraStreamingActive = false;
  let challengeWatchTimer = null;
  let wasTtsPlaying = false;

  async function claimTtsLockForCurrentTab() {
    try {
      await sendBackgroundMessage(ACTIONS.TTS_LOCK_CLAIM, {
        title: document.title || '',
        url: window.location.href
      });
      return true;
    } catch (err) {
      Toolbar.update({
        status: 'error',
        errorText:
          err?.message || '🔇 Giọng đọc đang phát ở tab khác. Hãy dừng ở tab kia trước khi bật đọc ở tab này!',
        expand: true
      });
      return false;
    }
  }

  function releaseTtsLockForCurrentTab() {
    sendBackgroundMessage(ACTIONS.TTS_LOCK_RELEASE, {}).catch(() => {});
  }
  let ttsPickActive = false;
  let ttsPickHoveredEl = null;
  let ttsPickCleanup = null;

  function stopTtsPickMode() {
    if (!ttsPickActive) return;
    ttsPickActive = false;
    if (ttsPickHoveredEl) {
      ttsPickHoveredEl.style.outline = '';
      ttsPickHoveredEl.style.outlineOffset = '';
      ttsPickHoveredEl.style.cursor = '';
      ttsPickHoveredEl = null;
    }
    if (typeof ttsPickCleanup === 'function') {
      ttsPickCleanup();
      ttsPickCleanup = null;
    }
    Toolbar.update({ ttsPicking: false });
  }

  function extractTextHintAtPoint(clientX, clientY, fallbackEl) {
    try {
      const sel = window.getSelection?.()?.toString?.().trim();
      if (sel && sel.length >= 6) return sel.slice(0, 90);
    } catch {
      // ignore
    }
    try {
      let node = null;
      let offset = 0;
      if (typeof document.caretPositionFromPoint === 'function') {
        const pos = document.caretPositionFromPoint(clientX, clientY);
        node = pos?.offsetNode || null;
        offset = pos?.offset || 0;
      } else if (typeof document.caretRangeFromPoint === 'function') {
        const range = document.caretRangeFromPoint(clientX, clientY);
        node = range?.startContainer || null;
        offset = range?.startOffset || 0;
      }
      if (node && node.nodeType === Node.TEXT_NODE && node.nodeValue) {
        const val = node.nodeValue;
        // Back up to start of current sentence/line so we match the full clicked sentence cleanly
        let start = Math.max(0, offset - 1);
        while (start > 0 && !/[.!?\n。！？]/.test(val[start - 1]) && offset - start < 40) {
          start--;
        }
        const snippet = val.slice(start, start + 110).replace(/\s+/g, ' ').trim();
        if (snippet.length >= 6) return snippet;
      }
    } catch {
      // ignore
    }
    return String(fallbackEl?.innerText || fallbackEl?.textContent || '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 90);
  }

  function toggleTtsPickMode() {
    if (ttsPickActive) {
      stopTtsPickMode();
      Toolbar.update({ progressText: '' });
      return;
    }
    ttsPickActive = true;
    Toolbar.update({
      ttsPicking: true,
      progressText: '🎯 Bấm vào đoạn hoặc câu bất kỳ trên trang để bắt đầu đọc (Esc để hủy)...',
      errorText: ''
    });

    const isToolbarEvent = (e) => {
      const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
      return path.some((n) => n?.id === 'novellens-toolbar-host' || n?.id === 'novellens-floating-host');
    };

    const onMove = (e) => {
      if (!ttsPickActive || isToolbarEvent(e)) return;
      const el = e.target instanceof Element ? e.target : null;
      if (!el || el === ttsPickHoveredEl) return;
      if (ttsPickHoveredEl) {
        ttsPickHoveredEl.style.outline = '';
        ttsPickHoveredEl.style.outlineOffset = '';
        ttsPickHoveredEl.style.cursor = '';
      }
      ttsPickHoveredEl = el;
      ttsPickHoveredEl.style.outline = '2px dashed #f59e0b';
      ttsPickHoveredEl.style.outlineOffset = '2px';
      ttsPickHoveredEl.style.cursor = 'pointer';
    };

    const onClick = async (e) => {
      if (!ttsPickActive) return;
      if (isToolbarEvent(e)) return;
      e.preventDefault();
      e.stopPropagation();
      const clickedEl = e.target instanceof Element ? e.target : null;
      const textHint = extractTextHintAtPoint(e.clientX, e.clientY, clickedEl);
      stopTtsPickMode();

      const player = window.NovelLensTtsPlayer;
      if (!player) return;
      if (!(await claimTtsLockForCurrentTab())) return;
      const isInfiniteMode = Boolean(!customContainer && cachedState?.settings?.autoTranslateInfiniteScroll);
      let targetItems = [];
      if (isInfiniteMode) {
        const vpItems = getReadableChapterItemsForTts();
        const clickedInVp =
          clickedEl &&
          vpItems.some(
            (it) => it?.element && (it.element === clickedEl || it.element.contains?.(clickedEl) || clickedEl.contains?.(it.element))
          );
        if (clickedInVp) {
          targetItems = vpItems;
        }
      }
      if (targetItems.length === 0) {
        const extracted = Extractor.extractParagraphNodes(customContainer);
        targetItems = extracted.items || [];
      }
      if (detectSecurityChallengeOnPage(targetItems)) {
        handleSecurityChallengeDetected();
        return;
      }
      if (targetItems.length === 0) {
        Toolbar.update({ status: 'error', errorText: 'Không tìm thấy nội dung chương để đọc. Hãy bấm "Chọn vùng"!' });
        return;
      }
      const currentVoice = player.getState().voice || '';
      const preferLongChunks = Boolean(
        currentVoice.startsWith('vieneu:') ||
          currentVoice === 'custom' ||
          cachedState?.settings?.customTtsUrl ||
          cachedState?.settings?.apiKey
      );
      const chapterUrl = buildChapterScopedUrlForItems(targetItems);
      const res = player.startFromTarget(
        targetItems,
        { element: clickedEl, textHint },
        { preferLongChunks, chapterUrl }
      );
      if (res?.matched) {
        recordTtsReadItems(targetItems);
        Toolbar.update({
          progressText: `🎯 Bắt đầu đọc từ đoạn ${res.index + 1}/${res.total}`,
          errorText: ''
        });
      } else {
        Toolbar.update({
          status: 'error',
          errorText: 'Đoạn bạn chọn nằm ngoài nội dung chương. Hãy bấm trực tiếp vào một câu trong truyện!'
        });
      }
    };

    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        stopTtsPickMode();
        Toolbar.update({ progressText: '' });
      }
    };

    document.addEventListener('mousemove', onMove, true);
    document.addEventListener('click', onClick, true);
    document.addEventListener('keydown', onKeyDown, true);
    ttsPickCleanup = () => {
      document.removeEventListener('mousemove', onMove, true);
      document.removeEventListener('click', onClick, true);
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }

  const SECURITY_CHALLENGE_MESSAGE =
    '🛡️ Trang web đang yêu cầu xác minh bảo mật (không phải bot). Hãy hoàn tất xác minh trên trang — tiện ích sẽ tự tiếp tục khi nội dung chương xuất hiện!';

  const SECURITY_CHALLENGE_SELECTORS =
    'iframe[src*="challenges.cloudflare.com"], iframe[src*="recaptcha"], iframe[src*="hcaptcha"], .cf-turnstile, #challenge-running, #challenge-form, #cf-challenge-running';

  const SECURITY_CHALLENGE_PATTERNS = [
    /thực hiện xác minh bảo mật/i,
    /xác minh bạn không phải là bot/i,
    /xác minh bạn là con người/i,
    /dịch vụ bảo mật để chống bot/i,
    /kiểm tra bảo mật trình duyệt/i,
    /đang kiểm tra trình duyệt của bạn/i,
    /verify you are human/i,
    /verifying you are human/i,
    /performing security verification/i,
    /checking your browser before accessing/i,
    /checking if the site connection is secure/i,
    /this website uses a security service to protect/i,
    /enable javascript and cookies to continue/i,
    /ddos protection by cloudflare/i,
    /attention required!\s*\|\s*cloudflare/i,
    /please complete the security check/i,
    /complete the captcha/i,
    /i(?:'m| am) not a robot/i,
    /ray id:\s*[a-f0-9]{10,}/i
  ];

  const SECURITY_CHALLENGE_TITLE_RE =
    /^\s*(just a moment|attention required|verify you are human|security check|ddos-guard|checking your browser|xác minh bảo mật|vui lòng chờ)\b/i;

  function detectSecurityChallengeOnPage(items = [], { hasEnoughMedia = false } = {}) {
    if (hasEnoughMedia) return false;
    const extractedText = Array.isArray(items)
      ? items.map((it) => (it && it.text ? it.text : '')).join('\n').trim()
      : '';
    if (extractedText.length >= 1200) return false;

    try {
      if (document.querySelector(SECURITY_CHALLENGE_SELECTORS)) {
        return true;
      }
    } catch {
      // ignore selector errors
    }

    const title = String(document.title || '').trim();
    if (title && SECURITY_CHALLENGE_TITLE_RE.test(title)) {
      return true;
    }

    const sampleText =
      extractedText.length >= 40
        ? extractedText
        : String(document.body?.innerText || '').slice(0, 1500);
    const normalized = sampleText.replace(/\s+/g, ' ').trim();
    if (!normalized || normalized.length >= 1500) return false;
    return SECURITY_CHALLENGE_PATTERNS.some((re) => re.test(normalized));
  }

  function stopChallengeWatch() {
    if (challengeWatchTimer) {
      clearInterval(challengeWatchTimer);
      challengeWatchTimer = null;
    }
  }

  function watchForChallengeCleared(targetUrl) {
    stopChallengeWatch();
    let ticks = 0;
    challengeWatchTimer = setInterval(() => {
      ticks += 1;
      if (window.location.href !== targetUrl || ticks > 80) {
        stopChallengeWatch();
        return;
      }
      const isManga = cachedState?.settings?.readerType === 'manga';
      if (isManga) {
        const imgs = MangaExtractor ? MangaExtractor.extractChapterImages() : [];
        if (imgs.length > 0 && !detectSecurityChallengeOnPage([], { hasEnoughMedia: true })) {
          stopChallengeWatch();
          lastError = '';
          Toolbar.update({
            status: 'idle',
            errorText: '',
            progressText: '✅ Đã hoàn tất xác minh — đang tự động xử lý chương...'
          });
          scheduleAutoTranslateIfEnabled(0);
        }
        return;
      }

      const { items } = Extractor.extractParagraphNodes(customContainer);
      const totalChars = items.reduce((sum, it) => sum + (it.text ? it.text.length : 0), 0);
      if (!detectSecurityChallengeOnPage(items) && items.length > 0 && totalChars >= 180) {
        stopChallengeWatch();
        lastError = '';
        Toolbar.update({
          status: 'idle',
          errorText: '',
          progressText: '✅ Đã hoàn tất xác minh — đang tự động xử lý chương...'
        });
        scheduleAutoTranslateIfEnabled(0);
      }
    }, 1500);
  }

  function handleSecurityChallengeDetected(targetUrl = window.location.href) {
    lastError = SECURITY_CHALLENGE_MESSAGE;
    Toolbar.update({
      status: 'error',
      errorText: SECURITY_CHALLENGE_MESSAGE,
      expand: true
    });
    watchForChallengeCleared(targetUrl);
  }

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

  function chunkItems(items, maxChars = 3200, maxCount = 30) {
    const batches = [];
    let current = [];
    let chars = 0;

    for (const item of items) {
      // Keep the very first batch smaller (~1200 chars / 12 items) for instant above-the-fold feedback
      const isFirst = batches.length === 0;
      const limitChars = isFirst ? Math.min(1200, maxChars) : maxChars;
      const limitCount = isFirst ? Math.min(12, maxCount) : maxCount;

      const len = item.text.length;
      if (current.length > 0 && (chars + len > limitChars || current.length >= limitCount)) {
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

  let lastResumeCheckedUrl = '';

  function syncReadingTrackerWithState(state) {
    if (!ReadingTracker) return;
    const settings = state?.settings || {};
    const isMember = Boolean(state?.auth?.loggedIn);
    const isManga = settings.readerType === 'manga';
    const isActive =
      isMember &&
      settings.extensionEnabled !== false &&
      settings.dbSyncEnabled !== false &&
      settings.autoTrackReadHistory !== false &&
      (isManga ? !settings.mangaPaused : !settings.webNovelPaused) &&
      isChapterLikeUrl(window.location.href);

    ReadingTracker.configure({
      enabled: isActive,
      readerType: isManga ? 'manga' : 'novel',
      customContainer,
      onSync: ({ lastPageIndex, isCompleted }) => {
        sendBackgroundMessage(ACTIONS.HISTORY_UPSERT, {
          pageUrl: window.location.href,
          pageTitle: document.title || '',
          domHints: getPageHintsSafe(),
          readerType: isManga ? 'manga' : 'novel',
          lastPageIndex,
          isCompleted
        }).catch(() => {});
      }
    });
  }

  async function probeQuickResumeForCurrentChapter(state) {
    const isMember = Boolean(state?.auth?.loggedIn);
    const settings = state?.settings || {};
    if (!isMember || settings.dbSyncEnabled === false || !isChapterLikeUrl(window.location.href)) {
      Toolbar.update({ resumeInfo: null });
      return;
    }
    if (window.location.href === lastResumeCheckedUrl) return;
    lastResumeCheckedUrl = window.location.href;

    const readerType = settings.readerType === 'manga' ? 'manga' : 'novel';
    try {
      const res = await sendBackgroundMessage(ACTIONS.HISTORY_LOOKUP_CURRENT, {
        pageUrl: window.location.href,
        pageTitle: document.title || '',
        domHints: getPageHintsSafe(),
        readerType
      });
      const rec = res?.found ? res.record : null;
      if (rec && !rec.is_completed && Number(rec.last_page_index) > 0) {
        Toolbar.update({
          resumeInfo: {
            lastPageIndex: Number(rec.last_page_index),
            storyType: rec.story_type || readerType
          }
        });
      } else {
        Toolbar.update({ resumeInfo: null });
      }
    } catch {
      Toolbar.update({ resumeInfo: null });
    }
  }

  async function refreshStateAndToolbar() {
    try {
      cachedState = await sendBackgroundMessage(ACTIONS.GET_STATE_FOR_URL, {
        url: window.location.href
      });
      const { settings, activeNovel } = cachedState;
      const isManga = settings.readerType === 'manga';
      const isActive =
        settings.extensionEnabled !== false &&
        (isManga ? !settings.mangaPaused : !settings.webNovelPaused);
      const show =
        isActive &&
        (isManga ? settings.mangaShowFloatingToolbar !== false : settings.showFloatingToolbar !== false);
      Toolbar.setVisible(show);
      if (show) {
        const stats = Renderer.getStats();
        const hasCustomTts = Boolean(settings.customTtsUrl && settings.customTtsUrl.trim());
        const player = window.NovelLensTtsPlayer;
        const bgm = window.NovelLensTtsBgm;
        if (player && settings.ttsVoiceVolume !== undefined) {
          player.setVoiceVolume(settings.ttsVoiceVolume);
        }
        if (player && settings.ttsRoleMode) {
          player.setRoleMode?.(settings.ttsRoleMode);
        }
        if (player && settings.ttsDialogueVoice) {
          player.setDialogueVoice?.(settings.ttsDialogueVoice);
        }
        const scope = cachedState?.auth?.loggedIn && cachedState?.auth?.user?.id
          ? `user_${cachedState.auth.user.id}`
          : 'guest';
        player?.setAccountScope?.(scope);
        bgm?.configure({
          theme: settings.ttsBgmTheme || 'off',
          volume: settings.ttsBgmVolume ?? 18,
          customUrl: settings.ttsCustomBgmUrl || ''
        });
        if (!hasCustomTts && player && player.getState().voice === 'custom') {
          player.setVoice('vieneu:Ngọc Huyền');
        }
        player?.setMediaMetadata?.({
          title: document.title || 'NovelLens AI',
          artist: activeNovel ? activeNovel.vietnameseTitle || activeNovel.canonicalTitle : 'NovelLens AI'
        });
        Toolbar.update({
          novelTitle: activeNovel
            ? activeNovel.vietnameseTitle || activeNovel.canonicalTitle
            : '',
          displayMode: settings.displayMode || 'replace',
          autoPullBack: settings.geminiAutoPullBack !== false,
          ttsAutoNextChapter: Boolean(settings.ttsAutoNextChapter),
          customTts: {
            enabled: hasCustomTts,
            voice: settings.customTtsVoice || ''
          },
          bgm: bgm ? bgm.getState() : { theme: settings.ttsBgmTheme || 'off', volume: settings.ttsBgmVolume ?? 18, customUrl: settings.ttsCustomBgmUrl || '' },
          tts: player ? player.getState() : undefined,
          status: translating
            ? 'translating'
            : stats.isShowingTranslation
              ? 'translated'
              : 'idle',
          ...(cachedState?.auth?.loggedIn ? {} : { resumeInfo: null })
        });
      }
      syncReadingTrackerWithState(cachedState);
      if (show && cachedState?.auth?.loggedIn) {
        probeQuickResumeForCurrentChapter(cachedState);
      }
    } catch (err) {
      console.warn('[NovelLens] Failed to fetch state:', err);
    }
  }

  function getPageHintsSafe() {
    if (Extractor && typeof Extractor.extractPageHints === 'function') {
      try {
        return Extractor.extractPageHints();
      } catch {
        // fallback below
      }
    }
    return { pageTitle: (document.title || '').trim() };
  }

  /**
   * Queries local MySQL DB by (story_name + chapter + website + story_type='novel').
   * If found -> immediately overlays saved translation onto the DOM (0 AI calls!).
   */
  async function tryApplyNovelFromDb(items, mode, { forceFresh = false, onlyUntranslated = false } = {}) {
    if (!cachedState?.auth?.loggedIn) {
      return { hit: false };
    }
    if (forceFresh || onlyUntranslated || !Array.isArray(items) || items.length === 0) {
      return { hit: false };
    }
    try {
      const res = await sendBackgroundMessage(ACTIONS.DB_LOOKUP_CHAPTER, {
        pageUrl: window.location.href,
        pageTitle: document.title || '',
        readerType: 'novel',
        domHints: getPageHintsSafe(),
        paragraphs: items.map((it, idx) => ({ index: idx, text: it.text }))
      });

      if (!res?.found || !res.translationsByIndex) {
        return { hit: false };
      }

      let applied = 0;
      for (let i = 0; i < items.length; i++) {
        const translated = res.translationsByIndex[i];
        if (translated) {
          Renderer.renderTranslation(items[i].element, translated, mode);
          applied++;
        }
      }

      if (applied === 0) return { hit: false };

      lastTranslationSource = 'db';
      lastProgress = { done: applied, total: items.length };
      Toolbar.update({
        status: 'translated',
        displayMode: mode,
        progressText: `⚡ Đắp trực tiếp ${applied}/${items.length} đoạn từ MySQL DB (0 gọi AI)!`,
        errorText: ''
      });
      return { hit: true, applied, total: items.length, meta: res.meta };
    } catch {
      return { hit: false };
    }
  }

  const INFINITE_CHAPTER_BOX_SELECTOR =
    'article, section, .chapter-content, .chapter-body, .chapter-container, .cha-content, .cha-words, .reading-content, .read-content, .chr-c, [data-cid], [data-chapter-id], [class*="chapter"], [id*="chapter"]';

  const CHAPTER_HEADING_LINE_RE =
    /^\s*(chapter|chương|chap|episode|ep\.?|hồi|第\s*\d+\s*[章话話回])\s*\d*/i;

  function isChapterHeadingItem(item) {
    if (!item) return false;
    const tag = item.element?.tagName || '';
    const txt = String(item.text || item.element?.innerText || '').replace(/\s+/g, ' ').trim();
    if (!txt || txt.length > 140) return false;
    if (/^H[1-3]$/.test(tag) && CHAPTER_HEADING_LINE_RE.test(txt)) return true;
    return /^\s*(chapter|chương|chap|episode|ep\.?|hồi)\s*\d+\b|^\s*第\s*\d+\s*[章话話回]/i.test(txt);
  }

  /**
   * Saves completed novel chapter paragraphs to local MySQL DB (non-blocking).
   */
  function saveNovelChapterToDb(items, translatedByIndex = {}, state = null) {
    if (!Array.isArray(items) || items.length === 0) return;
    const authLoggedIn = state?.auth?.loggedIn ?? cachedState?.auth?.loggedIn;
    if (!authLoggedIn) return;
    if (state?.settings?.dbSyncEnabled === false) return;

    const paragraphs = [];
    let totalTranslatedChars = 0;
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      const rec = Renderer.getRecord ? Renderer.getRecord(item.element) : null;
      const translated = translatedByIndex[i] || rec?.translatedText || '';
      const original = rec?.originalText || item.text || '';
      const cleanTrans = translated ? translated.trim() : '';
      if (cleanTrans) {
        totalTranslatedChars += cleanTrans.length;
        paragraphs.push({
          index: i,
          original,
          translated: cleanTrans
        });
      }
    }

    // Never pollute or overwrite a real chapter in DB with a tiny 1-2 sentence UI notice / banner fragment!
    if (paragraphs.length === 0 || totalTranslatedChars < 350) return;

    const hints = getPageHintsSafe() || {};
    // Prefer the chapter heading from the actual translated chapter items (crucial on Infinite Scroll pages
    // where document.title / URL may lag behind or show a different chapter than the container being saved!)
    const itemHeadings = [];
    for (let i = 0; i < Math.min(2, paragraphs.length); i++) {
      const origLine = String(paragraphs[i].original || '').replace(/\s+/g, ' ').trim();
      const transLine = String(paragraphs[i].translated || '').replace(/\s+/g, ' ').trim();
      if (origLine.length <= 160 && /^\s*(chapter|chương|chap|episode|ep\.?|第\s*\d+\s*[章话話回])\s*\d+/i.test(origLine)) {
        itemHeadings.push(origLine);
      } else if (transLine.length <= 160 && /^\s*(chapter|chương|chap|episode|ep\.?|第\s*\d+\s*[章话話回])\s*\d+/i.test(transLine)) {
        itemHeadings.push(transLine);
      }
    }
    const explicitHeading = itemHeadings[0] || '';
    const mergedHints = explicitHeading
      ? {
          ...hints,
          heading: explicitHeading,
          explicitChapterHeading: explicitHeading,
          headings: [...itemHeadings, ...(Array.isArray(hints.headings) ? hints.headings : [])]
        }
      : hints;
    const scopedUrl = buildChapterScopedUrlForItems(items, explicitHeading);

    sendBackgroundMessage(ACTIONS.DB_SAVE_CHAPTER, {
      pageUrl: scopedUrl,
      pageTitle: document.title || '',
      readerType: 'novel',
      domHints: mergedHints,
      paragraphs,
      sourceLang: state?.settings?.sourceLang || 'auto',
      targetLang: state?.settings?.targetLang || 'vi'
    }).catch(() => {});
  }

  function buildChapterScopedUrlForItems(items = [], explicitHeading = '') {
    const baseHref = String(window.location.href || '').split('#')[0];
    if (!cachedState?.settings?.autoTranslateInfiniteScroll) return baseHref;
    // Detect chapter number from explicitHeading or first item's heading/DOM wrapper (data-cid)
    let headingText = String(explicitHeading || '').trim();
    if (!headingText && Array.isArray(items) && items.length > 0) {
      const firstText = String(items[0]?.element?.innerText || items[0]?.text || '')
        .replace(/\s+/g, ' ')
        .trim();
      if (firstText.length <= 160 && /^\s*(chapter|chương|chap|episode|ep\.?|第\s*\d+\s*[章话話回])\s*\d+/i.test(firstText)) {
        headingText = firstText;
      }
    }
    const numMatch =
      headingText.match(/(?:chapter|chap\.?|ch\.?|chương|chuong|episode|ep\.?)\s*#?\s*[-_:]?\s*(\d+(?:[.,]\d+)?)/i) ||
      headingText.match(/第\s*(\d+(?:\.\d+)?)\s*(?:章|話|话|回)/);
    const chapNum = numMatch ? numMatch[1].replace(',', '.') : '';
    const cidEl = Array.isArray(items) && items[0]?.element?.closest?.('[data-cid], [data-chapter-id]');
    const cid = cidEl?.getAttribute?.('data-cid') || cidEl?.getAttribute?.('data-chapter-id') || '';
    if (!chapNum && !cid) return baseHref;
    try {
      const u = new URL(baseHref);
      if (chapNum) u.searchParams.set('nl_ch', chapNum);
      else if (cid) u.searchParams.set('nl_cid', cid);
      return u.toString();
    } catch {
      return baseHref;
    }
  }

  async function startTranslation({ forceFresh = false, overrideMode = null, onlyUntranslated = false, overrideItems = null } = {}) {
    if (translating) return;

    const state = await sendBackgroundMessage(ACTIONS.GET_STATE_FOR_URL, {
      url: window.location.href
    });
    cachedState = state;
    const { settings, activeNovel } = state;
    const mode = overrideMode || settings.displayMode || 'replace';

    // Instant re-apply if already translated in memory and not forcing fresh
    const stats = Renderer.getStats();
    if (!onlyUntranslated && !forceFresh && stats.translatedCount > 0 && !stats.isShowingTranslation) {
      Renderer.reapplyCachedTranslations(mode);
      Toolbar.update({
        status: 'translated',
        displayMode: mode,
        progressText: `Đã khôi phục ${stats.translatedCount} đoạn đã dịch`,
        errorText: ''
      });
      return;
    }

    if (forceFresh) {
      Renderer.restoreOriginal({ clearMemory: true });
    }

    const extracted = Array.isArray(overrideItems)
      ? { items: overrideItems }
      : !customContainer && cachedState?.settings?.autoTranslateInfiniteScroll
        ? { items: pickViewportChapterItems({ onlyUntranslated: Boolean(onlyUntranslated || Renderer.getStats().translatedCount > 0) }) }
        : Extractor.extractParagraphNodes(customContainer);
    const items = onlyUntranslated
      ? extracted.items.filter((it) => !Renderer.isElementTranslated(it.element))
      : extracted.items;
    if (!onlyUntranslated && detectSecurityChallengeOnPage(items)) {
      handleSecurityChallengeDetected();
      return;
    }
    if (items.length === 0) {
      if (onlyUntranslated) return;
      const msg = 'Không tự tìm thấy nội dung chương truyện. Hãy bấm "Chọn vùng" để chọn trực tiếp!';
      lastError = msg;
      Toolbar.update({ status: 'error', errorText: msg, expand: true });
      return;
    }

    // Check MySQL DB first (works even without API key when chapter already exists in DB!)
    if (!onlyUntranslated && !forceFresh && settings.dbSyncEnabled !== false) {
      const dbHit = await tryApplyNovelFromDb(items, mode);
      if (dbHit.hit) return;
    }

    if (!settings.apiKey || !settings.apiKey.trim()) {
      const msg = 'Chưa có Gemini API Key. Hãy mở biểu tượng NovelLens → Cài đặt để nhập API Key.';
      lastError = msg;
      Toolbar.update({ status: 'error', errorText: msg, expand: true });
      return;
    }

    translating = true;
    abortFlag = false;
    lastError = '';
    lastTranslationSource = 'ai';
    lastProgress = { done: 0, total: items.length };

    const batches = chunkItems(items, settings.batchCharLimit || 3200, 30);
    const anchorContext = [];
    const itemIndexById = new Map(items.map((it, idx) => [it.id, idx]));
    const translatedByIndex = {};

    Toolbar.update({
      status: 'translating',
      displayMode: mode,
      novelTitle: activeNovel
        ? activeNovel.vietnameseTitle || activeNovel.canonicalTitle
        : '',
      progressText: `Đang dịch 0/${items.length} đoạn...`,
      errorText: ''
    });

    const runSingleBatch = async (batch, contextPairs) => {
      if (abortFlag) return;
      const batchElements = batch.map((b) => b.element);
      Renderer.setBatchLoading(batchElements, true);

      try {
        const response = await sendBackgroundMessage(ACTIONS.TRANSLATE_BATCH, {
          pageUrl: window.location.href,
          paragraphs: batch.map((b) => ({ id: b.id, text: b.text })),
          previousContext: contextPairs,
          bypassCache: forceFresh
        });

        Renderer.setBatchLoading(batchElements, false);
        if (abortFlag) return;

        const map = response.translations || {};
        for (const item of batch) {
          const translated = map[item.id];
          if (translated) {
            Renderer.renderTranslation(item.element, translated, mode);
            const idx = itemIndexById.get(item.id);
            if (typeof idx === 'number') {
              translatedByIndex[idx] = translated;
            }
            if (anchorContext.length < 3) {
              anchorContext.push({ original: item.text, translated });
            }
          }
          lastProgress.done++;
        }

        const pct = Math.round((lastProgress.done / lastProgress.total) * 100);
        Toolbar.update({
          status: 'translating',
          progressText: `Đang dịch ${lastProgress.done}/${lastProgress.total} đoạn (${pct}%)...`
        });
      } catch (err) {
        Renderer.setBatchLoading(batchElements, false);
        throw err;
      }
    };

    try {
      // 1. Fast-track first visible batch so reader starts reading within ~1-2 seconds
      if (batches.length > 0 && !abortFlag) {
        await runSingleBatch(batches[0], []);
      }

      // 2. Translate remaining batches in parallel (concurrency = 3) for 3x speedup
      const remaining = batches.slice(1);
      if (remaining.length > 0 && !abortFlag) {
        let nextIdx = 0;
        const concurrency = Math.min(3, remaining.length);
        const workers = Array.from({ length: concurrency }, async () => {
          while (!abortFlag) {
            const idx = nextIdx++;
            if (idx >= remaining.length) break;
            await runSingleBatch(remaining[idx], anchorContext.slice(-2));
          }
        });
        await Promise.all(workers);
      }

      translating = false;
      if (abortFlag) {
        Toolbar.update({
          status: Renderer.getStats().translatedCount > 0 ? 'translated' : 'idle',
          progressText: `Đã dừng tại ${lastProgress.done}/${lastProgress.total} đoạn.`
        });
      } else {
        if (!onlyUntranslated && lastProgress.done > 0) {
          saveNovelChapterToDb(items, translatedByIndex, state);
        }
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

  async function copyTextToClipboard(text) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch {
      // fallback below
    }
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch {
      ok = false;
    }
    ta.remove();
    return ok;
  }

  let lastUltraItems = [];
  let lastAppliedUltraMap = new Map();

  function parseIndexedUltraResponse(rawText, expectedCount) {
    if (!rawText || !rawText.trim()) return {};
    // Strip markdown bold/bullet wrappers around [P0] / 【P0】 markers when cleaning
    const tagStripRegex = /(^|\n)\s*(?:[-*•]\s*)?(?:\*\*|__)?\s*(?:\[|【)\s*P\s*\d+\s*(?:\]|】)\s*(?:\*\*|__)?\s*:?\s*/gi;
    const cleanedFull = rawText.replace(tagStripRegex, '$1').trim();

    // If the site renders the entire chapter inside 1 single DOM block (e.g. Novellunar pre-line div),
    // keep ALL translated paragraphs intact instead of slicing only the first block!
    if (expectedCount === 1) {
      return cleanedFull ? { 0: cleanedFull } : {};
    }

    // Match [P0], **[P0]**, 【P0】, [P 0], - [P0]: robustly across streaming chunks
    const map = {};
    const markerRegex =
      /(?:^|\n)\s*(?:[-*•]\s*)?(?:\*\*|__)?\s*(?:\[|【)\s*P\s*(\d+)\s*(?:\]|】)\s*(?:\*\*|__)?\s*:?\s*/gi;
    const markers = [];
    let m;
    while ((m = markerRegex.exec(rawText)) !== null) {
      markers.push({
        idx: Number(m[1]),
        contentStart: m.index + m[0].length,
        matchStart: m.index
      });
    }

    if (markers.length > 0) {
      for (let i = 0; i < markers.length; i++) {
        const cur = markers[i];
        const nextStart = i + 1 < markers.length ? markers[i + 1].matchStart : rawText.length;
        const val = rawText.slice(cur.contentStart, nextStart).trim();
        if (!Number.isNaN(cur.idx) && val) {
          map[cur.idx] = val;
        }
      }
      if (Object.keys(map).length >= 1) {
        return map;
      }
    }

    // Fallback: paragraph alignment if Gemini omitted [P0] markers completely
    let blocks = cleanedFull
      .split(/\n{2,}/)
      .map((s) => s.trim())
      .filter((s) => s.length > 0 && !/^(-{3,}|={3,})$/.test(s));

    // If Gemini separated paragraphs with single newlines (very common for Chinese/Qidian novels), split by single \n
    if (blocks.length < Math.min(3, expectedCount) && cleanedFull.includes('\n')) {
      const lineBlocks = cleanedFull
        .split(/\n+/)
        .map((s) => s.trim())
        .filter((s) => s.length > 0 && !/^(-{3,}|={3,})$/.test(s));
      if (lineBlocks.length > blocks.length) {
        blocks = lineBlocks;
      }
    }

    const fallbackMap = {};
    for (let i = 0; i < Math.min(blocks.length, expectedCount); i++) {
      if (i === expectedCount - 1 && blocks.length > expectedCount) {
        fallbackMap[i] = blocks.slice(i).join('\n\n');
      } else {
        fallbackMap[i] = blocks[i];
      }
    }
    return fallbackMap;
  }

  async function applyUltraTranslationToPage(rawText, { streaming = false } = {}) {
    if (!rawText || !rawText.trim()) return { applied: 0 };
    let items = lastUltraItems;
    if (!items || items.length === 0 || !items[0].element?.isConnected) {
      const extracted = Extractor.extractParagraphNodes(customContainer);
      items = extracted.items;
      lastUltraItems = items;
      lastAppliedUltraMap.clear();
    }
    if (items.length === 0) return { applied: 0 };

    const state = cachedState || (await sendBackgroundMessage(ACTIONS.GET_STATE_FOR_URL, {
      url: window.location.href
    }));
    const mode = state?.settings?.displayMode || 'replace';

    const parsedMap = parseIndexedUltraResponse(rawText, items.length);
    let applied = 0;
    for (let i = 0; i < items.length; i++) {
      const translated = parsedMap[i];
      if (translated) {
        applied++;
        // Differential update: skip re-writing identical DOM text during fast 300ms streaming ticks
        if (!streaming || lastAppliedUltraMap.get(i) !== translated) {
          Renderer.renderTranslation(items[i].element, translated, mode);
          lastAppliedUltraMap.set(i, translated);
        }
      }
    }

    if (streaming) {
      ultraStreamingActive = true;
      Toolbar.update({
        status: 'translating',
        displayMode: mode,
        progressText:
          applied > 0
            ? `⚡ Đang đắp trực tiếp ${applied}/${items.length} đoạn...`
            : '⏳ Gemini đang dịch, chuẩn bị đắp lên trang...',
        errorText: ''
      });
    } else {
      ultraStreamingActive = false;
      if (applied > 0) {
        const totalOrigChars = items.reduce((sum, it) => sum + String(it.text || '').length, 0);
        const totalTransChars = Object.values(parsedMap).reduce(
          (sum, txt) => sum + String(txt || '').length,
          0
        );
        const minSaveChars = lastUltraWasPartial ? 450 : 350;
        const looksCompleteEnough =
          totalTransChars >= minSaveChars &&
          (totalOrigChars < 350 || totalTransChars >= Math.min(350, Math.floor(totalOrigChars * 0.2)));
        if (looksCompleteEnough) {
          lastTranslationSource = 'ai';
          saveNovelChapterToDb(items, parsedMap, state);
        }
      }
      Toolbar.update({
        status: applied > 0 ? 'translated' : 'error',
        displayMode: mode,
        progressText:
          applied > 0
            ? `✓ Đã đắp ${applied}/${items.length} đoạn dịch từ Gemini lên trang!`
            : 'Không khớp được đoạn dịch nào từ Gemini.',
        errorText: applied > 0 ? '' : 'Hãy thử bấm "Đắp về" sau khi Gemini dịch xong.'
      });
    }

    return { applied, total: items.length };
  }

  async function pullFromGeminiUltraManual() {
    Toolbar.update({
      status: 'translating',
      progressText: 'Đang kéo bản dịch mới nhất từ Gemini...',
      errorText: ''
    });
    try {
      const res = await sendBackgroundMessage(ACTIONS.PULL_GEMINI_ULTRA_TRANSLATION, {});
      await applyUltraTranslationToPage(res.text, { streaming: Boolean(res.streaming) });
    } catch (err) {
      Toolbar.update({
        status: 'error',
        errorText: err.message || 'Không kéo được bản dịch từ Gemini.',
        expand: true
      });
    }
  }

  let ultraSending = false;

  async function sendChapterToGeminiUltra({ forceFresh = false, fromPopup = false, onlyUntranslated = false, overrideItems = null } = {}) {
    if (ultraSending && onlyUntranslated) return { ok: false, skipped: true };
    const extracted = Array.isArray(overrideItems)
      ? { items: overrideItems }
      : !customContainer && cachedState?.settings?.autoTranslateInfiniteScroll
        ? { items: pickViewportChapterItems({ onlyUntranslated: Boolean(onlyUntranslated || Renderer.getStats().translatedCount > 0) }) }
        : Extractor.extractParagraphNodes(customContainer);
    const items = onlyUntranslated
      ? extracted.items.filter((it) => !Renderer.isElementTranslated(it.element))
      : extracted.items;
    if (!onlyUntranslated && detectSecurityChallengeOnPage(items)) {
      handleSecurityChallengeDetected();
      return { ok: false, securityChallenge: true, error: SECURITY_CHALLENGE_MESSAGE };
    }
    if (items.length === 0) {
      if (onlyUntranslated) return { ok: false, skipped: true };
      const msg = 'Không tự tìm thấy nội dung chương. Hãy bấm "Chọn vùng" rồi gửi lại!';
      Toolbar.update({ status: 'error', errorText: msg, expand: true });
      return { ok: false, error: msg };
    }
    lastUltraItems = items;
    lastUltraWasPartial = Boolean(onlyUntranslated);
    lastAppliedUltraMap.clear();
    ultraSending = true;
    try {
      const state = await sendBackgroundMessage(ACTIONS.GET_STATE_FOR_URL, {
        url: window.location.href
      });
      cachedState = state;
      const { settings, activeNovel } = state;

      // Check local MySQL DB first by (story_name + chapter + website):
      // If found, overlay directly onto the page immediately without calling Gemini!
      if (!onlyUntranslated && !forceFresh && settings?.dbSyncEnabled !== false) {
        const dbHit = await tryApplyNovelFromDb(items, settings?.displayMode || 'replace');
        if (dbHit.hit) {
          return {
            ok: true,
            fromDb: true,
            applied: dbHit.applied,
            count: items.length,
            meta: dbHit.meta
          };
        }
      }

      const headerLines = [];
      const gemUrl = (settings?.geminiGemUrl || 'https://gemini.google.com/app').trim();
      const isCustomGem = /\/gem\//i.test(gemUrl);
      if (!isCustomGem) {
        headerLines.push(
          '[Yêu cầu: Dịch mượt sang Tiếng Việt theo văn phong tiểu thuyết. BẮT BUỘC giữ nguyên mã [P0], [P1], [P2]... ở đầu mỗi đoạn, KHÔNG thêm lời mở đầu hay giải thích.]'
        );
      }

      if (activeNovel) {
        headerLines.push(
          `[Truyện: ${activeNovel.vietnameseTitle || activeNovel.canonicalTitle}${activeNovel.genre ? ` (${activeNovel.genre})` : ''}]`
        );
        if (activeNovel.toneAndStyle) headerLines.push(`[Giọng văn: ${activeNovel.toneAndStyle}]`);
        if (activeNovel.pronounRules) headerLines.push(`[Xưng hô: ${activeNovel.pronounRules}]`);
        if (Array.isArray(activeNovel.characters) && activeNovel.characters.length > 0) {
          const charsText = activeNovel.characters
            .slice(0, 15)
            .map((c) => {
              const translated = c.nameTranslated || c.vietnameseName || c.name || '';
              const original = c.nameOriginal || '';
              const name =
                translated && original && translated !== original
                  ? `${translated} (${original})`
                  : translated || original;
              if (!name) return '';
              const details = [c.pronouns, c.personality || c.role].filter(Boolean).join(', ');
              return details ? `${name} [${details}]` : name;
            })
            .filter(Boolean)
            .join('; ');
          if (charsText) headerLines.push(`[Nhân vật: ${charsText}]`);
        }
        if (Array.isArray(activeNovel.glossary) && activeNovel.glossary.length > 0) {
          const glossText = activeNovel.glossary
            .slice(0, 25)
            .map((g) => (g.term && g.translation ? `${g.term} = ${g.translation}` : g.translation || g.term || ''))
            .filter(Boolean)
            .join('; ');
          if (glossText) headerLines.push(`[Thuật ngữ: ${glossText}]`);
        }
      }

      const numberedBody = items.map((it, idx) => `[P${idx}] ${it.text}`).join('\n\n');
      const fullText = headerLines.length > 0
        ? `${headerLines.join('\n')}\n---\n\n${numberedBody}`
        : numberedBody;

      // When triggered from Popup, return fullText so Popup (which owns focus) copies it reliably before opening Gemini
      if (fromPopup) {
        return { ok: true, count: items.length, fullText };
      }

      const copied = await copyTextToClipboard(fullText);
      const openRes = await sendBackgroundMessage(ACTIONS.OPEN_GEMINI_ULTRA, {
        forceFresh,
        promptText: fullText,
        pageUrl: window.location.href
      });
      const freshNote = openRes.startedFreshChat ? ' (đã mở chat mới)' : '';
      const statusMsg = openRes.pullingBack
        ? `⏳ Đã gửi ${items.length} đoạn (${openRes.sendCount}/${openRes.resetEvery})${freshNote} — đang đắp trực tiếp từng đoạn...`
        : openRes.autoSent
          ? `✓ Đã tự dán & gửi ${items.length} đoạn (${openRes.sendCount}/${openRes.resetEvery})${freshNote} sang Gemini!`
          : copied
            ? `✓ Đã copy ${items.length} đoạn (${openRes.sendCount}/${openRes.resetEvery})${freshNote} → Dán Ctrl+V vào Gemini!`
            : `Đã mở Gemini (${openRes.sendCount}/${openRes.resetEvery})${freshNote}.`;

      ultraStreamingActive = Boolean(openRes.pullingBack);
      Toolbar.update({
        status: openRes.pullingBack ? 'translating' : 'translated',
        progressText: statusMsg,
        errorText: ''
      });

      return { ok: true, count: items.length, fullText, ...openRes, copied };
    } finally {
      ultraSending = false;
    }
  }

  async function toggleAutoPullBack(enabled) {
    const nextVal = Boolean(enabled);
    Toolbar.update({
      autoPullBack: nextVal,
      progressText: nextVal
        ? 'Đã BẬT tự động đắp bản dịch Gemini lên trang.'
        : 'Đã TẮT tự động đắp bản dịch lên trang.'
    });
    try {
      await sendBackgroundMessage(ACTIONS.SAVE_SETTINGS, { geminiAutoPullBack: nextVal });
    } catch {
      // ignore storage error
    }
  }

  let mangaSrcToElements = new Map();
  let mangaProcessedSrcs = new Set();

  async function startMangaChapterTranslation({
    forceFresh = false,
    dbOnly = false,
    onlyUntranslated = false
  } = {}) {
    if (!MangaExtractor || !MangaRenderer) {
      return { ok: false, error: 'Module dịch ảnh chưa sẵn sàng.' };
    }

    const allImages = MangaExtractor.extractChapterImages();
    if (allImages.length === 0) {
      if (dbOnly || onlyUntranslated) return { ok: false, skipped: true };
      const msg = 'Không tìm thấy ảnh truyện tranh nào trên trang này.';
      Toolbar.update({ status: 'error', errorText: msg });
      return { ok: false, error: msg };
    }

    if (forceFresh) {
      mangaProcessedSrcs.clear();
      mangaSrcToElements = new Map();
    }

    const targetImages = onlyUntranslated
      ? allImages.filter((item) => !mangaProcessedSrcs.has(item.src) && !MangaRenderer.hasOverlay(item.element))
      : allImages;

    if (targetImages.length === 0) {
      return { ok: true, skipped: true, total: 0 };
    }

    // Preserve existing src -> [HTMLImageElement] mappings when translating newly scrolled images incrementally
    if (!onlyUntranslated) {
      mangaSrcToElements = new Map();
    }
    const uniqueUrls = [];
    const seenBatch = new Set();
    for (const item of targetImages) {
      if (!mangaSrcToElements.has(item.src)) {
        mangaSrcToElements.set(item.src, []);
      }
      const elList = mangaSrcToElements.get(item.src);
      if (!elList.includes(item.element)) {
        elList.push(item.element);
      }
      if (!seenBatch.has(item.src)) {
        seenBatch.add(item.src);
        uniqueUrls.push(item.src);
      }
      mangaProcessedSrcs.add(item.src);
    }

    if (!dbOnly) {
      mangaTranslating = true;
      mangaAbortFlag = false;
      mangaProgress = { done: 0, total: uniqueUrls.length };
      lastError = '';
      Toolbar.update({
        status: 'translating',
        progressText: onlyUntranslated
          ? `Cuộn trang: đang dịch thêm +${uniqueUrls.length} ảnh mới...`
          : `Đang kiểm tra DB & dịch ngầm ${uniqueUrls.length} ảnh...`,
        errorText: ''
      });
    }

    try {
      const res = await sendBackgroundMessage(ACTIONS.START_MANGA_CHAPTER_JOB, {
        pageUrl: window.location.href,
        pageTitle: document.title || '',
        domHints: getPageHintsSafe(),
        imageUrls: uniqueUrls,
        forceFresh: Boolean(forceFresh),
        dbOnly: Boolean(dbOnly),
        incremental: Boolean(onlyUntranslated)
      });
      return { ok: true, started: !dbOnly, total: res?.total || uniqueUrls.length };
    } catch (err) {
      for (const u of uniqueUrls) {
        mangaProcessedSrcs.delete(u);
      }
      if (!dbOnly) {
        mangaTranslating = false;
        lastError = err?.message || 'Lỗi khởi chạy dịch truyện tranh.';
        Toolbar.update({ status: 'error', errorText: lastError });
      }
      return { ok: false, error: err?.message || 'Lỗi khởi chạy dịch truyện tranh.' };
    }
  }

  async function applyMangaBatchFromBackground(msg = {}) {
    const items = Array.isArray(msg.items) ? msg.items : [];
    const maskMode = msg.maskMode || cachedState?.settings?.mangaMaskMode || 'smart';

    const tasks = [];
    for (const item of items) {
      if (!item?.src || !Array.isArray(item.regions) || item.regions.length === 0) continue;
      let els = mangaSrcToElements.get(item.src);
      if (!els || els.length === 0) {
        const fresh = MangaExtractor ? MangaExtractor.extractChapterImages() : [];
        els = fresh.filter((f) => f.src === item.src).map((f) => f.element);
      }
      for (const imgEl of els || []) {
        tasks.push(
          MangaRenderer.renderImageOverlay(imgEl, item.dataUrl || null, item.regions, {
            maskMode
          }).catch(() => {})
        );
      }
    }
    if (tasks.length > 0) {
      await Promise.all(tasks);
    }

    if (typeof msg.done === 'number' && typeof msg.total === 'number') {
      mangaProgress = { done: msg.done, total: msg.total };
    }

    if (msg.error) {
      mangaTranslating = false;
      lastError = msg.error;
      Toolbar.update({ status: 'error', errorText: msg.error });
      return;
    }

    if (msg.aborted) {
      mangaTranslating = false;
      Toolbar.update({
        status: MangaRenderer?.getStats().renderedImages > 0 ? 'translated' : 'idle',
        progressText: `Đã dừng ở ảnh ${mangaProgress.done}/${mangaProgress.total}.`
      });
      return;
    }

    if (msg.finished) {
      mangaTranslating = false;
      if (msg.fatal || (msg.error && (msg.translatedRegions || 0) === 0 && !msg.fromDb && !msg.fromCache)) {
        Toolbar.update({
          status: 'error',
          progressText: `⚠️ ${msg.error || 'Gemini không trả về bản dịch. Hãy bấm "Hiện Gemini" để kiểm tra.'}`
        });
        return;
      }
      lastTranslationSource = msg.fromDb ? 'db' : msg.fromCache ? 'cache' : 'ai';
      const totalRenderedOnPage = Math.max(
        mangaProgress.done,
        MangaRenderer?.getStats?.().renderedImages || 0
      );
      Toolbar.update({
        status: 'translated',
        progressText: msg.fromDb
          ? `⚡ Đắp trực tiếp ${mangaProgress.total} ảnh (${msg.translatedRegions || 0} khung chữ) từ Cloud DB (0 gọi AI)!`
          : msg.fromCache
            ? `✓ Khôi phục tức thì ${mangaProgress.total} ảnh từ bộ nhớ đệm!`
            : `✓ Hoàn tất ${mangaProgress.done}/${mangaProgress.total} ảnh (tổng ${totalRenderedOnPage} ảnh đã đắp)!`
      });
      // Re-check once after finishing in case more lazy-loaded/infinite-scroll images appeared during translation
      scheduleMangaInfiniteScrollCheck(900);
      return;
    }

    Toolbar.update({
      status: 'translating',
      progressText: `Đã đắp ${mangaProgress.done}/${mangaProgress.total} ảnh (${msg.translatedRegions || 0} khung chữ)...`
    });
  }

  function stopMangaTranslation() {
    mangaAbortFlag = true;
    mangaTranslating = false;
    sendBackgroundMessage(ACTIONS.STOP_MANGA_CHAPTER_JOB, {}).catch(() => {});
    Toolbar.update({
      status: MangaRenderer?.getStats().renderedImages > 0 ? 'translated' : 'idle',
      progressText: 'Đã dừng dịch ảnh.'
    });
  }

  function toggleMangaOverlay() {
    if (!MangaRenderer) return false;
    const visible = MangaRenderer.toggleOverlayVisible();
    Toolbar.update({
      progressText: visible ? 'Đang hiện lớp dịch truyện tranh.' : 'Đang ẩn lớp dịch (soi ảnh gốc).'
    });
    return visible;
  }

  // Initialize floating toolbar
  Toolbar.init({
    onTranslate: (opts) => {
      if (cachedState?.settings?.readerType === 'manga') {
        return startMangaChapterTranslation(opts);
      }
      return startTranslation(opts);
    },
    onStop: () => {
      if (mangaTranslating) {
        stopMangaTranslation();
      } else {
        stopTranslation();
      }
    },
    onRestore: () => {
      if (cachedState?.settings?.readerType === 'manga') {
        toggleMangaOverlay();
      } else {
        restoreOriginal();
      }
    },
    onChangeMode: (mode) => changeDisplayMode(mode),
    onPickRegion: () => startRegionPicker(),
    onSendGeminiUltra: (opts) => {
      if (cachedState?.settings?.readerType === 'manga') {
        return startMangaChapterTranslation(opts);
      }
      return sendChapterToGeminiUltra(opts);
    },
    onToggleAutoPullBack: (enabled) => toggleAutoPullBack(enabled),
    onPullManual: () => pullFromGeminiUltraManual(),
    onTtsTogglePlay: async () => {
      const player = window.NovelLensTtsPlayer;
      if (!player) return;
      if (player.getState().playing) {
        player.togglePause();
        return;
      }
      if (!(await claimTtsLockForCurrentTab())) return;
      const items = getReadableChapterItemsForTts();
      if (detectSecurityChallengeOnPage(items)) {
        handleSecurityChallengeDetected();
        return;
      }
      if (!items || items.length === 0) {
        Toolbar.update({ status: 'error', errorText: 'Không tìm thấy đoạn văn để đọc. Hãy chọn vùng truyện!' });
        return;
      }
      const currentVoice = player.getState().voice || '';
      const preferLongChunks = Boolean(
        currentVoice.startsWith('vieneu:') ||
          currentVoice === 'custom' ||
          cachedState?.settings?.customTtsUrl ||
          cachedState?.settings?.apiKey
      );
      // Pass null for startIdx so player automatically resumes from the stopped chunk (or 0 if new/finished)
      recordTtsReadItems(items);
      player.start(items, null, { preferLongChunks, chapterUrl: buildChapterScopedUrlForItems(items) });
    },
    onTtsPickStart: () => toggleTtsPickMode(),
    onTtsPrev: () => window.NovelLensTtsPlayer?.prev(),
    onTtsNext: () => window.NovelLensTtsPlayer?.next(),
    onTtsStop: () => {
      stopInfiniteAutoReadPoll();
      window.NovelLensTtsPlayer?.stop();
    },
    onTtsVoiceChange: (v) => window.NovelLensTtsPlayer?.setVoice(v),
    onTtsRoleModeChange: (mode) => {
      const nextMode = mode === 'dialogue' ? 'dialogue' : 'single';
      window.NovelLensTtsPlayer?.setRoleMode?.(nextMode);
      if (cachedState?.settings) cachedState.settings.ttsRoleMode = nextMode;
      Toolbar.update({
        tts: window.NovelLensTtsPlayer?.getState(),
        progressText:
          nextMode === 'dialogue'
            ? '🎭 Đã bật chế độ Phân vai (dẫn chuyện + lời thoại riêng).'
            : '🎙 Đã chuyển về chế độ đọc 1 vai.'
      });
      sendBackgroundMessage(ACTIONS.SAVE_SETTINGS, { ttsRoleMode: nextMode }).catch(() => {});
    },
    onTtsDialogueVoiceChange: (v) => {
      window.NovelLensTtsPlayer?.setDialogueVoice?.(v);
      if (cachedState?.settings) cachedState.settings.ttsDialogueVoice = v;
      Toolbar.update({ tts: window.NovelLensTtsPlayer?.getState() });
      sendBackgroundMessage(ACTIONS.SAVE_SETTINGS, { ttsDialogueVoice: v }).catch(() => {});
    },
    onTtsRateChange: (r) => window.NovelLensTtsPlayer?.setRate(r),
    onTtsVoiceVolumeChange: (nextVol, persist = false) => {
      window.NovelLensTtsPlayer?.setVoiceVolume(nextVol, { silent: !persist });
      if (persist) {
        sendBackgroundMessage(ACTIONS.SAVE_SETTINGS, { ttsVoiceVolume: nextVol }).catch(() => {});
      }
    },
    onTtsBgmThemeChange: (nextTheme) => {
      const playerState = window.NovelLensTtsPlayer?.getState();
      const shouldPlay = Boolean(playerState?.playing && !playerState?.paused);
      window.NovelLensTtsBgm?.setTheme(nextTheme, shouldPlay);
      Toolbar.update({ bgm: window.NovelLensTtsBgm?.getState() });
      sendBackgroundMessage(ACTIONS.SAVE_SETTINGS, { ttsBgmTheme: nextTheme }).catch(() => {});
    },
    onTtsBgmVolumeChange: (nextVol, persist = false) => {
      window.NovelLensTtsBgm?.setVolume(nextVol);
      if (persist) {
        Toolbar.update({ bgm: window.NovelLensTtsBgm?.getState() });
        sendBackgroundMessage(ACTIONS.SAVE_SETTINGS, { ttsBgmVolume: nextVol }).catch(() => {});
      }
    },
    onTtsAutoNextToggle: (enabled) => {
      const nextVal = Boolean(enabled);
      if (cachedState?.settings) cachedState.settings.ttsAutoNextChapter = nextVal;
      Toolbar.update({
        ttsAutoNextChapter: nextVal,
        progressText: nextVal
          ? '⏭ Đã BẬT tự động chuyển chương và đọc tiếp.'
          : 'Đã TẮT tự động chuyển chương khi đọc.',
        errorText: ''
      });
      sendBackgroundMessage(ACTIONS.SAVE_SETTINGS, { ttsAutoNextChapter: nextVal }).catch(() => {});
    },
    onTtsSleepTimerChange: (mode) => {
      const player = window.NovelLensTtsPlayer;
      if (!player?.setSleepTimer) return;
      const st = player.setSleepTimer(mode);
      Toolbar.update({
        tts: player.getState(),
        progressText:
          st.mode === 'off'
            ? 'Đã tắt hẹn giờ dừng đọc.'
            : st.mode === 'end-of-chapter'
              ? '🌙 Hẹn giờ: dừng êm sau khi đọc hết chương này.'
              : `🌙 Hẹn giờ: tự dừng đọc sau ${st.mode} phút (có fade-out).`,
        errorText: ''
      });
    },
    onTtsClearCache: async () => {
      const player = window.NovelLensTtsPlayer;
      if (!player?.clearCurrentChapterCache) return;
      Toolbar.update({ progressText: '🗑 Đang xóa cache giọng đọc chương này...', errorText: '' });
      try {
        const res = await player.clearCurrentChapterCache();
        const total = Number(res?.localDeleted || 0) + Number(res?.r2Deleted || 0);
        Toolbar.update({
          progressText:
            total > 0
              ? `✓ Đã xóa cache giọng đọc (${res.localDeleted || 0} đoạn máy + ${res.r2Deleted || 0} đoạn R2). Bấm Nghe đọc để tạo lại giọng mới!`
              : '✓ Đã dọn sạch cache giọng đọc chương này. Bấm Nghe đọc để tạo lại giọng mới!',
          errorText: ''
        });
      } catch (err) {
        Toolbar.update({
          errorText: err?.message || 'Không xóa được cache giọng đọc.'
        });
      }
    },
    onTtsDownloadMp3: async () => {
      const player = window.NovelLensTtsPlayer;
      if (!player?.downloadChapterAudio) return;
      const res = await player.downloadChapterAudio(document.title || 'novellens-chapter');
      if (res?.ok) {
        const kb = Math.round((res.bytes || 0) / 1024);
        Toolbar.update({
          progressText: `⬇ Đã tải file ghi âm (${res.count} đoạn, ~${kb} KB .${res.ext})!`,
          errorText: ''
        });
      } else {
        Toolbar.update({
          status: 'error',
          errorText: res?.error || 'Chưa có âm thanh nào để tải.'
        });
      }
    },
    onTtsExportVideo: async () => {
      Toolbar.update({
        progressText: '🎬 Đang mở Kho Chapter để bạn chọn chương xuất Video...',
        errorText: ''
      });
      sendBackgroundMessage(ACTIONS.OPEN_OPTIONS_SECTION, { section: 'library' }).catch(() => {});
    },
    onToggleZenReader: () => {
      const zen = window.NovelLens?.ZenReader;
      if (!zen) return;
      if (zen.isOpen()) {
        zen.close();
        return;
      }
      const extracted = Extractor.extractParagraphNodes(customContainer);
      const paragraphs = (extracted.items || [])
        .map((it) => {
          const el = it.element;
          if (el && el.isConnected) {
            const trans = el.querySelector?.('.nl-bilingual-trans');
            return String((trans || el).innerText || (trans || el).textContent || it.text || '').trim();
          }
          return String(it.text || '').trim();
        })
        .filter(Boolean);
      if (paragraphs.length === 0) {
        Toolbar.update({ status: 'error', errorText: 'Không tìm thấy nội dung chương để mở Đọc Sạch.' });
        return;
      }
      zen.open({
        title: document.title || 'NovelLens AI',
        paragraphs,
        settings: cachedState?.settings || {},
        cbs: {
          onStateChange: (isOpen) => Toolbar.update({ zenReaderOpen: Boolean(isOpen) }),
          onConfigChange: (cfg) => {
            if (cachedState?.settings) {
              cachedState.settings.zenTheme = cfg.theme;
              cachedState.settings.zenFontSize = cfg.fontSize;
            }
            sendBackgroundMessage(ACTIONS.SAVE_SETTINGS, {
              zenTheme: cfg.theme,
              zenFontSize: cfg.fontSize
            }).catch(() => {});
          },
          onTtsTogglePlay: () => {
            const player = window.NovelLensTtsPlayer;
            if (!player) return;
            if (player.getState().playing) {
              player.togglePause();
            } else {
              const curVoice = player.getState().voice || '';
              const preferLong = Boolean(curVoice.startsWith('vieneu:') || curVoice === 'custom');
              player.start(extracted.items, null, { preferLongChunks: preferLong });
            }
          },
          onNextChapter: () => {
            const nextEl = findNextChapterElement();
            if (nextEl) {
              zen.close();
              nextEl.click();
            }
          }
        }
      });
    },
    onResumePosition: (info) => {
      if (ReadingTracker && info) {
        ReadingTracker.scrollToPosition(info.lastPageIndex, info.storyType, customContainer);
      }
    }
  });
  refreshStateAndToolbar();

  // ---------------------------------------------------------------------------
  // v2.4.4 1-Click Quick Glossary (Select mistranslated term -> Save & Replace)
  // ---------------------------------------------------------------------------
  let quickGlossBtn = null;
  function hideQuickGlossaryBtn() {
    if (quickGlossBtn && quickGlossBtn.isConnected) {
      quickGlossBtn.remove();
    }
    quickGlossBtn = null;
  }

  function applyQuickGlossaryToPage(wrongTerm, correctTerm) {
    if (!wrongTerm || !correctTerm || wrongTerm === correctTerm) return 0;
    const escaped = wrongTerm.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(escaped, 'gi');
    const { items } = Extractor.extractParagraphNodes(customContainer);
    let updated = 0;
    for (const it of items || []) {
      const el = it.element;
      if (!el || !el.isConnected) continue;
      const target = el.querySelector?.('.nl-bilingual-trans') || el;
      const cur = target.innerText || target.textContent || '';
      if (re.test(cur)) {
        re.lastIndex = 0;
        target.textContent = cur.replace(re, correctTerm);
        updated++;
      }
    }
    return updated;
  }

  document.addEventListener('mouseup', (e) => {
    if (e.target?.closest?.('#novellens-toolbar-host, #novellens-zen-reader-host, #nl-quick-gloss-btn')) return;
    setTimeout(() => {
      const sel = window.getSelection?.();
      const text = String(sel?.toString() || '').replace(/\s+/g, ' ').trim();
      if (!text || text.length < 2 || text.length > 55 || !cachedState?.activeNovel) {
        hideQuickGlossaryBtn();
        return;
      }
      const range = sel.rangeCount > 0 ? sel.getRangeAt(0) : null;
      const rect = range?.getBoundingClientRect?.();
      if (!rect || (rect.width === 0 && rect.height === 0)) {
        hideQuickGlossaryBtn();
        return;
      }
      hideQuickGlossaryBtn();
      const btn = document.createElement('button');
      btn.id = 'nl-quick-gloss-btn';
      btn.textContent = '+ Glossary';
      btn.style.cssText = [
        'position:fixed',
        `left:${Math.min(window.innerWidth - 110, Math.max(8, rect.right + 6))}px`,
        `top:${Math.max(8, rect.top - 28)}px`,
        'z-index:2147483647',
        'background:#1c1917',
        'color:#fde68a',
        'border:1px solid #f59e0b',
        'border-radius:999px',
        'padding:4px 10px',
        'font-size:11px',
        'font-weight:700',
        'cursor:pointer',
        'box-shadow:0 6px 18px rgba(0,0,0,0.35)'
      ].join(';');
      btn.addEventListener('click', async (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        hideQuickGlossaryBtn();
        const correct = window.prompt(`Nhập bản dịch chuẩn thay cho "${text}":`, text);
        if (!correct || !correct.trim() || correct.trim() === text) return;
        const cleanCorrect = correct.trim();
        const novel = cachedState?.activeNovel;
        if (novel) {
          const nextGlossary = Array.isArray(novel.glossary) ? [...novel.glossary] : [];
          nextGlossary.push({ term: text, translation: cleanCorrect });
          await sendBackgroundMessage(ACTIONS.SAVE_NOVEL, {
            novel: { ...novel, glossary: nextGlossary }
          }).catch(() => {});
        }
        const count = applyQuickGlossaryToPage(text, cleanCorrect);
        Toolbar.update({
          progressText: `✓ Đã lưu "${text} → ${cleanCorrect}" vào Glossary (sửa ${count} đoạn).`,
          errorText: ''
        });
      });
      document.body.appendChild(btn);
      quickGlossBtn = btn;
    }, 20);
  });

  // ---------------------------------------------------------------------------
  // v2.4.1 Hands-Free Audiobook: Auto-Next Chapter Detector & Cross-Page Handoff
  // ---------------------------------------------------------------------------
  const TTS_AUTO_CONTINUE_KEY = 'nl_tts_auto_continue';
  const TTS_AUTO_CONTINUE_TTL_MS = 90 * 1000;
  let autoNextNavTimer = null;
  let autoContinuePollTimer = null;

  function scoreNextChapterEl(el) {
    if (!el || !el.isConnected) return -100;
    if (el.closest?.('#novellens-toolbar-host')) return -100;
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) {
      return -100;
    }
    const rawClassName = typeof el.className === 'string' ? el.className : '';
    const classTokens = rawClassName.split(/\s+/).filter(Boolean);
    const hasDisabledClass = classTokens.some((cls) => /^(disabled|is-disabled|btn-disabled)$/i.test(cls));
    const disabled = Boolean(el.disabled || el.getAttribute('aria-disabled') === 'true' || hasDisabledClass);
    if (disabled) return -100;

    const href = el.tagName === 'A' ? el.getAttribute('href') || '' : '';
    const text = (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
    const label = `${text} ${el.getAttribute('aria-label') || ''} ${el.getAttribute('title') || ''}`
      .replace(/\s+/g, ' ')
      .trim();
    const lowerLabel = label.toLowerCase();
    // Strip Tailwind pseudo-variant classes (e.g. "disabled:opacity-50", "disabled:pointer-events-none")
    const plainClasses = classTokens.filter((cls) => !cls.includes(':')).join(' ');
    const attrs = `${el.id || ''} ${plainClasses}`.toLowerCase();
    const lowerRel = String(el.getAttribute('rel') || '').toLowerCase();

    if (href && (/^(javascript:|mailto:|tel:)/i.test(href) || href === '#')) {
      if (!/(chương sau|chương tiếp|next chapter|下一章|次の話|次へ)/i.test(lowerLabel)) return -100;
    }
    if (href) {
      try {
        const a = new URL(href, window.location.href);
        const b = new URL(window.location.href);
        if (a.origin !== b.origin) return -80;
        if (a.pathname === b.pathname && a.search === b.search) return -80;
      } catch {
        // ignore
      }
    }
    if (
      /(chương trước|trang trước|quay lại|mục lục|danh sách|trở về|prev|previous|back|index|toc|contents|上一章|上一页|目录|返回|前の話|前へ|目次|đăng nhập|login|comment|bình luận|report|báo lỗi)/i.test(
        lowerLabel
      ) ||
      /(^|[\s_-])(prev|previous|back|toc|index|menu|catalog|disabled)([\s_-]|$)/i.test(attrs)
    ) {
      return -100;
    }
    if (text.length > 48) return -50;

    let score = 0;
    if (/\bnext\b/.test(lowerRel)) score += 60;
    if (/(chương sau|chương tiếp|chap sau|chap tiếp|tập sau|next chapter|next ep|next episode|下一章|下章|次の話|次の章)/i.test(lowerLabel)) {
      score += 75;
    } else if (/^(tiếp|tiếp theo|sau|next|next\s*[›»→>]|下一[页頁]|次へ|›|»|→)$/i.test(text)) {
      score += 48;
    } else if (/(tiếp theo|下一[页頁]|次へ|\bnext\b)/i.test(lowerLabel)) {
      score += 32;
    }
    if (/(next[-_]?chap|chap[-_]?next|next[-_]?chapter|chapter[-_]?next|btn[-_]?next|j_chapternext|chapter_next)/i.test(attrs)) {
      score += 45;
    } else if (/(^|[\s_-])next([\s_-]|$)/i.test(attrs)) {
      score += 20;
    }
    if (
      href &&
      /(\/|^)(chapter|chap|ch|chuong|episode|ep|c|reader|read)[-_/\s]?\d+|\/txt\/\d+\/\d+|\/\d+\.html?($|\?)/i.test(href)
    ) {
      score += 18;
    }
    return score;
  }

  function findNextChapterElement() {
    const candidates = Array.from(document.querySelectorAll('a, button, [role="button"]'));
    let bestEl = null;
    let bestScore = 39; // Require >= 40 confidence to avoid accidental clicks
    for (const el of candidates) {
      const sc = scoreNextChapterEl(el);
      if (sc > bestScore) {
        bestScore = sc;
        bestEl = el;
      }
    }
    return bestEl;
  }

  function triggerAutoNextChapterForTts() {
    clearTimeout(autoNextNavTimer);
    const nextEl = findNextChapterElement();
    if (!nextEl) {
      Toolbar.update({
        progressText: '⏭ Đã đọc hết chương (không tìm thấy nút Chương sau).'
      });
      return;
    }
    try {
      sessionStorage.setItem(
        TTS_AUTO_CONTINUE_KEY,
        JSON.stringify({ fromUrl: window.location.href, ts: Date.now() })
      );
    } catch {
      // ignore
    }
    Toolbar.update({
      progressText: '⏭ Đã hết chương — tự chuyển sang chương sau...',
      errorText: ''
    });
    autoNextNavTimer = setTimeout(() => {
      try {
        nextEl.click();
      } catch {
        const href = nextEl.getAttribute?.('href');
        if (href) window.location.href = new URL(href, window.location.href).href;
      }
    }, 1200);
  }

  let ttsReadElements = new WeakSet();
  let lastTtsEndElement = null;
  let infiniteAutoReadPollTimer = null;

  function recordTtsReadItems(items = []) {
    for (const it of items) {
      if (it?.element) ttsReadElements.add(it.element);
    }
    if (items.length > 0 && items[items.length - 1]?.element) {
      lastTtsEndElement = items[items.length - 1].element;
    }
  }

  function stopInfiniteAutoReadPoll() {
    if (infiniteAutoReadPollTimer) {
      clearInterval(infiniteAutoReadPollTimer);
      infiniteAutoReadPollTimer = null;
    }
  }

  function prependChapterHeadingIfMissing(box, allItems) {
    if (!box || !Array.isArray(allItems) || allItems.length === 0) return allItems;
    const firstEl = allItems[0]?.element;
    if (!firstEl?.isConnected) return allItems;
    // Check if the first item is already a chapter heading
    if (isChapterHeadingItem(allItems[0])) return allItems;

    const wrapper =
      box.closest?.('[data-cid], [data-chapter-id], .chapter_content, .chapter-container, article, section') ||
      box.parentElement;
    if (!wrapper) return allItems;

    const headingCandidates = Array.from(
      wrapper.querySelectorAll(
        '.cha-tit h1, .cha-tit h2, .cha-tit h3, .cha-tit, .chapter-title, .chr-title, h1, h2, h3'
      )
    );
    for (const hEl of headingCandidates) {
      if (!hEl?.isConnected || hEl.closest?.('#novellens-toolbar-host, nav, header, footer, aside')) continue;
      // Must be strictly before the first body paragraph in DOM order
      const rel = firstEl.compareDocumentPosition(hEl);
      if (!(rel & Node.DOCUMENT_POSITION_PRECEDING)) continue;
      // Skip if already represented in allItems
      const alreadyIn = allItems.some(
        (it) => it?.element && (it.element === hEl || it.element.contains?.(hEl) || hEl.contains?.(it.element))
      );
      if (alreadyIn) continue;
      const text = String(hEl.innerText || hEl.textContent || '')
        .replace(/\s+/g, ' ')
        .trim();
      if (text.length < 3 || text.length > 240) continue;
      return [{ id: 'p_heading', element: hEl, text }, ...allItems];
    }
    return allItems;
  }

  function collectNextUnreadInfiniteChapterItems() {
    // 1. Prefer the next leaf chapter container in DOM that has unread items (supports WebNovel .cha-content/.cha-words, Qidian, etc.)
    const rawBoxes = Array.from(document.querySelectorAll(INFINITE_CHAPTER_BOX_SELECTOR)).filter(
      (el) => el && !el.closest?.('#novellens-toolbar-host, nav, header, footer, aside')
    );

    const candidateBoxes = [];
    for (const box of rawBoxes) {
      const sub = Extractor.extractParagraphNodes(box);
      const allItems = prependChapterHeadingIfMissing(
        box,
        (sub.items || []).filter((it) => it?.element?.isConnected)
      );
      const allChars = allItems.reduce((sum, it) => sum + (it.text ? it.text.length : 0), 0);
      if (allItems.length >= 3 && allChars >= 350) {
        candidateBoxes.push({ box, allItems });
      }
    }
    const leafBoxes = candidateBoxes.filter(
      (a) => !candidateBoxes.some((b) => b.box !== a.box && a.box.contains(b.box))
    );

    if (leafBoxes.length >= 2) {
      for (const { allItems } of leafBoxes) {
        const unread = allItems.filter((it) => !ttsReadElements.has(it.element));
        const chars = unread.reduce((sum, it) => sum + String(it.element?.innerText || it.text || '').trim().length, 0);
        if (unread.length >= 2 && chars >= 180) {
          // Only pick chapters positioned strictly BELOW the last read element (never loop back up!)
          if (lastTtsEndElement?.isConnected) {
            const rel = lastTtsEndElement.compareDocumentPosition(unread[0].element);
            if (!(rel & Node.DOCUMENT_POSITION_FOLLOWING)) continue;
          } else {
            // Safety guard if lastTtsEndElement was detached: only pick chapters at or below current viewport top
            const r = unread[0].element.getBoundingClientRect();
            if (r.bottom < 0) continue;
          }
          return unread;
        }
      }
      return [];
    }

    // 2. Single-container infinite scroll: pick unread paragraphs strictly following lastTtsEndElement
    const primary = Extractor.extractParagraphNodes(customContainer);
    const unread = (primary.items || []).filter((it) => {
      if (!it?.element?.isConnected || ttsReadElements.has(it.element)) return false;
      if (lastTtsEndElement?.isConnected) {
        const rel = lastTtsEndElement.compareDocumentPosition(it.element);
        return Boolean(rel & Node.DOCUMENT_POSITION_FOLLOWING);
      }
      return true;
    });
    const chars = unread.reduce((sum, it) => sum + String(it.element?.innerText || it.text || '').trim().length, 0);
    return chars >= 180 ? unread.slice(0, 60) : [];
  }

  function triggerInfiniteScrollNextChapterForTts() {
    stopInfiniteAutoReadPoll();
    Toolbar.update({
      showTtsPanel: true,
      progressText: '📜 Hết chương — đang cuộn xuống chương sau (Infinite Scroll)...',
      errorText: ''
    });

    // Smoothly scroll down past the end of the chapter we just finished to trigger infinite scroll load
    try {
      if (lastTtsEndElement?.isConnected) {
        lastTtsEndElement.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
      setTimeout(() => {
        window.scrollBy({ top: Math.round((window.innerHeight || 800) * 0.75), behavior: 'smooth' });
      }, 350);
    } catch {
      // ignore scroll errors
    }

    scheduleInfiniteScrollCheck(500);

    const startedAt = Date.now();
    let nudgedAgain = false;
    let triggeredTranslate = false;

    infiniteAutoReadPollTimer = setInterval(async () => {
      const elapsed = Date.now() - startedAt;
      const player = window.NovelLensTtsPlayer;
      if (!player || player.getState().playing || elapsed > 55000) {
        stopInfiniteAutoReadPoll();
        return;
      }

      const nextItems = collectNextUnreadInfiniteChapterItems();
      if (nextItems.length === 0) {
        if (!nudgedAgain && elapsed > 3500) {
          nudgedAgain = true;
          try {
            window.scrollBy({ top: Math.round((window.innerHeight || 800) * 0.7), behavior: 'smooth' });
          } catch {
            // ignore
          }
          scheduleInfiniteScrollCheck(200);
        } else if (elapsed > 8500 && !translating && !ultraSending && !ultraStreamingActive) {
          stopInfiniteAutoReadPoll();
          // Fallback to normal Next Chapter button if the page didn't append more content
          if (findNextChapterElement()) {
            triggerAutoNextChapterForTts();
          } else {
            Toolbar.update({ progressText: '⏭ Đã đọc đến cuối trang Infinite Scroll.' });
            releaseTtsLockForCurrentTab();
          }
        }
        return;
      }

      const s = cachedState?.settings;
      const expectsAutoTranslate = Boolean(
        s &&
          !s.webNovelPaused &&
          s.readerType !== 'manga' &&
          (s.autoTranslateGemini || s.autoTranslateApi)
      );
      const translatedSubset = nextItems.filter((it) => Renderer.isElementTranslated(it.element));

      if (expectsAutoTranslate) {
        if (translatedSubset.length === 0 && !translating && !ultraSending && !ultraStreamingActive && !triggeredTranslate) {
          triggeredTranslate = true;
          try {
            nextItems[0]?.element?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
          } catch {
            // ignore
          }
          lastInfiniteTriggerAt = Date.now();
          Toolbar.update({
            showTtsPanel: true,
            progressText: '✨ Đang tự dịch chương tiếp theo (Infinite Scroll)...',
            errorText: ''
          });
          if (s.autoTranslateGemini) {
            sendChapterToGeminiUltra({ onlyUntranslated: true, overrideItems: nextItems }).catch(() => {});
          } else if (s.autoTranslateApi) {
            startTranslation({ onlyUntranslated: true, overrideItems: nextItems }).catch(() => {});
          }
          return;
        }
        const translationReady =
          !translating &&
          !ultraSending &&
          !ultraStreamingActive &&
          translatedSubset.length > 0;
        if (!translationReady && elapsed < 45000) {
          return;
        }
      }

      stopInfiniteAutoReadPoll();
      const itemsToRead = translatedSubset.length > 0 ? translatedSubset : nextItems;
      if (detectSecurityChallengeOnPage(itemsToRead)) {
        handleSecurityChallengeDetected();
        return;
      }
      if (!(await claimTtsLockForCurrentTab())) return;

      const currentVoice = player.getState().voice || '';
      const preferLongChunks = Boolean(
        currentVoice.startsWith('vieneu:') ||
          currentVoice === 'custom' ||
          cachedState?.settings?.customTtsUrl ||
          cachedState?.settings?.apiKey
      );
      recordTtsReadItems(itemsToRead);
      Toolbar.update({
        showTtsPanel: true,
        progressText: '🔊 Tự động đọc tiếp chương sau (Infinite Scroll)...',
        errorText: ''
      });
      player.start(itemsToRead, 0, { preferLongChunks, chapterUrl: buildChapterScopedUrlForItems(itemsToRead) });
    }, 800);
  }

  function getReadableChapterItemsForTts() {
    // When Infinite Scroll mode is ON, always read ONLY the chapter currently in the user's viewport
    // (never jump back up to old chapters scrolled past earlier!)
    if (!customContainer && cachedState?.settings?.autoTranslateInfiniteScroll) {
      const vpItems = pickViewportChapterItems({ onlyUntranslated: false });
      if (vpItems.length > 0) {
        const vpTranslated = vpItems.filter((it) => Renderer.isElementTranslated(it.element));
        const vpTransChars = vpTranslated.reduce(
          (sum, it) => sum + String(it.element?.innerText || it.text || '').trim().length,
          0
        );
        if (vpTranslated.length > 0 && vpTransChars >= 120) {
          return vpTranslated;
        }
        return vpItems;
      }
    }
    const extracted = Extractor.extractParagraphNodes(customContainer);
    const items = extracted.items || [];
    const stats = Renderer.getStats();
    // When translation has been overlaid onto the chapter body, strictly prefer the translated
    // chapter elements so TTS never reads untranslated English headers or page counters (e.g. "177 / 267")!
    if (stats.translatedCount > 0 && stats.isShowingTranslation) {
      const translatedOnly = items.filter((it) => Renderer.isElementTranslated(it.element));
      const translatedChars = translatedOnly.reduce(
        (sum, it) => sum + String(it.element?.innerText || it.text || '').trim().length,
        0
      );
      if (translatedOnly.length > 0 && translatedChars >= 120) {
        return translatedOnly;
      }
    }
    return items;
  }

  async function startTtsAutoContinueNow() {
    const player = window.NovelLensTtsPlayer;
    if (!player || player.getState().playing) return;
    if (!(await claimTtsLockForCurrentTab())) return;
    const items = getReadableChapterItemsForTts();
    if (detectSecurityChallengeOnPage(items)) {
      handleSecurityChallengeDetected();
      return;
    }
    const totalChars = items.reduce(
      (sum, it) => sum + String(it.element?.innerText || it.text || '').trim().length,
      0
    );
    if (items.length === 0 || totalChars < 240) return;
    const currentVoice = player.getState().voice || '';
    const preferLongChunks = Boolean(
      currentVoice.startsWith('vieneu:') ||
        currentVoice === 'custom' ||
        cachedState?.settings?.customTtsUrl ||
        cachedState?.settings?.apiKey
    );
    Toolbar.update({
      showTtsPanel: true,
      progressText: '🔊 Tự động đọc tiếp chương mới...',
      errorText: ''
    });
    recordTtsReadItems(items);
    player.start(items, 0, { preferLongChunks, chapterUrl: buildChapterScopedUrlForItems(items) });
  }

  function hasPendingTtsAutoContinue() {
    try {
      const raw = sessionStorage.getItem(TTS_AUTO_CONTINUE_KEY);
      if (!raw) return false;
      const pending = JSON.parse(raw);
      return Boolean(
        pending &&
          Date.now() - Number(pending.ts || 0) <= TTS_AUTO_CONTINUE_TTL_MS &&
          pending.fromUrl !== window.location.href
      );
    } catch {
      return false;
    }
  }

  function scheduleAutoContinueTtsIfPending() {
    clearInterval(autoContinuePollTimer);
    let pending = null;
    try {
      const raw = sessionStorage.getItem(TTS_AUTO_CONTINUE_KEY);
      if (!raw) return;
      pending = JSON.parse(raw);
    } catch {
      return;
    }
    if (!pending || Date.now() - Number(pending.ts || 0) > TTS_AUTO_CONTINUE_TTL_MS) {
      try {
        sessionStorage.removeItem(TTS_AUTO_CONTINUE_KEY);
      } catch {
        // ignore
      }
      return;
    }
    if (pending.fromUrl === window.location.href) return;

    const startedAt = Date.now();
    autoContinuePollTimer = setInterval(() => {
      const elapsed = Date.now() - startedAt;
      if (elapsed > 75000) {
        clearInterval(autoContinuePollTimer);
        try {
          sessionStorage.removeItem(TTS_AUTO_CONTINUE_KEY);
        } catch {
          // ignore
        }
        return;
      }
      // Wait for settings to be loaded before deciding whether auto-translate is expected
      if (!cachedState?.settings) return;

      const items = getReadableChapterItemsForTts();
      if (detectSecurityChallengeOnPage(items)) {
        clearInterval(autoContinuePollTimer);
        try {
          sessionStorage.removeItem(TTS_AUTO_CONTINUE_KEY);
        } catch {
          // ignore
        }
        return;
      }
      const totalChars = items.reduce(
        (sum, it) => sum + String(it.element?.innerText || it.text || '').trim().length,
        0
      );
      // Never start TTS on a loading skeleton / page header / "177 / 267" counter!
      if (items.length === 0 || totalChars < 240) return;

      const s = cachedState.settings;
      const expectsAutoTranslate =
        (!s.webNovelPaused || Boolean(s.ttsAutoNextChapter)) &&
        s.readerType !== 'manga' &&
        s.autoDetectChapterNav !== false &&
        (Boolean(s.autoTranslateGemini) || Boolean(s.autoTranslateApi));
      const stats = Renderer.getStats();

      // When auto-translate is enabled, wait until the translated chapter is actually overlaid
      // and Gemini streaming has finished (not while still sending/streaming, and not before auto-translate kicks in at 1.1s!)
      const translationDone = !translating && !ultraSending && !ultraStreamingActive && stats.translatedCount > 0;
      const ready = expectsAutoTranslate
        ? translationDone || (elapsed > 45000 && !translating && !ultraSending && !ultraStreamingActive)
        : elapsed > 1500;

      if (!ready) return;

      clearInterval(autoContinuePollTimer);
      try {
        sessionStorage.removeItem(TTS_AUTO_CONTINUE_KEY);
      } catch {
        // ignore
      }
      startTtsAutoContinueNow();
    }, 600);
  }
  scheduleAutoContinueTtsIfPending();

  window.NovelLensTtsPlayer?.setStateListener((ttsState) => {
    const patch = { tts: ttsState };
    if (ttsState?.errorText) {
      patch.status = 'error';
      patch.errorText = ttsState.errorText;
      patch.expand = true;
    } else if (ttsState?.autoplayBlocked) {
      patch.showTtsPanel = true;
      patch.expand = true;
      patch.progressText = '▶ Trình duyệt chặn tự phát — bấm "Nghe đọc" (hoặc nút tai nghe) để đọc tiếp chương mới.';
    } else if (ttsState?.sleepStopped && ttsState?.sleepMessage) {
      patch.progressText = ttsState.sleepMessage;
    }
    Toolbar.update(patch);

    const willAutoNext =
      ttsState?.finished &&
      !ttsState?.sleepStopped &&
      cachedState?.settings?.ttsAutoNextChapter &&
      cachedState?.settings?.readerType !== 'manga';

    if (wasTtsPlaying && !ttsState?.playing && !willAutoNext) {
      releaseTtsLockForCurrentTab();
    }
    wasTtsPlaying = Boolean(ttsState?.playing);

    if (willAutoNext) {
      if (cachedState?.settings?.autoTranslateInfiniteScroll) {
        triggerInfiniteScrollNextChapterForTts();
      } else {
        triggerAutoNextChapterForTts();
      }
    }
  });

  window.addEventListener('beforeunload', () => {
    if (wasTtsPlaying && !hasPendingTtsAutoContinue()) {
      releaseTtsLockForCurrentTab();
    }
  });

  if (chrome?.storage?.onChanged) {
    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName === 'local' && (changes.novellens_auth_sessions || changes.novellens_settings)) {
        lastResumeCheckedUrl = '';
        refreshStateAndToolbar();
      }
    });
  }

  // Auto-send to Gemini Ultra / direct DB overlay when navigating to a new chapter (supports full reload & Next.js/SPA)
  let lastObservedUrl = window.location.href;
  let lastAutoSentUrl = '';
  let autoSendTimer = null;

  function isChapterLikeUrl(url) {
    if (!url || !/^https?:\/\//i.test(url)) return false;
    if (/^https?:\/\/gemini\.google\.com/i.test(url)) return false;
    return /(\/|^)(chapter|chap|ch|chuong|episode|episodes|ep|c)[-_/\s]?([a-z0-9-]+)|\/detail\?.*titleId=|\/viewer\/|syosetsu\.com\/n[a-z0-9]+\/\d+/i.test(url);
  }

  function scheduleAutoTranslateIfEnabled(attempt = 0) {
    const currentUrl = window.location.href;
    if (!isChapterLikeUrl(currentUrl) || currentUrl === lastAutoSentUrl) return;

    clearTimeout(autoSendTimer);
    const delayMs = attempt === 0 ? 1100 : 1000;
    autoSendTimer = setTimeout(async () => {
      try {
        const state = await sendBackgroundMessage(ACTIONS.GET_STATE_FOR_URL, {
          url: window.location.href
        });
        const s = state?.settings;
        if (!s || s.extensionEnabled === false) return;
        if (window.location.href !== currentUrl || currentUrl === lastAutoSentUrl) return;

        // Manga chapter auto-translate & instant DB overlay (DB only for authenticated Members)
        if (s.readerType === 'manga') {
          if (s.mangaPaused) return;
          const autoAi = s.mangaAutoDetectNav !== false && Boolean(s.mangaAutoTranslateGemini);
          const autoDb = Boolean(state?.auth?.loggedIn) && s.dbSyncEnabled !== false;
          if (!autoAi && !autoDb) return;

          const imgs = MangaExtractor ? MangaExtractor.extractChapterImages() : [];
          if (imgs.length === 0) {
            if (detectSecurityChallengeOnPage([])) {
              handleSecurityChallengeDetected(currentUrl);
              return;
            }
            if (attempt < 5) scheduleAutoTranslateIfEnabled(attempt + 1);
            return;
          }
          lastAutoSentUrl = currentUrl;
          await startMangaChapterTranslation({ dbOnly: !autoAi });
          return;
        }

        const allowPausedForHandsFreeTts = Boolean(s.ttsAutoNextChapter && hasPendingTtsAutoContinue());
        if (s.webNovelPaused && !allowPausedForHandsFreeTts) return;
        const autoAi =
          s.autoDetectChapterNav !== false && (Boolean(s.autoTranslateGemini) || Boolean(s.autoTranslateApi));
        const autoDb = Boolean(state?.auth?.loggedIn) && s.dbSyncEnabled !== false;
        if (!autoAi && !autoDb) return;

        const { items } = Extractor.extractParagraphNodes(customContainer);
        if (detectSecurityChallengeOnPage(items)) {
          handleSecurityChallengeDetected(currentUrl);
          return;
        }
        const totalChars = items.reduce((sum, it) => sum + (it.text ? it.text.length : 0), 0);

        // Retry a few times if SPA/Next.js chapter content is still fetching
        if (items.length === 0 || totalChars < 120) {
          if (attempt < 6) {
            scheduleAutoTranslateIfEnabled(attempt + 1);
          }
          return;
        }

        lastAutoSentUrl = currentUrl;
        if (!autoAi) {
          // Silent instant DB overlay only (0 AI calls when chapter isn't in DB)
          await tryApplyNovelFromDb(items, s.displayMode || 'replace');
          return;
        }
        if (s.autoTranslateGemini) {
          await sendChapterToGeminiUltra({});
        } else if (s.autoTranslateApi) {
          await startTranslation({});
        }
      } catch (err) {
        console.warn('[NovelLens] Auto-translate on chapter navigation skipped:', err);
      }
    }, delayMs);
  }

  // Trigger on initial chapter load (classic Next/Back page reload)
  scheduleAutoTranslateIfEnabled(0);

  // Watch for SPA / Next.js chapter transitions & browser Back/Forward (e.g. Novellunar, Kakao, Tapas)
  const checkUrlChange = () => {
    if (window.location.href !== lastObservedUrl) {
      lastObservedUrl = window.location.href;
      lastResumeCheckedUrl = '';
      lastTranslationSource = '';
      ultraStreamingActive = false;
      customContainer = null;
      stopChallengeWatch();
      stopTtsPickMode();
      const keepInfiniteScrollOverlays =
        Boolean(cachedState?.settings?.autoTranslateInfiniteScroll) &&
        cachedState?.settings?.readerType !== 'manga' &&
        Renderer.getStats().translatedCount > 0;

      if (!keepInfiniteScrollOverlays) {
        ReadingTracker?.stop();
        window.NovelLensTtsPlayer?.stop({ resetPosition: true });
        Toolbar.update({ resumeInfo: null });
        Renderer.restoreOriginal({ clearMemory: true });
      }
      if (mangaTranslating) {
        mangaAbortFlag = true;
        sendBg(ACTIONS.STOP_MANGA_CHAPTER_JOB).catch(() => {});
      }
      mangaProcessedSrcs.clear();
      mangaSrcToElements = new Map();
      MangaRenderer?.clearAll();
      refreshStateAndToolbar();
      if (keepInfiniteScrollOverlays) {
        scheduleInfiniteScrollCheck(900);
      } else {
        scheduleAutoTranslateIfEnabled(0);
      }
      scheduleAutoContinueTtsIfPending();
    }
  };
  window.addEventListener('popstate', checkUrlChange);
  setInterval(checkUrlChange, 700);

  // Infinite Scroll watcher: detects newly appended novel paragraphs OR lazy-loaded / infinite-scroll manga images
  let infiniteScrollTimer = null;
  let lastInfiniteTriggerAt = 0;
  let mangaInfiniteScrollTimer = null;
  let lastMangaInfiniteTriggerAt = 0;

  function scheduleMangaInfiniteScrollCheck(delayMs = 1200) {
    clearTimeout(mangaInfiniteScrollTimer);
    mangaInfiniteScrollTimer = setTimeout(async () => {
      try {
        if (mangaTranslating) return;
        if (Date.now() - lastMangaInfiniteTriggerAt < 2200) return;
        if (!MangaExtractor || !MangaRenderer) return;

        // Only trigger on active reading sessions (already translated at least 1 image or chapter URL)
        const hasActiveSession =
          mangaProcessedSrcs.size > 0 || MangaRenderer.getStats().renderedImages > 0;
        if (!hasActiveSession && !isChapterLikeUrl(window.location.href)) return;

        const state = await sendBackgroundMessage(ACTIONS.GET_STATE_FOR_URL, {
          url: window.location.href
        });
        const s = state?.settings;
        if (!s || s.extensionEnabled === false || s.readerType !== 'manga' || s.mangaPaused) return;
        if (!s.mangaAutoInfiniteScroll) return;
        if (!s.mangaAutoTranslateGemini) return;

        const imgs = MangaExtractor.extractChapterImages();
        const newImgs = imgs.filter(
          (item) => !mangaProcessedSrcs.has(item.src) && !MangaRenderer.hasOverlay(item.element)
        );
        if (newImgs.length === 0) return;

        lastMangaInfiniteTriggerAt = Date.now();
        await startMangaChapterTranslation({ onlyUntranslated: true });
      } catch (err) {
        console.warn('[NovelLens] Manga infinite scroll check skipped:', err);
      }
    }, delayMs);
  }

  function pickViewportChapterItems({ onlyUntranslated = true } = {}) {
    const vh = window.innerHeight || 800;
    const vCenter = vh / 2;
    const distToViewportCenter = (el) => {
      try {
        const r = el.getBoundingClientRect();
        if (r.top <= vCenter && r.bottom >= vCenter) return 0;
        return Math.min(Math.abs(r.top - vCenter), Math.abs(r.bottom - vCenter));
      } catch {
        return Number.POSITIVE_INFINITY;
      }
    };
    const isNearViewport = (el, padFactor = 0.7) => {
      try {
        const r = el.getBoundingClientRect();
        if (r.width === 0 && r.height === 0) return false;
        return r.bottom >= -vh * padFactor && r.top <= vh * (1 + padFactor);
      } catch {
        return false;
      }
    };

    // 1. Multi-chapter infinite scroll: find distinct leaf chapter containers (supports WebNovel .cha-content, Qidian, etc.)
    const rawBoxes = Array.from(document.querySelectorAll(INFINITE_CHAPTER_BOX_SELECTOR)).filter(
      (el) => el && !el.closest?.('#novellens-toolbar-host, nav, header, footer, aside')
    );

    // Keep only inner-most chapter boxes with real chapter content (>= 350 chars to ignore UI banners/comments!)
    const candidateBoxes = [];
    for (const box of rawBoxes) {
      const sub = Extractor.extractParagraphNodes(box);
      const allItems = prependChapterHeadingIfMissing(
        box,
        (sub.items || []).filter((it) => it?.element?.isConnected)
      );
      const allChars = allItems.reduce((sum, it) => sum + (it.text ? it.text.length : 0), 0);
      if (allItems.length >= 3 && allChars >= 350) {
        candidateBoxes.push({ box, allItems });
      }
    }
    const leafBoxes = candidateBoxes.filter(
      (a) => !candidateBoxes.some((b) => b.box !== a.box && a.box.contains(b.box))
    );

    if (leafBoxes.length >= 2) {
      // Pick the single chapter box closest to viewport (scrolling up OR down!) that still has untranslated text
      const nearCandidates = [];
      for (const { box, allItems } of leafBoxes) {
        if (!isNearViewport(box, 0.75)) continue;
        const targetItems = onlyUntranslated
          ? allItems.filter((it) => !Renderer.isElementTranslated(it.element))
          : allItems;
        const chars = targetItems.reduce((sum, it) => sum + (it.text ? it.text.length : 0), 0);
        if (targetItems.length >= 2 && chars >= 250) {
          nearCandidates.push({ dist: distToViewportCenter(box), items: targetItems });
        }
      }
      if (nearCandidates.length > 0) {
        nearCandidates.sort((a, b) => a.dist - b.dist);
        return nearCandidates[0].items;
      }
      // If all visible/nearby chapters are already translated, return [] so nothing gets re-translated!
      return onlyUntranslated ? [] : leafBoxes[0].allItems;
    }

    // 2. Single-container infinite scroll: respect chapter heading boundaries so we NEVER split mid-chapter or merge 2 chapters!
    const primary = Extractor.extractParagraphNodes(customContainer);
    const baseItems = (primary.items || []).filter((it) => it?.element?.isConnected);
    if (baseItems.length === 0) return [];

    // Locate the item closest to the viewport center inside baseItems
    const nearBase = baseItems.filter((it) => isNearViewport(it.element, 0.9));
    if (nearBase.length > 0 && baseItems.length > 30) {
      let anchorIdx = baseItems.indexOf(nearBase[0]);
      let bestDist = distToViewportCenter(nearBase[0].element);
      for (const cand of nearBase) {
        const d = distToViewportCenter(cand.element);
        if (d < bestDist) {
          bestDist = d;
          anchorIdx = baseItems.indexOf(cand);
        }
      }

      // Walk backward to the start of THIS chapter (nearest chapter heading) and forward to the NEXT chapter heading
      let chapStart = 0;
      for (let i = anchorIdx; i >= 0; i--) {
        if (isChapterHeadingItem(baseItems[i])) {
          chapStart = i;
          break;
        }
      }
      let chapEnd = baseItems.length;
      for (let i = anchorIdx + 1; i < baseItems.length; i++) {
        if (isChapterHeadingItem(baseItems[i])) {
          chapEnd = i;
          break;
        }
      }

      // Only use heading-bounded slice if headings actually partitioned the container into smaller chapters
      if (chapStart > 0 || chapEnd < baseItems.length) {
        const chapterSlice = baseItems.slice(chapStart, chapEnd);
        const result = onlyUntranslated
          ? chapterSlice.filter((it) => !Renderer.isElementTranslated(it.element))
          : chapterSlice;
        const resultChars = result.reduce((sum, it) => sum + (it.text ? it.text.length : 0), 0);
        return resultChars >= 250 ? result : [];
      }
    }

    const filtered = onlyUntranslated
      ? baseItems.filter((it) => !Renderer.isElementTranslated(it.element))
      : baseItems;

    // Fallback for giant heading-less container: cap around viewport cleanly
    const totalChars = filtered.reduce((sum, it) => sum + (it.text ? it.text.length : 0), 0);
    if (filtered.length > 45 || totalChars > 9000) {
      const nearItems = filtered.filter((it) => isNearViewport(it.element, 0.9));
      if (nearItems.length > 0) {
        const firstIdx = filtered.indexOf(nearItems[0]);
        const sliced = [];
        let accChars = 0;
        for (let i = Math.max(0, firstIdx); i < filtered.length && sliced.length < 45 && accChars < 9500; i++) {
          sliced.push(filtered[i]);
          accChars += filtered[i].text ? filtered[i].text.length : 0;
        }
        return sliced;
      }
      return [];
    }

    return filtered;
  }

  function scheduleInfiniteScrollCheck(delayMs = 1500) {
    clearTimeout(infiniteScrollTimer);
    infiniteScrollTimer = setTimeout(async () => {
      try {
        if (translating || ultraSending || ultraStreamingActive) {
          scheduleInfiniteScrollCheck(2500);
          return;
        }
        if (Date.now() - lastInfiniteTriggerAt < 4000) return;

        // Only auto-translate adjacent chapters on scroll after user has started translating on this page
        if (Renderer.getStats().translatedCount === 0) return;

        const state = await sendBackgroundMessage(ACTIONS.GET_STATE_FOR_URL, {
          url: window.location.href
        });
        const s = state?.settings;
        if (!s || s.extensionEnabled === false || s.webNovelPaused || s.readerType === 'manga') return;
        if (!s.autoTranslateInfiniteScroll) return;
        if (!s.autoTranslateGemini && !s.autoTranslateApi) return;

        const untranslated = pickViewportChapterItems({ onlyUntranslated: true });
        const newChars = untranslated.reduce((sum, it) => sum + (it.text ? it.text.length : 0), 0);

        if (untranslated.length === 0 || newChars < 120) return;

        lastInfiniteTriggerAt = Date.now();
        if (s.autoTranslateGemini) {
          await sendChapterToGeminiUltra({ onlyUntranslated: true, overrideItems: untranslated });
        } else if (s.autoTranslateApi) {
          await startTranslation({ onlyUntranslated: true, overrideItems: untranslated });
        }
      } catch (err) {
        console.warn('[NovelLens] Infinite scroll check skipped:', err);
      }
    }, delayMs);
  }

  window.addEventListener(
    'scroll',
    () => {
      if (cachedState?.settings?.autoTranslateInfiniteScroll && Renderer.getStats().translatedCount > 0) {
        scheduleInfiniteScrollCheck(1200);
      }
    },
    { passive: true }
  );

  if (document.body && typeof MutationObserver !== 'undefined') {
    const scrollObserver = new MutationObserver((mutations) => {
      let sawNovelMutation = false;
      let sawMangaMutation = false;
      for (const m of mutations) {
        const target = m.target;
        if (
          target &&
          target.nodeType === Node.ELEMENT_NODE &&
          (target.id === 'novellens-toolbar-host' ||
            target.id === 'novellens-manga-overlay-layer' ||
            target.closest?.('#novellens-toolbar-host') ||
            target.classList?.contains('nl-bilingual-block') ||
            target.classList?.contains('nl-manga-canvas'))
        ) {
          continue;
        }
        if (m.type === 'attributes') {
          if (target?.tagName === 'IMG') {
            sawMangaMutation = true;
          }
          continue;
        }
        if (m.addedNodes && m.addedNodes.length > 0) {
          sawNovelMutation = true;
          for (const node of m.addedNodes) {
            if (node.nodeType === Node.ELEMENT_NODE && (node.tagName === 'IMG' || node.querySelector?.('img'))) {
              sawMangaMutation = true;
              break;
            }
          }
        }
      }
      if (sawNovelMutation) scheduleInfiniteScrollCheck();
      if (sawMangaMutation) scheduleMangaInfiniteScrollCheck(1200);
    });
    scrollObserver.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['src', 'data-src', 'data-original', 'data-lazy-src']
    });
  }

  // Passive scroll watcher for native loading="lazy" manga images that decode on scroll without DOM mutation
  let lastScrollProbeAt = 0;
  window.addEventListener(
    'scroll',
    () => {
      if (cachedState?.settings?.readerType !== 'manga') return;
      const now = Date.now();
      if (now - lastScrollProbeAt < 900) return;
      lastScrollProbeAt = now;
      scheduleMangaInfiniteScrollCheck(900);
    },
    { passive: true }
  );

  // Listen to messages from Popup / Service Worker
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    const { action } = message || {};

    switch (action) {
      case ACTIONS.CONTENT_PING:
        sendResponse({ ok: true, loaded: true });
        return false;

      case ACTIONS.CONTENT_GET_STATUS: {
        const stats = Renderer.getStats();
        const mangaStats = MangaRenderer ? MangaRenderer.getStats() : { renderedImages: 0, overlaysVisible: true };
        const mangaImageCount = MangaExtractor ? MangaExtractor.extractChapterImages().length : 0;
        sendResponse({
          ok: true,
          data: {
            translating,
            mangaTranslating,
            mangaProgress,
            mangaImageCount,
            ...mangaStats,
            ...stats,
            progress: lastProgress,
            lastError,
            ttsPlaying: Boolean(window.NovelLensTtsPlayer?.getState()?.playing),
            ttsAutoContinuing: hasPendingTtsAutoContinue(),
            lastTranslationSource,
            guessedTitle: Extractor.guessPageNovelTitle(),
            pageUrl: window.location.href
          }
        });
        return false;
      }

      case ACTIONS.CONTENT_START_TRANSLATE: {
        if (cachedState?.settings?.readerType === 'manga') {
          startMangaChapterTranslation({ forceFresh: Boolean(message.forceFresh) });
          sendResponse({ ok: true, action: 'manga-started' });
          return false;
        }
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
        stopMangaTranslation();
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

      case ACTIONS.CONTENT_EXTRACT_FOR_GEMINI_ULTRA:
        sendChapterToGeminiUltra({
          forceFresh: Boolean(message.forceFresh),
          fromPopup: Boolean(message.fromPopup)
        })
          .then((data) => sendResponse({ ok: true, data }))
          .catch((err) => sendResponse({ ok: false, error: err.message }));
        return true;

      case ACTIONS.CONTENT_APPLY_ULTRA_TRANSLATION:
        if (message.fatal && message.error) {
          Toolbar.update({
            statusText: message.error,
            statusType: 'error',
            translating: false
          });
          sendResponse({ ok: false, error: message.error });
          return false;
        }
        applyUltraTranslationToPage(message.text, { streaming: Boolean(message.streaming) })
          .then((data) => sendResponse({ ok: true, data }))
          .catch((err) => sendResponse({ ok: false, error: err.message }));
        return true;

      case ACTIONS.CONTENT_START_MANGA_TRANSLATE:
        startMangaChapterTranslation({ forceFresh: Boolean(message.forceFresh) })
          .then((data) => sendResponse({ ok: true, data }))
          .catch((err) => sendResponse({ ok: false, error: err.message }));
        return true;

      case ACTIONS.CONTENT_STOP_MANGA_TRANSLATE:
        stopMangaTranslation();
        sendResponse({ ok: true });
        return false;

      case ACTIONS.CONTENT_TOGGLE_MANGA_OVERLAY: {
        const visible = toggleMangaOverlay();
        sendResponse({ ok: true, data: { visible } });
        return false;
      }

      case ACTIONS.CONTENT_CLEAR_MANGA_OVERLAY:
        MangaRenderer?.clearAll();
        sendResponse({ ok: true });
        return false;

      case ACTIONS.CONTENT_APPLY_MANGA_BATCH:
        applyMangaBatchFromBackground(message)
          .then(() => sendResponse({ ok: true }))
          .catch((err) => sendResponse({ ok: false, error: err.message }));
        return true;

      case ACTIONS.CONTENT_TRANSLATE_SINGLE_IMAGE: {
        const targetUrl = message.srcUrl;
        if (targetUrl) {
          const allImgs = Array.from(document.querySelectorAll('img'));
          const matched = allImgs.filter((img) => {
            const resolved = MangaExtractor ? MangaExtractor.resolveImageSrc(img) : img.currentSrc || img.src;
            return resolved === targetUrl || img.src === targetUrl || img.currentSrc === targetUrl;
          });
          if (matched.length > 0) {
            mangaSrcToElements.set(targetUrl, matched);
          }
          Toolbar.update({
            status: 'translating',
            progressText: 'Đang dịch lại riêng ảnh vừa chọn...'
          });
          sendBackgroundMessage(ACTIONS.START_MANGA_CHAPTER_JOB, {
            pageUrl: window.location.href,
            pageTitle: document.title || '',
            domHints: getPageHintsSafe(),
            imageUrls: [targetUrl],
            forceFresh: true,
            singleImageOnly: true
          }).catch((err) => {
            Toolbar.update({ status: 'error', errorText: err.message });
          });
        }
        sendResponse({ ok: true });
        return false;
      }

      case ACTIONS.CONTENT_EXPORT_MANGA_CHAPTER: {
        const imgs = MangaExtractor ? MangaExtractor.extractChapterImages() : [];
        const fetchFn = async (src) => {
          const r = await sendBackgroundMessage(ACTIONS.FETCH_IMAGE_DATA_URL, {
            url: src,
            maxWidth: 960,
            quality: 0.85
          });
          return r?.dataUrl || null;
        };
        MangaRenderer.exportTranslatedChapter(imgs, fetchFn, document.title)
          .then((data) => sendResponse({ ok: true, data }))
          .catch((err) => sendResponse({ ok: false, error: err.message }));
        return true;
      }

      case ACTIONS.CONTENT_RESUME_POSITION: {
        const jumped = ReadingTracker
          ? ReadingTracker.scrollToPosition(
              message.lastPageIndex || 0,
              message.storyType || (cachedState?.settings?.readerType === 'manga' ? 'manga' : 'novel'),
              customContainer
            )
          : false;
        sendResponse({ ok: true, jumped });
        return false;
      }

      default:
        return false;
    }
  });
})();
