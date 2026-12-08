import test from 'node:test';
import assert from 'node:assert/strict';

import {
  applyMangaRegionEdits,
  applyNovelParagraphEdits,
  buildChapterExportFilename,
  formatChapterAsJson,
  formatChapterAsTxt
} from '../src/shared/chapter-editor-utils.js';
import {
  buildMangaOverlayPayload,
  buildNovelOverlayPayload,
  matchMangaOverlayToImages,
  matchNovelOverlayToItems
} from '../src/shared/story-metadata.js';

test('applyNovelParagraphEdits preserves original text hashes and re-overlays accurately onto DOM paragraphs', () => {
  const initial = buildNovelOverlayPayload([
    { index: 0, original: 'The sky darkened.', translated: 'Bầu trời tối lại.' },
    { index: 1, original: 'He drew his sword.', translated: 'Hắn rút kiếm ra.' }
  ]);

  const edited = applyNovelParagraphEdits(initial.overlayData, [
    'Bầu trời đột ngột tối sầm lại.',
    'Hắn chậm rãi rút trường kiếm.'
  ]);

  assert.equal(edited.content, 'Bầu trời đột ngột tối sầm lại.\n\nHắn chậm rãi rút trường kiếm.');
  assert.equal(edited.overlayData.paragraphs[0].hash, initial.overlayData.paragraphs[0].hash);

  // Re-overlay onto the original DOM items must hit 100% with the edited Vietnamese text!
  const matched = matchNovelOverlayToItems(
    { content: edited.content, overlay_data: edited.overlayData },
    [
      { index: 0, text: 'The sky darkened.' },
      { index: 1, text: 'He drew his sword.' }
    ]
  );
  assert.equal(matched.matchedCount, 2);
  assert.equal(matched.translationsByIndex[0], 'Bầu trời đột ngột tối sầm lại.');
  assert.equal(matched.translationsByIndex[1], 'Hắn chậm rãi rút trường kiếm.');
});

test('applyMangaRegionEdits preserves box_2d/kind/srcPath and updates transcript content cleanly', () => {
  const initial = buildMangaOverlayPayload(['https://cdn.site/ch1/01.jpg?tok=old'], {
    'https://cdn.site/ch1/01.jpg?tok=old': [
      { box_2d: [100, 100, 220, 340], kind: 'speech', originalText: '가자', translatedText: 'Đi thôi' },
      { box_2d: [400, 200, 500, 380], kind: 'thought', originalText: '위험해', translatedText: 'Nguy hiểm' }
    ]
  });

  const edited = applyMangaRegionEdits(initial.overlayData, {
    '0:0': 'Lên đường thôi!',
    '0:1': 'Nguy hiểm quá...'
  });

  assert.match(edited.content, /\[Ảnh 1\]/);
  assert.match(edited.content, /- Lên đường thôi!/);
  assert.match(edited.content, /- Nguy hiểm quá\.\.\./);

  // Re-match with rotated CDN query token preserves exact bounding boxes + edited Vietnamese
  const matched = matchMangaOverlayToImages(
    { overlay_data: edited.overlayData },
    ['https://cdn.site/ch1/01.jpg?tok=new_rotated']
  );
  assert.equal(matched.matchedImages, 1);
  assert.equal(matched.totalRegions, 2);
  const regs = matched.regionsBySrc['https://cdn.site/ch1/01.jpg?tok=new_rotated'];
  assert.deepEqual(regs[0].box_2d, [100, 100, 220, 340]);
  assert.equal(regs[0].translatedText, 'Lên đường thôi!');
  assert.equal(regs[1].kind, 'thought');
  assert.equal(regs[1].translatedText, 'Nguy hiểm quá...');
});

test('buildChapterExportFilename, formatChapterAsTxt, and formatChapterAsJson produce clean UTF-8 backups', () => {
  const chap = {
    id: 42,
    story_name: 'Hoa Sơn Tái Khởi',
    story_type: 'manga',
    chapter: '12.5',
    website: 'comic.naver.com',
    source_url: 'https://comic.naver.com/ep12',
    content: '[Ảnh 1]\n- Mai Hoa Kiếm Pháp!',
    overlay_data: { version: 1, type: 'manga', images: [] },
    saved_at: '2026-12-08T10:00:00.000Z'
  };

  assert.equal(buildChapterExportFilename(chap, 'txt'), 'Hoa_Sơn_Tái_Khởi_ch12.5.txt');
  assert.equal(buildChapterExportFilename(chap, 'json'), 'Hoa_Sơn_Tái_Khởi_ch12.5.json');

  const txt = formatChapterAsTxt(chap);
  assert.match(txt, /Truyện: Hoa Sơn Tái Khởi/);
  assert.match(txt, /Chapter: 12\.5/);
  assert.match(txt, /Mai Hoa Kiếm Pháp!/);

  const parsed = JSON.parse(formatChapterAsJson(chap));
  assert.equal(parsed.chapter.id, 42);
  assert.equal(parsed.chapter.story_name, 'Hoa Sơn Tái Khởi');
});
