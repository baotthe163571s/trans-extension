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
import {
  findActiveSubSentenceIndex,
  formatSleepCountdown,
  pcm16Base64ToWavDataUrl,
  scoreNextChapterCandidate,
  splitDialogueSegments,
  splitTextIntoTtsSentences
} from '../src/shared/tts-utils.js';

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

test('splitTextIntoTtsSentences breaks long single-node chapters into natural sentences with pauses', () => {
  const longChapter =
    'Hắn bước chậm rãi vào đại điện. Ánh mắt sắc lạnh quét qua toàn trường!\n\n' +
    '"Ngươi nghĩ mình có thể thoát sao?" Hắn cười nhạt... ' +
    'Một luồng kiếm khí đột ngột bùng phát, khiến mặt đất rung chuyển dữ dội, bụi đá bay mù mịt khắp bốn phía, không một ai trong đại điện dám thở mạnh lấy một hơi.';
  const chunks = splitTextIntoTtsSentences(longChapter, 140);
  assert.ok(chunks.length >= 3, `Expected >= 3 chunks, got ${chunks.length}`);
  assert.ok(chunks.every((c) => c.text.length <= 160 && c.pauseAfterMs >= 180));

  // Verify PCM16 -> WAV produces valid RIFF/WAVE header
  const fakePcm = Buffer.from([0, 0, 1, 0, 2, 0, 3, 0]).toString('base64');
  const wavUrl = pcm16Base64ToWavDataUrl(fakePcm, 24000);
  assert.ok(wavUrl.startsWith('data:audio/wav;base64,'));
  const wavBuf = Buffer.from(wavUrl.slice('data:audio/wav;base64,'.length), 'base64');
  assert.equal(wavBuf.subarray(0, 4).toString('ascii'), 'RIFF');
  assert.equal(wavBuf.subarray(8, 12).toString('ascii'), 'WAVE');
  assert.equal(wavBuf.length, 44 + 8);
});

test('Regression: tts-player adjusts playbackRate live without restarting and applies paused voice changes on resume', () => {
  const playerSrc = fs.readFileSync(path.join(ROOT, 'src/content/tts-player.js'), 'utf8');
  assert.match(playerSrc, /currentAudio\.playbackRate\s*=\s*rate/);
  assert.match(playerSrc, /applyEffectiveAudioVolume\(\)|currentAudio\.volume\s*=/);
  assert.match(playerSrc, /firstChunkMaxChars\s*=\s*140/);
  assert.match(playerSrc, /voiceDirty\s*=\s*true/);
  assert.match(playerSrc, /if\s*\(\s*voiceDirty\s*\)/);
  assert.match(playerSrc, /NovelLensTtsBgm\?\.start\(\)/);
  assert.match(playerSrc, /NovelLensTtsBgm\?\.stop\(\)/);
});

test('findActiveSubSentenceIndex maps audio progress accurately across sentences', () => {
  const subs = ['Câu một ngắn.', 'Câu thứ hai dài hơn rất nhiều để chiếm tỷ trọng lớn hơn.', 'Câu cuối.'];
  assert.equal(findActiveSubSentenceIndex(subs, 0.0), 0);
  assert.equal(findActiveSubSentenceIndex(subs, 0.1), 0);
  assert.equal(findActiveSubSentenceIndex(subs, 0.5), 1);
  assert.equal(findActiveSubSentenceIndex(subs, 0.95), 2);
  assert.equal(findActiveSubSentenceIndex(subs, 1.0), 2);

  const playerSrc = fs.readFileSync(path.join(ROOT, 'src/content/tts-player.js'), 'utf8');
  assert.match(playerSrc, /CSS\.highlights\.set\('nl-tts-active'/);
  assert.match(playerSrc, /audio\.ontimeupdate\s*=/);
});

test('tts-bgm.js loads before tts-player.js and exposes review-chill, cinematic, and ancient themes', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
  const jsList = manifest.content_scripts[0].js;
  const bgmIdx = jsList.indexOf('src/content/tts-bgm.js');
  const ttsIdx = jsList.indexOf('src/content/tts-player.js');
  assert.ok(bgmIdx >= 0, 'manifest.json must include src/content/tts-bgm.js');
  assert.ok(bgmIdx < ttsIdx, 'tts-bgm.js must load before tts-player.js');

  const bgmSrc = fs.readFileSync(path.join(ROOT, 'src/content/tts-bgm.js'), 'utf8');
  assert.match(bgmSrc, /review-chill/);
  assert.match(bgmSrc, /cinematic/);
  assert.match(bgmSrc, /ancient/);
  assert.match(bgmSrc, /createDynamicsCompressor/);
});

