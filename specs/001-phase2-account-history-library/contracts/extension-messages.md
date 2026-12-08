# Extension Internal Message Contract (`chrome.runtime.sendMessage`)

**Feature**: `001-phase2-account-history-library` | **Date**: 2026-12-08

All extension pages (`popup.js`, `options.js`, `content.js`) communicate with `src/background/service-worker.js` using `{ action, payload }` and receive `{ ok: true, data } | { ok: false, error, unauthorized?, offline? }`.

> **Security & Tier Gating Rules (Constitution Principles II & III)**:
> 1. Bearer tokens NEVER leave `service-worker.js` + `chrome.storage.local[STORAGE_KEYS.AUTH_SESSIONS]`. Content scripts only receive `{ loggedIn, tier, user }` without `token`.
> 2. **Strict Guest vs. Member Gate**: When `!auth.loggedIn` (Guest Tier), `service-worker.js` MUST short-circuit `DB_LOOKUP_CHAPTER`, `DB_SAVE_CHAPTER`, Manga job DB sync, `HISTORY_UPSERT`, `HISTORY_LOOKUP_CURRENT`, `HISTORY_LIST`, `HISTORY_RESUME_LIST`, `HISTORY_DELETE`, and all `DB_LIST_*/DB_GET_*/DB_UPDATE_*/DB_DELETE_*` actions with `{ ok: true, data: { skipped: true, requiresAuth: true, found: false } }` (for passive hooks) or `{ ok: false, requiresAuth: true, error: 'Vui lòng đăng nhập để sử dụng tính năng Phase 2.' }` (for explicit member views) — guaranteeing **zero DB network calls** in Guest Mode and keeping browser cache as the sole persistence layer.

---

## 1. Authentication Actions (`src/shared/constants.js` -> `ACTIONS`)

| Action | Caller | Payload | Response `data` |
|---|---|---|---|
| `AUTH_GET_STATUS` | Popup, Options, Content | `{ verifyRemote?: boolean }` | `{ loggedIn, user, serverOrigin, serverInfo?, offline?, expired? }` |
| `AUTH_REGISTER` | Popup, Options | `{ username, email, password, displayName? }` | `{ loggedIn: true, user, expiresAt }` |
| `AUTH_LOGIN` | Popup, Options | `{ identifier, password }` | `{ loggedIn: true, user, expiresAt }` |
| `AUTH_UPDATE_PROFILE` | Options | `{ displayName?, currentPassword?, newPassword? }` | `{ user }` |
| `AUTH_LOGOUT` | Popup, Options | `{ allDevices?: boolean }` | `{ loggedOut: true, revokedSessions? }` |

### Automatic `401` Handling in `service-worker.js`
Whenever any `db-client.js` call returns `{ ok: false, status: 401 }`:
1. Service Worker removes `AUTH_SESSIONS[currentOrigin]` from `chrome.storage.local`.
2. Returns `{ ok: false, unauthorized: true, error: 'Phiên đăng nhập đã hết hạn, vui lòng đăng nhập lại.' }`.
3. Popup & Options listen to `chrome.storage.onChanged` for `STORAGE_KEYS.AUTH_SESSIONS` and immediately update UI to Guest state.

---

## 2. Reading History Actions

| Action | Caller | Payload | Response `data` |
|---|---|---|---|
| `HISTORY_UPSERT` | Content Script, Service Worker | `{ pageUrl, pageTitle, domHints?, readerType, lastPageIndex, isCompleted }` | `{ saved, record?, skipped?, offline? }` |
| `HISTORY_LOOKUP_CURRENT` | Content Script | `{ pageUrl, pageTitle, domHints?, readerType }` | `{ found, record? }` (checks if current chapter has `last_page_index > 0` for quick resume) |
| `HISTORY_LIST` | Popup, Options | `{ storyType?, storyName?, website?, limit?, offset? }` | `{ total, count, history: [...] }` |
| `HISTORY_RESUME_LIST` | Popup, Options | `{ storyType?, limit? }` | `{ count, items: [...] }` |
| `HISTORY_DELETE` | Popup, Options | `{ id }` | `{ deleted: true }` |

### Auto-Record Hooks inside `service-worker.js`
- After `handleDbSaveChapter` or `handleDbLookupChapter` succeeds (or Manga DB-hit / completion in `runMangaChapterJob`):
  - If `settings.autoTrackReadHistory !== false` AND active origin has a valid session token:
    - Fire-and-forget `upsertReadHistoryInDb(...)` (non-blocking, timeout `3000ms`, swallows offline errors gracefully).

---

## 3. Saved Chapter DB Library Actions

| Action | Caller | Payload | Response `data` |
|---|---|---|---|
| `DB_LIST_CHAPTERS` | Options, Popup | `{ storyType?, storyName?, website?, sort?, limit?, offset? }` | `{ total, count, limit, offset, chapters: [...] }` |
| `DB_LIST_STORIES` | Options | `{ storyType?, q?, limit?, offset? }` | `{ total, stories: [...] }` |
| `DB_GET_CHAPTER` | Options | `{ id }` | `{ chapter: { ...fullRow, overlay_data } }` |
| `DB_UPDATE_CHAPTER` | Options | `{ id, content?, overlayData?, sourceUrl? }` | `{ updated: true, chapter }` |
| `DB_DELETE_CHAPTER` | Options | `{ id }` | `{ deleted: true }` |

---

## 4. Content Script Actions (`chrome.tabs.sendMessage`)

| Action | Caller | Payload | Behavior |
|---|---|---|---|
| `CONTENT_RESUME_POSITION` | Popup, Options (or self-triggered via Toolbar) | `{ lastPageIndex, storyType }` | Smoothly scrolls to the N-th chapter image (`MangaExtractor`) or N-th paragraph (`Extractor`) and highlights subtly for 1.5s. |

### Extended `GET_STATE_FOR_URL` Response
Backward-compatible extension of existing `GET_STATE_FOR_URL` payload:
```json
{
  "settings": { "...": "..." },
  "novels": [],
  "activeNovel": null,
  "sitePattern": "comic.naver.com/webtoon",
  "isSiteBound": false,
  "auth": {
    "loggedIn": true,
    "tier": "member",
    "user": { "id": 1, "username": "reader01", "display_name": "Độc giả 01", "role": "user" },
    "serverOrigin": "http://localhost:3845"
  }
}
```
*(When Guest: `"auth": { "loggedIn": false, "tier": "guest", "user": null, "serverOrigin": "http://localhost:3845" }`.)*
