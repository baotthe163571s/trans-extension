import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeBBoxToPixels } from '../src/manga/types.js';
import { MangaTranslatorPipeline, parseMangaBatchResponse } from '../src/manga/pipeline.js';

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
