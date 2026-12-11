/**
 * NovelLens AI — Dual-Engine AI Voice Reader (TTS Player) for Web Novels.
 * - Engine 1: Edge Neural TTS (vi-VN-NamMinhNeural / vi-VN-HoaiMyNeural — review style)
 *   via Background Service Worker proxy with next-paragraph prefetching.
 * - Engine 2: Browser Web Speech API (window.speechSynthesis) automatic fallback & offline mode.
 */

(function initNovelLensTtsPlayer() {
  if (window.NovelLensTtsPlayer) return;

  const TTS_VOICES = [
    { id: 'vi-VN-NamMinhNeural', label: 'Nam Minh (Review Nam)' },
    { id: 'vi-VN-HoaiMyNeural', label: 'Hoài My (Review Nữ)' },
    { id: 'browser', label: 'Trình duyệt (0 server)' }
  ];

  let items = []; // [{ element, text }]
  let currentIndex = 0;
  let playing = false;
  let paused = false;
  let voice = 'vi-VN-NamMinhNeural';
  let rate = 1.15;
  let engineUsed = 'edge';
  let playToken = 0;
  let currentAudio = null;
  let activeElement = null;
  let onStateChange = null;
  const prefetchCache = new Map(); // `${voice}|${rate}|${index}` -> Promise<string|null>

  function emitState(extra = {}) {
    onStateChange?.({
      playing,
      paused,
      index: currentIndex,
      total: items.length,
      voice,
      rate,
      engineUsed,
      ...extra
    });
  }

  function clearHighlight() {
    if (activeElement) {
      activeElement.classList.remove('nl-tts-speaking');
      activeElement = null;
    }
  }

  function highlightElement(el) {
    clearHighlight();
    if (!el || !el.isConnected) return;
    activeElement = el;
    el.classList.add('nl-tts-speaking');
    try {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    } catch {
      // ignore
    }
  }

  function cleanSpokenText(raw) {
    return String(raw || '')
      .replace(/^\[P\d+\]\s*/i, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function extractCurrentParagraphText(el, fallbackText = '') {
    if (!el || !el.isConnected) return cleanSpokenText(fallbackText);
    const transChild = el.querySelector('.nl-bilingual-trans');
    if (transChild) return cleanSpokenText(transChild.innerText || transChild.textContent);
    return cleanSpokenText(el.innerText || el.textContent || fallbackText);
  }

  function stopAudioOnly() {
    if (currentAudio) {
      try {
        currentAudio.pause();
        currentAudio.src = '';
      } catch {
        // ignore
      }
      currentAudio = null;
    }
    try {
      window.speechSynthesis?.cancel();
    } catch {
      // ignore
    }
  }

  function requestEdgeAudio(text) {
    return new Promise((resolve) => {
      if (!chrome?.runtime?.sendMessage) {
        resolve(null);
        return;
      }
      chrome.runtime.sendMessage(
        {
          action: 'TTS_SYNTHESIZE',
          payload: { text, voice, rate, pitch: voice === 'vi-VN-NamMinhNeural' ? -2 : 0 }
        },
        (res) => {
          if (chrome.runtime.lastError || !res?.ok || !res.data?.audioDataUrl) {
            resolve(null);
            return;
          }
          resolve(res.data.audioDataUrl);
        }
      );
    });
  }

  function getOrFetchEdgeAudio(index) {
    if (voice === 'browser' || index < 0 || index >= items.length) return Promise.resolve(null);
    const text = extractCurrentParagraphText(items[index].element, items[index].text);
    if (!text) return Promise.resolve(null);
    const key = `${voice}|${rate}|${index}`;
    if (!prefetchCache.has(key)) {
      if (prefetchCache.size > 12) {
        const firstKey = prefetchCache.keys().next().value;
        prefetchCache.delete(firstKey);
      }
      prefetchCache.set(key, requestEdgeAudio(text));
    }
    return prefetchCache.get(key);
  }

  function pickBestBrowserVoice() {
    const voices = window.speechSynthesis?.getVoices?.() || [];
    const wantMale = voice === 'vi-VN-NamMinhNeural';
    const viVoices = voices.filter((v) => /^vi/i.test(v.lang));
    if (viVoices.length > 0) {
      const preferred = viVoices.find((v) =>
        wantMale ? /namminh|male|nam/i.test(v.name) : /hoaimy|female|nu/i.test(v.name)
      );
      return preferred || viVoices[0];
    }
    return voices[0] || null;
  }

  function speakViaBrowser(text, token) {
    return new Promise((resolve) => {
      if (!window.speechSynthesis || typeof SpeechSynthesisUtterance === 'undefined') {
        resolve(false);
        return;
      }
      try {
        window.speechSynthesis.cancel();
        const utter = new SpeechSynthesisUtterance(text);
        utter.lang = 'vi-VN';
        utter.rate = Math.max(0.5, Math.min(2.0, Number(rate) || 1.15));
        const chosen = pickBestBrowserVoice();
        if (chosen) utter.voice = chosen;
        utter.onend = () => resolve(token === playToken);
        utter.onerror = () => resolve(false);
        engineUsed = 'browser';
        emitState();
        window.speechSynthesis.speak(utter);
      } catch {
        resolve(false);
      }
    });
  }

  function playDataUrlAudio(dataUrl, token) {
    return new Promise((resolve) => {
      try {
        const audio = new Audio(dataUrl);
        currentAudio = audio;
        audio.onended = () => {
          if (currentAudio === audio) currentAudio = null;
          resolve(token === playToken);
        };
        audio.onerror = () => {
          if (currentAudio === audio) currentAudio = null;
          resolve(false);
        };
        engineUsed = 'edge';
        emitState();
        const p = audio.play();
        if (p && typeof p.catch === 'function') {
          p.catch(() => resolve(false));
        }
      } catch {
        resolve(false);
      }
    });
  }

  async function playFromIndex(startIdx) {
    const token = ++playToken;
    stopAudioOnly();
    playing = true;
    paused = false;
    currentIndex = Math.max(0, Math.min(startIdx, items.length - 1));
    emitState();

    while (token === playToken && currentIndex < items.length) {
      const item = items[currentIndex];
      const text = extractCurrentParagraphText(item?.element, item?.text);
      if (!text) {
        currentIndex++;
        continue;
      }

      highlightElement(item.element);
      emitState();

      // Prefetch next paragraph in parallel while current plays
      if (voice !== 'browser' && currentIndex + 1 < items.length) {
        getOrFetchEdgeAudio(currentIndex + 1).catch(() => {});
      }

      let ok = false;
      if (voice !== 'browser') {
        const audioUrl = await getOrFetchEdgeAudio(currentIndex);
        if (token !== playToken) return;
        if (audioUrl) {
          ok = await playDataUrlAudio(audioUrl, token);
        }
      }

      if (token !== playToken) return;
      if (!ok) {
        await speakViaBrowser(text, token);
      }

      if (token !== playToken) return;
      currentIndex++;
    }

    if (token === playToken) {
      playing = false;
      paused = false;
      clearHighlight();
      emitState({ finished: true });
    }
  }

  window.NovelLensTtsPlayer = {
    VOICES: TTS_VOICES,

    setStateListener(fn) {
      onStateChange = typeof fn === 'function' ? fn : null;
    },

    getState() {
      return { playing, paused, index: currentIndex, total: items.length, voice, rate, engineUsed };
    },

    setVoice(nextVoice) {
      voice = String(nextVoice || 'vi-VN-NamMinhNeural');
      prefetchCache.clear();
      if (playing && !paused) {
        playFromIndex(currentIndex);
      } else {
        emitState();
      }
    },

    setRate(nextRate) {
      const num = Number(nextRate);
      rate = Number.isFinite(num) ? Math.max(0.7, Math.min(1.8, num)) : 1.15;
      prefetchCache.clear();
      if (playing && !paused) {
        playFromIndex(currentIndex);
      } else {
        emitState();
      }
    },

    start(paragraphItems = [], startIdx = 0) {
      items = Array.isArray(paragraphItems) ? paragraphItems.filter((it) => it && (it.element || it.text)) : [];
      prefetchCache.clear();
      if (items.length === 0) {
        playing = false;
        paused = false;
        emitState();
        return false;
      }
      playFromIndex(startIdx);
      return true;
    },

    togglePause() {
      if (!playing) return;
      if (paused) {
        paused = false;
        if (currentAudio) {
          currentAudio.play().catch(() => {});
        } else {
          window.speechSynthesis?.resume?.();
        }
      } else {
        paused = true;
        if (currentAudio) {
          currentAudio.pause();
        } else {
          window.speechSynthesis?.pause?.();
        }
      }
      emitState();
    },

    prev() {
      if (items.length === 0) return;
      playFromIndex(Math.max(0, currentIndex - 1));
    },

    next() {
      if (items.length === 0) return;
      playFromIndex(Math.min(items.length - 1, currentIndex + 1));
    },

    stop() {
      playToken++;
      playing = false;
      paused = false;
      stopAudioOnly();
      clearHighlight();
      prefetchCache.clear();
      emitState();
    }
  };
})();
