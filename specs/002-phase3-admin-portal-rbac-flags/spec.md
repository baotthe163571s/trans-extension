# Feature Specification: NovelLens AI Phase 3 — Admin Web Portal, Phân quyền RBAC & Bật/Tắt Chức năng Người dùng (Feature Flags)

**Feature Branch**: `002-phase3-admin-portal-rbac-flags`

**Created**: 2026-12-08

**Status**: Planned (Ready for Phase 3 Implementation)

**Input**: User description: "Dựng plan sẵn để sau này có thể dựng site quản lý tài khoản, phân quyền, hoặc bật tắt chức năng người dùng trên nền tảng NovelLens AI (kế thừa Phase 2 Hybrid MySQL Bridge & tài khoản admin toàn quyền)."

---

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Cổng Đăng nhập Admin & Bảng Điều khiển Tổng quan Hệ thống (Priority: P1)

Quản trị viên (`role = 'admin'`) truy cập **Admin Web Portal** (VD: `http://127.0.0.1:3845/admin` ở Local hoặc `https://admin.novellens.domain` trên VPS/Cloud), đăng nhập bằng tài khoản admin (khởi tạo qua `npm run seed-admin`). Sau khi xác thực, Admin thấy bảng điều khiển tổng quan: tổng số người dùng (hoạt động / bị khóa), tổng số phiên đang online, tổng số chapter truyện tranh & truyện chữ trong `story_chapters`, tổng lượt lịch sử đọc, danh sách các Feature Flags đang tắt/bật và nhật ký thao tác quản trị gần nhất. Tài khoản thường (`role = 'user'`) không thể truy cập cổng Admin hay gọi bất kỳ endpoint `/api/admin/*` nào (`403 Forbidden`).

**Why this priority**: Thiết lập ranh giới bảo mật Admin-only và điểm truy cập trung tâm cho toàn bộ các tính năng quản trị của Phase 3.

**Independent Test**: Đăng nhập bằng tài khoản `user` thường → gọi `GET /api/admin/overview` bị từ chối `403 Forbidden`. Đăng nhập bằng tài khoản `admin` → vào Dashboard thấy đầy đủ số liệu thực từ `novellens_db` và truy cập được các mục Quản lý tài khoản, Phân quyền, Chức năng và Nhật ký.

**Acceptance Scenarios**:

1. **Given** tài khoản `admin` đã được khởi tạo bằng `server/seed-admin.js`, **When** quản trị viên nhập thông tin tại màn hình đăng nhập Admin Portal, **Then** hệ thống xác thực qua `POST /api/auth/login`, kiểm tra quyền `admin.dashboard.view`, và mở giao diện Dashboard tổng quan.
2. **Given** tài khoản có `role = 'user'` đã đăng nhập hợp lệ, **When** gửi request tới bất kỳ route `/api/admin/*` nào, **Then** server trả về `403 Forbidden` và ghi nhận cảnh báo từ chối truy cập.
3. **Given** quản trị viên bấm "Đăng xuất" trên Admin Portal, **When** hoàn tất, **Then** phiên hiện tại bị thu hồi qua `POST /api/auth/logout` và trình duyệt quay về trang đăng nhập.

---

### User Story 2 - Quản lý Tài khoản Người dùng (Tạo, Tìm kiếm, Khóa/Mở khóa, Thu hồi phiên & Đặt lại Mật khẩu) (Priority: P1)

Trên Admin Web Portal → mục **Quản lý Tài khoản**, quản trị viên có thể xem danh sách phân trang toàn bộ người dùng trong `users`, tìm kiếm theo `username`/`email`/`display_name`, lọc theo vai trò (`role`) và trạng thái (`Hoạt động` / `Đã khóa`). Quản trị viên có thể: (a) tạo tài khoản mới trực tiếp và gán vai trò ban đầu, (b) sửa thông tin hiển thị, (c) **khóa tài khoản** (`is_active = 0` — tự động thu hồi tức thì toàn bộ `user_sessions` đang mở để chặn truy cập ngay lập tức!), (d) mở khóa lại tài khoản, (e) ép đăng xuất tất cả thiết bị của user, hoặc (f) đặt lại mật khẩu tạm cho người dùng quên mật khẩu.

