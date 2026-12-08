# Feature Specification: NovelLens AI Phase 2 — Tách biệt Chế độ Khách (Cache Trình duyệt) & Nâng cấp Thành viên Đăng nhập (Lịch sử đọc, Kho Chapter DB & Hybrid Backend)

**Feature Branch**: `001-phase2-account-history-library`

**Created**: 2026-12-08

**Status**: Draft (Updated — Strict Guest vs. Authenticated Tier Separation)

**Input**: User description: "Phát triển Phase 2 cho NovelLens AI: tách biệt rạch ròi chức năng — người đọc không cần tài khoản giữ đầy đủ chức năng như phiên bản trước và chỉ lưu cache ở trình duyệt; toàn bộ tính năng nâng cấp của Phase 2 (đăng ký/đăng nhập, tự động lưu lịch sử đọc & đọc tiếp, đồng bộ & quản lý Kho Chapter DB trên MySQL, nhảy nhanh vị trí đọc dở) phục vụ riêng cho người dùng đăng ký/đăng nhập, trên mô hình Backend Hybrid (mặc định Local MySQL, sẵn sàng cấu hình URL trỏ lên VPS/Cloud)."

---

## Feature Tier Separation Matrix *(Core Product Boundary)*

| Khả năng / Chức năng | Chế độ Khách (Không đăng nhập) | Chế độ Thành viên (Đã đăng nhập — Nâng cấp Phase 2) |
|---|---|---|
| Dịch Web Novel (0-API Gemini Web & API, Thay thế / Song ngữ, Element Picker, Auto Next/Infinite Scroll) | ✅ Đầy đủ 100% như v2.1 | ✅ Đầy đủ 100% |
| Dịch Truyện Tranh (Auto-slicer, Live Canvas, Smart/Blur/Solid Fill, Xuất PDF Offline) | ✅ Đầy đủ 100% như v2.1 | ✅ Đầy đủ 100% |
| Hồ sơ Ngữ cảnh cục bộ (`chrome.storage.local`, Tìm AI / Thủ công / Xuất-Nhập JSON) | ✅ Đầy đủ 100% | ✅ Đầy đủ 100% |
| Bộ nhớ đệm bản dịch trên trình duyệt (`TRANSLATION_CACHE` & 5-chap `MANGA_CHAPTER_CACHE`) | ✅ **Cơ chế lưu trữ duy nhất** (0 gọi MySQL DB) | ✅ Lớp cache dự phòng tức thì khi DB Server offline |
| Đăng ký / Đăng nhập / Quản lý tài khoản & phiên (`users`, `user_sessions`) | 🔒 Chỉ hiển thị lối vào gọn nhẹ (không chặn đọc) | ✅ Đã kích hoạt (đổi tên, đổi mật khẩu, đăng xuất 1/tất cả thiết bị) |
| Lưu vĩnh viễn & Đắp trực tiếp chapter từ MySQL DB (`story_chapters`) | ❌ Tắt hoàn toàn (chỉ dùng cache trình duyệt) | ✅ Bật tự động (lưu không giới hạn, trùng truyện+chap+web đắp DB ngay) |
| Tự động ghi Lịch sử đọc & Tiến độ (`user_read_chapters`: `last_page_index`, `is_completed`) | ❌ Tắt hoàn toàn (0 tracking gửi server) | ✅ Bật tự động (debounce ≥ 2.5s, liên kết `chapter_id`) |
| Danh sách **"Đọc tiếp" 1 chạm** & Lịch sử đọc chi tiết (Popup + Options) | 🔒 Hiển thị card giới thiệu nâng cấp + nút Đăng nhập/Đăng ký | ✅ Xem đầy đủ, lọc Manga/Novel, tìm kiếm, mở lại 1 chạm, xóa |
| **Kho Quản lý Chapter DB** (duyệt, đọc offline, sửa bản dịch đồng bộ `overlay_data`, xuất `.txt`/`.json`, xóa) | 🔒 Hiển thị màn hình yêu cầu đăng nhập để mở khóa | ✅ Toàn quyền duyệt, đọc, sửa, xuất và xóa chapter trong DB |
| Chỉ báo & nút **"🔖 Tiếp tục vị trí cũ (#N)"** trên thanh nổi Shadow DOM | ❌ Không hiển thị (giữ nguyên thanh nổi v2.1) | ✅ Hiển thị khi mở lại chapter đang đọc dở |

---

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Tách biệt Chế độ Khách (Cache Trình duyệt) & Cổng Đăng ký / Đăng nhập Thành viên (Priority: P1)

