/**
 * NovelLens AI — Hybrid Local/Cloud MySQL Bridge HTTP Server (zero framework dependencies).
 * Accepts an injected `repository` and optional `serverConfig` for clean automated testing and execution.
 */

import http from 'node:http';
import {
  createSessionToken,
  hashPassword,
  hashSessionToken,
  normalizeChapter,
  normalizeStoryType,
  normalizeWebsite,
  sanitizeStoryName,
  verifyPassword
} from './sanitize.js';
import { createAuthRateLimiter, getClientIp, isOriginAllowed } from './security.js';
import {
  DEFAULT_FEATURE_FLAGS,
  DEFAULT_ROLE_PERMISSIONS,
  hasPermission,
  isAdminRole,
  isSuperAdminRole,
  resolveEffectiveFeatures,
  resolveEffectiveStoragePlan,
  sanitizeUserForApi
} from './rbac.js';
import { handleAdminRoutes } from './admin-routes.js';
import { handleAdminStaticRequest } from './static-admin.js';
import { SUPPORTED_TTS_VOICES, isValidTtsVoice, synthesizeEdgeTts } from './tts-edge.js';
import {
  SUPPORTED_VIENEU_VOICES,
  getEdgeFallbackVoice,
  getVieNeuConfig,
  isVieNeuVoice,
  synthesizeVieNeuTts
} from './tts-vieneu.js';
import {
  buildR2AudioObjectKey,
  buildR2AudioPrefix,
  buildR2UrlIndexKey,
  checkR2Health,
  deleteR2Object,
  extractUrlAndVoiceFromChapterKey,
  getR2Config,
  getR2Object,
  listR2Objects,
  putR2Object
} from './r2-storage.js';

const MAX_BODY_BYTES = 25 * 1024 * 1024; // 25 MB to support large manga/novel chapter payloads
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const MAX_FAILED_LOGIN_ATTEMPTS = 5;
const ACCOUNT_LOCK_MINUTES = 15;

function parseOverlayField(rawOverlay) {
  if (typeof rawOverlay === 'string' && rawOverlay.trim()) {
    try {
      return JSON.parse(rawOverlay);
    } catch {
      return null;
    }
  }
  if (rawOverlay && typeof rawOverlay === 'object') {
    return rawOverlay;
  }
  return null;
}

function sendJson(res, statusCode, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    ...extraHeaders
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        reject(Object.assign(new Error('Dữ liệu gửi lên vượt quá giới hạn 25MB.'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(Object.assign(new Error('Body JSON không hợp lệ.'), { statusCode: 400 }));
      }
    });
    req.on('error', (err) => reject(err));
  });
}

function extractBearerToken(req) {
  const auth = req.headers.authorization || '';
  const match = auth.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : '';
}

async function resolveAuthenticatedUser(req, repo, serverQuotaConfig = {}) {
  const token = extractBearerToken(req);
  if (!token) return null;
  const tokenHash = hashSessionToken(token);
  const user = await repo.findUserBySessionTokenHash(tokenHash);
  if (!user) return null;
  const entitlements =
    typeof repo.resolveUserEntitlements === 'function'
      ? await repo.resolveUserEntitlements(user, serverQuotaConfig)
      : {
          role: user.role || 'user',
          permissions: [...(DEFAULT_ROLE_PERMISSIONS[user.role || 'user'] || DEFAULT_ROLE_PERMISSIONS.user)],
          features: resolveEffectiveFeatures({
            role: user.role || 'user',
            permissions: DEFAULT_ROLE_PERMISSIONS[user.role || 'user'] || DEFAULT_ROLE_PERMISSIONS.user,
            globalFlags: DEFAULT_FEATURE_FLAGS
          }),
          storagePlan: resolveEffectiveStoragePlan({
            user,
            dbMaxStories: serverQuotaConfig.dbMaxStories ?? 5,
            dbMaxChapters: serverQuotaConfig.dbMaxChapters ?? 150,
            dbRetentionDays: serverQuotaConfig.dbRetentionDays ?? 10,
            dbQuotaAdminBypass: serverQuotaConfig.dbQuotaAdminBypass !== false
          })
        };
  return { user: sanitizeUserForApi(user), tokenHash, entitlements };
}

function writeAuditSafe(repo, entry) {
  if (typeof repo.createAuditLog !== 'function') return Promise.resolve();
  return repo.createAuditLog(entry).catch(() => {});
}