**Why this priority**: Quản trị vòng đời tài khoản là nhu cầu vận hành thiết yếu đầu tiên ngay khi mở hệ thống cho nhiều người dùng.

**Independent Test**: Admin tạo user `demo_u1` → user đăng nhập thành công lấy Bearer token → Admin bấm "Khóa tài khoản" trên Portal → token của `demo_u1` lập tức nhận `401` ở request kế tiếp → Admin mở khóa và đặt lại mật khẩu tạm → `demo_u1` đăng nhập lại thành công với mật khẩu mới.

**Acceptance Scenarios**:

1. **Given** Admin đang ở màn hình Quản lý Tài khoản, **When** lọc theo từ khóa hoặc vai trò, **Then** bảng hiển thị đúng danh sách user kèm `role`, `is_active`, `last_login_at`, số phiên đang hoạt động và tổng số chapter đã đọc.
2. **Given** user `demo_u1` đang đăng nhập trên Extension, **When** Admin bấm **Khóa tài khoản** (`PATCH /api/admin/users/:id` với `is_active: false`), **Then** DB cập nhật `is_active = 0` đồng thời xóa toàn bộ bản ghi của user đó trong `user_sessions`; mọi API call tiếp theo từ Extension của user lập tức bị từ chối và chuyển về chế độ Khách.
3. **Given** chỉ còn duy nhất 1 tài khoản `admin` đang hoạt động trong hệ thống, **When** tài khoản đó cố gắng tự khóa chính mình hoặc tự hạ quyền xuống `user`, **Then** server từ chối `400 Bad Request` (`Anti-Lockout Guard`: không thể vô hiệu hóa quản trị viên cuối cùng).

---

### User Story 3 - Phân quyền Chi tiết theo Vai trò (RBAC: Roles & Permission Matrix) (Priority: P2)

Thay vì chỉ cố định 2 mức `user` / `admin`, hệ thống hỗ trợ mô hình **RBAC** linh hoạt với các vai trò chuẩn sẵn có (`admin` toàn quyền `*`, `moderator` quản lý kho chapter cộng đồng, `vip` mở khóa toàn bộ tính năng nâng cao, `user` thành viên tiêu chuẩn) và cho phép Admin tạo thêm vai trò tùy chỉnh hoặc bật/tắt từng quyền cụ thể trên **Ma trận Phân quyền (Permission Matrix)**, sau đó gán vai trò cho từng người dùng. Mọi API trên Backend đều kiểm tra quyền thực tế (không chỉ tin vào UI client).

**Why this priority**: Cho phép phân tách rõ công việc vận hành (VD: Moderator phụ trách sửa/xóa bản dịch lỗi trong `story_chapters` nhưng không được khóa user hay đổi Feature Flags) và phân tầng gói thành viên (`user` vs `vip`).

**Independent Test**: Admin gán vai trò `moderator` (có quyền `chapters.edit_any`, `chapters.delete_any`, không có `admin.users.manage`) cho user B → user B sửa/xóa được chapter trong DB nhưng gọi `GET /api/admin/users` bị từ chối `403`. Admin nâng quyền user B lên `admin` → gọi được toàn bộ API quản trị.

**Acceptance Scenarios**:

1. **Given** hệ thống đã khởi tạo bảng `roles`, `permissions`, `role_permissions`, **When** Admin mở mục **Phân quyền (RBAC)**, **Then** hiển thị ma trận các vai trò và nhóm quyền (`Chapters`, `Reading History`, `Admin Portal`) với công tắc bật/tắt trực quan (riêng vai trò `admin` luôn khóa cứng ở trạng thái toàn quyền `*`).
2. **Given** Admin thay đổi vai trò của một user từ `user` sang `vip` hoặc `moderator`, **When** lưu thành công, **Then** quyền mới có hiệu lực ngay ở lần gọi API tiếp theo (không cần user đăng xuất đăng nhập lại) và được ghi vào `admin_audit_logs`.
3. **Given** Admin tạo một vai trò tùy chỉnh (VD: `translator` chỉ có quyền `chapters.write` và `chapters.edit_any`), **When** gán cho thành viên, **Then** thành viên đó thực thi đúng tập quyền được cấp.

