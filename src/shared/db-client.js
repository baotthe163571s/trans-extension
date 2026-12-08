/**
 * Hybrid Local/Cloud MySQL Bridge API client used strictly by the Background Service Worker.
 * Runs in Service Worker context so HTTPS story pages never hit Mixed Content / PNA blocks
 * and host pages can never access authentication tokens.
 */

export const DEFAULT_DB_API_URL = 'http://localhost:3845';

export function normalizeDbApiBase(rawUrl) {
  const input = String(rawUrl || '').trim();
  if (!input) return DEFAULT_DB_API_URL;
  try {
    const parsed = new URL(input);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return DEFAULT_DB_API_URL;
    }
    return parsed.origin + parsed.pathname.replace(/\/+$/, '');
  } catch {
    return DEFAULT_DB_API_URL;
  }
}

function buildHeaders({ json = false, token = '' } = {}) {
  const headers = {};
  if (json) {
    headers['Content-Type'] = 'application/json';
  }
  if (token && typeof token === 'string' && token.trim()) {
    headers.Authorization = `Bearer ${token.trim()}`;
  }
  return headers;
}

async function fetchJsonWithTimeout(url, options = {}, timeoutMs = 2500) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      ...options,
      signal: controller.signal
    });
    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : {};
    } catch {
      json = { ok: false, error: text || `HTTP ${res.status}` };
    }
    if (!res.ok) {
      const errMsg = json?.error || `Local DB API HTTP ${res.status}`;
      return {
        ok: false,
        status: res.status,
        unauthorized: res.status === 401,
        rateLimited: res.status === 429,
        retryAfter: res.headers.get('Retry-After') || null,
        error: errMsg,
        data: json
      };
    }
    return { ok: true, status: res.status, data: json };
  } catch (err) {
    const isAbort = err?.name === 'AbortError';
    return {
      ok: false,
      offline: true,
      error: isAbort
        ? 'Hết thời gian kết nối tới MySQL Bridge Server.'
        : 'Không kết nối được MySQL Bridge Server (hãy kiểm tra server đang chạy hoặc URL máy chủ).'
    };
  } finally {
    clearTimeout(timer);
  }
}

// =============================================================================
// Health & Capabilities
// =============================================================================

export async function checkDbHealth(apiBaseUrl, { timeoutMs = 3000 } = {}) {
  const base = normalizeDbApiBase(apiBaseUrl);
  const res = await fetchJsonWithTimeout(`${base}/api/health`, { method: 'GET' }, timeoutMs);
  if (!res.ok) {
    throw new Error(res.error || 'Không thể kết nối tới MySQL Bridge Server.');
  }
  return res.data;
}

// =============================================================================
// Authentication & Account (Phase 2)
// =============================================================================

export async function registerAuth(
  apiBaseUrl,
  { username, email, password, displayName = '' },
  { timeoutMs = 5000 } = {}
) {
  const base = normalizeDbApiBase(apiBaseUrl);
  return fetchJsonWithTimeout(
    `${base}/api/auth/register`,
    {
      method: 'POST',
      headers: buildHeaders({ json: true }),
      body: JSON.stringify({
        username,
        email,
        password,
        display_name: displayName,
        auto_login: true
      })
    },
    timeoutMs
  );
}

export async function loginAuth(
  apiBaseUrl,
  { identifier, password },
  { timeoutMs = 5000 } = {}
) {
  const base = normalizeDbApiBase(apiBaseUrl);
  return fetchJsonWithTimeout(
    `${base}/api/auth/login`,
    {
      method: 'POST',
      headers: buildHeaders({ json: true }),
      body: JSON.stringify({ identifier, password })
    },
    timeoutMs
  );
}

export async function getAuthMe(apiBaseUrl, token, { timeoutMs = 3000 } = {}) {
  const base = normalizeDbApiBase(apiBaseUrl);
  return fetchJsonWithTimeout(
    `${base}/api/auth/me`,
    {
      method: 'GET',
      headers: buildHeaders({ token })
    },
    timeoutMs
  );
}

export async function updateAuthProfile(
  apiBaseUrl,
  token,
  { displayName, currentPassword, newPassword },
  { timeoutMs = 5000 } = {}
) {
  const base = normalizeDbApiBase(apiBaseUrl);
  const payload = {};
  if (displayName !== undefined) payload.display_name = displayName;
  if (newPassword) {
    payload.current_password = currentPassword || '';
    payload.new_password = newPassword;
  }
  return fetchJsonWithTimeout(
    `${base}/api/auth/me`,
    {
      method: 'PATCH',
      headers: buildHeaders({ json: true, token }),
      body: JSON.stringify(payload)
    },
    timeoutMs
  );
}

