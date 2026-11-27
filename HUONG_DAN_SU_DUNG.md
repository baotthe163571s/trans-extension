# 📚 NovelLens AI — Đọc Light Novel & Truyện Tranh Raw Mượt Như Bản Dịch Nhóm Dịch (Hoàn Toàn 0 Tốn API!)

> **Hết cảnh chờ nhóm dịch mòn mỏi. Hết cảnh đọc Google Translate "tôi – bạn" khô cứng, sai tên nhân vật, loạn xưng hô!**
>
> **NovelLens AI** là tiện ích trình duyệt miễn phí (Chrome / Edge / Brave / Cốc Cốc) giúp bạn đọc trực tiếp **Web Novel (Light Novel)** và **Truyện Tranh (Manga / Manhwa / Webtoon)** từ nguồn gốc nước ngoài (Hàn, Nhật, Anh, Trung...) với văn phong tự nhiên, đúng xưng hô võ hiệp/tiên hiệp/đời thường — và đặc biệt là **chạy 0 tốn quota API** bằng chính tài khoản Gemini Web của bạn!

---

## 🎯 Hook Giới Thiệu Sản Phẩm (Dành cho chia sẻ / đăng bài)

### Mẫu 1 — Ngắn gọn, đánh trúng nỗi đau (Facebook / Threads / Discord)
> **Đang cày bộ truyện Hàn/Nhật hay mà nhóm dịch drop, đọc raw bằng Google Translate thì tụt cảm xúc vì dịch "tôi – bạn" sai hết xưng hô?**
>
> Mình vừa làm xong **NovelLens AI** — extension trình duyệt dịch trực tiếp **Web Novel lẫn Truyện Tranh (Naver, Kakao Webtoon, Tapas...)** ngay trên trang gốc:
> - ✅ **0 tốn tiền API** — tận dụng trực tiếp Gemini Web (Free / Pro / Ultra) của chính bạn.
> - ✅ **Dịch chuẩn ngữ cảnh & văn phong** — võ hiệp ra *"ta – các ngươi, vận công điều tức"*, Light Novel ra đúng tính cách từng nhân vật.
> - ✅ **Đắp chữ trực tiếp lên ảnh truyện tranh** (kể cả suy nghĩ không có bong bóng) & tự ẩn tab Gemini chạy ngầm sau lần đầu, không nhảy qua nhảy lại khó chịu!
>
> Cài trong 30 giây, không cần code, không cần thẻ tín dụng 👇

### Mẫu 2 — Chuyên sâu cho cộng đồng đọc truyện / công nghệ
> **NovelLens AI v2.0** biến trình duyệt của bạn thành trình đọc truyện đa ngôn ngữ tích hợp AI:
> 1. **Truyện chữ (Web Novel):** Tự gom chương, giữ mạch hội thoại giữa các đoạn, đắp trực tiếp bản dịch **Thay thế** hoặc **Song ngữ**, tự dịch khi bấm Next/Back chương hoặc cuộn Infinite Scroll.
> 2. **Truyện tranh (Manhwa / Manga / Webtoon):** Quét toàn bộ ảnh chapter trên Naver / Kakao / Tapas, gửi cuốn chiếu sang Gemini Vision và đắp Canvas thích ứng ngay lên bóng thoại + chữ tự do không bong bóng.
> 3. **Miễn phí hoàn toàn (0 API Quota):** Tự động hóa phiên Gemini Web, chạy ẩn ngầm từ lần dịch thứ 2, lưu Cache 5 chương gần nhất để lật lại trang cũ tức thì.

---

## 📸 Ảnh Thực Tế Sản Phẩm

Dưới đây là kết quả **NovelLens AI v2.0** dịch trực tiếp từ bản raw tiếng Hàn trên webtoon sang tiếng Việt bằng chế độ **0 tốn API** và đắp Canvas trực tiếp lên ảnh:

| Dịch đúng sắc thái võ hiệp, địa danh & xưng hô (*"ta – các ngươi"*, *"Liên Hoa Phong của Hoa Sơn"*) | Dịch mượt hội thoại liền mạch (*"vận công điều tức"*, *"luyên thuyên câu giờ"*) |
| :---: | :---: |
| ![Demo dịch truyện tranh NovelLens AI 1](assets/screenshots/manga-demo-1.png) | ![Demo dịch truyện tranh NovelLens AI 2](assets/screenshots/manga-demo-2.png) |

---

## ✨ Tính Năng Nổi Bật

