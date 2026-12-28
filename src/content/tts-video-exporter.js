/**
 * NovelLens AI — Client-side Chapter Video Exporter (v2.4.4).
 * Renders Zen Reader text + live sentence focus highlight onto a 720p Canvas,
 * mixes cached chapter audio from IndexedDB via Web Audio + MediaRecorder,
 * and downloads a standalone .webm video (0 server/DB storage).
 */
(() => {
  if (window.NovelLensTtsVideoExporter) return;

  function wrapLines(ctx, text, maxWidth) {
    const words = String(text || '').split(/\s+/).filter(Boolean);
    const lines = [];
    let cur = '';
    for (const w of words) {
      const test = cur ? `${cur} ${w}` : w;
      if (ctx.measureText(test).width > maxWidth && cur) {
        lines.push(cur);
        cur = w;
      } else {
        cur = test;
      }
    }
    if (cur) lines.push(cur);
    return lines;
  }

  function drawFrame(ctx, { width, height, title, text, index, total }) {
    // Warm dark sepia background
    ctx.fillStyle = '#181512';
    ctx.fillRect(0, 0, width, height);

    // Subtle header bar
    ctx.fillStyle = '#f59e0b';
    ctx.font = 'bold 22px "Be Vietnam Pro", system-ui, sans-serif';
    ctx.fillText('NovelLens AI — Audiobook', 64, 58);

    ctx.fillStyle = '#a8a29e';
    ctx.font = '18px "Be Vietnam Pro", system-ui, sans-serif';
    const cleanTitle = String(title || '').slice(0, 72);
    ctx.fillText(cleanTitle, 64, 92);

    // Focus card
    const cardX = 56;
    const cardY = 128;
    const cardW = width - 112;
    const cardH = height - 210;
    ctx.fillStyle = 'rgba(255, 255, 255, 0.04)';
    ctx.strokeStyle = 'rgba(245, 158, 11, 0.45)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.roundRect(cardX, cardY, cardW, cardH, 16);
    ctx.fill();
    ctx.stroke();

    // Focused spoken text
    ctx.fillStyle = '#fef3c7';
    ctx.font = '600 30px "Segoe UI", system-ui, -apple-system, Roboto, sans-serif';
    const lines = wrapLines(ctx, String(text || '').normalize('NFC'), cardW - 80).slice(0, 10);
    const lineHeight = 46;
    const startY = cardY + Math.max(64, (cardH - lines.length * lineHeight) / 2 + 24);
    lines.forEach((line, i) => {
      ctx.fillText(line, cardX + 40, startY + i * lineHeight);
    });

    // Progress bar at bottom
    const barX = 64;
    const barY = height - 44;
    const barW = width - 128;
    ctx.fillStyle = 'rgba(255,255,255,0.12)';
    ctx.fillRect(barX, barY, barW, 8);
    const pct = total > 0 ? Math.min(1, (index + 1) / total) : 0;
    ctx.fillStyle = '#f59e0b';
    ctx.fillRect(barX, barY, Math.round(barW * pct), 8);

    ctx.fillStyle = '#d6d3d1';
    ctx.font = '16px system-ui, sans-serif';
    ctx.fillText(`Đoạn ${index + 1}/${total}`, barX, barY - 12);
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

  async function exportChapterVideo({ chapterKey, title = document.title, chunksText = [], onProgress } = {}) {
    const store = window.NovelLensTtsAudioStore;
    if (!store) return { ok: false, error: 'Bộ lưu âm thanh chưa sẵn sàng.' };
    if (typeof MediaRecorder === 'undefined') {
      return { ok: false, error: 'Trình duyệt không hỗ trợ MediaRecorder để xuất video.' };
    }

    const cached = await store.getChapterChunks(chapterKey);
    if (!cached || cached.length === 0) {
      return { ok: false, error: 'Chưa có âm thanh nào được lưu. Hãy bấm Nghe đọc chương này trước!' };
    }

    const width = 1280;
    const height = 720;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');

    const audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    const dest = audioCtx.createMediaStreamDestination();
    const videoStream = canvas.captureStream(24);
    const combined = new MediaStream([
      ...videoStream.getVideoTracks(),
      ...dest.stream.getAudioTracks()
    ]);

    const mimeType = MediaRecorder.isTypeSupported('video/webm;codecs=vp9,opus')
      ? 'video/webm;codecs=vp9,opus'
      : 'video/webm';
    const recorder = new MediaRecorder(combined, { mimeType });
    const recordedChunks = [];
    recorder.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) recordedChunks.push(e.data);
    };

    const stoppedPromise = new Promise((resolve) => {
      recorder.onstop = () => resolve();
    });

    recorder.start(250);
    try {
      for (let i = 0; i < cached.length; i++) {
        const item = cached[i];
        const spokenText = chunksText[item.chunkIndex] || `Đoạn ${i + 1}`;
        drawFrame(ctx, { width, height, title, text: spokenText, index: i, total: cached.length });
        onProgress?.(i + 1, cached.length);

        const buf = dataUrlToArrayBuffer(item.audioDataUrl);
        if (buf.byteLength === 0) continue;
        const decoded = await audioCtx.decodeAudioData(buf);
        await new Promise((resolve) => {
          const src = audioCtx.createBufferSource();
          src.buffer = decoded;
          src.connect(dest);
          src.onended = () => resolve();
          src.start();
        });
      }
    } finally {
      recorder.stop();
      await stoppedPromise;
      audioCtx.close().catch(() => {});
    }

    const blob = new Blob(recordedChunks, { type: mimeType });
    if (blob.size === 0) {
      return { ok: false, error: 'Không tạo được dữ liệu video.' };
    }
    const url = URL.createObjectURL(blob);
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
    return { ok: true, count: cached.length, bytes: blob.size };
  }

  window.NovelLensTtsVideoExporter = { exportChapterVideo };
})();
