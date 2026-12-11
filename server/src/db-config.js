/**
 * Shared MySQL & Hybrid Server configuration loader for NovelLens AI Bridge Server.
 * Removes hardcoded credential fallbacks and handles both Local MySQL 8 (non-TLS) and Cloud TLS MySQL.
 */

export function parseBoolEnv(raw, defaultValue = false) {
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return defaultValue;
  }
  const v = String(raw).trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(v)) return true;
  if (['0', 'false', 'no', 'off'].includes(v)) return false;
  return defaultValue;
}

export function parseIntEnv(raw, defaultValue, { min = 1, max = Number.MAX_SAFE_INTEGER } = {}) {
  const n = Number(raw);
  if (!Number.isFinite(n)) return defaultValue;
  return Math.max(min, Math.min(max, Math.floor(n)));
}

export function isLocalHost(host) {
  const h = String(host || '').trim().toLowerCase();
  return h === '127.0.0.1' || h === 'localhost' || h === '::1';
}

/**
 * Builds mysql2 connection/pool config from environment variables.
 */
export function buildMysqlConfig(env = process.env, { includeDatabase = true, multipleStatements = false } = {}) {
  const host = String(env.MYSQL_HOST || '127.0.0.1').trim();
  const port = parseIntEnv(env.MYSQL_PORT, 3306, { min: 1, max: 65535 });
  const user = String(env.MYSQL_USER || 'root').trim();
  const password = env.MYSQL_PASSWORD !== undefined ? String(env.MYSQL_PASSWORD) : '';
  const database = String(env.MYSQL_DATABASE || 'novellens_db').trim();

  const useSsl = parseBoolEnv(env.MYSQL_SSL, false);
  const rejectUnauthorized = parseBoolEnv(env.MYSQL_SSL_REJECT_UNAUTHORIZED, true);
  // MySQL 8 defaults to caching_sha2_password; allowPublicKeyRetrieval is needed on local non-TLS connections.
  const allowPublicKeyRetrieval = parseBoolEnv(
    env.MYSQL_ALLOW_PUBLIC_KEY_RETRIEVAL,
    !useSsl && isLocalHost(host)
  );

  const config = {
    host,
    port,
    user,
    password,
    charset: 'utf8mb4',
    allowPublicKeyRetrieval
  };

  if (useSsl) {
    config.ssl = { minVersion: 'TLSv1.2', rejectUnauthorized };
  }

  if (includeDatabase) {
    config.database = database;
    config.waitForConnections = true;
    config.connectionLimit = parseIntEnv(env.MYSQL_CONNECTION_LIMIT, 5, { min: 1, max: 100 });
    config.maxIdle = parseIntEnv(env.MYSQL_MAX_IDLE, 2, { min: 0, max: 20 });
    config.idleTimeout = parseIntEnv(env.MYSQL_IDLE_TIMEOUT_MS, 60000, { min: 5000, max: 600000 });
    config.connectTimeout = parseIntEnv(env.MYSQL_CONNECT_TIMEOUT_MS, 15000, { min: 1000, max: 60000 });
    config.enableKeepAlive = parseBoolEnv(env.MYSQL_ENABLE_KEEPALIVE, true);
    config.keepAliveInitialDelay = 10000;
    config.queueLimit = 0;
  }

  if (multipleStatements) {
    config.multipleStatements = true;
  }

  return config;
}

/**
 * Builds Hybrid HTTP Server runtime & security configuration from environment variables.
 */
export function buildServerConfig(env = process.env) {
  const rawMode = String(env.SERVER_MODE || 'local').trim().toLowerCase();
  const serverMode = rawMode === 'cloud' ? 'cloud' : 'local';
  const requireAuthForRead = parseBoolEnv(env.REQUIRE_AUTH_FOR_READ, serverMode === 'cloud');
  const requireAuthForWrite = parseBoolEnv(env.REQUIRE_AUTH_FOR_WRITE, serverMode === 'cloud');
  const trustProxy = parseBoolEnv(env.TRUST_PROXY, false);
  const serveAdminUi = parseBoolEnv(env.SERVE_ADMIN_UI, false);
  const entitlementsCacheTtlMs = parseIntEnv(env.ENTITLEMENTS_CACHE_TTL_MS, 60000, {
    min: 0,
    max: 3_600_000
  });

  const corsAllowedOrigins = String(env.CORS_ALLOWED_ORIGINS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  const rateLimitAuthMax = parseIntEnv(env.RATE_LIMIT_AUTH_MAX, 15, { min: 1, max: 10000 });
  const rateLimitAuthWindowMs = parseIntEnv(env.RATE_LIMIT_AUTH_WINDOW_MS, 15 * 60 * 1000, {
    min: 1000,
    max: 24 * 60 * 60 * 1000
  });

  // Storage quota & 10-day retention policy (0 = unlimited / disabled)
  const dbMaxStories = parseIntEnv(env.DB_MAX_STORIES, 5, { min: 0, max: 1_000_000 });
  const dbMaxChapters = parseIntEnv(env.DB_MAX_CHAPTERS, 150, { min: 0, max: 10_000_000 });
  const dbRetentionDays = parseIntEnv(env.DB_RETENTION_DAYS, 10, { min: 0, max: 3650 });
  const dbQuotaAdminBypass = parseBoolEnv(env.DB_QUOTA_ADMIN_BYPASS, true);

  // Zero-shell Cloud bootstrap toggles (useful on Render Free + TiDB Cloud Starter)
  const autoInitDb = parseBoolEnv(env.AUTO_INIT_DB, false);
  const autoSeedAdmin = parseBoolEnv(env.AUTO_SEED_ADMIN, false);
  const isRenderEnv = parseBoolEnv(env.RENDER, false);
  const defaultHost = serverMode === 'cloud' || isRenderEnv ? '0.0.0.0' : '127.0.0.1';

  return {
    port: parseIntEnv(env.PORT, 3845, { min: 1, max: 65535 }),
    host: String(env.HOST || defaultHost).trim(),
    apiVersion: '2.0',
    serverMode,
    requireAuthForRead,
    requireAuthForWrite,
    trustProxy,
    serveAdminUi,
    entitlementsCacheTtlMs,
    corsAllowedOrigins,
    rateLimitAuthMax,
    rateLimitAuthWindowMs,
    dbMaxStories,
    dbMaxChapters,
    dbRetentionDays,
    dbQuotaAdminBypass,
    autoInitDb,
    autoSeedAdmin
  };
}
