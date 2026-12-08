/**
 * NovelLens AI Phase 2 — Debounced, Zero-Jank Reading Progress Tracker & Smooth Resume Helper.
 * Strictly dormant in Guest Mode (!auth.loggedIn); activates only for authenticated Members.
 */
(() => {
  window.NovelLens = window.NovelLens || {};

  const DEBOUNCE_MS = 2500;
  const COMPLETE_RATIO = 0.85;

  let active = false;
  let currentReaderType = 'novel';
  let currentContainer = null;
  let onSyncCallback = null;
  let debounceTimer = null;
  let rafScheduled = false;
  let lastSyncedKey = '';
  let lastSyncedUrl = '';

  function getTrackedElements() {
    const NL = window.NovelLens || {};
    if (currentReaderType === 'manga' && NL.MangaExtractor?.extractChapterImages) {
      return NL.MangaExtractor.extractChapterImages().map((it) => it.element).filter(Boolean);
    }
    if (NL.Extractor?.extractParagraphNodes) {
      const extracted = NL.Extractor.extractParagraphNodes(currentContainer);
      return (extracted?.items || []).map((it) => it.element).filter(Boolean);
    }
    return [];
  }

  function computeVisibleProgress() {
    const els = getTrackedElements();
    if (els.length === 0) return null;

    const viewportH = window.innerHeight || 800;
    const thresholdY = viewportH * 0.65;
    let highestVisibleIdx = 0;

    for (let i = 0; i < els.length; i++) {
      const rect = els[i].getBoundingClientRect();
      if (rect.height === 0 && rect.width === 0) continue;
      if (rect.top <= thresholdY) {
        highestVisibleIdx = i;
      } else {
        break;
      }
    }

    const ratio = (highestVisibleIdx + 1) / els.length;
    const isCompleted = ratio >= COMPLETE_RATIO || highestVisibleIdx >= els.length - 1;
    return {
      lastPageIndex: highestVisibleIdx,
      total: els.length,
      isCompleted
    };
  }

  function flushProgress() {
    if (!active || typeof onSyncCallback !== 'function') return;
    const url = window.location.href;
    if (url !== lastSyncedUrl) {
      lastSyncedUrl = url;
      lastSyncedKey = '';
    }

    const progress = computeVisibleProgress();
    if (!progress || progress.total < 2) return;

    const key = `${progress.lastPageIndex}|${progress.isCompleted ? 1 : 0}`;
    if (key === lastSyncedKey) return;
    lastSyncedKey = key;

    try {
      onSyncCallback(progress);
    } catch {
      // Never break host page scroll
    }
  }

  function handleScroll() {
    if (!active || rafScheduled) return;
    rafScheduled = true;
    window.requestAnimationFrame(() => {
      rafScheduled = false;
      clearTimeout(debounceTimer);
      debounceTimer = setTimeout(flushProgress, DEBOUNCE_MS);
    });
  }

  function stop() {
    if (active) {
      window.removeEventListener('scroll', handleScroll);
    }
    active = false;
    clearTimeout(debounceTimer);
    debounceTimer = null;
    rafScheduled = false;
    lastSyncedKey = '';
  }

  function configure({ enabled = false, readerType = 'novel', customContainer = null, onSync = null } = {}) {
    currentReaderType = readerType === 'manga' ? 'manga' : 'novel';
    currentContainer = customContainer || null;
    onSyncCallback = typeof onSync === 'function' ? onSync : null;

    if (!enabled) {
      stop();
      return;
    }

    if (window.location.href !== lastSyncedUrl) {
      lastSyncedUrl = window.location.href;
      lastSyncedKey = '';
    }

    if (!active) {
      active = true;
      window.addEventListener('scroll', handleScroll, { passive: true });
    }
  }

  function scrollToPosition(lastPageIndex = 0, storyType = 'novel', customContainer = null) {
    const prevType = currentReaderType;
    const prevContainer = currentContainer;
    currentReaderType = storyType === 'manga' ? 'manga' : 'novel';
    currentContainer = customContainer || currentContainer;

    const els = getTrackedElements();
    currentReaderType = prevType;
    currentContainer = prevContainer;

    if (els.length === 0) return false;
    const safeIdx = Math.max(0, Math.min(els.length - 1, Number(lastPageIndex) || 0));
    const target = els[safeIdx];
    if (!target || typeof target.scrollIntoView !== 'function') return false;

    target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    const prevOutline = target.style.outline;
    const prevOffset = target.style.outlineOffset;
    target.style.outline = '2px solid #f59e0b';
    target.style.outlineOffset = '4px';
    setTimeout(() => {
      target.style.outline = prevOutline;
      target.style.outlineOffset = prevOffset;
    }, 1600);
    return true;
  }

  window.NovelLens.ReadingTracker = {
    configure,
    stop,
    scrollToPosition
  };
})();
