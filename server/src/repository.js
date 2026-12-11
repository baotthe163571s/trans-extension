/**
 * MySQL2 data access layer for novellens_db (Phase 1 + Phase 2).
 * All queries strictly use parameterized placeholders (?) to prevent SQL injection.
 */

import {
  DEFAULT_FEATURE_FLAGS,
  DEFAULT_ROLE_PERMISSIONS,
  DEFAULT_STORAGE_PLANS,
  resolveEffectiveFeatures,
  resolveEffectiveStoragePlan,
  sanitizeUserForApi
} from './rbac.js';

const TRANSIENT_MYSQL_CODES = new Set([
  'PROTOCOL_CONNECTION_LOST',
  'ECONNRESET',
  'EPIPE',
  'ETIMEDOUT',
  'ER_CLIENT_INTERACTION_TIMEOUT'
]);

function isTransientDbError(err) {
  if (!err) return false;
  if (TRANSIENT_MYSQL_CODES.has(err.code) || Number(err.errno) === 4031) return true;
  return /connection lost|closed state|read ECONNRESET/i.test(String(err.message || ''));
}

async function runWithRetry(fn) {
  try {
    return await fn();
  } catch (err) {
    if (isTransientDbError(err)) {
      return fn();
    }
    throw err;
  }
}

const CHAPTER_SORT_SQL = {
  saved_desc: 'saved_at DESC, id DESC',
  updated_desc: 'updated_at DESC, id DESC',
  story_asc: 'story_name ASC, chapter ASC, id DESC'
};

function buildChapterWhere({ storyType = null, storyName = '', website = '' } = {}) {
  const where = [];
  const params = [];
  if (storyType) {
    where.push('story_type = ?');
    params.push(storyType);
  }
  if (storyName) {
    where.push('story_name LIKE ?');
    params.push(`%${storyName}%`);
  }
  if (website) {
    where.push('website = ?');
    params.push(website);
  }
  return {
    whereSql: where.length > 0 ? `WHERE ${where.join(' AND ')}` : '',
    params
  };
}

function buildReadHistoryWhere({ userId, storyType = null, storyName = '', website = '', chapter = '' } = {}) {
  const where = ['user_id = ?'];
  const params = [userId];
  if (storyType) {
    where.push('story_type = ?');
    params.push(storyType);
  }
  if (storyName) {
    where.push('story_name LIKE ?');
    params.push(`%${storyName}%`);
  }
  if (website) {
    where.push('website = ?');
    params.push(website);
  }
  if (chapter) {
    where.push('chapter = ?');
    params.push(chapter);
  }
  return {
    whereSql: `WHERE ${where.join(' AND ')}`,
    params
  };
}

