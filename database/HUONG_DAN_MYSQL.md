# Hướng dẫn cài đặt MySQL Database cục bộ (MySQL Workbench) cho NovelLens AI

Tiện ích Chrome không thể kết nối trực tiếp vào cổng TCP `3306` của MySQL, vì vậy hệ thống gồm 2 phần chạy ngay trên máy tính của bạn:
1. **Cơ sở dữ liệu MySQL (`novellens_db`)** tạo bằng file [`database/schema.sql`](schema.sql) trong **MySQL Workbench**.
2. **Local MySQL Bridge Server (`server/`)** chạy ngầm tại `http://localhost:3845` làm cầu nối giữa tiện ích NovelLens AI và MySQL của bạn.

---

## Cấu trúc các bảng trong `novellens_db`

| Bảng / View | Mục đích |
|---|---|
| `story_chapters` | Lưu dữ liệu dịch cho **Truyện tranh (`manga`)** và **Truyện chữ (`novel`)**: `story_name` (đã bỏ hết ký tự đặc biệt), `story_type`, `chapter`, `website`, `content`, `overlay_data` (JSON tọa độ ảnh/đoạn văn để đắp trực tiếp), `saved_at` (ngày lưu). Khóa duy nhất theo `(story_name, chapter, website, story_type)`. |
| `users` | Bảng tài khoản tạo sẵn (`username`, `email`, `password_hash`, `display_name`, `role`, `is_active`, `last_login_at`) hỗ trợ tính năng đăng nhập sau này. |
| `user_sessions` | Bảng phiên đăng nhập gắn khóa ngoại `user_id -> users.id` cho xác thực token sau này. |
| `user_read_chapters` | Bảng lưu lịch sử chapter truyện tranh (và truyện chữ) đã đọc theo từng tài khoản (`user_id`, `chapter_id`, `story_name`, `story_type`, `chapter`, `website`, `last_page_index`, `is_completed`, `read_at`). |
| `v_story_chapters_vi` | View tiếng Việt (`ten_truyen`, `loai_truyen`, `chapter`, `trang_web`, `noi_dung`, `ngay_luu`) giúp xem nhanh dữ liệu trong MySQL Workbench. |

---

## Bước 1: Tạo Database bằng MySQL Workbench

1. Mở **MySQL Workbench** và đăng nhập vào kết nối Local MySQL Server (thường là `Local instance MySQL80`, user `root`, port `3306`).
2. Vào menu **File → Open SQL Script...** và chọn file `database/schema.sql`.
3. Nhấn nút **Execute** (biểu tượng Tia Sét ⚡ hoặc phím `Ctrl + Shift + Enter`).
4. Ở cột **Schemas** bên trái, bấm nút Refresh (↻) — bạn sẽ thấy database **`novellens_db`** cùng 4 bảng (`story_chapters`, `users`, `user_sessions`, `user_read_chapters`) và view `v_story_chapters_vi`.

*(Mẹo: Bạn có thể vào **Database → Reverse Engineer...** trong MySQL Workbench để xem sơ đồ quan hệ EER giữa các bảng.)*

---

## Bước 2: Chạy Local MySQL Bridge Server

Yêu cầu máy tính đã cài **Node.js 18+** (`https://nodejs.org`).

1. Mở thư mục `server/`, sao chép file `.env.example` thành `.env`:
   ```bash
   cd server
   cp .env.example .env
   ```
   *(Trên Windows có thể bấm đúp `server/start-server.bat` để tự tạo file `.env`.)*
2. Mở file `server/.env` và điền mật khẩu MySQL Workbench của bạn:
   ```env
   PORT=3845
   HOST=127.0.0.1

   MYSQL_HOST=127.0.0.1
   MYSQL_PORT=3306
   MYSQL_USER=root
   MYSQL_PASSWORD=mat_khau_mysql_cua_ban
   MYSQL_DATABASE=novellens_db
   ```
3. Cài thư viện và khởi chạy server:
   ```bash
   npm install
   npm start
   ```
   *(Hoặc trên Windows chỉ cần bấm đúp `server/start-server.bat`.)*
4. Khi thấy dòng sau là đã sẵn sàng:
   ```text
   [NovelLens MySQL] Kết nối thành công tới "novellens_db" (...)
   [NovelLens MySQL] Local DB API Server đang chạy tại http://127.0.0.1:3845
   ```

---

## Bước 3: Kiểm tra kết nối trong NovelLens AI

1. Vào `chrome://extensions` (hoặc `edge://extensions`) và bấm nút **Tải lại (Reload ↻)** cho tiện ích **NovelLens AI**.
2. Mở popup **NovelLens AI** → tab **Cài đặt** (hoặc **Cài đặt riêng** trong chế độ Truyện Tranh).
3. Tại mục **🗄️ MySQL Database**, bật công tắc **Trùng truyện + chapter + web → đắp DB luôn** và nhấn **Kiểm tra DB**.
4. Khi hiện `✓ Đã kết nối "novellens_db"` là hoàn tất!

---

## Cơ chế hoạt động tự động

- **Lưu tự động**: Sau khi dịch xong một chapter truyện chữ (Gemini Web hoặc API) hoặc truyện tranh (Gemini Vision), tiện ích tự chuẩn hóa tên truyện (loại bỏ toàn bộ ký tự đặc biệt như `:`, `!`, `[`, `]`, `—`...), số chapter, tên miền trang web rồi lưu vào bảng `story_chapters`.
- **Đắp trực tiếp khi trùng**: Khi mở lại bất kỳ chapter nào trùng **tên truyện + chapter + trang web**, tiện ích tự truy vấn MySQL và **đắp trực tiếp bản dịch lên trang web ngay lập tức** (0 gọi AI, 0 chờ Gemini).
- **Dịch lại và cập nhật DB**: Nếu bạn bấm nút **↻ Dịch lại chap** (`forceFresh`), tiện ích sẽ bỏ qua dữ liệu cũ, dịch mới bằng AI và tự cập nhật đè vào MySQL.
- **Xem nhanh trong MySQL Workbench**:
  ```sql
  USE novellens_db;
  SELECT ten_truyen, loai_truyen, chapter, trang_web, LEFT(noi_dung, 120) AS xem_truoc, ngay_luu
  FROM v_story_chapters_vi
  ORDER BY ngay_luu DESC;
  ```
