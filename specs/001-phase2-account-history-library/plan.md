# Implementation Plan: NovelLens AI Phase 2 — Tài khoản, Lịch sử đọc, Kho Chapter DB & Kiến trúc Hybrid

**Branch**: `001-phase2-account-history-library` | **Date**: 2026-12-08 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `/specs/001-phase2-account-history-library/spec.md`

---

## Summary

Phase 2 cleanly separates NovelLens AI into **two distinct product tiers** while preserving 100% of Phase 1's 0-API, zero-build, local-first simplicity:
- **Chế độ Khách (Không cần tài khoản — Core v2.1)**: Giữ trọn vẹn toàn bộ chức năng đọc/dịch như phiên bản trước, **chỉ lưu cache ở trình duyệt** (`chrome.storage.local`), 0 gọi MySQL DB, 0 popup ép đăng nhập.
- **Chế độ Thành viên (Đăng ký / Đăng nhập — Nâng cấp Phase 2)**: Tách biệt rõ thành gói nâng cấp cho người dùng đăng nhập, mở khóa đồng bộ & đắp trực tiếp chapter vĩnh viễn trên MySQL (`story_chapters`), tự động lưu lịch sử đọc & tiến độ (`user_read_chapters`), **"Đọc tiếp" 1 chạm**, **Kho Quản lý Chapter DB** (duyệt/đọc/sửa/xuất/xóa), và nhảy nhanh vị trí đọc dở trên thanh nổi Shadow DOM.

Kế hoạch kỹ thuật gồm 3 tầng:
1. **Backend Hybrid Hardening & Full Phase 2 API (`server/`)**: Complete the missing endpoints on top of existing `novellens_db` tables (`POST /api/auth/logout`, `/api/auth/logout-all`, `PATCH /api/auth/me`, `GET/PATCH /api/chapters/:id`, `GET /api/stories`, `GET /api/read-history/resume`, `DELETE /api/read-history/:id`, pagination `total` counts) plus zero-dependency Hybrid security (`server/src/security.js`: IP rate limiting on auth, configurable CORS allowlist, `REQUIRE_AUTH_FOR_WRITE` toggle, expired-session cleanup, `MYSQL_SSL` & `MYSQL_ALLOW_PUBLIC_KEY_RETRIEVAL` via `server/src/db-config.js`, capability reporting on `GET /api/health`).
2. **Service-Worker-Isolated Client & Strict Guest/Member Gate (`src/shared/`, `src/background/`)**: Extend `db-client.js`, `storage.js`, `constants.js`, and `service-worker.js` with origin-scoped auth sessions (`STORAGE_KEYS.AUTH_SESSIONS`), a single deterministic **Guest vs. Member gate** (zero DB calls when guest; full DB sync + history + library when logged in with automatic `401` fallback to Guest browser cache).
3. **Separated Extension UI (`src/popup/`, `src/options/`, `src/content/`)**:
   - **Popup**: Keeps Guest Web Novel & Manga screens clean and identical to v2.1; adds a separated Account & Phase 2 area (compact Account bar + Login/Register drawer, **"Đọc tiếp"** Continue Reading quick list when logged in or non-intrusive Upgrade/Login card when guest, Local/Cloud preset selector, deep-link shortcuts into Options).
   - **Options Dashboard**: Modular 4-section Vanilla ES Module SPA (`Hồ sơ Ngữ cảnh` always available for Guest & Member; `Kho Chapter DB`, `Lịch sử đọc`, and `Tài khoản & Máy chủ Hybrid` cleanly separated and unlocked upon Member login).
   - **Content Script (`reading-tracker.js` + `toolbar.js`)**: Dormant in Guest Mode (zero overhead); when logged in, runs debounced (`>= 2.5s`) reading progress tracking and Shadow DOM `"🔖 Tiếp tục vị trí cũ (#N)"` quick-resume control.

---

## Technical Context

**Language/Version**: JavaScript (ES2022+ ESM) — Chrome/Edge Extension MV3 (zero build) & Node.js `>= 18.0.0` (server)

