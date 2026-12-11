/**
 * Zero-dependency Microsoft Edge Neural TTS client (Node.js tls + crypto).
 * Produces natural Vietnamese "review truyện / phim" voiceovers
 * (vi-VN-NamMinhNeural, vi-VN-HoaiMyNeural) with an in-memory LRU cache.
 */

import crypto from 'node:crypto';
import tls from 'node:tls';

const TRUSTED_CLIENT_TOKEN = '6A5AA1D4EAFF4E9FB37E23D68491D6F4';
const SEC_MS_GEC_VERSION = '1-143.0.3650.75';
const EDGE_HOST = 'speech.platform.bing.com';
const EDGE_WS_PATH = '/consumer/speech/synthesize/readaloud/edge/v1';
const CHROME_ORIGIN = 'chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold';
const EDGE_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0';

let clockSkewMs = 0;

export const SUPPORTED_TTS_VOICES = Object.freeze([
  { id: 'vi-VN-NamMinhNeural', label: 'Nam Minh (Review Nam — Trầm ấm)', lang: 'vi-VN', gender: 'Male' },
  { id: 'vi-VN-HoaiMyNeural', label: 'Hoài My (Review Nữ — Truyền cảm)', lang: 'vi-VN', gender: 'Female' },
  { id: 'en-US-AndrewNeural', label: 'Andrew (English Narrator)', lang: 'en-US', gender: 'Male' },
  { id: 'en-US-AvaNeural', label: 'Ava (English Narrator)', lang: 'en-US', gender: 'Female' }
]);

const VOICE_IDS = new Set(SUPPORTED_TTS_VOICES.map((v) => v.id));

// Bounded in-memory LRU audio cache (120 chunks, 15-min TTL)
const CACHE_MAX = 120;
const CACHE_TTL_MS = 15 * 60 * 1000;
const audioCache = new Map();

export function isValidTtsVoice(voiceId) {
  return VOICE_IDS.has(String(voiceId || '').trim());
}

