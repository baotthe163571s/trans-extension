/**
 * NovelLens AI — VieNeu-TTS Remote GPU Worker Client (PC RTX 3050 via Cloudflare Tunnel).
 * Zero external dependencies (uses Node 18+ built-in fetch + crypto).
 * Includes:
 * - Bounded in-memory LRU audio cache (120 chunks, 15-min TTL)
 * - Short 30s circuit-breaker when the home PC GPU node is offline/busy
 *   so Render Backend can fall back to Edge TTS instantaneously.
 */

import crypto from 'node:crypto';

export const SUPPORTED_VIENEU_VOICES = Object.freeze([
  {
    id: 'vieneu:Bình',
    label: 'VieNeu GPU: Bình (Nam miền Bắc — Tự nhiên)',
    lang: 'vi-VN',
    gender: 'Male',
    engine: 'vieneu-gpu',
    fallbackVoice: 'vi-VN-NamMinhNeural'
  },
  {
    id: 'vieneu:Tuyên',
    label: 'VieNeu GPU: Tuyên (Nam — Trầm ấm)',
    lang: 'vi-VN',
    gender: 'Male',
    engine: 'vieneu-gpu',
    fallbackVoice: 'vi-VN-NamMinhNeural'
  },
  {
    id: 'vieneu:Ngọc',
    label: 'VieNeu GPU: Ngọc (Nữ miền Bắc — Dịu dàng)',
    lang: 'vi-VN',
    gender: 'Female',
    engine: 'vieneu-gpu',
    fallbackVoice: 'vi-VN-HoaiMyNeural'
  },
  {
    id: 'vieneu:Ly',
    label: 'VieNeu GPU: Ly (Nữ miền Nam — Truyền cảm)',
    lang: 'vi-VN',
    gender: 'Female',
    engine: 'vieneu-gpu',
    fallbackVoice: 'vi-VN-HoaiMyNeural'
  }
]);

const VIENEU_VOICE_MAP = new Map(SUPPORTED_VIENEU_VOICES.map((v) => [v.id, v]));

// Bounded in-memory LRU cache (120 chunks, 15-min TTL)
const CACHE_MAX = 120;
const CACHE_TTL_MS = 15 * 60 * 1000;
const audioCache = new Map();

// Circuit-breaker state when PC GPU node is offline
const CIRCUIT_OPEN_MS = 30 * 1000;
let circuitOpenUntil = 0;

export function resetVieNeuCircuitBreaker() {
  circuitOpenUntil = 0;
}

export function isVieNeuVoice(voiceId) {
  const s = String(voiceId || '').trim();
  return s.toLowerCase().startsWith('vieneu:');
}

export function getEdgeFallbackVoice(voiceId) {
  const meta = VIENEU_VOICE_MAP.get(String(voiceId || '').trim());
  if (meta?.fallbackVoice) return meta.fallbackVoice;
  const lower = String(voiceId || '').toLowerCase();
  if (lower.includes('ngọc') || lower.includes('ngoc') || lower.includes('ly') || lower.includes('lan') || lower.includes('nữ')) {
    return 'vi-VN-HoaiMyNeural';
  }
  return 'vi-VN-NamMinhNeural';
}

export function getVieNeuConfig(serverConfig = {}) {
  const rawUrl = String(serverConfig.vieneuGpuUrl ?? process.env.VIENEU_GPU_URL ?? '').trim().replace(/\/+$/, '');
  const secret = String(serverConfig.vieneuInternalSecret ?? process.env.VIENEU_INTERNAL_SECRET ?? '').trim();
  const timeoutRaw = Number(serverConfig.vieneuTimeoutMs ?? process.env.VIENEU_TIMEOUT_MS ?? 18000);
  const timeoutMs = Number.isFinite(timeoutRaw) && timeoutRaw >= 2000 ? Math.min(60000, timeoutRaw) : 18000;
  const requireAuthEnv = serverConfig.vieneuRequireAuth ?? process.env.VIENEU_REQUIRE_AUTH;
  const requireAuth =
    requireAuthEnv !== undefined
      ? String(requireAuthEnv).toLowerCase() === 'true' || requireAuthEnv === true
      : String(serverConfig.serverMode || process.env.SERVER_MODE || 'local').toLowerCase() === 'cloud';

  return {
    enabled: /^https?:\/\/.+/i.test(rawUrl),
    baseUrl: rawUrl,
    secret,
    timeoutMs,
    requireAuth
  };
}

