# Kiến trúc mở rộng: Dịch Truyện Tranh trên Ảnh (Manga / Manhwa / Webtoon)

Thư mục `src/manga/` chuẩn bị sẵn nền tảng cho phiên bản **v2.0** của NovelLens AI nhằm hỗ trợ dịch chữ trực tiếp trên hình ảnh truyện tranh:

## Luồng xử lý 3 bước (3-Stage Pipeline)

1. **Nhận diện & Dịch bằng Gemini Multimodal Vision (`buildVisionPrompt`)**
   - Tận dụng cùng một **Hồ sơ Ngữ cảnh Truyện (Novel Context Profile)** (tên nhân vật, xưng hô, giọng điệu, thuật ngữ).
   - Gửi ảnh truyện dạng `inlineData` (base64) tới Gemini Vision để trả về danh sách các khung thoại gồm tọa độ chuẩn hóa `box_2d: [ymin, xmin, ymax, xmax]` (0..1000), văn bản gốc, bản dịch và loại khung (`speech`, `thought`, `narration`, `sfx`).

2. **Làm mờ chữ gốc trên ảnh (`Canvas Blur / Inpainting Mask`)**
   - Phủ một thẻ `<canvas>` khớp kích thước và vị trí với ảnh gốc (`position: absolute; pointer-events: none`).
   - Sử dụng `normalizeBBoxToPixels()` để xác định vùng chữ, cắt vùng ảnh tương ứng và vẽ lại với `ctx.filter = 'blur(10px)'` (hoặc chế độ phủ nền thích ứng màu bóng thoại) nhằm xóa mờ chữ gốc mà không phá vỡ khung hình.

3. **Chèn chữ phiên dịch tự động căn chỉnh (`planOverlayOperations`)**
   - Tự tính toán cỡ chữ (`fontSizePx`) phù hợp diện tích khung thoại và tự ngắt dòng (`word-wrap`) căn giữa, có viền sáng/tối (`strokeText`) giúp dễ đọc trên mọi nền.
   - Hỗ trợ nút bật/tắt nhanh để xem lại ảnh gốc bất cứ lúc nào.
