import test from 'node:test';
import assert from 'node:assert/strict';
import {
  extractGroundingInfo,
  parseJsonResilient,
  researchNovelContext,
  translateParagraphBatch
} from '../src/shared/gemini-client.js';

test('parseJsonResilient parses direct, markdown-fenced, and prose-wrapped JSON', () => {
  assert.deepEqual(parseJsonResilient('{"a": 1}'), { a: 1 });
  assert.deepEqual(
    parseJsonResilient('Dưới đây là kết quả:\n```json\n{"canonicalTitle": "Re:Zero"}\n```\nXong!'),
    { canonicalTitle: 'Re:Zero' }
  );
  assert.deepEqual(
    parseJsonResilient('Result: {"ok": true, "items": [1, 2]} thanks'),
    { ok: true, items: [1, 2] }
  );
});

test('extractGroundingInfo extracts deduplicated sources and webSearchQueries', () => {
  const info = extractGroundingInfo({
    candidates: [
      {
        groundingMetadata: {
          webSearchQueries: ['Shadow Slave characters', 'Shadow Slave vietnamese'],
          groundingChunks: [
            { web: { uri: 'https://shadowslave.fandom.com/wiki/Sunny', title: 'Sunny Wiki' } },
            { web: { uri: 'https://shadowslave.fandom.com/wiki/Sunny', title: 'Duplicate' } },
            { web: { uri: 'https://docln.net/truyen/shadow-slave', title: 'DocLN' } }
          ]
        }
      }
    ]
  });
  assert.equal(info.grounded, true);
  assert.equal(info.sources.length, 2);
  assert.equal(info.searchQueries.length, 2);
});

test('researchNovelContext sends google_search tool and uses x-goog-api-key header', async () => {
  let capturedUrl = '';
  let capturedHeaders = null;
  let capturedBody = null;

  const mockFetch = async (url, init) => {
    capturedUrl = url;
    capturedHeaders = init.headers;
    capturedBody = JSON.parse(init.body);
    return {
      ok: true,
      status: 200,
      json: async () => ({
        candidates: [
          {
            content: {
              parts: [
                {
                  text: '```json\n{"canonicalTitle":"Mushoku Tensei","vietnameseTitle":"Thất Nghiệp Chuyển Sinh","genre":"Isekai","toneAndStyle":"Hài hước, sâu lắng","summary":"Chuyển sinh sang dị giới.","pronounRules":"Rudeus xưng tôi","characters":[{"nameOriginal":"Rudeus Greyrat","nameTranslated":"Rudeus","gender":"Nam","personality":"Trưởng thành","pronouns":"Xưng tôi"}],"glossary":[{"term":"Silent Casting","translation":"Vô Vịnh Xướng","note":"Phép không cần niệm"}]}\n```'
                }
              ]
            },
            groundingMetadata: {
              webSearchQueries: ['Mushoku Tensei characters vietnamese'],
              groundingChunks: [{ web: { uri: 'https://mushokutensei.fandom.com', title: 'Mushoku Wiki' } }]
            }
          }
        ]
      })
    };
  };

  const result = await researchNovelContext({
    apiKey: 'AIzaTestKey',
    model: 'gemini-3.8-flash',
    title: 'Thất nghiệp chuyển sinh',
    fetchImpl: mockFetch
  });

  assert.match(capturedUrl, /models\/gemini-3\.8-flash:generateContent$/);
  assert.equal(capturedHeaders['x-goog-api-key'], 'AIzaTestKey');
  assert.deepEqual(capturedBody.tools, [{ google_search: {} }]);
  // Verify no deprecated Gemini 3.6+ sampling parameters are sent
  assert.equal(capturedBody.generationConfig?.temperature, undefined);
  assert.equal(capturedBody.generationConfig?.topP, undefined);
  assert.equal(capturedBody.generationConfig?.topK, undefined);

  assert.equal(result.canonicalTitle, 'Mushoku Tensei');
  assert.equal(result.vietnameseTitle, 'Thất Nghiệp Chuyển Sinh');
  assert.equal(result.characters.length, 1);
  assert.equal(result.glossary[0].translation, 'Vô Vịnh Xướng');
  assert.equal(result.grounded, true);
  assert.equal(result.sources.length, 1);
});

test('translateParagraphBatch returns aligned id->text map without deprecated sampling params', async () => {
  let sentBody = null;
  const mockFetch = async (_url, init) => {
    sentBody = JSON.parse(init.body);
    return {
      ok: true,
      status: 200,
      json: async () => ({
        candidates: [
          {
            content: {
              parts: [
                {
                  text: JSON.stringify({
                    translations: [
                      { id: 'p_0', text: 'Ánh trăng chiếu xuống con hẻm vắng.' },
                      { id: 'p_1', text: '"Cẩn thận đấy," cậu khẽ nhắc.' }
                    ]
                  })
                }
              ]
            }
          }
        ]
      })
    };
  };

  const map = await translateParagraphBatch({
    apiKey: 'AIzaTestKey',
    model: 'gemini-3.5-flash-lite',
    paragraphs: [
      { id: 'p_0', text: 'Moonlight fell upon the empty alley.' },
      { id: 'p_1', text: '"Be careful," he whispered.' }
    ],
    sourceLang: 'en',
    targetLang: 'vi',
    fetchImpl: mockFetch
  });

  assert.equal(sentBody.generationConfig.responseMimeType, 'application/json');
  assert.equal(sentBody.generationConfig.temperature, undefined);
  assert.equal(sentBody.generationConfig.candidateCount, undefined);
  assert.equal(map.p_0, 'Ánh trăng chiếu xuống con hẻm vắng.');
  assert.equal(map.p_1, '"Cẩn thận đấy," cậu khẽ nhắc.');
});
