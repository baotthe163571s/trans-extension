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
 * Executes database/schema.sql idempotently against the configured MySQL/TiDB server.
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
    await conn.query(sql);
    return { database: targetDb };
  } finally {
    await conn.end();
  }
}

/**
 * Idempotently creates (or promotes) the initial Admin account during Cloud startup
 * when AUTO_SEED_ADMIN=true and ADMIN_PASSWORD is provided.
 * If the account already exists with role='admin', its existing password is preserved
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
    if (existing.role === 'admin' && Number(existing.is_active) === 1) {
      return { action: 'exists', id: existing.id, username: existing.username, email: existing.email };
    }
    await pool.execute(
      `UPDATE users SET role = 'admin', is_active = 1, updated_at = NOW() WHERE id = ?`,
      [existing.id]
    );
    return { action: 'promoted', id: existing.id, username: existing.username, email: existing.email };
  }

  const passwordHash = hashPassword(password);
  const [result] = await pool.execute(
    `
    INSERT INTO users (username, email, password_hash, display_name, role, is_active)
    VALUES (?, ?, ?, ?, 'admin', 1)
    `,
    [username, email, passwordHash, displayName]
  );

  return { action: 'created', id: result.insertId, username, email };
}
