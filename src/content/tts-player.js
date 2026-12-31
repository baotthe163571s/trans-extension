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
  let voice = 'vieneu:Ngọc Huyền';
  let roleMode = 'single'; // 'single' (1 vai) | 'dialogue' (Phân vai: dẫn chuyện + lời thoại)
  let dialogueVoice = 'vieneu:Hải Đăng';
  let rate = 1.15;
  let voiceVolume = 100; // 0..100
  let loading = false;
  let engineUsed = 'edge'; // 'vieneu-gpu' | 'custom-tts' | 'gemini' | 'google-tts' | 'edge' | 'browser'
  let playToken = 0;
  let currentAudio = null;
  let activeElement = null;
  let onStateChange = null;
  let lastChunkUrl = '';
  let accountScope = 'guest';
  let cachedAudioCount = 0;
  const prefetchCache = new Map(); // `${voice}|${index}` -> Promise<{ audioDataUrl, engine }|null>

  // v2.4.1 Hands-Free Audiobook: Sleep Timer (with 5s fade-out) & Media Session API
  const SLEEP_STORAGE_KEY = 'nl_tts_sleep_timer';
  const SLEEP_FADE_MS = 5000;
  let sleepMode = 'off'; // 'off' | '15' | '30' | '60' | 'end-of-chapter'
  let sleepEndAt = 0;
  let sleepTickInterval = null;
  let sleepFadeFactor = 1.0;
  let mediaMeta = { title: '', artist: 'NovelLens AI' };
  let mediaHandlersBound = false;

  function formatSleepRemaining(ms) {
    const totalSec = Math.max(0, Math.ceil((Number(ms) || 0) / 1000));
    const mins = Math.floor(totalSec / 60);
    const secs = totalSec % 60;
    return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }

  function persistSleepTimer() {
    try {
      if (sleepMode === 'off') {
        sessionStorage.removeItem(SLEEP_STORAGE_KEY);
      } else {
        sessionStorage.setItem(SLEEP_STORAGE_KEY, JSON.stringify({ mode: sleepMode, endAt: sleepEndAt }));
      }
    } catch {
      // ignore storage errors
    }
  }

  function getSleepTimerState() {
    if (sleepMode === 'off') {
      return { mode: 'off', remainingMs: 0, label: '' };
    }
    if (sleepMode === 'end-of-chapter') {
      return { mode: 'end-of-chapter', remainingMs: 0, label: 'Hết chương' };
    }
    const remainingMs = Math.max(0, sleepEndAt - Date.now());
    return {
      mode: sleepMode,
      remainingMs,
      label: formatSleepRemaining(remainingMs)
    };
  }

  function applyEffectiveAudioVolume() {
    const base = Math.max(0, Math.min(1, (Number(voiceVolume) || 0) / 100));
    const effective = Math.max(0, Math.min(1, base * sleepFadeFactor));
    if (currentAudio) {
      try {
        currentAudio.volume = effective;
      } catch {
        // ignore
      }
    }
    window.NovelLensTtsBgm?.setFadeMultiplier?.(sleepFadeFactor);
  }

  function clearSleepTimerInternal({ silent = false } = {}) {
    if (sleepTickInterval) {
      clearInterval(sleepTickInterval);
      sleepTickInterval = null;
    }
    sleepMode = 'off';
    sleepEndAt = 0;
    sleepFadeFactor = 1.0;
    persistSleepTimer();
    applyEffectiveAudioVolume();
    if (!silent) emitState();
  }

  function startSleepTicker() {
    if (sleepTickInterval) clearInterval(sleepTickInterval);
    sleepTickInterval = setInterval(() => {
      if (sleepMode === 'off' || sleepMode === 'end-of-chapter') {
        clearInterval(sleepTickInterval);
        sleepTickInterval = null;
        return;
      }
      const remaining = sleepEndAt - Date.now();
      if (remaining <= 0) {
        clearSleepTimerInternal({ silent: true });
        if (playing) {
          window.NovelLensTtsPlayer?.stop();
        }
        emitState({ sleepStopped: true, sleepMessage: '🌙 Đã tự động dừng đọc theo hẹn giờ.' });
        return;
      }
      if (remaining <= SLEEP_FADE_MS && playing && !paused) {
        sleepFadeFactor = Math.max(0.02, remaining / SLEEP_FADE_MS);
        applyEffectiveAudioVolume();
      } else if (sleepFadeFactor !== 1.0) {
        sleepFadeFactor = 1.0;
        applyEffectiveAudioVolume();
      }
      emitState();
    }, 1000);
  }

  function restoreSleepTimerFromSession() {
    try {
      const raw = sessionStorage.getItem(SLEEP_STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (parsed?.mode === 'end-of-chapter') {
        sleepMode = 'end-of-chapter';
        sleepEndAt = 0;
      } else if (parsed?.mode && Number(parsed.endAt) > Date.now()) {
        sleepMode = String(parsed.mode);
        sleepEndAt = Number(parsed.endAt);
        startSleepTicker();
      } else {
        sessionStorage.removeItem(SLEEP_STORAGE_KEY);
      }
    } catch {
      // ignore
    }
  }
  restoreSleepTimerFromSession();

  function syncMediaSession() {
    try {
      const ms = navigator?.mediaSession;
      if (!ms) return;
      ms.playbackState = playing ? (paused ? 'paused' : 'playing') : 'none';
      if (typeof MediaMetadata !== 'undefined') {
        const pageTitle = (document.title || 'NovelLens AI').trim().slice(0, 90);
        const artworkUrl = chrome?.runtime?.getURL ? chrome.runtime.getURL('assets/icon128.png') : '';
        ms.metadata = new MediaMetadata({
          title: mediaMeta.title || pageTitle,
          artist: mediaMeta.artist || 'NovelLens AI',
          album: queue.length > 0 ? `Đoạn ${Math.min(currentIndex + 1, queue.length)}/${queue.length}` : 'NovelLens AI',
          ...(artworkUrl ? { artwork: [{ src: artworkUrl, sizes: '128x128', type: 'image/png' }] } : {})
        });
      }
      if (!mediaHandlersBound) {
        mediaHandlersBound = true;
        const safeSet = (action, handler) => {
          try {
            ms.setActionHandler(action, handler);
          } catch {
            // Action unsupported in this browser version
          }
        };
        safeSet('play', () => {
          if (playing && paused) window.NovelLensTtsPlayer?.togglePause();
        });
        safeSet('pause', () => {
          if (playing && !paused) window.NovelLensTtsPlayer?.togglePause();
        });
        safeSet('previoustrack', () => window.NovelLensTtsPlayer?.prev());
        safeSet('nexttrack', () => window.NovelLensTtsPlayer?.next());
        safeSet('stop', () => window.NovelLensTtsPlayer?.stop());
      }
    } catch {
      // Ignore Media Session errors on restricted contexts
    }
  }

  function getPosStorageKey(url = window.location.href) {
    return `nl_tts_pos:${String(url || '').split('#')[0]}`;
  }

  function saveChapterPosition(idx, total, url = window.location.href) {
    try {
      if (!url) return;
      const key = getPosStorageKey(url);
      if (idx > 0 && idx < total) {
        sessionStorage.setItem(key, JSON.stringify({ index: idx, total }));
      } else {
        sessionStorage.removeItem(key);
      }
    } catch {
      // ignore storage errors
    }
  }

  function loadChapterPosition(url = window.location.href) {
    try {
      const raw = sessionStorage.getItem(getPosStorageKey(url));
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      const idx = Number(parsed?.index);
      const total = Number(parsed?.total);
      if (Number.isFinite(idx) && idx > 0) {
        return { index: Math.floor(idx), total: Number.isFinite(total) ? Math.floor(total) : 0 };
      }
    } catch {
      // ignore
    }
    return null;
  }

  function emitState(extra = {}) {
    const saved = !playing && currentIndex <= 0 ? loadChapterPosition() : null;
    const resumeIndex = !playing
      ? currentIndex > 0 && lastChunkUrl === window.location.href
        ? currentIndex
        : saved?.index || 0
      : 0;
    const resumeTotal = !playing
      ? queue.length > 0 && lastChunkUrl === window.location.href
        ? queue.length
        : saved?.total || 0
      : queue.length;
    syncMediaSession();
    onStateChange?.({
      playing,
      paused,
      loading,
      index: currentIndex,
      total: queue.length,
      resumeIndex,
      resumeTotal,
      voice,
      roleMode,
      dialogueVoice,
      rate,
      voiceVolume,
      engineUsed,
      cachedAudioCount,
      sleepTimer: getSleepTimerState(),
      ...extra
    });
  }

  let elementCursors = new Map(); // Element -> last matched normalized char offset

  function clearHighlight() {
    try {
      window.CSS?.highlights?.delete('nl-tts-active');
    } catch {
      // ignore
    }
    if (activeElement) {
      activeElement.classList.remove('nl-tts-speaking');
      activeElement = null;
    }
  }

  function findTextRangeInElement(el, needleText, minOffset = 0) {
    if (!el || !el.isConnected || !needleText) return null;
    const targetEl = el.querySelector?.('.nl-bilingual-trans') || el;
    const needle = String(needleText)
      .replace(/[\u200B-\u200D\uFEFF]/g, '')
      .replace(/\u00A0/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!needle) return null;

    // Build normalized text map from all Text nodes inside targetEl
    const walker = document.createTreeWalker(targetEl, NodeFilter.SHOW_TEXT);
    let norm = '';
    const map = []; // norm index -> { node, offset }
    let prevSpace = true;
    let node;
    while ((node = walker.nextNode())) {
      const raw = node.nodeValue || '';
      for (let i = 0; i < raw.length; i++) {
        const ch = raw[i];
        if (/[\u200B-\u200D\uFEFF]/.test(ch)) continue;
        const isWs = /\s|\u00A0/.test(ch);
        if (isWs) {
          if (!prevSpace) {
            norm += ' ';
            map.push({ node, offset: i });
            prevSpace = true;
          }
        } else {
          norm += ch;
          map.push({ node, offset: i });
          prevSpace = false;
        }
      }
    }
    if (!norm) return null;

    const searchFrom = Math.max(0, Math.min(minOffset, norm.length));
    const maxLookahead = 1200; // Never jump 20 paragraphs ahead on a generic short phrase!
    let idx = norm.indexOf(needle, searchFrom);
    if (idx !== -1 && idx - searchFrom > maxLookahead) {
      idx = -1;
    }
    if (idx === -1) {
      // Try shorter prefix (first 28 chars) strictly FORWARD within lookahead window — NEVER search from 0!
      const shortNeedle = needle.slice(0, 28).trim();
      if (shortNeedle.length >= 8) {
        const cand = norm.indexOf(shortNeedle, searchFrom);
        if (cand !== -1 && cand - searchFrom <= maxLookahead) {
          idx = cand;
        }
      }
    }
    if (idx === -1) return null;

    const endIdx = Math.min(norm.length - 1, idx + needle.length - 1);
    const startPos = map[idx];
    const endPos = map[endIdx];
    if (!startPos || !endPos) return null;

    try {
      const range = document.createRange();
      range.setStart(startPos.node, startPos.offset);
      range.setEnd(endPos.node, Math.min((endPos.node.nodeValue || '').length, endPos.offset + 1));
      return { range, endOffset: endIdx + 1 };
    } catch {
      return null;
    }
  }

  function highlightSentence(el, sentenceText) {
    if (!el || !el.isConnected) return;
    const canCssHighlight = Boolean(window.CSS?.highlights && typeof Highlight !== 'undefined');
    if (canCssHighlight && sentenceText) {
      const prevCursor = elementCursors.get(el) || 0;
      const found = findTextRangeInElement(el, sentenceText, prevCursor);
      if (found?.range && found.endOffset >= prevCursor) {
        if (activeElement) {
          activeElement.classList.remove('nl-tts-speaking');
          activeElement = null;
        }
        elementCursors.set(el, found.endOffset);
        try {
          window.CSS.highlights.set('nl-tts-active', new Highlight(found.range));
          const rect = found.range.getBoundingClientRect();
          if (rect && rect.height > 0 && (rect.top < 75 || rect.bottom > window.innerHeight * 0.72)) {
            window.scrollBy({
              top: rect.top - window.innerHeight * 0.38,
              behavior: 'smooth'
            });
          }
          return;
        } catch {
          // fall through
        }
      }
      // If sentence couldn't be matched forward, keep existing highlight steady (NEVER jump!)
      if (prevCursor > 0) return;
    }

    // Fallback: highlight whole paragraph element
    if (el === activeElement) return;
    clearHighlight();
    activeElement = el;
    el.classList.add('nl-tts-speaking');
    try {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    } catch {
      // ignore
    }
  }

  function findActiveSubIndex(subSentences, progress) {
    if (!Array.isArray(subSentences) || subSentences.length <= 1) return 0;
    const clamped = Math.max(0, Math.min(1, Number(progress) || 0));
    const weights = subSentences.map((s) => Math.max(1, String(s?.text || '').length));
    const total = weights.reduce((a, b) => a + b, 0);
    if (total <= 0) return 0;
    const target = clamped * total;
    let acc = 0;
    for (let i = 0; i < weights.length; i++) {
      acc += weights[i];
      if (target <= acc) return i;
    }
    return weights.length - 1;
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

  function splitDialogueParts(rawText) {
    const text = String(rawText || '').replace(/\r\n/g, '\n').trim();
    if (!text) return [];
    const quoteRe = /(“[^”\n]{2,}”|"[^"\n]{2,}"|「[^」\n]{2,}」|『[^』\n]{2,}』)/g;
    const parts = [];
    let lastIdx = 0;
    let m;
    while ((m = quoteRe.exec(text)) !== null) {
      if (m.index > lastIdx) {
        const narr = text.slice(lastIdx, m.index).replace(/\s+/g, ' ').trim();
        if (narr) parts.push({ text: narr, role: 'narration' });
      }
      const speech = m[0].replace(/\s+/g, ' ').trim();
      if (speech) parts.push({ text: speech, role: 'dialogue' });
      lastIdx = m.index + m[0].length;
    }
    if (lastIdx < text.length) {
      const tail = text.slice(lastIdx).replace(/\s+/g, ' ').trim();
      if (tail) parts.push({ text: tail, role: 'narration' });
    }
    return parts.length > 0 ? parts : [{ text: text.replace(/\s+/g, ' ').trim(), role: 'narration' }];
  }

  function buildSentenceQueue(paragraphItems = [], { maxChars = 185, firstChunkMaxChars = 140 } = {}) {
    const result = [];
    let pendingText = '';
    let pendingElement = null;
    let pendingSubs = [];
    let pendingRole = 'narration';

    const flushPending = (pauseMs = 240) => {
      if (!pendingText.trim()) return;
      result.push({
        element: pendingElement,
        text: pendingText.trim(),
        subSentences: pendingSubs.slice(),
        role: pendingRole,
        pauseAfterMs: pauseMs
      });
      pendingText = '';
      pendingElement = null;
      pendingSubs = [];
    };

    for (const item of paragraphItems) {
      if (!item || (!item.element && !item.text)) continue;
      const raw = extractParagraphText(item.element, item.text);
      const roleSegments = roleMode === 'dialogue' ? splitDialogueParts(raw) : [{ text: raw, role: 'narration' }];
      for (const seg of roleSegments) {
        const sentences = splitTextIntoSentences(seg.text, maxChars >= 350 ? 150 : maxChars);
        for (let i = 0; i < sentences.length; i++) {
          const s = sentences[i];
          const activeLimit = result.length === 0 ? Math.min(maxChars, Math.min(firstChunkMaxChars, 95)) : maxChars;
          if (maxChars >= 350) {
            if (pendingText && (pendingRole !== seg.role || pendingText.length + 1 + s.text.length > activeLimit)) {
              flushPending(100);
            }
            if (!pendingElement) pendingElement = item.element || null;
            pendingRole = seg.role;
            pendingText = pendingText ? `${pendingText} ${s.text}` : s.text;
            pendingSubs.push({ element: item.element || null, text: s.text });
            // Ultra-fast start: flush chunk 0 right after the first sentence (>= 24 chars) so audio begins in ~1-2s!
            if (result.length === 0 && pendingText.length >= 24) {
              flushPending(100);
            }
          } else {
            const isLastInNode = i === sentences.length - 1;
            result.push({
              element: item.element || null,
              text: s.text,
              subSentences: [{ element: item.element || null, text: s.text }],
              role: seg.role,
              pauseAfterMs: isLastInNode ? Math.max(s.pauseAfterMs, 240) : s.pauseAfterMs
            });
          }
        }
      }
    }
    flushPending(140);
    return result;
  }

  function normMatchText(s) {
    return String(s || '')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();
  }

  function elementMatchesTarget(el, targetEl) {
    if (!el || !targetEl) return false;
    if (el === targetEl) return true;
    try {
      return Boolean(el.contains?.(targetEl) || targetEl.contains?.(el));
    } catch {
      return false;
    }
  }

  function findChunkIndexForTarget(chunks, targetEl, textHint = '') {
    if (!Array.isArray(chunks) || chunks.length === 0) return -1;
    const normHint = normMatchText(textHint);
    const longNeedle = normHint.slice(0, 72);
    const midNeedle = normHint.slice(0, 34);
    const shortNeedle = normHint.slice(0, 18);

    const chunkMatchesEl = (ch) =>
      elementMatchesTarget(ch.element, targetEl) ||
      Boolean(ch.subSentences?.some((s) => elementMatchesTarget(s.element, targetEl)));

    const chunkMatchesText = (ch, needle) => {
      if (!needle || needle.length < 6) return false;
      return normMatchText(ch.text).includes(needle);
    };

    // 1. Best match: same DOM element AND contains the clicked sentence text
    if (targetEl && longNeedle.length >= 6) {
      for (const needle of [longNeedle, midNeedle, shortNeedle]) {
        const idx = chunks.findIndex((ch) => chunkMatchesEl(ch) && chunkMatchesText(ch, needle));
        if (idx >= 0) return idx;
      }
    }

    // 2. Text match anywhere in chapter (crucial for 1-node chapters like novellunar.com)
    if (longNeedle.length >= 6) {
      for (const needle of [longNeedle, midNeedle, shortNeedle]) {
        const idx = chunks.findIndex((ch) => chunkMatchesText(ch, needle));
        if (idx >= 0) return idx;
      }
    }

    // 3. Fallback: element match only
    if (targetEl) {
      const idx = chunks.findIndex((ch) => chunkMatchesEl(ch));
      if (idx >= 0) return idx;
    }

    return -1;
  }

  function findSubSentenceIndexInChunk(chunk, targetEl, textHint = '') {
    const subs = Array.isArray(chunk?.subSentences) ? chunk.subSentences : [];
    if (subs.length <= 1) return 0;

    const normHint = normMatchText(textHint);
    const needles = [normHint.slice(0, 72), normHint.slice(0, 34), normHint.slice(0, 18)].filter((n) => n.length >= 6);
    const subMatchesText = (sub, needle) => {
      const normSub = normMatchText(sub?.text || '');
      if (!normSub) return false;
      return normSub.includes(needle) || (normSub.length >= 6 && needle.includes(normSub));
    };

    // 1. Best match: exact DOM element AND matching sentence text
    if (targetEl && needles.length > 0) {
      for (const needle of needles) {
        const idx = subs.findIndex((s) => elementMatchesTarget(s?.element, targetEl) && subMatchesText(s, needle));
        if (idx >= 0) return idx;
      }
    }

    // 2. Text match within the merged chunk (crucial for 1-node chapters where all subs share one element)
    if (needles.length > 0) {
      for (const needle of needles) {
        const idx = subs.findIndex((s) => subMatchesText(s, needle));
        if (idx >= 0) return idx;
      }
    }

    // 3. Element match only (e.g. clicking a very short exclamation paragraph like "...!")
    if (targetEl) {
      const idx = subs.findIndex((s) => elementMatchesTarget(s?.element, targetEl));
      if (idx >= 0) return idx;
    }

    return 0;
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

  function resolveEffectiveVoiceForChunk(chunk) {
    if (roleMode === 'dialogue' && chunk?.role === 'dialogue' && dialogueVoice) {
      return dialogueVoice;
    }
    return voice;
  }

  function requestRemoteAudioOnce(text, effectiveVoice = voice) {
    return new Promise((resolve) => {
      if (!chrome?.runtime?.sendMessage) {
        resolve({ failed: true, lastError: true });
        return;
      }
      chrome.runtime.sendMessage(
        {
          action: 'TTS_SYNTHESIZE',
          payload: { text, voice: effectiveVoice, rate: 1.0, pitch: effectiveVoice === 'vi-VN-NamMinhNeural' ? -2 : 0 }
        },
        (res) => {
          const lastErr = chrome.runtime.lastError;
          if (lastErr || !res?.ok || !res.data?.audioDataUrl) {
            resolve({
              failed: true,
              lastError: Boolean(lastErr),
              noFallback: Boolean(res?.noFallback),
              error: res?.error || lastErr?.message || ''
            });
            return;
          }
          resolve({ audioDataUrl: res.data.audioDataUrl, engine: res.data.engine || 'edge' });
        }
      );
    });
  }

  async function requestRemoteAudio(text, effectiveVoice = voice) {
    const isVieNeuVoice = /^vieneu:/i.test(effectiveVoice) || effectiveVoice === 'custom';
    let first = await requestRemoteAudioOnce(text, effectiveVoice);
    if (!first?.failed) return first;

    // Retry once if MV3 Service Worker briefly restarted / closed message channel
    if (first.lastError) {
      await new Promise((r) => setTimeout(r, 700));
      first = await requestRemoteAudioOnce(text, effectiveVoice);
      if (!first?.failed) return first;
    }

    if (first.noFallback || isVieNeuVoice) {
      return {
        noFallback: true,
        error: first.error || 'Giọng VieNeu tạm không phản hồi — đã tạm dừng để không đổi nhầm sang giọng tiếng Anh/trình duyệt.'
      };
    }
    return null;
  }

  function getCurrentChapterAudioKey() {
    return window.NovelLensTtsAudioStore?.buildChapterKey({
      accountScope,
      url: lastChunkUrl || window.location.href,
      voice,
      roleMode,
      dialogueVoice
    }) || '';
  }

  function refreshCachedAudioCount() {
    const store = window.NovelLensTtsAudioStore;
    const chapKey = getCurrentChapterAudioKey();
    if (!store || !chapKey) return;
    store.getChapterChunks(chapKey).then((list) => {
      cachedAudioCount = Array.isArray(list) ? list.length : 0;
      emitState();
    }).catch(() => {});
  }

  function getOrFetchRemoteAudio(index) {
    if (index < 0 || index >= queue.length) return Promise.resolve(null);
    const chunk = queue[index];
    const effectiveVoice = resolveEffectiveVoiceForChunk(chunk);
    if (effectiveVoice === 'browser') return Promise.resolve(null);
    const text = chunk?.text || '';
    if (!text) return Promise.resolve(null);
    const key = `${effectiveVoice}|${index}`;
    if (!prefetchCache.has(key)) {
      if (prefetchCache.size > 14) {
        const firstKey = prefetchCache.keys().next().value;
        prefetchCache.delete(firstKey);
      }
      const store = window.NovelLensTtsAudioStore;
      const chapKey = getCurrentChapterAudioKey();
      const promise = (async () => {
        const useCache = !chunk?.skipCache && Boolean(store && chapKey);
        // 1. Check IndexedDB chapter audio cache first (0ms replay, works even when RTX GPU is offline!)
        if (useCache) {
          const hit = await store.getChunk(chapKey, index);
          if (hit?.audioDataUrl) {
            return { audioDataUrl: hit.audioDataUrl, engine: 'audio-cache' };
          }
        }
        // 2. Otherwise synthesize via remote TTS and persist chunk to IndexedDB
        const res = await requestRemoteAudio(text, effectiveVoice);
        if (res?.audioDataUrl && useCache) {
          store
            .putChunk(chapKey, index, res.audioDataUrl, {
              title: mediaMeta.title || document.title,
              engine: res.engine || 'vieneu-gpu'
            })
            .then((saved) => {
              if (saved) {
                cachedAudioCount++;
              }
            })
            .catch(() => {});
        }
        return res;
      })();
      prefetchCache.set(key, promise);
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

  function playDataUrlAudio(dataUrl, engine, token, chunk = null) {
    return new Promise((resolve) => {
      try {
        const audio = new Audio(dataUrl);
        audio.playbackRate = Math.max(0.7, Math.min(1.8, Number(rate) || 1.15));
        audio.volume = Math.max(0, Math.min(1, ((Number(voiceVolume) || 0) / 100) * sleepFadeFactor));
        currentAudio = audio;

        const subs = Array.isArray(chunk?.subSentences) && chunk.subSentences.length > 0
          ? chunk.subSentences
          : [{ element: chunk?.element || null, text: chunk?.text || '' }];
        let lastSubIdx = 0;
        if (subs[0]) {
          highlightSentence(subs[0].element, subs[0].text);
        }

        audio.ontimeupdate = () => {
          if (token !== playToken || subs.length <= 1) return;
          if (!Number.isFinite(audio.duration) || audio.duration <= 0) return;
          const nextIdx = findActiveSubIndex(subs, audio.currentTime / audio.duration);
          if (nextIdx !== lastSubIdx && subs[nextIdx]) {
            lastSubIdx = nextIdx;
            highlightSentence(subs[nextIdx].element, subs[nextIdx].text);
          }
        };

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
          p.catch((err) => {
            if (currentAudio === audio) currentAudio = null;
            if (err?.name === 'NotAllowedError') {
              resolve({ autoplayBlocked: true });
            } else {
              resolve(false);
            }
          });
        }
      } catch {
        resolve(false);
      }
    });
  }

  async function playFromIndex(startIdx) {
    const token = ++playToken;
    stopAudioOnly();
    elementCursors.clear();
    playing = true;
    paused = false;
    voiceDirty = false;
    currentIndex = Math.max(0, Math.min(startIdx, queue.length - 1));
    lastChunkUrl = window.location.href;
    saveChapterPosition(currentIndex, queue.length, lastChunkUrl);
    window.NovelLensTtsBgm?.start();
    emitState();

    while (token === playToken && currentIndex < queue.length) {
      saveChapterPosition(currentIndex, queue.length, lastChunkUrl);
      const chunk = queue[currentIndex];
      if (!chunk?.text) {
        currentIndex++;
        continue;
      }

      const firstSub = chunk.subSentences?.[0] || { element: chunk.element, text: chunk.text };
      highlightSentence(firstSub.element, firstSub.text);
      loading = true;
      emitState();

      let ok = false;
      if (voice !== 'browser') {
        // Fetch current chunk FIRST (do not compete with chunk 0 on concurrency=1 GPU!)
        const res = await getOrFetchRemoteAudio(currentIndex);
        if (token !== playToken) return;
        if (res?.noFallback) {
          loading = false;
          playing = false;
          paused = false;
          window.NovelLensTtsBgm?.stop();
          emitState({ errorText: res.error || 'Giọng VieNeu tạm không phản hồi.' });
          return;
        }
        // Prefetch ONLY 1 chunk ahead for VieNeu GPU (concurrency=1) so queue never backs up or times out!
        if (currentIndex + 1 < queue.length) getOrFetchRemoteAudio(currentIndex + 1).catch(() => {});
        if (!/^vieneu:/i.test(voice) && voice !== 'custom' && currentIndex + 2 < queue.length) {
          getOrFetchRemoteAudio(currentIndex + 2).catch(() => {});
        }
        if (res?.audioDataUrl) {
          const playRes = await playDataUrlAudio(res.audioDataUrl, res.engine, token, chunk);
          if (playRes && typeof playRes === 'object' && playRes.autoplayBlocked) {
            loading = false;
            playing = false;
            paused = false;
            window.NovelLensTtsBgm?.stop();
            saveChapterPosition(currentIndex, queue.length, lastChunkUrl);
            emitState({ autoplayBlocked: true });
            return;
          }
          ok = Boolean(playRes);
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
      currentIndex = 0;
      saveChapterPosition(0, 0, lastChunkUrl);
      window.NovelLensTtsBgm?.stop();
      clearHighlight();
      if (sleepMode === 'end-of-chapter') {
        clearSleepTimerInternal({ silent: true });
        emitState({
          finished: true,
          sleepStopped: true,
          sleepMessage: '🌙 Đã dừng đọc theo hẹn giờ (hết chương).'
        });
      } else {
        emitState({ finished: true });
      }
    }
  }

  window.NovelLensTtsPlayer = {
    VOICES: TTS_VOICES,

    setStateListener(fn) {
      onStateChange = typeof fn === 'function' ? fn : null;
    },

    getState() {
      const saved = !playing && currentIndex <= 0 ? loadChapterPosition() : null;
      const resumeIndex = !playing
        ? currentIndex > 0 && lastChunkUrl === window.location.href
          ? currentIndex
          : saved?.index || 0
        : 0;
      const resumeTotal = !playing
        ? queue.length > 0 && lastChunkUrl === window.location.href
          ? queue.length
          : saved?.total || 0
        : queue.length;
      return {
        playing,
        paused,
        loading,
        index: currentIndex,
        total: queue.length,
        resumeIndex,
        resumeTotal,
        voice,
        rate,
        voiceVolume,
        engineUsed,
        cachedAudioCount,
        sleepTimer: getSleepTimerState()
      };
    },

    setAccountScope(scope = 'guest') {
      const next = String(scope || 'guest').trim() || 'guest';
      if (next !== accountScope) {
        accountScope = next;
        refreshCachedAudioCount();
      }
    },

    async downloadChapterAudio(title = '') {
      const store = window.NovelLensTtsAudioStore;
      if (!store) {
        return { ok: false, error: 'Bộ lưu âm thanh chưa sẵn sàng.' };
      }
      const chapKey = getCurrentChapterAudioKey();
      return store.downloadChapterAudio(chapKey, title || mediaMeta.title || document.title);
    },

    async exportChapterVideo({ title = '', paragraphItems = null, preferLongChunks = true, onProgress } = {}) {
      const exporter = window.NovelLensTtsVideoExporter;
      if (!exporter) {
        return { ok: false, error: 'Trình xuất video chưa sẵn sàng.' };
      }
      // Build full chapter queue if not built yet so we ALWAYS export 100% of the chapter!
      if (queue.length === 0 && Array.isArray(paragraphItems) && paragraphItems.length > 0) {
        queue = buildSentenceQueue(paragraphItems, { maxChars: preferLongChunks ? 480 : 185 });
        lastChunkUrl = window.location.href;
      }
      const chapKey = getCurrentChapterAudioKey();
      const store = window.NovelLensTtsAudioStore;

      // Ensure ALL chunks (0..queue.length-1) are synthesized & cached in IndexedDB before rendering video
      if (queue.length > 0 && store && chapKey) {
        const existing = await store.getChapterChunks(chapKey);
        const existingSet = new Set((existing || []).map((c) => Number(c.chunkIndex)));
        for (let i = 0; i < queue.length; i++) {
          if (existingSet.has(i)) continue;
          onProgress?.(i + 1, queue.length, 'synth');
          const res = await getOrFetchRemoteAudio(i);
          if (res?.noFallback) {
            return { ok: false, error: res.error || 'Không tạo được đủ giọng đọc cho toàn bộ chương.' };
          }
        }
        refreshCachedAudioCount();
      }

      const chunksText = queue.map((q) => q.text || '');
      return exporter.exportChapterVideo({
        chapterKey: chapKey,
        title: title || mediaMeta.title || document.title,
        chunksText,
        playbackRate: rate,
        onProgress
      });
    },

    async clearCurrentChapterCache() {
      this.stop({ resetPosition: true });
      prefetchCache.clear();
      cachedAudioCount = 0;
      const chapKey = getCurrentChapterAudioKey();
      const store = window.NovelLensTtsAudioStore;
      let res = { ok: true, localDeleted: 0, r2Deleted: 0 };
      if (store?.deleteChapter) {
        res = await store.deleteChapter(chapKey, { url: window.location.href });
      }
      emitState();
      return res;
    },

    setMediaMetadata({ title = '', artist = 'NovelLens AI' } = {}) {
      mediaMeta = {
        title: String(title || '').trim(),
        artist: String(artist || 'NovelLens AI').trim()
      };
      syncMediaSession();
    },

    setSleepTimer(mode = 'off') {
      const m = String(mode || 'off').trim();
      if (m === 'off') {
        clearSleepTimerInternal();
        return getSleepTimerState();
      }
      if (m === 'end-of-chapter') {
        if (sleepTickInterval) {
          clearInterval(sleepTickInterval);
          sleepTickInterval = null;
        }
        sleepMode = 'end-of-chapter';
        sleepEndAt = 0;
        sleepFadeFactor = 1.0;
        persistSleepTimer();
        applyEffectiveAudioVolume();
        emitState();
        return getSleepTimerState();
      }
      const mins = Number(m);
      if (!Number.isFinite(mins) || mins <= 0) {
        clearSleepTimerInternal();
        return getSleepTimerState();
      }
      sleepMode = String(Math.round(mins));
      sleepEndAt = Date.now() + Math.round(mins) * 60 * 1000;
      sleepFadeFactor = 1.0;
      persistSleepTimer();
      applyEffectiveAudioVolume();
      startSleepTicker();
      emitState();
      return getSleepTimerState();
    },

    setVoiceVolume(nextVol, { silent = false } = {}) {
      const num = Number(nextVol);
      voiceVolume = Number.isFinite(num) ? Math.max(0, Math.min(100, Math.round(num))) : 100;
      applyEffectiveAudioVolume();
      if (!silent) {
        emitState();
      }
    },

    setVoice(nextVoice) {
      const normalized = String(nextVoice || 'vieneu:Ngọc Huyền');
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

    setRoleMode(nextMode) {
      const normalized = nextMode === 'dialogue' ? 'dialogue' : 'single';
      if (normalized === roleMode) return;
      roleMode = normalized;
      prefetchCache.clear();
      emitState();
    },

    setDialogueVoice(nextVoice) {
      const normalized = String(nextVoice || 'vieneu:Hải Đăng');
      if (normalized === dialogueVoice) return;
      dialogueVoice = normalized;
      prefetchCache.clear();
      if (playing && !paused && roleMode === 'dialogue') {
        playFromIndex(currentIndex);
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

    start(paragraphItems = [], startIdx = null, { preferLongChunks = false, chapterUrl = '' } = {}) {
      const urlNow = chapterUrl || window.location.href;
      queue = buildSentenceQueue(paragraphItems, { maxChars: preferLongChunks ? 480 : 185 });
      prefetchCache.clear();
      if (queue.length === 0) {
        playing = false;
        paused = false;
        emitState();
        return false;
      }
      let effectiveIdx = 0;
      if (typeof startIdx === 'number' && Number.isFinite(startIdx) && startIdx >= 0) {
        effectiveIdx = startIdx;
      } else if (lastChunkUrl === urlNow && currentIndex > 0 && currentIndex < queue.length) {
        effectiveIdx = currentIndex;
      } else {
        const saved = loadChapterPosition(urlNow);
        if (saved && saved.index > 0 && saved.index < queue.length) {
          effectiveIdx = saved.index;
        }
      }
      lastChunkUrl = urlNow;
      playFromIndex(effectiveIdx);
      return true;
    },

    startFromTarget(paragraphItems = [], { element = null, textHint = '' } = {}, { preferLongChunks = false, chapterUrl = '' } = {}) {
      const urlNow = chapterUrl || window.location.href;
      const nextQueue = buildSentenceQueue(paragraphItems, { maxChars: preferLongChunks ? 480 : 185 });
      if (nextQueue.length === 0) {
        return { ok: false, matched: false };
      }
      const matchedIdx = findChunkIndexForTarget(nextQueue, element, textHint);
      if (matchedIdx < 0) {
        return { ok: false, matched: false };
      }
      // If long-chunk mode merged earlier sentences ahead of the clicked sentence into the same chunk,
      // trim the front of that chunk so playback starts EXACTLY at the clicked sentence!
      const targetChunk = nextQueue[matchedIdx];
      const matchedSubIdx = findSubSentenceIndexInChunk(targetChunk, element, textHint);
      if (matchedSubIdx > 0 && Array.isArray(targetChunk?.subSentences)) {
        const keptSubs = targetChunk.subSentences.slice(matchedSubIdx);
        const trimmedText = keptSubs
          .map((s) => String(s?.text || '').trim())
          .filter(Boolean)
          .join(' ')
          .trim();
        if (trimmedText) {
          nextQueue[matchedIdx] = {
            ...targetChunk,
            element: keptSubs[0]?.element || targetChunk.element,
            text: trimmedText,
            subSentences: keptSubs,
            skipCache: true
          };
        }
      }
      queue = nextQueue;
      prefetchCache.clear();
      lastChunkUrl = urlNow;
      playFromIndex(matchedIdx);
      return { ok: true, matched: true, index: matchedIdx, total: queue.length };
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

    stop({ resetPosition = false } = {}) {
      const wasPlaying = playing;
      playToken++;
      playing = false;
      paused = false;
      loading = false;
      voiceDirty = false;
      window.NovelLensTtsBgm?.stop();
      stopAudioOnly();
      clearHighlight();
      prefetchCache.clear();
      if (resetPosition || !wasPlaying) {
        // Explicit reset (chapter change) OR clicking Stop a second time while already stopped -> reset to sentence 1
        currentIndex = 0;
        saveChapterPosition(0, 0, lastChunkUrl || window.location.href);
      } else {
        // Keep currentIndex & persist to sessionStorage so clicking Play resumes right where user stopped!
        saveChapterPosition(currentIndex, queue.length, lastChunkUrl || window.location.href);
      }
      emitState();
    }
  };
})();
