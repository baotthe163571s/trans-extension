-- =============================================================================
-- NovelLens AI — MySQL Database Schema (MySQL 5.7 / 8.0+ / MySQL Workbench)
-- Lưu dữ liệu dịch truyện tranh (manga) & truyện chữ (novel)
-- + Bảng tài khoản (users), phiên đăng nhập (user_sessions)
-- + Bảng lịch sử chapter truyện tranh/truyện chữ đã đọc (user_read_chapters)
-- =============================================================================
-- Cách chạy trong MySQL Workbench:
--   1. Mở MySQL Workbench và kết nối vào Local MySQL Server.
--   2. Menu File -> Open SQL Script... -> chọn file database/schema.sql.
--   3. Nhấn biểu tượng Tia Sét (Execute / Ctrl+Shift+Enter) để tạo DB & bảng.
-- =============================================================================

CREATE DATABASE IF NOT EXISTS `novellens_db`
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_unicode_ci;

USE `novellens_db`;

-- -----------------------------------------------------------------------------
-- 1. Bảng chính: story_chapters
-- Lưu nội dung đã dịch cho cả Truyện Tranh (manga) và Truyện Chữ (novel).
-- Khóa duy nhất theo (story_name + chapter + website + story_type) để khi trùng
-- tên truyện + chapter + trang web thì lấy dữ liệu DB đắp trực tiếp luôn.
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `story_chapters` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `story_name` VARCHAR(200) NOT NULL COMMENT 'Tên truyện đã loại bỏ các ký tự đặc biệt',
  `story_type` ENUM('manga', 'novel') NOT NULL COMMENT 'Loại truyện: manga (truyện tranh) hoặc novel (truyện chữ)',
  `chapter` VARCHAR(80) NOT NULL COMMENT 'Số hoặc tên chapter đã chuẩn hóa (VD: 1, 12.5, prologue)',
  `website` VARCHAR(180) NOT NULL COMMENT 'Tên miền trang web đọc truyện (đã bỏ www., chữ thường)',
  `content` LONGTEXT NOT NULL COMMENT 'Nội dung bản dịch dạng văn bản đầy đủ (dễ đọc & tra cứu)',
  `overlay_data` LONGTEXT NULL COMMENT 'Dữ liệu JSON cấu trúc (đoạn văn / tọa độ khung thoại ảnh) để đắp trực tiếp lên web',
  `source_url` VARCHAR(1024) NULL COMMENT 'Đường dẫn URL gốc khi lưu chapter',
  `source_lang` VARCHAR(16) NULL DEFAULT 'auto' COMMENT 'Ngôn ngữ gốc',
  `target_lang` VARCHAR(16) NOT NULL DEFAULT 'vi' COMMENT 'Ngôn ngữ dịch đích',
  `owner_user_id` BIGINT UNSIGNED NULL COMMENT 'Tài khoản đã lưu chapter (NULL = bản ghi cũ)',
  `is_pinned` TINYINT(1) NOT NULL DEFAULT 0 COMMENT '1 = đã ghim, miễn tự động xóa theo hạn ngày',
  `saved_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT 'Ngày lưu vào DB',
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP COMMENT 'Ngày cập nhật gần nhất',
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_story_chapter_website` (`story_name`, `chapter`, `website`, `story_type`),
  KEY `idx_story_type_saved` (`story_type`, `saved_at`),
  KEY `idx_website_story` (`website`, `story_name`),
  KEY `idx_chapter_owner_story` (`owner_user_id`, `story_name`),
  KEY `idx_chapter_pinned_updated` (`is_pinned`, `updated_at`)
) ENGINE=InnoDB
  DEFAULT CHARSET=utf8mb4
  COLLATE=utf8mb4_unicode_ci
  ROW_FORMAT=DYNAMIC
  COMMENT='Lưu trữ bản dịch chapter cho truyện tranh và truyện chữ';

