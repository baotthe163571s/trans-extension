# Phase 3 Research & Architectural Decisions: Admin Web Portal, RBAC & Feature Flags

**Feature**: `002-phase3-admin-portal-rbac-flags` | **Date**: 2026-12-08

---

## 1. Admin Portal Hosting Architecture (Local-First + Cloud-Ready)

- **Decision**: Build the Admin Web Portal as a clean **Zero-Build Vanilla ES Module SPA** under `admin-web/` (with modular views: `dashboard`, `users`, `roles`, `features`, `audit-logs`), and have `server/src/app.js` optionally serve `admin-web/` statically at `/admin` (enabled by default in `local` mode or via `SERVE_ADMIN_UI=true`) while ALSO allowing `admin-web/` to be deployed standalone on Nginx / Cloudflare Pages / Vercel pointing to `https://api.your-domain.com` via `CORS_ALLOWED_ORIGINS`.
- **Rationale**:
  - Stays 100% consistent with Constitution Principle I (Zero-Build Frontend, Zero-Framework Backend — zero React/Vite/Express bloat required to start locally).
  - Running `cd server && npm start` gives instant access to `http://127.0.0.1:3845/admin` with zero extra ports or build steps, AND scales cleanly to an independent subdomain on Cloud VPS later.
- **Alternatives Considered**:
  - Separate Next.js / NestJS admin repo → Rejected: duplicates schema/auth logic and raises operational complexity for self-hosted Hybrid deployments.

## 2. Dual Enforcement of Permissions & Feature Flags (API + Extension UI)

- **Decision**:
  - **Backend (`server/src/entitlements.js`)**: Pure, unit-testable resolver computing `{ role, isAdmin, permissions: Set, features: Map }` from DB rows, wrapped by small middleware helpers `requirePermission(code)` and `requireFeature(flagKey)` inside `server/src/app.js`.
  - **Extension (`src/shared/storage.js` + `service-worker.js`)**: Stores `entitlements` alongside the origin-scoped session in `AUTH_SESSIONS[origin]`, refreshes lazily (TTL 5 minutes or on `AUTH_GET_STATUS`), and passes sanitized `{ loggedIn, tier, user, entitlements }` to Popup/Options/Content scripts so disabled controls display a clear tooltip/banner without firing wasted API calls.
- **Rationale**: UI hiding alone is never security; dual enforcement prevents bypassing disabled features via DevTools or direct HTTP requests while keeping UX transparent.

## 3. Session Invalidation & Instant User Lockout

- **Decision**: Every protected request already resolves `user_sessions INNER JOIN users WHERE s.token_hash = ? AND s.expires_at > NOW() AND u.is_active = 1`. When an admin locks a user (`is_active = 0`), `repository.setUserActive(userId, 0)` ALSO executes `DELETE FROM user_sessions WHERE user_id = ?` inside a transaction.
- **Rationale**: Immediate revocation guarantees `< 1s` lockout across every open Chrome browser/device without waiting for token expiry.

## 4. Anti-Lockout Guard for Admin Accounts

- **Decision**: Before mutating a user's `role` away from `'admin'` or setting `is_active = 0` on an `'admin'` user, the server counts `SELECT COUNT(*) FROM users WHERE role = 'admin' AND is_active = 1`. If `count <= 1`, reject with `400 Bad Request`.
- **Rationale**: Prevents accidental complete lockout of the Admin Portal in single-admin deployments.
