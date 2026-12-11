import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  SUPPORTED_TTS_VOICES,
  buildEdgeTtsSsml,
  escapeSsmlXml,
  formatProsodyPitch,
  formatProsodyRate,
  generateSecMsGec,
  isValidTtsVoice
} from '../server/src/tts-edge.js';
import { createAppServer } from '../server/src/app.js';
import { createInMemoryRepo } from './helpers/in-memory-repo.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

test('Edge TTS SSML builder escapes XML entities, clamps rate/pitch, and generates valid Sec-MS-GEC', () => {
  assert.equal(escapeSsmlXml('A & B <C> "D" \'E\''), 'A &amp; B &lt;C&gt; &quot;D&quot; &apos;E&apos;');
  assert.equal(formatProsodyRate(1.15), '+15%');
  assert.equal(formatProsodyRate(0.9), '-10%');
  assert.equal(formatProsodyRate(5.0), '+100%');
  assert.equal(formatProsodyPitch(-2), '-2Hz');
  assert.equal(formatProsodyPitch(50), '+20Hz');

  assert.equal(isValidTtsVoice('vi-VN-NamMinhNeural'), true);
  assert.equal(isValidTtsVoice('vi-VN-HoaiMyNeural'), true);
  assert.equal(isValidTtsVoice('invalid-voice'), false);

  const ssml = buildEdgeTtsSsml({
    text: 'Hắn cười lạnh: "Ngươi nghĩ <ta> sợ sao?"',
    voice: 'vi-VN-NamMinhNeural',
    rate: 1.15,
    pitch: -2
  });
  assert.match(ssml, /<voice name='vi-VN-NamMinhNeural'>/);
  assert.match(ssml, /pitch='-2Hz' rate='\+15%'/);
  assert.match(ssml, /&lt;ta&gt;/);

  const gec = generateSecMsGec(1796700000000);
  assert.match(gec, /^[0-9A-F]{64}$/);
  assert.equal(gec, generateSecMsGec(1796700000000 + 60000)); // same 5-min window
});

test('GET /api/tts/voices and POST /api/tts/speak validate inputs cleanly', async () => {
  const repo = createInMemoryRepo();
  const server = createAppServer(repo, { serverMode: 'local' });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const voicesRes = await fetch(`${baseUrl}/api/tts/voices`);
    assert.equal(voicesRes.status, 200);
    const voicesJson = await voicesRes.json();
    assert.equal(voicesJson.ok, true);
    assert.equal(voicesJson.voices.length, SUPPORTED_TTS_VOICES.length);

    const emptyRes = await fetch(`${baseUrl}/api/tts/speak`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: '   ', voice: 'vi-VN-NamMinhNeural' })
    });
    assert.equal(emptyRes.status, 400);

    const badVoiceRes = await fetch(`${baseUrl}/api/tts/speak`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'Xin chào', voice: 'fake-voice' })
    });
    assert.equal(badVoiceRes.status, 400);

    const tooLongRes = await fetch(`${baseUrl}/api/tts/speak`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'a'.repeat(1700), voice: 'vi-VN-NamMinhNeural' })
    });
    assert.equal(tooLongRes.status, 400);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('manifest.json loads tts-player.js before content.js', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
  const jsList = manifest.content_scripts[0].js;
  const ttsIdx = jsList.indexOf('src/content/tts-player.js');
  const contentIdx = jsList.indexOf('src/content/content.js');
  assert.ok(ttsIdx >= 0, 'manifest.json must include src/content/tts-player.js');
  assert.ok(ttsIdx < contentIdx, 'tts-player.js must load before content.js');
});