-- -----------------------------------------------------------------------------
-- 2. Bảng tài khoản: users
-- Tạo sẵn để hỗ trợ tính năng đăng ký / đăng nhập sau này.
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `users` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `username` VARCHAR(64) NOT NULL COMMENT 'Tên đăng nhập duy nhất',
  `email` VARCHAR(191) NOT NULL COMMENT 'Email đăng nhập duy nhất',
  `password_hash` VARCHAR(255) NOT NULL COMMENT 'Mật khẩu đã băm an toàn (scrypt/bcrypt/argon2)',
  `display_name` VARCHAR(120) NULL COMMENT 'Tên hiển thị',
  `avatar_url` VARCHAR(512) NULL COMMENT 'Ảnh đại diện',
  `role` VARCHAR(32) NOT NULL DEFAULT 'user' COMMENT 'Vai trò RBAC (super_admin, admin, moderator, vip, user)',
  `plan_code` VARCHAR(32) NOT NULL DEFAULT 'standard' COMMENT 'Gói hạn mức lưu trữ (standard, pro, unlimited)',
  `plan_expires_at` DATETIME NULL COMMENT 'Thời điểm hết hạn gói nâng cấp (NULL = không hết hạn)',
  `is_active` TINYINT(1) NOT NULL DEFAULT 1 COMMENT '1 = đang hoạt động, 0 = bị khóa',
  `failed_login_attempts` INT UNSIGNED NOT NULL DEFAULT 0 COMMENT 'Số lần nhập sai mật khẩu liên tiếp',
  `locked_until` DATETIME NULL COMMENT 'Khóa tạm thời chống brute-force đến thời điểm này',
  `last_login_at` DATETIME NULL COMMENT 'Lần đăng nhập gần nhất',
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT 'Ngày tạo tài khoản',
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_users_username` (`username`),
  UNIQUE KEY `uq_users_email` (`email`)
) ENGINE=InnoDB
  DEFAULT CHARSET=utf8mb4
  COLLATE=utf8mb4_unicode_ci
  ROW_FORMAT=DYNAMIC
  COMMENT='Bảng tài khoản người dùng hỗ trợ đăng nhập';

-- -----------------------------------------------------------------------------
-- 3. Bảng phiên đăng nhập: user_sessions
-- Hỗ trợ xác thực token khi bật tính năng đăng nhập trên extension sau này.
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `user_sessions` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `user_id` BIGINT UNSIGNED NOT NULL,
  `token_hash` CHAR(64) NOT NULL COMMENT 'SHA-256 hash của session token',
  `device_info` VARCHAR(255) NULL COMMENT 'Thông tin trình duyệt/thiết bị',
  `expires_at` DATETIME NOT NULL COMMENT 'Thời điểm hết hạn phiên',
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_session_token` (`token_hash`),
  KEY `idx_session_user` (`user_id`, `expires_at`),
  CONSTRAINT `fk_user_sessions_user`
    FOREIGN KEY (`user_id`) REFERENCES `users` (`id`)
    ON DELETE CASCADE
    ON UPDATE CASCADE
) ENGINE=InnoDB
  DEFAULT CHARSET=utf8mb4
  COLLATE=utf8mb4_unicode_ci
  ROW_FORMAT=DYNAMIC
  COMMENT='Phiên đăng nhập của người dùng';

