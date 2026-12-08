/**
 * Entry point for the NovelLens AI Local MySQL Bridge Server.
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import mysql from 'mysql2/promise';
import { loadDefaultEnv } from './env.js';
import { createMysqlRepository } from './repository.js';
import { createAppServer } from './app.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const serverRoot = path.resolve(__dirname, '..');

loadDefaultEnv(serverRoot);

const PORT = Number(process.env.PORT || 3845);
const HOST = process.env.HOST || '127.0.0.1';
const DB_CONFIG = {
  host: process.env.MYSQL_HOST || '127.0.0.1',
  port: Number(process.env.MYSQL_PORT || 3306),
  user: process.env.MYSQL_USER || 'root',
  password: process.env.MYSQL_PASSWORD ?? '12345678',
  database: process.env.MYSQL_DATABASE || 'novellens_db',
  charset: 'utf8mb4',
  waitForConnections: true,
  connectionLimit: 10,
  queueLimit: 0
};

async function start() {
  const pool = mysql.createPool(DB_CONFIG);
  const repo = createMysqlRepository(pool, DB_CONFIG.database);

  try {
    const info = await repo.healthCheck();
    console.log(
      `[NovelLens MySQL] Kết nối thành công tới "${info.database}" ` +
        `(${info.counts.chapters} chap: ${info.counts.manga} truyện tranh, ${info.counts.novel} truyện chữ; ${info.counts.users} tài khoản).`
    );
  } catch (err) {
    console.error('[NovelLens MySQL] Không thể kết nối MySQL hoặc chưa chạy database/schema.sql:');
    console.error('  Chi tiết:', err.message);
    console.error('  Hướng dẫn:');
    console.error('   1) Mở MySQL Workbench và chạy file database/schema.sql (hoặc chạy: npm run init-db)');
    console.error('   2) Kiểm tra file server/.env (MYSQL_USER, MYSQL_PASSWORD, MYSQL_PORT)');
    process.exit(1);
  }

  const server = createAppServer(repo);
  server.listen(PORT, HOST, () => {
    console.log(`[NovelLens MySQL] Local DB API Server đang chạy tại http://${HOST}:${PORT}`);
    console.log(`[NovelLens MySQL] Kiểm tra sức khỏe: http://${HOST}:${PORT}/api/health`);
  });

  const shutdown = async () => {
    console.log('\n[NovelLens MySQL] Đang dừng server...');
    server.close();
    await pool.end().catch(() => {});
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

start();
