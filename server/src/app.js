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
  canActorManageTargetUser,
  DEFAULT_FEATURE_FLAGS,
  DEFAULT_ROLE_PERMISSIONS,
  hasPermission,
  isAdminRole,
  isSuperAdminRole,
  resolveEffectiveFeatures,
  sanitizeUserForApi
} from './rbac.js';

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

async function resolveAuthenticatedUser(req, repo) {
  const token = extractBearerToken(req);
  if (!token) return null;
  const tokenHash = hashSessionToken(token);
  const user = await repo.findUserBySessionTokenHash(tokenHash);
  if (!user) return null;
  const entitlements =
    typeof repo.resolveUserEntitlements === 'function'
      ? await repo.resolveUserEntitlements(user)
      : {
          role: user.role || 'user',
          permissions: [...(DEFAULT_ROLE_PERMISSIONS[user.role || 'user'] || DEFAULT_ROLE_PERMISSIONS.user)],
          features: resolveEffectiveFeatures({
            role: user.role || 'user',
            permissions: DEFAULT_ROLE_PERMISSIONS[user.role || 'user'] || DEFAULT_ROLE_PERMISSIONS.user,
            globalFlags: DEFAULT_FEATURE_FLAGS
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
    requireAuthForWrite: Boolean(rawConfig.requireAuthForWrite),
    trustProxy: Boolean(rawConfig.trustProxy),
    corsAllowedOrigins: Array.isArray(rawConfig.corsAllowedOrigins) ? rawConfig.corsAllowedOrigins : [],
    rateLimitAuthMax: Number(rawConfig.rateLimitAuthMax || 15),
    rateLimitAuthWindowMs: Number(rawConfig.rateLimitAuthWindowMs || 15 * 60 * 1000),
    dbMaxStories: rawConfig.dbMaxStories !== undefined ? Number(rawConfig.dbMaxStories) : 5,
    dbMaxChapters: rawConfig.dbMaxChapters !== undefined ? Number(rawConfig.dbMaxChapters) : 150,
    dbRetentionDays: rawConfig.dbRetentionDays !== undefined ? Number(rawConfig.dbRetentionDays) : 10,
    dbQuotaAdminBypass: rawConfig.dbQuotaAdminBypass !== false
  };

  const authRateLimiter = createAuthRateLimiter({
    maxRequests: config.rateLimitAuthMax,
    windowMs: config.rateLimitAuthWindowMs
  });

  async function requireWriteAuthIfConfigured(req, res) {
    const authCtx = await resolveAuthenticatedUser(req, repo);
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

  async function requireAdminPermission(req, res, requiredPermission) {
    const authCtx = await resolveAuthenticatedUser(req, repo);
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
    const originAllowed = isOriginAllowed(origin, config.corsAllowedOrigins, {
      serverMode: config.serverMode
    });

    if (origin && originAllowed) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
    } else if (!origin) {
      res.setHeader('Access-Control-Allow-Origin', '*');
    }
    res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    res.setHeader('Access-Control-Allow-Private-Network', 'true');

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
          health: '/api/health'
        });
      }

      // -----------------------------------------------------------------------
      // GET/HEAD /api/health — Backward-compatible + Phase 2 Hybrid + UptimeRobot HEAD
      // -----------------------------------------------------------------------
      if ((req.method === 'GET' || req.method === 'HEAD') && pathname === '/api/health') {
        const info = await repo.healthCheck();
        if (req.method === 'HEAD') {
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end();
          return;
        }
        const usedStories =
          info?.counts?.stories !== undefined
            ? Number(info.counts.stories)
            : typeof repo.getStorageUsage === 'function'
              ? (await repo.getStorageUsage()).usedStories
              : 0;
        const usedChapters = Number(info?.counts?.chapters || 0);
        return sendJson(res, 200, {
          ok: true,
          apiVersion: config.apiVersion,
          serverMode: config.serverMode,
          authRequiredForWrite: config.requireAuthForWrite,
          ...info,
          counts: {
            stories: usedStories,
            ...(info.counts || {})
          },
          quota: {
            maxStories: config.dbMaxStories,
            maxChapters: config.dbMaxChapters,
            retentionDays: config.dbRetentionDays,
            usedStories,
            usedChapters,
            adminBypass: config.dbQuotaAdminBypass
          }
        });
      }

      // -----------------------------------------------------------------------
      // GET /api/chapters/lookup?story_name=...&chapter=...&website=...&story_type=...
      // -----------------------------------------------------------------------
      if (req.method === 'GET' && pathname === '/api/chapters/lookup') {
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
      // Enforces Standard Tier DB Quota (max 5 stories, max 150 chapters, 10-day retention)
      // while allowing Admin full bypass & unlimited updates on existing chapters.
      // -----------------------------------------------------------------------
      if (req.method === 'POST' && pathname === '/api/chapters') {
        const writeGate = await requireWriteAuthIfConfigured(req, res);
        if (!writeGate.allowed) return;
        const authCtx = writeGate.authCtx;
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

        // Enforce DB storage quota for brand-new chapter rows (updates to existing chapter always allowed)
        const hasLimits = config.dbMaxStories > 0 || config.dbMaxChapters > 0;
        if (hasLimits && typeof repo.getStorageUsage === 'function') {
          const isAdminUnlimited = Boolean(
            (config.dbQuotaAdminBypass && isAdminRole(authCtx?.user?.role)) ||
              authCtx?.user?.plan_code === 'unlimited'
          );
          if (!isAdminUnlimited) {
            const existingRow = await repo.lookupChapter({ storyName, chapter, website, storyType });
            if (!existingRow) {
              // Opportunistically clear expired (> retentionDays) chapters before checking quota
              if (config.dbRetentionDays > 0 && typeof repo.pruneExpiredChapters === 'function') {
                await repo.pruneExpiredChapters(config.dbRetentionDays).catch(() => 0);
              }
              const usage = await repo.getStorageUsage();
              const storyExists =
                typeof repo.hasStoryName === 'function' ? await repo.hasStoryName(storyName) : false;

              if (config.dbMaxStories > 0 && !storyExists && usage.usedStories >= config.dbMaxStories) {
                return sendJson(res, 403, {
                  ok: false,
                  code: 'QUOTA_STORIES_LIMIT',
                  error: `Đã đạt giới hạn tối đa ${config.dbMaxStories} tên truyện trong DB (${usage.usedStories}/${config.dbMaxStories}). Hãy xóa bớt truyện cũ trong Kho Chapter DB hoặc nâng cấp gói Không giới hạn.`,
                  quota: {
                    maxStories: config.dbMaxStories,
                    maxChapters: config.dbMaxChapters,
                    retentionDays: config.dbRetentionDays,
                    usedStories: usage.usedStories,
                    usedChapters: usage.usedChapters
                  }
                });
              }

              if (config.dbMaxChapters > 0 && usage.usedChapters >= config.dbMaxChapters) {
                return sendJson(res, 403, {
                  ok: false,
                  code: 'QUOTA_CHAPTERS_LIMIT',
                  error: `Đã đạt giới hạn tối đa ${config.dbMaxChapters} chapter trong DB (${usage.usedChapters}/${config.dbMaxChapters}). Hãy xóa bớt chapter cũ hoặc nâng cấp gói Không giới hạn.`,
                  quota: {
                    maxStories: config.dbMaxStories,
                    maxChapters: config.dbMaxChapters,
                    retentionDays: config.dbRetentionDays,
                    usedStories: usage.usedStories,
                    usedChapters: usage.usedChapters
                  }
                });
              }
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

        const saved = await repo.upsertChapter({
          storyName,
          storyType,
          chapter,
          website,
          content,
          overlayDataStr,
          sourceUrl: typeof body.source_url === 'string' ? body.source_url.slice(0, 1024) : null,
          sourceLang: typeof body.source_lang === 'string' ? body.source_lang.slice(0, 16) : 'auto',
          targetLang: typeof body.target_lang === 'string' ? body.target_lang.slice(0, 16) : 'vi'
        });

        return sendJson(res, 200, { ok: true, saved: true, ...saved });
      }

      // -----------------------------------------------------------------------
      // GET /api/chapters — List / search / paginate saved chapters (without overlay_data)
      // -----------------------------------------------------------------------
      if (req.method === 'GET' && pathname === '/api/chapters') {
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
          if (!assertFeatureAllowed(writeGate.authCtx, 'db_chapter_library_edit', res)) return;

          const body = await readJsonBody(req);
          const hasContent = body.content !== undefined;
          const hasOverlayData = body.overlay_data !== undefined || body.overlayData !== undefined;
          const hasSourceUrl = body.source_url !== undefined;

          if (!hasContent && !hasOverlayData && !hasSourceUrl) {
            return sendJson(res, 400, {
              ok: false,
              error: 'Cần cung cấp ít nhất một trường để cập nhật (content, overlay_data, source_url).'
            });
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
            hasSourceUrl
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
          if (!assertFeatureAllowed(writeGate.authCtx, 'db_chapter_library_delete', res)) return;
          const deleted = await repo.deleteChapter(chapterId);
          if (deleted && writeGate.authCtx?.user) {
            await writeAuditSafe(repo, {
              actorUserId: writeGate.authCtx.user.id,
              action: 'chapter.delete',
              targetType: 'chapter',
              targetId: String(chapterId),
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
        const authCtx = await resolveAuthenticatedUser(req, repo);
        if (!authCtx) {
          return sendJson(res, 401, { ok: false, error: 'Chưa đăng nhập hoặc phiên đã hết hạn.' });
        }
        return sendJson(res, 200, {
          ok: true,
          role: authCtx.user.role,
          plan_code: authCtx.user.plan_code || 'standard',
          is_admin: isAdminRole(authCtx.user.role),
          is_super_admin: isSuperAdminRole(authCtx.user.role),
          permissions: authCtx.entitlements?.permissions || [],
          features: authCtx.entitlements?.features || {}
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
      // Admin RBAC, Feature Flags, User Governance & Audit Endpoints
      // Strictly gated by DB permissions (super_admin / admin)
      // -----------------------------------------------------------------------
      if (req.method === 'GET' && pathname === '/api/admin/overview') {
        const authCtx = await requireAdminPermission(req, res, 'admin.dashboard.view');
        if (!authCtx) return;
        const [health, roles, features, audit] = await Promise.all([
          repo.healthCheck(),
          typeof repo.listRolesWithPermissions === 'function' ? repo.listRolesWithPermissions() : [],
          typeof repo.listFeatureFlags === 'function' ? repo.listFeatureFlags() : [],
          typeof repo.listAuditLogs === 'function' ? repo.listAuditLogs({ limit: 10, offset: 0 }) : { total: 0, logs: [] }
        ]);
        return sendJson(res, 200, {
          ok: true,
          actor: {
            id: authCtx.user.id,
            username: authCtx.user.username,
            role: authCtx.user.role,
            permissions: authCtx.entitlements.permissions
          },
          health,
          roles,
          features,
          recent_audit_logs: audit.logs
        });
      }

      if (req.method === 'GET' && pathname === '/api/admin/roles') {
        const authCtx = await requireAdminPermission(req, res, 'admin.dashboard.view');
        if (!authCtx) return;
        const roles = typeof repo.listRolesWithPermissions === 'function' ? await repo.listRolesWithPermissions() : [];
        return sendJson(res, 200, { ok: true, roles });
      }

      if (req.method === 'GET' && pathname === '/api/admin/features') {
        const authCtx = await requireAdminPermission(req, res, 'admin.features.manage');
        if (!authCtx) return;
        const [flags, roleFlags] = await Promise.all([
          typeof repo.listFeatureFlags === 'function' ? repo.listFeatureFlags() : [],
          typeof repo.listRoleFeatureFlags === 'function' ? repo.listRoleFeatureFlags() : []
        ]);
        return sendJson(res, 200, { ok: true, features: flags, role_overrides: roleFlags });
      }

      const featureKeyMatch = pathname.match(/^\/api\/admin\/features\/([a-z0-9_.-]+)$/i);
      if (req.method === 'PATCH' && featureKeyMatch) {
        const authCtx = await requireAdminPermission(req, res, 'admin.features.manage');
        if (!authCtx) return;
        const flagKey = featureKeyMatch[1];
        const body = await readJsonBody(req);
        const ip = getClientIp(req, { trustProxy: config.trustProxy });

        if (body.role_code) {
          const roleCode = String(body.role_code).trim().toLowerCase();
          if (body.enabled === undefined) {
            return sendJson(res, 400, { ok: false, error: 'Thiếu trường enabled (true/false).' });
          }
          await repo.setRoleFeatureFlag(roleCode, flagKey, Boolean(body.enabled));
          await writeAuditSafe(repo, {
            actorUserId: authCtx.user.id,
            action: 'admin.feature.role_toggle',
            targetType: 'feature_flag',
            targetId: `${roleCode}:${flagKey}`,
            afterObj: { role_code: roleCode, flag_key: flagKey, enabled: Boolean(body.enabled) },
            ipAddress: ip
          });
          return sendJson(res, 200, { ok: true, updated: true, role_code: roleCode, flag_key: flagKey, enabled: Boolean(body.enabled) });
        }

        if (body.default_enabled === undefined && body.enabled === undefined) {
          return sendJson(res, 400, { ok: false, error: 'Thiếu trường default_enabled hoặc enabled.' });
        }
        const nextVal = Boolean(body.default_enabled !== undefined ? body.default_enabled : body.enabled);
        const updated = await repo.updateFeatureFlagDefault(flagKey, nextVal);
        if (!updated) {
          return sendJson(res, 404, { ok: false, error: `Không tìm thấy chức năng: ${flagKey}` });
        }
        await writeAuditSafe(repo, {
          actorUserId: authCtx.user.id,
          action: 'admin.feature.global_toggle',
          targetType: 'feature_flag',
          targetId: flagKey,
          afterObj: { default_enabled: nextVal },
          ipAddress: ip
        });
        return sendJson(res, 200, { ok: true, updated: true, flag_key: flagKey, default_enabled: nextVal });
      }

      if (req.method === 'GET' && pathname === '/api/admin/users') {
        const authCtx = await requireAdminPermission(req, res, 'admin.users.manage');
        if (!authCtx) return;
        const q = String(urlObj.searchParams.get('q') || '').trim();
        const role = String(urlObj.searchParams.get('role') || '').trim().toLowerCase();
        const isActive = urlObj.searchParams.get('is_active');
        const limit = Math.max(1, Math.min(200, Number(urlObj.searchParams.get('limit') || 50)));
        const offset = Math.max(0, Number(urlObj.searchParams.get('offset') || 0));

        const result = await repo.listUsersForAdmin({ q, role, isActive, limit, offset });
        return sendJson(res, 200, { ok: true, total: result.total, count: result.users.length, users: result.users });
      }

      const adminUserMatch = pathname.match(/^\/api\/admin\/users\/(\d+)$/);
      if (req.method === 'PATCH' && adminUserMatch) {
        const authCtx = await requireAdminPermission(req, res, 'admin.users.manage');
        if (!authCtx) return;
        const targetId = Number(adminUserMatch[1]);
        const targetUser = await repo.findUserById(targetId);
        if (!targetUser) {
          return sendJson(res, 404, { ok: false, error: 'Không tìm thấy tài khoản.' });
        }

        const body = await readJsonBody(req);
        const nextRole = body.role !== undefined ? String(body.role).trim().toLowerCase() : undefined;
        const nextActive = body.is_active !== undefined ? (body.is_active ? 1 : 0) : undefined;
        const nextPlan = body.plan_code !== undefined ? String(body.plan_code).trim().toLowerCase() : undefined;
        const unlock = Boolean(body.unlock);

        // Strict Super Admin hierarchy protection
        if (
          !canActorManageTargetUser({
            actorRole: authCtx.user.role,
            targetCurrentRole: targetUser.role,
            targetNextRole: nextRole || null
          })
        ) {
          return sendJson(res, 403, {
            ok: false,
            code: 'SUPER_ADMIN_PROTECTED',
            error: 'Chỉ Super Admin mới được thay đổi quyền hoặc trạng thái của tài khoản Admin / Super Admin.'
          });
        }

        // Prevent demoting or deactivating the last active Super Admin
        const wouldRemoveSuperAdmin =
          isSuperAdminRole(targetUser.role) &&
          ((nextRole !== undefined && nextRole !== 'super_admin') || nextActive === 0);
        if (wouldRemoveSuperAdmin && typeof repo.countActiveSuperAdmins === 'function') {
          const activeSupers = await repo.countActiveSuperAdmins();
          if (activeSupers <= 1) {
            return sendJson(res, 409, {
              ok: false,
              code: 'LAST_SUPER_ADMIN_PROTECTED',
              error: 'Không thể hạ quyền hoặc khóa tài khoản Super Admin hoạt động cuối cùng của hệ thống.'
            });
          }
        }

        const updated = await repo.adminUpdateUser(targetId, {
          role: nextRole,
          isActive: nextActive,
          planCode: nextPlan,
          unlock
        });

        let revokedSessions = 0;
        if (nextActive === 0 && typeof repo.deleteAllSessionsForUser === 'function') {
          revokedSessions = await repo.deleteAllSessionsForUser(targetId);
        }

        await writeAuditSafe(repo, {
          actorUserId: authCtx.user.id,
          action: 'admin.user.update',
          targetType: 'user',
          targetId: String(targetId),
          beforeObj: { role: targetUser.role, is_active: targetUser.is_active, plan_code: targetUser.plan_code },
          afterObj: { role: updated.role, is_active: updated.is_active, plan_code: updated.plan_code, unlock, revoked_sessions: revokedSessions },
          ipAddress: getClientIp(req, { trustProxy: config.trustProxy })
        });

        return sendJson(res, 200, { ok: true, user: updated, revoked_sessions: revokedSessions });
      }

      const adminUserFeatureMatch = pathname.match(/^\/api\/admin\/users\/(\d+)\/features\/([a-z0-9_.-]+)$/i);
      if ((req.method === 'PUT' || req.method === 'DELETE') && adminUserFeatureMatch) {
        const authCtx = await requireAdminPermission(req, res, 'admin.features.manage');
        if (!authCtx) return;
        const targetId = Number(adminUserFeatureMatch[1]);
        const flagKey = adminUserFeatureMatch[2];
        const targetUser = await repo.findUserById(targetId);
        if (!targetUser) {
          return sendJson(res, 404, { ok: false, error: 'Không tìm thấy tài khoản.' });
        }
        if (
          !canActorManageTargetUser({
            actorRole: authCtx.user.role,
            targetCurrentRole: targetUser.role
          })
        ) {
          return sendJson(res, 403, {
            ok: false,
            code: 'SUPER_ADMIN_PROTECTED',
            error: 'Không có quyền ghi đè chức năng của tài khoản quản trị cấp cao hơn hoặc ngang cấp.'
          });
        }

        const ip = getClientIp(req, { trustProxy: config.trustProxy });
        if (req.method === 'DELETE') {
          const cleared = await repo.clearUserFeatureOverride(targetId, flagKey);
          await writeAuditSafe(repo, {
            actorUserId: authCtx.user.id,
            action: 'admin.user_feature.clear',
            targetType: 'user_feature',
            targetId: `${targetId}:${flagKey}`,
            ipAddress: ip
          });
          return sendJson(res, 200, { ok: true, cleared });
        }

        const body = await readJsonBody(req);
        if (body.enabled === undefined) {
          return sendJson(res, 400, { ok: false, error: 'Thiếu trường enabled (true/false).' });
        }
        await repo.setUserFeatureOverride({
          userId: targetId,
          flagKey,
          enabled: Boolean(body.enabled),
          reason: typeof body.reason === 'string' ? body.reason.trim().slice(0, 255) : null,
          expiresAt: body.expires_at ? new Date(body.expires_at) : null,
          updatedBy: authCtx.user.id
        });
        await writeAuditSafe(repo, {
          actorUserId: authCtx.user.id,
          action: 'admin.user_feature.set',
          targetType: 'user_feature',
          targetId: `${targetId}:${flagKey}`,
          afterObj: { enabled: Boolean(body.enabled), reason: body.reason || null },
          ipAddress: ip
        });
        return sendJson(res, 200, { ok: true, saved: true, user_id: targetId, flag_key: flagKey, enabled: Boolean(body.enabled) });
      }

      if (req.method === 'GET' && pathname === '/api/admin/audit-logs') {
        const authCtx = await requireAdminPermission(req, res, 'admin.audit.view');
        if (!authCtx) return;
        const action = String(urlObj.searchParams.get('action') || '').trim();
        const targetType = String(urlObj.searchParams.get('target_type') || '').trim();
        const limit = Math.max(1, Math.min(200, Number(urlObj.searchParams.get('limit') || 50)));
        const offset = Math.max(0, Number(urlObj.searchParams.get('offset') || 0));

        const result = await repo.listAuditLogs({ action, targetType, limit, offset });
        return sendJson(res, 200, { ok: true, total: result.total, count: result.logs.length, logs: result.logs });
      }

      return sendJson(res, 404, { ok: false, error: `Route không tồn tại: ${req.method} ${pathname}` });
    } catch (err) {
      if (err?.code === 'ER_DUP_ENTRY') {
        return sendJson(res, 409, { ok: false, error: 'Tên đăng nhập hoặc email đã tồn tại.' });
      }
      const status = err?.statusCode || 500;
      console.error('[NovelLens DB Server Error]', req.method, pathname, err);
      return sendJson(res, status, {
        ok: false,
        error: err?.message || 'Lỗi máy chủ MySQL cục bộ.'
      });
    }
  });
}
