# Phase 0 Research & Architectural Decisions: NovelLens AI Phase 2

**Feature**: `001-phase2-account-history-library` | **Date**: 2026-12-08

---

## 1. Codebase Baseline Audit (What Exists vs. Gaps)

| Layer | Already Implemented (Phase 1 / v2.1) | Phase 2 Gaps Identified |
|---|---|---|
| `database/schema.sql` | 4 tables (`story_chapters`, `users`, `user_sessions`, `user_read_chapters`) + view `v_story_chapters_vi` | Compatible as-is; add optional read-history convenience view `v_user_read_history_vi` (idempotent `CREATE OR REPLACE VIEW`). No destructive DDL required. |
| `server/src/app.js` & `repository.js` | `GET /api/health`, `GET /api/chapters/lookup`, `POST /api/chapters`, `GET /api/chapters` (list without `total`), `DELETE /api/chapters/:id`, `POST /api/auth/register`, `POST /api/auth/login`, `GET /api/auth/me`, `POST /api/read-history`, `GET /api/read-history` | Missing `POST /api/auth/logout`, `POST /api/auth/logout-all`, `PATCH /api/auth/me`, `GET /api/chapters/:id`, `PATCH /api/chapters/:id`, `GET /api/stories`, `GET /api/read-history/resume`, `DELETE /api/read-history/:id`, total pagination count, expired-session pruning, rate limiting, strict CORS allowlist, `REQUIRE_AUTH_FOR_WRITE` guard, and capability flags in `/api/health`. |
| `server/src/index.js` & `init-db.js` | Hardcoded fallback password `12345678` in `index.js`, missing `allowPublicKeyRetrieval` & `MYSQL_SSL` env options | Must remove hardcoded password fallback (`''` default), support `MYSQL_ALLOW_PUBLIC_KEY_RETRIEVAL` (default `true` for localhost non-TLS MySQL 8 `caching_sha256_password`) and `MYSQL_SSL` for Cloud MySQL. |
| `src/shared/db-client.js` | Only `checkDbHealth`, `lookupChapterInDb`, `saveChapterToDb` | Must add auth, reading history, and full chapter library CRUD methods with optional Bearer `token` header and structured `401` detection (`unauthorized: true`). |
| `src/shared/storage.js` & `constants.js` | Settings, Novels, Site Bindings, Caches, Debug Logs | Must add `STORAGE_KEYS.AUTH_SESSIONS` (origin-scoped session map), `dbPreset` / `dbServerInfo` metadata, and Phase 2 `ACTIONS` constants. |
| `src/background/service-worker.js` | Handles `DB_TEST_CONNECTION`, `DB_LOOKUP_CHAPTER`, `DB_SAVE_CHAPTER` | Must add Auth, Reading History, and Chapter Library message handlers; enforce token injection strictly in Service Worker; auto-clear expired sessions on `401`; auto-record read history on translation/DB-hit completion when logged in. |
| `src/popup/` | Mode Picker, Web Novel (Translate/Library/Settings), Manga (Translate/Settings) | Needs compact Account status bar + inline Login/Register drawer, quick **"Đọc tiếp" (Continue Reading)** panel/tab, and shortcut links into Options Dashboard (`options.html#library`, `options.html#history`, `options.html#account`). |
| `src/options/` | Sidebar Context Profile Editor + Global Advanced Settings | Needs multi-section top/side navigation preserving existing **Hồ sơ Ngữ cảnh**, adding **Kho Chapter DB** (search/filter/read/edit/export/delete), **Lịch sử đọc** (grouped + full list), and **Tài khoản & Máy chủ Hybrid**. |
| `src/content/` | `content.js` + `toolbar.js` (Shadow DOM) | Needs debounced reading-progress observer (`last_page_index`, `is_completed`) for logged-in users and Shadow DOM "🔖 Tiếp tục vị trí cũ (#N)" quick-resume control. |

---

## 2. Key Technical Decisions

