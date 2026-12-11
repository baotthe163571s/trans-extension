/**
 * NovelLens AI — Manga / Webtoon Canvas Overlay Renderer.
 * Draws adaptive masking (solid background fill for clean speech bubbles & white margins,
 * soft blur backdrop for bubble-less thoughts / floating text / SFX over artwork)
 * and auto-fitted Vietnamese/target typesetting on a synchronized <canvas> over each <img>.
 */
(() => {
  window.NovelLens = window.NovelLens || {};

  // Map<HTMLImageElement, { canvas, resizeObserver, dataUrl, regions, maskMode }>
  const overlays = new Map();
  let overlaysVisible = true;
  let globalScrollResizeBound = false;

  function loadImageFromDataUrl(dataUrl) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('Không thể giải mã ảnh để đắp Canvas.'));
      img.src = dataUrl;
    });
  }

  function normalizeBox(bbox, imgW, imgH, pad = 4) {
    const [ymin, xmin, ymax, xmax] = bbox.map((v) => Math.max(0, Math.min(1000, Number(v) || 0)));
    const x1 = Math.max(0, Math.floor((xmin / 1000) * imgW) - pad);
    const y1 = Math.max(0, Math.floor((ymin / 1000) * imgH) - pad);
    const x2 = Math.min(imgW, Math.ceil((xmax / 1000) * imgW) + pad);
    const y2 = Math.min(imgH, Math.ceil((ymax / 1000) * imgH) + pad);
    return { x: x1, y: y1, width: Math.max(0, x2 - x1), height: Math.max(0, y2 - y1) };
  }

  /**
   * Samples border pixels around a bounding box directly from a pre-fetched Uint8ClampedArray
   * (1 single GPU->CPU readback per image instead of 28 per bubble -> ~50x faster).
   */
  function sampleBorderColor(pixels, rect, maxW, maxH) {
    if (!pixels || maxW <= 0 || maxH <= 0) {
      return { r: 255, g: 255, b: 255, variance: 0, isDark: false };
    }
    const samples = [];
    const pushPx = (px, py) => {
      const cx = Math.max(0, Math.min(maxW - 1, Math.round(px)));
      const cy = Math.max(0, Math.min(maxH - 1, Math.round(py)));
      const offset = (cy * maxW + cx) * 4;
      samples.push([pixels[offset], pixels[offset + 1], pixels[offset + 2]]);
    };

    const steps = 6;
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      pushPx(rect.x + rect.width * t, rect.y);
      pushPx(rect.x + rect.width * t, rect.y + rect.height);
      pushPx(rect.x, rect.y + rect.height * t);
      pushPx(rect.x + rect.width, rect.y + rect.height * t);
    }

    if (samples.length === 0) {
      return { r: 255, g: 255, b: 255, variance: 0, isDark: false };
    }

    let sumR = 0;
    let sumG = 0;
    let sumB = 0;
    for (const [r, g, b] of samples) {
      sumR += r;
      sumG += g;
      sumB += b;
    }
    const r = Math.round(sumR / samples.length);
    const g = Math.round(sumG / samples.length);
    const b = Math.round(sumB / samples.length);

    let diffSum = 0;
    for (const [sr, sg, sb] of samples) {
      diffSum += Math.abs(sr - r) + Math.abs(sg - g) + Math.abs(sb - b);
    }
    const variance = diffSum / (samples.length * 3);
    const luminance = 0.299 * r + 0.587 * g + 0.114 * b;
    return { r, g, b, variance, isDark: luminance < 128 };
  }

  function wrapLines(ctx, text, maxWidth) {
    const paragraphs = String(text || '').split(/\n+/);
    const lines = [];
    for (const para of paragraphs) {
      const words = para.trim().split(/\s+/).filter(Boolean);
      if (words.length === 0) continue;
      let current = words[0];
      for (let i = 1; i < words.length; i++) {
        const test = `${current} ${words[i]}`;
        if (ctx.measureText(test).width <= maxWidth) {
          current = test;
        } else {
          lines.push(current);
          current = words[i];
        }
      }
      lines.push(current);
    }
    return lines;
  }

  function fitTextToBox(ctx, text, maxW, maxH, fontStyle, fontWeight, fontFamily) {
    const minSize = 11;
    const maxSize = Math.min(28, Math.max(14, Math.floor(Math.min(maxW, maxH) * 0.42)));
    const availW = Math.max(24, maxW - 8);

    // Binary search for largest fitting font size (max 5 iterations vs 18 linear)
    let lo = minSize;
    let hi = maxSize;
    let best = null;

    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      ctx.font = `${fontStyle} ${fontWeight} ${mid}px ${fontFamily}`;
      const lines = wrapLines(ctx, text, availW);
      const lineHeight = mid * 1.24;
      const totalH = lines.length * lineHeight;
      const widest = lines.reduce((m, l) => Math.max(m, ctx.measureText(l).width), 0);
      if (totalH <= maxH - 4 && widest <= maxW - 4) {
        best = { fontSize: mid, lines, lineHeight };
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }

    if (best) return best;

    ctx.font = `${fontStyle} ${fontWeight} ${minSize}px ${fontFamily}`;
    return {
      fontSize: minSize,
      lines: wrapLines(ctx, text, Math.max(24, maxW - 6)),
      lineHeight: minSize * 1.2
    };
  }

  function drawRoundedRect(ctx, x, y, w, h, radius) {
    const r = Math.min(radius, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  function syncCanvasPosition(imgEl, canvas) {
    if (!imgEl || !canvas || !imgEl.isConnected) return;
    const rect = imgEl.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    canvas.style.left = `${rect.left + window.scrollX}px`;
    canvas.style.top = `${rect.top + window.scrollY}px`;
    canvas.style.width = `${rect.width}px`;
    canvas.style.height = `${rect.height}px`;
  }

  function syncAllPositions() {
    for (const [imgEl, entry] of overlays.entries()) {
      if (!imgEl.isConnected) {
        entry.canvas.remove();
        entry.resizeObserver?.disconnect();
        overlays.delete(imgEl);
        continue;
      }
      syncCanvasPosition(imgEl, entry.canvas);
    }
  }

  function ensureGlobalSync() {
    if (globalScrollResizeBound) return;
    globalScrollResizeBound = true;
    window.addEventListener('resize', syncAllPositions, { passive: true });
    // Capture-phase scroll catches both window scroll AND inner overflow-y scroll containers (Kakao/Tapas)
    window.addEventListener('scroll', syncAllPositions, { passive: true, capture: true });
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) {
        requestAnimationFrame(syncAllPositions);
      }
    });
  }

  function getOrCreateOverlayLayer() {
    let layer = document.getElementById('novellens-manga-overlay-layer');
    if (!layer) {
      layer = document.createElement('div');
      layer.id = 'novellens-manga-overlay-layer';
      layer.style.position = 'absolute';
      layer.style.left = '0';
      layer.style.top = '0';
      layer.style.width = '0';
      layer.style.height = '0';
      layer.style.pointerEvents = 'none';
      layer.style.zIndex = '2147483640';
      document.body.appendChild(layer);
    }
    return layer;
  }

  async function renderImageOverlay(imgEl, dataUrl, regions, { maskMode = 'smart' } = {}) {
    if (!imgEl || !Array.isArray(regions) || regions.length === 0) return false;
    ensureGlobalSync();

    const bitmap = dataUrl ? await loadImageFromDataUrl(dataUrl) : null;
    const w = bitmap ? bitmap.naturalWidth : imgEl.naturalWidth || Math.round(imgEl.clientWidth);
    const h = bitmap ? bitmap.naturalHeight : imgEl.naturalHeight || Math.round(imgEl.clientHeight);
    if (w <= 0 || h <= 0) return false;

    // Offscreen source canvas for single-pass pixel sampling & Gaussian blur clipping
    let srcCanvas = null;
    let srcPixels = null;
    if (bitmap) {
      srcCanvas = document.createElement('canvas');
      srcCanvas.width = w;
      srcCanvas.height = h;
      const srcCtx = srcCanvas.getContext('2d', { willReadFrequently: true });
      srcCtx.drawImage(bitmap, 0, 0, w, h);
      try {
        srcPixels = srcCtx.getImageData(0, 0, w, h).data;
      } catch {
        srcPixels = null;
      }
    }

    let entry = overlays.get(imgEl);
    if (!entry) {
      const canvas = document.createElement('canvas');
      canvas.className = 'nl-manga-canvas';
      canvas.style.position = 'absolute';
      canvas.style.pointerEvents = 'none';
      canvas.style.display = overlaysVisible ? 'block' : 'none';
      getOrCreateOverlayLayer().appendChild(canvas);

      const resizeObserver =
        typeof ResizeObserver !== 'undefined'
          ? new ResizeObserver(() => syncCanvasPosition(imgEl, canvas))
          : null;
      resizeObserver?.observe(imgEl);
      imgEl.addEventListener('load', () => syncCanvasPosition(imgEl, canvas), { passive: true });

      entry = { canvas, resizeObserver, dataUrl, regions, maskMode };
      overlays.set(imgEl, entry);
    } else {
      entry.dataUrl = dataUrl;
      entry.regions = regions;
      entry.maskMode = maskMode;
    }

    const canvas = entry.canvas;
    canvas.width = w;
    canvas.height = h;
    syncCanvasPosition(imgEl, canvas);

    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, w, h);

    const fontFamily = '"Be Vietnam Pro", "Segoe UI", "Roboto", system-ui, sans-serif';

    for (const region of regions) {
      if (!region?.box_2d || !region?.translatedText) continue;
      const kind = region.kind || 'speech';
      const pad = kind === 'speech' || kind === 'narration' ? 8 : 7;
      const rect = normalizeBox(region.box_2d, w, h, pad);
      if (rect.width < 10 || rect.height < 10) continue;

      const sampled = srcPixels
        ? sampleBorderColor(srcPixels, rect, w, h)
        : { r: 255, g: 255, b: 255, variance: 0, isDark: false };

      const isBubbleLess = kind === 'thought' || kind === 'floating' || kind === 'sfx';
      const isUniformBg = sampled.variance < 36;

      let effectiveMask = maskMode;
      if (maskMode === 'smart') {
        if (!isBubbleLess || isUniformBg) {
          effectiveMask = 'solid-fill';
        } else {
          effectiveMask = 'blur';
        }
      }

      // Stage 1: Mask original source text
      ctx.save();
      const radius = kind === 'speech' ? Math.min(18, rect.height * 0.32) : 8;
      drawRoundedRect(ctx, rect.x, rect.y, rect.width, rect.height, radius);
      ctx.clip();

      if (effectiveMask === 'solid-fill') {
        const fillRgb = isUniformBg
          ? `rgb(${sampled.r}, ${sampled.g}, ${sampled.b})`
          : sampled.isDark
            ? 'rgba(20, 20, 24, 0.92)'
            : 'rgba(255, 255, 255, 0.94)';
        ctx.fillStyle = fillRgb;
        ctx.fillRect(rect.x, rect.y, rect.width, rect.height);
      } else {
        // Soft Gaussian blur of original artwork region + subtle frosted veil
        if (srcCanvas) {
          ctx.filter = 'blur(9px)';
          ctx.drawImage(
            srcCanvas,
            Math.max(0, rect.x - 10),
            Math.max(0, rect.y - 10),
            Math.min(w - Math.max(0, rect.x - 10), rect.width + 20),
            Math.min(h - Math.max(0, rect.y - 10), rect.height + 20),
            rect.x - 10,
            rect.y - 10,
            rect.width + 20,
            rect.height + 20
          );
          ctx.filter = 'none';
        }
        ctx.fillStyle = sampled.isDark
          ? 'rgba(15, 23, 42, 0.42)'
          : 'rgba(255, 255, 255, 0.56)';
        ctx.fillRect(rect.x, rect.y, rect.width, rect.height);
      }
      ctx.restore();

      // Stage 2: Typeset translated text cleanly inside region
      const fontStyle = kind === 'thought' ? 'italic' : 'normal';
      const fontWeight = kind === 'sfx' || kind === 'floating' ? '800' : '600';
      const { fontSize, lines, lineHeight } = fitTextToBox(
        ctx,
        region.translatedText,
        rect.width,
        rect.height,
        fontStyle,
        fontWeight,
        fontFamily
      );

      ctx.save();
      ctx.font = `${fontStyle} ${fontWeight} ${fontSize}px ${fontFamily}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.lineJoin = 'round';

      const textColor = sampled.isDark ? '#f8fafc' : '#111827';
      const strokeColor = sampled.isDark ? '#0f172a' : '#ffffff';
      const strokeW = kind === 'sfx' || kind === 'floating' ? 4 : effectiveMask === 'blur' ? 3.2 : 1.5;

      const totalTextH = lines.length * lineHeight;
      const startY = rect.y + (rect.height - totalTextH) / 2 + lineHeight / 2;
      const centerX = rect.x + rect.width / 2;

      for (let i = 0; i < lines.length; i++) {
        const y = startY + i * lineHeight;
        if (strokeW > 0) {
          ctx.strokeStyle = strokeColor;
          ctx.lineWidth = strokeW;
          ctx.strokeText(lines[i], centerX, y);
        }
        ctx.fillStyle = textColor;
        ctx.fillText(lines[i], centerX, y);
      }
      ctx.restore();
    }

    canvas.style.display = overlaysVisible ? 'block' : 'none';
    return true;
  }

  function setOverlayVisible(visible) {
    overlaysVisible = Boolean(visible);
    for (const entry of overlays.values()) {
      entry.canvas.style.display = overlaysVisible ? 'block' : 'none';
    }
    return overlaysVisible;
  }

  function toggleOverlayVisible() {
    return setOverlayVisible(!overlaysVisible);
  }

  function clearAll() {
    for (const entry of overlays.values()) {
      entry.canvas.remove();
      entry.resizeObserver?.disconnect();
    }
    overlays.clear();
  }

  function hasOverlay(imgEl) {
    return overlays.has(imgEl);
  }

  function getStats() {
    return {
      renderedImages: overlays.size,
      overlaysVisible
    };
  }

  /**
   * Composites original chapter images + translated Canvas overlays into a clean print-to-PDF
   * offline reader tab (0 server, 0 API).
   */
  async function exportTranslatedChapter(chapterImages = [], fetchDataUrlFn = null, title = '') {
    const ordered = Array.isArray(chapterImages) && chapterImages.length > 0
      ? chapterImages
      : Array.from(overlays.keys()).map((el) => ({ element: el, src: el.currentSrc || el.src }));

    if (ordered.length === 0) {
      throw new Error('Không tìm thấy ảnh nào để xuất.');
    }

    const pages = [];
    for (const item of ordered) {
      const entry = overlays.get(item.element);
      let baseDataUrl = entry?.dataUrl || null;
      if (!baseDataUrl && typeof fetchDataUrlFn === 'function' && item.src) {
        try {
          baseDataUrl = await fetchDataUrlFn(item.src);
        } catch {
          baseDataUrl = null;
        }
      }
      if (!baseDataUrl) continue;

      if (entry?.canvas && entry.canvas.width > 0 && entry.canvas.height > 0) {
        try {
          const bitmap = await loadImageFromDataUrl(baseDataUrl);
          const comp = document.createElement('canvas');
          comp.width = entry.canvas.width;
          comp.height = entry.canvas.height;
          const ctx = comp.getContext('2d');
          ctx.drawImage(bitmap, 0, 0, comp.width, comp.height);
          ctx.drawImage(entry.canvas, 0, 0, comp.width, comp.height);
          pages.push(comp.toDataURL('image/jpeg', 0.9));
          continue;
        } catch {
          // fallback to raw image
        }
      }
      pages.push(baseDataUrl);
    }

    if (pages.length === 0) {
      throw new Error('Không thể tổng hợp ảnh để xuất chap.');
    }

    const safeTitle = String(title || document.title || 'NovelLens-Chapter')
      .replace(/[<>&"]/g, '');
    const imgTags = pages
      .map((src, i) => `<img src="${src}" alt="Page ${i + 1}" class="page-img" />`)
      .join('\n');

    const html = `<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="UTF-8" />
  <title>${safeTitle} — NovelLens AI</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { background: #111827; color: #f8fafc; font-family: system-ui, sans-serif; }
    .bar {
      position: sticky; top: 0; z-index: 10; background: #1c1917; border-bottom: 1px solid #334155;
      padding: 10px 16px; display: flex; align-items: center; justify-content: space-between; gap: 12px;
    }
    .bar h1 { font-size: 14px; font-weight: 700; color: #fde68a; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .btn {
      background: #d97706; color: #fff; border: none; border-radius: 8px; padding: 8px 14px;
      font-size: 13px; font-weight: 600; cursor: pointer;
    }
    .btn:hover { background: #f59e0b; }
    .pages { max-width: 860px; margin: 0 auto; display: flex; flex-direction: column; align-items: center; background: #000; }
    .page-img { width: 100%; height: auto; display: block; }
    @media print {
      body { background: #fff; }
      .bar { display: none !important; }
      .pages { max-width: 100%; background: #fff; }
      .page-img { page-break-inside: avoid; break-inside: avoid; }
    }
  </style>
</head>
<body>
  <div class="bar">
    <h1>📚 ${safeTitle} (${pages.length} ảnh — NovelLens AI v2.1)</h1>
    <button class="btn" onclick="window.print()">🖨️ Lưu thành PDF / In</button>
  </div>
  <main class="pages">${imgTags}</main>
</body>
</html>`;

    const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
    const blobUrl = URL.createObjectURL(blob);
    window.open(blobUrl, '_blank', 'noopener');
    return { exportedPages: pages.length };
  }

  window.NovelLens.MangaRenderer = {
    renderImageOverlay,
    setOverlayVisible,
    toggleOverlayVisible,
    clearAll,
    syncAllPositions,
    exportTranslatedChapter,
    hasOverlay,
    getStats
  };
})();
