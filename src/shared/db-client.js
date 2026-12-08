/**
 * Local MySQL Bridge API client used by the Background Service Worker.
 * Runs in Service Worker context so HTTPS story pages never hit Mixed Content / PNA blocks.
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
      return { ok: false, status: res.status, error: errMsg, data: json };
    }
    return { ok: true, status: res.status, data: json };
  } catch (err) {
    const isAbort = err?.name === 'AbortError';
    return {
      ok: false,
      offline: true,
      error: isAbort
        ? 'Hết thời gian kết nối tới Local DB Server.'
        : 'Không kết nối được Local DB Server (chưa chạy server/npm start).'
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function checkDbHealth(apiBaseUrl, { timeoutMs = 3000 } = {}) {
  const base = normalizeDbApiBase(apiBaseUrl);
  const res = await fetchJsonWithTimeout(`${base}/api/health`, { method: 'GET' }, timeoutMs);
  if (!res.ok) {
    throw new Error(res.error || 'Không thể kết nối tới Local MySQL DB Server.');
  }
  return res.data;
}

export async function lookupChapterInDb(
  apiBaseUrl,
  { storyName, storyType, chapter, website },
  { timeoutMs = 2200 } = {}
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
    { method: 'GET' },
    timeoutMs
  );

  if (!res.ok) {
    return { found: false, offline: Boolean(res.offline), error: res.error };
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
  { timeoutMs = 6000 } = {}
) {
  if (!storyName || !storyType || !chapter || !website || !content) {
    return { saved: false, skipped: true };
  }
  const base = normalizeDbApiBase(apiBaseUrl);
  const res = await fetchJsonWithTimeout(
    `${base}/api/chapters`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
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
    return { saved: false, offline: Boolean(res.offline), error: res.error };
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
