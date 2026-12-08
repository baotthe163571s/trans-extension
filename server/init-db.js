/**
 * Optional CLI initializer: executes database/schema.sql against local MySQL
 * (equivalent to opening database/schema.sql in MySQL Workbench and clicking Execute).
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import mysql from 'mysql2/promise';
import { loadDefaultEnv } from './src/env.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
loadDefaultEnv(__dirname);

const schemaPath = path.resolve(__dirname, '..', 'database', 'schema.sql');

async function main() {
  if (!fs.existsSync(schemaPath)) {
    throw new Error(`Không tìm thấy file schema: ${schemaPath}`);
  }
  const sql = fs.readFileSync(schemaPath, 'utf8');

  const conn = await mysql.createConnection({
    host: process.env.MYSQL_HOST || '127.0.0.1',
    port: Number(process.env.MYSQL_PORT || 3306),
    user: process.env.MYSQL_USER || 'root',
    password: process.env.MYSQL_PASSWORD ?? '12345678',
    multipleStatements: true,
    charset: 'utf8mb4'
  });

  try {
    await conn.query(sql);
    console.log('✓ Đã tạo/cập nhật database `novellens_db` và toàn bộ các bảng thành công!');
  } finally {
    await conn.end();
  }
}

main().catch((err) => {
  console.error('✗ Lỗi khởi tạo DB MySQL:', err.message);
  console.error('Hãy kiểm tra thông tin kết nối trong server/.env hoặc chạy trực tiếp database/schema.sql trong MySQL Workbench.');
  process.exit(1);
});
