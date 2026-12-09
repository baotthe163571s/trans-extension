# Hướng dẫn Deploy Miễn Phí 100% (Render Free + TiDB Cloud Starter + UptimeRobot)

Triển khai NovelLens AI Bridge API Server lên Cloud có sẵn **HTTPS**, **không cần thẻ Visa**, **không cần cài đặt VPS thủ công**, để nhiều người dùng và nhiều thiết bị đăng nhập chung một cơ sở dữ liệu MySQL.

---

## Tổng quan kiến trúc miễn phí

| Thành phần | Dịch vụ | Gói Free | Vùng (Region) |
|---|---|---|---|
| **Database MySQL** | **TiDB Cloud Starter** *(trước đây là TiDB Serverless)* | 5 GiB dữ liệu + 50 triệu RUs/tháng, không cần thẻ | Singapore (`ap-southeast-1`) |
| **API Server (`server/`)** | **Render Web Service** | 750 giờ/tháng, tự cấp HTTPS, auto-deploy từ GitHub | Singapore |
| **Giữ server thức 24/7** | **UptimeRobot** *(hoặc cron-job.org)* | Miễn phí, ping `/api/health` mỗi 5–10 phút | Toàn cầu |

---

## Bước 1: Tạo Database MySQL miễn phí trên TiDB Cloud Starter

1. Truy cập https://tidbcloud.com và đăng nhập bằng **GitHub** hoặc **Google** (không yêu cầu thẻ tín dụng).
2. Nhấn **Create Cluster** → chọn gói **Starter** (Free).
3. Chọn Region: **AWS — Singapore (`ap-southeast-1`)** (gần Việt Nam nhất, khớp vùng với Render Singapore).
4. Đặt tên Cluster (ví dụ `novellens-db`) → nhấn **Create** (đợi khoảng 30 giây).
5. Sau khi tạo xong, nhấn nút **Connect** ở góc phải trên:
   * Nhấn **Generate Password** và **copy lưu lại mật khẩu này ngay** (chỉ hiện 1 lần).
   * Ghi lại 4 thông số hiển thị trong tab **General / Node.js**:
     * `MYSQL_HOST`: dạng `gateway01.ap-southeast-1.prod.aws.tidbcloud.com`
     * `MYSQL_PORT`: `4000`
     * `MYSQL_USER`: dạng `2abcXYZ123.root`
     * `MYSQL_PASSWORD`: mật khẩu bạn vừa tạo

> **Mẹo:** Bạn **không cần** chạy file `database/schema.sql` thủ công trên TiDB Cloud vì `render.yaml` đã bật sẵn `AUTO_INIT_DB=true` — server sẽ tự động tạo database `novellens_db`, 4 bảng và 2 view ngay khi khởi động lần đầu!

---

## Bước 2: Deploy `server/` lên Render bằng Blueprint (`render.yaml`)

1. Đảm bảo repo GitHub của bạn đã push bản code mới nhất có file `render.yaml` ở thư mục gốc.
2. Truy cập https://dashboard.render.com và đăng nhập bằng **GitHub**.
3. Nhấn **New +** → chọn **Blueprint** → chọn repo `trans-extension` của bạn.
4. Render sẽ tự động đọc file `render.yaml` và hiển thị sẵn form điền **4 biến bí mật** (`sync: false`):
   * `MYSQL_HOST`: dán Host từ Bước 1
   * `MYSQL_USER`: dán User từ Bước 1
   * `MYSQL_PASSWORD`: dán Password từ Bước 1
   * `ADMIN_PASSWORD`: nhập mật khẩu tài khoản Admin (ít nhất 8 ký tự, ví dụ `NovelLens@2026!`)
5. Nhấn **Apply** / **Create Resources** và đợi 1–2 phút để Render build (`npm ci`) và khởi chạy (`npm start`).
6. Mở tab **Logs** trên Render, khi thấy các dòng sau là thành công 100%:
   ```text
   [NovelLens MySQL] AUTO_INIT_DB: Đã khởi tạo/kiểm tra schema cho database "novellens_db".
   [NovelLens MySQL] Kết nối thành công tới "novellens_db" (...)
   [NovelLens MySQL] AUTO_SEED_ADMIN: Đã tạo tài khoản ADMIN "admin" (admin@novellens.local).
   [NovelLens MySQL] Bridge API Server v2.0 đang chạy tại http://0.0.0.0:10000
   ```
