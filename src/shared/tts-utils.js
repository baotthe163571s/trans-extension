/**
 * Pure TTS helpers for NovelLens AI:
 * - Natural sentence splitting with punctuation-aware pauses for storytelling/review narration
 * - PCM16 -> WAV wrapper for official Google Gemini 2.5 Flash TTS audio output
 */

/**
 * Splits a long paragraph or full-chapter text block into natural spoken sentences
 * so TTS never hits character caps, supports per-sentence navigation, and pauses
 * naturally at punctuation and paragraph boundaries.
 */
export function splitTextIntoTtsSentences(rawText, maxChars = 220) {
  const cleaned = String(rawText || '')
    .replace(/^\[P\d+\]\s*/gim, '')
    .replace(/\r\n/g, '\n')
    .trim();
  if (!cleaned) return [];

  const paragraphs = cleaned
    .split(/\n+/)
    .map((p) => p.replace(/\s+/g, ' ').trim())
    .filter(Boolean);

  const chunks = [];

  for (let pIdx = 0; pIdx < paragraphs.length; pIdx++) {
    const para = paragraphs[pIdx];
    // Split on sentence-ending punctuation (. ! ? …) optionally followed by closing quotes
    const rawSentences = para.match(/[^.!?…]+(?:[.!?…]+["”'’)\]]*|$)/g) || [para];

    let buffer = '';
    for (let sIdx = 0; sIdx < rawSentences.length; sIdx++) {
      const sentence = rawSentences[sIdx].trim();
      if (!sentence) continue;

      if (sentence.length > maxChars) {
        if (buffer) {
          chunks.push({ text: buffer, pauseAfterMs: computePauseMs(buffer, false) });
          buffer = '';
        }
        // Soft-split oversized sentence on commas / semicolons / dashes
        const subParts = sentence.split(/(?<=[,;:\-—])\s+/);
        let subBuf = '';
        for (const part of subParts) {
          if (subBuf && subBuf.length + 1 + part.length > maxChars) {
            chunks.push({ text: subBuf.trim(), pauseAfterMs: 180 });
            subBuf = part;
          } else {
            subBuf = subBuf ? `${subBuf} ${part}` : part;
          }
        }
        if (subBuf.trim()) {
          chunks.push({ text: subBuf.trim(), pauseAfterMs: computePauseMs(subBuf.trim(), false) });
        }
        continue;
      }

      if (buffer && buffer.length + 1 + sentence.length > maxChars) {
        chunks.push({ text: buffer, pauseAfterMs: computePauseMs(buffer, false) });
        buffer = sentence;
      } else {
        buffer = buffer ? `${buffer} ${sentence}` : sentence;
      }
    }

    if (buffer) {
      const isLastPara = pIdx === paragraphs.length - 1;
      chunks.push({ text: buffer, pauseAfterMs: computePauseMs(buffer, !isLastPara) });
    }
  }

  return chunks;
}

function computePauseMs(text, isParagraphEnd) {
  if (isParagraphEnd) return 420;
  if (/[…]{1}|\.{3}["”']?$/.test(text)) return 360;
  if (/[!?]["”']?$/.test(text)) return 300;
  if (/\."?$/.test(text)) return 240;
  return 180;
}

/**
 * Wraps raw signed 16-bit little-endian mono PCM base64 (returned by Gemini TTS)
 * into a playable WAV data URL (`data:audio/wav;base64,...`).
 */
export function pcm16Base64ToWavDataUrl(pcmBase64, sampleRate = 24000, numChannels = 1) {
  const binaryStr = atob(String(pcmBase64 || ''));
  const pcmLen = binaryStr.length;
  const wavBytes = new Uint8Array(44 + pcmLen);
  const view = new DataView(wavBytes.buffer);

  const writeAscii = (offset, str) => {
    for (let i = 0; i < str.length; i++) wavBytes[offset + i] = str.charCodeAt(i);
  };

  const byteRate = sampleRate * numChannels * 2;
  const blockAlign = numChannels * 2;

  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + pcmLen, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM fmt chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true); // bits per sample
  writeAscii(36, 'data');
  view.setUint32(40, pcmLen, true);

  for (let i = 0; i < pcmLen; i++) {
    wavBytes[44 + i] = binaryStr.charCodeAt(i);
  }

  let outBin = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < wavBytes.length; i += chunkSize) {
    outBin += String.fromCharCode(...wavBytes.subarray(i, i + chunkSize));
  }
  return `data:audio/wav;base64,${btoa(outBin)}`;
}

/**
 * Maps audio playback progress (0..1) to the active sub-sentence index inside a multi-sentence TTS block,
 * weighted by spoken character length so the visual highlight follows each sentence smoothly.
 */
export function findActiveSubSentenceIndex(subSentences = [], progress = 0) {
  if (!Array.isArray(subSentences) || subSentences.length <= 1) return 0;
  const clamped = Math.max(0, Math.min(1, Number(progress) || 0));
  const weights = subSentences.map((s) => Math.max(1, String(s || '').trim().length));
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

/**
 * Formats a remaining Sleep Timer duration (in milliseconds) as MM:SS.
 */
export function formatSleepCountdown(remainingMs) {
  const totalSec = Math.max(0, Math.ceil((Number(remainingMs) || 0) / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

/**
 * Scores a DOM link/button candidate as a "Next Chapter" navigation control across
 * Vietnamese, English, Chinese, and Japanese web novel sites.
 * Returns a numeric score (<= 0 means reject; >= 40 is a confident Next Chapter link).
 */
export function scoreNextChapterCandidate({
  href = '',
  text = '',
  ariaLabel = '',
  title = '',
  rel = '',
  id = '',
  className = '',
  disabled = false,
  currentUrl = ''
} = {}) {
  if (disabled) return -100;
  const cleanHref = String(href || '').trim();
  const cleanText = String(text || '').replace(/\s+/g, ' ').trim();
  const label = `${cleanText} ${ariaLabel || ''} ${title || ''}`.replace(/\s+/g, ' ').trim();
  const lowerLabel = label.toLowerCase();
  const plainClasses = String(className || '')
    .split(/\s+/)
    .filter((cls) => cls && !cls.includes(':'))
    .join(' ');
  const attrs = `${id || ''} ${plainClasses}`.toLowerCase();
  const lowerRel = String(rel || '').toLowerCase();

  // Reject javascript: / anchor-only links unless it's an interactive button with clear next text
  if (cleanHref && (/^(javascript:|mailto:|tel:)/i.test(cleanHref) || cleanHref === '#')) {
    if (!/(chương sau|chương tiếp|next chapter|下一章|次の話|次へ)/i.test(lowerLabel)) {
      return -100;
    }
  }

  // Reject same-URL self-links
  if (cleanHref && currentUrl) {
    try {
      const a = new URL(cleanHref, currentUrl);
      const b = new URL(currentUrl);
      if (a.origin !== b.origin) return -80; // Avoid external ads / redirects
      if (a.pathname === b.pathname && a.search === b.search) return -80;
    } catch {
      // ignore malformed URL
    }
  }

  // Strongly reject Previous / TOC / Login / Comment / Bookmark / Home controls
  if (
    /(chương trước|trang trước|quay lại|mục lục|danh sách|trở về|prev|previous|back|index|toc|contents|上一章|上一页|目录|返回|前の話|前へ|目次|đăng nhập|login|comment|bình luận|report|báo lỗi)/i.test(
      lowerLabel
    ) ||
    /(^|[\s_-])(prev|previous|back|toc|index|menu|catalog|disabled)([\s_-]|$)/i.test(attrs)
  ) {
    return -100;
  }

  // Reject overly long sentences (unlikely to be a navigation button)
  if (cleanText.length > 48) return -50;

  let score = 0;

  // 1. Explicit HTML rel="next"
  if (/\bnext\b/.test(lowerRel)) score += 60;

  // 2. Strong multilingual "Next Chapter" phrases
  if (/(chương sau|chương tiếp|chap sau|chap tiếp|tập sau|next chapter|next ep|next episode|下一章|下章|次の話|次の章)/i.test(lowerLabel)) {
    score += 75;
  } else if (/^(tiếp|tiếp theo|sau|next|next\s*[›»→>]|下一[页頁]|次へ|›|»|→)$/i.test(cleanText)) {
    score += 48;
  } else if (/(tiếp theo|下一[页頁]|次へ|\bnext\b)/i.test(lowerLabel)) {
    score += 32;
  }

  // 3. Semantic id / class hints
  if (/(next[-_]?chap|chap[-_]?next|next[-_]?chapter|chapter[-_]?next|btn[-_]?next|j_chapternext|chapter_next)/i.test(attrs)) {
    score += 45;
  } else if (/(^|[\s_-])next([\s_-]|$)/i.test(attrs)) {
    score += 20;
  }

  // 4. Chapter-like URL bonus
  if (
    cleanHref &&
    /(\/|^)(chapter|chap|ch|chuong|episode|ep|c|reader|read)[-_/\s]?\d+|\/txt\/\d+\/\d+|\/\d+\.html?($|\?)/i.test(cleanHref)
  ) {
    score += 18;
  }

  return score;
}

/**
 * Splits a paragraph into ordered narration and quoted dialogue segments
 * so Multi-Voice Dialogue TTS can read narration with the primary voice
 * and quoted speech ("...", “...”, 「...」) with a separate dialogue voice.
 */
export function splitDialogueSegments(rawText) {
  const text = String(rawText || '').replace(/\r\n/g, '\n').trim();
  if (!text) return [];

  // Match double-quoted speech across Vietnamese/English/CJK quotation marks
  const quoteRe = /(“[^”\n]{2,}”|"[^"\n]{2,}"|「[^」\n]{2,}」|『[^』\n]{2,}』)/g;
  const segments = [];
  let lastIdx = 0;
  let match;

  while ((match = quoteRe.exec(text)) !== null) {
    if (match.index > lastIdx) {
      const narr = text.slice(lastIdx, match.index).replace(/\s+/g, ' ').trim();
      if (narr) segments.push({ text: narr, role: 'narration' });
    }
    const speech = match[0].replace(/\s+/g, ' ').trim();
    if (speech) segments.push({ text: speech, role: 'dialogue' });
    lastIdx = match.index + match[0].length;
  }

  if (lastIdx < text.length) {
    const tail = text.slice(lastIdx).replace(/\s+/g, ' ').trim();
    if (tail) segments.push({ text: tail, role: 'narration' });
  }

  return segments.length > 0 ? segments : [{ text: text.replace(/\s+/g, ' ').trim(), role: 'narration' }];
}
