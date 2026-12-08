# Implementation Plan: NovelLens AI Phase 3 — Admin Web Portal, RBAC & Feature Flags

**Branch**: `002-phase3-admin-portal-rbac-flags` | **Date**: 2026-12-08 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `/specs/002-phase3-admin-portal-rbac-flags/spec.md`

---

## Summary

Phase 3 mở rộng nền tảng Hybrid MySQL Bridge Server của Phase 2 thành một **hệ thống quản trị hoàn chỉnh (Admin Web Portal + RBAC + 3-Layer Feature Flags + Audit Logs)** giúp bạn dễ dàng dựng site quản lý tài khoản, phân quyền chi tiết và bật/tắt chức năng cho từng người dùng hoặc toàn hệ thống:

1. **Database Migration không gián đoạn (`database/migrations/003_rbac_feature_flags.sql`)**: Giữ nguyên dữ liệu Phase 1–2, thêm 6 bảng (`roles`, `permissions`, `role_permissions`, `feature_flags`, `role_feature_flags`, `user_feature_overrides`, `admin_audit_logs`) và nâng `users.role` sang `VARCHAR(32)` hỗ trợ vai trò mở rộng.
2. **Backend Authorization & Entitlements Engine (`server/src/`)**:
   - `server/src/entitlements.js`: Bộ giải quyền & Feature Flag thuần hàm (3 tầng: `Admin Bypass (*)` → `User Override` → `Role Default` → `Global Default`), chống tự khóa Admin (`Anti-Lockout Guard`).
   - `server/src/admin-routes.js`: Toàn bộ REST API `/api/admin/*` + `GET /api/me/entitlements` + tự động ghi `admin_audit_logs`.
   - `server/src/app.js`: Tích hợp Dual Enforcement (`requirePermission` & `requireFeature` ở tầng API) + tùy chọn phục vụ tĩnh `admin-web/` tại `/admin` (`SERVE_ADMIN_UI=true`).
3. **Admin Web Portal (`admin-web/` — Zero-Build Vanilla ES Module SPA)**:
   - Giao diện web quản trị độc lập gồm 5 màn hình: **Đăng nhập Admin**, **Tổng quan hệ thống**, **Quản lý Tài khoản**, **Ma trận Phân quyền RBAC**, **Bảng điều khiển Bật/Tắt Chức năng (Global / Role / Per-User)**, và **Nhật ký Kiểm toán**.
   - Chạy sẵn ngay tại `http://127.0.0.1:3845/admin` (Local) hoặc deploy thành static site riêng trên Cloud (`https://admin.your-domain.com`).
4. **Extension Entitlements Sync (`src/`)**:
   - Đồng bộ `GET /api/me/entitlements` vào `AUTH_SESSIONS[origin]` (TTL 5 phút), tự động ẩn/khóa các nút chức năng đang bị Admin tắt kèm thông báo rõ ràng; giữ nguyên **Chế độ Khách (cache trình duyệt)** hoàn toàn tách biệt không bị ảnh hưởng.

---

## Technical Context

**Language/Version**: JavaScript (ES2022+ ESM) — Node.js `>= 18.0.0` + Vanilla ES Module Admin SPA + Chrome MV3 Extension

**Primary Dependencies**: Giữ nguyên tối giản — `mysql2` (`^3.11.4`) ở server; 0 framework bắt buộc ở `admin-web/` và `src/`

**Storage**: MySQL 5.7 / 8.0+ (`novellens_db`) — 4 bảng Phase 1–2 + 7 bảng Phase 3 (RBAC, Feature Flags, Audit Logs)

**Testing**: `node --test tests/*.test.js` với `createInMemoryRepo()` mở rộng + unit test thuần cho `entitlements.js` & `seed-admin.js`

**Target Platform**: Web Admin Console (mọi trình duyệt Desktop/Mobile) + Local/Cloud VPS Node.js Server + Chromium Extension MV3

**Project Type**: Admin Web Portal + Hybrid API Server + MV3 Extension

**Performance Goals**:
- `GET /api/me/entitlements` p95 `< 40ms` (Local), `< 150ms` (Cloud)
- Admin tables paginated (`limit <= 100`)

**Constraints**:
- Zero-build Admin SPA (hoặc tùy chọn nâng cấp Vite/React sau này mà không đổi 1 dòng API contract nào!)
- 100% parameterized SQL (`?`) + Admin Anti-Lockout Guard + Dual Enforcement (Backend API + Extension UI)
- Chế độ Khách trên Extension không gọi bất kỳ API Phase 3 nào

**Scale/Scope**: Hỗ trợ vận hành từ vài chục đến 10.000+ tài khoản thành viên và hàng chục nghìn chapter trên Cloud VPS.

---

## Constitution Check