**Primary Dependencies**:
- Extension: Zero runtime dependencies (native Chrome Extension MV3 APIs + Vanilla DOM / Shadow DOM)
- Server: `mysql2` (`^3.11.4`) + Node.js built-ins (`node:http`, `node:crypto`, `node:fs`, `node:path`)

**Storage**:
- Relational DB: MySQL 5.7 / 8.0+ (`novellens_db`, `utf8mb4_unicode_ci`) — 4 existing tables (`story_chapters`, `users`, `user_sessions`, `user_read_chapters`) + 2 views (`v_story_chapters_vi`, `v_user_read_history_vi`)
- Extension local persistence: `chrome.storage.local` (`SETTINGS`, `NOVELS`, `SITE_BINDINGS`, `TRANSLATION_CACHE`, `MANGA_CHAPTER_CACHE`, `AUTH_SESSIONS`)

**Testing**: Node.js built-in test runner (`npm test` → `node --test tests/*.test.js`) with `createInMemoryRepo()` HTTP integration doubles and pure unit tests (no live MySQL daemon required for CI)

**Target Platform**: Chromium browsers (Chrome / Edge / Brave / Cốc Cốc MV3) + Windows/Linux/macOS Node.js Bridge Server (Local desktop or VPS/Cloud behind Nginx/Caddy/Cloudflare)

**Project Type**: Browser Extension (MV3) + Local/Hybrid HTTP Bridge API Server

**Performance Goals**:
- `GET /api/chapters` & `GET /api/read-history/resume` p95 `< 100ms` local (`< 400ms` cloud) on 1,000+ chapters
- Zero scroll jank: reading progress tracking throttled via rAF + `2500ms` debounce, zero forced reflow loops
- `npm test` full suite `< 3s`

**Constraints**:
- Zero bundler / zero build step for extension (`Load unpacked` works immediately)
- Content scripts never touch `dbApiUrl` or Bearer tokens (Service Worker boundary)
- 100% backward-compatible with Phase 1 (`v2.1`) local MySQL schema, settings, and guest workflows
- Graceful offline fallback (`<= 3s` timeout) when DB server is not running

**Scale/Scope**: Single-user local DB (1k–20k chapters) up to small-group/community Cloud VPS (100–5,000 users, 50k+ chapters)

---

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

| Constitution Principle | Pre-Research Gate | Post-Design Verification | Status |
|---|---|---|---|
| **I. Zero-Build Extension & Zero-Framework Backend** | No bundler or Express/ORM planned | Extension split into native ESM files under `src/options/` & `src/content/reading-tracker.js`; server adds pure JS `security.js` & `db-config.js` using Node built-ins only | ✅ PASS |
| **II. Strict Guest vs. Authenticated Tier Separation & Offline Resilience** | Guests use browser cache only (0 DB calls); members unlock Phase 2 DB tier with offline cache fallback | Single `isPhase2MemberActive()` gate in `service-worker.js` short-circuits all DB/history calls when logged out; UI cleanly separates Guest core vs. Member Phase 2; `db-client.js` enforces 2.5s–6s timeouts with transparent fallback to browser cache | ✅ PASS |
| **III. Service-Worker-Only Network & Credential Isolation** | No tokens in content scripts or host `localStorage`; parameterized SQL; `scrypt` + SHA-256 | `AUTH_SESSIONS` lives exclusively in `chrome.storage.local` keyed by origin; `GET_STATE_FOR_URL` strips `token`; all new SQL queries use `?` placeholders; hardcoded password fallback removed | ✅ PASS |
| **IV. Hybrid Local-First, Cloud-Ready** | Same codebase for Local & Cloud via env vars | `SERVER_MODE`, `REQUIRE_AUTH_FOR_WRITE`, `CORS_ALLOWED_ORIGINS`, `MYSQL_SSL`, `MYSQL_ALLOW_PUBLIC_KEY_RETRIEVAL`, `RATE_LIMIT_*`, `TRUST_PROXY`, and `/api/health` capability flags designed | ✅ PASS |
| **V. Canonical Normalization & Deduplication** | Preserve `(story_name, chapter, website, story_type)` | Reuses `sanitize.js` & `story-metadata.js` verbatim; `PATCH /api/chapters/:id` keeps unique key intact and preserves `overlay_data` hashes/bboxes | ✅ PASS |
| **VI. Test-First Contract & Integration Verification** | Every new route/client/helper tested in `node:test` | Dedicated test plans for `tests/db-server.test.js`, `tests/db-client-phase2.test.js`, and `tests/chapter-editor-utils.test.js` using `createInMemoryRepo()` | ✅ PASS |
| **VII. Host-Page Non-Intrusiveness & Shadow DOM** | Any in-page UI inside Shadow DOM; respect pause/guard | Quick-resume badge renders solely inside `toolbar.js` Shadow DOM; `reading-tracker.js` gates on `extensionEnabled`, pause switches, and Domain Guard | ✅ PASS |

