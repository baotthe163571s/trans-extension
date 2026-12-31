/**
 * Pure story metadata extraction, sanitization, and DB overlay payload builders.
 * Shared across Service Worker, Popup, and automated Node tests (DOM-independent).
 */

import { extractNormalizedDomain } from './dom-utils.js';

/**
 * Deterministic 32-bit FNV-1a hash for matching paragraph text cleanly across reloads.
 */
export function hashNormalizedText(text) {
  const normalized = String(text || '')
    .normalize('NFC')
    .replace(/\s+/g, ' ')
    .trim();
  let h = 2166136261;
  for (let i = 0; i < normalized.length; i++) {
    h ^= normalized.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

/**
 * Removes all special characters from a story title while preserving
 * Unicode letters (Vietnamese, Latin, CJK, Hangul, Cyrillic...), digits, and single spaces.
 */
export function sanitizeStoryName(rawName) {
  if (!rawName || typeof rawName !== 'string') return '';
  return rawName
    .normalize('NFC')
    .replace(/[^\p{L}\p{M}\p{N}\s]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200);
}

/**
 * Normalizes a numeric chapter token: "005" -> "5", "012,5" -> "12.5", "0" -> "0".
 */
function normalizeNumericChapter(numStr) {
  const cleaned = String(numStr || '').replace(/,/g, '.').trim();
  const match = cleaned.match(/^0*(\d+)(?:\.(\d+))?$/);
  if (!match) return cleaned;
  const intPart = match[1];
  const decPart = match[2] ? match[2].replace(/0+$/, '') : '';
  return decPart ? `${intPart}.${decPart}` : intPart;
}

/**
 * Normalizes a chapter label for consistent DB deduplication.
 */
export function normalizeChapter(rawChapter) {
  if (rawChapter === null || rawChapter === undefined) return '';
  const str = String(rawChapter).normalize('NFC').trim();
  if (!str) return '';

  // Pure numeric or decimal like "005", "12.5", "12,5"
  if (/^\d+(?:[.,]\d+)?$/.test(str)) {
    return normalizeNumericChapter(str);
  }

  // Extract number from patterns like "Chapter 102", "Chương 05.5", "150화", "第15話"
  const keywordNum =
    str.match(/(?:chapter|chap\.?|ch\.?|chương|chuong|episode|ep\.?|hồi|tập|part|phần)\s*#?\s*[-_:]?\s*(\d+(?:[.,]\d+)?)/i) ||
    str.match(/第\s*(\d+(?:\.\d+)?)\s*(?:章|話|话|回)/) ||
    str.match(/(\d+(?:\.\d+)?)\s*(?:화|話|话)/);

  if (keywordNum) {
    return normalizeNumericChapter(keywordNum[1]);
  }

  // Fallback for special chapters like "Prologue", "Extra 1", "Ngoại truyện"
  return sanitizeStoryName(str).toLowerCase().slice(0, 80);
}

/**
 * Normalizes website domain (lowercase, no leading www.).
 */
export function normalizeWebsite(rawUrlOrHost) {
  if (!rawUrlOrHost || typeof rawUrlOrHost !== 'string') return '';
  const trimmed = rawUrlOrHost.trim();
  if (!trimmed) return '';
  if (/^https?:\/\//i.test(trimmed)) {
    return extractNormalizedDomain(trimmed).slice(0, 180);
  }
  return trimmed
    .toLowerCase()
    .replace(/^www\./, '')
    .replace(/\/.*$/, '')
    .replace(/:\d+$/, '')
    .trim()
    .slice(0, 180);
}

/**
 * Extracts a normalized chapter identifier from URL query params, URL path, heading, and page title.
 */
export function extractChapterFromUrlAndTitle(pageUrl = '', pageTitle = '', domHints = {}) {
  // 0. Explicit chapter heading from the actual translated chapter container (CRITICAL on Infinite Scroll sites
  // like webnovel.com where the address bar URL stays on Chapter 210 while the user scrolled down to Chapter 234!)
  if (domHints?.explicitChapterHeading) {
    const str = String(domHints.explicitChapterHeading).normalize('NFC');
    const match =
      str.match(/(?:chapter|chap\.?|ch\.?|chương|chuong|episode|ep\.?|hồi|tập)\s*#?\s*[-_:]?\s*(\d+(?:[.,]\d+)?)/i) ||
      str.match(/第\s*(\d+(?:\.\d+)?)\s*(?:章|話|话|回)/) ||
      str.match(/(\d+(?:\.\d+)?)\s*(?:화|話|话)/);
    if (match) {
      return normalizeNumericChapter(match[1]);
    }
  }

  let parsedUrl = null;
  try {
    if (pageUrl && /^https?:\/\//i.test(pageUrl)) {
      parsedUrl = new URL(pageUrl);
    }
  } catch {
    parsedUrl = null;
  }

  // 1. Query parameters (Naver Webtoon ?no=150, Webtoons ?episode_no=150, etc.)
  if (parsedUrl) {
    const queryKeys = ['episode_no', 'chapter_no', 'chap_no', 'chapter', 'chap', 'ep', 'no', 'ch', 'c'];
    for (const key of queryKeys) {
      const val = parsedUrl.searchParams.get(key);
      if (val && /^\d+(?:[.,]\d+)?$/.test(val.trim())) {
        return normalizeNumericChapter(val);
      }
    }

    // 2. URL path segments
    const segments = parsedUrl.pathname.split('/').filter(Boolean);
    for (let i = segments.length - 1; i >= 0; i--) {
      const seg = decodeURIComponentSafe(segments[i]);

      // Exact decimal with dash like "chapter-12-5" (end of segment, small fractional part)
      const dashDecimal = seg.match(
        /^(?:chapter|chap|chuong|ch|episode|ep|c)[-_]?(\d+)[-_](\d{1,2})$/i
      );
      if (dashDecimal) {
        return normalizeNumericChapter(`${dashDecimal[1]}.${dashDecimal[2]}`);
      }

      // Standard keyword + number in segment: "chapter-102", "chap-12.5", "episode-150", "chuong-45-ten-chuong"
      const segMatch = seg.match(
        /(?:^|[-_])(?:chapter|chap|chuong|ch|episode|ep|part|phan|c)[-_.]?(\d+(?:\.\d+)?)(?=$|[-_.]|[^\d])/i
      );
      if (segMatch) {
        return normalizeNumericChapter(segMatch[1]);
      }

      // Adjacent keyword segment followed by numeric segment: /chapter/102 or /episodes/45
      if (
        i > 0 &&
        /^\d+(?:\.\d+)?$/.test(seg) &&
        /^(?:chapter|chapters|chap|chuong|ch|episode|episodes|ep|part|c)$/i.test(segments[i - 1])
      ) {
        return normalizeNumericChapter(seg);
      }

      // Korean/Japanese/Chinese chapter segment in URL
      const cjkSeg = seg.match(/第\s*(\d+(?:\.\d+)?)\s*(?:章|話|话|回)/) || seg.match(/(\d+(?:\.\d+)?)\s*(?:화|話|话)/);
      if (cjkSeg) {
        return normalizeNumericChapter(cjkSeg[1]);
      }
    }

    // Syosetsu / Kakuyomu-style numeric chapter path like /n1234ab/45/
    if (segments.length >= 2 && /^\d+$/.test(segments[segments.length - 1])) {
      const host = parsedUrl.hostname.toLowerCase();
      if (host.includes('syosetsu.com') || host.includes('novel18') || segments[segments.length - 1].length <= 5) {
        return normalizeNumericChapter(segments[segments.length - 1]);
      }
    }
  }

  // 3. Heading & Page Title (crucial for UUID URLs like MangaDex /chapter/<uuid> or Qidian)
  const textCandidates = [domHints?.heading, pageTitle, domHints?.ogTitle].filter(Boolean);
  for (const text of textCandidates) {
    const str = String(text).normalize('NFC');
    const match =
      str.match(/(?:chapter|chap\.?|ch\.?|chương|chuong|episode|ep\.?|hồi|tập)\s*#?\s*[-_:]?\s*(\d+(?:[.,]\d+)?)/i) ||
      str.match(/第\s*(\d+(?:\.\d+)?)\s*(?:章|話|话|回)/) ||
      str.match(/(\d+(?:\.\d+)?)\s*(?:화|話|话)/);
    if (match) {
      return normalizeNumericChapter(match[1]);
    }
  }

  // 4. Special named chapters (Prologue, Epilogue, Oneshot, Extra)
  const specialRegex = /\b(prologue|epilogue|oneshot|one[- ]shot|interlude|extra(?:\s*\d+)?|ngoại\s*truyện(?:\s*\d+)?|ngoai[- ]truyen(?:\s*\d+)?|mở\s*đầu)\b/i;
  for (const candidate of [parsedUrl?.pathname || '', domHints?.heading || '', pageTitle || '']) {
    const sp = decodeURIComponentSafe(candidate).match(specialRegex);
    if (sp) {
      return sanitizeStoryName(sp[1]).toLowerCase().slice(0, 80);
    }
  }

  return '';
}

function decodeURIComponentSafe(val) {
  try {
    return decodeURIComponent(String(val || ''));
  } catch {
    return String(val || '');
  }
}

function stripKnownSiteSuffixes(title, website = '') {
  let cleaned = String(title || '').normalize('NFC').trim();
  if (!cleaned) return '';

  // Remove common site suffixes
  cleaned = cleaned.replace(
    /\s*(?:::|[-|–—•])\s*(?:read\s+)?(?:light\s*novel|web\s*novel|manga|manhwa|webtoon|comic|novelfire|novelbin|wuxiaworld|royal\s*road|syosetsu|docln|hako|truyenfull|tangthuvien|metruyenchu|nettruyen|truyenqq|cmanga|mangadex|webtoons|tapas|asura\s*(?:scans|comic)?|flame\s*comics|naver\s*webtoon|네이버\s*웹툰|카카오\s*웹툰|카카오페이지|起点中文网|free\s*online).*$/i,
    ''
  );

  // Dynamically strip domain root name at the end (e.g. " - NovelLunar" on novellunar.com)
  if (website) {
    const domainRoot = website.split('.')[0];
    if (domainRoot && domainRoot.length >= 3) {
      const escaped = domainRoot.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      cleaned = cleaned.replace(
        new RegExp(`\\s*(?:::|[-|–—•])\\s*${escaped}(?:\\.[a-z]+)?\\s*$`, 'i'),
        ''
      );
    }
  }

  // Strip leading "Read ", "Đọc truyện ", "Truyện tranh "
  cleaned = cleaned.replace(
    /^(?:read\s+|đọc\s+truyện\s+(?:tranh\s+|chữ\s+)?|đọc\s+|truyện\s+tranh\s+|truyện\s+chữ\s+)/i,
    ''
  );

  return cleaned.trim();
}

function extractTitleFromPageTitle(pageTitle, website = '') {
  let cleaned = stripKnownSiteSuffixes(pageTitle, website);
  if (!cleaned) return '';

  // Case A: Title starts with chapter marker, e.g.:
  //  - "Episode 150 | Omniscient Reader"
  //  - "Ch. 45.5 - Solo Leveling: Ragnarok"
  //  - "Chapter 45: The Awakening - Solo Leveling"
  const leadingChap = cleaned.match(
    /^(?:(?:chapter|chap\.?|ch\.?|chương|chuong|episode|ep\.?|vol\.?\s*\d+\s*ch\.?)\s*#?\s*\d+(?:[.,]\d+)?(?:\s*:\s*[^|–—-]+)?|第\s*\d+\s*(?:章|話|话|回)|\d+\s*(?:화|話|话))\s*[|–—\-]\s*(.+)$/i
  );
  if (leadingChap && leadingChap[1]) {
    cleaned = leadingChap[1].trim();
  }

  // Case B: Chapter marker appears after story name, e.g. "Shadow Slave - Chapter 102: Nightmare" or "전지적 독자 시점 - 150화"
  cleaned = cleaned.replace(
    /\s*[-|–—:,_•]?\s*(?:chapter|chap\.?|ch\.?|chương|chuong|episode|ep\.?|vol\.?|volume)\s*#?\s*\d+.*$/i,
    ''
  );
  cleaned = cleaned.replace(/\s*[-|–—:,_•]?\s*第\s*\d+(?:\.\d+)?\s*(?:章|話|话|回).*$/u, '');
  cleaned = cleaned.replace(/\s*[-|–—:,_•]?\s*\d+(?:\.\d+)?\s*(?:화|話|话).*$/u, '');

  // Strip trailing dangling separators or site name fragments
  cleaned = stripKnownSiteSuffixes(cleaned, website);

  return sanitizeStoryName(cleaned);
}

function extractStorySlugFromUrl(pageUrl = '') {
  try {
    const parsed = new URL(pageUrl);
    const segments = parsed.pathname.split('/').filter(Boolean).map(decodeURIComponentSafe);
    const ignored = new Set([
      'book',
      'books',
      'novel',
      'novels',
      'story',
      'stories',
      'manga',
      'manhwa',
      'manhua',
      'comic',
      'comics',
      'webtoon',
      'webtoons',
      'series',
      'title',
      'titles',
      'truyen',
      'truyen-tranh',
      'truyen-chu',
      'read',
      'viewer',
      'detail',
      'episode',
      'episodes',
      'chapter',
      'chapters',
      'en',
      'vi',
      'ko',
      'ja',
      'zh',
      'action',
      'fantasy',
      'romance',
      'drama',
      'comedy',
      'thriller',
      'sci-fi',
      'slice-of-life'
    ]);

    for (const seg of segments) {
      const lower = seg.toLowerCase();
      if (ignored.has(lower)) continue;
      if (/^(?:chapter|chap|ch|chuong|episode|ep|c)[-_.]?\d+/i.test(seg)) break;
      if (/^\d+$/.test(seg)) continue;
      if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(seg)) continue;
      const sanitized = sanitizeStoryName(seg);
      if (sanitized.length >= 2) return sanitized;
    }
    return '';
  } catch {
    return '';
  }
}

function looksLikeChapterOnlyLabel(text) {
  const s = String(text || '').trim();
  if (!s) return true;
  return /^(?:chapter|chap\.?|ch\.?|chương|episode|ep\.?|vol\.?|hồi|tập)\s*#?\s*\d+$/i.test(s) ||
    /^第\s*\d+\s*(?:章|話|话|回)$/.test(s) ||
    /^\d+\s*(?:화|話|话)$/.test(s);
}

/**
 * Extracts and sanitizes the story name (special characters removed).
 */
export function extractStoryName({
  pageUrl = '',
  pageTitle = '',
  activeNovel = null,
  isSiteBound = false,
  domHints = {}
} = {}) {
  const website = normalizeWebsite(pageUrl);

  // 1. Explicitly site-bound NovelLens profile takes highest priority
  if (isSiteBound && activeNovel) {
    const boundName = sanitizeStoryName(
      activeNovel.canonicalTitle || activeNovel.vietnameseTitle || activeNovel.queryTitle || ''
    );
    if (boundName) return boundName;
  }

  // 2. Clean series title from page breadcrumbs / series header if present
  if (domHints?.seriesTitle && !looksLikeChapterOnlyLabel(domHints.seriesTitle)) {
    const cleanHint = extractTitleFromPageTitle(domHints.seriesTitle, website) || sanitizeStoryName(domHints.seriesTitle);
    if (cleanHint && cleanHint.length >= 2 && cleanHint.toLowerCase() !== website.split('.')[0]) {
      return cleanHint;
    }
  }

  // 3. Parse from document.title or og:title
  const fromTitle =
    extractTitleFromPageTitle(pageTitle, website) ||
    extractTitleFromPageTitle(domHints?.ogTitle || '', website);
  if (fromTitle && !looksLikeChapterOnlyLabel(fromTitle)) {
    return fromTitle;
  }

  // 4. Fallback to URL series slug
  return extractStorySlugFromUrl(pageUrl);
}

/**
 * Extracts complete normalized metadata key for MySQL DB lookup & upsert.
 */
export function extractStoryMetadata({
  pageUrl = '',
  pageTitle = '',
  activeNovel = null,
  isSiteBound = false,
  readerType = 'novel',
  domHints = {}
} = {}) {
  const website = normalizeWebsite(pageUrl);
  const storyType = readerType === 'manga' ? 'manga' : 'novel';
  const storyName = extractStoryName({ pageUrl, pageTitle, activeNovel, isSiteBound, domHints });
  const chapter = extractChapterFromUrlAndTitle(pageUrl, pageTitle, domHints);

  return {
    storyName,
    storyType,
    chapter,
    website,
    sourceUrl: typeof pageUrl === 'string' ? pageUrl.split('#')[0].slice(0, 1024) : '',
    isValid: Boolean(storyName && chapter && website)
  };
}

/**
 * Builds both human-readable `content` and structured `overlayData` for a Novel chapter.
 * @param {Array<{ index: number, original: string, translated: string }>} paragraphs
 */
export function buildNovelOverlayPayload(paragraphs = []) {
  const valid = (Array.isArray(paragraphs) ? paragraphs : [])
    .filter((p) => p && typeof p.translated === 'string' && p.translated.trim().length > 0)
    .map((p, idx) => {
      const index = typeof p.index === 'number' ? p.index : idx;
      const original = typeof p.original === 'string' ? p.original : '';
      const translated = p.translated.trim();
      return {
        index,
        hash: original ? hashNormalizedText(original) : '',
        translated
      };
    });

  const content = valid.map((p) => p.translated).join('\n\n');
  const overlayData = {
    version: 1,
    type: 'novel',
    paragraphCount: valid.length,
    paragraphs: valid
  };

  return { content, overlayData };
}

/**
 * Matches a DB chapter record back to current DOM paragraph items `{ index, text }`.
 * Priority: exact original text hash -> paragraph index -> raw `content` fallback.
 */
export function matchNovelOverlayToItems(dbRecord, items = []) {
  if (!dbRecord || !Array.isArray(items) || items.length === 0) {
    return { translationsByIndex: {}, matchedCount: 0 };
  }

  let overlay = dbRecord.overlay_data ?? dbRecord.overlayData ?? null;
  if (typeof overlay === 'string' && overlay.trim()) {
    try {
      overlay = JSON.parse(overlay);
    } catch {
      overlay = null;
    }
  }

  const translationsByIndex = {};
  let matchedCount = 0;

  if (overlay && Array.isArray(overlay.paragraphs) && overlay.paragraphs.length > 0) {
    // Build hash -> queue of translations (handles identical repeated lines like "..." cleanly!)
    const byHash = new Map();
    const byIndex = new Map();
    for (const p of overlay.paragraphs) {
      if (!p || typeof p.translated !== 'string' || !p.translated.trim()) continue;
      if (p.hash) {
        if (!byHash.has(p.hash)) byHash.set(p.hash, []);
        byHash.get(p.hash).push(p.translated);
      }
      if (typeof p.index === 'number') {
        byIndex.set(p.index, p.translated);
      }
    }

    const usedHashIndexes = new Set();
    // Pass 1: exact original-text hash match
    for (let i = 0; i < items.length; i++) {
      const text = items[i]?.text || '';
      const h = text ? hashNormalizedText(text) : '';
      const queue = h ? byHash.get(h) : null;
      if (queue && queue.length > 0) {
        translationsByIndex[i] = queue.shift();
        usedHashIndexes.add(i);
        matchedCount++;
      }
    }

    // Pass 2: index fallback for remaining items
    for (let i = 0; i < items.length; i++) {
      if (usedHashIndexes.has(i)) continue;
      const fromIdx = byIndex.get(i);
      if (fromIdx) {
        translationsByIndex[i] = fromIdx;
        matchedCount++;
      }
    }

    if (matchedCount > 0) {
      return { translationsByIndex, matchedCount };
    }
  }

  // Fallback: if overlay_data is NULL or empty (e.g. manually inserted/edited in MySQL Workbench),
  // overlay directly from plain-text `content`!
  const rawContent = String(dbRecord.content || '').trim();
  if (!rawContent) {
    return { translationsByIndex: {}, matchedCount: 0 };
  }

  if (items.length === 1) {
    return { translationsByIndex: { 0: rawContent }, matchedCount: 1 };
  }

  let blocks = rawContent
    .split(/\n{2,}/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (blocks.length < Math.min(3, items.length) && rawContent.includes('\n')) {
    const lines = rawContent
      .split(/\n+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (lines.length > blocks.length) blocks = lines;
  }

  for (let i = 0; i < Math.min(blocks.length, items.length); i++) {
    translationsByIndex[i] =
      i === items.length - 1 && blocks.length > items.length
        ? blocks.slice(i).join('\n\n')
        : blocks[i];
    matchedCount++;
  }

  return { translationsByIndex, matchedCount };
}

/**
 * Extracts normalized URL path (ignoring expiring CDN query tokens).
 */
export function extractImagePathKey(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return '';
  try {
    const u = new URL(rawUrl);
    return decodeURIComponentSafe(u.pathname).toLowerCase();
  } catch {
    return rawUrl.split('?')[0].split('#')[0].toLowerCase();
  }
}

/**
 * Builds both human-readable dialogue transcript `content` and structured `overlayData`
 * for a translated Manga/Webtoon chapter.
 */
export function buildMangaOverlayPayload(imageUrls = [], regionsBySrc = {}) {
  const images = [];
  const transcriptBlocks = [];

  for (let i = 0; i < imageUrls.length; i++) {
    const src = imageUrls[i];
    const regions = Array.isArray(regionsBySrc[src]) ? regionsBySrc[src] : [];
    images.push({
      index: i,
      src,
      srcPath: extractImagePathKey(src),
      regions
    });

    if (regions.length > 0) {
      const lines = regions
        .map((r) => (r?.translatedText ? `- ${String(r.translatedText).trim()}` : ''))
        .filter(Boolean);
      if (lines.length > 0) {
        transcriptBlocks.push(`[Ảnh ${i + 1}]\n${lines.join('\n')}`);
      }
    }
  }

  const content = transcriptBlocks.join('\n\n') || '(Không có chữ dịch)';
  const overlayData = {
    version: 1,
    type: 'manga',
    imageCount: images.length,
    images
  };

  return { content, overlayData };
}

/**
 * Matches a DB manga chapter record back to current page's ordered `imageUrls`.
 * Resilient to expiring CDN tokens: matches by exact `src` -> `srcPath` -> `index`.
 */
export function matchMangaOverlayToImages(dbRecord, imageUrls = []) {
  if (!dbRecord || !Array.isArray(imageUrls) || imageUrls.length === 0) {
    return { regionsBySrc: {}, matchedImages: 0, totalRegions: 0 };
  }

  let overlay = dbRecord.overlay_data ?? dbRecord.overlayData ?? null;
  if (typeof overlay === 'string' && overlay.trim()) {
    try {
      overlay = JSON.parse(overlay);
    } catch {
      overlay = null;
    }
  }

  if (!overlay || !Array.isArray(overlay.images) || overlay.images.length === 0) {
    return { regionsBySrc: {}, matchedImages: 0, totalRegions: 0 };
  }

  const byExactSrc = new Map();
  const byPath = new Map();
  const byIndex = new Map();

  for (const entry of overlay.images) {
    if (!entry || !Array.isArray(entry.regions)) continue;
    if (entry.src) byExactSrc.set(entry.src, entry.regions);
    const pathKey = entry.srcPath || extractImagePathKey(entry.src || '');
    if (pathKey && !byPath.has(pathKey)) {
      byPath.set(pathKey, entry.regions);
    }
    if (typeof entry.index === 'number') {
      byIndex.set(entry.index, entry.regions);
    }
  }

  const regionsBySrc = {};
  let matchedImages = 0;
  let totalRegions = 0;

  for (let i = 0; i < imageUrls.length; i++) {
    const src = imageUrls[i];
    let regions = byExactSrc.get(src);
    if (!regions) {
      const pathKey = extractImagePathKey(src);
      if (pathKey) regions = byPath.get(pathKey);
    }
    if (!regions && byIndex.has(i)) {
      regions = byIndex.get(i);
    }

    if (Array.isArray(regions)) {
      regionsBySrc[src] = regions;
      matchedImages++;
      totalRegions += regions.length;
    }
  }

  return { regionsBySrc, matchedImages, totalRegions };
}