export async function logoutAuth(apiBaseUrl, token, { allDevices = false, timeoutMs = 3000 } = {}) {
  const base = normalizeDbApiBase(apiBaseUrl);
  const endpoint = allDevices ? '/api/auth/logout-all' : '/api/auth/logout';
  return fetchJsonWithTimeout(
    `${base}${endpoint}`,
    {
      method: 'POST',
      headers: buildHeaders({ token })
    },
    timeoutMs
  );
}

// =============================================================================
// Chapters (`story_chapters` — Lookup, Save, Browse, Read, Edit, Delete)
// =============================================================================

export async function lookupChapterInDb(
  apiBaseUrl,
  { storyName, storyType, chapter, website },
  { timeoutMs = 2200, token = '' } = {}
) {
  if (!storyName || !chapter || !website) {
    return { found: false, skipped: true };
  }
  const base = normalizeDbApiBase(apiBaseUrl);
  const params = new URLSearchParams({
    story_name: storyName,
    chapter,
    website
  });
  if (storyType) {
    params.set('story_type', storyType);
  }

  const res = await fetchJsonWithTimeout(
    `${base}/api/chapters/lookup?${params.toString()}`,
    { method: 'GET', headers: buildHeaders({ token }) },
    timeoutMs
  );

  if (!res.ok) {
    return {
      found: false,
      offline: Boolean(res.offline),
      unauthorized: Boolean(res.unauthorized),
      error: res.error
    };
  }

  return {
    found: Boolean(res.data?.found && res.data?.chapter),
    chapter: res.data?.chapter || null,
    offline: false
  };
}

export async function saveChapterToDb(
  apiBaseUrl,
  {
    storyName,
    storyType,
    chapter,
    website,
    content,
    overlayData = null,
    sourceUrl = '',
    sourceLang = 'auto',
    targetLang = 'vi'
  },
  { timeoutMs = 6000, token = '' } = {}
) {
  if (!storyName || !storyType || !chapter || !website || !content) {
    return { saved: false, skipped: true };
  }
  const base = normalizeDbApiBase(apiBaseUrl);
  const res = await fetchJsonWithTimeout(
    `${base}/api/chapters`,
    {
      method: 'POST',
      headers: buildHeaders({ json: true, token }),
      body: JSON.stringify({
        story_name: storyName,
        story_type: storyType,
        chapter,
        website,
        content,
        overlay_data: overlayData,
        source_url: sourceUrl,
        source_lang: sourceLang,
        target_lang: targetLang
      })
    },
    timeoutMs
  );

  if (!res.ok) {
    return {
      saved: false,
      offline: Boolean(res.offline),
      unauthorized: Boolean(res.unauthorized),
      code: res.data?.code || null,
      quota: res.data?.quota || null,
      error: res.error
    };
  }

  return {
    saved: Boolean(res.data?.saved),
    id: res.data?.id || null,
    story_name: res.data?.story_name || storyName,
    chapter: res.data?.chapter || chapter,
    website: res.data?.website || website,
    offline: false
  };
}

export async function listChaptersInDb(
  apiBaseUrl,
  { storyType = '', storyName = '', website = '', sort = 'saved_desc', limit = 30, offset = 0 } = {},
  { timeoutMs = 4000, token = '' } = {}
) {
  const base = normalizeDbApiBase(apiBaseUrl);
  const params = new URLSearchParams();
  if (storyType) params.set('story_type', storyType);
  if (storyName) params.set('story_name', storyName);
  if (website) params.set('website', website);
  if (sort) params.set('sort', sort);
  params.set('limit', String(limit));
  params.set('offset', String(offset));

  return fetchJsonWithTimeout(
    `${base}/api/chapters?${params.toString()}`,
    { method: 'GET', headers: buildHeaders({ token }) },
    timeoutMs
  );
}

export async function listStoriesInDb(
  apiBaseUrl,
  { storyType = '', q = '', limit = 50, offset = 0 } = {},
  { timeoutMs = 4000, token = '' } = {}
) {
  const base = normalizeDbApiBase(apiBaseUrl);
  const params = new URLSearchParams();
  if (storyType) params.set('story_type', storyType);
  if (q) params.set('q', q);
  params.set('limit', String(limit));
  params.set('offset', String(offset));

  return fetchJsonWithTimeout(
    `${base}/api/stories?${params.toString()}`,
    { method: 'GET', headers: buildHeaders({ token }) },
    timeoutMs
  );
}