| Constitution Principle | Phase 3 Compliance Verification | Status |
|---|---|---|
| **I. Zero-Build & Zero-Framework Simplicity** | `admin-web/` dùng Vanilla ESM + CSS sạch (không bắt buộc build); `server/` giữ nguyên `node:http` + `mysql2` | ✅ PASS |
| **II. Strict Guest vs. Authenticated Separation** | Guest Mode trên Extension tiếp tục dùng cache trình duyệt, 0 phụ thuộc Feature Flags / Admin API | ✅ PASS |
| **III. Security & Credential Isolation** | Admin token xác thực qua Bearer + `role` + `permissions`; khóa user xóa ngay `user_sessions`; 100% SQL parameterized; không hardcode mật khẩu admin (`seed-admin.js` nhận từ CLI/env) | ✅ PASS |
| **IV. Hybrid Local-First, Cloud-Ready** | Phục vụ sẵn tại `/admin` trên Local hoặc deploy `admin-web/` độc lập trên subdomain Cloud qua `CORS_ALLOWED_ORIGINS` | ✅ PASS |
| **V. Canonical Normalization** | Giữ nguyên chuẩn hóa Phase 1–2 cho `story_chapters` & `user_read_chapters` | ✅ PASS |
| **VI. Test-First Contract Verification** | Unit test cho `entitlements.js` + contract test cho mọi `/api/admin/*`, Anti-Lockout Guard, Audit Logs & `403 FEATURE_DISABLED` | ✅ PASS |
| **VII. Host-Page Non-Intrusiveness** | Extension ẩn/tắt mượt nút tính năng bị tắt (VD: `inpage_quick_resume`) trong Shadow DOM, không gây lỗi trang gốc | ✅ PASS |

---

## Project Structure

### Documentation (this feature)

```text
specs/002-phase3-admin-portal-rbac-flags/
├── spec.md                   # User Stories (US1–US5), FR-001..FR-008, SC-001..SC-005
├── plan.md                   # This file — Architecture blueprint & Constitution Check
├── research.md               # Hosting, dual-enforcement & anti-lockout decisions
├── data-model.md             # ER diagram, SQL migration, permission & feature flag catalogs
├── quickstart.md             # Admin bootstrap, migration & Cloud Portal deploy guide
├── contracts/
│   └── admin-api.md          # Complete /api/me/entitlements & /api/admin/* REST contract
└── tasks.md                  # Dependency-ordered Phase 3 implementation tasks
```

### Planned Source Code Layout (Phase 3)

```text
database/
├── schema.sql                                   # [UPDATE] Include Phase 3 RBAC/Flags/Audit DDL + default seed
└── migrations/
    └── 003_rbac_feature_flags.sql               # [NEW] Idempotent upgrade script for existing Phase 2 DBs

server/
├── seed-admin.js                                # [DONE in v2.2.0] CLI tạo/nâng cấp tài khoản admin toàn quyền
├── src/
│   ├── entitlements.js                          # [NEW] Pure 3-layer Feature Flag & RBAC permission resolver
│   ├── admin-routes.js                          # [NEW] /api/admin/* & /api/me/entitlements route handlers + audit logger
│   ├── static-admin.js                          # [NEW] Safe static file server serving admin-web/ at /admin (path-traversal guarded)
│   ├── repository.js                            # [UPDATE] Add RBAC, Feature Flag, User Admin & Audit Log parameterized queries
│   └── app.js                                   # [UPDATE] Mount admin-routes, enforce requireFeature/requirePermission, mount /admin

admin-web/                                       # [NEW] Standalone Zero-Build Admin Web Portal (Local /admin or Cloud static host)
├── index.html                                   # App shell + Login screen + 5-tab sidebar navigation
├── styles.css                                   # Editorial dark admin console theme
└── js/
    ├── api.js                                   # Fetch client (configurable API base URL, Bearer token in sessionStorage/localStorage)
    ├── app.js                                   # Router, auth guard & shared UI helpers
    ├── dashboard-view.js                        # Overview stats & recent audit logs
    ├── users-view.js                            # Paginated user CRUD, lock/unlock, reset password, force logout, per-user feature modal
    ├── roles-view.js                            # Roles & Permission Matrix editor
    ├── features-view.js                         # Global Kill Switches & Role Feature Defaults matrix
    └── audit-view.js                            # Searchable/filterable Admin Audit Log viewer

src/                                             # [UPDATE] Extension Entitlements Integration (Member Tier only)
├── shared/
│   ├── db-client.js                             # Add fetchMyEntitlements()
│   └── storage.js                               # Cache entitlements inside AUTH_SESSIONS[origin] with 5m TTL
├── background/service-worker.js                 # Refresh entitlements on login/status/403 FEATURE_DISABLED & project into GET_STATE_FOR_URL
├── popup/popup.js                               # Respect disabled feature flags gracefully with Admin notice
├── options/options.js & *-view.js               # Respect feature flags (e.g. hide/lock Edit or Delete in Kho Chapter DB)
└── content/content.js                           # Respect inpage_quick_resume / reading_history_sync flags

tests/
├── entitlements.test.js                         # [NEW] Unit tests for 3-layer feature precedence, expiry, admin bypass
└── admin-api.test.js                            # [NEW] Contract tests for all /api/admin/* routes, RBAC 403, Anti-Lockout, Audit Logs
```

---

## Complexity Tracking

> No Constitution violations. Admin Portal stays zero-build Vanilla ESM by default, while clean REST separation in `contracts/admin-api.md` allows swapping `admin-web/` to React/Next.js/Vue anytime in the future with zero backend changes.