export function createMysqlRepository(pool, databaseName = 'novellens_db', { cacheTtlMs = 60000 } = {}) {
  const exec = (sql, params = []) => runWithRetry(() => pool.execute(sql, params));
  const query = (sql, params = []) => runWithRetry(() => pool.query(sql, params));

  const configCache = {
    rolePerms: new Map(), // roleCode -> { data, exp }
    featureFlags: null,   // { data, exp }
    roleFlags: new Map(), // roleCode -> { data, exp }
    storagePlans: null,   // { data, exp }
    rolesWithPerms: null  // { data, exp }
  };

  function invalidateEntitlementsCache() {
    configCache.rolePerms.clear();
    configCache.featureFlags = null;
    configCache.roleFlags.clear();
    configCache.storagePlans = null;
    configCache.rolesWithPerms = null;
  }

  return {
    invalidateEntitlementsCache,

    async ping() {
      await query('SELECT 1 AS alive');
      return { ok: true, database: databaseName };
    },

    async healthCheck() {
      await query('SELECT 1 AS alive');

      const [countsRows] = await query(`
        SELECT
          (SELECT COUNT(DISTINCT story_name) FROM story_chapters) AS stories,
          (SELECT COUNT(*) FROM story_chapters) AS chapters,
          (SELECT COUNT(*) FROM story_chapters WHERE story_type = 'manga') AS manga,
          (SELECT COUNT(*) FROM story_chapters WHERE story_type = 'novel') AS novel,
          (SELECT COUNT(*) FROM users) AS users,
          (SELECT COUNT(*) FROM user_read_chapters) AS readHistory
      `);
      const c = countsRows[0] || {};
      return {
        database: databaseName,
        counts: {
          stories: Number(c.stories || 0),
          chapters: Number(c.chapters || 0),
          manga: Number(c.manga || 0),
          novel: Number(c.novel || 0),
          users: Number(c.users || 0),
          readHistory: Number(c.readHistory || 0)
        }
      };
    },

    async getStorageUsage() {
      const [rows] = await query(`
        SELECT
          COUNT(DISTINCT story_name) AS usedStories,
          COUNT(*) AS usedChapters
        FROM story_chapters
      `);
      return {
        usedStories: Number(rows[0]?.usedStories || 0),
        usedChapters: Number(rows[0]?.usedChapters || 0)
      };
    },

    async getStorageUsageForUser(ownerUserId) {
      if (!ownerUserId) return { usedStories: 0, usedChapters: 0 };
      const [rows] = await exec(
        `
        SELECT
          COUNT(DISTINCT story_name) AS usedStories,
          COUNT(*) AS usedChapters
        FROM story_chapters
        WHERE owner_user_id = ?
        `,
        [ownerUserId]
      );
      return {
        usedStories: Number(rows[0]?.usedStories || 0),
        usedChapters: Number(rows[0]?.usedChapters || 0)
      };
    },

    async hasStoryName(storyName) {
      const [rows] = await exec(
        'SELECT 1 AS found FROM story_chapters WHERE story_name = ? LIMIT 1',
        [storyName]
      );
      return rows.length > 0;
    },

    async hasStoryNameForUser(ownerUserId, storyName) {
      if (!ownerUserId) return this.hasStoryName(storyName);
      const [rows] = await exec(
        'SELECT 1 AS found FROM story_chapters WHERE owner_user_id = ? AND story_name = ? LIMIT 1',
        [ownerUserId, storyName]
      );
      return rows.length > 0;
    },

    async pruneExpiredChapters(retentionDays = 10) {
      const days = Math.floor(Number(retentionDays) || 0);
      if (days <= 0) return 0;
      const [result] = await exec(
        `
        DELETE sc FROM story_chapters sc
        LEFT JOIN users u ON u.id = sc.owner_user_id
        LEFT JOIN storage_plans sp ON sp.code = COALESCE(u.plan_code, 'standard')
        WHERE COALESCE(sc.is_pinned, 0) = 0
          AND COALESCE(sc.updated_at, sc.saved_at) < DATE_SUB(NOW(), INTERVAL ? DAY)
          AND (
            sc.owner_user_id IS NULL
            OR (
              COALESCE(u.role, 'user') NOT IN ('admin', 'super_admin')
              AND NOT (
                COALESCE(sp.retention_days, ?) = 0
                AND (u.plan_expires_at IS NULL OR u.plan_expires_at > NOW())
              )
            )
          )
        `,
        [days, days]
      );
      return Number(result.affectedRows || 0);
    },

    async lookupChapter({ storyName, chapter, website, storyType = null }) {
      const sql = storyType
        ? `
          SELECT id, story_name, story_type, chapter, website, content, overlay_data,
                 source_url, source_lang, target_lang, owner_user_id, is_pinned, saved_at, updated_at
          FROM story_chapters
          WHERE story_name = ? AND chapter = ? AND website = ? AND story_type = ?
          LIMIT 1
        `
        : `
          SELECT id, story_name, story_type, chapter, website, content, overlay_data,
                 source_url, source_lang, target_lang, owner_user_id, is_pinned, saved_at, updated_at
          FROM story_chapters
          WHERE story_name = ? AND chapter = ? AND website = ?
          ORDER BY updated_at DESC
          LIMIT 1
        `;
      const params = storyType
        ? [storyName, chapter, website, storyType]
        : [storyName, chapter, website];

      const [rows] = await exec(sql, params);
      return rows[0] || null;
    },

    async getChapterById(id) {
      const [rows] = await exec(
        `
        SELECT id, story_name, story_type, chapter, website, content, overlay_data,
               source_url, source_lang, target_lang, owner_user_id, is_pinned, saved_at, updated_at
        FROM story_chapters
        WHERE id = ?
        LIMIT 1
        `,
        [id]
      );
      return rows[0] || null;
    },

    async upsertChapter({
      storyName,
      storyType,
      chapter,
      website,
      content,
      overlayDataStr = null,
      sourceUrl = null,
      sourceLang = 'auto',
      targetLang = 'vi',
      ownerUserId = null,
      isPinned = 0
    }) {
      const [result] = await exec(
        `
        INSERT INTO story_chapters
          (story_name, story_type, chapter, website, content, overlay_data, source_url, source_lang, target_lang, owner_user_id, is_pinned, saved_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW())
        ON DUPLICATE KEY UPDATE
          id = LAST_INSERT_ID(id),
          content = VALUES(content),
          overlay_data = VALUES(overlay_data),
          source_url = COALESCE(VALUES(source_url), source_url),
          source_lang = COALESCE(VALUES(source_lang), source_lang),
          target_lang = VALUES(target_lang),
          owner_user_id = COALESCE(owner_user_id, VALUES(owner_user_id)),
          is_pinned = GREATEST(is_pinned, VALUES(is_pinned)),
          saved_at = NOW(),
          updated_at = NOW()
        `,
        [
          storyName,
          storyType,
          chapter,
          website,
          content,
          overlayDataStr,
          sourceUrl,
          sourceLang,
          targetLang,
          ownerUserId,
          isPinned ? 1 : 0
        ]
      );

      return {
        id: Number(result.insertId || 0),
        story_name: storyName,
        story_type: storyType,
        chapter,
        website,
        owner_user_id: ownerUserId
      };
    },

    async updateChapter(
      id,
      { content, overlayDataStr, hasOverlayData = false, sourceUrl, hasSourceUrl = false, isPinned }
    ) {
      const sets = [];
      const params = [];

      if (content !== undefined) {
        sets.push('content = ?');
        params.push(content);
      }
      if (hasOverlayData) {
        sets.push('overlay_data = ?');
        params.push(overlayDataStr);
      }
      if (hasSourceUrl) {
        sets.push('source_url = ?');
        params.push(sourceUrl);
      }
      if (isPinned !== undefined) {
        sets.push('is_pinned = ?');
        params.push(isPinned ? 1 : 0);
      }
      if (sets.length === 0) {
        return this.getChapterById(id);
      }

      sets.push('updated_at = NOW()');
      params.push(id);

      const [result] = await exec(
        `UPDATE story_chapters SET ${sets.join(', ')} WHERE id = ?`,
        params
      );
      if (Number(result.affectedRows || 0) === 0) {
        return null;
      }
      return this.getChapterById(id);
    },
      return this.getChapterById(id);
    },

    async countChapters(filters = {}) {
      const { whereSql, params } = buildChapterWhere(filters);
      const [rows] = await pool.query(
        `SELECT COUNT(*) AS total FROM story_chapters ${whereSql}`,
        params
      );
      return Number(rows[0]?.total || 0);
    },

    async listChapters({
      storyType = null,
      storyName = '',
      website = '',
      sort = 'saved_desc',
      limit = 50,
      offset = 0
    } = {}) {
      const { whereSql, params } = buildChapterWhere({ storyType, storyName, website });
      const safeLimit = Math.max(1, Math.min(200, Number(limit) || 50));
      const safeOffset = Math.max(0, Number(offset) || 0);
      const orderBy = CHAPTER_SORT_SQL[sort] || CHAPTER_SORT_SQL.saved_desc;

      const [rows] = await pool.query(
        `
        SELECT id, story_name, story_type, chapter, website,
               LEFT(content, 240) AS content_preview,
               source_url, source_lang, target_lang, saved_at, updated_at
        FROM story_chapters
        ${whereSql}
        ORDER BY ${orderBy}
        LIMIT ? OFFSET ?
        `,
        [...params, safeLimit, safeOffset]
      );
      return rows;
    },

    async listStories({ storyType = null, query = '', limit = 50, offset = 0 } = {}) {
      const where = [];
      const params = [];
      if (storyType) {
        where.push('story_type = ?');
        params.push(storyType);
      }
      if (query) {
        where.push('(story_name LIKE ? OR website LIKE ?)');
        params.push(`%${query}%`, `%${query}%`);
      }
      const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
      const safeLimit = Math.max(1, Math.min(100, Number(limit) || 50));
      const safeOffset = Math.max(0, Number(offset) || 0);

      const [countRows] = await pool.query(
        `
        SELECT COUNT(*) AS total
        FROM (
          SELECT 1
          FROM story_chapters
          ${whereSql}
          GROUP BY story_name, story_type, website
        ) AS grouped_stories
        `,
        params
      );

      const [rows] = await pool.query(
        `
        SELECT story_name, story_type, website,
               COUNT(*) AS chapter_count,
               MAX(saved_at) AS latest_saved_at
        FROM story_chapters
        ${whereSql}
        GROUP BY story_name, story_type, website
        ORDER BY latest_saved_at DESC
        LIMIT ? OFFSET ?
        `,
        [...params, safeLimit, safeOffset]
      );

      return {
        total: Number(countRows[0]?.total || 0),
        stories: rows.map((r) => ({
          ...r,
          chapter_count: Number(r.chapter_count || 0)
        }))
      };
    },

    async deleteChapter(id) {
      const [result] = await pool.execute('DELETE FROM story_chapters WHERE id = ?', [id]);
      return Number(result.affectedRows || 0) > 0;
    },

    async createUser({ username, email, passwordHash, displayName = null }) {
      const [result] = await pool.execute(
        `
        INSERT INTO users (username, email, password_hash, display_name, role, plan_code)
        VALUES (?, ?, ?, ?, 'user', 'standard')
        `,
        [username, email, passwordHash, displayName || username]
      );
      return {
        id: Number(result.insertId),
        username,
        email,
        display_name: displayName || username,
        role: 'user',
        plan_code: 'standard',
        is_active: 1
      };
    },

    async findUserByIdentifier(identifier) {
      const [rows] = await pool.execute(
        `
        SELECT id, username, email, password_hash, display_name, avatar_url,
               role, plan_code, is_active, failed_login_attempts, locked_until,
               last_login_at, created_at
        FROM users
        WHERE username = ? OR email = ?
        LIMIT 1
        `,
        [identifier, identifier]
      );
      return rows[0] || null;
    },

    async findUserById(userId) {
      const [rows] = await pool.execute(
        `
        SELECT id, username, email, password_hash, display_name, avatar_url,
               role, plan_code, is_active, failed_login_attempts, locked_until,
               last_login_at, created_at
        FROM users
        WHERE id = ?
        LIMIT 1
        `,
        [userId]
      );
      return rows[0] || null;
    },

    async updateUserProfile(userId, { displayName }) {
      await pool.execute(
        'UPDATE users SET display_name = ?, updated_at = NOW() WHERE id = ?',
        [displayName, userId]
      );
      const u = await this.findUserById(userId);
      return sanitizeUserForApi(u);
    },

    async updateUserPassword(userId, passwordHash) {
      await pool.execute(
        'UPDATE users SET password_hash = ?, failed_login_attempts = 0, locked_until = NULL, updated_at = NOW() WHERE id = ?',
        [passwordHash, userId]
      );
    },

    async recordFailedLoginAttempt(userId, { maxAttempts = 5, lockMinutes = 15 } = {}) {
      const u = await this.findUserById(userId);
      if (!u) return { attempts: 0, lockedUntil: null };
      const nextAttempts = Number(u.failed_login_attempts || 0) + 1;
      const shouldLock = nextAttempts >= maxAttempts;
      if (shouldLock) {
        await pool.execute(
          'UPDATE users SET failed_login_attempts = ?, locked_until = DATE_ADD(NOW(), INTERVAL ? MINUTE), updated_at = NOW() WHERE id = ?',
          [nextAttempts, lockMinutes, userId]
        );
        const refreshed = await this.findUserById(userId);
        return { attempts: nextAttempts, lockedUntil: refreshed?.locked_until || null };
      }
      await pool.execute(
        'UPDATE users SET failed_login_attempts = ?, updated_at = NOW() WHERE id = ?',
        [nextAttempts, userId]
      );
      return { attempts: nextAttempts, lockedUntil: null };
    },

    async resetFailedLoginAttempts(userId) {
      await pool.execute(
        'UPDATE users SET failed_login_attempts = 0, locked_until = NULL WHERE id = ?',
        [userId]
      );
    },

    async touchUserLastLogin(userId) {
      await pool.execute('UPDATE users SET last_login_at = NOW(), failed_login_attempts = 0, locked_until = NULL WHERE id = ?', [userId]);
    },

    async createSession({ userId, tokenHash, deviceInfo = null, expiresAt }) {
      await pool.execute(
        `
        INSERT INTO user_sessions (user_id, token_hash, device_info, expires_at)
        VALUES (?, ?, ?, ?)
        `,
        [userId, tokenHash, deviceInfo, expiresAt]
      );
    },

    async findUserBySessionTokenHash(tokenHash) {
      const [rows] = await pool.execute(
        `
        SELECT u.id, u.username, u.email, u.display_name, u.avatar_url,
               u.role, u.plan_code, u.is_active, u.last_login_at, u.created_at
        FROM user_sessions s
        INNER JOIN users u ON u.id = s.user_id
        WHERE s.token_hash = ? AND s.expires_at > NOW() AND u.is_active = 1
        LIMIT 1
        `,
        [tokenHash]
      );
      return rows[0] ? sanitizeUserForApi(rows[0]) : null;
    },

    async deleteSessionByTokenHash(tokenHash) {
      const [result] = await pool.execute(
        'DELETE FROM user_sessions WHERE token_hash = ?',
        [tokenHash]
      );
      return Number(result.affectedRows || 0) > 0;
    },

    async deleteOtherSessionsForUser(userId, keepTokenHash) {
      const [result] = await pool.execute(
        'DELETE FROM user_sessions WHERE user_id = ? AND token_hash <> ?',
        [userId, keepTokenHash]
      );
      return Number(result.affectedRows || 0);
    },

    async deleteAllSessionsForUser(userId) {
      const [result] = await pool.execute(
        'DELETE FROM user_sessions WHERE user_id = ?',
        [userId]
      );
      return Number(result.affectedRows || 0);
    },

    async pruneExpiredSessions() {
      const [result] = await pool.execute('DELETE FROM user_sessions WHERE expires_at <= NOW()');
      return Number(result.affectedRows || 0);
    },

    async upsertReadChapter({
      userId,
      storyName,
      storyType = 'manga',
      chapter,
      website,
      chapterUrl = null,
      lastPageIndex = 0,
      isCompleted = 1
    }) {
      const existing = await this.lookupChapter({ storyName, chapter, website, storyType });
      const chapterId = existing ? existing.id : null;

      const [result] = await pool.execute(
        `
        INSERT INTO user_read_chapters
          (user_id, chapter_id, story_name, story_type, chapter, website, chapter_url, last_page_index, is_completed, read_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NOW())
        ON DUPLICATE KEY UPDATE
          id = LAST_INSERT_ID(id),
          chapter_id = COALESCE(VALUES(chapter_id), chapter_id),
          chapter_url = COALESCE(VALUES(chapter_url), chapter_url),
          last_page_index = VALUES(last_page_index),
          is_completed = VALUES(is_completed),
          read_at = NOW()
        `,
        [
          userId,
          chapterId,
          storyName,
          storyType,
          chapter,
          website,
          chapterUrl,
          Math.max(0, Number(lastPageIndex) || 0),
          isCompleted ? 1 : 0
        ]
      );

      return {
        id: Number(result.insertId || 0),
        user_id: userId,
        chapter_id: chapterId,
        story_name: storyName,
        story_type: storyType,
        chapter,
        website,
        chapter_url: chapterUrl,
        last_page_index: Math.max(0, Number(lastPageIndex) || 0),
        is_completed: isCompleted ? 1 : 0
      };
    },

    async countReadChapters(filters) {
      const { whereSql, params } = buildReadHistoryWhere(filters);
      const [rows] = await pool.query(
        `SELECT COUNT(*) AS total FROM user_read_chapters ${whereSql}`,
        params
      );
      return Number(rows[0]?.total || 0);
    },

    async listReadChapters({
      userId,
      storyType = null,
      storyName = '',
      website = '',
      chapter = '',
      limit = 50,
      offset = 0
    }) {
      const { whereSql, params } = buildReadHistoryWhere({
        userId,
        storyType,
        storyName,
        website,
        chapter
      });
      const safeLimit = Math.max(1, Math.min(200, Number(limit) || 50));
      const safeOffset = Math.max(0, Number(offset) || 0);

      const [rows] = await pool.query(
        `
        SELECT id, user_id, chapter_id, story_name, story_type, chapter, website,
               chapter_url, last_page_index, is_completed, read_at
        FROM user_read_chapters
        ${whereSql}
        ORDER BY read_at DESC, id DESC
        LIMIT ? OFFSET ?
        `,
        [...params, safeLimit, safeOffset]
      );
      return rows;
    },

    async listResumeReadChapters({ userId, storyType = null, limit = 20 }) {
      const where = ['user_id = ?'];
      const params = [userId];
      if (storyType) {
        where.push('story_type = ?');
        params.push(storyType);
      }
      const safeLimit = Math.max(1, Math.min(100, Number(limit) || 20));
      const whereSql = where.join(' AND ');

      // MySQL 5.7 & 8.0+ compatible: fetch recent records ordered DESC and group latest per (story_name, website, story_type)
      const [rows] = await pool.query(
        `
        SELECT r.id, r.user_id, r.chapter_id, r.story_name, r.story_type, r.chapter, r.website,
               r.chapter_url, r.last_page_index, r.is_completed, r.read_at,
               agg.chapters_read_count
        FROM user_read_chapters r
        INNER JOIN (
          SELECT story_name, website, story_type,
                 MAX(read_at) AS max_read_at,
                 COUNT(*) AS chapters_read_count
          FROM user_read_chapters
          WHERE ${whereSql}
          GROUP BY story_name, website, story_type
        ) agg
          ON r.story_name = agg.story_name
         AND r.website = agg.website
         AND r.story_type = agg.story_type
         AND r.read_at = agg.max_read_at
        WHERE r.user_id = ?
        ORDER BY r.read_at DESC, r.id DESC
        LIMIT ?
        `,
        [...params, userId, safeLimit * 2]
      );

      // Deduplicate in case two chapters of the same story share identical 1-second DATETIME read_at
      const seen = new Set();
      const deduped = [];
      for (const row of rows) {
        const key = `${row.story_name}|${row.website}|${row.story_type}`;
        if (seen.has(key)) continue;
        seen.add(key);
        deduped.push({
          ...row,
          chapters_read_count: Number(row.chapters_read_count || 1)
        });
        if (deduped.length >= safeLimit) break;
      }
      return deduped;
    },

    async deleteReadChapter(id, userId) {
      const [result] = await pool.execute(
        'DELETE FROM user_read_chapters WHERE id = ? AND user_id = ?',
        [id, userId]
      );
      return Number(result.affectedRows || 0) > 0;
    },

    // =========================================================================
    // RBAC, 3-Layer Tool Feature Flags, Admin User Governance & Audit Logs
    // =========================================================================

    async getPermissionsForRole(roleCode) {
      const code = String(roleCode || 'user').trim().toLowerCase();
      const now = Date.now();
      const cached = configCache.rolePerms.get(code);
      if (cached && cached.exp > now) return cached.data;

      let perms = [...(DEFAULT_ROLE_PERMISSIONS[code] || DEFAULT_ROLE_PERMISSIONS.user)];
      try {
        const [rows] = await exec(
          'SELECT permission_code FROM role_permissions WHERE role_code = ?',
          [code]
        );
        if (rows.length > 0) {
          perms = rows.map((r) => r.permission_code);
        }
      } catch {
        // Fallback if RBAC table is not yet initialized in an older DB
      }
      if (cacheTtlMs > 0) {
        configCache.rolePerms.set(code, { data: perms, exp: now + cacheTtlMs });
      }
      return perms;
    },

    async listFeatureFlags() {
      const now = Date.now();
      if (configCache.featureFlags && configCache.featureFlags.exp > now) {
        return configCache.featureFlags.data;
      }
      let data = DEFAULT_FEATURE_FLAGS.map((f) => ({ ...f }));
      try {
        const [rows] = await query(
          'SELECT flag_key, label, category, description, default_enabled, updated_at FROM feature_flags ORDER BY category ASC, flag_key ASC'
        );
        if (rows.length > 0) {
          data = rows.map((r) => ({ ...r, default_enabled: Number(r.default_enabled) ? 1 : 0 }));
        }
      } catch {
        // Fallback to catalog defaults
      }
      if (cacheTtlMs > 0) {
        configCache.featureFlags = { data, exp: now + cacheTtlMs };
      }
      return data;
    },

    async listRoleFeatureFlags(roleCode = null) {
      const now = Date.now();
      if (roleCode) {
        const cached = configCache.roleFlags.get(roleCode);
        if (cached && cached.exp > now) return cached.data;
      }
      try {
        if (roleCode) {
          const [rows] = await exec(
            'SELECT role_code, flag_key, enabled, updated_at FROM role_feature_flags WHERE role_code = ?',
            [roleCode]
          );
          if (cacheTtlMs > 0) {
            configCache.roleFlags.set(roleCode, { data: rows, exp: now + cacheTtlMs });
          }
          return rows;
        }
        const [rows] = await query(
          'SELECT role_code, flag_key, enabled, updated_at FROM role_feature_flags'
        );
        return rows;
      } catch {
        return [];
      }
    },

    async listStoragePlans() {
      const now = Date.now();
      if (configCache.storagePlans && configCache.storagePlans.exp > now) {
        return configCache.storagePlans.data;
      }
      let data = DEFAULT_STORAGE_PLANS.map((p) => ({ ...p }));
      try {
        const [rows] = await query(
          'SELECT code, name, max_stories, max_chapters, retention_days, allow_pin_chapter, created_at FROM storage_plans ORDER BY max_stories ASC, code ASC'
        );
        if (rows.length > 0) {
          data = rows.map((p) => ({
            ...p,
            max_stories: Number(p.max_stories || 0),
            max_chapters: Number(p.max_chapters || 0),
            retention_days: Number(p.retention_days || 0),
            allow_pin_chapter: Number(p.allow_pin_chapter) ? 1 : 0
          }));
        }
      } catch {
        // Fallback to default storage plans
      }
      if (cacheTtlMs > 0) {
        configCache.storagePlans = { data, exp: now + cacheTtlMs };
      }
      return data;
    },

    async getStoragePlanByCode(code) {
      const plans = await this.listStoragePlans();
      return plans.find((p) => p.code === String(code || '').toLowerCase()) || null;
    },

    async upsertStoragePlan(code, { name, maxStories, maxChapters, retentionDays, allowPinChapter }) {
      await exec(
        `
        INSERT INTO storage_plans (code, name, max_stories, max_chapters, retention_days, allow_pin_chapter)
        VALUES (?, ?, ?, ?, ?, ?)
        ON DUPLICATE KEY UPDATE
          name = VALUES(name),
          max_stories = VALUES(max_stories),
          max_chapters = VALUES(max_chapters),
          retention_days = VALUES(retention_days),
          allow_pin_chapter = VALUES(allow_pin_chapter)
        `,
        [code, name, maxStories, maxChapters, retentionDays, allowPinChapter ? 1 : 0]
      );
      invalidateEntitlementsCache();
      return this.getStoragePlanByCode(code);
    },

    async listUserFeatureOverrides(userId) {
      try {
        const [rows] = await exec(
          'SELECT user_id, flag_key, enabled, reason, expires_at, updated_by, updated_at FROM user_feature_overrides WHERE user_id = ?',
          [userId]
        );
        return rows;
      } catch {
        return [];
      }
    },

    async resolveUserEntitlements(user, serverQuotaConfig = {}) {
      const role = String(user?.role || 'user').trim().toLowerCase();
      const [permissions, globalFlags, roleFlags, userOverrides, plans] = await Promise.all([
        this.getPermissionsForRole(role),
        this.listFeatureFlags(),
        this.listRoleFeatureFlags(role),
        user?.id ? this.listUserFeatureOverrides(user.id) : Promise.resolve([]),
        this.listStoragePlans()
      ]);
      const features = resolveEffectiveFeatures({
        role,
        permissions,
        globalFlags,
        roleFlags,
        userOverrides
      });
      const storagePlan = resolveEffectiveStoragePlan({
        user,
        plans,
        dbMaxStories: serverQuotaConfig.dbMaxStories ?? 5,
        dbMaxChapters: serverQuotaConfig.dbMaxChapters ?? 150,
        dbRetentionDays: serverQuotaConfig.dbRetentionDays ?? 10,
        dbQuotaAdminBypass: serverQuotaConfig.dbQuotaAdminBypass !== false
      });
      return { role, permissions, features, storagePlan };
    },

    async listRolesWithPermissions() {
      const now = Date.now();
      if (configCache.rolesWithPerms && configCache.rolesWithPerms.exp > now) {
        return configCache.rolesWithPerms.data;
      }
      const [rolesRows] = await query(
        'SELECT code, name, description, priority, is_system, created_at FROM roles ORDER BY priority DESC, code ASC'
      );
      const [rpRows] = await query('SELECT role_code, permission_code FROM role_permissions');
      const [rfRows] = await query('SELECT role_code, flag_key, enabled FROM role_feature_flags');

      const permMap = new Map();
      for (const r of rpRows) {
        if (!permMap.has(r.role_code)) permMap.set(r.role_code, []);
        permMap.get(r.role_code).push(r.permission_code);
      }
      const flagMap = new Map();
      for (const r of rfRows) {
        if (!flagMap.has(r.role_code)) flagMap.set(r.role_code, {});
        flagMap.get(r.role_code)[r.flag_key] = Boolean(Number(r.enabled));
      }

      const data = rolesRows.map((role) => ({
        ...role,
        priority: Number(role.priority || 0),
        is_system: Number(role.is_system) ? 1 : 0,
        permissions: permMap.get(role.code) || [],
        feature_overrides: flagMap.get(role.code) || {}
      }));
      if (cacheTtlMs > 0) {
        configCache.rolesWithPerms = { data, exp: now + cacheTtlMs };
      }
      return data;
    },

    async roleExists(roleCode) {
      const [rows] = await exec('SELECT 1 AS found FROM roles WHERE code = ? LIMIT 1', [
        String(roleCode || '').toLowerCase()
      ]);
      return rows.length > 0;
    },

    async updateFeatureFlagDefault(flagKey, enabled) {
      const [res] = await exec(
        'UPDATE feature_flags SET default_enabled = ?, updated_at = NOW() WHERE flag_key = ?',
        [enabled ? 1 : 0, flagKey]
      );
      invalidateEntitlementsCache();
      return Number(res.affectedRows || 0) > 0;
    },

    async setRoleFeatureFlag(roleCode, flagKey, enabled) {
      await exec(
        `
        INSERT INTO role_feature_flags (role_code, flag_key, enabled, updated_at)
        VALUES (?, ?, ?, NOW())
        ON DUPLICATE KEY UPDATE enabled = VALUES(enabled), updated_at = NOW()
        `,
        [roleCode, flagKey, enabled ? 1 : 0]
      );
      invalidateEntitlementsCache();
      return true;
    },

    async setUserFeatureOverride({ userId, flagKey, enabled, reason = null, expiresAt = null, updatedBy = null }) {
      await pool.execute(
        `
        INSERT INTO user_feature_overrides (user_id, flag_key, enabled, reason, expires_at, updated_by, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, NOW())
        ON DUPLICATE KEY UPDATE
          enabled = VALUES(enabled),
          reason = VALUES(reason),
          expires_at = VALUES(expires_at),
          updated_by = VALUES(updated_by),
          updated_at = NOW()
        `,
        [userId, flagKey, enabled ? 1 : 0, reason, expiresAt, updatedBy]
      );
      return true;
    },

    async clearUserFeatureOverride(userId, flagKey) {
      const [res] = await pool.execute(
        'DELETE FROM user_feature_overrides WHERE user_id = ? AND flag_key = ?',
        [userId, flagKey]
      );
      return Number(res.affectedRows || 0) > 0;
    },

    async countActiveSuperAdmins() {
      const [rows] = await pool.query(
        "SELECT COUNT(*) AS total FROM users WHERE role = 'super_admin' AND is_active = 1"
      );
      return Number(rows[0]?.total || 0);
    },

    async listUsersForAdmin({ q = '', role = '', isActive = null, limit = 50, offset = 0 } = {}) {
      const where = [];
      const params = [];
      if (q) {
        where.push('(username LIKE ? OR email LIKE ? OR display_name LIKE ?)');
        params.push(`%${q}%`, `%${q}%`, `%${q}%`);
      }
      if (role) {
        where.push('role = ?');
        params.push(role);
      }
      if (isActive !== null && isActive !== undefined && isActive !== '') {
        where.push('is_active = ?');
        params.push(Number(isActive) ? 1 : 0);
      }
      const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
      const safeLimit = Math.max(1, Math.min(200, Number(limit) || 50));
      const safeOffset = Math.max(0, Number(offset) || 0);

      const [countRows] = await pool.query(`SELECT COUNT(*) AS total FROM users ${whereSql}`, params);
      const [rows] = await pool.query(
        `
        SELECT id, username, email, display_name, avatar_url, role, plan_code,
               is_active, failed_login_attempts, locked_until, last_login_at, created_at
        FROM users
        ${whereSql}
        ORDER BY id DESC
        LIMIT ? OFFSET ?
        `,
        [...params, safeLimit, safeOffset]
      );

      return {
        total: Number(countRows[0]?.total || 0),
        users: rows.map((u) => ({
          ...sanitizeUserForApi(u),
          is_locked: Boolean(u.locked_until && Date.parse(u.locked_until) > Date.now()),
          locked_until: u.locked_until || null
        }))
      };
    },

    async adminCreateUser({ username, email, passwordHash, displayName = null, role = 'user', planCode = 'standard', planExpiresAt = null }) {
      const [result] = await exec(
        `
        INSERT INTO users (username, email, password_hash, display_name, role, plan_code, plan_expires_at, is_active)
        VALUES (?, ?, ?, ?, ?, ?, ?, 1)
        `,
        [username, email, passwordHash, displayName || username, role, planCode, planExpiresAt]
      );
      const created = await this.findUserById(Number(result.insertId));
      return sanitizeUserForApi(created);
    },

    async adminUpdateUser(userId, { role, isActive, planCode, planExpiresAt, hasPlanExpiresAt = false, unlock = false } = {}) {
      const sets = [];
      const params = [];
      if (role !== undefined) {
        sets.push('role = ?');
        params.push(role);
      }
      if (isActive !== undefined) {
        sets.push('is_active = ?');
        params.push(isActive ? 1 : 0);
      }
      if (planCode !== undefined) {
        sets.push('plan_code = ?');
        params.push(planCode);
      }
      if (hasPlanExpiresAt) {
        sets.push('plan_expires_at = ?');
        params.push(planExpiresAt);
      }
      if (unlock) {
        sets.push('failed_login_attempts = 0, locked_until = NULL');
      }
      if (sets.length > 0) {
        sets.push('updated_at = NOW()');
        params.push(userId);
        await exec(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`, params);
      }
      const updated = await this.findUserById(userId);
      return sanitizeUserForApi(updated);
    },

    async countActiveSessionsForUser(userId) {
      const [rows] = await exec(
        'SELECT COUNT(*) AS total FROM user_sessions WHERE user_id = ? AND expires_at > NOW()',
        [userId]
      );
      return Number(rows[0]?.total || 0);
    },

    async getAdminDashboardKpis() {
      const [rows] = await query(`
        SELECT
          (SELECT COUNT(*) FROM users) AS totalUsers,
          (SELECT COUNT(*) FROM users WHERE is_active = 1) AS activeUsers,
          (SELECT COUNT(*) FROM users WHERE locked_until IS NOT NULL AND locked_until > NOW()) AS lockedUsers,
          (SELECT COUNT(*) FROM user_sessions WHERE expires_at > NOW()) AS activeSessions,
          (SELECT COUNT(*) FROM feature_flags WHERE default_enabled = 0) AS disabledGlobalFlags
      `);
      const k = rows[0] || {};
      return {
        totalUsers: Number(k.totalUsers || 0),
        activeUsers: Number(k.activeUsers || 0),
        lockedUsers: Number(k.lockedUsers || 0),
        activeSessions: Number(k.activeSessions || 0),
        disabledGlobalFlags: Number(k.disabledGlobalFlags || 0)
      };
    },

    async createAuditLog({
      actorUserId = null,
      action,
      targetType,
      targetId = null,
      beforeObj = null,
      afterObj = null,
      ipAddress = null
    }) {
      try {
        await pool.execute(
          `
          INSERT INTO admin_audit_logs
            (actor_user_id, action, target_type, target_id, before_json, after_json, ip_address)
          VALUES (?, ?, ?, ?, ?, ?, ?)
          `,
          [
            actorUserId,
            String(action || '').slice(0, 80),
            String(targetType || '').slice(0, 40),
            targetId !== null && targetId !== undefined ? String(targetId).slice(0, 80) : null,
            beforeObj !== null && beforeObj !== undefined ? JSON.stringify(beforeObj) : null,
            afterObj !== null && afterObj !== undefined ? JSON.stringify(afterObj) : null,
            ipAddress ? String(ipAddress).slice(0, 64) : null
          ]
        );
      } catch {
        // Never crash primary request if audit table is unavailable on legacy DB
      }
    },

    async listAuditLogs({ action = '', targetType = '', actorId = null, targetId = '', q = '', limit = 50, offset = 0 } = {}) {
      const where = [];
      const params = [];
      if (action) {
        where.push('a.action = ?');
        params.push(action);
      }
      if (targetType) {
        where.push('a.target_type = ?');
        params.push(targetType);
      }
      if (actorId) {
        where.push('a.actor_user_id = ?');
        params.push(Number(actorId));
      }
      if (targetId) {
        where.push('a.target_id = ?');
        params.push(String(targetId));
      }
      if (q) {
        where.push('(a.action LIKE ? OR a.target_id LIKE ? OR u.username LIKE ?)');
        params.push(`%${q}%`, `%${q}%`, `%${q}%`);
      }
      const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
      const safeLimit = Math.max(1, Math.min(200, Number(limit) || 50));
      const safeOffset = Math.max(0, Number(offset) || 0);

      const [countRows] = await query(
        `SELECT COUNT(*) AS total FROM admin_audit_logs a LEFT JOIN users u ON u.id = a.actor_user_id ${whereSql}`,
        params
      );
      const [rows] = await query(
        `
        SELECT a.id, a.actor_user_id, u.username AS actor_username, a.action,
               a.target_type, a.target_id, a.before_json, a.after_json,
               a.ip_address, a.created_at
        FROM admin_audit_logs a
        LEFT JOIN users u ON u.id = a.actor_user_id
        ${whereSql}
        ORDER BY a.created_at DESC, a.id DESC
        LIMIT ? OFFSET ?
        `,
        [...params, safeLimit, safeOffset]
      );
      return { total: Number(countRows[0]?.total || 0), logs: rows };
    }
  };
}