7. Copy URL của bạn ở góc trên cùng Render (dạng `https://novellens-bridge-api.onrender.com`) và thử mở `https://novellens-bridge-api.onrender.com/api/health` trên trình duyệt — nếu trả về JSON `"ok": true` là xong!

> **Bảo mật sau khi tạo Admin xong:** Sau khi bạn đăng nhập thành công bằng tài khoản `admin` trên Extension, hãy vào mục **Environment** trên Render, xóa giá trị biến `ADMIN_PASSWORD` (hoặc đặt `AUTO_SEED_ADMIN=false`) và lưu lại. Tài khoản Admin trong DB vẫn giữ nguyên!

---

## Bước 3: Giữ Server thức 24/7 bằng UptimeRobot (Tránh ngủ sau 15 phút)

Render gói Free sẽ ngủ sau 15 phút không có truy cập. Để tránh phải chờ 30–60 giây mỗi lần mở lại:

1. Đăng ký tài khoản miễn phí tại https://uptimerobot.com (hoặc https://console.cron-job.org).
2. Tạo **New Monitor**:
   * **Monitor Type:** `HTTP(s)`
   * **Friendly Name:** `NovelLens API Keepalive`
   * **URL:** `https://<ten-app-cua-ban>.onrender.com/api/health`
   * **Monitoring Interval:** `5 minutes` hoặc `10 minutes` *(server hỗ trợ cả `GET` lẫn `HEAD /api/health`)*
3. Lưu lại. Vì 1 tháng có tối đa 744 giờ < 750 giờ miễn phí của Render, miễn là workspace Render của bạn chỉ chạy **1 Free Web Service duy nhất** này thì server sẽ chạy liên tục 24/7 cả tháng mà không tốn phí.

---

## Bước 4: Gắn URL Cloud vào Extension NovelLens AI

1. Mở **Popup Extension** → nhấn **Cài đặt máy chủ** (hoặc mở trang **Options → Tài khoản & Máy chủ**).
2. Chọn chế độ **Cloud Server (VPS / HTTPS)**.
3. Dán URL Render của bạn: `https://<ten-app-cua-ban>.onrender.com` *(không cần dấu `/` ở cuối)*.
4. Nhấn **Kiểm tra kết nối** → **Lưu cấu hình**.
5. Đăng nhập bằng tài khoản Admin (`admin` / mật khẩu `ADMIN_PASSWORD` bạn đã đặt ở Bước 2) hoặc đăng ký tài khoản Thành viên mới cho bạn bè/máy khác — tất cả sẽ dùng chung một cơ sở dữ liệu Cloud!

---

## Xử lý nhanh nếu gặp lỗi

* **Lỗi TLS/SSL khi kết nối TiDB Cloud:** Kiểm tra `MYSQL_PORT=4000`, `MYSQL_SSL=true`, `MYSQL_SSL_REJECT_UNAUTHORIZED=true`, `MYSQL_ALLOW_PUBLIC_KEY_RETRIEVAL=false`.
* **Lỗi CORS (`Origin không nằm trong danh sách được phép CORS`):** Kiểm tra `CORS_ALLOWED_ORIGINS=chrome-extension://*` (hoặc liệt kê rõ `chrome-extension://<extension-id>` để siết chặt hơn).
* **Lần đầu mở Extension báo timeout dù đã cấu hình đúng:** Có thể Render vừa khởi động lại (mất ~30–50 giây). Đợi vài giây bấm thử lại hoặc kiểm tra UptimeRobot đã kích hoạt ping `/api/health` chưa.
* **Muốn xem dữ liệu trực tiếp bằng DBeaver:** Dùng đúng 4 thông số TiDB Cloud ở Bước 1, bật tab **SSL → Use SSL**, chọn database `novellens_db`.
