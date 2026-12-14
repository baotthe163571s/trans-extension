import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getEdgeFallbackVoice,
  isVieNeuVoice,
  resetVieNeuCircuitBreaker,
  synthesizeVieNeuTts
} from '../server/src/tts-vieneu.js';

test('isVieNeuVoice and getEdgeFallbackVoice map male/female voices accurately', () => {
  assert.equal(isVieNeuVoice('vieneu:Bình'), true);
  assert.equal(isVieNeuVoice('vi-VN-NamMinhNeural'), false);
  assert.equal(getEdgeFallbackVoice('vieneu:Bình'), 'vi-VN-NamMinhNeural');
  assert.equal(getEdgeFallbackVoice('vieneu:Ngọc'), 'vi-VN-HoaiMyNeural');
  assert.equal(getEdgeFallbackVoice('vieneu:Ly'), 'vi-VN-HoaiMyNeural');
});

test('synthesizeVieNeuTts sends X-Internal-Secret, caches audio, and trips circuit breaker on 503', async () => {
  resetVieNeuCircuitBreaker();
  let calls = 0;
  const fakeAudio = Buffer.alloc(256, 0xab);

  const mockFetch = async (url, opts) => {
    calls++;
    assert.equal(url, 'https://tts.example.com/v1/audio/speech');
    assert.equal(opts.headers['X-Internal-Secret'], 'secret-123');
    return {
      ok: true,
      status: 200,
      headers: new Map([['content-type', 'audio/mpeg']]),
      arrayBuffer: async () => fakeAudio
    };
  };

  const cfg = {
    enabled: true,
    baseUrl: 'https://tts.example.com',
    secret: 'secret-123',
    timeoutMs: 5000
  };

  const first = await synthesizeVieNeuTts({
    text: 'Xin chào thế giới truyện chữ.',
    voice: 'vieneu:Bình',
    rate: 1.0,
    config: cfg,
    fetchImpl: mockFetch
  });
  assert.equal(first.cached, false);
  assert.equal(first.engine, 'vieneu-gpu');
  assert.equal(calls, 1);

  // Second identical call should hit LRU cache without calling fetch
  const second = await synthesizeVieNeuTts({
    text: 'Xin chào thế giới truyện chữ.',
    voice: 'vieneu:Bình',
    rate: 1.0,
    config: cfg,
    fetchImpl: mockFetch
  });
  assert.equal(second.cached, true);
  assert.equal(calls, 1);

  // Upstream 503 should trip circuit breaker so next call fails immediately without fetch
  let failCalls = 0;
  const failingFetch = async () => {
    failCalls++;
    return { ok: false, status: 503, text: async () => 'GPU busy' };
  };
  await assert.rejects(
    () =>
      synthesizeVieNeuTts({
        text: 'Đoạn văn mới khác cache.',
        voice: 'vieneu:Ngọc',
        rate: 1.0,
        config: cfg,
        fetchImpl: failingFetch
      }),
    /503/
  );
  assert.equal(failCalls, 1);

  await assert.rejects(
    () =>
      synthesizeVieNeuTts({
        text: 'Đoạn văn thứ hai khi circuit breaker mở.',
        voice: 'vieneu:Ngọc',
        rate: 1.0,
        config: cfg,
        fetchImpl: failingFetch
      }),
    /circuit breaker/i
  );
  assert.equal(failCalls, 1);
  resetVieNeuCircuitBreaker();
});
