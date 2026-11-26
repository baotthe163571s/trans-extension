import test from 'node:test';
import assert from 'node:assert/strict';
import {
  chunkParagraphs,
  extractNormalizedDomain,
  guessNovelTitleFromPageTitle,
  isTranslatableStoryText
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
