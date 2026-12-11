/**
 * Idempotent database schema initialization & initial Admin seeding helpers.
 * Enables zero-shell Cloud deployment (e.g., Render Free + TiDB Cloud Starter)
 * when AUTO_INIT_DB=true and/or AUTO_SEED_ADMIN=true.
 */

import fs from 'node:fs';
import mysql from 'mysql2/promise';
import { buildMysqlConfig } from './db-config.js';
import { hashPassword } from './sanitize.js';

const DEFAULT_DB_NAME = 'novellens_db';

/**
 * Safely adapts database/schema.sql to target a custom MYSQL_DATABASE name
 * (e.g. "novellens_db" or TiDB Cloud's default "test").
 */
export function prepareSchemaSql(rawSql, databaseName = DEFAULT_DB_NAME) {
  const cleaned = String(databaseName || '').trim();
  const safeDbName = /^[A-Za-z0-9_]{1,64}$/.test(cleaned) ? cleaned : DEFAULT_DB_NAME;
  if (safeDbName === DEFAULT_DB_NAME) {
    return rawSql;
  }
  return rawSql
    .replace(/CREATE\s+DATABASE\s+IF\s+NOT\s+EXISTS\s+`novellens_db`/gi, `CREATE DATABASE IF NOT EXISTS \`${safeDbName}\``)
    .replace(/USE\s+`novellens_db`/gi, `USE \`${safeDbName}\``);
}

/**
 * Safely migrates pre-existing `users` tables (e.g., on live TiDB Cloud / local MySQL)
 * from legacy ENUM('user','admin') to RBAC VARCHAR(32) + lockout & storage plan columns.
 */
export async function migrateExistingUsersTable(conn, databaseName = DEFAULT_DB_NAME) {
  const safeDbName = /^[A-Za-z0-9_]{1,64}$/.test(String(databaseName || '').trim())
    ? String(databaseName).trim()
    : DEFAULT_DB_NAME;

  const [cols] = await conn.execute(
    `
    SELECT COLUMN_NAME, DATA_TYPE
    FROM INFORMATION_SCHEMA.COLUMNS
    WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'users'
    `,
    [safeDbName]
  );
  if (!Array.isArray(cols) || cols.length === 0) return { migrated: false };

  const colMap = new Map(cols.map((c) => [String(c.COLUMN_NAME).toLowerCase(), String(c.DATA_TYPE).toLowerCase()]));
  const applied = [];

  if (colMap.get('role') === 'enum') {
    await conn.query(`ALTER TABLE \`${safeDbName}\`.\`users\` MODIFY COLUMN \`role\` VARCHAR(32) NOT NULL DEFAULT 'user'`);
    applied.push('role_varchar');
  }
  if (!colMap.has('plan_code')) {
    await conn.query(
      `ALTER TABLE \`${safeDbName}\`.\`users\` ADD COLUMN \`plan_code\` VARCHAR(32) NOT NULL DEFAULT 'standard' AFTER \`role\``
    );
    applied.push('plan_code');
  }
  if (!colMap.has('plan_expires_at')) {
    await conn.query(
      `ALTER TABLE \`${safeDbName}\`.\`users\` ADD COLUMN \`plan_expires_at\` DATETIME NULL AFTER \`plan_code\``
    );
    applied.push('plan_expires_at');
  }
  if (!colMap.has('failed_login_attempts')) {
    await conn.query(
      `ALTER TABLE \`${safeDbName}\`.\`users\` ADD COLUMN \`failed_login_attempts\` INT UNSIGNED NOT NULL DEFAULT 0 AFTER \`is_active\``
    );
    applied.push('failed_login_attempts');
  }
  if (!colMap.has('locked_until')) {
    await conn.query(
      `ALTER TABLE \`${safeDbName}\`.\`users\` ADD COLUMN \`locked_until\` DATETIME NULL AFTER \`failed_login_attempts\``
    );
    applied.push('locked_until');
  }

  // Upgrade story_chapters with owner_user_id & is_pinned if missing
  const [chapCols] = await conn.execute(
    `
    SELECT COLUMN_NAME
    FROM INFORMATION_SCHEMA.COLUMNS
    WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'story_chapters'
    `,
    [safeDbName]
  );
  if (Array.isArray(chapCols) && chapCols.length > 0) {
    const chapColSet = new Set(chapCols.map((c) => String(c.COLUMN_NAME).toLowerCase()));
    if (!chapColSet.has('owner_user_id')) {
      await conn.query(
        `ALTER TABLE \`${safeDbName}\`.\`story_chapters\` ADD COLUMN \`owner_user_id\` BIGINT UNSIGNED NULL AFTER \`target_lang\``
      );
      await conn.query(
        `ALTER TABLE \`${safeDbName}\`.\`story_chapters\` ADD KEY \`idx_chapter_owner_story\` (\`owner_user_id\`, \`story_name\`)`
      ).catch(() => {});
      applied.push('story_chapters.owner_user_id');
    }
    if (!chapColSet.has('is_pinned')) {
      await conn.query(
        `ALTER TABLE \`${safeDbName}\`.\`story_chapters\` ADD COLUMN \`is_pinned\` TINYINT(1) NOT NULL DEFAULT 0 AFTER \`owner_user_id\``
      );
      await conn.query(
        `ALTER TABLE \`${safeDbName}\`.\`story_chapters\` ADD KEY \`idx_chapter_pinned_updated\` (\`is_pinned\`, \`updated_at\`)`
      ).catch(() => {});
      applied.push('story_chapters.is_pinned');
    }
  }

  // Ensure standard user/vip roles cannot edit/delete other users' chapters globally
  await conn.query(
    `DELETE FROM \`${safeDbName}\`.\`role_permissions\` WHERE role_code IN ('user', 'vip') AND permission_code IN ('chapters.edit_any', 'chapters.delete_any')`
  ).catch(() => {});

  // Upgrade the single initial root 'admin' account to 'super_admin' if no super_admin exists yet
  const [superRows] = await conn.query(
    `SELECT COUNT(*) AS total FROM \`${safeDbName}\`.\`users\` WHERE role = 'super_admin' AND is_active = 1`
  );
  if (Number(superRows?.[0]?.total || 0) === 0) {
    const [res] = await conn.query(
      `
      UPDATE \`${safeDbName}\`.\`users\`
      SET role = 'super_admin', plan_code = 'unlimited', updated_at = NOW()
      WHERE role = 'admin' AND is_active = 1
      ORDER BY id ASC
      LIMIT 1
      `
    );
    if (Number(res?.affectedRows || 0) > 0) {
      applied.push('promote_root_super_admin');
    }
  }

  return { migrated: applied.length > 0, applied };
}

