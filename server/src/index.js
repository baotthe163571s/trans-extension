/**
 * Entry point for the NovelLens AI Hybrid Local/Cloud MySQL Bridge Server.
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import mysql from 'mysql2/promise';
import { loadDefaultEnv } from './env.js';
import { buildMysqlConfig, buildServerConfig } from './db-config.js';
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
  const pool = mysql.createPool(DB_CONFIG);
  const repo = createMysqlRepository(pool, DB_CONFIG.database);

  try {
    const info = await repo.healthCheck();
    console.log(
      `[NovelLens MySQL] Kết nối thành công tới "${info.database}" ` +
        `(${info.counts.chapters} chap: ${info.counts.manga} truyện tranh, ${info.counts.novel} truyện chữ; ${info.counts.users} tài khoản; ${info.counts.readHistory} lịch sử đọc).`
    );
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
    console.error('[NovelLens MySQL] Không thể kết nối MySQL hoặc chưa chạy database/schema.sql:');
    console.error('  Chi tiết:', err.message);
    console.error('  Hướng dẫn:');
    console.error('   1) Mở MySQL Workbench / DBeaver và chạy file database/schema.sql (hoặc chạy: npm run init-db)');
    console.error('   2) Kiểm tra file server/.env (MYSQL_USER, MYSQL_PASSWORD, MYSQL_PORT, MYSQL_SSL)');
    process.exit(1);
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
    server.close();
    await pool.end().catch(() => {});
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

start();
