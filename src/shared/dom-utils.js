/**
 * Pure utility functions for paragraph filtering and batching.
 * Kept DOM-independent so they can be thoroughly unit-tested in Node.
 */

/**
 * Checks whether a text snippet looks like genuine story content
 * rather than navigation noise, empty whitespace, or pure button labels.
 */
export function isTranslatableStoryText(text) {
  if (!text || typeof text !== 'string') return false;
  const cleaned = text.replace(/\s+/g, ' ').trim();
  if (cleaned.length < 2) return false;

  // Skip pure numbers or pure punctuation dividers (keep short exclamations/dialogue)
  if (/^[\d\s.,:;!?#*~—–\-_=+/\\|()[\]{}<>]+$/.test(cleaned)) {
    return false;
  }

  // Common boilerplate navigation labels on web novel sites
  const lower = cleaned.toLowerCase();
  const boilerplateExact = new Set([
    'prev',
    'next',
    'previous',
    'previous chapter',
    'next chapter',
    'table of contents',
    'toc',
    'home',
    'bookmark',
    'report',
    'comments',
    'leave a comment',
    'login',
    'register',
    'sign in',
    'share',
    'donate',
    'support us',
    'advertisement',
    'sponsored'
  ]);
  if (boilerplateExact.has(lower)) {
    return false;
  }

  return true;
}

/**
 * Splits an array of paragraph objects ({ id, text }) into batches
 * respecting both character budget and maximum paragraph count per batch.
 */
export function chunkParagraphs(paragraphs, { maxChars = 1600, maxItems = 14 } = {}) {
  if (!Array.isArray(paragraphs) || paragraphs.length === 0) return [];

  const safeMaxChars = Math.max(400, Number(maxChars) || 1600);
  const safeMaxItems = Math.max(1, Number(maxItems) || 14);

  const batches = [];
  let current = [];
  let currentChars = 0;

  for (const para of paragraphs) {
    const text = (para?.text || '').trim();
    if (!text) continue;
    const len = text.length;

    const wouldExceedChars = current.length > 0 && currentChars + len > safeMaxChars;
    const wouldExceedCount = current.length >= safeMaxItems;

    if (wouldExceedChars || wouldExceedCount) {
      batches.push(current);
      current = [];
      currentChars = 0;
    }

    current.push({ id: String(para.id), text });
    currentChars += len;
  }

  if (current.length > 0) {
    batches.push(current);
  }

  return batches;
}

/**
 * Extracts a likely novel title hint from a page's document.title or breadcrumb text.
 */
export function guessNovelTitleFromPageTitle(pageTitle) {
  if (!pageTitle || typeof pageTitle !== 'string') return '';
  let cleaned = pageTitle.trim();

  // Strip common site suffixes like " - NovelFire", " | WebNovel", " — Read Light Novel"
  cleaned = cleaned.replace(/\s*[-|–—•:]\s*(read\s+)?(light\s*novel|web\s*novel|novelfire|novelbin|wuxiaworld|royal\s*road|syosetsu|docln|hako|truyenfull|free\s*online).*$/i, '');

  // Strip chapter suffixes like " - Chapter 142: ..." or " Chapter 12"
  cleaned = cleaned.replace(/\s*[-|–—:,]?\s*(chapter|ch\.?|chap\.?|chương|episode|ep\.?|vol\.?|volume)\s*\d+.*$/i, '');

  return cleaned.trim();
}

/**
 * Extracts a normalized web domain (without leading "www.") for domain-change guard.
 * Ignores internal browser pages and gemini.google.com so opening Gemini never triggers auto-disable.
 */
export function extractNormalizedDomain(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return '';
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    if (!host || host === 'gemini.google.com') return '';
    return host;
  } catch {
    return '';
  }
}

const SECURITY_CHALLENGE_PATTERNS = [
  /thực hiện xác minh bảo mật/i,
  /xác minh bạn không phải là bot/i,
  /xác minh bạn là con người/i,
  /dịch vụ bảo mật để chống bot/i,
  /kiểm tra bảo mật trước khi tiếp tục/i,
  /verify you are human/i,
  /performing security verification/i,
  /checking (if the site connection is secure|your browser)/i,
  /please complete the security check/i,
  /enable javascript and cookies to continue/i,
  /ddos protection by cloudflare/i,
  /attention required!\s*\|\s*cloudflare/i,
  /why have i been blocked/i,
  /complete the captcha/i
];

const SECURITY_CHALLENGE_TITLE_RE =
  /^(just a moment|attention required|checking your browser|security check|ddos-guard|đợi một chút|xác minh bảo mật)/i;

/**
 * Detects whether extracted chapter text or page title is a bot/security verification interstitial
 * (e.g. Cloudflare Turnstile, reCAPTCHA, hCaptcha) rather than real story content.
 * Only flags short pages (< 1200 chars) or explicit interstitial titles so real sci-fi chapters
 * mentioning "robot" or "bot" are never falsely blocked.
 */
export function isSecurityChallengeText(text = '', pageTitle = '') {
  const title = String(pageTitle || '').trim();
  const body = String(text || '').replace(/\s+/g, ' ').trim();
  if (title && SECURITY_CHALLENGE_TITLE_RE.test(title) && body.length < 1500) {
    return true;
  }
  if (!body || body.length > 1200) {
    return false;
  }
  return SECURITY_CHALLENGE_PATTERNS.some((re) => re.test(body));
}

/**
 * Replaces a mistranslated glossary term in translated paragraph text
 * safely (case-insensitive, escaped regex) while preserving surrounding text.
 */
export function replaceGlossaryTermInText(text, wrongTerm, correctTerm) {
  const src = String(text || '');
  const wrong = String(wrongTerm || '').trim();
  const correct = String(correctTerm || '').trim();
  if (!src || !wrong || !correct || wrong === correct) return src;
  const escaped = wrong.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(escaped, 'gi');
  return src.replace(re, correct);
}
