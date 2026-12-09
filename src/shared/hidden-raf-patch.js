/**
 * Self-contained MAIN-world patch injected into `gemini.google.com` tabs so that
 * Chrome Native Window Occlusion (occluded popup windows or background tabs on Windows/macOS)
 * never freezes Gemini's requestAnimationFrame streaming paint loop.
 *
 * IMPORTANT: `installHiddenRafKeepAlive` MUST remain 100% self-contained (zero outer closures)
 * because it is serialized directly by `chrome.scripting.executeScript({ world: 'MAIN', func })`.
 */

export function installHiddenRafKeepAlive() {
  if (window.__NOVELLENS_RAF_KEEPALIVE__) {
    return { installed: true, alreadyActive: true };
  }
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

  // Expose native occlusion state for NovelLens Service Worker diagnostics
  window.__nlIsNativelyHidden = isNativelyHidden;

  // Present document as visible to Gemini's Angular/Wiz renderer so it doesn't pause DOM streaming updates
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
    // Non-fatal if environment locks Document properties
  }

  // Swallow visibilitychange transitions while natively occluded so Gemini's listeners don't pause UI updates
  if (typeof document.addEventListener === 'function') {
    const blockHiddenEvent = (e) => {
      if (isNativelyHidden() && typeof e?.stopImmediatePropagation === 'function') {
        e.stopImmediatePropagation();
      }
    };
    document.addEventListener('visibilitychange', blockHiddenEvent, true);
    if (typeof window.addEventListener === 'function') {
      window.addEventListener('visibilitychange', blockHiddenEvent, true);
    }
  }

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
      // Preserve standard browser error reporting without breaking other queued frames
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

    // Always register native rAF (instant 60fps when visible)
    entry.nativeId = origRAF(() => runEntry(entry));

    // When occluded/hidden, also schedule a timer backup so frames still run without waiting for vsync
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

  // Called every ~250-300ms directly by NovelLens Service Worker (unthrottled even in occluded/background tabs!)
  window.__nlFlushHiddenRaf = function flushHiddenRaf(maxPasses = 3) {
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

  return { installed: true, alreadyActive: false, nativelyHidden: isNativelyHidden() };
}
