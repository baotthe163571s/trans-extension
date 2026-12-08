# Quickstart: NovelLens AI Phase 3 — Admin Account & Portal Setup

**Feature**: `002-phase3-admin-portal-rbac-flags` | **Date**: 2026-12-08

---

## 1. Khởi tạo / Nâng cấp Tài khoản Admin Toàn quyền (Đã dùng được ngay từ v2.2.0!)

```powershell
cd server
npm run seed-admin -- --username admin --email admin@novellens.local --password "MatKhauManhCuaBan" --display-name "Super Admin"
```
- Lệnh này an toàn để chạy lại nhiều lần: nếu chưa có user `admin` sẽ tạo mới (`role = 'admin'`, `is_active = 1`); nếu đã có sẽ cập nhật mật khẩu và nâng lên quyền `admin`.
- Bạn cũng có thể cấu hình tạm `ADMIN_USERNAME`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `ADMIN_DISPLAY_NAME` trong `server/.env` rồi chạy `npm run seed-admin`.

---

## 2. Quy trình kích hoạt khi triển khai Phase 3 (Admin Web Portal)

1. **Chạy migration nâng cấp schema RBAC & Feature Flags** (không mất dữ liệu Phase 1–2):
   ```powershell
   cd server
   npm run init-db
   ```
   *(Hoặc chạy file `database/migrations/003_rbac_feature_flags.sql` trên DBeaver bằng `Alt + X`.)*
2. **Bật phục vụ Admin Portal trong `server/.env`**:
   ```env
   SERVE_ADMIN_UI=true
   ```
3. **Khởi chạy server & mở trình duyệt**:
   ```powershell
   cd server
   npm start
   ```
   Truy cập `http://127.0.0.1:3845/admin` → đăng nhập bằng tài khoản `admin` đã tạo ở bước 1.
4. **Triển khai riêng lên Cloud VPS (tùy chọn)**:
   - Deploy thư mục `admin-web/` lên Nginx / Cloudflare Pages (`https://admin.your-domain.com`).
   - Thêm `https://admin.your-domain.com` vào `CORS_ALLOWED_ORIGINS` trong `server/.env` của API server.
   - Bật `SERVER_MODE=cloud`, `REQUIRE_AUTH_FOR_WRITE=true`, `TRUST_PROXY=true`, `MYSQL_SSL=true`.
