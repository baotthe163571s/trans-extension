/**
 * NovelLens AI — Lossless DOM Translation Renderer.
 * Supports instantaneous switching between:
 *  - 'replace': Replaces original text inline (double-click any paragraph to peek original!)
 *  - 'bilingual': Keeps original paragraph and displays translated block cleanly underneath
 *  - original restore: Restores untouched DOM state
 */
(() => {
  window.NovelLens = window.NovelLens || {};

  // Stores state for each translated paragraph element
  const records = new Map(); // element -> { originalHTML, originalText, translatedText, bilingualNode, showingPeek }
  let currentMode = 'replace';
  let isShowingTranslation = false;

  function setBatchLoading(elements, loading) {
    for (const el of elements) {
      if (!el || !el.isConnected) continue;
      if (loading) {
        el.classList.add('nl-translating');
      } else {
        el.classList.remove('nl-translating');
      }
    }
  }

  function attachPeekHandler(el) {
    if (el.dataset.nlPeekBound === '1') return;
    el.dataset.nlPeekBound = '1';
    el.addEventListener('dblclick', (e) => {
      if (!isShowingTranslation || currentMode !== 'replace') return;
      const rec = records.get(el);
      if (!rec) return;
      // Avoid toggling if user is selecting a word with double click while holding alt/meta
      if (e.altKey || e.metaKey) return;

      rec.showingPeek = !rec.showingPeek;
      if (rec.showingPeek) {
        el.innerHTML = rec.originalHTML;
        el.classList.add('nl-peek-original');
        el.title = 'Đang xem bản gốc — Nhấp đúp lần nữa để quay lại bản dịch';
      } else {
        el.textContent = rec.translatedText;
        el.classList.remove('nl-peek-original');
        el.title = 'Nhấp đúp để xem nhanh câu gốc';
      }
    });
  }

  function applySingleRecord(el, rec, mode) {
    if (!el || !el.isConnected) return;

    // Remove existing bilingual sibling if any
    if (rec.bilingualNode && rec.bilingualNode.isConnected) {
      rec.bilingualNode.remove();
      rec.bilingualNode = null;
    }

    el.classList.remove('nl-translating', 'nl-peek-original');
    rec.showingPeek = false;

    if (mode === 'replace') {
      el.textContent = rec.translatedText;
      if (rec.translatedText.includes('\n')) {
        el.style.whiteSpace = 'pre-line';
      }
      el.classList.add('nl-replaced');
      el.title = 'Nhấp đúp để xem nhanh câu gốc';
      attachPeekHandler(el);
    } else if (mode === 'bilingual') {
      el.innerHTML = rec.originalHTML;
      el.classList.remove('nl-replaced');
      el.removeAttribute('title');

      const block = document.createElement(el.tagName === 'SPAN' ? 'span' : 'div');
      block.className = 'nl-bilingual-block';
      block.textContent = rec.translatedText;
      if (rec.translatedText.includes('\n')) {
        block.style.whiteSpace = 'pre-line';
      }
      el.insertAdjacentElement('afterend', block);
      rec.bilingualNode = block;
    }
  }

  /**
   * Registers and renders a newly translated paragraph.
   */
  function renderTranslation(el, translatedText, mode = currentMode) {
    if (!el || !el.isConnected || !translatedText) return;
    currentMode = mode;
    isShowingTranslation = true;

    let rec = records.get(el);
    if (!rec) {
      rec = {
        originalHTML: el.innerHTML,
        originalText: (el.innerText || '').trim(),
        translatedText,
        bilingualNode: null,
        showingPeek: false
      };
      records.set(el, rec);
    } else {
      rec.translatedText = translatedText;
    }

    applySingleRecord(el, rec, mode);
  }

  /**
   * Switches display mode across all translated paragraphs instantly (0 API calls).
   */
  function setDisplayMode(mode) {
    currentMode = mode === 'bilingual' ? 'bilingual' : 'replace';
    if (!isShowingTranslation) return;
    for (const [el, rec] of records.entries()) {
      applySingleRecord(el, rec, currentMode);
    }
  }

  /**
   * Restores all translated paragraphs back to their original DOM HTML.
   * Keeps the translated records cached in memory so re-showing is instant!
   */
  function restoreOriginal({ clearMemory = false } = {}) {
    isShowingTranslation = false;
    for (const [el, rec] of records.entries()) {
      if (rec.bilingualNode && rec.bilingualNode.isConnected) {
        rec.bilingualNode.remove();
        rec.bilingualNode = null;
      }
      if (el && el.isConnected) {
        el.innerHTML = rec.originalHTML;
        el.classList.remove('nl-replaced', 'nl-translating', 'nl-peek-original');
        el.removeAttribute('title');
      }
      rec.showingPeek = false;
    }
    if (clearMemory) {
      records.clear();
    }
  }

  /**
   * Re-applies already translated paragraphs stored in memory without calling Gemini API.
   */
  function reapplyCachedTranslations(mode = currentMode) {
    if (records.size === 0) return false;
    currentMode = mode;
    isShowingTranslation = true;
    for (const [el, rec] of records.entries()) {
      applySingleRecord(el, rec, currentMode);
    }
    return true;
  }

  function isElementTranslated(el) {
    return Boolean(el && records.has(el));
  }

  function getRecord(el) {
    if (!el) return null;
    const rec = records.get(el);
    if (!rec) return null;
    return {
      originalText: rec.originalText,
      translatedText: rec.translatedText
    };
  }

  function getStats() {
    return {
      translatedCount: records.size,
      isShowingTranslation,
      currentMode
    };
  }

  window.NovelLens.Renderer = {
    setBatchLoading,
    renderTranslation,
    setDisplayMode,
    restoreOriginal,
    reapplyCachedTranslations,
    isElementTranslated,
    getRecord,
    getStats
  };
})();