---

### User Story 4 - Bật/Tắt Chức năng Người dùng 3 Tầng (Feature Flags: Global → Role → Per-User) & Đồng bộ xuống Extension (Priority: P1)

Quản trị viên có thể bật hoặc tắt từng chức năng của NovelLens AI ở 3 tầng ưu tiên rõ ràng:
1. **Toàn hệ thống (Global Kill Switch)** — VD: tạm tắt `manga_pdf_export` hoặc `db_chapter_library_delete` trên toàn bộ server.
2. **Theo Vai trò (Role Default)** — VD: bật `db_chapter_library_edit` cho `vip` & `moderator`, tắt với `user`.
3. **Ghi đè Riêng từng Người dùng (Per-User Override)** — VD: khóa riêng chức năng `db_chapter_sync` cho 1 user lạm dụng, hoặc mở thử nghiệm 1 tính năng mới cho 1 user cụ thể (có thể đặt ngày hết hạn `expires_at`).

Tài khoản `admin` luôn giữ toàn quyền (hoặc tùy chọn xem thử giao diện như user thường). Trên **Extension NovelLens AI**, khi thành viên đăng nhập, Extension tự tải bảng quyền & tính năng hiệu lực (`GET /api/me/entitlements`), tự động ẩn/vô hiệu hóa nút của tính năng bị tắt kèm thông báo rõ ràng, đồng thời **Backend cũng chặn ở tầng API (`403 Feature Disabled`)** để đảm bảo an toàn tuyệt đối.

**Why this priority**: Đáp ứng trực tiếp yêu cầu trọng tâm *"bật tắt chức năng người dùng"* — giúp chủ hệ thống kiểm soát tải server, ngăn lạm dụng, và bật/tắt tính năng theo từng đối tượng mà không cần phát hành lại bản Extension trên Chrome Store.

**Independent Test**: Admin tắt flag `db_chapter_library_edit` cho riêng user A (Per-User Override = `false`) → user A gọi `GET /api/me/entitlements` thấy `db_chapter_library_edit: false`, nút "Lưu bản sửa" trong Kho Chapter DB bị khóa với lý do rõ ràng, và gọi thẳng `PATCH /api/chapters/:id` nhận `403 Forbidden`. Trong khi đó user B cùng role vẫn dùng bình thường. Admin xóa override → user A dùng lại bình thường.

**Acceptance Scenarios**:

1. **Given** danh sách 10 Feature Flags chuẩn của NovelLens đã được seed trong `feature_flags`, **When** Admin gạt tắt cờ `reading_history_sync` ở tầng Global, **Then** mọi thành viên không phải `admin` nhận `reading_history_sync: false` từ `GET /api/me/entitlements` và `POST /api/read-history` trả về `403`.
2. **Given** cờ `db_chapter_library_edit` đang tắt ở tầng Role `user`, **When** Admin thêm Per-User Override `enabled = true` (kèm tùy chọn `expires_at`) cho user #10, **Then** chỉ riêng user #10 được mở khóa chỉnh sửa chapter cho đến thời điểm `expires_at`, sau đó tự động quay về mặc định của Role.
3. **Given** tài khoản `admin` (toàn quyền), **When** bất kỳ Feature Flag nào bị tắt ở tầng Global hay Role, **Then** tài khoản `admin` vẫn được giữ nguyên toàn quyền truy cập (`isAdminBypass: true`) để không bao giờ tự khóa công cụ vận hành của chính mình.
4. **Given** người dùng đang ở **Chế độ Khách (không đăng nhập)**, **When** Admin thay đổi bất kỳ Feature Flag nào trên server, **Then** Chế độ Khách (lưu cache trình duyệt) hoàn toàn không bị ảnh hưởng (giữ nguyên cam kết tách biệt từ Phase 2).

