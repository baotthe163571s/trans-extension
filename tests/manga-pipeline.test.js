import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeBBoxToPixels } from '../src/manga/types.js';
import {
  MangaTranslatorPipeline,
  parseMangaBatchResponse,
  extractCompletedImagesFromStream,
  filterRegionsByOutsideBubbleSetting
} from '../src/manga/pipeline.js';
import { isSafeGeminiSendButtonDescriptor } from '../src/shared/gemini-dom-utils.js';
import {
  planVerticalSlices,
  remapSliceRegionsToFullImage,
  deduplicateOverlappingRegions
} from '../src/manga/slicer.js';

test('normalizeBBoxToPixels converts Gemini 0..1000 bbox to clamped pixel coordinates', () => {
  const rect = normalizeBBoxToPixels([100, 200, 300, 600], 1000, 2000, 10);
  assert.deepEqual(rect, {
    x: 190,
    y: 190,
    width: 420,
    height: 420
  });
});

test('MangaTranslatorPipeline builds contextual Vision prompt and plans Canvas blur overlays', async () => {
  const pipeline = new MangaTranslatorPipeline({ style: { blurRadiusPx: 12 } });
  const prompt = pipeline.buildVisionPrompt({
    sourceLang: 'ja',
    targetLang: 'vi',
    novelProfile: { canonicalTitle: 'Solo Leveling', pronounRules: 'Jin-Woo xưng tôi' }
  });
  assert.match(prompt, /box_2d/);
  assert.match(prompt, /Solo Leveling/);
  assert.match(prompt, /floating/);

  const ops = pipeline.planOverlayOperations(
    [
      {
        box_2d: [50, 100, 200, 400],
        originalText: 'Arise.',
        translatedText: 'Trỗi dậy đi.',
        kind: 'speech'
      }
    ],
    800,
    1200
  );

  assert.equal(ops.length, 1);
  assert.equal(ops[0].blurRadiusPx, 12);
  assert.equal(ops[0].translatedText, 'Trỗi dậy đi.');
  assert.ok(ops[0].rect.width > 0 && ops[0].rect.height > 0);

  const statusResult = await pipeline.processImage();
  assert.equal(statusResult.ok, true);
  assert.equal(statusResult.planned, false);
});

test('buildBatchVisionPrompt requests bubble-less thoughts, floating text, and indexed JSON', () => {
  const pipeline = new MangaTranslatorPipeline();
  const prompt = pipeline.buildBatchVisionPrompt({
    imageCount: 3,
    sourceLang: 'ko',
    targetLang: 'vi',
    translateSfx: true
  });
  assert.match(prompt, /3 ảnh/);
  assert.match(prompt, /imageIndex/);
  assert.match(prompt, /floating/);
  assert.match(prompt, /suy nghĩ/);

  const compact = pipeline.buildBatchVisionPrompt({
    imageCount: 3,
    sourceLang: 'ko',
    targetLang: 'vi',
    translateSfx: true,
    compactPrompt: true
  });
  assert.ok(compact.length < 180);
  assert.match(compact, /Dịch 3 ảnh/);
  assert.match(compact, /JSON đúng mẫu Gem/);
});

test('parseMangaBatchResponse parses markdown-fenced multi-image JSON with floating and thought kinds', () => {
  const raw = [
    'Dưới đây là kết quả dịch:',
    '```json',
    JSON.stringify({
      images: [
        {
          imageIndex: 0,
          regions: [
            {
              box_2d: [500, 50, 640, 280],
              originalText: '촤하하!',
              translatedText: 'Chahaha!',
              kind: 'floating'
            },
            {
              box_2d: [120, 300, 240, 700],
              originalText: 'Tên này thật kỳ lạ...',
              translatedText: 'Tên này thật kỳ lạ...',
              kind: 'thought'
            }
          ]
        },
        {
          imageIndex: 1,
          regions: []
        }
      ]
    }),
    '```'
  ].join('\n');

  const parsed = parseMangaBatchResponse(raw, 2);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].imageIndex, 0);
  assert.equal(parsed[0].regions.length, 2);
  assert.equal(parsed[0].regions[0].kind, 'floating');
  assert.equal(parsed[0].regions[0].translatedText, 'Chahaha!');
  assert.equal(parsed[0].regions[1].kind, 'thought');
  assert.equal(parsed[1].regions.length, 0);
});

test('parseMangaBatchResponse merges separate DOM codeBlocks and accepts box2d/translation aliases', () => {
  const codeBlocks = [
    JSON.stringify({
      regions: [{ box2d: [100, 200, 300, 500], translation: 'Đi thôi!', kind: 'speech' }]
    }),
    JSON.stringify({
      regions: [{ bbox: { ymin: 50, xmin: 60, ymax: 180, xmax: 400 }, vi: 'Cẩn thận!', kind: 'thought' }]
    })
  ];

  const parsed = parseMangaBatchResponse('JSON\nCopy code\n...', 2, codeBlocks);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].imageIndex, 0);
  assert.equal(parsed[0].regions[0].translatedText, 'Đi thôi!');
  assert.equal(parsed[1].imageIndex, 1);
  assert.equal(parsed[1].regions[0].translatedText, 'Cẩn thận!');
  assert.deepEqual(parsed[1].regions[0].box_2d, [50, 60, 180, 400]);
});

