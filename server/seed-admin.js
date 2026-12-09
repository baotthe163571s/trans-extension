/**
 * NovelLens AI — CLI utility to create or promote a full-privilege Admin account (`role = 'admin'`)
 * in MySQL `novellens_db` without hardcoding credentials in source code.
 *
 * Usage:
 *   npm run seed-admin -- --username admin --email admin@novellens.local --password "YourStrongPassword" --display-name "Super Admin"
 *   (or set ADMIN_USERNAME, ADMIN_EMAIL, ADMIN_PASSWORD, ADMIN_DISPLAY_NAME in server/.env)
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import mysql from 'mysql2/promise';
import { loadDefaultEnv } from './src/env.js';
import { buildMysqlConfig } from './src/db-config.js';
import { hashPassword } from './src/sanitize.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
loadDefaultEnv(__dirname);

export function parseSeedAdminArgs(argv = [], env = process.env) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (!token.startsWith('--')) continue;
    const eqIdx = token.indexOf('=');
    if (eqIdx > 2) {
      args[token.slice(2, eqIdx)] = token.slice(eqIdx + 1);
    } else if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) {
      args[token.slice(2)] = argv[i + 1];
      i++;
    }
  }

  const username = String(args.username || env.ADMIN_USERNAME || 'admin').trim().toLowerCase();
  const email = String(args.email || env.ADMIN_EMAIL || 'admin@novellens.local').trim().toLowerCase();
  const password = String(args.password || env.ADMIN_PASSWORD || '');
  const displayName = String(args['display-name'] || args.displayName || env.ADMIN_DISPLAY_NAME || 'Super Admin')
    .trim()
    .slice(0, 120);

  const rawRole = String(args.role || env.ADMIN_ROLE || 'super_admin').trim().toLowerCase();
  const role = rawRole === 'admin' ? 'admin' : 'super_admin';

  if (!/^[a-z0-9_.-]{3,64}$/.test(username)) {
    throw new Error('Username admin không hợp lệ (3–64 ký tự: chữ thường, số, _, ., -).');
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error('Email admin không hợp lệ.');
  }
  if (password.length < 8 || password.length > 128) {
    throw new Error(
      'Thiếu mật khẩu admin hoặc mật khẩu quá ngắn (yêu cầu ≥ 8 ký tự). Truyền --password "..." hoặc đặt ADMIN_PASSWORD trong server/.env.'
    );
  }

  return { username, email, password, displayName, role };
}

async function main() {
  const { username, email, password, displayName, role } = parseSeedAdminArgs(process.argv.slice(2), process.env);
  const passwordHash = hashPassword(password);
  const dbConfig = buildMysqlConfig(process.env, { includeDatabase: true });
  const pool = mysql.createPool(dbConfig);

  try {
    const [existingRows] = await pool.execute(
      'SELECT id, username, email, role FROM users WHERE username = ? OR email = ? LIMIT 1',
      [username, email]
    );

    if (existingRows.length > 0) {
      const existing = existingRows[0];
      await pool.execute(
        `
        UPDATE users
        SET username = ?, email = ?, password_hash = ?, display_name = ?, role = ?, plan_code = 'unlimited', is_active = 1, failed_login_attempts = 0, locked_until = NULL, updated_at = NOW()
        WHERE id = ?
        `,
        [username, email, passwordHash, displayName, role, existing.id]
      );
      console.log(
        `✓ Đã cập nhật & nâng cấp tài khoản #${existing.id} (${username} / ${email}) lên quyền ${role.toUpperCase()} (toàn quyền).`
      );
    } else {
      const [result] = await pool.execute(
        `
        INSERT INTO users (username, email, password_hash, display_name, role, plan_code, is_active)
        VALUES (?, ?, ?, ?, ?, 'unlimited', 1)
        `,
        [username, email, passwordHash, displayName, role]
      );
      console.log(
        `✓ Đã tạo mới tài khoản ${role.toUpperCase()} #${result.insertId}: username="${username}", email="${email}", display_name="${displayName}", role="${role}".`
      );
    }
  } finally {
    await pool.end();
  }
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);

if (isDirectRun) {
  main().catch((err) => {
    console.error('✗ Lỗi tạo tài khoản admin:', err.message);
    process.exit(1);
  });
}
