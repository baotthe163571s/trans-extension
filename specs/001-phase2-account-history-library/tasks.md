---
description: "Executable task list for NovelLens AI Phase 2 (Account, Reading History, Saved Chapter DB Library & Hybrid Local/Cloud Readiness)"
---

# Tasks: NovelLens AI Phase 2 — Tài khoản, Lịch sử đọc, Kho Chapter DB & Kiến trúc Hybrid

**Input**: Design documents from `/specs/001-phase2-account-history-library/`

**Prerequisites**: `plan.md` (required), `spec.md` (required), `research.md`, `data-model.md`, `contracts/api.md`, `contracts/extension-messages.md`, `quickstart.md`

**Tests**: Required by Constitution Principle VI — contract/integration tests MUST be written for every new endpoint, client method, and pure helper under `tests/*.test.js` and pass via `npm test`.

**Organization**: Tasks are grouped by User Story (`US1`–`US5`) so each increment can be implemented, tested, and demonstrated independently.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel (different files, no blocking dependencies)
- **[Story]**: User story mapping (`[US1]`–`[US5]`)
- Exact file paths are included in every task description.

---

## Phase 1: Setup (Shared Database & Hybrid Configuration)

**Purpose**: Prepare idempotent SQL convenience view, clean Hybrid environment config, and shared MySQL connection builder without breaking Phase 1.

- [x] T001 [P] Add idempotent `v_user_read_history_vi` view (joining `user_read_chapters` + `users`) to `database/schema.sql` while keeping all 4 Phase 1 tables and `v_story_chapters_vi` unchanged
- [x] T002 [P] Update `server/.env.example` with Hybrid Local/Cloud variables (`SERVER_MODE`, `REQUIRE_AUTH_FOR_WRITE`, `CORS_ALLOWED_ORIGINS`, `MYSQL_SSL`, `MYSQL_SSL_REJECT_UNAUTHORIZED`, `MYSQL_ALLOW_PUBLIC_KEY_RETRIEVAL`, `RATE_LIMIT_AUTH_MAX`, `RATE_LIMIT_AUTH_WINDOW_MS`, `TRUST_PROXY`)
- [x] T003 Create shared MySQL & server env configuration builder in `server/src/db-config.js` (removes hardcoded password fallback `'12345678'`, defaults `allowPublicKeyRetrieval: true` on localhost non-TLS MySQL 8, supports `MYSQL_SSL`)
- [x] T004 Update `server/init-db.js` and `server/src/index.js` to load config from `server/src/db-config.js` and log active `SERVER_MODE` + `REQUIRE_AUTH_FOR_WRITE` status on startup

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: Core server hardening, repository methods, REST routes, and extension client/Service Worker primitives that ALL Phase 2 user stories depend on.

**⚠️ CRITICAL**: Complete Phase 2 before starting User Story UI phases (Phase 3–7).