Người dùng mở NovelLens AI có thể đọc và dịch ngay mà **không cần tạo tài khoản**: ở chế độ Khách, toàn bộ trải nghiệm Web Novel & Truyện tranh hoạt động y hệt phiên bản trước và chỉ sử dụng **cache trình duyệt** (`chrome.storage.local`), hoàn toàn không gửi yêu cầu đọc/ghi MySQL DB và không bị popup đăng nhập làm phiền. Khi người dùng muốn nâng cấp lên các tính năng Phase 2 (lưu lịch sử đọc xuyên suốt, lưu trữ không giới hạn & quản lý kho chapter trên MySQL DB), họ bấm vào khu vực **Tài khoản / Nâng cấp Phase 2** (tách biệt rõ trong Popup và trang Options) để đăng ký tài khoản mới hoặc đăng nhập, duy trì phiên đăng nhập 30 ngày, cập nhật hồ sơ/mật khẩu và đăng xuất an toàn (thu hồi phiên trong `user_sessions`).

**Why this priority**: Thiết lập ngay từ đầu ranh giới sản phẩm cốt lõi của Phase 2 — vừa giữ trải nghiệm không ma sát cho người dùng phổ thông (chỉ cần cache trình duyệt), vừa tạo cổng kích hoạt rạch ròi cho toàn bộ tính năng nâng cấp có tài khoản.

**Independent Test**: (1) Ở trạng thái chưa đăng nhập, dịch 1 chap Novel & 1 chap Manga → xác nhận bản dịch lưu vào `chrome.storage.local` và **0 request** `GET /api/chapters/lookup` hay `POST /api/chapters` được gửi tới DB server; các tab Phase 2 hiện màn hình mời đăng nhập sạch sẽ. (2) Đăng ký tài khoản mới → xác nhận mở khóa lập tức toàn bộ tính năng Phase 2, phiên còn sau khi tải lại extension → đổi tên/mật khẩu → đăng xuất (token cũ nhận `401` và extension tự động quay về chế độ Khách dùng cache trình duyệt).

**Acceptance Scenarios**:

1. **Given** người dùng chưa đăng nhập (Chế độ Khách), **When** người dùng dịch Web Novel hoặc Truyện tranh (kể cả khi Local DB Server đang chạy hoặc đang tắt), **Then** tiện ích hoạt động đầy đủ như phiên bản trước, chỉ lưu/đọc từ cache trình duyệt (`chrome.storage.local`), KHÔNG gọi API lookup/save DB và KHÔNG ghi lịch sử đọc.
2. **Given** người dùng chưa đăng nhập mở mục **Tài khoản / Lịch sử đọc / Kho Chapter DB** (trong Popup hoặc Options), **When** màn hình hiển thị, **Then** giao diện trình bày rõ sự khác biệt giữa **Chế độ Khách (Cache trình duyệt)** và **Thành viên Phase 2 (Lịch sử đọc + Kho DB vĩnh viễn)** kèm form Đăng nhập / Đăng ký mà không cản trở các tab dịch truyện chính.
3. **Given** DB Server đang chạy và người dùng điền `username`, `email`, `password` (≥ 6 ký tự), `display_name` hợp lệ rồi bấm "Đăng ký", **Then** hệ thống tạo tài khoản trong `users`, tự động đăng nhập (tạo phiên trong `user_sessions`), lưu session token trong `chrome.storage.local` tách theo origin `dbApiUrl`, và mở khóa ngay toàn bộ tính năng Phase 2.
4. **Given** người dùng đã đăng nhập, **When** người dùng bấm "Đăng xuất" (hoặc "Đăng xuất tất cả thiết bị"), **Then** hệ thống thu hồi phiên trong `user_sessions`, xóa token khỏi `chrome.storage.local`, dừng ngay mọi luồng tracking lịch sử đọc / đồng bộ DB, và quay mượt về Chế độ Khách (cache trình duyệt).
5. **Given** phiên đăng nhập trên server đã hết hạn hoặc bị thu hồi (`401 Unauthorized`), **When** extension gọi API có xác thực, **Then** extension tự động xóa phiên cũ, chuyển về Chế độ Khách (cache trình duyệt) kèm thông báo nhẹ "Phiên đăng nhập đã hết hạn — bạn vẫn có thể đọc với cache trình duyệt hoặc đăng nhập lại để bật đồng bộ DB".

---

### User Story 2 - Tự động Ghi nhận Lịch sử Đọc & "Đọc tiếp" 1 Chạm cho Thành viên (Priority: P1)

Riêng khi người dùng **đã đăng nhập**, mỗi khi dịch xong hoặc đắp từ DB một chapter Truyện tranh (`manga`) hay Truyện chữ (`novel`), hệ thống tự động lưu/cập nhật bản ghi vào `user_read_chapters` (tự động gắn `chapter_id` tới `story_chapters` nếu có), đồng thời theo dõi tiến độ cuộn đọc (`last_page_index` và `is_completed`) có debounce ≥ 2.5s. Trong khu vực Phase 2 riêng biệt ở Popup (**"Đọc tiếp"**) và trang Options (**"Lịch sử đọc"**), thành viên xem được danh sách truyện đang đọc gần nhất (nhóm theo từng bộ truyện hoặc lịch sử từng chapter), lọc theo Truyện tranh / Truyện chữ, tìm theo tên truyện, bấm 1 chạm để mở lại đúng `chapter_url`, và xóa bản ghi lịch sử khi muốn.