-- -----------------------------------------------------------------------------
-- 4. Bảng lịch sử đọc: user_read_chapters
-- Gắn với bảng users để lưu trữ các chapter truyện tranh (và truyện chữ) đã đọc.
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `user_read_chapters` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `user_id` BIGINT UNSIGNED NOT NULL COMMENT 'ID tài khoản (users.id)',
  `chapter_id` BIGINT UNSIGNED NULL COMMENT 'Liên kết story_chapters.id nếu chapter đã có trong DB',
  `story_name` VARCHAR(200) NOT NULL COMMENT 'Tên truyện đã bỏ ký tự đặc biệt',
  `story_type` ENUM('manga', 'novel') NOT NULL DEFAULT 'manga' COMMENT 'Mặc định manga cho lịch sử đọc truyện tranh',
  `chapter` VARCHAR(80) NOT NULL COMMENT 'Số/tên chapter đã đọc',
  `website` VARCHAR(180) NOT NULL COMMENT 'Trang web đã đọc',
  `chapter_url` VARCHAR(1024) NULL COMMENT 'URL gốc của chapter để mở lại nhanh',
  `last_page_index` INT UNSIGNED NOT NULL DEFAULT 0 COMMENT 'Chỉ số ảnh/đoạn gần nhất đang đọc dở',
  `is_completed` TINYINT(1) NOT NULL DEFAULT 1 COMMENT '1 = đã đọc xong chapter, 0 = đang đọc dở',
  `read_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT 'Thời điểm đọc gần nhất',
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_user_read_chapter` (`user_id`, `story_name`, `chapter`, `website`, `story_type`),
  KEY `idx_user_read_recent` (`user_id`, `story_type`, `read_at`),
  KEY `idx_user_read_story` (`user_id`, `story_name`, `website`),
  CONSTRAINT `fk_read_history_user`
    FOREIGN KEY (`user_id`) REFERENCES `users` (`id`)
    ON DELETE CASCADE
    ON UPDATE CASCADE,
  CONSTRAINT `fk_read_history_chapter`
    FOREIGN KEY (`chapter_id`) REFERENCES `story_chapters` (`id`)
    ON DELETE SET NULL
    ON UPDATE CASCADE
) ENGINE=InnoDB
  DEFAULT CHARSET=utf8mb4
  COLLATE=utf8mb4_unicode_ci
  ROW_FORMAT=DYNAMIC
  COMMENT='Lưu trữ chapter truyện tranh/truyện chữ đã đọc theo tài khoản';

-- -----------------------------------------------------------------------------
-- 5. Hệ thống Phân quyền (RBAC), Bật/Tắt Chức năng Công cụ & Nhật ký Bảo mật
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `roles` (
  `code` VARCHAR(32) NOT NULL COMMENT 'Mã vai trò duy nhất (super_admin, admin, moderator, vip, user)',
  `name` VARCHAR(80) NOT NULL COMMENT 'Tên hiển thị vai trò',
  `description` VARCHAR(255) NULL COMMENT 'Mô tả phạm vi quyền hạn',
  `priority` SMALLINT UNSIGNED NOT NULL DEFAULT 10 COMMENT 'Cấp bậc ưu tiên (super_admin=100 > admin=80 > moderator=50 > vip=20 > user=10)',
  `is_system` TINYINT(1) NOT NULL DEFAULT 0 COMMENT '1 = vai trò mặc định hệ thống, không được xóa',
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`code`)
) ENGINE=InnoDB
  DEFAULT CHARSET=utf8mb4
  COLLATE=utf8mb4_unicode_ci
  ROW_FORMAT=DYNAMIC
  COMMENT='Danh mục vai trò phân quyền (RBAC)';

CREATE TABLE IF NOT EXISTS `permissions` (
  `code` VARCHAR(64) NOT NULL COMMENT 'Mã quyền hạn (VD: server.config.manage, admin.users.manage)',
  `module` VARCHAR(40) NOT NULL COMMENT 'Phân nhóm chức năng (system, server, chapters, history, admin)',
  `description` VARCHAR(160) NOT NULL COMMENT 'Mô tả chi tiết quyền hạn',
  PRIMARY KEY (`code`)
) ENGINE=InnoDB
  DEFAULT CHARSET=utf8mb4
  COLLATE=utf8mb4_unicode_ci
  ROW_FORMAT=DYNAMIC
  COMMENT='Danh mục quyền hạn chi tiết';

