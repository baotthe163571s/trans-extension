# Quickstart & Verification Guide: NovelLens AI Phase 2

**Feature**: `001-phase2-account-history-library` | **Date**: 2026-12-08

---

## 1. Local Development Setup (Default Hybrid Mode: `local`)

### Bước 1: Cập nhật Database (`novellens_db`)
Chạy lại file `database/schema.sql` (an toàn 100% — giữ nguyên dữ liệu cũ) bằng một trong 3 cách:
- **DBeaver**: Mở `database/schema.sql` → bấm **`Alt + X`** (*Execute SQL Script*).
- **MySQL Workbench**: `File → Open SQL Script...` → chọn `database/schema.sql` → bấm ⚡ (*Execute*).
- **CLI**:
  ```powershell
  cd server
  npm run init-db
  ```

### Bước 2: Cấu hình `server/.env` (Local)
```env
PORT=3845
HOST=127.0.0.1
SERVER_MODE=local
REQUIRE_AUTH_FOR_WRITE=false

MYSQL_HOST=127.0.0.1
MYSQL_PORT=3306
MYSQL_USER=root
MYSQL_PASSWORD=mat_khau_mysql_cua_ban
MYSQL_DATABASE=novellens_db
MYSQL_SSL=false
MYSQL_ALLOW_PUBLIC_KEY_RETRIEVAL=true
```

### Bước 3: Khởi chạy Server & Chạy Kiểm thử Tự động
```powershell
# Chạy toàn bộ unit + HTTP contract + db-client integration tests (không cần MySQL sống)
npm test

# Khởi chạy Local Bridge Server
cd server
npm start
```
Kiểm tra `http://127.0.0.1:3845/api/health` trả về:
```json
{ "ok": true, "apiVersion": "2.0", "serverMode": "local", "authRequiredForWrite": false, ... }
```

### Bước 4: Tải lại Extension trên Chrome/Edge
1. Mở `chrome://extensions` (hoặc `edge://extensions`).
2. Bấm **Reload (`↻`)** trên thẻ **NovelLens AI**.

---

## 2. Cloud / VPS Deployment Setup (Hybrid Mode: `cloud`)

Khi triển khai `server/` lên VPS (Ubuntu/Docker) đứng sau Nginx / Caddy / Cloudflare Tunnel:

```env
PORT=3845
HOST=127.0.0.1
SERVER_MODE=cloud
REQUIRE_AUTH_FOR_WRITE=true
TRUST_PROXY=true
CORS_ALLOWED_ORIGINS=chrome-extension://<your-extension-id>,https://your-domain.com
RATE_LIMIT_AUTH_MAX=15
RATE_LIMIT_AUTH_WINDOW_MS=900000

MYSQL_HOST=your-cloud-mysql-host
MYSQL_PORT=3306
MYSQL_USER=novellens_app
MYSQL_PASSWORD=<strong-secret-password>
MYSQL_DATABASE=novellens_db
MYSQL_SSL=true
MYSQL_ALLOW_PUBLIC_KEY_RETRIEVAL=false
```

Trên Extension → **Cài đặt** → chuyển Preset sang **Cloud / VPS** → nhập `https://api.your-domain.com` → bấm **Kiểm tra DB** → đăng nhập tài khoản để ghi/sửa/xóa chapter và đồng bộ lịch sử đọc.

---

## 3. End-to-End Smoke Test Checklist (Manual QA)

1. **Guest Mode Separation (Browser Cache Only — v2.1 Parity)**: Khi **chưa đăng nhập** (kể cả khi `server` đang bật hay tắt) → mở trang Web Novel & Manga → dịch bằng Gemini Web → xác nhận hoạt động đủ 100% như bản cũ, bản dịch lưu vào cache trình duyệt (`chrome.storage.local`), **0 request** DB `lookup`/`save`/`read-history` trong Network/Server log; các tab Phase 2 (Đọc tiếp, Kho Chapter DB) hiển thị màn hình mời đăng nhập gọn nhẹ.
2. **US1 — Auth & Tier Switching**: Bật `server` → mở Popup → Đăng ký tài khoản → Đóng/mở lại Chrome → Xác nhận mở khóa Phase 2 và giữ phiên → Vào Options (#account) đổi tên hiển thị → Đăng xuất → Xác nhận quay về Chế độ Khách (cache trình duyệt) tức thì.
3. **US2 — Member Reading History & Resume**: Đăng nhập → Dịch 1 chap Manga (cuộn nửa chap rồi dừng 3s) và 1 chap Novel → Mở Popup mục **Đọc tiếp** → Thấy đủ 2 bộ truyện với vị trí đọc → Bấm mở lại chap Manga → Xóa 1 dòng lịch sử và reload kiểm tra.
4. **US3 — Member Kho Chapter DB**: Đăng nhập → Mở Options (#library) → Lọc theo `novel` / tìm kiếm tên truyện → Mở xem chi tiết 1 chap → Sửa 1 câu dịch và Lưu → Tải lại trang web gốc của chap đó → Xác nhận bản dịch đã sửa được đắp trực tiếp từ MySQL DB → Xuất `.txt` → Xóa 1 chap test.
5. **US4 — Hybrid Isolation & Offline Fallback**: Chuyển `dbApiUrl` sang URL khác → Xác nhận token Local không gửi sang origin mới → Test `REQUIRE_AUTH_FOR_WRITE=true` chặn ghi không token (`401`) và cho phép sau khi đăng nhập → Tắt `server` khi đang đăng nhập → Xác nhận thành viên vẫn dịch bình thường nhờ fallback cache trình duyệt (`<= 3s`).
6. **US5 — Member In-Page Quick Resume**: Mở lại chap Manga đang đọc dở (`is_completed = 0`, `last_page_index > 0`) → Xác nhận thanh nổi Shadow DOM hiện nút **"🔖 Tiếp tục vị trí cũ"** khi đã đăng nhập (và KHÔNG hiện khi là Khách) → Bấm nhảy mượt tới đúng ảnh.
