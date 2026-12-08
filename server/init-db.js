/**
 * Optional CLI initializer: executes database/schema.sql against MySQL
 * (equivalent to opening database/schema.sql in MySQL Workbench / DBeaver and running Execute Script).
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import mysql from 'mysql2/promise';
import { loadDefaultEnv } from './src/env.js';
import { buildMysqlConfig } from './src/db-config.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
loadDefaultEnv(__dirname);

const schemaPath = path.resolve(__dirname, '..', 'database', 'schema.sql');

async function main() {
  if (!fs.existsSync(schemaPath)) {
    throw new Error(`Không tìm thấy file schema: ${schemaPath}`);
  }
  const sql = fs.readFileSync(schemaPath, 'utf8');

  const connConfig = buildMysqlConfig(process.env, {
    includeDatabase: false,
    multipleStatements: true
  });
  const conn = await mysql.createConnection(connConfig);

  try {
    await conn.query(sql);
    console.log('✓ Đã tạo/cập nhật database `novellens_db`, toàn bộ bảng và views thành công!');
  } finally {
    await conn.end();
  }
}

main().catch((err) => {
  console.error('✗ Lỗi khởi tạo DB MySQL:', err.message);
  console.error(
    'Hãy kiểm tra thông tin kết nối trong server/.env hoặc chạy trực tiếp database/schema.sql trong MySQL Workbench / DBeaver.'
  );
  process.exit(1);
});
