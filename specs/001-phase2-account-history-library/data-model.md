# Data Model: NovelLens AI Phase 2

**Feature**: `001-phase2-account-history-library` | **Date**: 2026-12-08

---

## 1. MySQL Relational Schema (`novellens_db`)

Phase 2 builds directly on the 4 normalized tables established in `database/schema.sql` with **zero destructive migrations**. All tables use `InnoDB`, `utf8mb4`, `utf8mb4_unicode_ci`, and `ROW_FORMAT=DYNAMIC`.

```mermaid
erDiagram
    users ||--o{ user_sessions : "has many (CASCADE)"
    users ||--o{ user_read_chapters : "tracks reading (CASCADE)"
    story_chapters ||--o{ user_read_chapters : "optional link (SET NULL)"

    users {
        BIGINT_UNSIGNED id PK
        VARCHAR_64 username UK
        VARCHAR_191 email UK
        VARCHAR_255 password_hash
        VARCHAR_120 display_name
        VARCHAR_512 avatar_url
        ENUM role "user | admin"
        TINYINT_1 is_active "1=active, 0=disabled"
        DATETIME last_login_at
        DATETIME created_at
        DATETIME updated_at
    }

    user_sessions {
        BIGINT_UNSIGNED id PK
        BIGINT_UNSIGNED user_id FK
        CHAR_64 token_hash UK "SHA-256 hex"
        VARCHAR_255 device_info
        DATETIME expires_at
        DATETIME created_at
    }

    story_chapters {
        BIGINT_UNSIGNED id PK
        VARCHAR_200 story_name
        ENUM story_type "manga | novel"
        VARCHAR_80 chapter
        VARCHAR_180 website
        LONGTEXT content
        LONGTEXT overlay_data "JSON v1 (paragraphs or images)"
        VARCHAR_1024 source_url
        VARCHAR_16 source_lang
        VARCHAR_16 target_lang
        DATETIME saved_at
        DATETIME updated_at
    }

    user_read_chapters {
        BIGINT_UNSIGNED id PK
        BIGINT_UNSIGNED user_id FK
        BIGINT_UNSIGNED chapter_id FK "nullable"
        VARCHAR_200 story_name
        ENUM story_type "manga | novel"
        VARCHAR_80 chapter
        VARCHAR_180 website
        VARCHAR_1024 chapter_url
        INT_UNSIGNED last_page_index
        TINYINT_1 is_completed "1=done, 0=in-progress"
        DATETIME read_at
        DATETIME created_at
    }
```

### Schema Addition (Idempotent View — Optional Convenience)
In `database/schema.sql`, add a non-breaking view alongside `v_story_chapters_vi`:
- `v_user_read_history_vi`: joins `user_read_chapters` + `users` (`username`, `display_name`) for quick Vietnamese inspection in MySQL Workbench / DBeaver.
- Existing indexes already cover Phase 2 queries:
  - `story_chapters`: `uq_story_chapter_website (story_name, chapter, website, story_type)`, `idx_story_type_saved (story_type, saved_at)`, `idx_website_story (website, story_name)`.
  - `user_sessions`: `uq_session_token (token_hash)`, `idx_session_user (user_id, expires_at)`.
  - `user_read_chapters`: `uq_user_read_chapter (user_id, story_name, chapter, website, story_type)`, `idx_user_read_recent (user_id, story_type, read_at)`, `idx_user_read_story (user_id, story_name, website)`.

---

## 2. Structured JSON Payloads (`story_chapters.overlay_data`)

### Novel Overlay (`story_type = 'novel'`)
```json
{
  "version": 1,
  "type": "novel",
  "paragraphCount": 42,
  "paragraphs": [
    {
      "index": 0,
      "hash": "1a2b3c4",
      "translated": "Đoạn văn đã dịch sang tiếng Việt..."
    }
  ]
}
```
- **Edit invariant**: Updating `paragraphs[i].translated` preserves `index` and `hash` (FNV-1a of original source text) and regenerates `story_chapters.content = paragraphs.map(p => p.translated.trim()).filter(Boolean).join('\n\n')`.