test('planVerticalSlices, remapSliceRegionsToFullImage, and deduplicateOverlappingRegions handle tall webtoons', () => {
  const shortSlices = planVerticalSlices(1800);
  assert.equal(shortSlices.length, 1);

  const tallSlices = planVerticalSlices(4000, { thresholdPx: 2200, maxSliceHeightPx: 1600, overlapPx: 140 });
  assert.equal(tallSlices.length, 3);
  assert.equal(tallSlices[0].yStart, 0);
  assert.equal(tallSlices[tallSlices.length - 1].yEnd, 4000);

  const remapped = remapSliceRegionsToFullImage(
    [{ box_2d: [500, 100, 750, 500], translatedText: 'Này!', kind: 'speech' }],
    { yStart: 2000, yEnd: 4000, height: 2000 },
    4000
  );
  assert.deepEqual(remapped[0].box_2d, [750, 100, 875, 500]);

  const deduped = deduplicateOverlappingRegions([
    { box_2d: [400, 100, 500, 400], translatedText: 'Đi', kind: 'speech' },
    { box_2d: [405, 105, 498, 398], translatedText: 'Đi thôi nào!', kind: 'speech' },
    { box_2d: [700, 200, 800, 500], translatedText: 'Đợi đã!', kind: 'speech' }
  ]);
  assert.equal(deduped.length, 2);
  assert.equal(deduped[0].translatedText, 'Đi thôi nào!');
});

test('extractCompletedImagesFromStream extracts finished image objects from partial streaming JSON', () => {
  const partialStream = `{"images":[{"imageIndex":0,"regions":[{"box_2d":[100,100,200,400],"translatedText":"Chào!","kind":"speech"}]},{"imageIndex":1,"regions":[{"box_2d":[300,200,400,600],"translatedText":"Đang gõ dở`;
  const ready = extractCompletedImagesFromStream(partialStream);
  assert.equal(ready.length, 1);
  assert.equal(ready[0].imageIndex, 0);
  assert.equal(ready[0].regions[0].translatedText, 'Chào!');
});

test('Outside-bubble toggle (translateSfx=false) strictly omits SFX/floating in prompt and hard-filters regions', () => {
  const pipeline = new MangaTranslatorPipeline();
  const promptOff = pipeline.buildBatchVisionPrompt({
    imageCount: 2,
    sourceLang: 'ko',
    targetLang: 'vi',
    translateSfx: false
  });
  assert.match(promptOff, /TUYỆT ĐỐI BỎ QUA/);
  assert.match(promptOff, /KHÔNG trả về "sfx" hay "floating"/);

  const compactOff = pipeline.buildBatchVisionPrompt({
    imageCount: 2,
    sourceLang: 'ko',
    targetLang: 'vi',
    translateSfx: false,
    compactPrompt: true
  });
  assert.match(compactOff, /BỎ QUA SFX/);

  const mixedRegions = [
    { box_2d: [100, 100, 200, 400], translatedText: 'Tiến lên!', kind: 'speech' },
    { box_2d: [220, 100, 320, 400], translatedText: '(Nguy hiểm quá)', kind: 'thought' },
    { box_2d: [340, 100, 420, 400], translatedText: 'Chương sau...', kind: 'narration' },
    { box_2d: [450, 100, 600, 300], translatedText: 'XOẸT', kind: 'sfx' },
    { box_2d: [620, 100, 720, 350], translatedText: 'Bùm!', kind: 'floating' }
  ];

  const filteredOff = filterRegionsByOutsideBubbleSetting(mixedRegions, { translateOutsideBubbles: false });
  assert.deepEqual(
    filteredOff.map((r) => r.kind),
    ['speech', 'thought', 'narration']
  );

  const filteredOn = filterRegionsByOutsideBubbleSetting(mixedRegions, { translateOutsideBubbles: true });
  assert.equal(filteredOn.length, 5);
});

test('isSafeGeminiSendButtonDescriptor strictly rejects Mic/Voice/Live/Thoại buttons and accepts genuine Send buttons', () => {
  // Reject Voice / Live / Mic / Stop / Attach in both Vietnamese & English
  assert.equal(isSafeGeminiSendButtonDescriptor({ ariaLabel: 'Trò chuyện với Gemini' }), false);
  assert.equal(isSafeGeminiSendButtonDescriptor({ ariaLabel: 'Dùng micrô' }), false);
  assert.equal(isSafeGeminiSendButtonDescriptor({ ariaLabel: 'Use microphone' }), false);
  assert.equal(isSafeGeminiSendButtonDescriptor({ ariaLabel: 'Talk to Gemini Live' }), false);
  assert.equal(isSafeGeminiSendButtonDescriptor({ ariaLabel: 'Thoại trực tiếp', fontIcon: 'graphic_eq' }), false);
  assert.equal(isSafeGeminiSendButtonDescriptor({ className: 'speech-dictation-mic-button' }), false);
  assert.equal(isSafeGeminiSendButtonDescriptor({ ariaLabel: 'Stop response', fontIcon: 'stop' }), false);
  assert.equal(isSafeGeminiSendButtonDescriptor({ ariaLabel: 'Send message', disabled: true }), false);

  // Accept genuine Send buttons
  assert.equal(isSafeGeminiSendButtonDescriptor({ ariaLabel: 'Send message' }), true);
  assert.equal(isSafeGeminiSendButtonDescriptor({ ariaLabel: 'Gửi câu lệnh' }), true);
  assert.equal(isSafeGeminiSendButtonDescriptor({ className: 'send-button' }), true);
  assert.equal(isSafeGeminiSendButtonDescriptor({ fontIcon: 'arrow_upward' }), true);
  assert.equal(isSafeGeminiSendButtonDescriptor({ fontIcon: 'send' }), true);
});