### Decision 0: Strict Two-Tier Separation — Guest (Browser Cache Only) vs. Authenticated Member (Phase 2 DB Tier)
- **Decision**: Enforce a single deterministic capability gate in `src/background/service-worker.js` (`isPhase2ActiveForCurrentOrigin(settings)`):
  - **Guest Mode (`!session?.token`)**: Extension behaves 100% identically to v2.1 core — reads/writes **only** `chrome.storage.local` (`TRANSLATION_CACHE`, `MANGA_CHAPTER_CACHE`). `handleDbLookupChapter`, `handleDbSaveChapter`, Manga job DB lookup/save, and all `HISTORY_*` calls short-circuit locally (`{ skipped: true, requiresAuth: true }`) with **zero HTTP calls** to `dbApiUrl`. Phase 2 UI surfaces (**Đọc tiếp / Lịch sử đọc**, **Kho Chapter DB**) stay cleanly separated behind a non-intrusive Member Login/Register card, and `ReadingTracker` + Shadow DOM quick-resume remain dormant.
  - **Authenticated Member Mode (`Boolean(session?.token)`)**: Unlocks all Phase 2 upgrades — unlimited MySQL `story_chapters` save & direct overlay (with browser cache still kept as offline fallback), automatic `user_read_chapters` tracking, Popup "Đọc tiếp", Options "Kho Chapter DB" & "Lịch sử đọc", and Shadow DOM quick-resume. Logging out or receiving `401` immediately reverts back to Guest Mode without interrupting reading.
- **Rationale**: Keeps friction at zero for casual readers who do not want accounts (browser cache works with zero server setup) while giving registered/logged-in members a clear, cohesive upgrade tier for Phase 2.
- **Alternatives Considered**:
  - Mixing anonymous DB chapter sync with authenticated-only reading history → Rejected: blurs product boundaries, leaks anonymous network traffic to DB server for guests, and weakens the value proposition & access control of Phase 2 accounts.

### Decision 1: Origin-Scoped Auth Session Storage in `chrome.storage.local`
- **Decision**: Store sessions under `STORAGE_KEYS.AUTH_SESSIONS` as a map keyed by normalized `dbApiUrl` origin:
  `{ "http://localhost:3845": { token, expiresAt, user, updatedAt }, "https://api.example.com": { ... } }`.
- **Rationale**: In Hybrid mode, users switch `dbApiUrl` between Local (`http://localhost:3845`) and Cloud (`https://...`). Keying by origin guarantees a Local token is never sent to a Cloud server and vice versa (Constitution Principle III & IV). Furthermore, because content scripts never access `AUTH_SESSIONS` and all HTTP requests run inside `service-worker.js`, host pages cannot exfiltrate tokens.
- **Alternatives Considered**:
  - Single global `authToken` string → Rejected: risks leaking Local/Cloud credentials across origins and forces re-login every time the user switches servers.
  - `chrome.storage.session` → Rejected: cleared on browser restart, violating the 30-day persistent login requirement (US1 / SC-001).

### Decision 2: Zero-Dependency Server Hardening for Hybrid Local/Cloud Mode
- **Decision**: Implement a tiny pure-JS `server/src/security.js` helper module using only Node.js built-ins:
  - Fixed-window / sliding-window in-memory IP rate limiter for `/api/auth/login` and `/api/auth/register` (default 15 req / 15 min / IP, periodic map pruning so memory stays bounded).
  - Config-driven CORS validator (`CORS_ALLOWED_ORIGINS`): defaults to permissive reflection in `local` mode (`SERVER_MODE=local`), enforces explicit allowlist (supporting `chrome-extension://*` wildcard or exact origins) in `cloud` mode.
  - `REQUIRE_AUTH_FOR_WRITE` boolean env toggle (`false` default in `local`, `true` recommended in `cloud`): guards `POST /api/chapters`, `PATCH /api/chapters/:id`, and `DELETE /api/chapters/:id`.
  - `TRUST_PROXY` env flag: only honors `X-Forwarded-For` when explicitly `true` behind Nginx/Caddy/Cloudflare.
- **Rationale**: Honors Constitution Principle I (Zero-Framework Backend) and Principle IV (Hybrid Local-First, Cloud-Ready) without adding `express`, `cors`, or `express-rate-limit`.
- **Alternatives Considered**:
  - Adding Express + Redis rate limiter → Rejected: breaks zero-framework simplicity and forces extra local setup for personal desktop users.