**Gate Result**: All 7 Constitutional Principles PASSED with zero violations.

---

## Project Structure

### Documentation (this feature)

```text
specs/001-phase2-account-history-library/
├── spec.md                            # Feature specification (US1–US5, FR-001..FR-020, SC-001..SC-007)
├── plan.md                            # This file — Technical blueprint & Constitution gate
├── research.md                        # Phase 0 architectural research & codebase gap audit
├── data-model.md                      # MySQL ER diagram, JSON overlay invariants, chrome.storage schema
├── quickstart.md                      # Local + Cloud VPS setup & end-to-end verification guide
├── contracts/
│   ├── api.md                         # Hybrid REST HTTP API contract (v2.0)
│   └── extension-messages.md          # MV3 chrome.runtime & content script message contract
└── tasks.md                           # Dependency-ordered, parallel-marked implementation tasks
```

### Source Code (repository root)

```text
database/
├── schema.sql                         # [UPDATE] Add idempotent v_user_read_history_vi view (keep 4 tables backward-compatible)
└── HUONG_DAN_MYSQL.md                 # [UPDATE] Document Phase 2 endpoints, DBeaver tips & Cloud/VPS .env setup

server/
├── .env.example                       # [UPDATE] Add Hybrid env vars (SERVER_MODE, REQUIRE_AUTH_FOR_WRITE, CORS, SSL, RATE_LIMIT, TRUST_PROXY)
├── init-db.js                         # [UPDATE] Use shared db-config.js (supports MYSQL_SSL & allowPublicKeyRetrieval)
└── src/
    ├── db-config.js                   # [NEW] Shared MySQL pool/connection config + env parser (removes hardcoded password)
    ├── security.js                    # [NEW] Zero-dep IP rate limiter, CORS origin matcher, client IP extractor (TRUST_PROXY)
    ├── sanitize.js                    # [KEEP/MINOR] Existing normalization + scrypt/sha256 crypto helpers
    ├── repository.js                  # [UPDATE] Add logout/logoutAll/pruneExpiredSessions/updateUser/getChapterById/updateChapter/countChapters/listStories/listResumeHistory/deleteReadChapter
    ├── app.js                         # [UPDATE] Wire new routes, Hybrid write-auth guard, rate limit, CORS allowlist, enriched /api/health
    └── index.js                       # [UPDATE] Use db-config.js, schedule expired-session cleanup, log server mode

src/
├── shared/
│   ├── constants.js                   # [UPDATE] Add AUTH_SESSIONS storage key, Hybrid settings defaults, Phase 2 ACTIONS
│   ├── storage.js                     # [UPDATE] Add origin-scoped auth session helpers (getAuthSession, saveAuthSession, clearAuthSession)
│   ├── db-client.js                   # [UPDATE] Add auth, read-history, chapter library CRUD & stories API methods with Bearer auth + 401 flag
│   └── chapter-editor-utils.js        # [NEW] Pure helpers to edit novel/manga overlay_data safely & export chapter .txt/.json
├── background/
│   └── service-worker.js              # [UPDATE] Add Auth/History/Library message handlers, auto-clear 401 session, auto-record read history hooks
├── content/
│   ├── reading-tracker.js             # [NEW] Debounced scroll progress tracker (last_page_index, is_completed) & smooth scroll-to-index helper
│   ├── toolbar.js                     # [UPDATE] Shadow DOM quick-resume badge ("🔖 Tiếp tục vị trí cũ (#N)") + DB status pill
│   └── content.js                     # [UPDATE] Wire ReadingTracker & quick-resume lookup/jump on chapter load
├── popup/
│   ├── popup.html                     # [UPDATE] Compact Account bar, inline Login/Register drawer, "Đọc tiếp" view, Local/Cloud preset toggle, Options deep links
│   ├── popup.css                      # [UPDATE] Styles for account bar, auth drawer, resume cards, server mode badges
│   └── popup.js                       # [UPDATE] Auth state sync, login/register/logout handlers, Continue Reading loader, Hybrid URL preset logic
└── options/
    ├── options.html                   # [UPDATE] 4-section Dashboard navigation (#profiles, #library, #history, #account) + Chapter Reader/Editor modal
    ├── options.css                    # [UPDATE] Dashboard navigation, data table, pagination, chapter editor modal, account/history cards
    ├── options.js                     # [UPDATE] Section router (#hash), shared state/auth sync, existing Context Profiles editor
    ├── chapter-library-view.js        # [NEW] Kho Chapter DB view (filters, pagination, reader/editor modal, export, delete)
    ├── history-view.js                # [NEW] Lịch sử đọc view (Continue Reading grouped + full list, filter, open, delete)
    └── account-view.js                # [NEW] Tài khoản & Máy chủ Hybrid view (login/register, edit profile/password, logout/logout-all, Local/Cloud test)

manifest.json                          # [UPDATE] Register src/content/reading-tracker.js in content_scripts & bump version to 2.2.0

tests/
├── db-server.test.js                  # [UPDATE] Expand in-memory repo + tests for logout, profile update, chapter get/patch/stories, resume/delete history, rate limit, REQUIRE_AUTH_FOR_WRITE, CORS
├── db-client-phase2.test.js           # [NEW] Contract & error-handling tests for new db-client.js methods, 401 handling, origin normalization
└── chapter-editor-utils.test.js       # [NEW] Unit tests for novel/manga overlay editing round-trip, export formatting & session scoping helpers
```