### 1. 🖼️ Chế độ Trans Truyện Tranh (Manga / Manhwa / Webtoon — 0 API)
- **Tối ưu cho các web truyện nước ngoài:** Tự động nhận diện ảnh chapter trên **Naver Webtoon (`comic.naver.com`)**, **Kakao Webtoon / KakaoPage**, **Tapas (`tapas.io`)**, Webtoons.com và hầu hết các trang đọc truyện tranh khác (vượt qua giới hạn CORS khi tải ảnh).
- **Dịch cả chapter theo kiểu cuốn chiếu:** Tự gom 2–4 ảnh/lần gửi sang Gemini Web — lô ảnh đầu tiên dịch xong là đắp lên đọc được ngay trong lúc nền tự dịch nối tiếp đến hết chap.
- **Nhận diện cả chữ KHÔNG có bong bóng:** Bắt đủ 5 loại văn bản trên ảnh:
  - Bong bóng thoại chuẩn (`speech`)
  - Suy nghĩ nhân vật có hoặc không có bong bóng (`thought` — hiển thị chữ *in nghiêng*)
  - Khung/dòng dẫn chuyện (`narration`)
  - Chữ tự do ngoài viền khung (`floating`) & tiếng động (`sfx` — chữ đậm có viền nổi bật)
- **Đắp Canvas thích ứng thông minh (3 chế độ):**
  - **Thông minh (`Smart`):** Tự hút màu nền viền bóng thoại để phủ sạch sẽ; với chữ đè lên nền tranh chi tiết sẽ làm mờ mềm (`Blur`) giữ trọn nét vẽ.
  - **Làm mờ mềm (`Blur`)** hoặc **Phủ màu nền (`Solid Fill`)** tùy chọn.
- **Soi ảnh gốc 1 chạm:** Bấm **👁️ Ẩn/Hiện bản dịch** bất cứ lúc nào để đối chiếu với tranh raw.

### 2. 📖 Chế độ Web Novel (Light Novel / Truyện Chữ)
- **Dịch 0 tốn API qua Gemini Web (Free / Pro / Ultra):** Tự trích xuất nội dung chương, dán & gửi sang Gem của bạn, rồi **đắp trực tiếp từng đoạn theo thời gian thực** (~0.8s/lần) ngay khi Gemini đang gõ.
- **Hồ sơ Ngữ cảnh Truyện (Context Profile):** Lưu tên nhân vật, giới tính, quy tắc xưng hô và bảng thuật ngữ riêng cho từng bộ truyện; tự động gắn theo URL truyện để đọc chương sau là tự nhận đúng hồ sơ.
- **2 chế độ hiển thị tức thì:**
  - **Thay thế trực tiếp:** Giữ nguyên giao diện/font/dark-mode của web truyện (nhấp đúp vào bất kỳ đoạn nào để xem câu gốc).
  - **Song ngữ (Gốc + Dịch):** Hiển thị bản dịch ngay dưới đoạn gốc để vừa đọc vừa học ngoại ngữ.
- **Hỗ trợ chọn vùng thủ công (Element Picker)**, chuột phải **Dịch đoạn đã chọn**, phím tắt **`Alt + Shift + T`**, và **tự động dịch khi chuyển chương (Next / Back)** hoặc **cuộn Infinite Scroll**.
- **Tùy chọn Gemini API (Không bắt buộc):** Ai muốn dùng thêm API Key + Google Search Grounding để tự tra cứu thông tin bộ truyện vẫn có thể bật trong tab Cài đặt.

### 3. ⚡ Trải Nghiệm Đọc Thông Minh & Không Làm Phiền
- **Ẩn tab/cửa sổ Gemini sau lần đầu dịch:** Lần đầu mở hiển thị để bạn kiểm tra tài khoản/Gem; từ lần thứ 2 trở đi Gemini tự chạy ngầm, **không nhảy tab hay bật cửa sổ đè lên trang truyện**. Có nút **👁️ Hiện Gemini** để mở lại khi cần.
- **Tự reset đoạn chat sau mỗi N lần** (mặc định 3 lần) giúp AI luôn tỉnh táo, không bị loãng ngữ cảnh.
- **Bộ nhớ đệm 5 chương gần nhất (5-Chapter LRU Cache):** Bấm Back quay lại chương vừa đọc hoặc tải lại trang là bản dịch hiện ra tức thì, không phải chờ dịch lại.
- **Domain Change Guard (0 quota):** Tự động tạm dừng dịch khi bạn chuyển sang trang web khác (Facebook, YouTube, web tin tức...) để tránh dịch nhầm.

---

## 🚀 Hướng Dẫn Cài Đặt (30 Giây — Không Cần Build)

1. **Tải mã nguồn dự án** về máy (clone bằng Git hoặc tải file ZIP rồi giải nén):
   ```bash
   git clone https://github.com/baotthe163571s/trans-extension.git
   ```
2. Mở trình duyệt **Chrome / Edge / Brave / Cốc Cốc** và vào trang quản lý tiện ích:
   - Chrome / Brave / Cốc Cốc: `chrome://extensions`
   - Edge: `edge://extensions`
3. Bật công tắc **Developer mode (Chế độ dành cho nhà phát triển)** ở góc trên bên phải.
4. Nhấn **Load unpacked (Tải tiện ích đã giải nén)** → chọn thư mục `trans-extension`.
5. Bấm biểu tượng mảnh ghép trên thanh công cụ trình duyệt và **Ghim (Pin) NovelLens AI** để dùng nhanh.

> 💡 **Mẹo cập nhật bản mới:** Sau này khi có bản cập nhật, bạn chỉ cần chạy `git pull` rồi bấm nút **Reload (`↻`)** trên thẻ tiện ích — **không cần xóa đi cài lại** để giữ nguyên toàn bộ cài đặt và hồ sơ truyện đã lưu.

