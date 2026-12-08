# NovelLens AI — Tiện ích Chrome/Edge dịch Light Novel theo ngữ cảnh

**NovelLens AI** là tiện ích trình duyệt (Chrome, Edge, Brave, Cốc Cốc — Manifest V3) giúp bạn đọc Light Novel / Web Novel từ nguồn nước ngoài mượt mà như bản dịch của dịch giả thực thụ, khắc phục hoàn toàn tình trạng dịch thô, sai xưng hô và sai tên nhân vật của Google Translate.

## Tính năng nổi bật

1. **Tra cứu Ngữ cảnh Truyện bằng Google Gemini + Google Search Grounding**
   - Hỗ trợ nhập tên truyện bằng **Tiếng Việt, Tiếng Anh, Tiếng Nhật hoặc Tiếng Trung** (VD: `Thất nghiệp chuyển sinh`, `Shadow Slave`, `Lord of the Mysteries`, `Re:Zero`...).
   - Tự động tra cứu thông tin bộ truyện trên Google (bao gồm cả tên gọi & thuật ngữ tiếng Việt quen thuộc trên Hako/DocLN/Wiki nếu có) để dựng **Hồ sơ Ngữ cảnh Truyện**:
     - Giọng điệu & phong cách văn chương của bộ truyện
     - Danh sách nhân vật chính, giới tính, tính cách & **quy tắc xưng hô chi tiết**
     - Bảng thuật ngữ, kỹ năng, cảnh giới, địa danh cố định
   - Lưu cục bộ và **tự động ghi nhớ theo URL bộ truyện** — đọc sang chương tiếp theo là tự nhận đúng hồ sơ mà không cần tìm lại.
   - Chỉnh sửa tự do mọi nhân vật, xưng hô, thuật ngữ và Xuất/Nhập file JSON tại trang **Quản lý Hồ sơ**.

2. **Chọn cặp ngôn ngữ linh hoạt & Dịch liền mạch theo mạch truyện**
   - Hỗ trợ chọn **Ngôn ngữ gốc** (Tự động nhận diện, Anh, Nhật, Trung, Hàn, Pháp, Đức, Tây Ban Nha, Nga, Việt) → **Ngôn ngữ dịch sang** (mặc định Tiếng Việt).
   - Cơ chế **Rolling Context Window** truyền 2–3 đoạn vừa dịch ở cuối lô trước sang lô tiếp theo giúp AI giữ mạch hội thoại và đại từ xưng hô nhất quán xuyên suốt chương.
   - Hiển thị kết quả từng lô ngay khi dịch xong (không cần chờ dịch hết cả chương dài).

3. **2 chế độ hiển thị chuyển đổi tức thì (không tốn thêm API)**
   - **Thay thế trực tiếp**: Giữ nguyên giao diện/font/dark-mode của trang đọc truyện. **Nhấp đúp** vào bất kỳ đoạn nào để xem nhanh câu gốc tiếng Anh/Nhật/Trung!
   - **Song ngữ (Gốc + Dịch)**: Hiển thị đoạn dịch ngay bên dưới đoạn gốc để vừa đọc vừa học ngoại ngữ.
   - Hỗ trợ **Chọn vùng truyện thủ công (Element Picker)** cho mọi website có cấu trúc lạ, **chuột phải → Dịch đoạn đã chọn**, và phím tắt **`Alt + Shift + T`**.

4. **Dịch Truyện Tranh (Manga / Manhwa / Webtoon — 0 tốn API)**
   - Tự động cắt ảnh dài (Auto-Slicer), đắp chữ trực tiếp lên Canvas (Smart / Blur / Solid Fill) cho cả bóng thoại, suy nghĩ không bong bóng & SFX, và xuất PDF đọc offline.

5. **Phase 2 (v2.2.0) — Tách biệt Chế độ Khách (Cache Trình duyệt) & Thành viên Đăng nhập (MySQL DB Hybrid)**
   - **Chế độ Khách (Không cần tài khoản)**: Đủ 100% tính năng dịch Web Novel & Truyện tranh, chỉ lưu cache ở trình duyệt (`chrome.storage.local`), không cần bật server hay đăng nhập.
   - **Chế độ Thành viên (Đăng ký / Đăng nhập)**: Mở khóa lưu & đắp trực tiếp chapter vĩnh viễn trên MySQL DB (`story_chapters`), tự động lưu lịch sử đọc & vị trí trang (`user_read_chapters`), **"Đọc tiếp" 1 chạm**, **Kho Quản lý Chapter DB** (tìm kiếm, đọc offline, sửa bản dịch đồng bộ `overlay_data`, xuất `.txt`/`.json`, xóa), và kiến trúc **Hybrid Local / Cloud VPS** (xem [`database/HUONG_DAN_MYSQL.md`](database/HUONG_DAN_MYSQL.md)).

---

## Hướng dẫn cài đặt (Không cần build!)

1. Mở trình duyệt Chrome / Edge / Brave / Cốc Cốc và truy cập:
   - Chrome: `chrome://extensions`
   - Edge: `edge://extensions`
2. Bật chế độ **Developer mode (Chế độ dành cho nhà phát triển)** ở góc trên.
3. Nhấn **Load unpacked (Tải tiện ích đã giải nén)** và chọn thư mục `novellens-extension/`.
4. Ghim biểu tượng **NovelLens AI** lên thanh công cụ trình duyệt.

## Hướng dẫn cấu hình Gemini API Key

1. Truy cập [Google AI Studio — API Keys](https://aistudio.google.com/apikey) và tạo một API Key (có gói miễn phí).
2. Bấm vào biểu tượng **NovelLens AI** → mở tab **Cài đặt** → dán API Key → bấm **Kiểm tra & Tải model** → **Lưu cài đặt**.
3. Mở một trang đọc Light Novel nước ngoài:
   - Nhập tên truyện (tiếng Việt hoặc tiếng Anh) → bấm **Tìm AI** để tạo hồ sơ ngữ cảnh.
   - Chọn **Ngôn ngữ gốc → Ngôn ngữ đích** và chế độ **Thay thế** hoặc **Song ngữ**.
   - Bấm **✨ Dịch chương truyện này** (hoặc nhấn `Alt + Shift + T`) và thưởng thức!

## Chạy kiểm thử tự động

```bash
cd novellens-extension
npm test
```
