# Data Model: NovelLens AI Phase 3 — RBAC, Feature Flags & Admin Audit Logs

**Feature**: `002-phase3-admin-portal-rbac-flags` | **Date**: 2026-12-08

---

## 1. Relational Schema Extension (`novellens_db`)

Mở rộng hoàn toàn tương thích ngược trên 4 bảng hiện có của Phase 1–2 (`story_chapters`, `users`, `user_sessions`, `user_read_chapters`).

```mermaid
erDiagram
    roles ||--o{ users : "assigned to"
    roles ||--o{ role_permissions : "grants"
    permissions ||--o{ role_permissions : "mapped in"
    roles ||--o{ role_feature_flags : "defaults"
    feature_flags ||--o{ role_feature_flags : "configured per role"
    users ||--o{ user_feature_overrides : "has overrides"
    feature_flags ||--o{ user_feature_overrides : "overridden for user"
    users ||--o{ admin_audit_logs : "performed by actor"

    roles {
        VARCHAR_32 code PK "admin | moderator | vip | user | custom"
        VARCHAR_80 name
        VARCHAR_255 description
        TINYINT_1 is_system
        DATETIME created_at
    }

    permissions {
        VARCHAR_64 code PK "e.g. admin.users.manage"
        VARCHAR_64 module "chapters | history | admin"
        VARCHAR_160 description
    }

    role_permissions {
        VARCHAR_32 role_code PK_FK
        VARCHAR_64 permission_code PK_FK
    }

    feature_flags {
        VARCHAR_64 flag_key PK "e.g. manga_translate"
        VARCHAR_120 label
        VARCHAR_40 category "translation | db | history | ai"
        VARCHAR_255 description
        TINYINT_1 default_enabled
        DATETIME updated_at
    }

    role_feature_flags {
        VARCHAR_32 role_code PK_FK
        VARCHAR_64 flag_key PK_FK
        TINYINT_1 enabled
        DATETIME updated_at
    }

    user_feature_overrides {
        BIGINT_UNSIGNED user_id PK_FK
        VARCHAR_64 flag_key PK_FK
        TINYINT_1 enabled
        VARCHAR_255 reason
        DATETIME expires_at "nullable"
        BIGINT_UNSIGNED updated_by FK
        DATETIME updated_at
    }

    admin_audit_logs {
        BIGINT_UNSIGNED id PK
        BIGINT_UNSIGNED actor_user_id FK
        VARCHAR_80 action
        VARCHAR_40 target_type
        VARCHAR_80 target_id
        JSON before_json
        JSON after_json
        VARCHAR_64 ip_address
        DATETIME created_at
    }
```

---

## 2. Backward-Compatible SQL Migration Plan (`database/migrations/003_rbac_feature_flags.sql`)