test('Regression: tts-player supports stop-position persistence and startFromTarget click-to-read picker', () => {
  const playerSrc = fs.readFileSync(path.join(ROOT, 'src/content/tts-player.js'), 'utf8');
  assert.match(playerSrc, /function saveChapterPosition\(/);
  assert.match(playerSrc, /function findChunkIndexForTarget\(/);
  assert.match(playerSrc, /function findSubSentenceIndexInChunk\(/);
  assert.match(playerSrc, /skipCache:\s*true/);
  assert.match(playerSrc, /startFromTarget\(/);

  const contentSrc = fs.readFileSync(path.join(ROOT, 'src/content/content.js'), 'utf8');
  assert.match(contentSrc, /function toggleTtsPickMode\(/);
  assert.match(contentSrc, /player\.startFromTarget\(/);

  const toolbarSrc = fs.readFileSync(path.join(ROOT, 'src/content/toolbar.js'), 'utf8');
  assert.match(toolbarSrc, /onTtsPickStart/);
  assert.match(toolbarSrc, /Đọc tiếp/);
});

test('v2.4.1 scoreNextChapterCandidate & formatSleepCountdown handle VI/EN/ZH/JA links and reject prev/ads', () => {
  const cur = 'https://www.qidian.com/chapter/1039398211/786421931/';
  assert.ok(
    scoreNextChapterCandidate({
      href: 'https://www.qidian.com/chapter/1039398211/786421932/',
      text: '下一章',
      id: 'j_chapterNext',
      currentUrl: cur
    }) >= 100
  );
  assert.ok(
    scoreNextChapterCandidate({
      href: 'https://truyen.vn/truyen-a/chuong-12',
      text: 'Chương sau',
      rel: 'next',
      currentUrl: 'https://truyen.vn/truyen-a/chuong-11'
    }) >= 100
  );
  assert.ok(
    scoreNextChapterCandidate({
      href: 'https://ncode.syosetu.com/n1234ab/2/',
      text: '次の話',
      currentUrl: 'https://ncode.syosetu.com/n1234ab/1/'
    }) >= 70
  );
  // Reject previous chapter, TOC, disabled, and external ad links
  assert.ok(
    scoreNextChapterCandidate({
      href: 'https://truyen.vn/truyen-a/chuong-10',
      text: 'Chương trước',
      currentUrl: 'https://truyen.vn/truyen-a/chuong-11'
    }) < 0
  );
  assert.ok(
    scoreNextChapterCandidate({
      href: 'https://ads.example.com/click',
      text: 'Next chapter',
      currentUrl: cur
    }) < 0
  );
  assert.ok(
    scoreNextChapterCandidate({
      href: 'https://truyen.vn/truyen-a/chuong-12',
      text: 'Chương sau',
      disabled: true,
      currentUrl: 'https://truyen.vn/truyen-a/chuong-11'
    }) < 0
  );
  // Tailwind CSS pseudo-variants like "disabled:opacity-50 disabled:pointer-events-none" MUST NOT reject active buttons!
  assert.ok(
    scoreNextChapterCandidate({
      href: 'https://novellunar.com/novel/abc/chapter-146',
      text: 'Next Chapter >',
      className: 'inline-flex items-center bg-blue-600 disabled:pointer-events-none disabled:opacity-50',
      currentUrl: 'https://novellunar.com/novel/abc/chapter-145'
    }) >= 75
  );

  assert.equal(formatSleepCountdown(0), '00:00');
  assert.equal(formatSleepCountdown(65000), '01:05');
  assert.equal(formatSleepCountdown(15 * 60 * 1000), '15:00');
});

test('v2.4.1 Regression: Sleep Timer fade-out, Media Session API, and Auto-Next Chapter TTS wiring', () => {
  const playerSrc = fs.readFileSync(path.join(ROOT, 'src/content/tts-player.js'), 'utf8');
  assert.match(playerSrc, /navigator\?\.mediaSession/);
  assert.match(playerSrc, /setSleepTimer\(/);
  assert.match(playerSrc, /end-of-chapter/);
  assert.match(playerSrc, /NotAllowedError/);

  const bgmSrc = fs.readFileSync(path.join(ROOT, 'src/content/tts-bgm.js'), 'utf8');
  assert.match(bgmSrc, /setFadeMultiplier\(/);

  const contentSrc = fs.readFileSync(path.join(ROOT, 'src/content/content.js'), 'utf8');
  assert.match(contentSrc, /function triggerAutoNextChapterForTts\(/);
  assert.match(contentSrc, /function triggerInfiniteScrollNextChapterForTts\(/);
  assert.match(contentSrc, /function scheduleAutoContinueTtsIfPending\(/);
  assert.match(contentSrc, /function getReadableChapterItemsForTts\(/);
  assert.match(contentSrc, /function hasPendingTtsAutoContinue\(/);
  assert.match(contentSrc, /ultraStreamingActive/);
  assert.match(contentSrc, /onTtsAutoNextToggle/);
  assert.match(contentSrc, /onTtsSleepTimerChange/);

  const swSrc = fs.readFileSync(path.join(ROOT, 'src/background/service-worker.js'), 'utf8');
  assert.match(swSrc, /if\s*\(\s*!isMangaMode\s*&&\s*settings\.ttsAutoNextChapter\s*\)\s*return;/);
  assert.match(swSrc, /case ACTIONS\.TTS_LOCK_CLAIM:/);
  assert.match(swSrc, /case ACTIONS\.TTS_LOCK_RELEASE:/);
  assert.match(swSrc, /function getLiveTtsLockOwner\(/);
  assert.match(contentSrc, /async function claimTtsLockForCurrentTab\(/);

  const toolbarSrc = fs.readFileSync(path.join(ROOT, 'src/content/toolbar.js'), 'utf8');
  assert.match(toolbarSrc, /Tự qua chương/);
  assert.match(toolbarSrc, /Hẹn giờ/);
});

test('v2.4.2 splitDialogueSegments separates narration and quoted dialogue cleanly', () => {
  const segs = splitDialogueSegments(
    'Đường Vũ Lân ngẩng đầu nói: “Em đừng sợ, anh sẽ bảo vệ em!” Cô bé khẽ gật đầu.'
  );
  assert.equal(segs.length, 3);
  assert.equal(segs[0].role, 'narration');
  assert.match(segs[0].text, /Đường Vũ Lân/);
  assert.equal(segs[1].role, 'dialogue');
  assert.equal(segs[1].text, '“Em đừng sợ, anh sẽ bảo vệ em!”');
  assert.equal(segs[2].role, 'narration');
  assert.equal(segs[2].text, 'Cô bé khẽ gật đầu.');

  const plain = splitDialogueSegments('Một đoạn dẫn chuyện thuần túy không có lời thoại.');
  assert.equal(plain.length, 1);
  assert.equal(plain[0].role, 'narration');
});

test('v2.4.2 Regression: 1-role / multi-role TTS mode and 3-layer System Health Check wiring', () => {
  const playerSrc = fs.readFileSync(path.join(ROOT, 'src/content/tts-player.js'), 'utf8');
  assert.match(playerSrc, /setRoleMode\(/);
  assert.match(playerSrc, /setDialogueVoice\(/);
  assert.match(playerSrc, /resolveEffectiveVoiceForChunk\(/);

  const toolbarSrc = fs.readFileSync(path.join(ROOT, 'src/content/toolbar.js'), 'utf8');
  assert.match(toolbarSrc, /🎙 1 vai/);
  assert.match(toolbarSrc, /🎭 Phân vai/);

  const appSrc = fs.readFileSync(path.join(ROOT, 'server/src/app.js'), 'utf8');
  assert.match(appSrc, /pathname === '\/api\/tts\/health'/);

  const optionsHtml = fs.readFileSync(path.join(ROOT, 'src/options/options.html'), 'utf8');
  assert.match(optionsHtml, /id="btnCheckSystemHealth"/);
  assert.match(optionsHtml, /id="systemHealthBody"/);
});

test('v2.4.3 Regression: IndexedDB Chapter Audio Store, MP3 Download, and Zen Reader Mode wiring', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
  const jsList = manifest.content_scripts[0].js;
  const storeIdx = jsList.indexOf('src/content/tts-audio-store.js');
  const playerIdx = jsList.indexOf('src/content/tts-player.js');
  const zenIdx = jsList.indexOf('src/content/zen-reader.js');
  const contentIdx = jsList.indexOf('src/content/content.js');
  assert.ok(storeIdx >= 0 && storeIdx < playerIdx, 'tts-audio-store.js must load before tts-player.js');
  assert.ok(zenIdx >= 0 && zenIdx < contentIdx, 'zen-reader.js must load before content.js');

  const storeSrc = fs.readFileSync(path.join(ROOT, 'src/content/tts-audio-store.js'), 'utf8');
  assert.match(storeSrc, /novellens_tts_audio_v1/);
  assert.match(storeSrc, /downloadChapterAudio/);

  const zenSrc = fs.readFileSync(path.join(ROOT, 'src/content/zen-reader.js'), 'utf8');
  assert.match(zenSrc, /theme-dark/);
  assert.match(zenSrc, /theme-sepia/);
  assert.match(zenSrc, /theme-light/);
  assert.doesNotMatch(zenSrc, /\bGeorgia\b/);
  assert.match(zenSrc, /Segoe UI/);

  const toolbarSrc = fs.readFileSync(path.join(ROOT, 'src/content/toolbar.js'), 'utf8');
  assert.match(toolbarSrc, /onToggleZenReader/);
  assert.match(toolbarSrc, /onTtsDownloadMp3/);
  assert.match(toolbarSrc, /onTtsExportVideo/);

  const swSrc = fs.readFileSync(path.join(ROOT, 'src/background/service-worker.js'), 'utf8');
  assert.match(swSrc, /async function getAuthTokenForOrigin\(/);
  assert.match(swSrc, /case ACTIONS\.FAST_VIDEO_RENDER:/);

  const vidSrc = fs.readFileSync(path.join(ROOT, 'src/content/tts-video-exporter.js'), 'utf8');
  assert.match(vidSrc, /MediaRecorder/);
  assert.match(vidSrc, /captureStream/);

  const zenSrc2 = fs.readFileSync(path.join(ROOT, 'src/content/zen-reader.js'), 'utf8');
  assert.match(zenSrc2, /⬇ \.TXT/);
});

test('Chapter Management R2 audio status & MP3 download wiring', () => {
  const r2Src = fs.readFileSync(path.join(ROOT, 'server/src/r2-storage.js'), 'utf8');
  assert.match(r2Src, /export async function listR2Objects\(/);
  assert.match(r2Src, /export function buildR2UrlIndexKey\(/);
  assert.match(r2Src, /export function extractUrlAndVoiceFromChapterKey\(/);

  const appSrc = fs.readFileSync(path.join(ROOT, 'server/src/app.js'), 'utf8');
  assert.match(appSrc, /pathname === '\/api\/audio\/chapter-status'/);
  assert.match(appSrc, /pathname === '\/api\/audio\/chapter-download'/);

  const libSrc = fs.readFileSync(path.join(ROOT, 'src/options/chapter-library-view.js'), 'utf8');
  assert.match(libSrc, /R2_AUDIO_CHAPTER_STATUS/);
  assert.match(libSrc, /R2_AUDIO_CHAPTER_DOWNLOAD/);
  assert.match(libSrc, /🔊 MP3/);

  const swSrc = fs.readFileSync(path.join(ROOT, 'src/background/service-worker.js'), 'utf8');
  assert.match(swSrc, /async function getAuthTokenForOrigin\(/);
  assert.match(swSrc, /case ACTIONS\.FAST_VIDEO_RENDER:/);

  const vidSrc = fs.readFileSync(path.join(ROOT, 'src/content/tts-video-exporter.js'), 'utf8');
  assert.match(vidSrc, /function patchWebmDuration\(/);
  assert.match(vidSrc, /function drawSpotifyFrame\(/);
  assert.doesNotMatch(vidSrc, /\bGeorgia\b/);
});