- [x] T005 [P] Create zero-dependency security utility in `server/src/security.js` implementing in-memory IP rate limiter (with periodic pruning & `Retry-After`), configurable CORS origin matcher (`CORS_ALLOWED_ORIGINS` supporting `chrome-extension://*`), and `TRUST_PROXY`-aware client IP extraction
- [x] T006 [P] Extend `server/src/repository.js` with Phase 2 parameterized SQL queries: `deleteSessionByTokenHash`, `deleteAllSessionsForUser`, `pruneExpiredSessions`, `updateUserProfile`, `updateUserPassword`, `getChapterById`, `updateChapter`, `countChapters`, `listStories`, `listResumeReadChapters`, `countReadChapters`, and `deleteReadChapter` (strictly scoped by `user_id`)
- [x] T007 Update `server/src/app.js` to accept optional `serverConfig` (defaulting to Local-compatible defaults), wire new routes (`POST /api/auth/logout`, `POST /api/auth/logout-all`, `PATCH /api/auth/me`, `GET /api/chapters/:id`, `PATCH /api/chapters/:id`, `GET /api/stories`, `GET /api/read-history/resume`, `DELETE /api/read-history/:id`), add `total`/`sort` to `GET /api/chapters` & `GET /api/read-history`, add `auto_login` session issuance on `POST /api/auth/register`, enforce `REQUIRE_AUTH_FOR_WRITE` on chapter mutations, enforce auth rate limiting, and enrich `GET /api/health` with `apiVersion`, `serverMode`, `authRequiredForWrite`
- [x] T008 Wire expired-session cleanup on startup and periodic interval (every 6h, `.unref()`) in `server/src/index.js`
- [x] T009 [P] Extend `src/shared/constants.js` with `STORAGE_KEYS.AUTH_SESSIONS`, Hybrid `DEFAULT_SETTINGS` fields (`dbPreset`, `dbCloudUrl`, `autoTrackReadHistory`), and Phase 2 `ACTIONS` (`AUTH_*`, `HISTORY_*`, `DB_LIST_CHAPTERS`, `DB_LIST_STORIES`, `DB_GET_CHAPTER`, `DB_UPDATE_CHAPTER`, `DB_DELETE_CHAPTER`, `CONTENT_RESUME_POSITION`)
- [x] T010 [P] Extend `src/shared/storage.js` with origin-scoped auth session helpers (`normalizeOriginKey`, `getAuthSessionForUrl`, `saveAuthSessionForUrl`, `clearAuthSessionForUrl`) backed by `STORAGE_KEYS.AUTH_SESSIONS`
- [x] T011 Extend `src/shared/db-client.js` to support optional Bearer `token`, structured `unauthorized: true` flag on HTTP `401`, and Phase 2 API wrappers (`registerAuth`, `loginAuth`, `getAuthMe`, `updateAuthProfile`, `logoutAuth`, `logoutAllAuth`, `listChaptersInDb`, `listStoriesInDb`, `getChapterByIdInDb`, `updateChapterInDb`, `deleteChapterInDb`, `upsertReadHistoryInDb`, `listReadHistoryInDb`, `listResumeHistoryInDb`, `deleteReadHistoryInDb`)
- [x] T012 Update `src/background/service-worker.js` to implement the strict **Guest vs. Member Tier Gate** (`isPhase2MemberActive()` — short-circuiting `DB_LOOKUP_CHAPTER`, `DB_SAVE_CHAPTER`, Manga job DB sync, `HISTORY_*`, and `DB_LIST_*/GET/UPDATE/DELETE` with `{ skipped: true, requiresAuth: true }` when guest so unauthenticated users stay 100% on browser cache with zero DB calls), expose all Phase 2 message handlers with Service-Worker-only Bearer token injection, auto-clear `AUTH_SESSIONS[origin]` on `401` (reverting smoothly to Guest browser cache), and include sanitized `auth: { loggedIn, tier, user, serverOrigin }` without `token` in `GET_STATE_FOR_URL`

**Checkpoint**: Foundation ready — `server/` and `service-worker.js` support all Phase 2 contracts; user stories US1–US5 can now proceed independently or in parallel.

---

## Phase 3: User Story 1 — Tách biệt Chế độ Khách (Cache Trình duyệt) & Cổng Đăng ký / Đăng nhập Thành viên (Priority: P1) 🎯 MVP

**Goal**: Keep unauthenticated users 100% on Phase 1 (v2.1) browser cache with zero DB traffic, while providing a cleanly separated Account & Phase 2 Upgrade entry point (Register/Login/Profile/Logout) in Popup & Options that unlocks Phase 2 upon login.

**Independent Test**: (1) Guest mode: translate 1 Novel & 1 Manga chapter → verify browser cache works identically to v2.1 and 0 DB requests fire. (2) Register/Login in Popup → verify Phase 2 unlocks & session survives reload → edit profile/password in Options → Logout → confirm old token returns `401` and extension returns cleanly to Guest browser cache.

### Tests for User Story 1 ⚠️

> **Write & verify these tests FAIL before finalizing US1 implementation**

- [x] T013 [P] [US1] Extend `createInMemoryRepo()` and add contract tests for `POST /api/auth/register` (`auto_login`), `PATCH /api/auth/me`, `POST /api/auth/logout`, `POST /api/auth/logout-all`, and `401` revocation in `tests/db-server.test.js`
- [x] T014 [P] [US1] Create unit/integration tests in `tests/db-client-phase2.test.js` covering `db-client.js` auth flows, `401` `unauthorized: true` signaling, and the Guest vs. Member Tier gate (`tier: 'guest'` skips DB calls → browser cache only; `tier: 'member'` enables DB + history)

### Implementation for User Story 1

