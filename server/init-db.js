/**
 * Optional CLI initializer: executes database/schema.sql against MySQL
 * (equivalent to opening database/schema.sql in MySQL Workbench / DBeaver and running Execute Script).
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadDefaultEnv } from './src/env.js';
import { initDatabaseSchema } from './src/bootstrap.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
loadDefaultEnv(__dirname);

const schemaPath = path.resolve(__dirname, '..', 'database', 'schema.sql');

async function main() {
  const { database } = await initDatabaseSchema({ env: process.env, schemaPath });
  console.log(`✓ Đã tạo/cập nhật database \`${database}\`, toàn bộ bảng và views thành công!`);
}

main().catch((err) => {
  console.error('✗ Lỗi khởi tạo DB MySQL:', err.message);
  console.error(
    'Hãy kiểm tra thông tin kết nối trong server/.env hoặc chạy trực tiếp database/schema.sql trong MySQL Workbench / DBeaver.'
  );
  process.exit(1);
});