**Why this priority**: Là động lực chính để người dùng đăng ký/đăng nhập trong Phase 2 — lưu giữ trọn vẹn hành trình đọc truyện xuyên suốt nhiều website (Naver, Kakao, NovelFire, Qidian...) và nhiều phiên trình duyệt.

**Independent Test**: (1) Xác nhận khi chưa đăng nhập, cuộn/dịch truyện không phát sinh request `POST /api/read-history`. (2) Đăng nhập → dịch/đọc 1 chap Manga (dừng cuộn giữa chap 3s) & 1 chap Novel → mở mục **Đọc tiếp** trong Popup thấy đủ 2 bộ truyện với vị trí đọc và thời gian → bấm "Đọc tiếp" mở đúng `chapter_url` → xóa 1 dòng lịch sử và reload xác nhận đã xóa.

**Acceptance Scenarios**:

1. **Given** người dùng đã đăng nhập và bật đồng bộ DB, **When** một chapter Truyện tranh hoặc Truyện chữ được dịch xong hoặc đắp từ DB thành công, **Then** Service Worker tự động lưu đồng thời bản dịch vào `story_chapters` và ghi nhận lịch sử vào `user_read_chapters` (có gắn `chapter_id`).
2. **Given** người dùng đã đăng nhập đang cuộn đọc một chapter trên web truyện, **When** người dùng dừng cuộn ít nhất 2.5 giây tại ảnh thứ `N` (Manga) hoặc đoạn thứ `N` (Novel), **Then** hệ thống gửi `POST /api/read-history` cập nhật `last_page_index = N`, tự đặt `is_completed = 1` khi cuộn đạt ≥ 85% cuối chương (hoặc `0` nếu đang đọc dở).
3. **Given** thành viên đã đọc nhiều chapter của cùng một bộ truyện (VD: Chap 43, 44, 45 của *Solo Leveling*), **When** mở mục **"Đọc tiếp"** trong Popup, **Then** danh sách hiển thị gọn mỗi bộ truyện 1 thẻ mới nhất (Chap 45 kèm tiến độ & tổng số chap đã đọc), đồng thời cho phép xem lịch sử từng chapter trong trang Options.
4. **Given** thành viên bấm xóa một dòng trong Lịch sử đọc, **When** thao tác hoàn tất, **Then** hệ thống gọi `DELETE /api/read-history/:id` (chỉ xóa bản ghi thuộc đúng `user_id` hiện tại) mà không ảnh hưởng dữ liệu bản dịch trong `story_chapters`.
5. **Given** tiện ích đang tắt (`extensionEnabled = false`), chế độ đọc đang tạm dừng (`webNovelPaused` / `mangaPaused`), bị Domain Guard chặn, hoặc người dùng vừa đăng xuất, **When** người dùng cuộn trang, **Then** hệ thống KHÔNG gửi bất kỳ yêu cầu ghi lịch sử đọc nào.

---

### User Story 3 - Đồng bộ & Kho Quản lý Chapter DB Vĩnh viễn cho Thành viên (Priority: P2)

Khi **đã đăng nhập**, thay vì bị giới hạn ở bộ nhớ đệm 5 chương Manga / 600 đoạn Novel trên trình duyệt như chế độ Khách, toàn bộ chapter đã dịch của thành viên được tự động lưu vĩnh viễn vào `story_chapters` trên MySQL DB và đắp trực tiếp tức thì ở lần mở lại. Tại trang Options Dashboard → tab **"Kho Chapter DB"** (chỉ mở khóa khi đã đăng nhập), thành viên có thể tìm kiếm theo tên truyện, lọc theo loại (`manga` / `novel`) và website, phân trang, **mở trình đọc lại offline**, **chỉnh sửa trực tiếp bản dịch đã lưu** (tự động đồng bộ cả `content` lẫn `overlay_data` để lần sau mở web gốc đắp ngay bản đã sửa), xuất file `.txt` / `.json`, mở link gốc `source_url`, hoặc xóa chapter khỏi DB.

**Why this priority**: Nâng giá trị của tài khoản Phase 2 lên mức hoàn chỉnh — không chỉ nhớ "đã đọc tới đâu" mà còn giúp thành viên làm chủ, chỉnh sửa và đọc lại toàn bộ kho bản dịch đã tích lũy mà không phải mở DBeaver/MySQL Workbench.