function buildCacheKey(text, voice, speed) {
  return crypto.createHash('sha256').update(`${voice}|${speed.toFixed(2)}|${text}`).digest('hex');
}

export async function synthesizeVieNeuTts({
  text,
  voice = 'vieneu:Bình',
  rate = 1.0,
  config = {},
  fetchImpl = globalThis.fetch
} = {}) {
  const cfg = config.baseUrl !== undefined ? config : getVieNeuConfig(config);
  if (!cfg.enabled || !cfg.baseUrl) {
    throw new Error('VieNeu GPU node chưa được cấu hình (VIENEU_GPU_URL).');
  }

  const cleanText = String(text || '').replace(/\s+/g, ' ').trim();
  if (!cleanText) {
    throw new Error('Thiếu nội dung text cần đọc.');
  }
  const cleanVoice = String(voice || 'vieneu:Bình').trim().replace(/^vieneu:/i, '') || 'Bình';
  const speed = Number.isFinite(Number(rate)) ? Math.max(0.5, Math.min(2.0, Number(rate))) : 1.0;

  // 1. Check in-memory LRU cache first (works even if PC is offline)
  const key = buildCacheKey(cleanText, cleanVoice, speed);
  const cached = audioCache.get(key);
  if (cached && Date.now() - cached.ts < CACHE_TTL_MS) {
    audioCache.delete(key);
    audioCache.set(key, cached);
    return {
      audio: cached.audio,
      contentType: cached.contentType,
      cached: true,
      engine: 'vieneu-gpu'
    };
  }

  // 2. Circuit-breaker: avoid hanging 18s per paragraph when PC is turned off
  if (Date.now() < circuitOpenUntil) {
    throw new Error('VieNeu GPU node tạm thời offline (circuit breaker active).');
  }

  const endpoint = cfg.baseUrl.endsWith('/v1/audio/speech')
    ? cfg.baseUrl
    : `${cfg.baseUrl}/v1/audio/speech`;

  const headers = { 'Content-Type': 'application/json' };
  if (cfg.secret) {
    headers['X-Internal-Secret'] = cfg.secret;
    headers.Authorization = `Bearer ${cfg.secret}`;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), cfg.timeoutMs);

  try {
    const resp = await fetchImpl(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: 'vieneu-tts',
        input: cleanText.slice(0, 1600),
        voice: cleanVoice,
        response_format: 'mp3',
        speed
      }),
      signal: controller.signal
    });

    if (!resp.ok) {
      if (resp.status >= 500 || resp.status === 502 || resp.status === 503 || resp.status === 504) {
        circuitOpenUntil = Date.now() + CIRCUIT_OPEN_MS;
      }
      const errBody = await resp.text().catch(() => '');
      throw new Error(`VieNeu GPU HTTP ${resp.status}${errBody ? `: ${errBody.slice(0, 120)}` : ''}`);
    }

    const buf = Buffer.from(await resp.arrayBuffer());
    if (buf.length < 128) {
      throw new Error('VieNeu GPU trả về dữ liệu âm thanh rỗng.');
    }

    const rawCt = (resp.headers.get('content-type') || 'audio/mpeg').split(';')[0].trim();
    const contentType = rawCt.startsWith('audio/') ? rawCt : 'audio/mpeg';

    // Store in bounded LRU cache
    audioCache.set(key, { audio: buf, contentType, ts: Date.now() });
    if (audioCache.size > CACHE_MAX) {
      const oldestKey = audioCache.keys().next().value;
      if (oldestKey) audioCache.delete(oldestKey);
    }

    return {
      audio: buf,
      contentType,
      cached: false,
      engine: 'vieneu-gpu'
    };
  } catch (err) {
    // Trip circuit breaker on network/timeout failures
    if (err?.name === 'AbortError' || /fetch failed|ECONNREFUSED|ENOTFOUND|ETIMEDOUT/i.test(String(err?.message || ''))) {
      circuitOpenUntil = Date.now() + CIRCUIT_OPEN_MS;
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}
