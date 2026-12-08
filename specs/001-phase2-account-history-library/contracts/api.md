# HTTP API Contract: NovelLens AI Bridge Server (v2.0 — Hybrid Local/Cloud)

**Base URL**: `http://127.0.0.1:3845` (Local default) or `https://<your-domain>` (Cloud VPS)
**Content-Type**: `application/json; charset=utf-8`
**Auth Header**: `Authorization: Bearer <session_token>`

---

## 1. Hybrid Access Control Matrix

> **Extension Client Tier Rule**: Trên Extension, khi người dùng ở **Chế độ Khách (chưa đăng nhập)**, `service-worker.js` chỉ dùng **browser cache** (`chrome.storage.local`) và **không gọi** bất kỳ endpoint `/api/chapters*` hay `/api/read-history*` nào. Khi người dùng **đã đăng nhập (Thành viên Phase 2)**, Extension luôn đính kèm `Authorization: Bearer <token>` cho toàn bộ request Phase 2. Bảng dưới mô tả chính sách bảo vệ ở tầng Server (đảm bảo tương thích ngược test Phase 1 ở Local và bảo vệ nghiêm ngặt ở Cloud):

| Endpoint | Local Default (`REQUIRE_AUTH_FOR_WRITE=false`) | Cloud Guarded (`REQUIRE_AUTH_FOR_WRITE=true`) | Rate Limited |
|---|---|---|---|
| `GET /api/health` | Public | Public | No |
| `POST /api/auth/register` | Public | Public | Yes (IP) |
| `POST /api/auth/login` | Public | Public | Yes (IP) |
| `GET /api/auth/me` | Bearer Required | Bearer Required | No |
| `PATCH /api/auth/me` | Bearer Required | Bearer Required | No |
| `POST /api/auth/logout` | Bearer Required | Bearer Required | No |
| `POST /api/auth/logout-all` | Bearer Required | Bearer Required | No |
| `GET /api/chapters/lookup` | Public | Public | No |
| `GET /api/chapters` | Public | Public | No |
| `GET /api/chapters/:id` | Public | Public | No |
| `GET /api/stories` | Public | Public | No |
| `POST /api/chapters` | Public | **Bearer Required (`401`)** | No |
| `PATCH /api/chapters/:id` | Public | **Bearer Required (`401`)** | No |
| `DELETE /api/chapters/:id` | Public | **Bearer Required (`401`)** | No |
| `POST /api/read-history` | Bearer Required | Bearer Required | No |
| `GET /api/read-history` | Bearer Required | Bearer Required | No |
| `GET /api/read-history/resume` | Bearer Required | Bearer Required | No |
| `DELETE /api/read-history/:id` | Bearer Required | Bearer Required | No |

---

## 2. System & Health

### `GET /api/health`
**Response `200 OK`** (backward-compatible with Phase 1 + additive Phase 2 capability fields):
```json
{
  "ok": true,
  "apiVersion": "2.0",
  "serverMode": "local",
  "authRequiredForWrite": false,
  "database": "novellens_db",
  "counts": {
    "chapters": 124,
    "manga": 70,
    "novel": 54,
    "users": 2,
    "readHistory": 38
  }
}
```

---

## 3. Authentication & Account

### `POST /api/auth/register`
- **Request**: `{ "username": "reader01", "email": "r@example.com", "password": "secret123", "display_name": "Độc giả 01", "auto_login": true }`
- **Response `201 Created`**:
  - Always returns `{ "ok": true, "user": { id, username, email, display_name, role } }`.
  - When `auto_login !== false` (or default `true` in Phase 2), also creates a session and returns `"token"` and `"expires_at"` so users are signed in immediately after registration (backward-compatible because Phase 1 tests only assert `ok === true` and `user.username`).
- **Errors**: `400` validation error, `409` duplicate username/email, `429` rate limit exceeded (with `Retry-After` header).