/**
 * Executes database/schema.sql idempotently against the configured MySQL/TiDB server
 * and upgrades pre-existing `users` tables safely.
 */
export async function initDatabaseSchema({
  env = process.env,
  schemaPath,
  mysqlModule = mysql
} = {}) {
  if (!schemaPath || !fs.existsSync(schemaPath)) {
    throw new Error(`Không tìm thấy file schema: ${schemaPath}`);
  }
  const rawSql = fs.readFileSync(schemaPath, 'utf8');
  const targetDb = String(env.MYSQL_DATABASE || DEFAULT_DB_NAME).trim() || DEFAULT_DB_NAME;
  const sql = prepareSchemaSql(rawSql, targetDb);

  const connConfig = buildMysqlConfig(env, {
    includeDatabase: false,
    multipleStatements: true
  });
  const conn = await mysqlModule.createConnection(connConfig);

  try {
    // Migrate pre-existing `users` table columns first if database/table already exists (zero-error live upgrade)
    await migrateExistingUsersTable(conn, targetDb).catch(() => {});
    await conn.query(sql);
    await migrateExistingUsersTable(conn, targetDb);
    return { database: targetDb };
  } finally {
    await conn.end();
  }
}

/**
 * Idempotently creates (or promotes) the initial Super Admin / Admin account during Cloud startup
 * when AUTO_SEED_ADMIN=true and ADMIN_PASSWORD is provided.
 * If the account already exists with target role, its existing password is preserved
 * so user password changes are never overwritten on container restarts.
 */
export async function ensureSeedAdmin(pool, env = process.env) {
  const password = String(env.ADMIN_PASSWORD || '');
  if (!password) {
    return { skipped: true, reason: 'missing_password' };
  }
  if (password.length < 8 || password.length > 128) {
    throw new Error('ADMIN_PASSWORD phải dài từ 8 đến 128 ký tự để khởi tạo tài khoản Admin.');
  }

  const username = String(env.ADMIN_USERNAME || 'admin').trim().toLowerCase();
  const email = String(env.ADMIN_EMAIL || 'admin@novellens.local').trim().toLowerCase();
  const displayName = String(env.ADMIN_DISPLAY_NAME || 'Super Admin').trim().slice(0, 120) || 'Super Admin';
  const rawRole = String(env.ADMIN_ROLE || 'super_admin').trim().toLowerCase();
  const targetRole = rawRole === 'admin' ? 'admin' : 'super_admin';

  if (!/^[a-z0-9_.-]{3,64}$/.test(username)) {
    throw new Error('ADMIN_USERNAME không hợp lệ (3–64 ký tự: chữ thường, số, _, ., -).');
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error('ADMIN_EMAIL không hợp lệ.');
  }

  const [existingRows] = await pool.execute(
    'SELECT id, username, email, role, is_active FROM users WHERE username = ? OR email = ? LIMIT 1',
    [username, email]
  );

  if (existingRows.length > 0) {
    const existing = existingRows[0];
    const alreadyPrivileged =
      (existing.role === 'super_admin' || existing.role === targetRole) && Number(existing.is_active) === 1;
    if (alreadyPrivileged) {
      return { action: 'exists', id: existing.id, username: existing.username, email: existing.email, role: existing.role };
    }
    await pool.execute(
      `UPDATE users SET role = ?, plan_code = 'unlimited', is_active = 1, updated_at = NOW() WHERE id = ?`,
      [targetRole, existing.id]
    );
    return { action: 'promoted', id: existing.id, username: existing.username, email: existing.email, role: targetRole };
  }

  const passwordHash = hashPassword(password);
  const [result] = await pool.execute(
    `
    INSERT INTO users (username, email, password_hash, display_name, role, plan_code, is_active)
    VALUES (?, ?, ?, ?, ?, 'unlimited', 1)
    `,
    [username, email, passwordHash, displayName, targetRole]
  );

  return { action: 'created', id: result.insertId, username, email, role: targetRole };
}
