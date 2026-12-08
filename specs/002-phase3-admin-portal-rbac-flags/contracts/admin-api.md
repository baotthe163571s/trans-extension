# HTTP API Contract: NovelLens AI Phase 3 — Admin Portal, RBAC & Feature Flags

**Base URL**: `http://127.0.0.1:3845` (Local) or `https://api.your-domain.com` (Cloud)
**Auth**: `Authorization: Bearer <token>`
**Error Codes**:
- `401 Unauthorized` (`code: "AUTH_REQUIRED"`): Thiếu token, token hết hạn hoặc tài khoản bị khóa.
- `403 Forbidden` (`code: "PERMISSION_DENIED"`): Tài khoản không có quyền yêu cầu.
- `403 Forbidden` (`code: "FEATURE_DISABLED"`): Chức năng đang bị tắt ở tầng Global / Role / Per-User Override (kèm `flag_key` & `reason`).

---

## 1. Member Entitlements Endpoint (Consumed by Extension & Admin Portal)

### `GET /api/me/entitlements`
- **Auth**: Bearer Required
- **Response `200 OK`**:
  ```json
  {
    "ok": true,
    "role": "user",
    "isAdmin": false,
    "permissions": ["chapters.read", "chapters.write", "history.read_own", "history.write_own"],
    "features": {
      "web_novel_translate": { "enabled": true, "source": "global_default" },
      "manga_translate": { "enabled": true, "source": "global_default" },
      "manga_pdf_export": { "enabled": true, "source": "global_default" },
      "db_chapter_sync": { "enabled": true, "source": "global_default" },
      "db_chapter_library_read": { "enabled": true, "source": "global_default" },
      "db_chapter_library_edit": { "enabled": false, "source": "user_override", "reason": "Tạm khóa chỉnh sửa", "expiresAt": null },
      "db_chapter_library_delete": { "enabled": false, "source": "role_default" },
      "reading_history_sync": { "enabled": true, "source": "global_default" },
      "inpage_quick_resume": { "enabled": true, "source": "global_default" },
      "gemini_api_mode": { "enabled": true, "source": "global_default" }
    },
    "resolvedAt": "2026-12-08T10:50:00.000Z"
  }
  ```

---

## 2. Admin Overview (`admin.dashboard.view`)

### `GET /api/admin/overview`
- **Permission**: `admin.dashboard.view`
- **Response `200 OK`**:
  ```json
  {
    "ok": true,
    "stats": {
      "totalUsers": 42,
      "activeUsers": 40,
      "lockedUsers": 2,
      "activeSessions": 15,
      "chapters": { "total": 1240, "manga": 710, "novel": 530 },
      "readHistoryCount": 3890,
      "disabledGlobalFlags": 1
    },
    "recentAuditLogs": [ /* latest 10 audit log rows */ ]
  }
  ```

---

## 3. User Management (`admin.users.manage`)

| Method & Path | Permission | Mô tả |
|---|---|---|
| `GET /api/admin/users?q=&role=&is_active=&limit=25&offset=0` | `admin.users.manage` | Danh sách phân trang user kèm `active_session_count`, `read_chapter_count`, `override_count` |
| `POST /api/admin/users` | `admin.users.manage` | Tạo user mới (`username`, `email`, `password`, `display_name`, `role`) |
| `GET /api/admin/users/:id` | `admin.users.manage` | Chi tiết user + danh sách phiên đang mở + danh sách Per-User Feature Overrides |
| `PATCH /api/admin/users/:id` | `admin.users.manage` | Sửa `display_name`, `role`, `is_active` (khi `is_active: false` tự động thu hồi toàn bộ phiên; kiểm tra Anti-Lockout Guard) |
| `POST /api/admin/users/:id/reset-password` | `admin.users.manage` | Đặt mật khẩu mới (`new_password`) và tùy chọn `revoke_sessions: true` |
| `POST /api/admin/users/:id/revoke-sessions` | `admin.users.manage` | Ép đăng xuất tất cả thiết bị của user |

---

## 4. Roles & Permissions RBAC (`admin.roles.manage`)

| Method & Path | Permission | Mô tả |
|---|---|---|
| `GET /api/admin/roles` | `admin.roles.manage` | Liệt kê tất cả roles, danh mục `permissions` và ma trận `role_permissions` |
| `POST /api/admin/roles` | `admin.roles.manage` | Tạo vai trò tùy chỉnh mới (`code`, `name`, `description`, `permissions: [...]`) |
| `PUT /api/admin/roles/:code/permissions` | `admin.roles.manage` | Cập nhật toàn bộ danh sách `permissions` của role (từ chối sửa role hệ thống `admin`) |
| `DELETE /api/admin/roles/:code` | `admin.roles.manage` | Xóa role tùy chỉnh (`is_system = 0` và không còn user nào đang gắn role đó) |

---

## 5. 3-Layer Feature Flags (`admin.features.manage`)

| Method & Path | Permission | Mô tả |
|---|---|---|
| `GET /api/admin/feature-flags` | `admin.features.manage` | Trả về toàn bộ danh mục `feature_flags`, bảng `role_feature_flags`, và thống kê số user override đang hoạt động |
| `PATCH /api/admin/feature-flags/:flagKey` | `admin.features.manage` | Bật/tắt Global default (`default_enabled: boolean`) hoặc sửa mô tả |
| `PUT /api/admin/roles/:code/features` | `admin.features.manage` | Cấu hình cờ chức năng theo vai trò (`{ flags: { db_chapter_library_edit: true, ... } }`) |
| `GET /api/admin/users/:id/features` | `admin.features.manage` | Xem trạng thái hiệu lực từng cờ của user kèm nguồn gốc (`global_default` / `role_default` / `user_override` / `admin_bypass`) |
| `PUT /api/admin/users/:id/features/:flagKey` | `admin.features.manage` | Tạo hoặc cập nhật Per-User Override (`{ enabled: boolean, reason?: string, expires_at?: ISOString | null }`) |
| `DELETE /api/admin/users/:id/features/:flagKey` | `admin.features.manage` | Xóa Per-User Override để user quay về cấu hình mặc định của Role/Global |

---

## 6. Audit Logs (`admin.audit.view`)

### `GET /api/admin/audit-logs?actor_id=&action=&target_type=&limit=50&offset=0`
- **Permission**: `admin.audit.view`
- **Response `200 OK`**: `{ ok: true, total, count, logs: [{ id, actor_username, action, target_type, target_id, before_json, after_json, ip_address, created_at }] }`

---

## 7. Storage Plans & Unlimited Quota Upgrades (`admin.users.manage`)

| Method & Path | Permission | Mô tả |
|---|---|---|
| `GET /api/admin/plans` | `admin.dashboard.view` | Liệt kê các gói lưu trữ (`standard`: 5 truyện / 150 chap / 10 ngày, `pro`, `unlimited`: `0/0/0`) |
| `PUT /api/admin/plans/:code` | `admin.features.manage` | Tùy chỉnh hạn mức `max_stories`, `max_chapters`, `retention_days` cho từng gói |
| `PUT /api/admin/users/:id/plan` | `admin.users.manage` | Nâng cấp hoặc hạ gói cho 1 user cụ thể (`{ plan_code: 'unlimited', plan_expires_at: null }`) — ghi nhật ký `admin_audit_logs` |

*(Endpoint `GET /api/me/entitlements` bổ sung trường `storagePlan: { code, maxStories, maxChapters, retentionDays, usedStories, usedChapters, expiresAt }` để Extension hiển thị thanh hạn mức hoặc huy hiệu "Không giới hạn" trực tiếp trong Kho Chapter DB.)*