**Independent Test**: (1) Ở chế độ Khách, mở Options → tab Kho Chapter DB chỉ hiển thị màn hình giới thiệu & nút Đăng nhập/Đăng ký. (2) Đăng nhập → mở tab Kho Chapter DB thấy thống kê và danh sách phân trang → lọc `novel`, tìm theo tên → mở xem chi tiết → sửa 1 đoạn văn và bấm Lưu → mở lại `GET /api/chapters/lookup` hoặc reload trang truyện xác nhận bản dịch mới được đắp trực tiếp → xuất `.txt` → xóa chapter test.

**Acceptance Scenarios**:

1. **Given** người dùng chưa đăng nhập mở Options → tab **Kho Chapter DB**, **When** trang tải xong, **Then** giao diện hiển thị trạng thái khóa gọn gàng giải thích rằng Khách đang dùng cache trình duyệt và mời Đăng nhập / Đăng ký để mở khóa Kho Chapter DB.
2. **Given** thành viên đã đăng nhập mở tab **Kho Chapter DB**, **When** dữ liệu tải xong, **Then** hiển thị thanh thống kê (tổng chapter, truyện tranh, truyện chữ), danh sách phân trang kèm bộ lọc loại truyện, website, và ô tìm kiếm theo tên truyện (debounce 300ms).
3. **Given** thành viên chọn "Xem / Đọc" một chapter trong Kho Chapter DB, **When** modal chi tiết mở ra, **Then** hệ thống gọi `GET /api/chapters/:id` để tải đầy đủ `content` và `overlay_data`, hiển thị đẹp mắt theo đoạn văn (`novel`) hoặc theo từng ảnh `[Ảnh 1], [Ảnh 2]...` (`manga`).
4. **Given** thành viên chỉnh sửa nội dung bản dịch (từng đoạn `overlay_data.paragraphs` cho novel hoặc từng `translatedText` cho manga) và bấm "Lưu bản sửa", **When** hoàn tất, **Then** hệ thống gọi `PATCH /api/chapters/:id`, cập nhật đồng bộ cả `content` và `overlay_data` (giữ nguyên hash/tọa độ `box_2d` và khóa duy nhất) để lần mở web gốc sau đắp chuẩn bản đã chỉnh sửa.
5. **Given** thành viên bấm "Xuất TXT" / "Xuất JSON" hoặc "Xóa" (có xác nhận), **When** thực thi, **Then** tải về file UTF-8 sạch sẽ hoặc gọi `DELETE /api/chapters/:id` (giữ nguyên lịch sử đọc với `chapter_id = NULL` theo ràng buộc khóa ngoại).

---

### User Story 4 - Kiến trúc Hybrid Local-First & Sẵn sàng Triển khai VPS/Cloud (Priority: P2)

Thành viên mặc định kết nối tới Local MySQL Bridge Server tại `http://127.0.0.1:3845` không cần cấu hình phức tạp. Khi muốn triển khai lên VPS/Cloud (HTTPS) để dùng chung trên nhiều thiết bị hoặc chia sẻ nhóm, admin cấu hình biến môi trường (`SERVER_MODE=cloud`, `REQUIRE_AUTH_FOR_WRITE=true`, `CORS_ALLOWED_ORIGINS`, `MYSQL_SSL`, `RATE_LIMIT_*`, `TRUST_PROXY`) trên cùng codebase `server/`. Trên Extension, người dùng chuyển nhanh giữa Preset **Local DB** và **Cloud / VPS** trong khu vực cài đặt Phase 2; Extension tự đọc capabilities từ `GET /api/health`, cách ly hoàn toàn session token theo từng origin `dbApiUrl` (không bao giờ gửi token Local sang Cloud), và tự hiển thị badge chế độ máy chủ.

**Why this priority**: Đảm bảo lộ trình mở rộng từ máy cá nhân lên Cloud VPS liền mạch mà không phải viết lại Extension hay Backend, đồng thời bảo vệ an toàn các endpoint tài khoản và ghi dữ liệu.

**Independent Test**: Khởi chạy server ở chế độ `SERVER_MODE=cloud`, `REQUIRE_AUTH_FOR_WRITE=true`, `CORS_ALLOWED_ORIGINS=chrome-extension://*` → kiểm tra `/api/health` trả về `serverMode: "cloud"`, `authRequiredForWrite: true` → gọi `POST/PATCH/DELETE /api/chapters` không có token bị chặn `401` → đăng nhập lấy token rồi gọi lại thành công `200` → vượt ngưỡng login nhận `429` + `Retry-After` → đổi `dbApiUrl` trên Extension xác nhận 0 rò rỉ token giữa 2 origin.

**Acceptance Scenarios**:

1. **Given** server chạy cấu hình Local mặc định (`SERVER_MODE=local`), **When** kiểm tra `GET /api/health`, **Then** trả về `apiVersion: "2.0"`, `serverMode: "local"`, `authRequiredForWrite: false` (vẫn tương thích ngược với kiểm thử nội bộ Phase 1, trong khi phía Extension vẫn tách biệt Khách dùng cache trình duyệt và Thành viên đăng nhập dùng MySQL DB).
2. **Given** server chạy chế độ Cloud (`REQUIRE_AUTH_FOR_WRITE=true`), **When** client không gửi Bearer token hợp lệ gọi `POST /api/chapters`, `PATCH /api/chapters/:id`, hoặc `DELETE /api/chapters/:id`, **Then** server từ chối `401 Unauthorized`.
3. **Given** một IP gửi vượt ngưỡng request (mặc định 15 req / 15 phút) tới `/api/auth/login` hoặc `/api/auth/register`, **When** vượt ngưỡng, **Then** server trả về `429 Too Many Requests` kèm header `Retry-After`.
4. **Given** người dùng đã đăng nhập ở Local Server (`http://localhost:3845`) rồi chuyển `dbApiUrl` sang Cloud Server (`https://api.novellens.example`), **When** Extension gọi API, **Then** Extension KHÔNG gửi token Local sang Cloud, tự chuyển về trạng thái chưa đăng nhập cho origin Cloud, và tự khôi phục phiên Local khi chuyển ngược lại.
5. **Given** MySQL 8 dùng `caching_sha2_password` ở Local không TLS hoặc Cloud MySQL yêu cầu TLS, **When** cấu hình `MYSQL_ALLOW_PUBLIC_KEY_RETRIEVAL` / `MYSQL_SSL` trong `server/.env`, **Then** cả `server/init-db.js` và `server/src/index.js` kết nối ổn định không lỗi xác thực RSA.

---

### User Story 5 - Chỉ báo Trạng thái & Nhảy Nhanh Vị trí Đọc Dở trên Trang Truyện cho Thành viên (Priority: P3)

Riêng khi người dùng **đã đăng nhập** và mở lại một chapter đang đọc dở (`is_completed = 0`, `last_page_index > 0`), thanh công cụ nổi Shadow DOM (`toolbar.js`) hiển thị một nút nhỏ gọn **"🔖 Tiếp tục vị trí cũ (#N)"** để cuộn mượt tới đúng ảnh manga hoặc đoạn văn novel đang đọc dở. Ở chế độ Khách, thanh công cụ nổi giữ nguyên 100% gọn nhẹ như phiên bản trước, không hiển thị các chỉ báo tài khoản/DB.

**Why this priority**: Hoàn thiện trải nghiệm đọc liền mạch cho thành viên ngay trên trang gốc mà không thay đổi thói quen của người dùng chế độ Khách.

**Independent Test**: (1) Chế độ Khách: mở trang truyện xác nhận thanh nổi Shadow DOM không hiện nút resume DB. (2) Thành viên đã đăng nhập: lưu bản ghi đọc dở `last_page_index = 10, is_completed = 0` cho 1 chap Manga → mở lại URL chap đó → thấy nút `"🔖 Tiếp tục ảnh #11"` trong Shadow DOM → bấm vào cuộn mượt tới đúng ảnh thứ 11.

**Acceptance Scenarios**:

1. **Given** thành viên đã đăng nhập mở lại chapter có lịch sử đọc dở (`is_completed = 0`, `last_page_index > 0`), **When** trang tải xong và thanh công cụ nổi hoạt động, **Then** thanh nổi Shadow DOM hiện nút gọn `"🔖 Tiếp tục vị trí cũ (#N)"` không che nội dung truyện.
2. **Given** nút `"🔖 Tiếp tục vị trí cũ (#N)"` đang hiển thị, **When** thành viên bấm vào, **Then** trang cuộn mượt (`scrollIntoView({ behavior: 'smooth', block: 'start' })`) tới đúng ảnh/đoạn thứ `N` và ẩn gợi ý sau khi nhảy tới nơi.

---

### Edge Cases

- **Chuyển đổi giữa Khách ↔ Thành viên ngay khi đang đọc truyện**:
  - Đang ở Chế độ Khách (dịch và lưu cache trình duyệt) → bấm Đăng nhập: lập tức kích hoạt đồng bộ DB & ghi nhận lịch sử đọc cho các chương dịch/đọc tiếp theo, vẫn đọc được cache trình duyệt đang có.
  - Đang ở Chế độ Thành viên → bấm Đăng xuất: dừng ngay `ReadingTracker`, ngừng gọi API DB, xóa token của origin hiện tại, mọi thao tác đọc/dịch tiếp theo tự động chạy bằng cache trình duyệt mà không lỗi hay mất trang đang đọc.