### `POST /api/auth/login`
- **Request**: `{ "identifier": "reader01", "password": "secret123" }` (also accepts `username` or `email`).
- **Response `200 OK`**:
  ```json
  {
    "ok": true,
    "token": "<64-hex>",
    "expires_at": "2027-01-07T09:50:00.000Z",
    "user": { "id": 1, "username": "reader01", "email": "r@example.com", "display_name": "Độc giả 01", "role": "user" }
  }
  ```
- **Errors**: `400`, `401`, `429` (`Retry-After`).

### `GET /api/auth/me`
- **Headers**: `Authorization: Bearer <token>`
- **Response `200 OK`**: `{ "ok": true, "user": { id, username, email, display_name, avatar_url, role, is_active } }`
- **Errors**: `401`.

### `PATCH /api/auth/me` *(NEW)*
- **Headers**: `Authorization: Bearer <token>`
- **Request**:
  ```json
  {
    "display_name": "Tên mới",
    "current_password": "oldPassword123",
    "new_password": "newPassword456"
  }
  ```
  - Updating `display_name` alone does not require passwords.
  - Updating `new_password` requires valid `current_password` and `new_password.length >= 6`.
- **Response `200 OK`**: `{ "ok": true, "user": { id, username, email, display_name, role } }`
- **Errors**: `400` invalid fields, `401` invalid token or wrong `current_password`.

### `POST /api/auth/logout` *(NEW)*
- **Headers**: `Authorization: Bearer <token>`
- **Effect**: Deletes matching `token_hash` from `user_sessions`.
- **Response `200 OK`**: `{ "ok": true, "logged_out": true }`

### `POST /api/auth/logout-all` *(NEW)*
- **Headers**: `Authorization: Bearer <token>`
- **Effect**: Deletes all rows in `user_sessions` where `user_id = currentUser.id`.
- **Response `200 OK`**: `{ "ok": true, "revoked_sessions": 3 }`

---

## 4. Saved Chapter DB Library (`story_chapters`)

### `GET /api/chapters` *(EXTENDED)*
- **Query Params**: `story_type` (`manga|novel`), `story_name` (substring search), `website` (exact normalized host), `sort` (`saved_desc` default | `updated_desc` | `story_asc`), `limit` (`1..200`, default `50`), `offset` (`>= 0`, default `0`).
- **Response `200 OK`** (preserves `ok`, `count`, `chapters`; adds `total`, `limit`, `offset`):
  ```json
  {
    "ok": true,
    "total": 124,
    "count": 20,
    "limit": 20,
    "offset": 0,
    "chapters": [
      {
        "id": 12,
        "story_name": "Solo Leveling Arise",
        "story_type": "manga",
        "chapter": "45",
        "website": "comic.naver.com",
        "content_preview": "[Ảnh 1]\n- Đứng dậy đi!...",
        "source_url": "https://comic.naver.com/...",
        "source_lang": "ko",
        "target_lang": "vi",
        "saved_at": "2026-12-08T07:18:13.000Z",
        "updated_at": "2026-12-08T07:18:13.000Z"
      }
    ]
  }
  ```

### `GET /api/stories` *(NEW)*
- **Query Params**: `story_type` (`manga|novel`), `q` (search `story_name` or `website`), `limit` (`1..100`, default `50`), `offset` (`>= 0`).
- **Response `200 OK`**:
  ```json
  {
    "ok": true,
    "total": 15,
    "stories": [
      {
        "story_name": "Solo Leveling Arise",
        "story_type": "manga",
        "website": "comic.naver.com",
        "chapter_count": 24,
        "latest_saved_at": "2026-12-08T07:18:13.000Z"
      }
    ]
  }
  ```

### `GET /api/chapters/:id` *(NEW)*
- **Response `200 OK`**:
  ```json
  {
    "ok": true,
    "chapter": {
      "id": 12,
      "story_name": "Solo Leveling Arise",
      "story_type": "manga",
      "chapter": "45",
      "website": "comic.naver.com",
      "content": "[Ảnh 1]\n- Đứng dậy đi!",
      "overlay_data": { "version": 1, "type": "manga", "images": [] },
      "source_url": "https://comic.naver.com/...",
      "source_lang": "ko",
      "target_lang": "vi",
      "saved_at": "2026-12-08T07:18:13.000Z",
      "updated_at": "2026-12-08T07:18:13.000Z"
    }
  }
  ```
