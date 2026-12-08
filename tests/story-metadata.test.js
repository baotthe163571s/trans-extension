import test from 'node:test';
import assert from 'node:assert/strict';

import {
  sanitizeStoryName,
  normalizeChapter,
  normalizeWebsite,
  extractStoryMetadata,
  buildNovelOverlayPayload,
  matchNovelOverlayToItems,
  buildMangaOverlayPayload,
  matchMangaOverlayToImages
} from '../src/shared/story-metadata.js';

import {
  sanitizeStoryName as serverSanitizeStoryName,
  normalizeChapter as serverNormalizeChapter,
  normalizeWebsite as serverNormalizeWebsite
} from '../server/src/sanitize.js';

test('sanitizeStoryName strips special characters while keeping Vietnamese, CJK, Hangul, Latin, and numbers', () => {
  assert.equal(
    sanitizeStoryName('Đấu La Đại Lục 3: Long Vương Truyền Thuyết! [Full]'),
    'Đấu La Đại Lục 3 Long Vương Truyền Thuyết Full'
  );
  assert.equal(sanitizeStoryName('Re:Zero — Starting Life in Another World!'), 'Re Zero Starting Life in Another World');
  assert.equal(sanitizeStoryName('《诡秘之主》'), '诡秘之主');
  assert.equal(sanitizeStoryName('【推しの子】'), '推しの子');
  assert.equal(sanitizeStoryName('전지적 독자 시점 (ORV) #1'), '전지적 독자 시점 ORV 1');
  assert.equal(sanitizeStoryName('   ***Solo___Leveling***   '), 'Solo Leveling');

  // Verify extension & server sanitization rules stay 100% identical
  const samples = [
    'Đấu La Đại Lục 3: Long Vương!',
    'Re:Zero — Starting Life!',
    '《诡秘之主》',
    'Solo-Leveling: Arise [Manhwa]'
  ];
  for (const s of samples) {
    assert.equal(sanitizeStoryName(s), serverSanitizeStoryName(s));
  }
});

test('normalizeChapter normalizes numbers, decimals, leading zeros, CJK markers, and special chapter names', () => {
  assert.equal(normalizeChapter('005'), '5');
  assert.equal(normalizeChapter('Chapter 012.50'), '12.5');
  assert.equal(normalizeChapter('Chương 12,5'), '12.5');
  assert.equal(normalizeChapter('150화'), '150');
  assert.equal(normalizeChapter('第15話'), '15');
  assert.equal(normalizeChapter('Prologue!'), 'prologue');

  assert.equal(normalizeChapter('Chapter 005'), serverNormalizeChapter('Chapter 005'));
  assert.equal(normalizeWebsite('https://www.NovelFire.net/book/test'), serverNormalizeWebsite('https://www.NovelFire.net/book/test'));
});

test('extractStoryMetadata extracts clean (storyName, storyType, chapter, website) across novel and manga sites', () => {
  // English web novel
  const nf = extractStoryMetadata({
    pageUrl: 'https://www.novelfire.net/book/shadow-slave/chapter-0102?ref=home',
    pageTitle: 'Shadow Slave: Nightmare! - Chapter 102 | NovelFire',
    readerType: 'novel'
  });
  assert.equal(nf.isValid, true);
  assert.equal(nf.storyName, 'Shadow Slave Nightmare');
  assert.equal(nf.storyType, 'novel');
  assert.equal(nf.chapter, '102');
  assert.equal(nf.website, 'novelfire.net');

  // Korean Naver Webtoon
  const naver = extractStoryMetadata({
    pageUrl: 'https://comic.naver.com/webtoon/detail?titleId=747269&no=150',
    pageTitle: '전지적 독자 시점 - 150화 :: 네이버 웹툰',
    readerType: 'manga'
  });
  assert.equal(naver.isValid, true);
  assert.equal(naver.storyName, '전지적 독자 시점');
  assert.equal(naver.storyType, 'manga');
  assert.equal(naver.chapter, '150');
  assert.equal(naver.website, 'comic.naver.com');

  // Line Webtoons (chapter-first title)
  const webtoons = extractStoryMetadata({
    pageUrl: 'https://www.webtoons.com/en/action/omniscient-reader/episode-150/viewer?title_no=2154&episode_no=150',
    pageTitle: 'Episode 150 | Omniscient Reader',
    readerType: 'manga'
  });
  assert.equal(webtoons.isValid, true);
  assert.equal(webtoons.storyName, 'Omniscient Reader');
  assert.equal(webtoons.chapter, '150');
  assert.equal(webtoons.website, 'webtoons.com');

  // MangaDex UUID URL relies on document.title
  const md = extractStoryMetadata({
    pageUrl: 'https://mangadex.org/chapter/12345678-1234-1234-1234-123456789abc',
    pageTitle: 'Ch. 45.5 - Solo Leveling: Ragnarok | MangaDex',
    readerType: 'manga'
  });
  assert.equal(md.isValid, true);
  assert.equal(md.storyName, 'Solo Leveling Ragnarok');
  assert.equal(md.chapter, '45.5');
  assert.equal(md.website, 'mangadex.org');

  // Site-bound NovelLens profile takes priority over noisy document.title
  const bound = extractStoryMetadata({
    pageUrl: 'https://truyenfull.vn/dau-la-dai-luc/chuong-50/',
    pageTitle: 'Đọc truyện online miễn phí - Chương 50',
    activeNovel: { canonicalTitle: 'Đấu La Đại Lục: Tuyệt Thế Đường Môn!' },
    isSiteBound: true,
    readerType: 'novel'
  });
  assert.equal(bound.storyName, 'Đấu La Đại Lục Tuyệt Thế Đường Môn');
  assert.equal(bound.chapter, '50');
  assert.equal(bound.website, 'truyenfull.vn');
});

