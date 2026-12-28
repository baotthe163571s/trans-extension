/**
 * NovelLens AI — Client-side Spotify-Style Audiobook Video Exporter (v2.4.4+).
 * - Renders smooth 24fps Spotify-like scrolling lyrics with real-time word-by-word highlight
 * - Mixes cached chapter audio from IndexedDB via Web Audio + MediaRecorder (720p .webm)
 * - Patches WebM EBML Segment > Info > Duration header so exported videos are 100% seekable
 *   (enables scrubbing / next / back / timeline jump in Chrome, VLC, and Windows Media Player)
 */
(() => {
  if (window.NovelLensTtsVideoExporter) return;

  const FONT_FAMILY = '"Segoe UI", system-ui, -apple-system, Roboto, "Helvetica Neue", Arial, sans-serif';

  function formatTime(sec) {
    const s = Math.max(0, Math.floor(Number(sec) || 0));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
  }

  function splitIntoDisplaySentences(rawText) {
    const clean = String(rawText || '')
      .normalize('NFC')
      .replace(/\s+/g, ' ')
      .trim();
    if (!clean) return [];
    const parts = clean.match(/[^.!?…]+(?:[.!?…]+["”'’)\]]*|$)/g) || [clean];
    const out = [];
    for (const p of parts) {
      const t = p.trim();
      if (!t) continue;
      // If a single sentence is super long (> 130 chars), split softly at comma/semicolon for readable lyrics lines
      if (t.length > 130) {
        const subs = t.split(/(?<=[,;:\-—])\s+/);
        let buf = '';
        for (const sub of subs) {
          if (buf && buf.length + 1 + sub.length > 110) {
            out.push(buf.trim());
            buf = sub;
          } else {
            buf = buf ? `${buf} ${sub}` : sub;
          }
        }
        if (buf.trim()) out.push(buf.trim());
      } else {
        out.push(t);
      }
    }
    return out.length > 0 ? out : [clean];
  }

  function wrapWordsIntoLines(ctx, text, maxWidth) {
    const words = String(text || '').normalize('NFC').split(/\s+/).filter(Boolean);
    const lines = [];
    let curWords = [];
    let curStr = '';
    for (const w of words) {
      const test = curStr ? `${curStr} ${w}` : w;
      if (ctx.measureText(test).width > maxWidth && curWords.length > 0) {
        lines.push(curWords);
        curWords = [w];
        curStr = w;
      } else {
        curWords.push(w);
        curStr = test;
      }
    }
    if (curWords.length > 0) lines.push(curWords);
    return lines;
  }

  function dataUrlToArrayBuffer(dataUrl) {
    const str = String(dataUrl || '');
    const comma = str.indexOf(',');
    if (comma < 0) return new ArrayBuffer(0);
    const bin = atob(str.slice(comma + 1));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes.buffer;
  }

  // ---------------------------------------------------------------------------
  // Zero-dependency WebM EBML Duration Patcher (makes MediaRecorder .webm seekable!)
  // ---------------------------------------------------------------------------
  function readEbmlVint(bytes, offset) {
    if (offset >= bytes.length) return null;
    const first = bytes[offset];
    if (first === 0) return null;
    let len = 1;
    let mask = 0x80;
    while (len <= 8 && (first & mask) === 0) {
      mask >>= 1;
      len++;
    }
    if (len > 8 || offset + len > bytes.length) return null;
    let value = first & (mask - 1);
    let allOnes = value === mask - 1;
    for (let i = 1; i < len; i++) {
      const b = bytes[offset + i];
      value = value * 256 + b;
      if (b !== 0xff) allOnes = false;
    }
    return { length: len, value, isUnknown: allOnes };
  }

  function encodeEbmlVintSize(value, preferredLen = 1) {
    let len = Math.max(1, preferredLen);
    while (len < 8) {
      const maxVal = Math.pow(2, 7 * len) - 2;
      if (value <= maxVal) break;
      len++;
    }
    const out = new Uint8Array(len);
    let v = value;
    for (let i = len - 1; i >= 0; i--) {
      out[i] = v & 0xff;
      v = Math.floor(v / 256);
    }
    out[0] |= 1 << (8 - len);
    return out;
  }

  function findPattern(bytes, pattern, start = 0, end = bytes.length) {
    const limit = Math.min(end, bytes.length) - pattern.length;
    outer: for (let i = start; i <= limit; i++) {
      for (let j = 0; j < pattern.length; j++) {
        if (bytes[i + j] !== pattern[j]) continue outer;
      }
      return i;
    }
    return -1;
  }

  function patchWebmDuration(inputBytes, durationMs) {
    try {
      if (!(inputBytes instanceof Uint8Array) || inputBytes.length < 64) return inputBytes;
      if (!Number.isFinite(durationMs) || durationMs <= 0) return inputBytes;

      // Locate Segment (18 53 80 67) and Info (15 49 A9 66) near header
      const segIdx = findPattern(inputBytes, [0x18, 0x53, 0x80, 0x67], 0, 512);
      if (segIdx < 0) return inputBytes;
      const segSizeVint = readEbmlVint(inputBytes, segIdx + 4);
      if (!segSizeVint) return inputBytes;

      const infoIdx = findPattern(inputBytes, [0x15, 0x49, 0xa9, 0x66], segIdx + 4, 2048);
      if (infoIdx < 0) return inputBytes;
      const infoSizePos = infoIdx + 4;
      const infoSizeVint = readEbmlVint(inputBytes, infoSizePos);
      if (!infoSizeVint || infoSizeVint.isUnknown) return inputBytes;

      const infoBodyStart = infoSizePos + infoSizeVint.length;
      const infoBodyEnd = infoBodyStart + infoSizeVint.value;
      if (infoBodyEnd > inputBytes.length) return inputBytes;

      // Read TimestampScale (2A D7 B1) if present (default = 1,000,000 ns = 1 ms)
      let timestampScale = 1000000;
      const tsIdx = findPattern(inputBytes, [0x2a, 0xd7, 0xb1], infoBodyStart, infoBodyEnd);
      if (tsIdx >= 0) {
        const tsSize = readEbmlVint(inputBytes, tsIdx + 3);
        if (tsSize && tsSize.value >= 1 && tsSize.value <= 8) {
          let val = 0;
          for (let i = 0; i < tsSize.value; i++) {
            val = val * 256 + inputBytes[tsIdx + 3 + tsSize.length + i];
          }
          if (val > 0) timestampScale = val;
        }
      }

      const scaledDuration = (durationMs * 1000000) / timestampScale;

      // If Duration (44 89) already exists inside Info, overwrite in-place
      const durIdx = findPattern(inputBytes, [0x44, 0x89], infoBodyStart, infoBodyEnd);
      if (durIdx >= 0) {
        const durSize = readEbmlVint(inputBytes, durIdx + 2);
        if (durSize && (durSize.value === 4 || durSize.value === 8)) {
          const out = new Uint8Array(inputBytes);
          const dv = new DataView(out.buffer, durIdx + 2 + durSize.length, durSize.value);
          if (durSize.value === 8) dv.setFloat64(0, scaledDuration, false);
          else dv.setFloat32(0, scaledDuration, false);
          return out;
        }
      }

      // Only insert new bytes when Segment has unknown size (standard MediaRecorder output)
      if (!segSizeVint.isUnknown) return inputBytes;

      // Build 11-byte Duration element: [0x44, 0x89, 0x88, <8-byte float64>]
      const durElem = new Uint8Array(11);
      durElem[0] = 0x44;
      durElem[1] = 0x89;
      durElem[2] = 0x88;
      new DataView(durElem.buffer).setFloat64(3, scaledDuration, false);

      const newInfoSize = infoSizeVint.value + durElem.length;
      const newInfoSizeBytes = encodeEbmlVintSize(newInfoSize, infoSizeVint.length);
      const sizeDelta = newInfoSizeBytes.length - infoSizeVint.length;

      const out = new Uint8Array(inputBytes.length + sizeDelta + durElem.length);
      let cursor = 0;
      out.set(inputBytes.subarray(0, infoSizePos), cursor);
      cursor += infoSizePos;
      out.set(newInfoSizeBytes, cursor);
      cursor += newInfoSizeBytes.length;
      out.set(inputBytes.subarray(infoBodyStart, infoBodyEnd), cursor);
      cursor += infoBodyEnd - infoBodyStart;
      out.set(durElem, cursor);
      cursor += durElem.length;
      out.set(inputBytes.subarray(infoBodyEnd), cursor);
      return out;
    } catch {
      return inputBytes;
    }
  }

  // ---------------------------------------------------------------------------
  // Spotify-Style Scrolling Lyrics Canvas Renderer
  // ---------------------------------------------------------------------------
  function buildStaticBackground(width, height, title) {
    const bg = document.createElement('canvas');
    bg.width = width;
    bg.height = height;
    const bctx = bg.getContext('2d');

    const bgGrad = bctx.createLinearGradient(0, 0, 0, height);
    bgGrad.addColorStop(0, '#171310');
    bgGrad.addColorStop(0.5, '#1e1813');
    bgGrad.addColorStop(1, '#120f0d');
    bctx.fillStyle = bgGrad;
    bctx.fillRect(0, 0, width, height);

    const glow = bctx.createRadialGradient(width * 0.5, height * 0.48, 30, width * 0.5, height * 0.48, 420);
    glow.addColorStop(0, 'rgba(245, 158, 11, 0.13)');
    glow.addColorStop(1, 'rgba(245, 158, 11, 0)');
    bctx.fillStyle = glow;
    bctx.fillRect(0, 0, width, height);

    bctx.fillStyle = '#f59e0b';
    bctx.font = `700 20px ${FONT_FAMILY}`;
    bctx.fillText('NovelLens AI • Audiobook', 72, 52);

    bctx.fillStyle = '#a8a29e';
    bctx.font = `500 17px ${FONT_FAMILY}`;
    const cleanTitle = String(title || '').normalize('NFC').slice(0, 82);
    bctx.fillText(cleanTitle, 72, 82);

    return bg;
  }

  function buildLyricsLayout(ctx, timeline, maxTextWidth) {
    const blocks = [];
    let yCursor = 0;
    const activeLineHeight = 46;
    const gapBetweenBlocks = 34;

    ctx.font = `700 32px ${FONT_FAMILY}`;
    for (const entry of timeline) {
      const lines = wrapWordsIntoLines(ctx, entry.text, maxTextWidth);
      const lineStrings = lines.map((w) => w.join(' '));
      const lineWidths = lineStrings.map((s) => ctx.measureText(s).width);
      const totalWidth = Math.max(1, lineWidths.reduce((a, b) => a + b, 0));
      const height = Math.max(1, lines.length) * activeLineHeight;
      blocks.push({
        ...entry,
        lines,
        lineStrings,
        lineWidths,
        totalWidth,
        y: yCursor,
        height,
        centerY: yCursor + height / 2
      });
      yCursor += height + gapBetweenBlocks;
    }
    return blocks;
  }

  function drawSpotifyFrame(ctx, { bgCanvas, width, height, blocks, activeIdx, sentProgress, scrollY, elapsedSec, totalSec, chunkNum, totalChunks }) {
    // 1. Fast blit pre-rendered background + header (0 gradient allocations per frame)
    ctx.drawImage(bgCanvas, 0, 0);

    // 2. Clipped scrolling Spotify-style lyrics viewport
    const viewTop = 108;
    const viewBottom = height - 92;
    const viewCenterY = (viewTop + viewBottom) / 2;
    const leftX = 88;
    const lineHeight = 46;

    ctx.save();
    ctx.beginPath();
    ctx.rect(0, viewTop, width, viewBottom - viewTop);
    ctx.clip();

    for (let i = 0; i < blocks.length; i++) {
      const b = blocks[i];
      const drawTopY = viewCenterY + (b.y - scrollY);
      if (drawTopY + b.height < viewTop - 60 || drawTopY > viewBottom + 60) continue;

      const isActive = i === activeIdx;
      const isPast = i < activeIdx;

      if (isActive) {
        // Active accent bar on the left
        ctx.fillStyle = '#f59e0b';
        ctx.beginPath();
        ctx.roundRect(leftX - 24, drawTopY + 6, 5, Math.max(28, b.height - 12), 3);
        ctx.fill();

        ctx.font = `700 32px ${FONT_FAMILY}`;
        // Smooth pixel-level Spotify karaoke sweep across every line of the active sentence
        const targetSweepPx = Math.max(0, Math.min(1, sentProgress)) * b.totalWidth;
        let accPx = 0;

        for (let lIdx = 0; lIdx < b.lineStrings.length; lIdx++) {
          const lineStr = b.lineStrings[lIdx];
          const lineW = b.lineWidths[lIdx];
          const y = drawTopY + 34 + lIdx * lineHeight;

          // Base soft-cream text
          ctx.fillStyle = 'rgba(254, 243, 199, 0.42)';
          ctx.fillText(lineStr, leftX, y);

          // Glowing golden-white swept portion (pixel-smooth, zero choppy word jumps!)
          const lineFillPx = Math.max(0, Math.min(lineW, targetSweepPx - accPx));
          if (lineFillPx > 0.5) {
            ctx.save();
            ctx.beginPath();
            ctx.rect(leftX - 2, drawTopY + lIdx * lineHeight, lineFillPx + 4, lineHeight + 6);
            ctx.clip();
            ctx.fillStyle = '#fef08a';
            ctx.fillText(lineStr, leftX, y);
            ctx.restore();
          }
          accPx += lineW;
        }
      } else {
        ctx.font = `600 28px ${FONT_FAMILY}`;
        ctx.fillStyle = isPast ? 'rgba(231, 226, 217, 0.30)' : 'rgba(231, 226, 217, 0.46)';
        for (let lIdx = 0; lIdx < b.lineStrings.length; lIdx++) {
          const y = drawTopY + 32 + lIdx * lineHeight;
          ctx.fillText(b.lineStrings[lIdx], leftX, y);
        }
      }
    }

    // Soft top & bottom fade masks
    const topFade = ctx.createLinearGradient(0, viewTop, 0, viewTop + 68);
    topFade.addColorStop(0, '#171310');
    topFade.addColorStop(1, 'rgba(23, 19, 16, 0)');
    ctx.fillStyle = topFade;
    ctx.fillRect(0, viewTop, width, 68);

    const botFade = ctx.createLinearGradient(0, viewBottom - 68, 0, viewBottom);
    botFade.addColorStop(0, 'rgba(18, 15, 13, 0)');
    botFade.addColorStop(1, '#120f0d');
    ctx.fillStyle = botFade;
    ctx.fillRect(0, viewBottom - 68, width, 68);

    ctx.restore();

    // 3. Bottom live progress bar + timestamp
    const barX = 72;
    const barY = height - 42;
    const barW = width - 144;
    const pct = totalSec > 0 ? Math.max(0, Math.min(1, elapsedSec / totalSec)) : 0;

    ctx.fillStyle = 'rgba(255, 255, 255, 0.14)';
    ctx.beginPath();
    ctx.roundRect(barX, barY, barW, 6, 3);
    ctx.fill();

    const fillW = Math.max(6, Math.round(barW * pct));
    ctx.fillStyle = '#f59e0b';
    ctx.beginPath();
    ctx.roundRect(barX, barY, fillW, 6, 3);
    ctx.fill();

    ctx.fillStyle = '#fef3c7';
    ctx.beginPath();
    ctx.arc(barX + fillW, barY + 3, 6, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = '#d6d3d1';
    ctx.font = `600 15px ${FONT_FAMILY}`;
    ctx.fillText(`${formatTime(elapsedSec)} / ${formatTime(totalSec)}`, barX, barY - 12);

    const rightMeta = `Đoạn ${chunkNum}/${totalChunks}`;
    const metaW = ctx.measureText(rightMeta).width;
    ctx.fillStyle = '#a8a29e';
    ctx.fillText(rightMeta, barX + barW - metaW, barY - 12);
  }

  async function exportChapterVideo({ chapterKey, title = document.title, chunksText = [], playbackRate = 1.15, onProgress } = {}) {
    const store = window.NovelLensTtsAudioStore;
    if (!store) return { ok: false, error: 'Bộ lưu âm thanh chưa sẵn sàng.' };
    if (typeof MediaRecorder === 'undefined') {
      return { ok: false, error: 'Trình duyệt không hỗ trợ MediaRecorder để xuất video.' };
    }

    const cached = await store.getChapterChunks(chapterKey);
    if (!cached || cached.length === 0) {
      return { ok: false, error: 'Chưa có âm thanh nào được lưu. Hãy bấm Nghe đọc chương này trước!' };
    }

    const effRate = Math.max(0.85, Math.min(1.8, Number(playbackRate) || 1.15));
    const width = 1280;
    const height = 720;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    const bgCanvas = buildStaticBackground(width, height, title);

    const audioCtx = new (window.AudioContext || window.webkitAudioContext)();

    // 1. Pre-decode all audio chunks so we know exact total duration & build the full Spotify sentence timeline!
    const decodedChunks = [];
    const timeline = [];
    let timeCursorSec = 0;

    for (let i = 0; i < cached.length; i++) {
      const item = cached[i];
      const buf = dataUrlToArrayBuffer(item.audioDataUrl);
      if (buf.byteLength === 0) continue;
      let decoded;
      try {
        decoded = await audioCtx.decodeAudioData(buf);
      } catch {
        continue;
      }
      const chunkDur = Math.max(0.1, (Number(decoded.duration) || 0.1) / effRate);
      const rawText = chunksText[item.chunkIndex] || `Đoạn ${i + 1}`;
      const sentences = splitIntoDisplaySentences(rawText);
      const weights = sentences.map((s) => Math.max(1, s.length));
      const totalWeight = weights.reduce((a, b) => a + b, 0);

      let localStart = timeCursorSec;
      for (let sIdx = 0; sIdx < sentences.length; sIdx++) {
        const segDur = (chunkDur * weights[sIdx]) / totalWeight;
        timeline.push({
          text: sentences[sIdx],
          startSec: localStart,
          endSec: localStart + segDur,
          chunkOrder: decodedChunks.length + 1
        });
        localStart += segDur;
      }

      decodedChunks.push({ decoded, startSec: timeCursorSec, durationSec: chunkDur });
      timeCursorSec += chunkDur;
    }

    if (decodedChunks.length === 0 || timeline.length === 0) {
      audioCtx.close().catch(() => {});
      return { ok: false, error: 'Không giải mã được dữ liệu âm thanh đã lưu.' };
    }

    const totalSec = timeCursorSec;
    const blocks = buildLyricsLayout(ctx, timeline, width - 176);

    const dest = audioCtx.createMediaStreamDestination();
    const videoStream = canvas.captureStream(30);
    const combined = new MediaStream([
      ...videoStream.getVideoTracks(),
      ...dest.stream.getAudioTracks()
    ]);

    // Prefer VP8 (hardware-accelerated real-time encoding in Chrome, 3-5x lighter than VP9 -> zero stutter!)
    const mimeType = MediaRecorder.isTypeSupported('video/webm;codecs=vp8,opus')
      ? 'video/webm;codecs=vp8,opus'
      : MediaRecorder.isTypeSupported('video/webm;codecs=vp9,opus')
        ? 'video/webm;codecs=vp9,opus'
        : 'video/webm';
    const recorder = new MediaRecorder(combined, { mimeType, videoBitsPerSecond: 2200000 });
    const recordedChunks = [];
    recorder.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) recordedChunks.push(e.data);
    };

    const stoppedPromise = new Promise((resolve) => {
      recorder.onstop = () => resolve();
    });

    // 2. Smooth 30fps time-delta animation (rAF + background timer fallback)
    let smoothScrollY = blocks[0]?.centerY || 0;
    let activeChunkNum = 1;
    const recordStartAudioTime = audioCtx.currentTime;
    let lastTickPerf = performance.now();
    let animRunning = true;
    let rafId = 0;

    const renderTick = () => {
      const nowPerf = performance.now();
      const dt = Math.min(0.1, Math.max(0.004, (nowPerf - lastTickPerf) / 1000));
      lastTickPerf = nowPerf;

      const elapsedSec = Math.min(totalSec, Math.max(0, audioCtx.currentTime - recordStartAudioTime));
      // Slight +0.12s lead so the golden text sweep feels crisp and never lags behind the spoken voice
      const leadSec = Math.min(totalSec, elapsedSec + 0.12);
      let activeIdx = 0;
      for (let i = 0; i < blocks.length; i++) {
        if (leadSec >= blocks[i].startSec) activeIdx = i;
        else break;
      }
      const activeBlock = blocks[activeIdx] || blocks[0];
      const segDur = Math.max(0.05, activeBlock.endSec - activeBlock.startSec);
      const sentProgress = Math.max(0, Math.min(1, ((leadSec - activeBlock.startSec) / segDur) * 1.05));
      const targetY = activeBlock.centerY;
      // Frame-rate independent exponential smoothing (silky Spotify glide!)
      const alpha = 1 - Math.exp(-12 * dt);
      smoothScrollY += (targetY - smoothScrollY) * alpha;

      drawSpotifyFrame(ctx, {
        bgCanvas,
        width,
        height,
        blocks,
        activeIdx,
        sentProgress,
        scrollY: smoothScrollY,
        elapsedSec,
        totalSec,
        chunkNum: activeBlock.chunkOrder || activeChunkNum,
        totalChunks: decodedChunks.length
      });
    };

    const rafLoop = () => {
      if (!animRunning) return;
      renderTick();
      rafId = requestAnimationFrame(rafLoop);
    };

    renderTick();
    rafId = requestAnimationFrame(rafLoop);
    // Keep rendering smoothly at 30fps even if user switches tabs (rAF throttles in hidden tabs)
    const fallbackTimer = setInterval(() => {
      if (document.hidden && animRunning) renderTick();
    }, 33);
    recorder.start(250);

    try {
      for (let i = 0; i < decodedChunks.length; i++) {
        activeChunkNum = i + 1;
        onProgress?.(i + 1, decodedChunks.length, 'render');
        await new Promise((resolve) => {
          const src = audioCtx.createBufferSource();
          src.buffer = decodedChunks[i].decoded;
          src.playbackRate.value = effRate;
          src.connect(dest);
          src.onended = () => resolve();
          src.start();
        });
      }
      renderTick();
    } finally {
      animRunning = false;
      cancelAnimationFrame(rafId);
      clearInterval(fallbackTimer);
      recorder.stop();
      await stoppedPromise;
      audioCtx.close().catch(() => {});
    }

    const rawBlob = new Blob(recordedChunks, { type: mimeType });
    if (rawBlob.size === 0) {
      return { ok: false, error: 'Không tạo được dữ liệu video.' };
    }

    // 3. Patch EBML Duration header so seekbar / skip forward / skip backward work in all video players!
    const rawBytes = new Uint8Array(await rawBlob.arrayBuffer());
    const seekableBytes = patchWebmDuration(rawBytes, Math.round(totalSec * 1000));
    const finalBlob = new Blob([seekableBytes], { type: mimeType });

    const url = URL.createObjectURL(finalBlob);
    const a = document.createElement('a');
    const safeName = String(title || 'novellens-video')
      .replace(/[<>:"/\\|?*\x00-\x1F]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 70) || 'novellens-video';
    a.href = url;
    a.download = `${safeName}.webm`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    return { ok: true, count: decodedChunks.length, bytes: finalBlob.size, durationSec: Math.round(totalSec) };
  }

  async function exportVideoFromAudioDataUrl({
    audioDataUrl,
    title = 'novellens-video',
    filename = '',
    text = '',
    playbackRate = 1.15,
    onProgress
  } = {}) {
    if (typeof MediaRecorder === 'undefined') {
      return { ok: false, error: 'Trình duyệt không hỗ trợ MediaRecorder để xuất video.' };
    }
    if (!audioDataUrl) {
      return { ok: false, error: 'Thiếu dữ liệu âm thanh để xuất video.' };
    }

    const effRate = Math.max(0.85, Math.min(1.8, Number(playbackRate) || 1.15));
    const width = 1280;
    const height = 720;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    const bgCanvas = buildStaticBackground(width, height, title);

    const audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    const rawAudioBuf = dataUrlToArrayBuffer(audioDataUrl);
    if (rawAudioBuf.byteLength === 0) {
      audioCtx.close().catch(() => {});
      return { ok: false, error: 'Dữ liệu âm thanh rỗng.' };
    }

    let decoded;
    try {
      decoded = await audioCtx.decodeAudioData(rawAudioBuf);
    } catch {
      audioCtx.close().catch(() => {});
      return { ok: false, error: 'Không giải mã được file âm thanh của chương.' };
    }

    const totalSec = Math.max(0.2, (Number(decoded.duration) || 0.2) / effRate);
    const sentences = splitIntoDisplaySentences(text || title);
    const weights = sentences.map((s) => Math.max(1, s.length));
    const totalWeight = weights.reduce((a, b) => a + b, 0);

    const timeline = [];
    let cursorSec = 0;
    for (let i = 0; i < sentences.length; i++) {
      const segDur = (totalSec * weights[i]) / totalWeight;
      timeline.push({
        text: sentences[i],
        startSec: cursorSec,
        endSec: cursorSec + segDur,
        chunkOrder: i + 1
      });
      cursorSec += segDur;
    }

    const blocks = buildLyricsLayout(ctx, timeline, width - 176);

    const dest = audioCtx.createMediaStreamDestination();
    const videoStream = canvas.captureStream(30);
    const combined = new MediaStream([
      ...videoStream.getVideoTracks(),
      ...dest.stream.getAudioTracks()
    ]);

    const mimeType = MediaRecorder.isTypeSupported('video/webm;codecs=vp8,opus')
      ? 'video/webm;codecs=vp8,opus'
      : MediaRecorder.isTypeSupported('video/webm;codecs=vp9,opus')
        ? 'video/webm;codecs=vp9,opus'
        : 'video/webm';
    const recorder = new MediaRecorder(combined, { mimeType, videoBitsPerSecond: 2200000 });
    const recordedChunks = [];
    recorder.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) recordedChunks.push(e.data);
    };

    const stoppedPromise = new Promise((resolve) => {
      recorder.onstop = () => resolve();
    });

    let smoothScrollY = blocks[0]?.centerY || 0;
    const recordStartAudioTime = audioCtx.currentTime;
    let lastTickPerf = performance.now();
    let lastPctReported = -1;
    let animRunning = true;
    let rafId = 0;

    const renderTick = () => {
      const nowPerf = performance.now();
      const dt = Math.min(0.1, Math.max(0.004, (nowPerf - lastTickPerf) / 1000));
      lastTickPerf = nowPerf;

      const elapsedSec = Math.min(totalSec, Math.max(0, audioCtx.currentTime - recordStartAudioTime));
      const leadSec = Math.min(totalSec, elapsedSec + 0.12);
      let activeIdx = 0;
      for (let i = 0; i < blocks.length; i++) {
        if (leadSec >= blocks[i].startSec) activeIdx = i;
        else break;
      }
      const activeBlock = blocks[activeIdx] || blocks[0];
      const segDur = Math.max(0.05, activeBlock.endSec - activeBlock.startSec);
      const sentProgress = Math.max(0, Math.min(1, ((leadSec - activeBlock.startSec) / segDur) * 1.05));
      const alpha = 1 - Math.exp(-12 * dt);
      smoothScrollY += (activeBlock.centerY - smoothScrollY) * alpha;

      drawSpotifyFrame(ctx, {
        bgCanvas,
        width,
        height,
        blocks,
        activeIdx,
        sentProgress,
        scrollY: smoothScrollY,
        elapsedSec,
        totalSec,
        chunkNum: activeIdx + 1,
        totalChunks: blocks.length
      });

      const pct = Math.min(100, Math.round((elapsedSec / totalSec) * 100));
      if (pct !== lastPctReported) {
        lastPctReported = pct;
        onProgress?.(pct, 100, 'render');
      }
    };

    const rafLoop = () => {
      if (!animRunning) return;
      renderTick();
      rafId = requestAnimationFrame(rafLoop);
    };

    renderTick();
    rafId = requestAnimationFrame(rafLoop);
    const fallbackTimer = setInterval(() => {
      if (document.hidden && animRunning) renderTick();
    }, 33);
    recorder.start(250);

    try {
      await new Promise((resolve) => {
        const src = audioCtx.createBufferSource();
        src.buffer = decoded;
        src.playbackRate.value = effRate;
        src.connect(dest);
        src.onended = () => resolve();
        src.start();
      });
      renderTick();
    } finally {
      animRunning = false;
      cancelAnimationFrame(rafId);
      clearInterval(fallbackTimer);
      recorder.stop();
      await stoppedPromise;
      audioCtx.close().catch(() => {});
    }

    const rawBlob = new Blob(recordedChunks, { type: mimeType });
    if (rawBlob.size === 0) {
      return { ok: false, error: 'Không tạo được dữ liệu video.' };
    }

    const rawBytes = new Uint8Array(await rawBlob.arrayBuffer());
    const seekableBytes = patchWebmDuration(rawBytes, Math.round(totalSec * 1000));
    const finalBlob = new Blob([seekableBytes], { type: mimeType });

    const url = URL.createObjectURL(finalBlob);
    const a = document.createElement('a');
    const safeName = String(filename || title || 'novellens-video')
      .replace(/\.webm$/i, '')
      .replace(/[<>:"/\\|?*\x00-\x1F]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 80) || 'novellens-video';
    a.href = url;
    a.download = `${safeName}.webm`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    return { ok: true, bytes: finalBlob.size, durationSec: Math.round(totalSec), sentences: blocks.length };
  }

  window.NovelLensTtsVideoExporter = {
    exportChapterVideo,
    exportVideoFromAudioDataUrl,
    patchWebmDuration
  };
})();
