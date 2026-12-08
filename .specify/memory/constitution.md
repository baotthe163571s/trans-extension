# NovelLens AI Constitution

## Core Principles

### I. Zero-Build Extension & Zero-Framework Backend Simplicity
- The browser extension (`src/`, `manifest.json`) MUST remain **zero-build Vanilla JavaScript (ES Modules)** loadable directly via Chrome/Edge **Load unpacked** (Manifest V3) without bundlers, transpilers, or frontend frameworks.
- The Bridge API Server (`server/`) MUST remain lightweight **Node.js 18+ ESM** built on `node:http`, `node:crypto`, and `mysql2/promise`, keeping runtime dependencies minimal (no heavy web frameworks or ORMs) so local installation stays fast and reliable.
- UI injected into third-party reading websites MUST stay vanilla DOM with Shadow DOM isolation.

### II. Strict Guest vs. Authenticated Tier Separation & Offline Resilience (NON-NEGOTIABLE)
- **Guest Mode (Unauthenticated / No Account Required)**:
  - MUST retain 100% of Phase 1 (v2.1) reading & translation capabilities (0-API Gemini Web Mode, optional Gemini API, Web Novel Replace/Bilingual, Manga Auto-Slicer + Live Canvas + offline PDF export, local Context Profiles).
  - MUST rely **exclusively on browser cache** (`chrome.storage.local`: `TRANSLATION_CACHE` + 5-chapter `MANGA_CHAPTER_CACHE`) and MUST NOT execute MySQL DB reads/writes (`story_chapters`, `user_read_chapters`) or display blocking login prompts during reading.
- **Authenticated Mode (Registered / Logged-In Member — Phase 2 Upgrade Tier)**:
  - Unlocks all Phase 2 DB-backed capabilities as a cleanly separated upgrade layer: unlimited MySQL DB chapter storage & direct overlay (`story_chapters`), automatic reading history & progress tracking (`user_read_chapters`), 1-click "Đọc tiếp" (Continue Reading), Saved Chapter DB Library (browse/read/edit/export/delete), and in-page quick-resume.
- **Graceful Offline Degradation**:
  - Even when logged in, if the MySQL Bridge Server is stopped or unreachable, every DB lookup/save/history call MUST enforce bounded timeouts (`<= 3s` lookups, `<= 6s` saves) and fall back transparently to browser cache + normal translation without crashing or blocking the reader.

### III. Service-Worker-Only Network & Credential Isolation (NON-NEGOTIABLE)
- Content scripts (`src/content/*`) MUST NEVER call `dbApiUrl` directly and MUST NEVER read or store authentication tokens; all HTTP requests to the Bridge API Server MUST be routed through `src/background/service-worker.js` via `src/shared/db-client.js` (avoiding Mixed Content, Private Network Access blocks, and host-page token exfiltration).
- Session bearer tokens MUST be stored exclusively in `chrome.storage.local` scoped to the normalized `dbApiUrl` origin, and MUST be cleared immediately on logout or `401 Unauthorized` responses.
- Backend security MUST strictly enforce:
  - Password hashing via `crypto.scrypt` (random salt) verified with `crypto.timingSafeEqual`.
  - Session tokens stored only as SHA-256 hashes (`user_sessions.token_hash`), never plaintext.
  - 100% parameterized SQL queries (`?` placeholders) — zero string interpolation of user input into SQL.
  - Zero secret defaults committed to source code (credentials come solely from `.env` / environment variables).

### IV. Hybrid Local-First, Cloud-Ready Architecture
- The system MUST work out of the box on `http://127.0.0.1:3845` backed by local MySQL (`novellens_db`) for personal use once the user signs in to activate Phase 2 features.
- The exact same server codebase and extension client MUST transition cleanly to a shared HTTPS VPS/Cloud deployment purely via environment variables (`HOST`, `PORT`, `MYSQL_SSL`, `CORS_ALLOWED_ORIGINS`, `REQUIRE_AUTH_FOR_WRITE`, `RATE_LIMIT_*`) and updating `dbApiUrl` in extension settings — with zero extension code changes.
- `GET /api/health` MUST advertise server capabilities (`serverMode`, `authRequiredForWrite`, `apiVersion`) so extension UI adapts automatically between Local and Cloud modes.

