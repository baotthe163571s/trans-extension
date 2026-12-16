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
