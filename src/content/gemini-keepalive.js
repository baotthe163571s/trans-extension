/**
 * NovelLens AI — Zero-Flicker Gemini Background Renderer Keep-Alive.
 * Runs at `document_start` in `world: "MAIN"` on `https://gemini.google.com/*`
 * BEFORE Angular / Zone.js caches `window.requestAnimationFrame` or subscribes to `visibilitychange`.
 *
 * Keeps Gemini streaming smoothly into the DOM even when its popup window is 100% occluded
 * behind the user's reading browser window (or inside an inactive tab) — ZERO window flashing!
 */
(() => {
  if (window.__NOVELLENS_RAF_KEEPALIVE__) return;
  window.__NOVELLENS_RAF_KEEPALIVE__ = true;

  const origRAF = window.requestAnimationFrame.bind(window);
  const origCancelRAF = window.cancelAnimationFrame.bind(window);
  const origHiddenDesc = Object.getOwnPropertyDescriptor(Document.prototype, 'hidden');
  const origVisDesc = Object.getOwnPropertyDescriptor(Document.prototype, 'visibilityState');

  const isNativelyHidden = () => {
    try {
      if (origHiddenDesc && typeof origHiddenDesc.get === 'function') {
        return Boolean(origHiddenDesc.get.call(document));
      }
      if (origVisDesc && typeof origVisDesc.get === 'function') {
        return origVisDesc.get.call(document) === 'hidden';
      }
    } catch {
      // ignore
    }
    return false;
  };

  window.__nlIsNativelyHidden = isNativelyHidden;

  // Present document as continuously visible so Angular/Wiz never pauses streaming DOM updates
  try {
    Object.defineProperty(document, 'hidden', {
      configurable: true,
      get: () => false
    });
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => 'visible'
    });
  } catch {
    // non-fatal
  }

  // Swallow `visibilitychange` transitions into hidden state before Gemini's listeners receive them
  const blockHiddenEvent = (e) => {
    if (isNativelyHidden()) {
      e.stopImmediatePropagation();
    }
  };
  document.addEventListener('visibilitychange', blockHiddenEvent, true);
  window.addEventListener('visibilitychange', blockHiddenEvent, true);

  let nextId = 1;
  const pending = new Map(); // id -> { id, cb, done, nativeId, timerId }

  const runEntry = (entry) => {
    if (!entry || entry.done) return false;
    entry.done = true;
    pending.delete(entry.id);
    if (entry.timerId) {
      clearTimeout(entry.timerId);
      entry.timerId = 0;
    }
    if (entry.nativeId) {
      try {
        origCancelRAF(entry.nativeId);
      } catch {
        // ignore
      }
      entry.nativeId = 0;
    }
    try {
      entry.cb(performance.now());
    } catch (err) {
      setTimeout(() => {
        throw err;
      }, 0);
    }
    return true;
  };

  window.requestAnimationFrame = function patchedRequestAnimationFrame(cb) {
    if (typeof cb !== 'function') return 0;
    const id = nextId++;
    const entry = { id, cb, done: false, nativeId: 0, timerId: 0 };
    pending.set(id, entry);

    entry.nativeId = origRAF(() => runEntry(entry));

    if (isNativelyHidden()) {
      entry.timerId = setTimeout(() => runEntry(entry), 50);
    }
    return id;
  };

  window.cancelAnimationFrame = function patchedCancelAnimationFrame(id) {
    const entry = pending.get(id);
    if (!entry) {
      try {
        origCancelRAF(id);
      } catch {
        // ignore
      }
      return;
    }
    entry.done = true;
    pending.delete(id);
    if (entry.timerId) {
      clearTimeout(entry.timerId);
      entry.timerId = 0;
    }
    if (entry.nativeId) {
      try {
        origCancelRAF(entry.nativeId);
      } catch {
        // ignore
      }
      entry.nativeId = 0;
    }
  };

  // Drained every ~250-300ms directly by Service Worker (immune to Chrome occluded-window throttling!)
  window.__nlFlushHiddenRaf = function flushHiddenRaf(maxPasses = 4) {
    let flushed = 0;
    for (let pass = 0; pass < maxPasses; pass++) {
      if (pending.size === 0) break;
      const batch = Array.from(pending.values());
      for (const entry of batch) {
        if (runEntry(entry)) {
          flushed++;
        }
      }
    }
    return {
      flushed,
      remaining: pending.size,
      nativelyHidden: isNativelyHidden()
    };
  };
})();