- **Errors**: `404` when ID does not exist.

### `PATCH /api/chapters/:id` *(NEW)*
- **Auth**: Required when `REQUIRE_AUTH_FOR_WRITE=true`.
- **Request**: `{ "content": "Nội dung đã sửa...", "overlay_data": { ... }, "source_url": "https://..." }` (at least one of `content` or `overlay_data` required; `content` must be non-empty if supplied).
- **Response `200 OK`**: `{ "ok": true, "updated": true, "chapter": { ...updatedRowWithParsedOverlay } }`
- **Errors**: `400`, `401` (if write-auth enabled), `404`.

### `GET /api/chapters/lookup`, `POST /api/chapters`, `DELETE /api/chapters/:id`
- Keep exact Phase 1 request/response contracts. `POST /api/chapters` and `DELETE /api/chapters/:id` additionally enforce Bearer auth when `REQUIRE_AUTH_FOR_WRITE=true`.

---

## 5. Reading History (`user_read_chapters`)

### `POST /api/read-history` *(EXISTING)*
- **Headers**: `Authorization: Bearer <token>`
- **Request**: `{ "story_name", "story_type", "chapter", "website", "chapter_url", "last_page_index", "is_completed" }`
- **Response `200 OK`**: `{ "ok": true, "saved": true, "record": { id, user_id, chapter_id, story_name, story_type, chapter, website, last_page_index, is_completed, read_at } }`

### `GET /api/read-history` *(EXTENDED)*
- **Headers**: `Authorization: Bearer <token>`
- **Query Params**: `story_type`, `story_name`, `website`, `chapter` (optional exact chapter lookup for in-page resume!), `limit` (`1..200`, default `50`), `offset` (`>= 0`).
- **Response `200 OK`** (adds `total`):
  ```json
  {
    "ok": true,
    "total": 38,
    "count": 20,
    "history": [
      {
        "id": 9,
        "user_id": 1,
        "chapter_id": 12,
        "story_name": "Solo Leveling Arise",
        "story_type": "manga",
        "chapter": "45",
        "website": "comic.naver.com",
        "chapter_url": "https://comic.naver.com/...",
        "last_page_index": 18,
        "is_completed": 0,
        "read_at": "2026-12-08T08:00:00.000Z"
      }
    ]
  }
  ```

### `GET /api/read-history/resume` *(NEW)*
- **Headers**: `Authorization: Bearer <token>`
- **Query Params**: `story_type` (`manga|novel`), `limit` (`1..100`, default `20`).
- **Semantics**: Returns the single most recently read chapter (`MAX(read_at)`) per unique `(story_name, website, story_type)` for the authenticated user, ordered by `read_at DESC`, plus `chapters_read_count` per story.
- **Response `200 OK`**:
  ```json
  {
    "ok": true,
    "count": 5,
    "items": [
      {
        "id": 9,
        "chapter_id": 12,
        "story_name": "Solo Leveling Arise",
        "story_type": "manga",
        "chapter": "45",
        "website": "comic.naver.com",
        "chapter_url": "https://comic.naver.com/...",
        "last_page_index": 18,
        "is_completed": 0,
        "read_at": "2026-12-08T08:00:00.000Z",
        "chapters_read_count": 12
      }
    ]
  }
  ```

### `DELETE /api/read-history/:id` *(NEW)*
- **Headers**: `Authorization: Bearer <token>`
- **Effect**: Deletes record ONLY if `id = ? AND user_id = currentUser.id` (prevents IDOR across users).
- **Response `200 OK`**: `{ "ok": true, "deleted": true }`
- **Errors**: `401`, `404` if not found or owned by another user.