CREATE TABLE IF NOT EXISTS `role_permissions` (
  `role_code` VARCHAR(32) NOT NULL,
  `permission_code` VARCHAR(64) NOT NULL,
  PRIMARY KEY (`role_code`, `permission_code`),
  CONSTRAINT `fk_rp_role`
    FOREIGN KEY (`role_code`) REFERENCES `roles` (`code`)
    ON DELETE CASCADE
    ON UPDATE CASCADE,
  CONSTRAINT `fk_rp_perm`
    FOREIGN KEY (`permission_code`) REFERENCES `permissions` (`code`)
    ON DELETE CASCADE
    ON UPDATE CASCADE
) ENGINE=InnoDB
  DEFAULT CHARSET=utf8mb4
  COLLATE=utf8mb4_unicode_ci
  ROW_FORMAT=DYNAMIC
  COMMENT='Ánh xạ vai trò -> quyền hạn';

CREATE TABLE IF NOT EXISTS `feature_flags` (
  `flag_key` VARCHAR(64) NOT NULL COMMENT 'Mã chức năng công cụ (VD: manga_translate, db_chapter_sync)',
  `label` VARCHAR(120) NOT NULL COMMENT 'Tên chức năng hiển thị',
  `category` VARCHAR(40) NOT NULL DEFAULT 'general' COMMENT 'Nhóm: translation | db | history | ai',
  `description` VARCHAR(255) NULL,
  `default_enabled` TINYINT(1) NOT NULL DEFAULT 1 COMMENT '1 = bật mặc định toàn hệ thống, 0 = tắt',
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`flag_key`)
) ENGINE=InnoDB
  DEFAULT CHARSET=utf8mb4
  COLLATE=utf8mb4_unicode_ci
  ROW_FORMAT=DYNAMIC
  COMMENT='Danh mục bật/tắt chức năng của NovelLens AI';

CREATE TABLE IF NOT EXISTS `role_feature_flags` (
  `role_code` VARCHAR(32) NOT NULL,
  `flag_key` VARCHAR(64) NOT NULL,
  `enabled` TINYINT(1) NOT NULL,
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`role_code`, `flag_key`),
  CONSTRAINT `fk_rff_role`
    FOREIGN KEY (`role_code`) REFERENCES `roles` (`code`)
    ON DELETE CASCADE
    ON UPDATE CASCADE,
  CONSTRAINT `fk_rff_flag`
    FOREIGN KEY (`flag_key`) REFERENCES `feature_flags` (`flag_key`)
    ON DELETE CASCADE
    ON UPDATE CASCADE
) ENGINE=InnoDB
  DEFAULT CHARSET=utf8mb4
  COLLATE=utf8mb4_unicode_ci
  ROW_FORMAT=DYNAMIC
  COMMENT='Ghi đè bật/tắt chức năng theo vai trò';

CREATE TABLE IF NOT EXISTS `user_feature_overrides` (
  `user_id` BIGINT UNSIGNED NOT NULL,
  `flag_key` VARCHAR(64) NOT NULL,
  `enabled` TINYINT(1) NOT NULL,
  `reason` VARCHAR(255) NULL COMMENT 'Lý do bật/tắt riêng cho tài khoản',
  `expires_at` DATETIME NULL COMMENT 'Thời hạn tự hết hiệu lực (NULL = vô thời hạn)',
  `updated_by` BIGINT UNSIGNED NULL COMMENT 'Admin thực hiện thay đổi',
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`user_id`, `flag_key`),
  KEY `idx_ufo_expires` (`expires_at`),
  CONSTRAINT `fk_ufo_user`
    FOREIGN KEY (`user_id`) REFERENCES `users` (`id`)
    ON DELETE CASCADE
    ON UPDATE CASCADE,
  CONSTRAINT `fk_ufo_flag`
    FOREIGN KEY (`flag_key`) REFERENCES `feature_flags` (`flag_key`)
    ON DELETE CASCADE
    ON UPDATE CASCADE,
  CONSTRAINT `fk_ufo_actor`
    FOREIGN KEY (`updated_by`) REFERENCES `users` (`id`)
    ON DELETE SET NULL
    ON UPDATE CASCADE
) ENGINE=InnoDB
  DEFAULT CHARSET=utf8mb4
  COLLATE=utf8mb4_unicode_ci
  ROW_FORMAT=DYNAMIC
  COMMENT='Ghi đè bật/tắt chức năng theo từng tài khoản cụ thể';

