/**
 * Zero-dependency security utilities for NovelLens AI Hybrid Bridge Server:
 * - Configurable CORS origin matcher (supports wildcard patterns like chrome-extension://*)
 * - Bounded in-memory IP rate limiter for authentication routes
 * - TRUST_PROXY-aware client IP extraction
 */

/**
 * Extracts normalized client IP for rate limiting.
 */
export function getClientIp(req, { trustProxy = false } = {}) {
  if (trustProxy) {
    const forwarded = req.headers['x-forwarded-for'];
    if (typeof forwarded === 'string' && forwarded.trim()) {
      return forwarded.split(',')[0].trim();
    }
    const realIp = req.headers['x-real-ip'];
    if (typeof realIp === 'string' && realIp.trim()) {
      return realIp.trim();
    }
  }
  return req.socket?.remoteAddress || '127.0.0.1';
}

/**
 * Checks whether an Origin header matches an entry in CORS_ALLOWED_ORIGINS
 * or matches the server's own Host (Same-Origin).
 * Supports exact matches, "*", extension wildcards ("chrome-extension://*"),
 * and subdomain wildcards ("https://*.example.com").
 */
export function isOriginAllowed(
  origin,
  allowedOrigins = [],
  { serverMode = 'local', requestHost = '' } = {}
) {
  if (!origin) return true; // Non-browser / curl / service-worker requests without Origin header

  let originUrl = null;
  try {
    originUrl = new URL(origin);
  } catch {
    return false;
  }

  // Same-Origin check (allows Web Admin Portal hosted on the same Render/Local host)
  const normalizedReqHost = String(requestHost || '').split(',')[0].trim().toLowerCase();
  if (normalizedReqHost && originUrl.host.toLowerCase() === normalizedReqHost) {
    return true;
  }

  if (!Array.isArray(allowedOrigins) || allowedOrigins.length === 0) {
    // Local mode defaults to allowing extension & localhost origins cleanly
    return serverMode === 'local';
  }

  for (const rawRule of allowedOrigins) {
    const rule = String(rawRule || '').trim();
    if (!rule) continue;
    if (rule === '*') return true;
    if (rule === origin) return true;

    // Extension scheme wildcard e.g. "chrome-extension://*"
    if (rule === 'chrome-extension://*' || rule === 'moz-extension://*') {
      if (origin.startsWith(rule.slice(0, -1))) return true;
      continue;
    }

    // Subdomain wildcard e.g. "https://*.example.com"
    const wildcardSub = rule.match(/^(https?:)\/\/\*\.([^/:]+)(?::(\d+))?$/i);
    if (wildcardSub) {
      const [, scheme, baseDomain, port] = wildcardSub;
      if (originUrl.protocol.toLowerCase() !== scheme.toLowerCase()) continue;
      if (port && originUrl.port !== port) continue;
      const host = originUrl.hostname.toLowerCase();
      const target = baseDomain.toLowerCase();
      if (host === target || host.endsWith(`.${target}`)) return true;
      continue;
    }

    // Legacy trailing-wildcard rule without domain-suffix spoofing
    if (rule.endsWith('*')) {
      const prefix = rule.slice(0, -1);
      if (prefix.endsWith('://') && origin.startsWith(prefix)) return true;
      if (origin === prefix || origin.startsWith(`${prefix}/`) || origin.startsWith(`${prefix}:`)) {
        return true;
      }
    }
  }

  return false;
}

/**
 * Creates a bounded in-memory fixed-window rate limiter keyed by client IP + route bucket.
 */
export function createAuthRateLimiter({
  maxRequests = 15,
  windowMs = 15 * 60 * 1000,
  maxTrackedKeys = 5000
} = {}) {
  const buckets = new Map(); // key -> { count, resetAt }

  function prune(now) {
    if (buckets.size <= maxTrackedKeys) return;
    for (const [k, entry] of buckets.entries()) {
      if (entry.resetAt <= now) {
        buckets.delete(k);
      }
    }
    // If still oversized, evict oldest entries
    if (buckets.size > maxTrackedKeys) {
      const excess = buckets.size - maxTrackedKeys;
      let removed = 0;
      for (const k of buckets.keys()) {
        buckets.delete(k);
        removed++;
        if (removed >= excess) break;
      }
    }
  }

  return {
    check(key, now = Date.now()) {
      prune(now);
      let entry = buckets.get(key);
      if (!entry || entry.resetAt <= now) {
        entry = { count: 1, resetAt: now + windowMs };
        buckets.set(key, entry);
        return {
          allowed: true,
          remaining: Math.max(0, maxRequests - 1),
          retryAfterSec: Math.ceil(windowMs / 1000)
        };
      }

      if (entry.count >= maxRequests) {
        const retryAfterSec = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
        return {
          allowed: false,
          remaining: 0,
          retryAfterSec
        };
      }

      entry.count += 1;
      return {
        allowed: true,
        remaining: Math.max(0, maxRequests - entry.count),
        retryAfterSec: Math.max(1, Math.ceil((entry.resetAt - now) / 1000))
      };
    },

    reset() {
      buckets.clear();
    }
  };
}
