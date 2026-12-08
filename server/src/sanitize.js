/**
 * Input normalization, special-character stripping, and crypto helpers for NovelLens MySQL Server.
 */

import crypto from 'node:crypto';

/**
 * Strips all special characters from story titles while keeping Unicode letters
 * (Vietnamese, Latin, CJK, Hangul...), digits, and single spaces.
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

function normalizeNumericChapter(numStr) {
  const cleaned = String(numStr || '').replace(/,/g, '.').trim();
  const match = cleaned.match(/^0*(\d+)(?:\.(\d+))?$/);
  if (!match) return cleaned;
  const intPart = match[1];
  const decPart = match[2] ? match[2].replace(/0+$/, '') : '';
  return decPart ? `${intPart}.${decPart}` : intPart;
}

export function normalizeChapter(rawChapter) {
  if (rawChapter === null || rawChapter === undefined) return '';
  const str = String(rawChapter).normalize('NFC').trim();
  if (!str) return '';

  if (/^\d+(?:[.,]\d+)?$/.test(str)) {
    return normalizeNumericChapter(str);
  }

  const keywordNum =
    str.match(/(?:chapter|chap\.?|ch\.?|chương|chuong|episode|ep\.?|hồi|tập|part|phần)\s*#?\s*[-_:]?\s*(\d+(?:[.,]\d+)?)/i) ||
    str.match(/第\s*(\d+(?:\.\d+)?)\s*(?:章|話|话|回)/) ||
    str.match(/(\d+(?:\.\d+)?)\s*(?:화|話|话)/);

  if (keywordNum) {
    return normalizeNumericChapter(keywordNum[1]);
  }

  return sanitizeStoryName(str).toLowerCase().slice(0, 80);
}

export function normalizeWebsite(rawUrlOrHost) {
  if (!rawUrlOrHost || typeof rawUrlOrHost !== 'string') return '';
  const trimmed = rawUrlOrHost.trim();
  if (!trimmed) return '';
  try {
    if (/^https?:\/\//i.test(trimmed)) {
      const parsed = new URL(trimmed);
      return parsed.hostname.toLowerCase().replace(/^www\./, '').slice(0, 180);
    }
  } catch {
    // fall through
  }
  return trimmed
    .toLowerCase()
    .replace(/^www\./, '')
    .replace(/\/.*$/, '')
    .replace(/:\d+$/, '')
    .trim()
    .slice(0, 180);
}

export function normalizeStoryType(rawType) {
  if (!rawType || typeof rawType !== 'string') return null;
  const v = rawType.normalize('NFC').trim().toLowerCase();
  if (['manga', 'comic', 'manhwa', 'manhua', 'webtoon', 'truyện tranh', 'truyen tranh'].includes(v)) {
    return 'manga';
  }
  if (['novel', 'web-novel', 'webnovel', 'light novel', 'truyện chữ', 'truyen chu'].includes(v)) {
    return 'novel';
  }
  return null;
}

export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

export function verifyPassword(password, storedHash) {
  if (!storedHash || typeof storedHash !== 'string') return false;
  const parts = storedHash.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, expectedHex] = parts;
  const derived = crypto.scryptSync(String(password), salt, 64);
  const expected = Buffer.from(expectedHex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

export function createSessionToken() {
  return crypto.randomBytes(32).toString('hex');
}

export function hashSessionToken(token) {
  return crypto.createHash('sha256').update(String(token || '')).digest('hex');
}