- **Thành viên đã đăng nhập nhưng MySQL Bridge Server đang tắt (Offline)**:
  - Các yêu cầu lookup/save DB và ghi lịch sử đọc hết hạn an toàn trong `<= 3s` và **tự động fallback về cache trình duyệt** để việc đọc/dịch không bao giờ bị gián đoạn; màn hình Tài khoản / Lịch sử / Kho Chapter DB báo rõ "Chưa kết nối được MySQL Bridge Server" kèm nút "Thử lại".
- **Token hết hạn hoặc tài khoản bị khóa (`is_active = 0`)**:
  - Response `401` tự dọn `AUTH_SESSIONS[origin]`, đưa extension về Chế độ Khách (cache trình duyệt) và hiện thông báo đăng nhập lại 1 lần (không retry lặp vô hạn).
- **Chuyển `dbApiUrl` giữa Local và Cloud**:
  - Token lưu tách theo origin `{ [normalizedOrigin]: { token, expiresAt, user } }`; không bao giờ gửi nhầm token giữa hai máy chủ.
- **Chuẩn hóa URL & Tên truyện khi ghi lịch sử**:
  - Query tracking (`?utm_source=...`), fragment (`#...`), ký tự đặc biệt trong tên truyện vẫn ánh xạ đúng 1 bản ghi duy nhất theo `(user_id, story_name, chapter, website, story_type)`.
- **Mở nhiều tab truyện cùng lúc**:
  - Trạng thái đăng nhập/đăng xuất đồng bộ tức thì giữa Popup, Options và các tab đang mở qua `chrome.storage.onChanged`; tiến độ đọc của Tab A không ghi đè Tab B.
- **Chapter có dữ liệu lớn (Webtoon 60+ ảnh / Novel 1000+ đoạn)**:
  - `GET /api/chapters` chỉ trả về `content_preview` (240 ký tự), KHÔNG trả về `overlay_data`; chỉ `GET /api/chapters/:id` mới tải toàn bộ payload chi tiết.
- **Chỉnh sửa chapter giữ vẹn `overlay_data`**:
  - Sửa từng đoạn novel hoặc từng khung thoại manga giữ nguyên hash/tọa độ `box_2d` để đắp trực tiếp lên web gốc vẫn chuẩn xác 100%.
- **Không hardcode mật khẩu trong source code**:
  - Loại bỏ fallback mật khẩu `'12345678'` trong `server/src/index.js`; mật khẩu chỉ đọc từ `server/.env` / biến môi trường.

---

## Requirements *(mandatory)*

### Functional Requirements

#### A. Tách biệt Chế độ Khách (Browser Cache) & Cổng Kích hoạt Thành viên Phase 2
- **FR-001**: When the user is NOT signed in (**Guest Mode**), the extension MUST operate 100% identically to Phase 1 (v2.1) using **browser cache only** (`chrome.storage.local`: `TRANSLATION_CACHE`, `MANGA_CHAPTER_CACHE`), MUST NOT invoke MySQL DB chapter lookup/save (`DB_LOOKUP_CHAPTER`, `DB_SAVE_CHAPTER`) or reading history APIs (`POST /api/read-history`), and MUST NOT block translation behind login walls.
- **FR-002**: When the user IS signed in (**Authenticated Member Mode**), the extension MUST unlock all Phase 2 upgrades as a cleanly separated tier: MySQL DB chapter save & direct overlay (`story_chapters`), automatic reading history & progress tracking (`user_read_chapters`), 1-click "Đọc tiếp", Saved Chapter DB Library, and Shadow DOM quick-resume — while still keeping browser cache as instant offline fallback if the DB server is unreachable.
- **FR-003**: Extension UI MUST visually separate core Guest translation controls from Phase 2 Member features: in Guest Mode, Phase 2 entry points (**Lịch sử đọc / Đọc tiếp**, **Kho Chapter DB**, **Tài khoản**) MUST present a clear, non-intrusive upgrade card explaining Guest (Browser Cache) vs. Member (Account + DB Sync & History) with Login/Register buttons.

#### B. Tài khoản & Quản lý Phiên (Authentication & Account)
- **FR-004**: Server MUST provide user registration (`POST /api/auth/register` with `auto_login` session issuance), login by `username` or `email` (`POST /api/auth/login`), profile fetch (`GET /api/auth/me`), profile/password update (`PATCH /api/auth/me`), single-session logout (`POST /api/auth/logout`), and revoke-all-sessions logout (`POST /api/auth/logout-all`).
- **FR-005**: Extension MUST provide compact Account bar + inline Login/Register drawer in Popup and a dedicated **Tài khoản & Máy chủ** section in Options Dashboard (edit `display_name`, change password, logout, logout all devices).
- **FR-006**: Extension MUST store Bearer tokens exclusively in `chrome.storage.local` under `STORAGE_KEYS.AUTH_SESSIONS` keyed by normalized `dbApiUrl` origin, route all authenticated requests strictly through `src/background/service-worker.js` via `src/shared/db-client.js`, and never expose tokens to content scripts.
- **FR-007**: On any HTTP `401 Unauthorized`, Service Worker MUST immediately clear `AUTH_SESSIONS[origin]`, gracefully revert the extension to Guest Mode (browser cache), and notify open Popup/Options/Content tabs via `chrome.storage.onChanged`.
- **FR-008**: Server MUST purge expired sessions from `user_sessions` on startup and on a periodic background timer.