- [x] T015 [P] [US1] Add a cleanly separated Account & Phase 2 status bar (Guest pill "Khách • Cache trình duyệt" vs. Member pill + Server mode badge) and non-intrusive Login/Register drawer to `src/popup/popup.html` and `src/popup/popup.css` (without altering Guest translation controls)
- [x] T016 [US1] Wire Popup Account state rendering, Guest vs. Member view gating, Login/Register/Logout handlers, and `chrome.storage.onChanged` session sync in `src/popup/popup.js`
- [x] T017 [P] [US1] Add multi-section Dashboard navigation shell (`#profiles` always open for Guest & Member; `#library`, `#history`, `#account` clearly labeled as Phase 2 Member tier with clean Guest upgrade/login gate) and **Tài khoản & Bảo mật** markup/styles in `src/options/options.html` and `src/options/options.css`
- [x] T018 [US1] Implement `src/options/account-view.js` (Guest comparison card + Register/Login form, active Member profile summary, edit `display_name`, change password, Logout & Logout All Devices) and mount it from `src/options/options.js`

**Checkpoint**: US1 is independently functional — Guest mode uses browser cache only with zero DB calls, and signing in cleanly activates the Phase 2 Member tier across Popup & Options.

---

## Phase 4: User Story 2 — Tự động Ghi nhận Lịch sử Đọc & "Đọc tiếp" 1 Chạm (Priority: P1) 🎯 MVP

**Goal**: Automatically sync reading history (`user_read_chapters`) with `last_page_index` and `is_completed` for signed-in users, and provide 1-click "Đọc tiếp" (Continue Reading) in Popup & Options.

**Independent Test**: Login → translate/read 1 Manga chapter (pause scroll midway) & 1 Novel chapter → verify `user_read_chapters` records with `chapter_id` linked → click "Đọc tiếp" in Popup opens exact `chapter_url` → delete 1 history row and verify persistence.

### Tests for User Story 2 ⚠️

- [x] T019 [P] [US2] Add HTTP contract tests for `GET /api/read-history` (`total`, `chapter` exact filter), `GET /api/read-history/resume` (grouped latest per story + `chapters_read_count`), and `DELETE /api/read-history/:id` (including cross-user IDOR `404` protection) in `tests/db-server.test.js`
- [x] T020 [P] [US2] Add `db-client.js` integration tests for `upsertReadHistoryInDb`, `listReadHistoryInDb`, `listResumeHistoryInDb`, and `deleteReadHistoryInDb` in `tests/db-client-phase2.test.js`

### Implementation for User Story 2

- [x] T021 [US2] Add non-blocking auto-record reading history hooks inside `src/background/service-worker.js` (`handleDbSaveChapter`, `handleDbLookupChapter`, and `runMangaChapterJob` DB-hit/completion paths) gated on active auth session and `autoTrackReadHistory`
- [x] T022 [P] [US2] Create `src/content/reading-tracker.js` (`window.NovelLens.ReadingTracker`) with passive rAF-throttled + `2500ms`-debounced progress calculation (`lastPageIndex`, `isCompleted >= 85%`) strictly dormant in Guest mode (`!auth.loggedIn`) and honoring `extensionEnabled`, pause flags, and Domain Guard; register it in `manifest.json` before `src/content/content.js`
- [x] T023 [US2] Wire `ReadingTracker` lifecycle (start only when `auth.loggedIn === true`, stop immediately on logout/401, update on SPA chapter navigation and translation completion) inside `src/content/content.js`
- [x] T024 [P] [US2] Add separated **"Đọc tiếp" (Continue Reading)** quick panel/tab (shows Member resume list with `Tất cả / Truyện tranh / Truyện chữ` filter & 1-click open when signed in, or clean Guest login/upgrade card when logged out) in `src/popup/popup.html`, `src/popup/popup.css`, and `src/popup/popup.js`
- [x] T025 [US2] Implement `src/options/history-view.js` (Guest login gate when logged out; Member grouped "Đọc tiếp gần đây" cards + full chronological log table, search/type filter, 1-click open, delete record) and wire it into `src/options/options.js` and `src/options/options.html`

**Checkpoint**: US1 + US2 MVP complete — NovelLens tracks authenticated reading progress automatically across Web Novel & Manga sites with 1-click Continue Reading.

---

## Phase 5: User Story 3 — Kho Quản lý Chapter Đã Lưu trong MySQL DB & Trình Đọc/Sửa Bản Dịch (Priority: P2)

**Goal**: Provide a full Saved Chapter DB Library inside Options Dashboard (`#library`) so users can browse, search, filter, read offline, edit translations (keeping `overlay_data` intact), export `.txt`/`.json`, and delete chapters without opening DBeaver/MySQL Workbench.

**Independent Test**: Open Options `#library` → filter by `novel` and search by title → open chapter detail → edit a translated paragraph and save → verify `GET /api/chapters/lookup` returns the edited text with preserved paragraph hashes → export `.txt` → delete a test chapter.

### Tests for User Story 3 ⚠️