---

### User Story 5 - Nhật ký Kiểm toán Quản trị (Admin Audit Logs) (Priority: P3)

Mọi hành động nhạy cảm trên Admin Web Portal (tạo/khóa/mở khóa user, đặt lại mật khẩu, thay đổi role, chỉnh sửa permission matrix, bật/tắt Global/Role/User Feature Flag, xóa chapter hệ thống) đều tự động ghi nhật ký bất biến vào bảng `admin_audit_logs` gồm người thực hiện (`actor_user_id`), hành động (`action`), đối tượng (`target_type`, `target_id`), dữ liệu trước/sau (`before_json`, `after_json`), địa chỉ IP và thời gian. Admin có thể tra cứu và lọc nhật ký ngay trên Portal.

**Why this priority**: Bảo đảm minh bạch, dễ truy vết sự cố khi mở rộng nhiều quản trị viên hoặc moderator.

**Independent Test**: Admin khóa user X và tắt 1 Feature Flag → mở tab Nhật ký kiểm toán thấy đúng 2 bản ghi mới nhất có đầy đủ `actor`, `target`, `before_json` / `after_json` và thời gian.

**Acceptance Scenarios**:

1. **Given** Admin thay đổi cờ `manga_translate` của user #5 từ `true` sang `false` kèm lý do `"Lạm dụng"`, **When** mở tab Nhật ký kiểm toán, **Then** hiển thị bản ghi `action = 'user_feature.override'`, `before = { enabled: true }`, `after = { enabled: false, reason: 'Lạm dụng' }`.

---

### User Story 6 - Gói Lưu trữ DB & Nâng cấp Không giới hạn Tên truyện + Chapter (Storage Plans & Quota Upgrade) (Priority: P2)

Ở cấu hình tiêu chuẩn hiện tại (v2.2.0), kho lưu trữ DB giới hạn tối đa **5 tên truyện**, **150 chapter** và **tự động dọn chapter cũ sau 10 ngày** (riêng `admin` toàn quyền không bị giới hạn). Ở Phase 3, hệ thống chuẩn hóa bảng **Gói Lưu trữ (`storage_plans`)** cho phép Admin nâng cấp tài khoản hoặc vai trò từ gói **Standard (5 truyện / 150 chapter / tự dọn 10 ngày)** lên gói **Pro / Unlimited (Không giới hạn số tên truyện, Không giới hạn số chapter, Không tự xóa sau 10 ngày, hỗ trợ ghim `is_pinned` chống tự dọn)** ngay trên Admin Web Portal — có thể đặt ngày hết hạn gói (`plan_expires_at`) để tự hạ về gói Standard khi hết hạn.

**Why this priority**: Mở ra lộ trình thương mại hóa / phân tầng rõ ràng (Free/Standard tự dọn để tiết kiệm dung lượng DB server vs. gói Nâng cấp Không giới hạn lưu trữ lâu dài cho người dùng chuyên sâu).

**Independent Test**: Gán gói `standard` (`max_stories=5, max_chapters=150, retention_days=10`) cho user A → thử lưu truyện thứ 6 nhận `403 QUOTA_STORIES_LIMIT`. Admin nâng user A lên gói `unlimited` (`max_stories=0, max_chapters=0, retention_days=0`) trên Admin Portal → user A lưu tiếp truyện thứ 6, chapter thứ 151+ thành công và các chapter của user A không bị job tự dọn 10 ngày xóa mất.

**Acceptance Scenarios**:

1. **Given** người dùng đang ở gói `standard` (5 tên truyện / 150 chapter / 10 ngày), **When** lưu tên truyện thứ 6 hoặc chapter thứ 151, **Then** API trả về `403` (`QUOTA_STORIES_LIMIT` / `QUOTA_CHAPTERS_LIMIT`) kèm thông tin gói hiện tại và gợi ý nâng cấp Không giới hạn.
2. **Given** Admin nâng cấp tài khoản người dùng lên gói `unlimited` (hoặc gán role `vip`), **When** người dùng gọi `GET /api/me/entitlements` và `POST /api/chapters`, **Then** nhận `storagePlan: { code: 'unlimited', maxStories: 0, maxChapters: 0, retentionDays: 0 }`, lưu không giới hạn số bộ truyện & chapter và không bị tác vụ tự dọn 10 ngày xóa.
3. **Given** một chapter có `retention_days = 10` và chưa cập nhật trong 11 ngày (không gắn `is_pinned = 1` và không thuộc gói `unlimited`), **When** tác vụ dọn định kỳ chạy, **Then** bản ghi được tự động xóa khỏi `story_chapters` giúp dung lượng DB luôn gọn nhẹ.

---

### Edge Cases

- **Chống tự khóa Admin (Anti-Lockout)**: Không cho phép xóa, khóa (`is_active = 0`) hoặc hạ quyền tài khoản `admin` hoạt động cuối cùng trong hệ thống.
- **Override hết hạn (`expires_at <= NOW()`)**: Hàm tính quyền hiệu lực (`resolveEffectiveEntitlements`) tự động bỏ qua các bản ghi `user_feature_overrides` đã hết hạn mà không cần chờ cron job dọn dẹp.
- **Thay đổi Feature Flag khi Extension đang mở**: Extension cache `entitlements` trong bộ nhớ với TTL ngắn (5 phút) và tự động refresh khi mở Popup/Options hoặc khi nhận mã lỗi `403` có `code: 'FEATURE_DISABLED'` / `'PERMISSION_DENIED'`.
- **Tương thích ngược với Phase 2 (`users.role` ENUM)**: Migration Phase 3 chuyển đổi an toàn `users.role` sang `VARCHAR(32)` (hoặc thêm `role_code` FK → `roles.code`) mà giữ nguyên 100% tài khoản `user` và `admin` đã tạo ở Phase 2.
- **Admin Web Portal tách biệt bảo mật trên Cloud**: Hỗ trợ phục vụ tĩnh ngay từ `server/` tại `/admin` (tiện lợi 1-command ở Local/VPS nhỏ) HOẶC deploy độc lập trên subdomain riêng (`admin.domain.com`) kết nối qua `CORS_ALLOWED_ORIGINS` + HTTPS.

---

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001 (Admin Bootstrap)**: System MUST support repeatable, secret-free CLI bootstrap (`server/seed-admin.js` / `npm run seed-admin`) to create or promote a full-privilege `admin` account (`role = 'admin'`, `is_active = 1`). *(Đã triển khai sẵn ngay bây giờ trong Phase 2.2 để sẵn sàng dùng ngay!)*
- **FR-002 (Admin Auth & Authorization Guard)**: All `/api/admin/*` routes MUST require valid Bearer authentication AND explicit permission checks derived from the user's role; non-privileged users MUST receive `403 Forbidden`.
- **FR-003 (User Management CRUD)**: Admin API & Portal MUST support paginated user search/filter, create user, update `display_name`/`role`/`is_active`, instant session revocation when locking a user (`is_active = 0`), force logout all devices, and temporary password reset — strictly enforcing the Anti-Lockout Guard for the last active `admin`.
- **FR-004 (RBAC Roles & Permissions)**: Database & API MUST support `roles`, `permissions`, and `role_permissions` tables seeded with default roles (`admin` with `*`, `moderator`, `vip`, `user`), custom role creation, and permission matrix updates.
- **FR-005 (3-Layer Feature Flag Resolution)**: Database & API MUST implement `feature_flags`, `role_feature_flags`, and `user_feature_overrides` (with optional `reason` and `expires_at`) resolved deterministically in order: `Admin Bypass (*)` → `Active User Override` → `Role Default` → `Global Default`.
- **FR-006 (Extension Entitlements Sync & Dual Enforcement)**: Server MUST expose `GET /api/me/entitlements` (and attach summary to login/me responses) returning resolved `{ role, permissions, features, updatedAt }`; Extension MUST reflect disabled features in Popup/Options/Content UI cleanly, AND Server MUST enforce feature/permission checks on protected APIs (`403` with machine-readable `code`).
- **FR-007 (Audit Logging)**: Every mutating `/api/admin/*` operation MUST atomically write an immutable record to `admin_audit_logs` capturing `actor_user_id`, `action`, `target_type`, `target_id`, `before_json`, `after_json`, `ip_address`, and `created_at`.
- **FR-008 (Guest Mode Non-Regression)**: Unauthenticated Guest users MUST remain 100% unaffected on browser cache with zero dependency on Admin Portal or Feature Flag API calls.