#### C. Lịch sử Đọc & "Đọc tiếp" (Reading History — Authenticated Only)
- **FR-009**: For authenticated users (`auth.loggedIn === true` and `autoTrackReadHistory !== false`), Service Worker MUST automatically record/update `user_read_chapters` whenever a chapter finishes translating or hits MySQL DB overlay, auto-linking `chapter_id` to `story_chapters.id`.
- **FR-010**: For authenticated users only, Content Script MUST track reading progress (`last_page_index`, `is_completed`) via passive rAF-throttled + debounced (`>= 2500ms`) observation, strictly respecting `extensionEnabled`, pause switches, and Domain Change Guard, and stopping immediately upon logout.
- **FR-011**: Server MUST provide `GET /api/read-history` (with `total`, `story_type`, `story_name`, `website`, exact `chapter` filter, pagination), `GET /api/read-history/resume` (latest chapter per `(story_name, website, story_type)` + `chapters_read_count`), and `DELETE /api/read-history/:id` (strictly scoped to `user_id`).
- **FR-012**: Extension MUST provide a **"Đọc tiếp"** panel in Popup and full **"Lịch sử đọc"** dashboard in Options (grouped Continue Reading + full chronological log, Manga/Novel filter, search, 1-click open `chapter_url`, delete entry).
- **FR-013**: For authenticated users only, Shadow DOM floating toolbar (`toolbar.js`) MUST display a discreet `"🔖 Tiếp tục vị trí cũ (#N)"` quick-resume control when opening an unfinished chapter (`is_completed = 0`, `last_page_index > 0`) and smoothly scroll to index `N` on click.

#### D. Kho Quản lý Chapter DB (Saved Chapter Library — Authenticated Only)
- **FR-014**: Server MUST provide `GET /api/chapters` (with `total`, `limit`, `offset`, `sort`, `story_type`, `story_name`, `website`, omitting `overlay_data`), `GET /api/stories` (story-level grouped summaries), `GET /api/chapters/:id` (full `content` + parsed `overlay_data`), and `PATCH /api/chapters/:id` (updating `content` and/or `overlay_data`).
- **FR-015**: Extension Options Dashboard MUST provide a **"Kho Chapter DB"** view (unlocked when signed in) supporting search, `manga`/`novel` & website filters, pagination, offline chapter reader modal, structured translation editor (updating `overlay_data` + regenerating `content`), `.txt`/`.json` download, open `source_url`, and confirmed deletion (`DELETE /api/chapters/:id`).
- **FR-016**: Popup MUST provide quick deep-link shortcuts (with saved chapter count badge when signed in) to `options.html#library` and `options.html#history`.

#### E. Kiến trúc Hybrid Local/Cloud & Bảo mật
- **FR-017**: `GET /api/health` MUST return `{ ok, apiVersion, serverMode, authRequiredForWrite, database, counts }`, maintaining backward compatibility with Phase 1 keys.
- **FR-018**: Server MUST support Hybrid `.env` configuration (`SERVER_MODE`, `REQUIRE_AUTH_FOR_WRITE`, `CORS_ALLOWED_ORIGINS`, `MYSQL_SSL`, `MYSQL_ALLOW_PUBLIC_KEY_RETRIEVAL`, `RATE_LIMIT_AUTH_MAX`, `RATE_LIMIT_AUTH_WINDOW_MS`, `TRUST_PROXY`). When `REQUIRE_AUTH_FOR_WRITE=true`, `POST /api/chapters`, `PATCH /api/chapters/:id`, and `DELETE /api/chapters/:id` MUST require a valid Bearer token (`401` otherwise).
- **FR-019**: Extension Settings (Popup & Options) MUST offer a clean Local (`http://localhost:3845`) vs. Cloud/VPS HTTPS URL preset switcher with URL validation, server mode badge (`Local DB` / `Cloud DB`), and origin-isolated auth sessions.
- **FR-020**: `database/schema.sql` MUST stay 100% backward-compatible with Phase 1 (`IF NOT EXISTS` / `CREATE OR REPLACE VIEW`), and all new backend routes, auth/tier gating, `db-client.js` methods, and editor helpers MUST pass automated `npm test` suites without requiring a live MySQL server.

### Key Entities