export async function getChapterByIdInDb(apiBaseUrl, id, { timeoutMs = 6000, token = '' } = {}) {
  const base = normalizeDbApiBase(apiBaseUrl);
  return fetchJsonWithTimeout(
    `${base}/api/chapters/${encodeURIComponent(id)}`,
    { method: 'GET', headers: buildHeaders({ token }) },
    timeoutMs
  );
}

export async function updateChapterInDb(
  apiBaseUrl,
  id,
  { content, overlayData, sourceUrl },
  { timeoutMs = 6000, token = '' } = {}
) {
  const base = normalizeDbApiBase(apiBaseUrl);
  const body = {};
  if (content !== undefined) body.content = content;
  if (overlayData !== undefined) body.overlay_data = overlayData;
  if (sourceUrl !== undefined) body.source_url = sourceUrl;

  return fetchJsonWithTimeout(
    `${base}/api/chapters/${encodeURIComponent(id)}`,
    {
      method: 'PATCH',
      headers: buildHeaders({ json: true, token }),
      body: JSON.stringify(body)
    },
    timeoutMs
  );
}

export async function deleteChapterInDb(apiBaseUrl, id, { timeoutMs = 4000, token = '' } = {}) {
  const base = normalizeDbApiBase(apiBaseUrl);
  return fetchJsonWithTimeout(
    `${base}/api/chapters/${encodeURIComponent(id)}`,
    { method: 'DELETE', headers: buildHeaders({ token }) },
    timeoutMs
  );
}

// =============================================================================
// Reading History (`user_read_chapters` — Authenticated Member Only)
// =============================================================================

export async function upsertReadHistoryInDb(
  apiBaseUrl,
  token,
  {
    storyName,
    storyType = 'manga',
    chapter,
    website,
    chapterUrl = '',
    lastPageIndex = 0,
    isCompleted = 1
  },
  { timeoutMs = 3000 } = {}
) {
  if (!token || !storyName || !chapter || !website) {
    return { ok: false, skipped: true };
  }
  const base = normalizeDbApiBase(apiBaseUrl);
  return fetchJsonWithTimeout(
    `${base}/api/read-history`,
    {
      method: 'POST',
      headers: buildHeaders({ json: true, token }),
      body: JSON.stringify({
        story_name: storyName,
        story_type: storyType,
        chapter,
        website,
        chapter_url: chapterUrl,
        last_page_index: Math.max(0, Number(lastPageIndex) || 0),
        is_completed: isCompleted ? 1 : 0
      })
    },
    timeoutMs
  );
}

export async function listReadHistoryInDb(
  apiBaseUrl,
  token,
  { storyType = '', storyName = '', website = '', chapter = '', limit = 50, offset = 0 } = {},
  { timeoutMs = 4000 } = {}
) {
  const base = normalizeDbApiBase(apiBaseUrl);
  const params = new URLSearchParams();
  if (storyType) params.set('story_type', storyType);
  if (storyName) params.set('story_name', storyName);
  if (website) params.set('website', website);
  if (chapter) params.set('chapter', chapter);
  params.set('limit', String(limit));
  params.set('offset', String(offset));

  return fetchJsonWithTimeout(
    `${base}/api/read-history?${params.toString()}`,
    { method: 'GET', headers: buildHeaders({ token }) },
    timeoutMs
  );
}

export async function listResumeHistoryInDb(
  apiBaseUrl,
  token,
  { storyType = '', limit = 20 } = {},
  { timeoutMs = 4000 } = {}
) {
  const base = normalizeDbApiBase(apiBaseUrl);
  const params = new URLSearchParams();
  if (storyType) params.set('story_type', storyType);
  params.set('limit', String(limit));

  return fetchJsonWithTimeout(
    `${base}/api/read-history/resume?${params.toString()}`,
    { method: 'GET', headers: buildHeaders({ token }) },
    timeoutMs
  );
}

export async function deleteReadHistoryInDb(apiBaseUrl, token, id, { timeoutMs = 4000 } = {}) {
  const base = normalizeDbApiBase(apiBaseUrl);
  return fetchJsonWithTimeout(
    `${base}/api/read-history/${encodeURIComponent(id)}`,
    { method: 'DELETE', headers: buildHeaders({ token }) },
    timeoutMs
  );
}