```sql
USE `novellens_db`;

-- 1. Roles catalog
CREATE TABLE IF NOT EXISTS `roles` (
  `code` VARCHAR(32) NOT NULL,
  `name` VARCHAR(80) NOT NULL,
  `description` VARCHAR(255) NULL,
  `is_system` TINYINT(1) NOT NULL DEFAULT 0,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`code`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 2. Permissions catalog
CREATE TABLE IF NOT EXISTS `permissions` (
  `code` VARCHAR(64) NOT NULL,
  `module` VARCHAR(40) NOT NULL,
  `description` VARCHAR(160) NOT NULL,
  PRIMARY KEY (`code`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `role_permissions` (
  `role_code` VARCHAR(32) NOT NULL,
  `permission_code` VARCHAR(64) NOT NULL,
  PRIMARY KEY (`role_code`, `permission_code`),
  CONSTRAINT `fk_rp_role` FOREIGN KEY (`role_code`) REFERENCES `roles` (`code`) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `fk_rp_perm` FOREIGN KEY (`permission_code`) REFERENCES `permissions` (`code`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 3. Upgrade users.role from ENUM('user','admin') -> VARCHAR(32) referencing roles.code
-- (Idempotent safe step: seed default roles BEFORE adding FK!)
INSERT IGNORE INTO `roles` (`code`, `name`, `description`, `is_system`) VALUES
  ('admin', 'Quản trị viên (Toàn quyền)', 'Toàn quyền quản lý hệ thống, tài khoản, phân quyền và mọi chức năng', 1),
  ('moderator', 'Điều hành viên Kho truyện', 'Duyệt, chỉnh sửa và dọn dẹp chapter trong Kho Chapter DB', 1),
  ('vip', 'Thành viên VIP', 'Mở khóa toàn bộ tính năng nâng cao & chỉnh sửa bản dịch', 1),
  ('user', 'Thành viên tiêu chuẩn', 'Đồng bộ MySQL DB, lịch sử đọc và đọc tiếp 1 chạm', 1);

ALTER TABLE `users`
  MODIFY COLUMN `role` VARCHAR(32) NOT NULL DEFAULT 'user';

-- 4. Feature Flags (3-Layer: Global -> Role -> Per-User Override)
CREATE TABLE IF NOT EXISTS `feature_flags` (
  `flag_key` VARCHAR(64) NOT NULL,
  `label` VARCHAR(120) NOT NULL,
  `category` VARCHAR(40) NOT NULL DEFAULT 'general',
  `description` VARCHAR(255) NULL,
  `default_enabled` TINYINT(1) NOT NULL DEFAULT 1,
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`flag_key`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `role_feature_flags` (
  `role_code` VARCHAR(32) NOT NULL,
  `flag_key` VARCHAR(64) NOT NULL,
  `enabled` TINYINT(1) NOT NULL,
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`role_code`, `flag_key`),
  CONSTRAINT `fk_rff_role` FOREIGN KEY (`role_code`) REFERENCES `roles` (`code`) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `fk_rff_flag` FOREIGN KEY (`flag_key`) REFERENCES `feature_flags` (`flag_key`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `user_feature_overrides` (
  `user_id` BIGINT UNSIGNED NOT NULL,
  `flag_key` VARCHAR(64) NOT NULL,
  `enabled` TINYINT(1) NOT NULL,
  `reason` VARCHAR(255) NULL,
  `expires_at` DATETIME NULL,
  `updated_by` BIGINT UNSIGNED NULL,
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`user_id`, `flag_key`),
  KEY `idx_ufo_expires` (`expires_at`),
  CONSTRAINT `fk_ufo_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `fk_ufo_flag` FOREIGN KEY (`flag_key`) REFERENCES `feature_flags` (`flag_key`) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `fk_ufo_actor` FOREIGN KEY (`updated_by`) REFERENCES `users` (`id`) ON DELETE SET NULL ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 5. Immutable Admin Audit Trail
CREATE TABLE IF NOT EXISTS `admin_audit_logs` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `actor_user_id` BIGINT UNSIGNED NULL,
  `action` VARCHAR(80) NOT NULL,
  `target_type` VARCHAR(40) NOT NULL,
  `target_id` VARCHAR(80) NULL,
  `before_json` LONGTEXT NULL,
  `after_json` LONGTEXT NULL,
  `ip_address` VARCHAR(64) NULL,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_audit_created` (`created_at`),
  KEY `idx_audit_actor` (`actor_user_id`, `created_at`),
  KEY `idx_audit_target` (`target_type`, `target_id`),
  CONSTRAINT `fk_audit_actor` FOREIGN KEY (`actor_user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
