/**
 * Entry point for the NovelLens AI Hybrid Local/Cloud MySQL Bridge Server.
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import mysql from 'mysql2/promise';
import { loadDefaultEnv } from './env.js';
import { buildMysqlConfig, buildServerConfig } from './db-config.js';
import { ensureSeedAdmin, initDatabaseSchema } from './bootstrap.js';
import { createMysqlRepository } from './repository.js';
import { createAppServer } from './app.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const serverRoot = path.resolve(__dirname, '..');

loadDefaultEnv(serverRoot);

const SERVER_CONFIG = buildServerConfig(process.env);
const DB_CONFIG = buildMysqlConfig(process.env, { includeDatabase: true });
const SESSION_PRUNE_INTERVAL_MS = 6 * 60 * 60 * 1000; // 6 hours

async function start() {
  if (SERVER_CONFIG.autoInitDb) {
    const schemaPath = path.resolve(serverRoot, '..', 'database', 'schema.sql');
    try {
      const { database } = await initDatabaseSchema({ env: process.env, schemaPath });
      console.log(`[NovelLens MySQL] AUTO_INIT_DB: Đã khởi tạo/kiểm tra schema cho database "${database}".`);
    } catch (err) {
      console.error('[NovelLens MySQL] AUTO_INIT_DB lỗi khi khởi tạo schema:', err.message);
      process.exit(1);
    }
  }

  const pool = mysql.createPool(DB_CONFIG);
  const repo = createMysqlRepository(pool, DB_CONFIG.database, {
    cacheTtlMs: SERVER_CONFIG.entitlementsCacheTtlMs
  });

  // Connect with brief retry backoff so transient Cloud DB cold-starts never crash Render startup
  let info = null;
  let lastConnectErr = null;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      info = await repo.healthCheck();
      break;
    } catch (err) {
      lastConnectErr = err;
      if (attempt < 3) {
        await new Promise((r) => setTimeout(r, attempt * 1500));
      }
    }
  }
  if (!info) {
    console.error('[NovelLens MySQL] Không thể kết nối MySQL hoặc chưa chạy database/schema.sql:');
    console.error('  Chi tiết:', lastConnectErr?.message);
    console.error('  Hướng dẫn:');
    console.error('   1) Mở MySQL Workbench / DBeaver và chạy file database/schema.sql (hoặc chạy: npm run init-db)');
    console.error('   2) Kiểm tra file server/.env (MYSQL_USER, MYSQL_PASSWORD, MYSQL_PORT, MYSQL_SSL)');
    process.exit(1);
  }

  try {
    console.log(
      `[NovelLens MySQL] Kết nối thành công tới "${info.database}" ` +
        `(${info.counts.chapters} chap: ${info.counts.manga} truyện tranh, ${info.counts.novel} truyện chữ; ${info.counts.users} tài khoản; ${info.counts.readHistory} lịch sử đọc).`
    );
    if (SERVER_CONFIG.autoSeedAdmin) {
      try {
        const seedRes = await ensureSeedAdmin(pool, process.env);
        if (seedRes.action === 'created') {
          console.log(
            `[NovelLens MySQL] AUTO_SEED_ADMIN: Đã tạo tài khoản ADMIN "${seedRes.username}" (${seedRes.email}). Bạn có thể xóa biến ADMIN_PASSWORD sau khi đăng nhập thành công.`
          );
        } else if (seedRes.action === 'promoted') {
          console.log(
            `[NovelLens MySQL] AUTO_SEED_ADMIN: Đã nâng cấp tài khoản "${seedRes.username}" lên quyền ADMIN.`
          );
        } else if (seedRes.action === 'exists') {
          console.log(`[NovelLens MySQL] AUTO_SEED_ADMIN: Tài khoản ADMIN "${seedRes.username}" đã tồn tại.`);
        }
      } catch (seedErr) {
        console.warn('[NovelLens MySQL] AUTO_SEED_ADMIN cảnh báo:', seedErr.message);
      }
    }
    const prunedSessions = await repo.pruneExpiredSessions().catch(() => 0);
    if (prunedSessions > 0) {
      console.log(`[NovelLens MySQL] Đã dọn ${prunedSessions} phiên đăng nhập hết hạn.`);
    }
    if (SERVER_CONFIG.dbRetentionDays > 0) {
      const prunedChapters = await repo.pruneExpiredChapters(SERVER_CONFIG.dbRetentionDays).catch(() => 0);
      if (prunedChapters > 0) {
        console.log(
          `[NovelLens MySQL] Đã tự động dọn ${prunedChapters} chapter cũ quá ${SERVER_CONFIG.dbRetentionDays} ngày.`
        );
      }
    }
  } catch (err) {
    console.warn('[NovelLens MySQL] Cảnh báo tác vụ khởi động:', err.message);
  }

  const pruneTimer = setInterval(() => {
    repo.pruneExpiredSessions().catch(() => {});
    if (SERVER_CONFIG.dbRetentionDays > 0) {
      repo.pruneExpiredChapters(SERVER_CONFIG.dbRetentionDays).catch(() => {});
    }
  }, SESSION_PRUNE_INTERVAL_MS);
  if (typeof pruneTimer.unref === 'function') {
    pruneTimer.unref();
  }

  const server = createAppServer(repo, SERVER_CONFIG);
  server.listen(SERVER_CONFIG.port, SERVER_CONFIG.host, () => {
    console.log(
      `[NovelLens MySQL] Bridge API Server v${SERVER_CONFIG.apiVersion} đang chạy tại http://${SERVER_CONFIG.host}:${SERVER_CONFIG.port}`
    );
    const storyLimitTxt = SERVER_CONFIG.dbMaxStories > 0 ? `${SERVER_CONFIG.dbMaxStories} truyện` : 'Không giới hạn truyện';
    const chapLimitTxt = SERVER_CONFIG.dbMaxChapters > 0 ? `${SERVER_CONFIG.dbMaxChapters} chapter` : 'Không giới hạn chapter';
    const ttlTxt = SERVER_CONFIG.dbRetentionDays > 0 ? `Tự dọn sau ${SERVER_CONFIG.dbRetentionDays} ngày` : 'Lưu vĩnh viễn';
    console.log(
      `[NovelLens MySQL] Chế độ: ${SERVER_CONFIG.serverMode.toUpperCase()} | Hạn mức DB: ${storyLimitTxt} / ${chapLimitTxt} (${ttlTxt}) | Admin toàn quyền: ${
        SERVER_CONFIG.dbQuotaAdminBypass ? 'Không giới hạn' : 'Áp dụng chung'
      }`
    );
    console.log(`[NovelLens MySQL] Kiểm tra sức khỏe: http://${SERVER_CONFIG.host}:${SERVER_CONFIG.port}/api/health`);
  });

  const shutdown = async () => {
    console.log('\n[NovelLens MySQL] Đang dừng server...');
    clearInterval(pruneTimer);
    await new Promise((resolve) => server.close(resolve));
    await pool.end().catch(() => {});
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

start();