- [x] T026 [P] [US3] Add HTTP contract tests for `GET /api/chapters` (`total`, `sort`, pagination), `GET /api/stories`, `GET /api/chapters/:id`, and `PATCH /api/chapters/:id` (preserving unique key & updating `overlay_data`) in `tests/db-server.test.js`
- [x] T027 [P] [US3] Create unit tests in `tests/chapter-editor-utils.test.js` covering novel paragraph edit round-trip, manga region edit round-trip, fallback plain-content edit, and `.txt`/`.json` export formatting

### Implementation for User Story 3

- [x] T028 [P] [US3] Create pure helper module `src/shared/chapter-editor-utils.js` for safely applying paragraph/region edits to `overlay_data` while regenerating `content` and building downloadable `.txt` / `.json` chapter exports
- [x] T029 [P] [US3] Add **Kho Chapter DB** section markup (stats strip, search/type/website filters, paginated chapter table, story-grouped toggle, and Chapter Reader/Editor modal) in `src/options/options.html` and `src/options/options.css`
- [x] T030 [US3] Implement `src/options/chapter-library-view.js` (Guest login gate when logged out; Member debounced search, filters, pagination, read/edit modal using `chapter-editor-utils.js`, `PATCH /api/chapters/:id` save, `.txt`/`.json` download, open `source_url`, confirmed delete) and register in `src/options/options.js`
- [x] T031 [US3] Add quick shortcut buttons + saved chapter counter badge from Popup (`src/popup/popup.html`, `src/popup/popup.js`) deep-linking directly to `options.html#library` and `options.html#history`

**Checkpoint**: US3 independently functional — users have full visual CRUD, offline reading, editing, and export over `story_chapters`.

---

## Phase 6: User Story 4 — Kiến trúc Hybrid Local-First & Sẵn sàng Triển khai VPS/Cloud (Priority: P2)

**Goal**: Make switching between Local MySQL Bridge and a Cloud VPS server seamless, origin-isolated, and security-hardened (`REQUIRE_AUTH_FOR_WRITE`, CORS allowlist, auth rate limiting, TLS MySQL).

**Independent Test**: Start server with `SERVER_MODE=cloud`, `REQUIRE_AUTH_FOR_WRITE=true`, `CORS_ALLOWED_ORIGINS=chrome-extension://*` → verify `401` on anonymous `POST/PATCH/DELETE /api/chapters` → verify `200` with Bearer token → verify `429` with `Retry-After` after exceeding auth rate limit → switch `dbApiUrl` in Extension settings and verify zero token leakage between origins.

### Tests for User Story 4 ⚠️

- [x] T032 [P] [US4] Add Hybrid security contract tests in `tests/db-server.test.js` covering `GET /api/health` capabilities, `REQUIRE_AUTH_FOR_WRITE=true` guard (`401` anonymous vs `200` authenticated), CORS allowlist blocking disallowed origins, and IP rate limiting (`429` + `Retry-After`)
- [x] T033 [P] [US4] Add origin-scoping unit tests in `tests/db-client-phase2.test.js` verifying `AUTH_SESSIONS` isolates tokens across `http://localhost:3845` vs `https://api.example.com`

### Implementation for User Story 4

- [x] T034 [P] [US4] Upgrade DB settings cards in `src/popup/popup.html`, `src/popup/popup.js` (both Web Novel & Manga settings) and `src/options/account-view.js` with Local vs Cloud URL preset switcher, URL validation, server mode badge (`Local DB` / `Cloud DB`), and inline "Cần đăng nhập để ghi DB" notice when `authRequiredForWrite === true`
- [x] T035 [US4] Handle `dbApiUrl` change in `src/background/service-worker.js` (`SAVE_SETTINGS`) so switching active server URL refreshes origin-scoped auth status and notifies open extension views cleanly without deleting previously saved origin sessions

**Checkpoint**: US4 independently verified — Local default works identically to Phase 1, and Cloud deployment is hardened and 1-click configurable in Extension settings.

---

## Phase 7: User Story 5 — Chỉ báo Trạng thái Đọc & Nhảy Nhanh Vị trí Đọc Dở trên Trang Truyện (Priority: P3)

**Goal**: Surface a discreet Shadow DOM quick-resume control inside the floating toolbar when reopening an unfinished chapter (`is_completed = 0`, `last_page_index > 0`).

**Independent Test**: Save an unfinished Manga history entry (`last_page_index = 10, is_completed = 0`) → reopen chapter URL → verify Shadow DOM floating toolbar displays `"🔖 Tiếp tục ảnh #11"` → click it and confirm smooth scroll to the 11th image.

