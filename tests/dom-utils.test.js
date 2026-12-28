import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  chunkParagraphs,
  extractNormalizedDomain,
  guessNovelTitleFromPageTitle,
  isSecurityChallengeText,
  isTranslatableStoryText,
  replaceGlossaryTermInText
} from '../src/shared/dom-utils.js';
import { computeSitePattern } from '../src/shared/storage.js';

test('extractNormalizedDomain normalizes novel domains and ignores Gemini/internal URLs', () => {
  assert.equal(extractNormalizedDomain('https://www.novellunar.com/novel/abc/chapter/291'), 'novellunar.com');
  assert.equal(extractNormalizedDomain('https://truyenqqgo.com/truyen-tranh/abc-chap-1'), 'truyenqqgo.com');
  assert.equal(extractNormalizedDomain('https://gemini.google.com/gem/12345'), '');
  assert.equal(extractNormalizedDomain('chrome://extensions'), '');
});

test('isTranslatableStoryText filters navigation labels and pure dividers', () => {
  assert.equal(isTranslatableStoryText('Next Chapter'), false);
  assert.equal(isTranslatableStoryText('Previous'), false);
  assert.equal(isTranslatableStoryText('***'), false);
  assert.equal(isTranslatableStoryText('12345'), false);
  assert.equal(isTranslatableStoryText('"Run!"'), true);
  assert.equal(isTranslatableStoryText('The knight drew his sword.'), true);
});

test('chunkParagraphs splits respecting maxChars and maxItems', () => {
  const paras = Array.from({ length: 10 }, (_, i) => ({
    id: `p_${i}`,
    text: 'A'.repeat(200)
  }));
  const batches = chunkParagraphs(paras, { maxChars: 500, maxItems: 5 });
  // Each batch can hold 2 items (400 chars <= 500, 3 items = 600 > 500)
  assert.equal(batches.length, 5);
  assert.equal(batches[0].length, 2);
});

test('guessNovelTitleFromPageTitle strips chapter numbers and site names', () => {
  assert.equal(
    guessNovelTitleFromPageTitle('Shadow Slave - Chapter 1420: The Estuary - NovelFire'),
    'Shadow Slave'
  );
  assert.equal(
    guessNovelTitleFromPageTitle('Lord of the Mysteries Chapter 52 | WebNovel'),
    'Lord of the Mysteries'
  );
});

test('computeSitePattern groups all chapters of the same novel under one pattern', () => {
  const p1 = computeSitePattern('https://novelfire.net/book/shadow-slave/chapter-1401');
  const p2 = computeSitePattern('https://novelfire.net/book/shadow-slave/chapter-1402');
  assert.equal(p1, 'novelfire.net/book/shadow-slave');
  assert.equal(p1, p2);
});

test('isSecurityChallengeText detects Vietnamese & English bot/security verification pages', () => {
  const novellunarText =
    'novellunar.com\nThực hiện xác minh bảo mật\nTrang web này sử dụng dịch vụ bảo mật để chống bot độc hại. Trang này hiển thị trong khi trang web xác minh bạn không phải là bot.';
  assert.equal(isSecurityChallengeText(novellunarText), true);
  assert.equal(isSecurityChallengeText('Performing security verification. Verify you are human.'), true);
  assert.equal(isSecurityChallengeText('', 'Just a moment...'), true);
  assert.equal(isSecurityChallengeText('Please complete the CAPTCHA to continue.'), true);
});

test('isSecurityChallengeText does not flag normal long novel chapters mentioning bots or security', () => {
  const longSciFiChapter =
    'Đội quân robot bảo mật tiến vào hành lang kim loại lạnh lẽo. '.repeat(30) +
    'Hệ thống chống bot độc hại của trạm không gian đã bị vô hiệu hóa từ bên trong.';
  assert.ok(longSciFiChapter.length > 1200);
  assert.equal(isSecurityChallengeText(longSciFiChapter, 'Chapter 154 - Sci-Fi Novel'), false);
  assert.equal(isSecurityChallengeText('The knight raised his blade against the shadow beast.'), false);
});

test('content.js guards translation & TTS entry points with security challenge detection', () => {
  const src = fs.readFileSync(path.resolve('src/content/content.js'), 'utf8');
  assert.match(src, /function detectSecurityChallengeOnPage\(/);
  assert.match(src, /function watchForChallengeCleared\(/);
  assert.match(src, /function handleSecurityChallengeDetected\(/);
});

test('replaceGlossaryTermInText replaces mistranslated terms case-insensitively', () => {
  const out = replaceGlossaryTermInText(
    'Đường Vũ Lân thi triển lam ngân thảo, Lam Ngân Thảo tỏa sáng.',
    'lam ngân thảo',
    'Lam Ngân Hoàng'
  );
  assert.equal(out, 'Đường Vũ Lân thi triển Lam Ngân Hoàng, Lam Ngân Hoàng tỏa sáng.');
});
