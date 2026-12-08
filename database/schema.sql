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
  `saved_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT 'Ngày lưu vào DB',
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP COMMENT 'Ngày cập nhật gần nhất',
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_story_chapter_website` (`story_name`, `chapter`, `website`, `story_type`),
  KEY `idx_story_type_saved` (`story_type`, `saved_at`),
  KEY `idx_website_story` (`website`, `story_name`)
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
  `role` ENUM('user', 'admin') NOT NULL DEFAULT 'user' COMMENT 'Phân quyền tài khoản',
  `is_active` TINYINT(1) NOT NULL DEFAULT 1 COMMENT '1 = đang hoạt động, 0 = bị khóa',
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
-- 5. View tiện lợi xem nhanh bằng tiếng Việt trong MySQL Workbench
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