### Implementation for User Story 5

- [x] T036 [P] [US5] Add discreet quick-resume pill/button (`resumeInfo: { lastPageIndex, storyType }`) and DB-saved status indicator inside Shadow DOM in `src/content/toolbar.js` (hidden completely in Guest mode so Guest toolbar stays identical to v2.1)
- [x] T037 [US5] Implement `scrollToReadingPosition(lastPageIndex, storyType)` in `src/content/reading-tracker.js` and wire `HISTORY_LOOKUP_CURRENT` + `CONTENT_RESUME_POSITION` handler in `src/content/content.js` (activated exclusively when `auth.loggedIn === true`)

**Checkpoint**: All 5 User Stories (`US1`–`US5`) are complete and independently verifiable.

---

## Phase 8: Polish & Cross-Cutting Concerns

**Purpose**: Finalize versioning, documentation, repository hygiene, and automated + manual verification.

- [x] T038 [P] Bump extension version to `2.2.0` in `manifest.json` and `package.json`
- [x] T039 [P] Update `database/HUONG_DAN_MYSQL.md` and `README.md` with Phase 2 feature guide (Account, Reading History, Kho Chapter DB, DBeaver `Alt + X` script execution, and Cloud VPS `.env` deployment)
- [x] T040 [P] Review `.gitignore` to ensure local agent/runtime artifacts (`.specify/feature.json` if transient or credentials, `server/.env`, `node_modules/`) are cleanly handled per project conventions
- [x] T041 Run full automated test suite (`npm test`) and verify 100% pass across all Phase 1 + Phase 2 tests in `< 3s`
- [x] T042 Execute full manual smoke test checklist from `specs/001-phase2-account-history-library/quickstart.md` against live local MySQL (`novellens_db`) and Chrome/Edge MV3 Load Unpacked

---

## Dependencies & Execution Order

### Phase Dependencies

- **Phase 1 (Setup)**: No dependencies — starts immediately.
- **Phase 2 (Foundational)**: Depends on Phase 1 (`T003`–`T004`) — **BLOCKS** all User Stories (`US1`–`US5`).
- **Phase 3 (`US1` Account — P1 MVP)** & **Phase 4 (`US2` Reading History — P1 MVP)**: Start immediately after Phase 2 (`US2` UI uses `US1` login state at runtime, while backend/tracker work can run in parallel).
- **Phase 5 (`US3` Kho Chapter DB — P2)** & **Phase 6 (`US4` Hybrid Settings — P2)**: Start immediately after Phase 2; independent of `US2`.
- **Phase 7 (`US5` In-Page Quick Resume — P3)**: Depends on Phase 4 (`T022` `reading-tracker.js`).
- **Phase 8 (Polish)**: Depends on all desired stories completing.

### Parallel Opportunities

- **Within Phase 1**: `T001` (`database/schema.sql`) and `T002` (`server/.env.example`) run in parallel.
- **Within Phase 2**: Backend (`T005`, `T006`) and Extension shared modules (`T009`, `T010`) run in parallel before wiring `T007`, `T011`, `T012`.
- **Across User Stories (after Phase 2)**:
  - Track A: `US1` (Account UI in Popup & Options)
  - Track B: `US2` (Auto-history hooks + `reading-tracker.js` + History UI)
  - Track C: `US3` (`chapter-editor-utils.js` + Kho Chapter DB view)
  - Track D: `US4` (Hybrid tests + Local/Cloud settings preset)

---

## Implementation Strategy

### MVP First (Phase 1 + Phase 2 + US1 + US2)
1. Complete **Phase 1 (Setup)** + **Phase 2 (Foundational)** (`T001`–`T012`).
2. Complete **Phase 3 (`US1`)** + **Phase 4 (`US2`)** (`T013`–`T025`).
3. **STOP & VALIDATE**: Run `npm test` + manual test login, auto reading history, and 1-click "Đọc tiếp".

### Incremental Delivery (v2.2.0 Complete)
4. Add **Phase 5 (`US3` — Kho Chapter DB)** (`T026`–`T031`) → test offline reader, chapter edit round-trip, export, and delete.
5. Add **Phase 6 (`US4` — Hybrid Local/Cloud)** (`T032`–`T035`) → test `REQUIRE_AUTH_FOR_WRITE`, rate limit, CORS, and origin-scoped tokens.
6. Add **Phase 7 (`US5` — In-Page Quick Resume)** (`T036`–`T037`) → test Shadow DOM resume jump.
7. Run **Phase 8 (Polish)** (`T038`–`T042`) and package release.
