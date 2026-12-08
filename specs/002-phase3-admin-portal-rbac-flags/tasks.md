---
description: "Executable roadmap task list for NovelLens AI Phase 3 (Admin Web Portal, RBAC & 3-Layer Feature Flags)"
---

# Tasks: NovelLens AI Phase 3 — Admin Web Portal, Phân quyền RBAC & Bật/Tắt Chức năng Người dùng

**Input**: Design documents from `/specs/002-phase3-admin-portal-rbac-flags/`

**Prerequisites**: `spec.md`, `plan.md`, `research.md`, `data-model.md`, `contracts/admin-api.md`, `quickstart.md`

---

## Phase 1: Setup & Schema Migration

- [x] T001 Create repeatable secret-free Admin bootstrap CLI `server/seed-admin.js` + `npm run seed-admin` script in `server/package.json` and document in `server/.env.example` *(Done early in v2.2.0!)*
- [ ] T002 Create idempotent migration `database/migrations/003_rbac_feature_flags.sql` and sync `database/schema.sql` with `roles`, `permissions`, `role_permissions`, `feature_flags`, `role_feature_flags`, `user_feature_overrides`, `admin_audit_logs`, default seed rows, and `users.role VARCHAR(32)` upgrade
- [ ] T003 [P] Add `SERVE_ADMIN_UI` and `ENTITLEMENTS_CACHE_TTL_MS` options to `server/src/db-config.js` and `server/.env.example`

---

## Phase 2: Foundational — RBAC & 3-Layer Feature Flag Engine (Blocks All Stories)

- [ ] T004 [P] Create pure entitlements resolver `server/src/entitlements.js` (`resolveEffectiveEntitlements`, `hasPermission`, `isFeatureEnabled`) implementing 3-layer precedence (`admin_bypass` → `user_override` with expiry → `role_default` → `global_default`)
- [ ] T005 [P] Extend `server/src/repository.js` with parameterized SQL queries for roles, permissions, feature flags, role feature defaults, user feature overrides, admin user listing/stats, Anti-Lockout count (`countActiveAdmins`), atomic user lock + session revocation, and `admin_audit_logs` insert/list
- [ ] T006 Create `server/src/admin-routes.js` implementing `GET /api/me/entitlements`, `GET /api/admin/overview`, `/api/admin/users*`, `/api/admin/roles*`, `/api/admin/feature-flags*`, `/api/admin/users/:id/features*`, `/api/admin/audit-logs`, Anti-Lockout guard, and automatic audit logging
- [ ] T007 [P] Create path-traversal-safe static handler `server/src/static-admin.js` to serve `admin-web/` under `/admin` when `SERVE_ADMIN_UI=true`
- [ ] T008 Wire `admin-routes.js`, `static-admin.js`, and API-level `requireFeature` / `requirePermission` enforcement (`403` with `FEATURE_DISABLED` / `PERMISSION_DENIED`) into `server/src/app.js`

---

## Phase 3: User Story 1 — Admin Login & System Overview Dashboard (Priority: P1) 🎯 MVP

- [ ] T009 [P] [US1] Write unit tests for `server/src/entitlements.js` in `tests/entitlements.test.js` and admin auth/overview contract tests (`403` for regular `user`, `200` for `admin`) in `tests/admin-api.test.js`
- [ ] T010 [P] [US1] Scaffold `admin-web/index.html`, `admin-web/styles.css`, `admin-web/js/api.js`, and `admin-web/js/app.js` (Admin login gate, configurable API base URL, sidebar nav, session logout)
- [ ] T011 [US1] Implement `admin-web/js/dashboard-view.js` rendering system KPI cards (users, active sessions, manga/novel chapters, disabled flags) and recent audit log feed

---

## Phase 4: User Story 2 — Quản lý Tài khoản Người dùng (Priority: P1) 🎯 MVP

- [ ] T012 [P] [US2] Add contract tests in `tests/admin-api.test.js` for user list/filter, create user, lock user + instant session revocation (`401` on old token), password reset, and Anti-Lockout guard (`400` on last active admin)
- [ ] T013 [US2] Implement `admin-web/js/users-view.js` (paginated user table, search/role/status filters, Create User modal, Edit Role / Lock / Unlock / Force Logout / Reset Password controls)

---

## Phase 5: User Story 4 — Bật/Tắt Chức năng 3 Tầng & Đồng bộ xuống Extension (Priority: P1) 🎯 MVP

- [ ] T014 [P] [US4] Add contract tests in `tests/admin-api.test.js` for Global Kill Switch, Role Feature Default, Per-User Override (including `expires_at`), Admin Bypass, and API `403 FEATURE_DISABLED` enforcement
- [ ] T015 [US4] Implement `admin-web/js/features-view.js` (Global Kill Switch toggles + Role Feature Matrix) and Per-User Feature Override drawer inside `admin-web/js/users-view.js` (toggle + reason + optional expiry date + reset to default)
- [ ] T016 [P] [US4] Extend `src/shared/db-client.js` (`fetchMyEntitlements`) and `src/shared/storage.js` (store `entitlements` with 5m TTL inside `AUTH_SESSIONS[origin]`)
- [ ] T017 [US4] Update `src/background/service-worker.js`, `src/popup/popup.js`, `src/options/*.js`, and `src/content/content.js` to sync entitlements for logged-in Members, disable/annotate UI controls turned off by Admin, and handle `403 FEATURE_DISABLED` gracefully (zero changes to Guest Mode)

---

## Phase 6: User Story 3 — Ma trận Phân quyền RBAC (Priority: P2)

- [ ] T018 [P] [US3] Add RBAC contract tests in `tests/admin-api.test.js` (create custom role, update permission matrix, `moderator` edits chapters but gets `403` on `/api/admin/users`, block modifying system `admin` role)
- [ ] T019 [US3] Implement `admin-web/js/roles-view.js` (Roles list, Create Custom Role form, interactive Permission Matrix checkboxes grouped by module)

---

## Phase 7: User Story 5 & User Story 6 — Nhật ký Kiểm toán & Gói Nâng cấp Lưu trữ Không giới hạn (Priority: P2–P3)

- [ ] T020 [P] [US5] Add audit log verification tests in `tests/admin-api.test.js` asserting `before_json`/`after_json` capture on user lock, role change, plan upgrade, and feature override
- [ ] T021 [US5] Implement `admin-web/js/audit-view.js` (filterable Audit Log table with expandable before/after JSON diff viewer)
- [ ] T022 [P] [US6] Add `storage_plans` (`standard` 5/150/10d → `pro` → `unlimited` 0/0/0) + `users.plan_code`/`plan_expires_at` + `story_chapters.owner_user_id`/`is_pinned` to migration `003_rbac_feature_flags.sql`, per-user quota resolution in `server/src/entitlements.js`, and `/api/admin/plans` + `/api/admin/users/:id/plan` routes in `server/src/admin-routes.js`
- [ ] T023 [US6] Add Storage Plan Upgrade selector in `admin-web/js/users-view.js` & quota/unlimited badge sync in Extension Kho Chapter DB (`chapter-library-view.js`), plus automated tests in `tests/admin-api.test.js`

---

## Phase 8: Polish & Release Verification

- [ ] T024 [P] Update `database/HUONG_DAN_MYSQL.md` and `README.md` with Admin Portal guide, Storage Plans & Cloud deployment instructions
- [ ] T025 Bump version to `2.3.0` (`manifest.json`, `package.json`), run full `npm test`, and execute manual end-to-end verification on `/admin` + Chrome Extension