- **User (`users`)**: Tài khoản thành viên (`id`, `username`, `email`, `password_hash`, `display_name`, `avatar_url`, `role`, `is_active`, `last_login_at`, `created_at`, `updated_at`).
- **UserSession (`user_sessions`)**: Phiên đăng nhập xác thực Bearer token (`id`, `user_id`, `token_hash` SHA-256, `device_info`, `expires_at`, `created_at`).
- **StoryChapter (`story_chapters`)**: Kho bản dịch chapter vĩnh viễn trên MySQL (`id`, `story_name`, `story_type`, `chapter`, `website`, `content`, `overlay_data`, `source_url`, `source_lang`, `target_lang`, `saved_at`, `updated_at`) — khóa duy nhất `(story_name, chapter, website, story_type)`.
- **UserReadChapter (`user_read_chapters`)**: Lịch sử đọc của từng thành viên (`id`, `user_id`, `chapter_id` nullable FK → `story_chapters.id`, `story_name`, `story_type`, `chapter`, `website`, `chapter_url`, `last_page_index`, `is_completed`, `read_at`, `created_at`).
- **ScopedAuthSession (`chrome.storage.local[AUTH_SESSIONS]`)**: Map phiên đăng nhập tách theo origin `dbApiUrl`, quyết định trạng thái **Guest Tier** (chỉ cache trình duyệt) hay **Member Tier** (kích hoạt toàn bộ nâng cấp Phase 2).

---

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001 (Zero Impact on Guest Mode)**: Ở chế độ Khách (chưa đăng nhập), **100%** chức năng dịch Web Novel & Truyện tranh hoạt động y hệt v2.1 bằng cache trình duyệt với **0 request DB** (`lookup`/`save`/`read-history`) và **0 thông báo bắt đăng nhập** khi đang đọc truyện.
- **SC-002 (Fast Onboarding to Phase 2)**: Người dùng có thể đăng ký/đăng nhập mở khóa Phase 2 trong **< 45 giây**, phiên duy trì ổn định qua các lần khởi động lại trình duyệt, và khi bấm Đăng xuất sẽ quay về chế độ Khách (cache trình duyệt) tức thì trong **< 1 giây**.
- **SC-003 (Reliable Member Tracking)**: 100% chapter được thành viên dịch xong hoặc đắp từ DB tự động ghi nhận vào `user_read_chapters` trong **< 1 giây** mà không gián đoạn việc đọc.
- **SC-004 (Fast Library & Resume Queries)**: Danh sách **"Đọc tiếp"** (Popup) và **"Kho Chapter DB"** (Options) hiển thị trang đầu trong **< 250ms** trên Local MySQL (với ≥ 1.000 chapter).
- **SC-005 (100% Edit-to-Overlay Fidelity)**: Chỉnh sửa bản dịch trong **Kho Chapter DB** và lưu lại → khi thành viên mở lại URL chapter gốc, bản dịch đã sửa được đắp trực tiếp chính xác **100%** mà không gọi lại AI.
- **SC-006 (Hybrid Security & Isolation)**: Chuyển đổi `dbApiUrl` giữa Local và Cloud mất **< 10 giây**, đạt **0 lần rò rỉ token** giữa hai origin, và chặn **100%** thao tác ghi ẩn danh khi `REQUIRE_AUTH_FOR_WRITE=true`.
- **SC-007 (Offline Resilience & Automated Tests)**: Khi DB Server tắt, thành viên vẫn đọc/dịch bình thường bằng fallback cache trình duyệt (phát hiện offline trong `<= 3s`); bộ `npm test` đạt **100% pass** (27 test Phase 1 + tối thiểu 18 test mới cho Phase 2 bao gồm kiểm thử tách biệt Guest/Member) trong **< 3 giây**.

---

## Assumptions

- Trình duyệt mục tiêu là Chromium Manifest V3 (Chrome, Edge, Brave, Cốc Cốc); Backend chạy Node.js `>= 18.0.0` và MySQL 5.7 / 8.0+.
- Cơ sở dữ liệu `novellens_db` tái sử dụng trực tiếp 4 bảng từ `database/schema.sql` (không phá vỡ dữ liệu hiện có).
- Người dùng không có nhu cầu tạo tài khoản vẫn sử dụng NovelLens AI hoàn toàn bình thường với bộ nhớ đệm trình duyệt (browser cache); việc đăng ký/đăng nhập là **cơ chế opt-in rõ ràng** để nâng cấp lên trải nghiệm lưu lịch sử đọc & kho chapter MySQL DB của Phase 2.
- Đồng bộ Hồ sơ Ngữ cảnh (`novels`) lên DB, tự học thuật ngữ AI, và cơ chế chia sẻ/kiểm duyệt bản dịch cộng đồng nhiều vai trò nằm ngoài phạm vi Phase 2 (dành cho Phase 3).