### Manga Overlay (`story_type = 'manga'`)
```json
{
  "version": 1,
  "type": "manga",
  "imageCount": 18,
  "images": [
    {
      "index": 0,
      "src": "https://cdn.example/ch45/001.jpg?token=xyz",
      "srcPath": "/ch45/001.jpg",
      "regions": [
        {
          "box_2d": [120, 210, 260, 480],
          "kind": "speech",
          "originalText": "일어나라",
          "translatedText": "Đứng dậy đi!"
        }
      ]
    }
  ]
}
```
- **Edit invariant**: Updating `regions[j].translatedText` preserves `box_2d`, `kind`, `src`, `srcPath`, and regenerates `story_chapters.content` transcript blocks (`[Ảnh N]\n- ...`).

---

## 3. Extension Client State (`chrome.storage.local`)

### New Storage Key: `STORAGE_KEYS.AUTH_SESSIONS` (`'novellens_auth_sessions'`)
Scoped strictly by normalized `dbApiUrl` origin (`new URL(dbApiUrl).origin`):

```json
{
  "http://localhost:3845": {
    "token": "<64-char hex bearer token>",
    "expiresAt": "2027-01-07T09:50:00.000Z",
    "user": {
      "id": 1,
      "username": "reader01",
      "email": "reader01@example.com",
      "display_name": "Độc giả 01",
      "role": "user"
    },
    "updatedAt": 1796723400000
  }
}
```

### Extended Settings (`STORAGE_KEYS.SETTINGS` — `DEFAULT_SETTINGS`)
Additive fields (backward-compatible with Phase 1 settings):
- `dbPreset`: `'local' | 'cloud'` (default `'local'`)
- `dbCloudUrl`: `string` (default `''` — remembers user's Cloud URL when toggling back to Local)
- `autoTrackReadHistory`: `boolean` (default `true` — only takes effect when user is logged in and `dbSyncEnabled === true`)

### Security & Feature-Tier Boundary
- Content scripts **NEVER** receive `token` in `GET_STATE_FOR_URL`. Instead, `GET_STATE_FOR_URL` returns a sanitized projection including the resolved tier:
  ```json
  {
    "auth": {
      "loggedIn": true,
      "tier": "member",
      "user": { "id": 1, "username": "reader01", "display_name": "Độc giả 01", "role": "user" }
    }
  }
  ```
- **Guest Tier (`loggedIn: false`, `tier: "guest"`)**:
  - Storage layer = **Browser Cache ONLY** (`chrome.storage.local`: `TRANSLATION_CACHE`, `MANGA_CHAPTER_CACHE`, `NOVELS`, `SITE_BINDINGS`).
  - MySQL `story_chapters` & `user_read_chapters` are **NOT accessed** by the extension.
- **Member Tier (`loggedIn: true`, `tier: "member"`)**:
  - Primary persistence = **MySQL DB (`story_chapters` + `user_read_chapters`)** via `dbApiUrl` with Bearer token; browser cache acts transparently as instant local/offline fallback.

---

## 4. Validation Rules & State Transitions

### Account Validation
- `username`: `/^[a-z0-9_.-]{3,64}$/` (trimmed, lowercased).
- `email`: valid email syntax, max 191 chars (trimmed, lowercased).
- `password`: length `6..128` chars; hashed with `scrypt` + 16-byte random salt.
- `display_name`: trimmed, max 120 chars (defaults to `username`).

### Session & Feature-Tier Lifecycle
```text
[Guest Tier: Browser Cache Only (v2.1 full features, 0 DB calls)]
   |                                   ^
   |--(register/login)---------------->|
   v                                   |----(logout / logout-all: revoke DB session + clear storage[origin])
[Member Tier: Phase 2 Unlocked]        |----(401 Unauthorized / expired: clear storage[origin] + fallback cache)
   (MySQL DB overlay + History +       |----(switch dbApiUrl origin without saved session for new origin)
    Kho Chapter DB + Quick Resume)
```

### Reading Progress Lifecycle
```text
[Not Read]
   --(chapter translated / DB hit / scroll pause >= 2.5s)-->
[In Progress: is_completed = 0, last_page_index = N]
   --(scroll >= 85% OR novel chapter fully read / user marks done)-->
[Completed: is_completed = 1, last_page_index = maxIndex]
   --(user deletes from history)-->
[Removed from user_read_chapters] (story_chapters untouched)
```