-- 6. Storage Plans & Per-User Unlimited Upgrade (Phase 3 Plan)
CREATE TABLE IF NOT EXISTS `storage_plans` (
  `code` VARCHAR(32) NOT NULL,
  `name` VARCHAR(80) NOT NULL,
  `max_stories` INT UNSIGNED NOT NULL DEFAULT 5 COMMENT '0 = Không giới hạn tên truyện',
  `max_chapters` INT UNSIGNED NOT NULL DEFAULT 150 COMMENT '0 = Không giới hạn chapter',
  `retention_days` INT UNSIGNED NOT NULL DEFAULT 10 COMMENT '0 = Lưu vĩnh viễn, không tự clear',
  `allow_pin_chapter` TINYINT(1) NOT NULL DEFAULT 0,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`code`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT IGNORE INTO `storage_plans` (`code`, `name`, `max_stories`, `max_chapters`, `retention_days`, `allow_pin_chapter`) VALUES
  ('standard', 'Tiêu chuẩn (Mặc định)', 5, 150, 10, 0),
  ('pro', 'Nâng cấp Pro', 30, 1500, 90, 1),
  ('unlimited', 'Không giới hạn (VIP / Admin)', 0, 0, 0, 1);

-- Mở rộng bảng users & story_chapters (tương thích ngược) để theo dõi chủ sở hữu, gói nâng cấp & ghim chapter:
-- ALTER TABLE `users` ADD COLUMN `plan_code` VARCHAR(32) NOT NULL DEFAULT 'standard', ADD COLUMN `plan_expires_at` DATETIME NULL;
-- ALTER TABLE `story_chapters` ADD COLUMN `owner_user_id` BIGINT UNSIGNED NULL, ADD COLUMN `is_pinned` TINYINT(1) NOT NULL DEFAULT 0;
```

---

## 3. Default Permission & Feature Flag Seed Catalog

### Permissions
| Permission Code | Module | `admin` | `moderator` | `vip` | `user` |
|---|---|:---:|:---:|:---:|:---:|
| `*` (Super Wildcard) | `system` | ✅ | ❌ | ❌ | ❌ |
| `chapters.read` | `chapters` | ✅ | ✅ | ✅ | ✅ |
| `chapters.write` | `chapters` | ✅ | ✅ | ✅ | ✅ |
| `chapters.edit_any` | `chapters` | ✅ | ✅ | ✅ | ❌ *(tùy chỉnh)* |
| `chapters.delete_any` | `chapters` | ✅ | ✅ | ❌ | ❌ |
| `history.read_own` | `history` | ✅ | ✅ | ✅ | ✅ |
| `history.write_own` | `history` | ✅ | ✅ | ✅ | ✅ |
| `admin.dashboard.view` | `admin` | ✅ | ✅ | ❌ | ❌ |
| `admin.users.manage` | `admin` | ✅ | ❌ | ❌ | ❌ |
| `admin.roles.manage` | `admin` | ✅ | ❌ | ❌ | ❌ |
| `admin.features.manage` | `admin` | ✅ | ❌ | ❌ | ❌ |
| `admin.audit.view` | `admin` | ✅ | ❌ | ❌ | ❌ |

### Feature Flags (`feature_flags`)
| `flag_key` | Category | Mô tả | Default Global |
|---|---|---|:---:|
| `web_novel_translate` | `translation` | Dịch truyện chữ (Web Novel) | `true` |
| `manga_translate` | `translation` | Dịch truyện tranh trên ảnh (Manga/Webtoon) | `true` |
| `manga_pdf_export` | `translation` | Xuất chapter truyện tranh ra PDF offline | `true` |
| `db_chapter_sync` | `db` | Tự động lưu & đắp trực tiếp chapter từ MySQL DB | `true` |
| `db_chapter_library_read` | `db` | Xem & đọc offline trong Kho Chapter DB | `true` |
| `db_chapter_library_edit` | `db` | Chỉnh sửa bản dịch trong Kho Chapter DB | `true` |
| `db_chapter_library_delete` | `db` | Xóa chapter khỏi Kho Chapter DB | `true` |
| `reading_history_sync` | `history` | Tự động ghi lịch sử đọc & Đọc tiếp 1 chạm | `true` |
| `inpage_quick_resume` | `history` | Nút nhảy nhanh vị trí đọc dở trong Shadow DOM | `true` |
| `gemini_api_mode` | `ai` | Bật chế độ dịch & tra cứu bằng Gemini API Key | `true` |

---

## 4. Feature Flag Resolution Algorithm (Deterministic)

```text
resolveFeature(user, flagKey, globalFlag, roleOverride, userOverride, now):
  1. If user.role === 'admin' (or has wildcard '*'):
       return { enabled: true, source: 'admin_bypass' }
  2. If userOverride exists AND (userOverride.expires_at IS NULL OR userOverride.expires_at > now):
       return { enabled: Boolean(userOverride.enabled), source: 'user_override', reason: userOverride.reason, expiresAt: userOverride.expires_at }
  3. If roleOverride exists:
       return { enabled: Boolean(roleOverride.enabled), source: 'role_default' }
  4. Return { enabled: Boolean(globalFlag.default_enabled), source: 'global_default' }
```