### Decision 3: MySQL 8 Authentication & TLS Compatibility
- **Decision**: Configure `mysql2` connection options in both `server/src/index.js` and `server/init-db.js` via shared `server/src/db-config.js`:
  - `password: process.env.MYSQL_PASSWORD ?? ''` (no hardcoded password in source).
  - `ssl`: enabled when `MYSQL_SSL=true` (optionally `MYSQL_SSL_REJECT_UNAUTHORIZED=false` for self-signed dev certs, `true` by default).
  - `allowPublicKeyRetrieval`: defaults to `true` when `!ssl` and host is `127.0.0.1`/`localhost` (overridable via `MYSQL_ALLOW_PUBLIC_KEY_RETRIEVAL`), preventing MySQL 8 `caching_sha2_password` connection failures on Windows/Workbench/DBeaver setups.
- **Rationale**: Directly fixes the real MySQL 8 `caching_sha2_password` error observed during local testing while remaining secure when connecting to Cloud MySQL over TLS.

### Decision 4: Synchronized Editing of `content` and `overlay_data` (`PATCH /api/chapters/:id`)
- **Decision**:
  - For **Novel chapters** with `overlay_data.paragraphs`: the Options Chapter Editor renders editable paragraph blocks (or switches to raw text). Saving updates `overlay_data.paragraphs[i].translated`, keeps original `hash` and `index` intact, and automatically regenerates `content = paragraphs.map(p => p.translated).join('\n\n')`.
  - For **Manga chapters** with `overlay_data.images`: the Options Chapter Editor groups regions by `[Ảnh 1]`, `[Ảnh 2]`, ... allowing editing each region's `translatedText` while preserving `box_2d`, `kind`, `src`, `srcPath`. Saving regenerates transcript `content` using the exact format of `buildMangaOverlayPayload`.
  - If a chapter has `overlay_data = null` (e.g., manually inserted via SQL), editing plain `content` saves `content` directly, which `matchNovelOverlayToItems` already supports cleanly as fallback.
- **Rationale**: Guarantees SC-004 — edited translations in Kho Chapter DB are immediately overlaid when reopening the original chapter URL without corrupting bounding boxes or paragraph hash alignment.

### Decision 5: Debounced, Zero-Jank Reading Progress Tracking in Content Script
- **Decision**: Add a lightweight `src/content/reading-tracker.js` (loaded in `manifest.json` right before `content.js`, attaching `window.NovelLens.ReadingTracker`):
  - Uses passive `scroll` listener + `requestAnimationFrame` throttle + `2500ms` debounce timer (never runs synchronous layout reads inside every scroll tick).
  - Computes `lastPageIndex` as the highest visible translated/chapter image index (Manga) or visible paragraph index (Novel), and `isCompleted = 1` when viewport reaches `>= 85%` of chapter elements or on `beforeunload`/`pagehide` (if `>= 85%`).
  - Only activates when the user is signed in (`state.auth?.loggedIn === true`), `dbSyncEnabled !== false`, `extensionEnabled === true`, active mode is not paused, and metadata (`storyName`, `chapter`, `website`) is valid.
  - Sends `ACTIONS.HISTORY_UPSERT` to Service Worker only when `(lastPageIndex, isCompleted)` actually changed since the last synced snapshot.
- **Rationale**: Honors Constitution Principle VII (zero scroll jank, strict opt-in guard compliance) and prevents redundant DB writes.

### Decision 6: Options Dashboard Architecture (Multi-View Vanilla SPA)
- **Decision**: Evolve `src/options/options.html` into a clean 4-section dashboard navigated via top/left tabs with URL hash deep-linking (`#profiles`, `#library`, `#history`, `#account`), splitting controller logic into clean ES modules under `src/options/`:
  - `src/options/options.js` (bootstrap, navigation, shared state, existing Context Profile editor)
  - `src/options/chapter-library-view.js` (Kho Chapter DB: filters, pagination, reader/editor modal, export `.txt`/`.json`, delete)
  - `src/options/history-view.js` (Lịch sử đọc: Continue Reading grouped + full log, filters, 1-click open, delete)
  - `src/options/account-view.js` (Tài khoản & Máy chủ Hybrid: login/register, profile/password edit, logout/logout-all, Local vs Cloud preset & health inspector)
- **Rationale**: Keeps `options.js` maintainable (avoiding a 2,000-line monolith) while strictly honoring Zero-Build Vanilla ES Modules (Constitution Principle I).