### V. Canonical Normalization & Deterministic Deduplication
- Story identity across `story_chapters` and `user_read_chapters` is canonically `(story_name, chapter, website, story_type)` normalized by `sanitizeStoryName`, `normalizeChapter`, `normalizeWebsite`, and `normalizeStoryType`.
- Normalization logic in `src/shared/story-metadata.js` and `server/src/sanitize.js` MUST stay semantically identical and covered by shared edge-case tests (Vietnamese diacritics, CJK/Hangul chapter markers, decimal chapters, `www.` stripping).
- Duplicate saves MUST upsert atomically via MySQL `UNIQUE KEY` constraints rather than creating duplicate rows.

### VI. Test-First Contract & Integration Verification (NON-NEGOTIABLE)
- Every new API endpoint, repository method, `db-client.js` method, and pure state/helper module MUST have automated tests under `tests/*.test.js` using Node's built-in `node:test` runner (`npm test`).
- HTTP server and `db-client` integration tests MUST run against a faithful in-memory repository double (`createInMemoryRepo`) so the full test suite passes in under 2 seconds without requiring a running MySQL daemon.
- No phase or user story is considered complete until `npm test` passes with zero regressions across all existing and new tests.

### VII. Host-Page Non-Intrusiveness & Shadow DOM Isolation
- Any visual element rendered onto story pages (floating toolbar, DB-hit badge, resume-reading prompt, progress indicator) MUST live inside Shadow DOM (`:host { all: initial; }`) so host CSS never breaks NovelLens UI and NovelLens CSS never mutates host layouts or dark themes.
- Automatic background tracking (reading history / scroll progress) MUST obey `extensionEnabled`, `webNovelPaused` / `mangaPaused`, and Domain Change Guard settings, and MUST debounce scroll/page updates to avoid unnecessary network chatter.

## Technical & Platform Constraints

- **Extension Platform**: Chrome / Edge / Brave / Cốc Cốc — Manifest V3 (`manifest.json`), Vanilla ES Modules (`"type": "module"`).
- **Backend Runtime**: Node.js `>= 18.0.0`, ESM, `mysql2` (`^3.11.4`), zero external web framework.
- **Database**: MySQL 5.7 / 8.0+ (`novellens_db`, `utf8mb4` / `utf8mb4_unicode_ci`, InnoDB `ROW_FORMAT=DYNAMIC`), schema managed cleanly via `database/schema.sql` (compatible with MySQL Workbench, DBeaver, and `server/init-db.js`).
- **UI Language**: Vietnamese-first user-facing copy (`lang="vi"`), clear actionable error messages for offline/auth states, accessible keyboard and responsive controls within Chrome Popup (`~380px` width) and full-page Options Dashboard.
- **Performance Targets**:
  - `GET /api/chapters/lookup` and `GET /api/read-history` p95 `< 100ms` on local MySQL (`< 400ms` on Cloud).
  - Reading-progress tracking debounce `>= 2500ms` so scrolling generates zero jank (`0` synchronous layout thrashing).
  - Paginated DB Library queries capped at `limit <= 200`, omitting heavy `overlay_data` blobs in list endpoints.

## Development Workflow & Quality Gates

- **Spec-Driven Delivery**: All Phase 2+ features follow GitHub Spec Kit flow: `constitution.md` → `spec.md` → `plan.md` (+ `research.md`, `data-model.md`, `contracts/`, `quickstart.md`) → `tasks.md` → incremental story-by-story implementation.
- **Independent Vertical Slices**: Every User Story in `spec.md` MUST be independently testable and deployable (MVP-first).
- **Pre-Merge Gates**:
  1. `npm test` passes 100% (unit + HTTP contract + DB-client integration tests).
  2. `database/schema.sql` remains idempotent (`CREATE ... IF NOT EXISTS`, `CREATE OR REPLACE VIEW`) and backward-compatible with existing Phase 1 `novellens_db` instances.
  3. Manual smoke verification on Chrome/Edge (`chrome://extensions` Reload → Popup + Options + 1 Web Novel tab + 1 Manga tab + Local Bridge Server).
  4. Never commit `server/.env`, `node_modules/`, or user credentials.

## Governance

- This Constitution supersedes ad-hoc implementation choices across both `src/` (Extension) and `server/` + `database/` (Backend).
- Any deviation (e.g., adding a new npm dependency, storing credentials differently, or breaking a Phase 1 API contract) MUST be explicitly justified in the feature's `plan.md` under **Complexity Tracking** before implementation.
- Amendments require updating this file, incrementing the version semantically (`MAJOR.MINOR.PATCH`), and verifying existing active specs remain compliant.

**Version**: 1.1.0 | **Ratified**: 2026-12-08 | **Last Amended**: 2026-12-08
