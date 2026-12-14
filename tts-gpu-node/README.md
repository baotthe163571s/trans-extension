# NovelLens AI — VieNeu-TTS GPU Worker Node (RTX 3050 6GB+)

GPU Worker Node chạy **VieNeu-TTS** bằng card NVIDIA trên PC cá nhân, kết nối an toàn với **Render Backend** (`/api/tts/speak`) qua **Cloudflare Tunnel** để phục vụ nhiều người dùng (kèm phân quyền RBAC & tự động fallback về Edge TTS khi PC tắt máy).

## Kiến trúc
```
Extension (Nhiều User)
   ──► Render Backend (/api/tts/speak + RBAC + Fallback)
          ──► Cloudflare Tunnel (HTTPS + X-Internal-Secret)
                 ──► PC RTX 3050 (Docker VieNeu-TTS GPU + Queue + Disk Cache)
```

## Bước 1: Chuẩn bị trên PC (Windows + NVIDIA RTX 3050)
1. Cài **Docker Desktop** (bật WSL 2 backend).
2. Sao chép `.env.example` thành `.env` trong thư mục `tts-gpu-node/` và đặt `VIENEU_INTERNAL_SECRET`.

## Bước 2: Chạy thử cục bộ bằng Docker GPU
```powershell
cd tts-gpu-node
docker compose up -d --build
```
Kiểm tra GPU đã nhận CUDA chưa:
```powershell
curl http://127.0.0.1:23333/health
```
Kết quả mẫu: `"cuda": true`, `"name": "NVIDIA GeForce RTX 3050"`.

## Bước 3: Mở ra Internet cho Render Backend (Cloudflare Tunnel — Miễn phí)
1. Vào **Cloudflare Zero Trust → Networks → Tunnels → Create a tunnel**.
2. Copy `TUNNEL_TOKEN` dán vào `CLOUDFLARE_TUNNEL_TOKEN` trong `.env`.
3. Trong phần **Public Hostname**, cấu hình:
   - Subdomain/Domain: VD `tts.tenmiencuaban.com`
   - Service URL: `http://vieneu-tts:23333`
4. Khởi chạy kèm tunnel:
```powershell
docker compose --profile tunnel up -d
```

## Bước 4: Cấu hình biến môi trường trên Render Backend
Thêm các biến sau vào Render Dashboard (hoặc `server/.env`):
```env
VIENEU_GPU_URL=https://tts.tenmiencuaban.com
VIENEU_INTERNAL_SECRET=doi-chuoi-bi-mat-nay-truoc-khi-public
VIENEU_REQUIRE_AUTH=true
VIENEU_TIMEOUT_MS=18000
```
- Khi PC đang bật: người dùng chọn giọng `vieneu:Bình`, `vieneu:Ngọc`... sẽ được đọc bằng GPU RTX 3050.
- Khi PC tắt máy: Render Backend tự phát hiện offline (circuit-breaker 30s) và chuyển mượt sang **Edge Neural TTS** để người dùng không bị gián đoạn.