**Structure Decision**: Retain NovelLens AI's dual-root architecture (`src/` MV3 Extension + `server/` Node.js Bridge Server + `database/` SQL + `tests/` Node test suite). New UI complexity in Options is decomposed into 3 focused ES modules (`chapter-library-view.js`, `history-view.js`, `account-view.js`) and in Content Scripts into `reading-tracker.js`, preventing existing files from growing monolithic while staying 100% zero-build.

---

## Phased Rollout Strategy

1. **Milestone A — Foundational Backend & Hybrid Security (Blocks all UI)**:
   - Shared `db-config.js`, `security.js`, extended `repository.js` & `app.js`, idempotent `v_user_read_history_vi`, updated `server/.env.example`, and comprehensive backend tests passing `npm test`.
2. **Milestone B — Extension Shared Client & Service Worker Bridge (Blocks UI stories)**:
   - `constants.js`, `storage.js` (origin-scoped `AUTH_SESSIONS`), `db-client.js` (all Phase 2 methods), `chapter-editor-utils.js`, and `service-worker.js` message handlers + auto-`401` cleanup.
3. **Milestone C — MVP Delivery (US1 Account + US2 Reading History)**:
   - Popup Account bar + Login/Register + "Đọc tiếp" panel, Options Account & History views, automatic read-history recording on translate/DB-hit, and `reading-tracker.js` progress syncing.
4. **Milestone D — Full Library & Hybrid UX (US3 Kho Chapter DB + US4 Hybrid Settings)**:
   - Options Kho Chapter DB view (browse/search/filter/read/edit/export/delete), Popup Local/Cloud preset selector & auth-required banner.
5. **Milestone E — In-Page Quick Resume & Polish (US5 + Hardening)**:
   - Shadow DOM quick-resume control in `toolbar.js`, `manifest.json` v2.2.0 update, full documentation refresh (`HUONG_DAN_MYSQL.md`, `README.md`), and full smoke test pass.

---

## Complexity Tracking

> No Constitution violations exist. Zero extra npm packages, zero build tools, and zero breaking database migrations are introduced.
