import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeBBoxToPixels } from '../src/manga/types.js';
import { MangaTranslatorPipeline } from '../src/manga/pipeline.js';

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

  const stubResult = await pipeline.processImage();
  assert.equal(stubResult.planned, true);
});