export function createAppServer(repo, rawConfig = {}) {
  const config = {
    apiVersion: '2.0',
    serverMode: rawConfig.serverMode === 'cloud' ? 'cloud' : 'local',
    requireAuthForRead:
      rawConfig.requireAuthForRead !== undefined
        ? Boolean(rawConfig.requireAuthForRead)
        : rawConfig.serverMode === 'cloud',
    requireAuthForWrite: Boolean(rawConfig.requireAuthForWrite),
    serveAdminUi:
      rawConfig.serveAdminUi !== undefined
        ? Boolean(rawConfig.serveAdminUi)
        : rawConfig.serverMode !== 'cloud',
    adminWebDir: typeof rawConfig.adminWebDir === 'string' ? rawConfig.adminWebDir : '',
    trustProxy: Boolean(rawConfig.trustProxy),
    corsAllowedOrigins: Array.isArray(rawConfig.corsAllowedOrigins) ? rawConfig.corsAllowedOrigins : [],
    rateLimitAuthMax: Number(rawConfig.rateLimitAuthMax || 15),
    rateLimitAuthWindowMs: Number(rawConfig.rateLimitAuthWindowMs || 15 * 60 * 1000),
    dbMaxStories: rawConfig.dbMaxStories !== undefined ? Number(rawConfig.dbMaxStories) : 5,
    dbMaxChapters: rawConfig.dbMaxChapters !== undefined ? Number(rawConfig.dbMaxChapters) : 150,
    dbRetentionDays: rawConfig.dbRetentionDays !== undefined ? Number(rawConfig.dbRetentionDays) : 10,
    dbQuotaAdminBypass: rawConfig.dbQuotaAdminBypass !== false,
    vieneuGpuUrl: rawConfig.vieneuGpuUrl,
    vieneuInternalSecret: rawConfig.vieneuInternalSecret,
    vieneuTimeoutMs: rawConfig.vieneuTimeoutMs,
    vieneuRequireAuth: rawConfig.vieneuRequireAuth
  };

  const authRateLimiter = createAuthRateLimiter({
    maxRequests: config.rateLimitAuthMax,
    windowMs: config.rateLimitAuthWindowMs
  });

  async function requireReadAuthIfConfigured(req, res) {
    const authCtx = await resolveAuthenticatedUser(req, repo, config);
    if (!config.requireAuthForRead) return { allowed: true, authCtx };
    if (!authCtx) {
      sendJson(res, 401, {
        ok: false,
        error: 'Máy chủ yêu cầu đăng nhập tài khoản trước khi đọc dữ liệu từ Cloud DB.'
      });
      return { allowed: false, authCtx: null };
    }
    return { allowed: true, authCtx };
  }

  async function requireWriteAuthIfConfigured(req, res) {
    const authCtx = await resolveAuthenticatedUser(req, repo, config);
    if (!config.requireAuthForWrite) return { allowed: true, authCtx };
    if (!authCtx) {
      sendJson(res, 401, {
        ok: false,
        error: 'Máy chủ yêu cầu đăng nhập tài khoản trước khi lưu, sửa hoặc xóa chapter.'
      });
      return { allowed: false, authCtx: null };
    }
    return { allowed: true, authCtx };
  }

  function assertFeatureAllowed(authCtx, flagKey, res) {
    if (!authCtx?.entitlements?.features) return true;
    const entry = authCtx.entitlements.features[flagKey];
    if (entry && entry.enabled === false) {
      sendJson(res, 403, {
        ok: false,
        code: 'FEATURE_DISABLED',
        feature: flagKey,
        error: entry.reason
          ? `Chức năng "${entry.label || flagKey}" đang tạm khóa cho tài khoản của bạn: ${entry.reason}`
          : `Chức năng "${entry.label || flagKey}" hiện đang bị tắt bởi quản trị viên.`
      });
      return false;
    }
    return true;
  }

  function assertPermissionAllowed(authCtx, permCode, res) {
    if (!authCtx) return true;
    if (!hasPermission(authCtx.entitlements?.permissions, permCode)) {
      sendJson(res, 403, {
        ok: false,
        code: 'PERMISSION_DENIED',
        required_permission: permCode,
        error: 'Tài khoản của bạn không có quyền thực hiện thao tác này.'
      });
      return false;
    }
    return true;
  }

  async function requireAdminPermission(req, res, requiredPermission) {
    const authCtx = await resolveAuthenticatedUser(req, repo, config);
    if (!authCtx) {
      sendJson(res, 401, { ok: false, error: 'Chưa đăng nhập hoặc phiên đã hết hạn.' });
      return null;
    }
    if (!hasPermission(authCtx.entitlements?.permissions, requiredPermission)) {
      sendJson(res, 403, {
        ok: false,
        code: 'FORBIDDEN',
        required_permission: requiredPermission,
        error: 'Tài khoản của bạn không có quyền thực hiện thao tác quản trị này.'
      });
      return null;
    }
    return authCtx;
  }

  return http.createServer(async (req, res) => {
    // Baseline HTTP security headers on every response
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');

    const origin = req.headers.origin || '';
    const requestHost =
      (config.trustProxy && req.headers['x-forwarded-host']) || req.headers.host || '';
    const originAllowed = isOriginAllowed(origin, config.corsAllowedOrigins, {
      serverMode: config.serverMode,
      requestHost
    });

    if (origin && originAllowed) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
    } else if (!origin) {
      res.setHeader('Access-Control-Allow-Origin', '*');
    }
    res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    if (config.serverMode === 'local') {
      res.setHeader('Access-Control-Allow-Private-Network', 'true');
    }

    if (origin && !originAllowed) {
      return sendJson(res, 403, {
        ok: false,
        error: `Origin không nằm trong danh sách được phép CORS: ${origin}`
      });
    }

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    const urlObj = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const pathname = urlObj.pathname.replace(/\/+$/, '') || '/';

    if (
      pathname.startsWith('/api/auth') ||
      pathname.startsWith('/api/admin') ||
      pathname.startsWith('/api/me')
    ) {
      res.setHeader('Cache-Control', 'no-store');
    }

    try {
      // -----------------------------------------------------------------------
      // /admin/* — Web Admin Portal static SPA (strict CSP & traversal guard)
      // -----------------------------------------------------------------------
      if (
        config.serveAdminUi &&
        handleAdminStaticRequest(req, res, pathname, {
          serverMode: config.serverMode,
          adminWebDir: config.adminWebDir
        })
      ) {
        return;
      }

      // -----------------------------------------------------------------------
      // GET / PUT /api/audio/chunk — Account-scoped Cloudflare R2 audio sync
      // -----------------------------------------------------------------------
      if (pathname === '/api/audio/chunk' && (req.method === 'GET' || req.method === 'PUT')) {
        const authCtx = await resolveAuthenticatedUser(req, repo, config);
        if (!authCtx) {
          return sendJson(res, 401, { ok: false, error: 'Vui lòng đăng nhập để đồng bộ âm thanh qua R2.' });
        }

        if (req.method === 'GET') {
          const chapterKey = String(urlObj.searchParams.get('chapterKey') || '').trim();
          const chunkIndex = Number(urlObj.searchParams.get('chunkIndex'));
          if (!chapterKey || !Number.isFinite(chunkIndex) || chunkIndex < 0) {
            return sendJson(res, 400, { ok: false, error: 'Thiếu chapterKey hoặc chunkIndex.' });
          }
          const objKey = buildR2AudioObjectKey(authCtx.user.id, chapterKey, chunkIndex);
          const r2Obj = await getR2Object({ key: objKey, config });
          if (!r2Obj.ok || !r2Obj.buffer?.length) {
            return sendJson(res, 404, { ok: false, error: 'Chưa có trên R2.' });
          }
          const b64 = r2Obj.buffer.toString('base64');
          return sendJson(res, 200, {
            ok: true,
            audioDataUrl: `data:${r2Obj.contentType || 'audio/mpeg'};base64,${b64}`
          });
        }

        const body = await readJsonBody(req);
        const chapterKey = String(body.chapterKey || '').trim();
        const chunkIndex = Number(body.chunkIndex);
        const audioDataUrl = String(body.audioDataUrl || '');
        const match = audioDataUrl.match(/^data:(audio\/[a-z0-9.+-]+);base64,(.+)$/i);
        if (!chapterKey || !Number.isFinite(chunkIndex) || chunkIndex < 0 || !match) {
          return sendJson(res, 400, { ok: false, error: 'Dữ liệu audio chunk không hợp lệ.' });
        }
        const contentType = match[1];
        const buffer = Buffer.from(match[2], 'base64');
        if (buffer.length === 0 || buffer.length > 5 * 1024 * 1024) {
          return sendJson(res, 400, { ok: false, error: 'Kích thước chunk vượt quá giới hạn.' });
        }
        const objKey = buildR2AudioObjectKey(authCtx.user.id, chapterKey, chunkIndex);
        const putRes = await putR2Object({ key: objKey, buffer, contentType, config });
        if (putRes.ok && chunkIndex === 0) {
          const { sourceUrl, voice } = extractUrlAndVoiceFromChapterKey(chapterKey);
          if (sourceUrl) {
            const idxKey = buildR2UrlIndexKey(authCtx.user.id, sourceUrl);
            const idxBuf = Buffer.from(
              JSON.stringify({ sourceUrl, chapterKey, voice, updatedAt: Date.now() }),
              'utf8'
            );
            putR2Object({ key: idxKey, buffer: idxBuf, contentType: 'application/json', config }).catch(() => {});
          }
        }
        return sendJson(res, putRes.ok ? 200 : 502, { ok: Boolean(putRes.ok), key: objKey });
      }

      // Helper to resolve cached audio chunk keys for a user's chapter URL on Cloudflare R2
      const resolveChapterAudioOnR2 = async (userId, sourceUrl, explicitChapterKey = '') => {
        const cleanUrl = String(sourceUrl || '').split('#')[0].trim();
        const tryKey = async (candChapterKey, candVoice = '') => {
          if (!candChapterKey) return null;
          const prefix = buildR2AudioPrefix(userId, candChapterKey);
          const listed = await listR2Objects({ prefix, maxKeys: 300, config });
          if (!listed.ok || !listed.keys.length) return null;
          const binKeys = listed.keys
            .filter((k) => /\/\d+\.bin$/i.test(k))
            .sort((a, b) => {
              const ia = Number((a.match(/\/(\d+)\.bin$/i) || [])[1] || 0);
              const ib = Number((b.match(/\/(\d+)\.bin$/i) || [])[1] || 0);
              return ia - ib;
            });
          if (!binKeys.length) return null;
          return {
            hasAudio: true,
            chunkCount: binKeys.length,
            chapterKey: candChapterKey,
            voice: candVoice || extractUrlAndVoiceFromChapterKey(candChapterKey).voice,
            keys: binKeys
          };
        };

        if (explicitChapterKey) {
          const hit = await tryKey(explicitChapterKey);
          if (hit) return hit;
        }

        if (cleanUrl) {
          // 1. Fast lookup via per-URL R2 index written on chunk 0 upload
          const idxObj = await getR2Object({ key: buildR2UrlIndexKey(userId, cleanUrl), config }).catch(() => null);
          if (idxObj?.ok && idxObj.buffer?.length) {
            try {
              const meta = JSON.parse(idxObj.buffer.toString('utf8'));
              const hit = await tryKey(meta?.chapterKey, meta?.voice);
              if (hit) return hit;
            } catch {
              // ignore malformed index json
            }
          }
          // 2. Fallback for chapters uploaded before by-url index existed (check default voices)
          const fallbackVoices = [
            'vieneu:Ngọc Huyền',
            'vieneu:Hải Đăng',
            'vieneu:Ngọc Huyền|dlg:vieneu:Hải Đăng',
            'custom'
          ];
          for (const v of fallbackVoices) {
            const hit = await tryKey(`user_${userId}::${cleanUrl}::${v}`, v);
            if (hit) return hit;
          }
        }
        return { hasAudio: false, chunkCount: 0, chapterKey: '', voice: '', keys: [] };
      };

      // -----------------------------------------------------------------------
      // POST /api/audio/chapter-status — Fast batch check which chapters have cached R2 audio
      // -----------------------------------------------------------------------
      if (req.method === 'POST' && pathname === '/api/audio/chapter-status') {
        const authCtx = await resolveAuthenticatedUser(req, repo, config);
        if (!authCtx) {
          return sendJson(res, 401, { ok: false, error: 'Vui lòng đăng nhập.' });
        }
        if (!getR2Config(config).enabled) {
          return sendJson(res, 200, { ok: true, r2Enabled: false, statuses: {} });
        }
        const body = await readJsonBody(req);
        const urls = Array.isArray(body?.urls)
          ? [...new Set(body.urls.map((u) => String(u || '').trim()).filter(Boolean))].slice(0, 35)
          : [];
        const statuses = {};

        // 1. Single fast R2 ListObjectsV2 call for the user's by-url index (~100ms for ALL chapters!)
        const byUrlPrefix = `audio/u_${Number(authCtx.user.id) || 0}/by-url/`;
        const idxListing = await listR2Objects({ prefix: byUrlPrefix, maxKeys: 1000, config }).catch(() => ({ ok: false, keys: [] }));
        const idxKeySet = new Set(idxListing?.keys || []);

        const matchedUrls = [];
        const unmatchedUrls = [];
        for (const u of urls) {
          const expectedIdxKey = buildR2UrlIndexKey(authCtx.user.id, u);
          if (idxKeySet.has(expectedIdxKey)) {
            matchedUrls.push(u);
          } else {
            unmatchedUrls.push(u);
          }
        }

        // 2. For URLs found in by-url index, fetch their metadata + chunk count with gentle concurrency (3)
        // so Render 0.1 vCPU never starves live /api/tts/speak playback!
        let mCursor = 0;
        const mWorkers = Array.from({ length: Math.min(3, matchedUrls.length) }, async () => {
          while (mCursor < matchedUrls.length) {
            const u = matchedUrls[mCursor++];
            try {
              const info = await resolveChapterAudioOnR2(authCtx.user.id, u);
              if (info.hasAudio) {
                statuses[u] = {
                  hasAudio: true,
                  chunkCount: info.chunkCount,
                  chapterKey: info.chapterKey,
                  voice: info.voice
                };
              }
            } catch {
              // ignore
            }
          }
        });

        // 3. For legacy chapters uploaded before by-url index existed, do 1 gentle prefix check on default voice (Ngọc Huyền)
        let uCursor = 0;
        const uWorkers = Array.from({ length: Math.min(3, unmatchedUrls.length) }, async () => {
          while (uCursor < unmatchedUrls.length) {
            const u = unmatchedUrls[uCursor++];
            try {
              const cleanUrl = String(u || '').split('#')[0].trim();
              const defaultKey = `user_${authCtx.user.id}::${cleanUrl}::vieneu:Ngọc Huyền`;
              const listed = await listR2Objects({
                prefix: buildR2AudioPrefix(authCtx.user.id, defaultKey),
                maxKeys: 200,
                config
              });
              const binCount = (listed?.keys || []).filter((k) => /\/\d+\.bin$/i.test(k)).length;
              if (binCount > 0) {
                statuses[u] = {
                  hasAudio: true,
                  chunkCount: binCount,
                  chapterKey: defaultKey,
                  voice: 'vieneu:Ngọc Huyền'
                };
              }
            } catch {
              // ignore
            }
          }
        });

        await Promise.all([...mWorkers, ...uWorkers]);
        return sendJson(res, 200, { ok: true, r2Enabled: true, statuses });
      }

      // -----------------------------------------------------------------------
      // GET /api/audio/chapter-download — Stitch cached R2 audio chunks into one .mp3/.wav
      // -----------------------------------------------------------------------
      if (req.method === 'GET' && pathname === '/api/audio/chapter-download') {
        const authCtx = await resolveAuthenticatedUser(req, repo, config);
        if (!authCtx) {
          return sendJson(res, 401, { ok: false, error: 'Vui lòng đăng nhập để tải giọng đọc.' });
        }
        const sourceUrl = String(urlObj.searchParams.get('url') || '').trim();
        const explicitKey = String(urlObj.searchParams.get('chapterKey') || '').trim();
        if (!sourceUrl && !explicitKey) {
          return sendJson(res, 400, { ok: false, error: 'Thiếu url hoặc chapterKey.' });
        }
        const info = await resolveChapterAudioOnR2(authCtx.user.id, sourceUrl, explicitKey);
        if (!info.hasAudio || !info.keys.length) {
          return sendJson(res, 404, { ok: false, error: 'Chương này chưa có bản giọng đọc lưu trên Cloud R2.' });
        }
        const buffers = new Array(info.keys.length);
        let detectedContentType = 'audio/mpeg';
        let cursor = 0;
        const workers = Array.from({ length: Math.min(3, info.keys.length) }, async () => {
          while (cursor < info.keys.length) {
            const i = cursor++;
            const obj = await getR2Object({ key: info.keys[i], config });
            if (obj?.ok && obj.buffer?.length) {
              buffers[i] = obj.buffer;
              if (i === 0 && obj.contentType) detectedContentType = obj.contentType;
            }
          }
        });
        await Promise.all(workers);
        const validBuffers = buffers.filter((b) => b && b.length > 0);
        if (!validBuffers.length) {
          return sendJson(res, 502, { ok: false, error: 'Không tải được dữ liệu âm thanh từ R2.' });
        }
        const merged = Buffer.concat(validBuffers);
        const isWav = merged.length >= 12 && merged.subarray(0, 4).toString('ascii') === 'RIFF';
        const mime = isWav ? 'audio/wav' : detectedContentType || 'audio/mpeg';
        res.writeHead(200, {
          'Content-Type': mime,
          'Content-Length': String(merged.length),
          'X-Audio-Chunks': String(validBuffers.length),
          'Cache-Control': 'private, max-age=300'
        });
        res.end(merged);
        return;
      }

      // -----------------------------------------------------------------------
      // DELETE /api/audio/chapter-cache — Purge cached R2 audio chunks for a chapter
      // -----------------------------------------------------------------------
      if (req.method === 'DELETE' && pathname === '/api/audio/chapter-cache') {
        const authCtx = await resolveAuthenticatedUser(req, repo, config);
        if (!authCtx) {
          return sendJson(res, 401, { ok: false, error: 'Vui lòng đăng nhập để xóa cache giọng đọc.' });
        }
        const body = await readJsonBody(req).catch(() => ({}));
        const sourceUrl = String(body?.sourceUrl || urlObj.searchParams.get('url') || '').trim();
        const explicitKey = String(body?.chapterKey || urlObj.searchParams.get('chapterKey') || '').trim();
        if (!sourceUrl && !explicitKey) {
          return sendJson(res, 400, { ok: false, error: 'Thiếu url hoặc chapterKey.' });
        }
        const keysToDelete = new Set();
        const info = await resolveChapterAudioOnR2(authCtx.user.id, sourceUrl, explicitKey);
        if (Array.isArray(info?.keys)) {
          for (const k of info.keys) keysToDelete.add(k);
        }
        if (explicitKey) {
          const prefix = buildR2AudioPrefix(authCtx.user.id, explicitKey);
          const listed = await listR2Objects({ prefix, maxKeys: 200, config });
          if (listed?.ok && Array.isArray(listed.keys)) {
            for (const k of listed.keys) keysToDelete.add(k);
          }
        }
        if (sourceUrl) {
          const idxKey = buildR2UrlIndexKey(authCtx.user.id, sourceUrl);
          if (idxKey) keysToDelete.add(idxKey);
        }
        const allKeys = Array.from(keysToDelete);
        let cursor = 0;
        let deletedCount = 0;
        const workers = Array.from({ length: Math.min(6, Math.max(1, allKeys.length)) }, async () => {
          while (cursor < allKeys.length) {
            const k = allKeys[cursor++];
            const delRes = await deleteR2Object({ key: k, config }).catch(() => ({ ok: false }));
            if (delRes?.ok) deletedCount++;
          }
        });
        await Promise.all(workers);
        return sendJson(res, 200, { ok: true, deletedCount });
      }

      // -----------------------------------------------------------------------
      // POST /api/video/render — Fast FFmpeg Audiobook MP4 render proxy (via RTX Worker)
      // -----------------------------------------------------------------------
      if (req.method === 'POST' && pathname === '/api/video/render') {
        const authCtx = await resolveAuthenticatedUser(req, repo, config);
        if (!authCtx) {
          return sendJson(res, 401, { ok: false, error: 'Vui lòng đăng nhập để xuất video.' });
        }
        const vieneuCfg = getVieNeuConfig(config);
        if (!vieneuCfg.enabled) {
          return sendJson(res, 503, { ok: false, error: 'Worker FFmpeg chưa được cấu hình.' });
        }

        const body = await readJsonBody(req);
        const title = String(body?.title || 'NovelLens Audiobook').trim();
        const text = String(body?.text || '').trim();
        const playbackRate = Math.max(0.85, Math.min(1.8, Number(body?.playbackRate) || 1.15));
        if (!text) {
          return sendJson(res, 400, { ok: false, error: 'Thiếu nội dung chữ của chương.' });
        }

        let audioBase64 = '';
        let chunksBase64 = Array.isArray(body?.chunksBase64) ? body.chunksBase64.filter(Boolean) : null;
        const chunkTexts = Array.isArray(body?.chunkTexts) ? body.chunkTexts.map((t) => String(t || '')) : null;
        let audioMime = 'audio/mpeg';
        const rawDataUrl = String(body?.audioDataUrl || '');
        const dataMatch = rawDataUrl.match(/^data:(audio\/[a-z0-9.+-]+);base64,(.+)$/i);
        if (chunksBase64 && chunksBase64.length > 0) {
          audioMime = String(body?.audioMime || 'audio/mpeg');
        } else if (dataMatch) {
          audioMime = dataMatch[1];
          audioBase64 = dataMatch[2];
        } else {
          const sourceUrl = String(body?.sourceUrl || '').trim();
          const explicitKey = String(body?.chapterKey || '').trim();
          const info = await resolveChapterAudioOnR2(authCtx.user.id, sourceUrl, explicitKey);
          if (!info.hasAudio || !info.keys.length) {
            return sendJson(res, 404, { ok: false, error: 'Chương chưa có audio lưu trên Cloud R2.' });
          }
          const buffers = new Array(info.keys.length);
          let cursor = 0;
          const workers = Array.from({ length: Math.min(6, info.keys.length) }, async () => {
            while (cursor < info.keys.length) {
              const i = cursor++;
              const obj = await getR2Object({ key: info.keys[i], config });
              if (obj?.ok && obj.buffer?.length) {
                buffers[i] = obj.buffer;
                if (i === 0 && obj.contentType) audioMime = obj.contentType;
              }
            }
          });
          await Promise.all(workers);
          const valid = buffers.filter((b) => b && b.length > 0);
          if (!valid.length) {
            return sendJson(res, 502, { ok: false, error: 'Không tải được audio từ R2.' });
          }
          if (valid[0].length >= 12 && valid[0].subarray(0, 4).toString('ascii') === 'RIFF') {
            audioMime = 'audio/wav';
          }
          // Preserve exact per-chunk boundaries so FFmpeg can concat losslessly & anchor subtitle sync!
          chunksBase64 = valid.map((b) => b.toString('base64'));
        }

        const vCtrl = new AbortController();
        const vTimer = setTimeout(() => vCtrl.abort(), 120000);
        try {
          const headers = { 'Content-Type': 'application/json' };
          if (vieneuCfg.secret) {
            headers['X-Internal-Secret'] = vieneuCfg.secret;
          }
          const workerBaseUrl = String(vieneuCfg.baseUrl || '').replace(/\/v1\/audio\/speech$/i, '').replace(/\/+$/, '');
          let workerResp = await fetch(`${workerBaseUrl}/v1/video/render`, {
            method: 'POST',
            headers,
            body: JSON.stringify({
              title,
              text,
              audio_base64: audioBase64,
              chunks_base64: chunksBase64,
              chunk_texts: chunkTexts,
              audio_mime: audioMime,
              playback_rate: playbackRate
            }),
            signal: vCtrl.signal
          });
          // Backward-compatibility: if an older GPU worker rejects empty audio_base64 (422) when chunks_base64 is used,
          // stitch chunks into audio_base64 and retry so we ALWAYS return a fast MP4 instead of falling back to .webm!
          if (workerResp.status === 422 && chunksBase64 && chunksBase64.length > 0 && !audioBase64) {
            const stitchedB64 = Buffer.concat(chunksBase64.map((c) => Buffer.from(c, 'base64'))).toString('base64');
            workerResp = await fetch(`${workerBaseUrl}/v1/video/render`, {
              method: 'POST',
              headers,
              body: JSON.stringify({
                title,
                text,
                audio_base64: stitchedB64,
                audio_mime: audioMime,
                playback_rate: playbackRate
              }),
              signal: vCtrl.signal
            });
          }
          if (!workerResp.ok) {
            const errTxt = await workerResp.text().catch(() => '');
            return sendJson(res, workerResp.status === 404 ? 501 : 502, {
              ok: false,
              error: `FFmpeg worker HTTP ${workerResp.status}${errTxt ? `: ${errTxt.slice(0, 140)}` : ''}`
            });
          }
          const mp4Buf = Buffer.from(await workerResp.arrayBuffer());
          res.writeHead(200, {
            'Content-Type': 'video/mp4',
            'Content-Length': String(mp4Buf.length),
            'X-Video-Engine': workerResp.headers.get('x-video-engine') || 'ffmpeg-fast',
            'X-Video-Encoder': workerResp.headers.get('x-video-encoder') || 'libx264',
            'X-Video-Duration': workerResp.headers.get('x-video-duration') || '0',
            'X-Video-Render-Ms': workerResp.headers.get('x-video-render-ms') || '0'
          });
          res.end(mp4Buf);
          return;
        } catch (err) {
          return sendJson(res, 502, {
            ok: false,
            error: err?.message || 'Không kết nối được FFmpeg worker.'
          });
        } finally {
          clearTimeout(vTimer);
        }
      }

      // -----------------------------------------------------------------------
      // GET /api/r2/health — Verify Cloudflare R2 S3 connection (0-SQL)
      // -----------------------------------------------------------------------
      if (req.method === 'GET' && pathname === '/api/r2/health') {
        try {
          const r2Res = await checkR2Health(config);
          return sendJson(res, r2Res.ok || !r2Res.configured ? 200 : 502, r2Res);
        } catch (err) {
          return sendJson(res, 502, {
            ok: false,
            configured: true,
            error: err?.cause?.message || err?.cause?.code || err?.message || 'Không kết nối được Cloudflare R2.'
          });
        }
      }

      // -----------------------------------------------------------------------
      // GET /api/tts/health — Live VieNeu GPU Worker health proxy (0-SQL)
      // -----------------------------------------------------------------------
      if (req.method === 'GET' && pathname === '/api/tts/health') {
        const vieneuCfg = getVieNeuConfig(config);
        if (!vieneuCfg.enabled) {
          return sendJson(res, 200, {
            ok: false,
            configured: false,
            error: 'VIENEU_GPU_URL chưa được cấu hình.'
          });
        }
        const healthUrl = vieneuCfg.baseUrl.replace(/\/v1\/audio\/speech$/i, '') + '/health';
        const started = Date.now();
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 6000);
        try {
          const resp = await fetch(healthUrl, { signal: ctrl.signal });
          const latencyMs = Date.now() - started;
          const data = await resp.json().catch(() => null);
          return sendJson(res, resp.ok ? 200 : 502, {
            ok: Boolean(resp.ok && data?.ok),
            configured: true,
            url: healthUrl,
            httpStatus: resp.status,
            latencyMs,
            ...(data && typeof data === 'object' ? data : {})
          });
        } catch (err) {
          return sendJson(res, 502, {
            ok: false,
            configured: true,
            url: healthUrl,
            latencyMs: Date.now() - started,
            error: err?.name === 'AbortError' ? 'Timeout (6s)' : err?.message || 'Offline'
          });
        } finally {
          clearTimeout(timer);
        }
      }

      // -----------------------------------------------------------------------
      // GET /api/tts/voices & POST /api/tts/speak — Edge Neural + VieNeu GPU proxy
      // -----------------------------------------------------------------------
      if (req.method === 'GET' && pathname === '/api/tts/voices') {
        const vieneuCfg = getVieNeuConfig(config);
        const voices = vieneuCfg.enabled
          ? [...SUPPORTED_VIENEU_VOICES, ...SUPPORTED_TTS_VOICES]
          : [...SUPPORTED_TTS_VOICES];
        return sendJson(res, 200, {
          ok: true,
          voices,
          vieneuGpuEnabled: vieneuCfg.enabled,
          vieneuRequireAuth: vieneuCfg.requireAuth
        });
      }

      if (req.method === 'POST' && pathname === '/api/tts/speak') {
        const body = await readJsonBody(req);
        const text = typeof body.text === 'string' ? body.text.replace(/\s+/g, ' ').trim() : '';
        const voice = typeof body.voice === 'string' && body.voice.trim() ? body.voice.trim() : 'vi-VN-NamMinhNeural';
        const rate = body.rate !== undefined ? Number(body.rate) : 1.12;
        const pitch = body.pitch !== undefined ? Number(body.pitch) : 0;
        const allowFallback = body.allowFallback !== false;

        if (!text) {
          return sendJson(res, 400, { ok: false, error: 'Thiếu nội dung text cần đọc.' });
        }
        if (text.length > 1600) {
          return sendJson(res, 400, { ok: false, error: 'Đoạn văn vượt quá 1600 ký tự.' });
        }

        // Route VieNeu GPU voices (e.g. "vieneu:Bình") to home PC RTX GPU node with RBAC & Edge fallback
        if (isVieNeuVoice(voice)) {
          const vieneuCfg = getVieNeuConfig(config);
          if (vieneuCfg.requireAuth) {
            const authCtx = await resolveAuthenticatedUser(req, repo, config);
            if (!authCtx) {
              return sendJson(res, 401, {
                ok: false,
                code: 'AUTH_REQUIRED',
                error: 'Vui lòng đăng nhập tài khoản để sử dụng giọng đọc VieNeu GPU.'
              });
            }
          }

          if (vieneuCfg.enabled) {
            try {
              const gpuRes = await synthesizeVieNeuTts({ text, voice, rate, config: vieneuCfg });
              res.writeHead(200, {
                'Content-Type': gpuRes.contentType,
                'Content-Length': String(gpuRes.audio.length),
                'Cache-Control': 'public, max-age=900',
                'X-TTS-Engine': 'vieneu-gpu',
                'X-TTS-Cached': gpuRes.cached ? '1' : '0'
              });
              res.end(gpuRes.audio);
              return;
            } catch (gpuErr) {
              if (!allowFallback) {
                return sendJson(res, 502, {
                  ok: false,
                  code: 'VIENEU_GPU_UNAVAILABLE',
                  error: gpuErr?.message || 'Máy chủ VieNeu GPU hiện đang offline.'
                });
              }
              // Seamless fallback to Edge Neural TTS when home PC is offline/busy
              try {
                const fallbackVoice = getEdgeFallbackVoice(voice);
                const edgeRes = await synthesizeEdgeTts({ text, voice: fallbackVoice, rate, pitch });
                res.writeHead(200, {
                  'Content-Type': edgeRes.contentType,
                  'Content-Length': String(edgeRes.audio.length),
                  'Cache-Control': 'public, max-age=900',
                  'X-TTS-Engine': 'edge-fallback',
                  'X-TTS-Cached': edgeRes.cached ? '1' : '0'
                });
                res.end(edgeRes.audio);
                return;
              } catch (edgeErr) {
                return sendJson(res, 502, {
                  ok: false,
                  code: 'TTS_UPSTREAM_ERROR',
                  error: edgeErr?.message || gpuErr?.message || 'Không thể tổng hợp giọng đọc lúc này.'
                });
              }
            }
          } else if (!allowFallback) {
            return sendJson(res, 503, {
              ok: false,
              code: 'VIENEU_NOT_CONFIGURED',
              error: 'Máy chủ chưa cấu hình VIENEU_GPU_URL.'
            });
          } else {
            try {
              const fallbackVoice = getEdgeFallbackVoice(voice);
              const edgeRes = await synthesizeEdgeTts({ text, voice: fallbackVoice, rate, pitch });
              res.writeHead(200, {
                'Content-Type': edgeRes.contentType,
                'Content-Length': String(edgeRes.audio.length),
                'Cache-Control': 'public, max-age=900',
                'X-TTS-Engine': 'edge-fallback',
                'X-TTS-Cached': edgeRes.cached ? '1' : '0'
              });
              res.end(edgeRes.audio);
              return;
            } catch (edgeErr) {
              return sendJson(res, 502, {
                ok: false,
                code: 'TTS_UPSTREAM_ERROR',
                error: edgeErr?.message || 'Không thể tổng hợp giọng đọc lúc này.'
              });
            }
          }
        }

        if (!isValidTtsVoice(voice)) {
          return sendJson(res, 400, { ok: false, error: `Giọng đọc không được hỗ trợ: ${voice}` });
        }

        try {
          const result = await synthesizeEdgeTts({ text, voice, rate, pitch });
          res.writeHead(200, {
            'Content-Type': result.contentType,
            'Content-Length': String(result.audio.length),
            'Cache-Control': 'public, max-age=900',
            'X-TTS-Engine': 'edge',
            'X-TTS-Cached': result.cached ? '1' : '0'
          });
          res.end(result.audio);
          return;
        } catch (ttsErr) {
          return sendJson(res, 502, {
            ok: false,
            code: 'TTS_UPSTREAM_ERROR',
            error: ttsErr?.message || 'Không thể tổng hợp giọng đọc Edge Neural lúc này.'
          });
        }
      }

      // -----------------------------------------------------------------------
      // GET/HEAD /ping — Zero-SQL liveness check (Render & UptimeRobot RU saver)
      // -----------------------------------------------------------------------
      if ((req.method === 'GET' || req.method === 'HEAD') && pathname === '/ping') {
        if (req.method === 'HEAD') {
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end();
          return;
        }
        return sendJson(res, 200, {
          ok: true,
          pong: true,
          apiVersion: config.apiVersion,
          serverMode: config.serverMode
        });
      }

      // -----------------------------------------------------------------------
      // GET/HEAD / — Friendly Cloud landing check (Render / Browser preview)
      // -----------------------------------------------------------------------
      if ((req.method === 'GET' || req.method === 'HEAD') && pathname === '/') {
        if (req.method === 'HEAD') {
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end();
          return;
        }
        return sendJson(res, 200, {
          ok: true,
          service: 'NovelLens AI MySQL Bridge Server',
          apiVersion: config.apiVersion,
          serverMode: config.serverMode,
          ping: '/ping',
          health: '/api/health'
        });
      }

      // -----------------------------------------------------------------------
      // GET/HEAD /api/health — Lightweight on HEAD; redacts sensitive stats on anonymous Cloud GET
      // -----------------------------------------------------------------------
      if ((req.method === 'GET' || req.method === 'HEAD') && pathname === '/api/health') {
        if (req.method === 'HEAD') {
          if (typeof repo.ping === 'function') {
            await repo.ping();
          } else {
            await repo.healthCheck();
          }
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end();
          return;
        }

        const authCtx = await resolveAuthenticatedUser(req, repo, config);
        if (config.serverMode === 'cloud' && !authCtx) {
          if (typeof repo.ping === 'function') {
            await repo.ping();
          } else {
            await repo.healthCheck();
          }
          return sendJson(res, 200, {
            ok: true,
            apiVersion: config.apiVersion,
            serverMode: config.serverMode,
            authRequiredForRead: config.requireAuthForRead,
            authRequiredForWrite: config.requireAuthForWrite
          });
        }

        const info = await repo.healthCheck();
        const plan = authCtx?.entitlements?.storagePlan || {
          code: 'standard',
          maxStories: config.dbMaxStories,
          maxChapters: config.dbMaxChapters,
          retentionDays: config.dbRetentionDays,
          adminBypass: config.dbQuotaAdminBypass
        };

        let usedStories =
          info?.counts?.stories !== undefined
            ? Number(info.counts.stories)
            : typeof repo.getStorageUsage === 'function'
              ? (await repo.getStorageUsage()).usedStories
              : 0;
        let usedChapters = Number(info?.counts?.chapters || 0);

        if (authCtx?.user?.id && typeof repo.getStorageUsageForUser === 'function') {
          const perUser = await repo.getStorageUsageForUser(authCtx.user.id);
          usedStories = perUser.usedStories;
          usedChapters = perUser.usedChapters;
        }

        const isAdminViewer = Boolean(authCtx && isAdminRole(authCtx.user.role));
        return sendJson(res, 200, {
          ok: true,
          apiVersion: config.apiVersion,
          serverMode: config.serverMode,
          authRequiredForRead: config.requireAuthForRead,
          authRequiredForWrite: config.requireAuthForWrite,
          database: isAdminViewer || config.serverMode === 'local' ? info.database : 'novellens_db',
          counts:
            isAdminViewer || config.serverMode === 'local'
              ? { stories: usedStories, ...(info.counts || {}) }
              : { stories: usedStories, chapters: usedChapters },
          quota: {
            planCode: plan.code,
            maxStories: plan.maxStories,
            maxChapters: plan.maxChapters,
            retentionDays: plan.retentionDays,
            usedStories,
            usedChapters,
            adminBypass: Boolean(plan.adminBypass ?? config.dbQuotaAdminBypass),
            expiresAt: plan.expiresAt || null
          }
        });
      }

      // -----------------------------------------------------------------------
      // GET /api/chapters/lookup?story_name=...&chapter=...&website=...&story_type=...
      // -----------------------------------------------------------------------
      if (req.method === 'GET' && pathname === '/api/chapters/lookup') {
        const readGate = await requireReadAuthIfConfigured(req, res);
        if (!readGate.allowed) return;
        if (readGate.authCtx && !assertPermissionAllowed(readGate.authCtx, 'chapters.read', res)) return;
        if (readGate.authCtx && !assertFeatureAllowed(readGate.authCtx, 'db_chapter_sync', res)) return;
        const storyName = sanitizeStoryName(urlObj.searchParams.get('story_name') || '');
        const chapter = normalizeChapter(urlObj.searchParams.get('chapter') || '');
        const website = normalizeWebsite(urlObj.searchParams.get('website') || '');
        const rawType = urlObj.searchParams.get('story_type');
        const storyType = rawType ? normalizeStoryType(rawType) : null;

        if (!storyName || !chapter || !website) {
          return sendJson(res, 400, {
            ok: false,
            error: 'Thiếu tham số bắt buộc: story_name, chapter, website.'
          });
        }

        const row = await repo.lookupChapter({ storyName, chapter, website, storyType });
        if (!row) {
          return sendJson(res, 200, {
            ok: true,
            found: false,
            normalizedKey: { story_name: storyName, chapter, website, story_type: storyType }
          });
        }

        return sendJson(res, 200, {
          ok: true,
          found: true,
          chapter: {
            ...row,
            overlay_data: parseOverlayField(row.overlay_data)
          }
        });
      }

      // -----------------------------------------------------------------------
      // GET /api/stories — Grouped saved stories summary for Kho Chapter DB
      // -----------------------------------------------------------------------
      if (req.method === 'GET' && pathname === '/api/stories') {
        const readGate = await requireReadAuthIfConfigured(req, res);
        if (!readGate.allowed) return;
        if (readGate.authCtx && !assertPermissionAllowed(readGate.authCtx, 'chapters.read', res)) return;
        if (readGate.authCtx && !assertFeatureAllowed(readGate.authCtx, 'db_chapter_library_read', res)) return;

        const rawType = urlObj.searchParams.get('story_type');
        const storyType = rawType ? normalizeStoryType(rawType) : null;
        const query = sanitizeStoryName(urlObj.searchParams.get('q') || '') || (urlObj.searchParams.get('q') || '').trim();
        const limit = Math.max(1, Math.min(100, Number(urlObj.searchParams.get('limit') || 50)));
        const offset = Math.max(0, Number(urlObj.searchParams.get('offset') || 0));

        const result = await repo.listStories({ storyType, query, limit, offset });
        return sendJson(res, 200, {
          ok: true,
          total: result.total,
          count: result.stories.length,
          limit,
          offset,
          stories: result.stories
        });
      }

      // -----------------------------------------------------------------------
      // POST /api/chapters — Save or update translated chapter in MySQL
      // Enforces Per-User Storage Plan Quota (standard 5/150/10d, pro 30/1500/90d, unlimited 0/0/0)
      // while allowing Admin full bypass & unlimited updates on existing chapters.
      // -----------------------------------------------------------------------
      if (req.method === 'POST' && pathname === '/api/chapters') {
        const writeGate = await requireWriteAuthIfConfigured(req, res);
        if (!writeGate.allowed) return;
        const authCtx = writeGate.authCtx;
        if (authCtx && !assertPermissionAllowed(authCtx, 'chapters.write', res)) return;
        if (!assertFeatureAllowed(authCtx, 'db_chapter_sync', res)) return;

        const body = await readJsonBody(req);
        const storyName = sanitizeStoryName(body.story_name || body.storyName || '');
        const storyType = normalizeStoryType(body.story_type || body.storyType || '');
        const chapter = normalizeChapter(body.chapter || '');
        const website = normalizeWebsite(body.website || body.source_url || '');
        const content = typeof body.content === 'string' ? body.content.trim() : '';

        if (!storyName) {
          return sendJson(res, 400, { ok: false, error: 'Thiếu story_name hợp lệ.' });
        }
        if (!storyType) {
          return sendJson(res, 400, {
            ok: false,
            error: 'story_type phải là "manga" (truyện tranh) hoặc "novel" (truyện chữ).'
          });
        }
        if (!chapter) {
          return sendJson(res, 400, { ok: false, error: 'Thiếu thông tin chapter.' });
        }
        if (!website) {
          return sendJson(res, 400, { ok: false, error: 'Thiếu thông tin trang web (website).' });
        }
        if (!content) {
          return sendJson(res, 400, { ok: false, error: 'Thiếu nội dung chương (content).' });
        }

        const plan = authCtx?.entitlements?.storagePlan || {
          code: 'standard',
          maxStories: config.dbMaxStories,
          maxChapters: config.dbMaxChapters,
          retentionDays: config.dbRetentionDays,
          allowPinChapter: false,
          adminBypass: false
        };
        const isUnlimited =
          Boolean(plan.adminBypass) || (plan.maxStories === 0 && plan.maxChapters === 0);

        // Enforce per-user storage plan quota for brand-new chapter rows (updates to existing chapters always allowed)
        if (!isUnlimited && (plan.maxStories > 0 || plan.maxChapters > 0)) {
          const existingRow = await repo.lookupChapter({ storyName, chapter, website, storyType });
          if (!existingRow) {
            if (config.dbRetentionDays > 0 && typeof repo.pruneExpiredChapters === 'function') {
              await repo.pruneExpiredChapters(config.dbRetentionDays).catch(() => 0);
            }
            const usage =
              authCtx?.user?.id && typeof repo.getStorageUsageForUser === 'function'
                ? await repo.getStorageUsageForUser(authCtx.user.id)
                : typeof repo.getStorageUsage === 'function'
                  ? await repo.getStorageUsage()
                  : { usedStories: 0, usedChapters: 0 };

            const storyExists =
              authCtx?.user?.id && typeof repo.hasStoryNameForUser === 'function'
                ? await repo.hasStoryNameForUser(authCtx.user.id, storyName)
                : typeof repo.hasStoryName === 'function'
                  ? await repo.hasStoryName(storyName)
                  : false;

            if (plan.maxStories > 0 && !storyExists && usage.usedStories >= plan.maxStories) {
              return sendJson(res, 403, {
                ok: false,
                code: 'QUOTA_STORIES_LIMIT',
                error: `Đã đạt giới hạn tối đa ${plan.maxStories} tên truyện cho tài khoản của bạn (${usage.usedStories}/${plan.maxStories}). Hãy xóa bớt truyện cũ trong Kho Chapter DB hoặc nâng cấp gói lưu trữ.`,
                quota: {
                  planCode: plan.code,
                  maxStories: plan.maxStories,
                  maxChapters: plan.maxChapters,
                  retentionDays: plan.retentionDays,
                  usedStories: usage.usedStories,
                  usedChapters: usage.usedChapters
                }
              });
            }

            if (plan.maxChapters > 0 && usage.usedChapters >= plan.maxChapters) {
              return sendJson(res, 403, {
                ok: false,
                code: 'QUOTA_CHAPTERS_LIMIT',
                error: `Đã đạt giới hạn tối đa ${plan.maxChapters} chapter cho tài khoản của bạn (${usage.usedChapters}/${plan.maxChapters}). Hãy xóa bớt chapter cũ hoặc nâng cấp gói lưu trữ.`,
                quota: {
                  planCode: plan.code,
                  maxStories: plan.maxStories,
                  maxChapters: plan.maxChapters,
                  retentionDays: plan.retentionDays,
                  usedStories: usage.usedStories,
                  usedChapters: usage.usedChapters
                }
              });
            }
          }
        }

        const rawOverlay = body.overlay_data ?? body.overlayData ?? null;
        const overlayDataStr =
          rawOverlay === null || rawOverlay === undefined
            ? null
            : typeof rawOverlay === 'string'
              ? rawOverlay
              : JSON.stringify(rawOverlay);
        const isPinnedRequested = Boolean(body.is_pinned) && (Boolean(plan.allowPinChapter) || isAdminRole(authCtx?.user?.role));

        const saved = await repo.upsertChapter({
          storyName,
          storyType,
          chapter,
          website,
          content,
          overlayDataStr,
          sourceUrl: typeof body.source_url === 'string' ? body.source_url.slice(0, 1024) : null,
          sourceLang: typeof body.source_lang === 'string' ? body.source_lang.slice(0, 16) : 'auto',
          targetLang: typeof body.target_lang === 'string' ? body.target_lang.slice(0, 16) : 'vi',
          ownerUserId: authCtx?.user?.id || null,
          isPinned: isPinnedRequested ? 1 : 0
        });

        return sendJson(res, 200, { ok: true, saved: true, ...saved });
      }

      // -----------------------------------------------------------------------
      // GET /api/chapters — List / search / paginate saved chapters (without overlay_data)
      // -----------------------------------------------------------------------
      if (req.method === 'GET' && pathname === '/api/chapters') {
        const readGate = await requireReadAuthIfConfigured(req, res);
        if (!readGate.allowed) return;
        if (readGate.authCtx && !assertPermissionAllowed(readGate.authCtx, 'chapters.read', res)) return;
        if (readGate.authCtx && !assertFeatureAllowed(readGate.authCtx, 'db_chapter_library_read', res)) return;
        const rawType = urlObj.searchParams.get('story_type');
        const storyType = rawType ? normalizeStoryType(rawType) : null;
        const storyName = sanitizeStoryName(urlObj.searchParams.get('story_name') || '');
        const website = normalizeWebsite(urlObj.searchParams.get('website') || '');
        const sort = urlObj.searchParams.get('sort') || 'saved_desc';
        const limit = Math.max(1, Math.min(200, Number(urlObj.searchParams.get('limit') || 50)));
        const offset = Math.max(0, Number(urlObj.searchParams.get('offset') || 0));

        const [items, total] = await Promise.all([
          repo.listChapters({ storyType, storyName, website, sort, limit, offset }),
          typeof repo.countChapters === 'function'
            ? repo.countChapters({ storyType, storyName, website })
            : Promise.resolve(null)
        ]);

        return sendJson(res, 200, {
          ok: true,
          total: total !== null ? total : items.length,
          count: items.length,
          limit,
          offset,
          chapters: items
        });
      }

      // -----------------------------------------------------------------------
      // GET / PATCH / DELETE /api/chapters/:id
      // -----------------------------------------------------------------------
      const chapIdMatch = pathname.match(/^\/api\/chapters\/(\d+)$/);
      if (chapIdMatch) {
        const chapterId = Number(chapIdMatch[1]);

        if (req.method === 'GET') {
          const readGate = await requireReadAuthIfConfigured(req, res);
          if (!readGate.allowed) return;
          if (readGate.authCtx && !assertPermissionAllowed(readGate.authCtx, 'chapters.read', res)) return;
          if (readGate.authCtx && !assertFeatureAllowed(readGate.authCtx, 'db_chapter_library_read', res)) return;

          const row = await repo.getChapterById(chapterId);
          if (!row) {
            return sendJson(res, 404, { ok: false, error: 'Không tìm thấy chapter.' });
          }
          return sendJson(res, 200, {
            ok: true,
            chapter: {
              ...row,
              overlay_data: parseOverlayField(row.overlay_data)
            }
          });
        }

        if (req.method === 'PATCH') {
          const writeGate = await requireWriteAuthIfConfigured(req, res);
          if (!writeGate.allowed) return;
          const authCtx = writeGate.authCtx;
          if (!assertFeatureAllowed(authCtx, 'db_chapter_library_edit', res)) return;

          const existingRow = await repo.getChapterById(chapterId);
          if (!existingRow) {
            return sendJson(res, 404, { ok: false, error: 'Không tìm thấy chapter cần cập nhật.' });
          }
          if (authCtx) {
            const isOwner = Boolean(existingRow.owner_user_id && Number(existingRow.owner_user_id) === Number(authCtx.user.id));
            if (!isOwner && !hasPermission(authCtx.entitlements?.permissions, 'chapters.edit_any')) {
              return sendJson(res, 403, {
                ok: false,
                code: 'PERMISSION_DENIED',
                error: 'Bạn chỉ có quyền chỉnh sửa chapter do chính mình lưu.'
              });
            }
          }

          const body = await readJsonBody(req);
          const hasContent = body.content !== undefined;
          const hasOverlayData = body.overlay_data !== undefined || body.overlayData !== undefined;
          const hasSourceUrl = body.source_url !== undefined;
          const hasIsPinned = body.is_pinned !== undefined;

          if (!hasContent && !hasOverlayData && !hasSourceUrl && !hasIsPinned) {
            return sendJson(res, 400, {
              ok: false,
              error: 'Cần cung cấp ít nhất một trường để cập nhật (content, overlay_data, source_url, is_pinned).'
            });
          }

          let nextPinned;
          if (hasIsPinned) {
            const canPin = Boolean(authCtx?.entitlements?.storagePlan?.allowPinChapter) || isAdminRole(authCtx?.user?.role);
            if (authCtx && body.is_pinned && !canPin) {
              return sendJson(res, 403, {
                ok: false,
                code: 'PLAN_UPGRADE_REQUIRED',
                error: 'Chỉ gói Pro / Unlimited hoặc Admin mới có quyền ghim chapter giữ vĩnh viễn.'
              });
            }
            nextPinned = Boolean(body.is_pinned);
          }

          let content;
          if (hasContent) {
            content = typeof body.content === 'string' ? body.content.trim() : '';
            if (!content) {
              return sendJson(res, 400, { ok: false, error: 'Nội dung chapter (content) không được để trống.' });
            }
          }

          let overlayDataStr = null;
          if (hasOverlayData) {
            const rawOverlay = body.overlay_data !== undefined ? body.overlay_data : body.overlayData;
            overlayDataStr =
              rawOverlay === null
                ? null
                : typeof rawOverlay === 'string'
                  ? rawOverlay
                  : JSON.stringify(rawOverlay);
          }

          const sourceUrl = hasSourceUrl
            ? typeof body.source_url === 'string'
              ? body.source_url.trim().slice(0, 1024) || null
              : null
            : undefined;

          const updated = await repo.updateChapter(chapterId, {
            content,
            overlayDataStr,
            hasOverlayData,
            sourceUrl,
            hasSourceUrl,
            isPinned: nextPinned
          });

          if (!updated) {
            return sendJson(res, 404, { ok: false, error: 'Không tìm thấy chapter cần cập nhật.' });
          }

          return sendJson(res, 200, {
            ok: true,
            updated: true,
            chapter: {
              ...updated,
              overlay_data: parseOverlayField(updated.overlay_data)
            }
          });
        }

        if (req.method === 'DELETE') {
          const writeGate = await requireWriteAuthIfConfigured(req, res);
          if (!writeGate.allowed) return;
          const authCtx = writeGate.authCtx;
          if (!assertFeatureAllowed(authCtx, 'db_chapter_library_delete', res)) return;

          const existingRow = await repo.getChapterById(chapterId);
          if (!existingRow) {
            return sendJson(res, 404, { ok: false, deleted: false, error: 'Không tìm thấy chapter cần xóa.' });
          }
          if (authCtx) {
            const isOwner = Boolean(existingRow.owner_user_id && Number(existingRow.owner_user_id) === Number(authCtx.user.id));
            if (!isOwner && !hasPermission(authCtx.entitlements?.permissions, 'chapters.delete_any')) {
              return sendJson(res, 403, {
                ok: false,
                code: 'PERMISSION_DENIED',
                error: 'Bạn chỉ có quyền xóa chapter do chính mình lưu.'
              });
            }
          }

          const deleted = await repo.deleteChapter(chapterId);
          if (deleted && authCtx?.user) {
            await writeAuditSafe(repo, {
              actorUserId: authCtx.user.id,
              action: 'chapter.delete',
              targetType: 'chapter',
              targetId: String(chapterId),
              beforeObj: {
                story_name: existingRow.story_name,
                story_type: existingRow.story_type,
                chapter: existingRow.chapter,
                website: existingRow.website,
                owner_user_id: existingRow.owner_user_id || null
              },
              ipAddress: getClientIp(req, { trustProxy: config.trustProxy })
            });
          }
          return sendJson(res, deleted ? 200 : 404, {
            ok: deleted,
            deleted,
            ...(deleted ? {} : { error: 'Không tìm thấy chapter cần xóa.' })
          });
        }
      }

      // -----------------------------------------------------------------------
      // Auth Endpoints (`users` + `user_sessions`)
      // -----------------------------------------------------------------------
      if (req.method === 'POST' && pathname === '/api/auth/register') {
        const ip = getClientIp(req, { trustProxy: config.trustProxy });
        const limitCheck = authRateLimiter.check(`register:${ip}`);
        if (!limitCheck.allowed) {
          return sendJson(
            res,
            429,
            { ok: false, error: `Bạn thao tác quá nhanh. Vui lòng thử lại sau ${limitCheck.retryAfterSec} giây.` },
            { 'Retry-After': String(limitCheck.retryAfterSec) }
          );
        }

        const body = await readJsonBody(req);
        const username = String(body.username || '').trim().toLowerCase();
        const email = String(body.email || '').trim().toLowerCase();
        const password = String(body.password || '');
        const displayName = String(body.display_name || body.displayName || '').trim().slice(0, 120);

        if (!/^[a-z0-9_.-]{3,64}$/.test(username)) {
          return sendJson(res, 400, {
            ok: false,
            error: 'Username phải dài 3–64 ký tự (chữ thường, số, _, ., -).'
          });
        }
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
          return sendJson(res, 400, { ok: false, error: 'Email không hợp lệ.' });
        }
        if (password.length < 6 || password.length > 128) {
          return sendJson(res, 400, { ok: false, error: 'Mật khẩu phải dài 6–128 ký tự.' });
        }

        const passwordHash = hashPassword(password);
        const user = await repo.createUser({ username, email, passwordHash, displayName });
        const safeUser = sanitizeUserForApi(user);
        const entitlements =
          typeof repo.resolveUserEntitlements === 'function'
            ? await repo.resolveUserEntitlements(safeUser)
            : {
                role: safeUser.role,
                permissions: [...(DEFAULT_ROLE_PERMISSIONS[safeUser.role] || DEFAULT_ROLE_PERMISSIONS.user)],
                features: resolveEffectiveFeatures({ role: safeUser.role })
              };

        const responsePayload = {
          ok: true,
          user: safeUser,
          permissions: entitlements.permissions,
          features: entitlements.features
        };
        if (body.auto_login !== false) {
          const token = createSessionToken();
          const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
          await repo.createSession({
            userId: user.id,
            tokenHash: hashSessionToken(token),
            deviceInfo: String(req.headers['user-agent'] || '').slice(0, 255),
            expiresAt
          });
          await repo.touchUserLastLogin(user.id);
          responsePayload.token = token;
          responsePayload.expires_at = expiresAt.toISOString();
        }

        return sendJson(res, 201, responsePayload);
      }

      if (req.method === 'POST' && pathname === '/api/auth/login') {
        const ip = getClientIp(req, { trustProxy: config.trustProxy });
        const limitCheck = authRateLimiter.check(`login:${ip}`);
        if (!limitCheck.allowed) {
          return sendJson(
            res,
            429,
            { ok: false, error: `Bạn thử đăng nhập quá nhiều lần. Vui lòng thử lại sau ${limitCheck.retryAfterSec} giây.` },
            { 'Retry-After': String(limitCheck.retryAfterSec) }
          );
        }

        const body = await readJsonBody(req);
        const identifier = String(body.username || body.email || body.identifier || '').trim().toLowerCase();
        const password = String(body.password || '');

        if (!identifier || !password) {
          return sendJson(res, 400, { ok: false, error: 'Thiếu tài khoản hoặc mật khẩu.' });
        }

        const user = await repo.findUserByIdentifier(identifier);
        if (user && user.locked_until) {
          const lockUntilMs = Date.parse(user.locked_until);
          if (Number.isFinite(lockUntilMs) && lockUntilMs > Date.now()) {
            const retrySec = Math.max(1, Math.ceil((lockUntilMs - Date.now()) / 1000));
            return sendJson(
              res,
              423,
              {
                ok: false,
                code: 'ACCOUNT_LOCKED',
                error: `Tài khoản đang tạm khóa do nhập sai mật khẩu nhiều lần. Vui lòng thử lại sau ${Math.ceil(retrySec / 60)} phút.`
              },
              { 'Retry-After': String(retrySec) }
            );
          }
        }

        if (!user || !user.is_active || !verifyPassword(password, user.password_hash)) {
          if (user && user.is_active && typeof repo.recordFailedLoginAttempt === 'function') {
            const failInfo = await repo.recordFailedLoginAttempt(user.id, {
              maxAttempts: MAX_FAILED_LOGIN_ATTEMPTS,
              lockMinutes: ACCOUNT_LOCK_MINUTES
            });
            await writeAuditSafe(repo, {
              actorUserId: user.id,
              action: failInfo.lockedUntil ? 'auth.account_locked' : 'auth.login_failed',
              targetType: 'user',
              targetId: String(user.id),
              afterObj: { attempts: failInfo.attempts, locked_until: failInfo.lockedUntil },
              ipAddress: ip
            });
            if (failInfo.lockedUntil) {
              return sendJson(res, 423, {
                ok: false,
                code: 'ACCOUNT_LOCKED',
                error: `Tài khoản đã bị tạm khóa ${ACCOUNT_LOCK_MINUTES} phút sau ${MAX_FAILED_LOGIN_ATTEMPTS} lần nhập sai mật khẩu liên tiếp.`
              });
            }
          }
          return sendJson(res, 401, { ok: false, error: 'Sai tên đăng nhập/email hoặc mật khẩu.' });
        }

        const token = createSessionToken();
        const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
        await repo.createSession({
          userId: user.id,
          tokenHash: hashSessionToken(token),
          deviceInfo: String(req.headers['user-agent'] || '').slice(0, 255),
          expiresAt
        });
        await repo.touchUserLastLogin(user.id);

        const safeUser = sanitizeUserForApi(user);
        const entitlements =
          typeof repo.resolveUserEntitlements === 'function'
            ? await repo.resolveUserEntitlements(safeUser)
            : {
                role: safeUser.role,
                permissions: [...(DEFAULT_ROLE_PERMISSIONS[safeUser.role] || DEFAULT_ROLE_PERMISSIONS.user)],
                features: resolveEffectiveFeatures({ role: safeUser.role })
              };

        return sendJson(res, 200, {
          ok: true,
          token,
          expires_at: expiresAt.toISOString(),
          user: safeUser,
          permissions: entitlements.permissions,
          features: entitlements.features
        });
      }

      if (req.method === 'GET' && pathname === '/api/auth/me') {
        const authCtx = await resolveAuthenticatedUser(req, repo);
        if (!authCtx) {
          return sendJson(res, 401, { ok: false, error: 'Chưa đăng nhập hoặc phiên đã hết hạn.' });
        }
        return sendJson(res, 200, {
          ok: true,
          user: authCtx.user,
          permissions: authCtx.entitlements?.permissions || [],
          features: authCtx.entitlements?.features || {}
        });
      }

      if (req.method === 'GET' && pathname === '/api/me/entitlements') {
        const authCtx = await resolveAuthenticatedUser(req, repo, config);
        if (!authCtx) {
          return sendJson(res, 401, { ok: false, error: 'Chưa đăng nhập hoặc phiên đã hết hạn.' });
        }
        const usage =
          typeof repo.getStorageUsageForUser === 'function'
            ? await repo.getStorageUsageForUser(authCtx.user.id)
            : { usedStories: 0, usedChapters: 0 };
        const plan = authCtx.entitlements?.storagePlan || {
          code: authCtx.user.plan_code || 'standard',
          maxStories: config.dbMaxStories,
          maxChapters: config.dbMaxChapters,
          retentionDays: config.dbRetentionDays,
          allowPinChapter: false,
          adminBypass: isAdminRole(authCtx.user.role)
        };
        return sendJson(res, 200, {
          ok: true,
          role: authCtx.user.role,
          plan_code: plan.code,
          is_admin: isAdminRole(authCtx.user.role),
          is_super_admin: isSuperAdminRole(authCtx.user.role),
          permissions: authCtx.entitlements?.permissions || [],
          features: authCtx.entitlements?.features || {},
          storagePlan: {
            ...plan,
            usedStories: usage.usedStories,
            usedChapters: usage.usedChapters
          }
        });
      }

      if (req.method === 'PATCH' && pathname === '/api/auth/me') {
        const authCtx = await resolveAuthenticatedUser(req, repo);
        if (!authCtx) {
          return sendJson(res, 401, { ok: false, error: 'Chưa đăng nhập hoặc phiên đã hết hạn.' });
        }
        const body = await readJsonBody(req);
        const rawDisplayName = body.display_name !== undefined ? body.display_name : body.displayName;
        const currentPassword = String(body.current_password || body.currentPassword || '');
        const newPassword = String(body.new_password || body.newPassword || '');

        if (rawDisplayName === undefined && !newPassword) {
          return sendJson(res, 400, { ok: false, error: 'Không có thông tin nào cần cập nhật.' });
        }

        let updatedUser = authCtx.user;
        let revokedOtherSessions = 0;

        if (newPassword) {
          if (!currentPassword) {
            return sendJson(res, 400, { ok: false, error: 'Vui lòng nhập mật khẩu hiện tại để đổi mật khẩu.' });
          }
          if (newPassword.length < 6 || newPassword.length > 128) {
            return sendJson(res, 400, { ok: false, error: 'Mật khẩu mới phải dài 6–128 ký tự.' });
          }
          const fullUser = await repo.findUserById(authCtx.user.id);
          if (!fullUser || !verifyPassword(currentPassword, fullUser.password_hash)) {
            return sendJson(res, 401, { ok: false, error: 'Mật khẩu hiện tại không đúng.' });
          }
          await repo.updateUserPassword(authCtx.user.id, hashPassword(newPassword));
          if (typeof repo.deleteOtherSessionsForUser === 'function') {
            revokedOtherSessions = await repo.deleteOtherSessionsForUser(authCtx.user.id, authCtx.tokenHash);
          }
          await writeAuditSafe(repo, {
            actorUserId: authCtx.user.id,
            action: 'auth.password_changed',
            targetType: 'user',
            targetId: String(authCtx.user.id),
            afterObj: { revoked_other_sessions: revokedOtherSessions },
            ipAddress: getClientIp(req, { trustProxy: config.trustProxy })
          });
        }

        if (rawDisplayName !== undefined) {
          const cleanName = String(rawDisplayName || '').trim().slice(0, 120);
          if (!cleanName) {
            return sendJson(res, 400, { ok: false, error: 'Tên hiển thị không được để trống.' });
          }
          updatedUser = await repo.updateUserProfile(authCtx.user.id, { displayName: cleanName });
        }

        return sendJson(res, 200, {
          ok: true,
          user: sanitizeUserForApi(updatedUser),
          revoked_other_sessions: revokedOtherSessions
        });
      }

      if (req.method === 'POST' && pathname === '/api/auth/logout') {
        const authCtx = await resolveAuthenticatedUser(req, repo);
        if (!authCtx) {
          return sendJson(res, 401, { ok: false, error: 'Chưa đăng nhập hoặc phiên đã hết hạn.' });
        }
        await repo.deleteSessionByTokenHash(authCtx.tokenHash);
        return sendJson(res, 200, { ok: true, logged_out: true });
      }

      if (req.method === 'POST' && pathname === '/api/auth/logout-all') {
        const authCtx = await resolveAuthenticatedUser(req, repo);
        if (!authCtx) {
          return sendJson(res, 401, { ok: false, error: 'Chưa đăng nhập hoặc phiên đã hết hạn.' });
        }
        const revoked = await repo.deleteAllSessionsForUser(authCtx.user.id);
        return sendJson(res, 200, { ok: true, logged_out: true, revoked_sessions: revoked });
      }

      // -----------------------------------------------------------------------
      // Reading History Endpoints (`user_read_chapters` — Authenticated Only)
      // -----------------------------------------------------------------------
      if (req.method === 'POST' && pathname === '/api/read-history') {
        const authCtx = await resolveAuthenticatedUser(req, repo);
        if (!authCtx) {
          return sendJson(res, 401, { ok: false, error: 'Cần đăng nhập để lưu lịch sử đọc.' });
        }
        if (!assertFeatureAllowed(authCtx, 'reading_history_sync', res)) return;
        const body = await readJsonBody(req);
        const storyName = sanitizeStoryName(body.story_name || body.storyName || '');
        const storyType = normalizeStoryType(body.story_type || body.storyType || 'manga') || 'manga';
        const chapter = normalizeChapter(body.chapter || '');
        const website = normalizeWebsite(body.website || body.chapter_url || '');

        if (!storyName || !chapter || !website) {
          return sendJson(res, 400, {
            ok: false,
            error: 'Thiếu story_name, chapter hoặc website.'
          });
        }

        const saved = await repo.upsertReadChapter({
          userId: authCtx.user.id,
          storyName,
          storyType,
          chapter,
          website,
          chapterUrl: typeof body.chapter_url === 'string' ? body.chapter_url.slice(0, 1024) : null,
          lastPageIndex: Math.max(0, Number(body.last_page_index || 0)),
          isCompleted: body.is_completed === undefined ? 1 : body.is_completed ? 1 : 0
        });
        return sendJson(res, 200, { ok: true, saved: true, record: saved });
      }

      if (req.method === 'GET' && pathname === '/api/read-history/resume') {
        const authCtx = await resolveAuthenticatedUser(req, repo);
        if (!authCtx) {
          return sendJson(res, 401, { ok: false, error: 'Cần đăng nhập để xem danh sách đọc tiếp.' });
        }
        if (!assertFeatureAllowed(authCtx, 'reading_history_sync', res)) return;
        const rawType = urlObj.searchParams.get('story_type');
        const storyType = rawType ? normalizeStoryType(rawType) : null;
        const limit = Math.max(1, Math.min(100, Number(urlObj.searchParams.get('limit') || 20)));

        const items = await repo.listResumeReadChapters({
          userId: authCtx.user.id,
          storyType,
          limit
        });
        return sendJson(res, 200, { ok: true, count: items.length, items });
      }

      if (req.method === 'GET' && pathname === '/api/read-history') {
        const authCtx = await resolveAuthenticatedUser(req, repo);
        if (!authCtx) {
          return sendJson(res, 401, { ok: false, error: 'Cần đăng nhập để xem lịch sử đọc.' });
        }
        if (!assertFeatureAllowed(authCtx, 'reading_history_sync', res)) return;
        const rawType = urlObj.searchParams.get('story_type');
        const storyType = rawType ? normalizeStoryType(rawType) : null;
        const storyName = sanitizeStoryName(urlObj.searchParams.get('story_name') || '');
        const website = normalizeWebsite(urlObj.searchParams.get('website') || '');
        const chapter = normalizeChapter(urlObj.searchParams.get('chapter') || '');
        const limit = Math.max(1, Math.min(200, Number(urlObj.searchParams.get('limit') || 50)));
        const offset = Math.max(0, Number(urlObj.searchParams.get('offset') || 0));

        const [records, total] = await Promise.all([
          repo.listReadChapters({
            userId: authCtx.user.id,
            storyType,
            storyName,
            website,
            chapter,
            limit,
            offset
          }),
          typeof repo.countReadChapters === 'function'
            ? repo.countReadChapters({
                userId: authCtx.user.id,
                storyType,
                storyName,
                website,
                chapter
              })
            : Promise.resolve(null)
        ]);

        return sendJson(res, 200, {
          ok: true,
          total: total !== null ? total : records.length,
          count: records.length,
          limit,
          offset,
          history: records
        });
      }

      const delHistoryMatch = pathname.match(/^\/api\/read-history\/(\d+)$/);
      if (req.method === 'DELETE' && delHistoryMatch) {
        const authCtx = await resolveAuthenticatedUser(req, repo);
        if (!authCtx) {
          return sendJson(res, 401, { ok: false, error: 'Cần đăng nhập để xóa lịch sử đọc.' });
        }
        if (!assertFeatureAllowed(authCtx, 'reading_history_sync', res)) return;
        const deleted = await repo.deleteReadChapter(Number(delHistoryMatch[1]), authCtx.user.id);
        return sendJson(res, deleted ? 200 : 404, {
          ok: deleted,
          deleted,
          ...(deleted ? {} : { error: 'Không tìm thấy bản ghi lịch sử cần xóa.' })
        });
      }

      // -----------------------------------------------------------------------
      // Admin RBAC, User Governance, Storage Plans & Audit Endpoints
      // -----------------------------------------------------------------------
      const handledByAdmin = await handleAdminRoutes({
        req,
        res,
        pathname,
        urlObj,
        repo,
        config,
        sendJson,
        readJsonBody,
        requireAdminPermission,
        writeAuditSafe
      });
      if (handledByAdmin) return;

      return sendJson(res, 404, { ok: false, error: `Route không tồn tại: ${req.method} ${pathname}` });
    } catch (err) {
      if (err?.code === 'ER_DUP_ENTRY') {
        return sendJson(res, 409, { ok: false, error: 'Tên đăng nhập hoặc email đã tồn tại.' });
      }
      const status = err?.statusCode || 500;
      console.error('[NovelLens DB Server Error]', req.method, pathname, err);
      const isPublicProdError = status >= 500 && config.serverMode === 'cloud';
      return sendJson(res, status, {
        ok: false,
        error: isPublicProdError ? 'Lỗi máy chủ nội bộ.' : err?.message || 'Lỗi máy chủ MySQL cục bộ.'
      });
    }
  });
}
