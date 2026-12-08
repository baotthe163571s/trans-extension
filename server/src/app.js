/**
 * NovelLens AI — Local MySQL Bridge HTTP Server (zero framework dependencies).
 * Accepts an injected `repository` for clean automated testing and local execution.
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

const MAX_BODY_BYTES = 25 * 1024 * 1024; // 25 MB to support large manga/novel chapter payloads

function setCorsHeaders(req, res) {
  const origin = req.headers.origin || '*';
  res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('Access-Control-Allow-Private-Network', 'true');
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body)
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

async function resolveAuthenticatedUser(req, repo) {
  const auth = req.headers.authorization || '';
  const match = auth.match(/^Bearer\s+(.+)$/i);
  if (!match) return null;
  const tokenHash = hashSessionToken(match[1].trim());
  return repo.findUserBySessionTokenHash(tokenHash);
}

export function createAppServer(repo) {
  return http.createServer(async (req, res) => {
    setCorsHeaders(req, res);

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    const urlObj = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const pathname = urlObj.pathname.replace(/\/+$/, '') || '/';

    try {
      // -----------------------------------------------------------------------
      // GET /api/health
      // -----------------------------------------------------------------------
      if (req.method === 'GET' && pathname === '/api/health') {
        const info = await repo.healthCheck();
        return sendJson(res, 200, { ok: true, ...info });
      }

      // -----------------------------------------------------------------------
      // GET /api/chapters/lookup?story_name=...&chapter=...&website=...&story_type=...
      // Exact lookup by (sanitized story_name + chapter + website [+ story_type])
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

        let parsedOverlay = null;
        if (typeof row.overlay_data === 'string' && row.overlay_data.trim()) {
          try {
            parsedOverlay = JSON.parse(row.overlay_data);
          } catch {
            parsedOverlay = null;
          }
        } else if (row.overlay_data && typeof row.overlay_data === 'object') {
          parsedOverlay = row.overlay_data;
        }

        return sendJson(res, 200, {
          ok: true,
          found: true,
          chapter: {
            ...row,
            overlay_data: parsedOverlay
          }
        });
      }

      // -----------------------------------------------------------------------
      // POST /api/chapters — Save or update translated chapter in MySQL
      // -----------------------------------------------------------------------
      if (req.method === 'POST' && pathname === '/api/chapters') {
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
      // GET /api/chapters — List / search saved chapters
      // -----------------------------------------------------------------------
      if (req.method === 'GET' && pathname === '/api/chapters') {
        const rawType = urlObj.searchParams.get('story_type');
        const storyType = rawType ? normalizeStoryType(rawType) : null;
        const storyName = sanitizeStoryName(urlObj.searchParams.get('story_name') || '');
        const website = normalizeWebsite(urlObj.searchParams.get('website') || '');
        const limit = Number(urlObj.searchParams.get('limit') || 50);
        const offset = Number(urlObj.searchParams.get('offset') || 0);

        const items = await repo.listChapters({ storyType, storyName, website, limit, offset });
        return sendJson(res, 200, { ok: true, count: items.length, chapters: items });
      }

      // -----------------------------------------------------------------------
      // DELETE /api/chapters/:id
      // -----------------------------------------------------------------------
      const delMatch = pathname.match(/^\/api\/chapters\/(\d+)$/);
      if (req.method === 'DELETE' && delMatch) {
        const deleted = await repo.deleteChapter(Number(delMatch[1]));
        return sendJson(res, deleted ? 200 : 404, {
          ok: deleted,
          deleted,
          ...(deleted ? {} : { error: 'Không tìm thấy chapter cần xóa.' })
        });
      }

      // -----------------------------------------------------------------------
      // Future Auth Endpoints (backed by `users` + `user_sessions`)
      // -----------------------------------------------------------------------
      if (req.method === 'POST' && pathname === '/api/auth/register') {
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
        if (password.length < 6) {
          return sendJson(res, 400, { ok: false, error: 'Mật khẩu phải có ít nhất 6 ký tự.' });
        }

        const passwordHash = hashPassword(password);
        const user = await repo.createUser({ username, email, passwordHash, displayName });
        return sendJson(res, 201, { ok: true, user });
      }

      if (req.method === 'POST' && pathname === '/api/auth/login') {
        const body = await readJsonBody(req);
        const identifier = String(body.username || body.email || body.identifier || '').trim().toLowerCase();
        const password = String(body.password || '');

        if (!identifier || !password) {
          return sendJson(res, 400, { ok: false, error: 'Thiếu tài khoản hoặc mật khẩu.' });
        }

        const user = await repo.findUserByIdentifier(identifier);
        if (!user || !user.is_active || !verifyPassword(password, user.password_hash)) {
          return sendJson(res, 401, { ok: false, error: 'Sai tên đăng nhập/email hoặc mật khẩu.' });
        }

        const token = createSessionToken();
        const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
        await repo.createSession({
          userId: user.id,
          tokenHash: hashSessionToken(token),
          deviceInfo: String(req.headers['user-agent'] || '').slice(0, 255),
          expiresAt
        });
        await repo.touchUserLastLogin(user.id);

        return sendJson(res, 200, {
          ok: true,
          token,
          expires_at: expiresAt.toISOString(),
          user: {
            id: user.id,
            username: user.username,
            email: user.email,
            display_name: user.display_name,
            role: user.role
          }
        });
      }

      if (req.method === 'GET' && pathname === '/api/auth/me') {
        const user = await resolveAuthenticatedUser(req, repo);
        if (!user) {
          return sendJson(res, 401, { ok: false, error: 'Chưa đăng nhập hoặc phiên đã hết hạn.' });
        }
        return sendJson(res, 200, { ok: true, user });
      }

      // -----------------------------------------------------------------------
      // Future Reading History Endpoints (backed by `user_read_chapters`)
      // -----------------------------------------------------------------------
      if (req.method === 'POST' && pathname === '/api/read-history') {
        const user = await resolveAuthenticatedUser(req, repo);
        if (!user) {
          return sendJson(res, 401, { ok: false, error: 'Cần đăng nhập để lưu lịch sử đọc.' });
        }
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
          userId: user.id,
          storyName,
          storyType,
          chapter,
          website,
          chapterUrl: typeof body.chapter_url === 'string' ? body.chapter_url.slice(0, 1024) : null,
          lastPageIndex: Number(body.last_page_index || 0),
          isCompleted: body.is_completed === undefined ? 1 : body.is_completed ? 1 : 0
        });
        return sendJson(res, 200, { ok: true, saved: true, record: saved });
      }

      if (req.method === 'GET' && pathname === '/api/read-history') {
        const user = await resolveAuthenticatedUser(req, repo);
        if (!user) {
          return sendJson(res, 401, { ok: false, error: 'Cần đăng nhập để xem lịch sử đọc.' });
        }
        const rawType = urlObj.searchParams.get('story_type');
        const storyType = rawType ? normalizeStoryType(rawType) : null;
        const storyName = sanitizeStoryName(urlObj.searchParams.get('story_name') || '');
        const limit = Number(urlObj.searchParams.get('limit') || 50);
        const offset = Number(urlObj.searchParams.get('offset') || 0);

        const records = await repo.listReadChapters({
          userId: user.id,
          storyType,
          storyName,
          limit,
          offset
        });
        return sendJson(res, 200, { ok: true, count: records.length, history: records });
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
