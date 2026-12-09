import test from 'node:test';
import assert from 'node:assert/strict';

import { installHiddenRafKeepAlive } from '../src/shared/hidden-raf-patch.js';

test('installHiddenRafKeepAlive flushes occluded rAF callbacks exactly once and preserves cancelAnimationFrame', () => {
  // Build a minimal isolated browser-like global environment simulating an occluded Chrome popup window
  let nativeHidden = true;
  const nativeRafCallbacks = new Map();
  let nextNativeId = 100;

  function FakeDocument() {}
  Object.defineProperty(FakeDocument.prototype, 'hidden', {
    configurable: true,
    get() {
      return nativeHidden;
    }
  });
  Object.defineProperty(FakeDocument.prototype, 'visibilityState', {
    configurable: true,
    get() {
      return nativeHidden ? 'hidden' : 'visible';
    }
  });

  const fakeDoc = new FakeDocument();
  const fakeWin = {
    requestAnimationFrame(cb) {
      const id = nextNativeId++;
      nativeRafCallbacks.set(id, cb);
      return id;
    },
    cancelAnimationFrame(id) {
      nativeRafCallbacks.delete(id);
    }
  };

  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const prevDocumentCtor = globalThis.Document;

  globalThis.window = fakeWin;
  globalThis.document = fakeDoc;
  globalThis.Document = FakeDocument;

  try {
    const initRes = installHiddenRafKeepAlive();
    assert.equal(initRes.installed, true);
    assert.equal(initRes.nativelyHidden, true);

    // Gemini sees document as visible while Service Worker still inspects true native occlusion state
    assert.equal(fakeDoc.hidden, false);
    assert.equal(fakeDoc.visibilityState, 'visible');
    assert.equal(fakeWin.__nlIsNativelyHidden(), true);

    // Queue two callbacks and cancel the second one
    let callsA = 0;
    let callsB = 0;
    let chainedCalls = 0;

    fakeWin.requestAnimationFrame(() => {
      callsA++;
      // Chained rAF inside Angular renderer should also flush cleanly on next pass
      fakeWin.requestAnimationFrame(() => {
        chainedCalls++;
      });
    });
    const idB = fakeWin.requestAnimationFrame(() => {
      callsB++;
    });
    fakeWin.cancelAnimationFrame(idB);

    // Native rAF is frozen (occluded popup) -> Service Worker flushes directly!
    const flushRes = fakeWin.__nlFlushHiddenRaf(3);
    assert.equal(flushRes.flushed, 2);
    assert.equal(callsA, 1);
    assert.equal(chainedCalls, 1);
    assert.equal(callsB, 0);

    // Even if native rAF wakes up later, already-flushed callbacks MUST NOT execute twice
    for (const cb of Array.from(nativeRafCallbacks.values())) {
      cb(performance.now());
    }
    assert.equal(callsA, 1);
    assert.equal(chainedCalls, 1);

    // Idempotent second call
    const secondInit = installHiddenRafKeepAlive();
    assert.equal(secondInit.alreadyActive, true);
  } finally {
    globalThis.window = prevWindow;
    globalThis.document = prevDocument;
    globalThis.Document = prevDocumentCtor;
  }
});