test('buildNovelOverlayPayload and matchNovelOverlayToItems match by original hash and fallback cleanly to plain content', () => {
  const { content, overlayData } = buildNovelOverlayPayload([
    { index: 0, original: 'Chapter 1: Awakening', translated: 'Chương 1: Thức Tỉnh' },
    { index: 1, original: 'The sky turned crimson.', translated: 'Bầu trời chuyển sang đỏ thẫm.' },
    { index: 2, original: 'Sunny drew his blade.', translated: 'Sunny rút thanh kiếm ra.' }
  ]);

  assert.match(content, /Chương 1: Thức Tỉnh/);
  assert.equal(overlayData.paragraphs.length, 3);

  // Even if the website inserts an extra ad paragraph at index 1, hash matching aligns exact paragraphs!
  const reloadedDomItems = [
    { index: 0, text: 'Chapter 1: Awakening' },
    { index: 1, text: 'Sponsored ad text' },
    { index: 2, text: 'The sky turned crimson.' },
    { index: 3, text: 'Sunny drew his blade.' }
  ];
  const matched = matchNovelOverlayToItems({ content, overlay_data: overlayData }, reloadedDomItems);
  assert.equal(matched.translationsByIndex[0], 'Chương 1: Thức Tỉnh');
  assert.equal(matched.translationsByIndex[2], 'Bầu trời chuyển sang đỏ thẫm.');
  assert.equal(matched.translationsByIndex[3], 'Sunny rút thanh kiếm ra.');

  // Fallback when overlay_data is NULL (manually inserted/edited in MySQL Workbench)
  const manualMatched = matchNovelOverlayToItems(
    { content: 'Đoạn một.\n\nĐoạn hai.', overlay_data: null },
    [{ index: 0, text: 'Para 1' }, { index: 1, text: 'Para 2' }]
  );
  assert.equal(manualMatched.matchedCount, 2);
  assert.equal(manualMatched.translationsByIndex[0], 'Đoạn một.');
  assert.equal(manualMatched.translationsByIndex[1], 'Đoạn hai.');
});

test('buildMangaOverlayPayload and matchMangaOverlayToImages survive rotating CDN query tokens', () => {
  const originalUrls = [
    'https://cdn1.webtoons.com/chapters/ep150/page_01.jpg?Expires=1000&Signature=AAA',
    'https://cdn1.webtoons.com/chapters/ep150/page_02.jpg?Expires=1000&Signature=BBB'
  ];
  const regionsBySrc = {
    [originalUrls[0]]: [
      { box_2d: [100, 100, 200, 300], originalText: 'Hello!', translatedText: 'Xin chào!', kind: 'speech' }
    ],
    [originalUrls[1]]: [
      { box_2d: [400, 200, 520, 600], originalText: 'Run!', translatedText: 'Chạy mau!', kind: 'floating' }
    ]
  };

  const { content, overlayData } = buildMangaOverlayPayload(originalUrls, regionsBySrc);
  assert.match(content, /\[Ảnh 1\]/);
  assert.match(content, /Xin chào!/);
  assert.match(content, /Chạy mau!/);

  // Reloaded chapter has DIFFERENT CDN subdomain & expired query tokens
  const reloadedUrls = [
    'https://cdn2.webtoons.com/chapters/ep150/page_01.jpg?Expires=9999&Signature=ZZZ',
    'https://cdn2.webtoons.com/chapters/ep150/page_02.jpg?Expires=9999&Signature=YYY'
  ];

  const matched = matchMangaOverlayToImages({ content, overlay_data: overlayData }, reloadedUrls);
  assert.equal(matched.matchedImages, 2);
  assert.equal(matched.totalRegions, 2);
  assert.equal(matched.regionsBySrc[reloadedUrls[0]][0].translatedText, 'Xin chào!');
  assert.equal(matched.regionsBySrc[reloadedUrls[1]][0].translatedText, 'Chạy mau!');
});