export function escapeSsmlXml(text) {
  return String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function formatProsodyRate(rate = 1.12) {
  const num = Number(rate);
  const clamped = Number.isFinite(num) ? Math.max(0.5, Math.min(2.0, num)) : 1.0;
  const pct = Math.round((clamped - 1.0) * 100);
  return `${pct >= 0 ? '+' : ''}${pct}%`;
}

export function formatProsodyPitch(pitchHz = 0) {
  const num = Number(pitchHz);
  const clamped = Number.isFinite(num) ? Math.max(-20, Math.min(20, Math.round(num))) : 0;
  return `${clamped >= 0 ? '+' : ''}${clamped}Hz`;
}

export function buildEdgeTtsSsml({ text, voice = 'vi-VN-NamMinhNeural', rate = 1.12, pitch = 0 } = {}) {
  const safeVoice = isValidTtsVoice(voice) ? voice : 'vi-VN-NamMinhNeural';
  const safeRate = formatProsodyRate(rate);
  const safePitch = formatProsodyPitch(pitch);
  const safeText = escapeSsmlXml(String(text || '').trim());
  return (
    `<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='vi-VN'>` +
    `<voice name='${safeVoice}'>` +
    `<prosody pitch='${safePitch}' rate='${safeRate}' volume='+0%'>${safeText}</prosody>` +
    `</voice></speak>`
  );
}

/**
 * Generates Microsoft Edge TTS Sec-MS-GEC token (SHA-256 of 5-minute Windows filetime ticks + token).
 */
export function generateSecMsGec(nowMs = Date.now()) {
  const unixSec = BigInt(Math.floor(nowMs / 1000));
  const winEpochOffset = 11644473600n;
  let ticks = unixSec + winEpochOffset;
  ticks -= ticks % 300n;
  const ticks100ns = ticks * 10000000n;
  const payload = `${ticks100ns.toString()}${TRUSTED_CLIENT_TOKEN}`;
  return crypto.createHash('sha256').update(payload, 'ascii').digest('hex').toUpperCase();
}

function encodeClientTextFrame(text) {
  const payload = Buffer.from(text, 'utf8');
  const len = payload.length;
  const mask = crypto.randomBytes(4);
  let header;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x81; // FIN + text opcode
    header[1] = 0x80 | len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x81;
    header[1] = 0x80 | 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x81;
    header[1] = 0x80 | 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  const masked = Buffer.allocUnsafe(len);
  for (let i = 0; i < len; i++) {
    masked[i] = payload[i] ^ mask[i & 3];
  }
  return Buffer.concat([header, mask, masked]);
}

function encodeClientCloseFrame() {
  const mask = crypto.randomBytes(4);
  return Buffer.concat([Buffer.from([0x88, 0x80]), mask]);
}

function getCachedAudio(cacheKey) {
  const hit = audioCache.get(cacheKey);
  if (!hit) return null;
  if (hit.expiresAt <= Date.now()) {
    audioCache.delete(cacheKey);
    return null;
  }
  // Refresh LRU recency
  audioCache.delete(cacheKey);
  audioCache.set(cacheKey, hit);
  return hit.buffer;
}

function setCachedAudio(cacheKey, buffer) {
  if (audioCache.size >= CACHE_MAX) {
    const oldestKey = audioCache.keys().next().value;
    if (oldestKey !== undefined) audioCache.delete(oldestKey);
  }
  audioCache.set(cacheKey, { buffer, expiresAt: Date.now() + CACHE_TTL_MS });
}

export async function synthesizeEdgeTts({
  text,
  voice = 'vi-VN-NamMinhNeural',
  rate = 1.12,
  pitch = 0,
  timeoutMs = 15000
} = {}) {
  const cleaned = String(text || '').replace(/\s+/g, ' ').trim();
  if (!cleaned) {
    throw new Error('Nội dung cần đọc không được để trống.');
  }
  if (cleaned.length > 1600) {
    throw new Error('Đoạn văn quá dài (tối đa 1600 ký tự mỗi lượt đọc).');
  }
  if (!isValidTtsVoice(voice)) {
    throw new Error(`Giọng đọc không hợp lệ: ${voice}`);
  }

  const cacheKey = crypto
    .createHash('sha1')
    .update(`${voice}|${formatProsodyRate(rate)}|${formatProsodyPitch(pitch)}|${cleaned}`)
    .digest('hex');
  const cached = getCachedAudio(cacheKey);
  if (cached) {
    return { audio: cached, cached: true, contentType: 'audio/mpeg' };
  }

  const ssml = buildEdgeTtsSsml({ text: cleaned, voice, rate, pitch });

  const runOnce = () => {
    const requestId = crypto.randomBytes(16).toString('hex');
    const gec = generateSecMsGec(Date.now() + clockSkewMs);
    const wsKey = crypto.randomBytes(16).toString('base64');
    const muid = crypto.randomBytes(16).toString('hex').toUpperCase();
    const wsUrlPath =
      `${EDGE_WS_PATH}?TrustedClientToken=${TRUSTED_CLIENT_TOKEN}` +
      `&Sec-MS-GEC=${gec}&Sec-MS-GEC-Version=${SEC_MS_GEC_VERSION}&ConnectionId=${requestId}`;

    return new Promise((resolve, reject) => {
      let settled = false;
      let upgraded = false;
      let recvBuf = Buffer.alloc(0);
      const audioChunks = [];

      const finish = (err, result) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try {
          socket.destroy();
        } catch {
          // ignore
        }
        if (err) reject(err);
        else resolve(result);
      };

      const socket = tls.connect({
        host: EDGE_HOST,
        port: 443,
        servername: EDGE_HOST
      });

      const timer = setTimeout(() => {
        finish(new Error('Hết thời gian chờ Edge Neural TTS phản hồi.'));
      }, timeoutMs);

      socket.on('error', (err) => finish(new Error(`Lỗi kết nối Edge TTS: ${err.message}`)));
      socket.on('close', () => {
        if (!settled) {
          if (audioChunks.length > 0) {
            finish(null, Buffer.concat(audioChunks));
          } else {
            finish(new Error('Kết nối Edge TTS đóng trước khi trả về âm thanh.'));
          }
        }
      });

      socket.on('secureConnect', () => {
        const reqLines = [
          `GET ${wsUrlPath} HTTP/1.1`,
          `Host: ${EDGE_HOST}`,
          'Upgrade: websocket',
          'Connection: Upgrade',
          `Sec-WebSocket-Key: ${wsKey}`,
          'Sec-WebSocket-Version: 13',
          `Origin: ${CHROME_ORIGIN}`,
          `User-Agent: ${EDGE_UA}`,
          `Cookie: MUID=${muid};`,
          'Accept-Encoding: gzip, deflate, br',
          'Accept-Language: vi,en-US;q=0.9,en;q=0.8',
          'Pragma: no-cache',
          'Cache-Control: no-cache',
          '',
          ''
        ];
        socket.write(reqLines.join('\r\n'));
      });

      socket.on('data', (chunk) => {
        recvBuf = Buffer.concat([recvBuf, chunk]);

        if (!upgraded) {
          const headerEnd = recvBuf.indexOf('\r\n\r\n');
          if (headerEnd === -1) return;
          const headerStr = recvBuf.subarray(0, headerEnd).toString('utf8');
          if (!/^HTTP\/1\.1 101 /i.test(headerStr)) {
            const dateMatch = headerStr.match(/^Date:\s*(.+)$/im);
            if (dateMatch) {
              const serverMs = Date.parse(dateMatch[1].trim());
              if (Number.isFinite(serverMs)) {
                clockSkewMs = serverMs - Date.now();
              }
            }
            const err = new Error(`Edge TTS từ chối kết nối WebSocket (${headerStr.split('\r\n')[0]}).`);
            err.status = /^HTTP\/1\.1 403/i.test(headerStr) ? 403 : 502;
            finish(err);
            return;
          }
          upgraded = true;
          recvBuf = recvBuf.subarray(headerEnd + 4);

          const nowIso = new Date(Date.now() + clockSkewMs).toUTCString();
          const configMsg =
            `X-Timestamp:${nowIso}\r\n` +
            `Content-Type:application/json; charset=utf-8\r\n` +
            `Path:speech.config\r\n\r\n` +
            JSON.stringify({
              context: {
                synthesis: {
                  audio: {
                    metadataoptions: { sentenceBoundaryEnabled: 'false', wordBoundaryEnabled: 'false' },
                    outputFormat: 'audio-24khz-48kbitrate-mono-mp3'
                  }
                }
              }
            });
          const ssmlMsg =
            `X-RequestId:${requestId}\r\n` +
            `Content-Type:application/ssml+xml\r\n` +
            `X-Timestamp:${nowIso}\r\n` +
            `Path:ssml\r\n\r\n` +
            ssml;

          socket.write(encodeClientTextFrame(configMsg));
          socket.write(encodeClientTextFrame(ssmlMsg));
        }

        // Parse incoming RFC-6455 frames
        while (recvBuf.length >= 2) {
          const b0 = recvBuf[0];
          const b1 = recvBuf[1];
          const opcode = b0 & 0x0f;
          const masked = (b1 & 0x80) !== 0;
          let payloadLen = b1 & 0x7f;
          let offset = 2;

          if (payloadLen === 126) {
            if (recvBuf.length < 4) break;
            payloadLen = recvBuf.readUInt16BE(2);
            offset = 4;
          } else if (payloadLen === 127) {
            if (recvBuf.length < 10) break;
            payloadLen = Number(recvBuf.readBigUInt64BE(2));
            offset = 10;
          }
          if (masked) offset += 4;
          if (recvBuf.length < offset + payloadLen) break;

          const payload = recvBuf.subarray(offset, offset + payloadLen);
          recvBuf = recvBuf.subarray(offset + payloadLen);

          if (opcode === 0x08) {
            if (audioChunks.length > 0) finish(null, Buffer.concat(audioChunks));
            else finish(new Error('Edge TTS đóng kết nối không có dữ liệu âm thanh.'));
            return;
          }
          if (opcode === 0x01) {
            const msg = payload.toString('utf8');
            if (msg.includes('Path:turn.end')) {
              try {
                socket.write(encodeClientCloseFrame());
              } catch {
                // ignore
              }
              if (audioChunks.length > 0) {
                finish(null, Buffer.concat(audioChunks));
              } else {
                finish(new Error('Edge TTS không tạo được âm thanh cho đoạn văn này.'));
              }
              return;
            }
          } else if (opcode === 0x02 && payload.length > 2) {
            const headerLen = payload.readUInt16BE(0);
            if (2 + headerLen < payload.length) {
              const binHeader = payload.subarray(2, 2 + headerLen).toString('utf8');
              if (binHeader.includes('Path:audio')) {
                audioChunks.push(Buffer.from(payload.subarray(2 + headerLen)));
              }
            }
          }
        }
      });
    });
  };

  let audioBuffer;
  try {
    audioBuffer = await runOnce();
  } catch (err) {
    if (err?.status === 403) {
      audioBuffer = await runOnce();
    } else {
      throw err;
    }
  }

  setCachedAudio(cacheKey, audioBuffer);
  return { audio: audioBuffer, cached: false, contentType: 'audio/mpeg' };
}
