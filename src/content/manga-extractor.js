/**
 * NovelLens AI — Manga / Webtoon Chapter Image Extractor.
 * Detects ordered chapter page images on Naver Webtoon, Kakao Webtoon, Tapas,
 * Webtoons.com, MangaDex, and general manga/manhwa reader sites.
 */
(() => {
  window.NovelLens = window.NovelLens || {};

  const SITE_SELECTORS = [
    // Naver Webtoon (comic.naver.com)
    {
      match: /(^|\.)comic\.naver\.com$/i,
      selectors: ['.wt_viewer img', '#sectionContWide img', '[class*="viewer"] img']
    },
    // Kakao Webtoon / KakaoPage
    {
      match: /(^|\.)(webtoon|page)\.kakao\.com$/i,
      selectors: [
        '[class*="Viewer"] img',
        '[class*="viewer"] img',
        'main img[src*="kakaocdn"]',
        'img[src*="kakaocdn"]'
      ]
    },
    // Tapas (tapas.io)
    {
      match: /(^|\.)tapas\.io$/i,
      selectors: ['.viewer__body img', 'img.content__img', '.ep-contents img', 'article img']
    },
    // Line Webtoon (webtoons.com)
    {
      match: /(^|\.)webtoons\.com$/i,
      selectors: ['#_imageList img', '.viewer_img img']
    }
  ];

  const IGNORE_URL_PATTERN =
    /(avatar|logo|icon|emoji|badge|banner|advert|ads\/|sponsor|thumbnail|thumb_|profile|btn_|button|loading|spinner|placeholder|1x1|blank\.gif)/i;

  function resolveImageSrc(img) {
    if (!img) return '';
    const candidates = [
      img.getAttribute('data-original'),
      img.getAttribute('data-src'),
      img.getAttribute('data-url'),
      img.getAttribute('data-lazy-src'),
      img.currentSrc,
      img.src
    ];
    for (const raw of candidates) {
      const s = (raw || '').trim();
      if (!s) continue;
      if (s.startsWith('data:image/svg')) continue;
      if (s.startsWith('data:image/gif') && s.length < 200) continue;
      try {
        return new URL(s, window.location.href).href;
      } catch {
        continue;
      }
    }
    return '';
  }

  function isEligibleChapterImage(img, strictSize = true) {
    if (!img || img.tagName !== 'IMG') return false;
    if (img.closest('#novellens-toolbar-host')) return false;

    const style = window.getComputedStyle(img);
    if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) {
      return false;
    }

    const src = resolveImageSrc(img);
    if (!src || IGNORE_URL_PATTERN.test(src)) return false;

    const rect = img.getBoundingClientRect();
    const w = Math.max(rect.width, img.naturalWidth || 0);
    const h = Math.max(rect.height, img.naturalHeight || 0);

    if (strictSize) {
      if (w < 260 || h < 180) return false;
      // Skip ultra-wide short ad banners (e.g. 970x90)
      if (w / Math.max(1, h) > 4.2 && h < 260) return false;
    } else {
      if (w < 180 || h < 120) return false;
    }

    // Skip images inside obvious header/footer/nav/comment zones
    if (img.closest('header, footer, nav, aside, [class*="comment"], [id*="comment"], [class*="banner"]')) {
      return false;
    }

    return true;
  }

  function extractChapterImages() {
    const host = window.location.hostname || '';
    let candidates = [];

    for (const rule of SITE_SELECTORS) {
      if (rule.match.test(host)) {
        for (const sel of rule.selectors) {
          const found = Array.from(document.querySelectorAll(sel)).filter((img) =>
            isEligibleChapterImage(img, false)
          );
          if (found.length > 0) {
            candidates = found;
            break;
          }
        }
        if (candidates.length > 0) break;
      }
    }

    // Generic fallback for any manga/manhwa/webtoon reader
    if (candidates.length === 0) {
      candidates = Array.from(document.querySelectorAll('img')).filter((img) =>
        isEligibleChapterImage(img, true)
      );
    }

    // Deduplicate by element and sort top-to-bottom in document order
    const seenEl = new Set();
    const items = [];
    for (const img of candidates) {
      if (seenEl.has(img)) continue;
      seenEl.add(img);
      const src = resolveImageSrc(img);
      if (!src) continue;
      const rect = img.getBoundingClientRect();
      items.push({
        element: img,
        src,
        top: rect.top + window.scrollY,
        width: Math.round(rect.width || img.naturalWidth || 0),
        height: Math.round(rect.height || img.naturalHeight || 0)
      });
    }

    items.sort((a, b) => a.top - b.top);
    return items.map((item, idx) => ({
      index: idx,
      element: item.element,
      src: item.src,
      width: item.width,
      height: item.height
    }));
  }

  window.NovelLens.MangaExtractor = {
    extractChapterImages,
    resolveImageSrc
  };
})();