CREATE TABLE IF NOT EXISTS `storage_plans` (
  `code` VARCHAR(32) NOT NULL,
  `name` VARCHAR(80) NOT NULL,
  `max_stories` INT UNSIGNED NOT NULL DEFAULT 5 COMMENT '0 = Không giới hạn tên truyện',
  `max_chapters` INT UNSIGNED NOT NULL DEFAULT 150 COMMENT '0 = Không giới hạn chapter',
  `retention_days` INT UNSIGNED NOT NULL DEFAULT 10 COMMENT '0 = Lưu vĩnh viễn, không tự xóa',
  `allow_pin_chapter` TINYINT(1) NOT NULL DEFAULT 0,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`code`)
) ENGINE=InnoDB
  DEFAULT CHARSET=utf8mb4
  COLLATE=utf8mb4_unicode_ci
  ROW_FORMAT=DYNAMIC
  COMMENT='Các gói hạn mức lưu trữ DB';

CREATE TABLE IF NOT EXISTS `admin_audit_logs` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `actor_user_id` BIGINT UNSIGNED NULL COMMENT 'Người thực hiện hành động',
  `action` VARCHAR(80) NOT NULL COMMENT 'Mã hành động (VD: auth.login_failed, admin.user.update, admin.feature.toggle)',
  `target_type` VARCHAR(40) NOT NULL COMMENT 'Đối tượng tác động (user, role, feature_flag, chapter, server)',
  `target_id` VARCHAR(80) NULL,
  `before_json` LONGTEXT NULL,
  `after_json` LONGTEXT NULL,
  `ip_address` VARCHAR(64) NULL,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_audit_created` (`created_at`),
  KEY `idx_audit_actor` (`actor_user_id`, `created_at`),
  KEY `idx_audit_target` (`target_type`, `target_id`),
  CONSTRAINT `fk_audit_actor`
    FOREIGN KEY (`actor_user_id`) REFERENCES `users` (`id`)
    ON DELETE SET NULL
    ON UPDATE CASCADE
) ENGINE=InnoDB
  DEFAULT CHARSET=utf8mb4
  COLLATE=utf8mb4_unicode_ci
  ROW_FORMAT=DYNAMIC
  COMMENT='Nhật ký kiểm toán bảo mật & thao tác quản trị (bất biến)';

-- Seed dữ liệu chuẩn (Idempotent — an toàn chạy lại nhiều lần)
INSERT IGNORE INTO `roles` (`code`, `name`, `description`, `priority`, `is_system`) VALUES
  ('super_admin', 'Super Admin (Toàn quyền tối cao)', 'Toàn quyền cao nhất, bảo vệ chống khóa/hạ quyền, quản trị Admin, máy chủ và mọi chức năng.', 100, 1),
  ('admin', 'Quản trị viên (Admin)', 'Quản lý cấu hình máy chủ, tài khoản thành viên, bật/tắt chức năng và nhật ký bảo mật.', 80, 1),
  ('moderator', 'Điều hành viên Kho truyện', 'Duyệt, chỉnh sửa và dọn dẹp chapter trong Kho Chapter DB.', 50, 1),
  ('vip', 'Thành viên VIP', 'Mở khóa hạn mức nâng cao và đầy đủ tính năng đồng bộ.', 20, 1),
  ('user', 'Thành viên tiêu chuẩn', 'Đồng bộ Cloud DB theo hạn mức tiêu chuẩn, lịch sử đọc và đọc tiếp 1 chạm.', 10, 1);

INSERT IGNORE INTO `permissions` (`code`, `module`, `description`) VALUES
  ('*', 'system', 'Toàn quyền hệ thống (Wildcard)'),
  ('server.config.manage', 'server', 'Xem và thay đổi cấu hình máy chủ Cloud / Local'),
  ('chapters.read', 'chapters', 'Tra cứu và đọc chapter từ DB'),
  ('chapters.write', 'chapters', 'Lưu bản dịch chapter mới lên DB'),
  ('chapters.edit_any', 'chapters', 'Chỉnh sửa nội dung chapter trong Kho DB'),
  ('chapters.delete_any', 'chapters', 'Xóa chapter khỏi Kho DB'),
  ('history.read_own', 'history', 'Xem lịch sử đọc cá nhân'),
  ('history.write_own', 'history', 'Lưu và xóa lịch sử đọc cá nhân'),
  ('admin.dashboard.view', 'admin', 'Xem tổng quan quản trị hệ thống'),
  ('admin.users.manage', 'admin', 'Quản lý tài khoản, khóa/mở khóa và gói lưu trữ'),
  ('admin.roles.manage', 'admin', 'Quản lý vai trò và ma trận phân quyền'),
  ('admin.features.manage', 'admin', 'Bật/tắt chức năng công cụ theo toàn cục, vai trò hoặc từng user'),
  ('admin.audit.view', 'admin', 'Xem nhật ký kiểm toán bảo mật');

INSERT IGNORE INTO `role_permissions` (`role_code`, `permission_code`) VALUES
  ('super_admin', '*'),
  ('admin', 'server.config.manage'),
  ('admin', 'chapters.read'),
  ('admin', 'chapters.write'),
  ('admin', 'chapters.edit_any'),
  ('admin', 'chapters.delete_any'),
  ('admin', 'history.read_own'),
  ('admin', 'history.write_own'),
  ('admin', 'admin.dashboard.view'),
  ('admin', 'admin.users.manage'),
  ('admin', 'admin.features.manage'),
  ('admin', 'admin.audit.view'),
  ('moderator', 'chapters.read'),
  ('moderator', 'chapters.write'),
  ('moderator', 'chapters.edit_any'),
  ('moderator', 'chapters.delete_any'),
  ('moderator', 'history.read_own'),
  ('moderator', 'history.write_own'),
  ('moderator', 'admin.dashboard.view'),
  ('vip', 'chapters.read'),
  ('vip', 'chapters.write'),
  ('vip', 'history.read_own'),
  ('vip', 'history.write_own'),
  ('user', 'chapters.read'),
  ('user', 'chapters.write'),
  ('user', 'history.read_own'),
  ('user', 'history.write_own');

INSERT IGNORE INTO `feature_flags` (`flag_key`, `label`, `category`, `description`, `default_enabled`) VALUES
  ('web_novel_translate', 'Dịch truyện chữ (Web Novel)', 'translation', 'Cho phép dịch Web Novel theo ngữ cảnh', 1),
  ('manga_translate', 'Dịch truyện tranh (Manga/Webtoon)', 'translation', 'Cho phép dịch thoại trên ảnh truyện tranh', 1),
  ('manga_pdf_export', 'Xuất PDF truyện tranh', 'translation', 'Xuất chapter truyện tranh đã dịch sang PDF offline', 1),
  ('db_chapter_sync', 'Đồng bộ & đắp từ Cloud DB', 'db', 'Tự động lưu và tải bản dịch từ DB', 1),
  ('db_chapter_library_read', 'Đọc Kho Chapter DB', 'db', 'Xem và đọc offline trong Kho Chapter DB', 1),
  ('db_chapter_library_edit', 'Sửa bản dịch trong Kho DB', 'db', 'Chỉnh sửa nội dung chapter đã lưu trong DB', 1),
  ('db_chapter_library_delete', 'Xóa chapter trong Kho DB', 'db', 'Xóa chapter khỏi Kho Chapter DB', 1),
  ('reading_history_sync', 'Lịch sử đọc & Đọc tiếp', 'history', 'Tự động ghi nhớ chapter và vị trí đang đọc', 1),
  ('inpage_quick_resume', 'Nút nhảy nhanh vị trí đọc', 'history', 'Hiển thị nút quay lại vị trí đọc dở trên trang truyện', 1),
  ('gemini_api_mode', 'Chế độ Gemini API Key', 'ai', 'Cho phép dịch và tra cứu bằng Gemini API Key', 1);

INSERT IGNORE INTO `storage_plans` (`code`, `name`, `max_stories`, `max_chapters`, `retention_days`, `allow_pin_chapter`) VALUES
  ('standard', 'Tiêu chuẩn (Mặc định)', 5, 150, 10, 0),
  ('pro', 'Nâng cấp Pro', 30, 1500, 90, 1),
  ('unlimited', 'Không giới hạn (VIP / Admin)', 0, 0, 0, 1);

-- -----------------------------------------------------------------------------
-- 6. View tiện lợi xem nhanh bằng tiếng Việt (tuyệt đối không lộ password_hash)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE VIEW `v_story_chapters_vi` AS
SELECT
  `id`,
  `story_name` AS `ten_truyen`,
  CASE `story_type`
    WHEN 'manga' THEN 'Truyện tranh'
    ELSE 'Truyện chữ'
  END AS `loai_truyen`,
  `chapter`,
  `website` AS `trang_web`,
  `content` AS `noi_dung`,
  `saved_at` AS `ngay_luu`,
  `updated_at` AS `ngay_cap_nhat`,
  `source_url` AS `duong_dan_goc`
FROM `story_chapters`;

-- -----------------------------------------------------------------------------
-- 6. View lịch sử đọc tiếng Việt gắn với tài khoản (Phase 2)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE VIEW `v_user_read_history_vi` AS
SELECT
  r.`id`,
  u.`username` AS `tai_khoan`,
  u.`display_name` AS `ten_hien_thi`,
  r.`story_name` AS `ten_truyen`,
  CASE r.`story_type`
    WHEN 'manga' THEN 'Truyện tranh'
    ELSE 'Truyện chữ'
  END AS `loai_truyen`,
  r.`chapter`,
  r.`website` AS `trang_web`,
  r.`last_page_index` AS `vi_tri_doc`,
  CASE r.`is_completed`
    WHEN 1 THEN 'Đã đọc xong'
    ELSE 'Đang đọc dở'
  END AS `trang_thai`,
  r.`chapter_id`,
  r.`chapter_url` AS `duong_dan`,
  r.`read_at` AS `thoi_gian_doc`
FROM `user_read_chapters` r
INNER JOIN `users` u ON u.`id` = r.`user_id`;

-- -----------------------------------------------------------------------------
-- 7. View tài khoản & phân quyền tiếng Việt (ẩn hoàn toàn password_hash)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE VIEW `v_users_rbac_vi` AS
SELECT
  u.`id`,
  u.`username` AS `tai_khoan`,
  u.`email`,
  u.`display_name` AS `ten_hien_thi`,
  u.`role` AS `ma_vai_tro`,
  COALESCE(ro.`name`, u.`role`) AS `ten_vai_tro`,
  u.`plan_code` AS `goi_luu_tru`,
  CASE u.`is_active`
    WHEN 1 THEN 'Đang hoạt động'
    ELSE 'Đã khóa'
  END AS `trang_thai`,
  u.`failed_login_attempts` AS `lan_sai_mk`,
  u.`locked_until` AS `khoa_tam_den`,
  u.`last_login_at` AS `dang_nhap_gan_nhat`,
  u.`created_at` AS `ngay_tao`
FROM `users` u
LEFT JOIN `roles` ro ON ro.`code` = u.`role`;
