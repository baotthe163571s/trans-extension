/**
 * NovelLens AI — Multi-Engine AI Voice Reader (TTS Player) for Web Novels.
 * - Splits chapters/long paragraphs into natural spoken sentences with punctuation pauses
 * - Engine 1: Official Gemini 2.5 Flash Expressive TTS (when Gemini API Key is set)
 * - Engine 2: Edge Neural TTS via Bridge Server
 * - Engine 3: Browser Web Speech API (window.speechSynthesis) automatic fallback
 * - Live playbackRate adjustment (NEVER restarts chapter on speed change)
 * - Instant voice switch even when paused (voiceDirty applied on resume)
 */

(function initNovelLensTtsPlayer() {
  if (window.NovelLensTtsPlayer) return;

  const TTS_VOICES = [
    { id: 'vi-VN-NamMinhNeural', label: 'Nam Minh (Review Nam)' },
    { id: 'vi-VN-HoaiMyNeural', label: 'Hoài My (Review Nữ)' },
    { id: 'browser', label: 'Trình duyệt (0 server)' }
  ];

  let queue = []; // [{ element, text, pauseAfterMs }]
  let currentIndex = 0;
  let playing = false;
  let paused = false;
  let voiceDirty = false;
  let voice = 'vi-VN-NamMinhNeural';
  let rate = 1.15;
  let voiceVolume = 100; // 0..100
  let loading = false;
  let engineUsed = 'edge'; // 'vieneu-gpu' | 'custom-tts' | 'gemini' | 'google-tts' | 'edge' | 'browser'
  let playToken = 0;
  let currentAudio = null;
  let activeElement = null;
  let onStateChange = null;
  const prefetchCache = new Map(); // `${voice}|${index}` -> Promise<{ audioDataUrl, engine }|null>

  function emitState(extra = {}) {
    onStateChange?.({
      playing,
      paused,
      loading,
      index: currentIndex,
      total: queue.length,
      voice,
      rate,
      voiceVolume,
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
    if (el === activeElement) return;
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

  function computePauseMs(text, isParagraphEnd) {
    if (isParagraphEnd) return 420;
    if (/[…]{1}|\.{3}["”']?$/.test(text)) return 360;
    if (/[!?]["”']?$/.test(text)) return 300;
    if (/\."?$/.test(text)) return 240;
    return 180;
  }

  function splitTextIntoSentences(rawText, maxChars = 185) {
    const cleaned = String(rawText || '')
      .replace(/^\[P\d+\]\s*/gim, '')
      .replace(/[\u200B-\u200D\uFEFF]/g, '')
      .replace(/\u00A0/g, ' ')
      .replace(/\r\n/g, '\n')
      .trim();
    if (!cleaned) return [];

    const paragraphs = cleaned
      .split(/\n+/)
      .map((p) => p.replace(/\s+/g, ' ').trim())
      .filter(Boolean);

    const out = [];
    for (let pIdx = 0; pIdx < paragraphs.length; pIdx++) {
      const para = paragraphs[pIdx];
      const rawSentences = para.match(/[^.!?…]+(?:[.!?…]+["”'’)\]]*|$)/g) || [para];
      let buf = '';
      for (const raw of rawSentences) {
        const s = raw.trim();
        if (!s) continue;
        if (s.length > maxChars) {
          if (buf) {
            out.push({ text: buf, pauseAfterMs: computePauseMs(buf, false) });
            buf = '';
          }
          const subParts = s.split(/(?<=[,;:\-—])\s+/);
          let subBuf = '';
          for (const part of subParts) {
            if (subBuf && subBuf.length + 1 + part.length > maxChars) {
              out.push({ text: subBuf.trim(), pauseAfterMs: 180 });
              subBuf = part;
            } else {
              subBuf = subBuf ? `${subBuf} ${part}` : part;
            }
          }
          if (subBuf.trim()) {
            out.push({ text: subBuf.trim(), pauseAfterMs: computePauseMs(subBuf.trim(), false) });
          }
          continue;
        }
        if (buf && buf.length + 1 + s.length > maxChars) {
          out.push({ text: buf, pauseAfterMs: computePauseMs(buf, false) });
          buf = s;
        } else {
          buf = buf ? `${buf} ${s}` : s;
        }
      }
      if (buf) {
        const isLastPara = pIdx === paragraphs.length - 1;
        out.push({ text: buf, pauseAfterMs: computePauseMs(buf, !isLastPara) });
      }
    }
    return out;
  }

  function extractParagraphText(el, fallbackText = '') {
    if (!el || !el.isConnected) return String(fallbackText || '').trim();
    const transChild = el.querySelector('.nl-bilingual-trans');
    if (transChild) return String(transChild.innerText || transChild.textContent || '').trim();
    return String(el.innerText || el.textContent || fallbackText || '').trim();
  }

  function buildSentenceQueue(paragraphItems = [], { maxChars = 185, firstChunkMaxChars = 140 } = {}) {
    const result = [];
    let pendingText = '';
    let pendingElement = null;

    const flushPending = (pauseMs = 240) => {
      if (!pendingText.trim()) return;
      result.push({
        element: pendingElement,
        text: pendingText.trim(),
        pauseAfterMs: pauseMs
      });
      pendingText = '';
      pendingElement = null;
    };

    for (const item of paragraphItems) {
      if (!item || (!item.element && !item.text)) continue;
      const raw = extractParagraphText(item.element, item.text);
      const sentences = splitTextIntoSentences(raw, maxChars);
      for (let i = 0; i < sentences.length; i++) {
        const s = sentences[i];
        // Fast-Start Chunk 0: keep the very first chunk short (~140 chars) so playback begins 3x-4x faster!
        const activeLimit = result.length === 0 ? Math.min(maxChars, firstChunkMaxChars) : maxChars;
        if (maxChars >= 350) {
          if (pendingText && pendingText.length + 1 + s.text.length > activeLimit) {
            flushPending(100);
          }
          if (!pendingElement) pendingElement = item.element || null;
          pendingText = pendingText ? `${pendingText} ${s.text}` : s.text;
          // Flush chunk 0 immediately once it reaches a full first sentence (>= 45 chars)
          if (result.length === 0 && pendingText.length >= 45) {
            flushPending(100);
          }
        } else {
          const isLastInNode = i === sentences.length - 1;
          result.push({
            element: item.element || null,
            text: s.text,
            pauseAfterMs: isLastInNode ? Math.max(s.pauseAfterMs, 240) : s.pauseAfterMs
          });
        }
      }
    }
    flushPending(140);
    return result;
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

  function sleepInterruptible(ms, token) {
    return new Promise((resolve) => {
      const start = Date.now();
      const step = () => {
        if (token !== playToken) {
          resolve(false);
          return;
        }
        if (paused) {
          setTimeout(step, 80);
          return;
        }
        if (Date.now() - start >= ms) {
          resolve(true);
          return;
        }
        setTimeout(step, 40);
      };
      step();
    });
  }

  function requestRemoteAudio(text) {
    return new Promise((resolve) => {
      if (!chrome?.runtime?.sendMessage) {
        resolve(null);
        return;
      }
      chrome.runtime.sendMessage(
        {
          action: 'TTS_SYNTHESIZE',
          payload: { text, voice, rate: 1.0, pitch: voice === 'vi-VN-NamMinhNeural' ? -2 : 0 }
        },
        (res) => {
          if (chrome.runtime.lastError || !res?.ok || !res.data?.audioDataUrl) {
            resolve(null);
            return;
          }
          resolve({ audioDataUrl: res.data.audioDataUrl, engine: res.data.engine || 'edge' });
        }
      );
    });
  }

  function getOrFetchRemoteAudio(index) {
    if (voice === 'browser' || index < 0 || index >= queue.length) return Promise.resolve(null);
    const text = queue[index]?.text || '';
    if (!text) return Promise.resolve(null);
    const key = `${voice}|${index}`;
    if (!prefetchCache.has(key)) {
      if (prefetchCache.size > 14) {
        const firstKey = prefetchCache.keys().next().value;
        prefetchCache.delete(firstKey);
      }
      prefetchCache.set(key, requestRemoteAudio(text));
    }
    return prefetchCache.get(key);
  }

  function pickBestBrowserVoice() {
    const voices = window.speechSynthesis?.getVoices?.() || [];
    const wantMale = voice === 'vi-VN-NamMinhNeural';
    const viVoices = voices.filter((v) => /^vi/i.test(v.lang));
    if (viVoices.length > 0) {
      // 1. Prefer Microsoft Online Natural voices (Edge)
      const natural = viVoices.find((v) =>
        /online|natural/i.test(v.name) && (wantMale ? /namminh|male|nam/i.test(v.name) : /hoaimy|female|nu/i.test(v.name))
      );
      if (natural) return natural;
      const anyNatural = viVoices.find((v) => /online|natural/i.test(v.name));
      if (anyNatural) return anyNatural;
      // 2. Prefer Google Tiếng Việt over robotic offline Windows SAPI5 (Microsoft An)
      const googleVi = viVoices.find((v) => /google/i.test(v.name));
      if (googleVi) return googleVi;
      return viVoices[0];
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
        utter.rate = Math.max(0.7, Math.min(1.8, Number(rate) || 1.15));
        utter.volume = Math.max(0, Math.min(1, (Number(voiceVolume) || 0) / 100));
        utter.pitch = 1.0; // Always keep pitch=1.0 to avoid Windows SAPI5 word-chopping
        const voiceObj = pickBestBrowserVoice();
        if (voiceObj) utter.voice = voiceObj;
        utter.onend = () => resolve(token === playToken);
        utter.onerror = () => resolve(false);
        loading = false;
        engineUsed = 'browser';
        emitState();
        window.speechSynthesis.speak(utter);
      } catch {
        resolve(false);
      }
    });
  }

  function playDataUrlAudio(dataUrl, engine, token) {
    return new Promise((resolve) => {
      try {
        const audio = new Audio(dataUrl);
        audio.playbackRate = Math.max(0.7, Math.min(1.8, Number(rate) || 1.15));
        audio.volume = Math.max(0, Math.min(1, (Number(voiceVolume) || 0) / 100));
        currentAudio = audio;
        audio.onended = () => {
          if (currentAudio === audio) currentAudio = null;
          resolve(token === playToken);
        };
        audio.onerror = () => {
          if (currentAudio === audio) currentAudio = null;
          resolve(false);
        };
        loading = false;
        engineUsed = engine || 'edge';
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
    voiceDirty = false;
    currentIndex = Math.max(0, Math.min(startIdx, queue.length - 1));
    window.NovelLensTtsBgm?.start();
    emitState();

    while (token === playToken && currentIndex < queue.length) {
      const chunk = queue[currentIndex];
      if (!chunk?.text) {
        currentIndex++;
        continue;
      }

      highlightElement(chunk.element);
      loading = true;
      emitState();

      let ok = false;
      if (voice !== 'browser') {
        // Fetch current chunk FIRST (do not compete with chunk 0 on concurrency=1 GPU!)
        const res = await getOrFetchRemoteAudio(currentIndex);
        if (token !== playToken) return;
        // Start prefetching next 2 chunks ONLY AFTER current chunk is ready to play
        if (currentIndex + 1 < queue.length) getOrFetchRemoteAudio(currentIndex + 1).catch(() => {});
        if (currentIndex + 2 < queue.length) getOrFetchRemoteAudio(currentIndex + 2).catch(() => {});
        if (res?.audioDataUrl) {
          ok = await playDataUrlAudio(res.audioDataUrl, res.engine, token);
        }
      }

      if (token !== playToken) return;
      if (!ok) {
        await speakViaBrowser(chunk.text, token);
      }

      if (token !== playToken) return;

      // Neural models already include natural breath pauses; keep inter-chunk gap tight (60ms)
      const effectivePause =
        engineUsed === 'vieneu-gpu' || engineUsed === 'custom-tts' || engineUsed === 'gemini'
          ? Math.min(chunk.pauseAfterMs, 60)
          : chunk.pauseAfterMs;
      if (effectivePause > 0) {
        const cont = await sleepInterruptible(effectivePause, token);
        if (!cont) return;
      }

      currentIndex++;
    }

    if (token === playToken) {
      playing = false;
      paused = false;
      window.NovelLensTtsBgm?.stop();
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
      return { playing, paused, loading, index: currentIndex, total: queue.length, voice, rate, voiceVolume, engineUsed };
    },

    setVoiceVolume(nextVol) {
      const num = Number(nextVol);
      voiceVolume = Number.isFinite(num) ? Math.max(0, Math.min(100, Math.round(num))) : 100;
      if (currentAudio) {
        try {
          currentAudio.volume = voiceVolume / 100;
        } catch {
          // ignore
        }
      }
      emitState();
    },

    setVoice(nextVoice) {
      const normalized = String(nextVoice || 'vi-VN-NamMinhNeural');
      if (normalized === voice) return;
      voice = normalized;
      prefetchCache.clear();
      if (playing && !paused) {
        playFromIndex(currentIndex);
      } else if (playing && paused) {
        voiceDirty = true;
        emitState();
      } else {
        emitState();
      }
    },

    setRate(nextRate) {
      const num = Number(nextRate);
      rate = Number.isFinite(num) ? Math.max(0.7, Math.min(1.8, num)) : 1.15;
      // Live speed adjustment on active <audio> WITHOUT restarting from the beginning!
      if (currentAudio) {
        try {
          currentAudio.playbackRate = rate;
        } catch {
          // ignore
        }
      }
      // For browser speechSynthesis, new rate applies cleanly from the next sentence (no restart to sentence 0!)
      emitState();
    },

    start(paragraphItems = [], startIdx = 0, { preferLongChunks = false } = {}) {
      queue = buildSentenceQueue(paragraphItems, { maxChars: preferLongChunks ? 480 : 185 });
      prefetchCache.clear();
      if (queue.length === 0) {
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
        // If user switched voice while paused, restart current sentence with the NEW voice!
        if (voiceDirty) {
          voiceDirty = false;
          playFromIndex(currentIndex);
          return;
        }
        if (currentAudio) {
          currentAudio.playbackRate = rate;
          currentAudio.play().catch(() => {});
        } else {
          window.speechSynthesis?.resume?.();
        }
        window.NovelLensTtsBgm?.start();
      } else {
        paused = true;
        window.NovelLensTtsBgm?.stop();
        if (currentAudio) {
          currentAudio.pause();
        } else {
          window.speechSynthesis?.pause?.();
        }
      }
      emitState();
    },

    prev() {
      if (queue.length === 0) return;
      playFromIndex(Math.max(0, currentIndex - 1));
    },

    next() {
      if (queue.length === 0) return;
      playFromIndex(Math.min(queue.length - 1, currentIndex + 1));
    },

    stop() {
      playToken++;
      playing = false;
      paused = false;
      loading = false;
      voiceDirty = false;
      window.NovelLensTtsBgm?.stop();
      stopAudioOnly();
      clearHighlight();
      prefetchCache.clear();
      emitState();
    }
  };
})();