---

## 🛠️ Hướng Dẫn Sử Dụng Chi Tiết

### Bước 1: Chuẩn bị Gem dịch chuẩn (Khuyên dùng — làm 1 lần dùng mãi mãi)
1. Truy cập [gemini.google.com](https://gemini.google.com/app) và đăng nhập tài khoản Google của bạn (Free / Pro / Ultra đều dùng được).
2. *(Tùy chọn để dịch hay & nhanh nhất)* Tạo **Gem** mới và nạp file hướng dẫn sẵn trong dự án:
   - **Cho Web Novel:** copy nội dung file [`GEM_INSTRUCTIONS.md`](GEM_INSTRUCTIONS.md) dán vào phần **Instructions** của Gem, rồi dán link Gem vào tab **Cài đặt** của NovelLens AI.
   - **Cho Truyện Tranh (Ảnh):** copy nội dung file [`GEM_MANGA_INSTRUCTIONS.md`](GEM_MANGA_INSTRUCTIONS.md) dán vào phần **Instructions** của một Gem riêng, dán link vào ô **Link Gem dịch ảnh riêng** trong màn hình **Trans Truyện Tranh** và bật công tắc **Lệnh siêu gọn** (mỗi lô ảnh chỉ gửi đúng 1 dòng lệnh, tốc độ phản hồi nhanh hơn rõ rệt!).

### Bước 2: Đọc & Dịch Truyện Tranh (Manhwa / Manga / Webtoon)
1. Mở một chapter truyện tranh bất kỳ trên **Naver Webtoon, Kakao Webtoon, Tapas...**
2. Bấm biểu tượng **NovelLens AI** → chọn chế độ **🖼️ Trans Truyện Tranh**.
3. Chọn **Ngôn ngữ gốc** (VD: Tiếng Hàn / Tiếng Anh) → **Dịch sang** (Tiếng Việt).
4. Tùy chỉnh nhanh (nếu muốn):
   - **Kiểu che chữ gốc:** Để mặc định **Thông minh (Bong bóng + Chữ tự do)**.
   - **Số ảnh / lô:** Mặc định **3 ảnh** (cân bằng tốt nhất giữa độ sắc nét và tốc độ).
   - Bật **Dịch cả suy nghĩ không bong bóng & chữ tự do/SFX** và **Ẩn tab/cửa sổ Gemini sau lần đầu dịch**.
5. Bấm **💎 Dịch Chapter Ảnh (0 tốn API)**:
   - Lần đầu tiên cửa sổ Gemini sẽ hiện ra và tự đính kèm ảnh + gửi lệnh dịch.
   - Từ lô ảnh thứ 2 trở đi, Gemini tự chạy ngầm — bạn cứ thoải mái cuộn đọc truyện, bản dịch sẽ tự đắp cuốn chiếu lên từng ảnh!
   - Muốn soi bản raw: bấm **👁️ Ẩn/Hiện bản dịch**.

### Bước 3: Đọc & Dịch Web Novel (Truyện Chữ)
1. Mở trang đọc chương truyện chữ (VD: Novellunar, NovelFire, Syosetsu...).
2. Bấm biểu tượng **NovelLens AI** → chọn chế độ **📖 Web Novel**.
3. *(Tùy chọn)* Chọn hoặc tạo **Hồ sơ Ngữ cảnh Truyện** để khóa tên nhân vật & cách xưng hô.
4. Chọn chế độ **Thay thế trực tiếp** hoặc **Song ngữ**, sau đó bấm **💎 Dịch với Gemini (0 tốn API)** (hoặc bấm trực tiếp trên thanh công cụ nổi ở góc dưới bên phải trang).
5. Khi đọc xong bấm **Next Chapter**: nếu bật **Tự động dịch với Gemini** trong Cài đặt, tiện ích sẽ tự động dịch chương mới cho bạn.

---

## ❓ Câu Hỏi Thường Gặp (FAQ)

- **Tôi có bắt buộc phải có Gemini API Key không?**
  → **Không!** Chế độ mặc định **Dịch với Gemini (0 tốn API)** hoạt động hoàn toàn miễn phí bằng tài khoản Gemini Web thông thường của bạn.
- **Làm sao xem lại tab/cửa sổ Gemini khi đã bật chế độ Ẩn sau lần đầu?**
  → Bấm nút **👁️ Hiện Gemini** ngay trên giao diện Truyện Tranh hoặc trong tab **Cài đặt** của popup.
- **Lỡ đổi sang web khác (Facebook, YouTube...) thì tiện ích có tự dịch lung tung không?**
  → Không, tính năng **Domain Change Guard** sẽ tự tạm dừng dịch khi bạn đổi tên miền. Ngoài ra bạn có thể bấm nút **⏻ Tắt** ngay trên đầu popup bất cứ lúc nào.

---

*Dự án mã nguồn mở tại: [github.com/baotthe163571s/trans-extension](https://github.com/baotthe163571s/trans-extension)*