### Key Entities

- **Role (`roles`)**: Vai trò phân quyền (`code` PK: `admin`/`moderator`/`vip`/`user`/tùy chỉnh, `name`, `description`, `is_system`, `created_at`).
- **Permission (`permissions`) & RolePermission (`role_permissions`)**: Danh mục quyền nguyên tử (`chapters.edit_any`, `admin.users.manage`, ...) ánh xạ N–N với `roles`.
- **FeatureFlag (`feature_flags`)**: Danh mục chức năng bật/tắt (`flag_key` PK, `label`, `category`, `description`, `default_enabled`, `updated_at`).
- **RoleFeatureFlag (`role_feature_flags`)**: Cấu hình bật/tắt chức năng theo vai trò (`role_code`, `flag_key`, `enabled`).
- **UserFeatureOverride (`user_feature_overrides`)**: Ghi đè bật/tắt chức năng cho từng user (`user_id`, `flag_key`, `enabled`, `reason`, `expires_at`, `updated_by`, `updated_at`).
- **AdminAuditLog (`admin_audit_logs`)**: Nhật ký kiểm toán mọi thao tác quản trị (`id`, `actor_user_id`, `action`, `target_type`, `target_id`, `before_json`, `after_json`, `ip_address`, `created_at`).

---

## Success Criteria *(mandatory)*

- **SC-001**: Tài khoản `admin` khởi tạo từ `npm run seed-admin` đăng nhập được ngay vào Admin Portal với toàn quyền quản trị; 100% request từ `role = 'user'` tới `/api/admin/*` bị chặn `403`.
- **SC-002**: Khóa một tài khoản đang hoạt động trên Admin Portal làm mất hiệu lực toàn bộ phiên đăng nhập của tài khoản đó trong **< 1 giây** ở mọi API call kế tiếp.
- **SC-003**: Bật/tắt 1 Feature Flag ở tầng Global, Role hoặc Per-User phản ánh đúng kết quả qua `GET /api/me/entitlements` trong **< 50ms** và được Extension cập nhật tự động khi mở Popup/Options hoặc tối đa sau TTL 5 phút.
- **SC-004**: 100% thao tác thay đổi tài khoản, phân quyền và Feature Flag trên Admin Portal được lưu đầy đủ `before_json`/`after_json` trong `admin_audit_logs`.
- **SC-005**: Migration schema Phase 3 giữ nguyên 100% dữ liệu bảng Phase 1–2 (`story_chapters`, `users`, `user_sessions`, `user_read_chapters`), và bộ `npm test` (tất cả test cũ + bộ test RBAC/Feature Flag/Admin API mới) đạt **100% pass** trong **< 4 giây**.

---

## Assumptions

- Admin Web Portal phục vụ trực tiếp trên cùng `server/` (tại `/admin` — zero extra deployment overhead) hoặc tách thành static site độc lập (`admin-web/`) trỏ tới `dbApiUrl` qua HTTPS + `CORS_ALLOWED_ORIGINS`.
- Không sử dụng framework nặng ở tầng Backend (vẫn giữ Node.js ESM `node:http` + `mysql2` theo Constitution Principle I).
- Ở giai đoạn triển khai Phase 3 thực tế, có thể cân nhắc bổ sung 2FA (TOTP) cho tài khoản `admin` nếu chạy trên Cloud công khai nhiều nghìn người dùng (mở rộng tùy chọn sau Phase 3 MVP).
