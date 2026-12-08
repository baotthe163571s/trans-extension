/**
 * MySQL2 data access layer for novellens_db (Phase 1 + Phase 2).
 * All queries strictly use parameterized placeholders (?) to prevent SQL injection.
 */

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

export function createMysqlRepository(pool, databaseName = 'novellens_db') {
  return {
    async healthCheck() {
      await pool.query('SELECT 1 AS alive');

      const [countsRows] = await pool.query(`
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
      const [rows] = await pool.query(`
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

    async hasStoryName(storyName) {
      const [rows] = await pool.execute(
        'SELECT 1 AS found FROM story_chapters WHERE story_name = ? LIMIT 1',
        [storyName]
      );
      return rows.length > 0;
    },

    async pruneExpiredChapters(retentionDays = 10) {
      const days = Math.floor(Number(retentionDays) || 0);
      if (days <= 0) return 0;
      const [result] = await pool.execute(
        'DELETE FROM story_chapters WHERE COALESCE(updated_at, saved_at) < DATE_SUB(NOW(), INTERVAL ? DAY)',
        [days]
      );
      return Number(result.affectedRows || 0);
    },

    async lookupChapter({ storyName, chapter, website, storyType = null }) {
      const sql = storyType
        ? `
          SELECT id, story_name, story_type, chapter, website, content, overlay_data,
                 source_url, source_lang, target_lang, saved_at, updated_at
          FROM story_chapters
          WHERE story_name = ? AND chapter = ? AND website = ? AND story_type = ?
          LIMIT 1
        `
        : `
          SELECT id, story_name, story_type, chapter, website, content, overlay_data,
                 source_url, source_lang, target_lang, saved_at, updated_at
          FROM story_chapters
          WHERE story_name = ? AND chapter = ? AND website = ?
          ORDER BY updated_at DESC
          LIMIT 1
        `;
      const params = storyType
        ? [storyName, chapter, website, storyType]
        : [storyName, chapter, website];

      const [rows] = await pool.execute(sql, params);
      return rows[0] || null;
    },

    async getChapterById(id) {
      const [rows] = await pool.execute(
        `
        SELECT id, story_name, story_type, chapter, website, content, overlay_data,
               source_url, source_lang, target_lang, saved_at, updated_at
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
      targetLang = 'vi'
    }) {
      const [result] = await pool.execute(
        `
        INSERT INTO story_chapters
          (story_name, story_type, chapter, website, content, overlay_data, source_url, source_lang, target_lang, saved_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NOW())
        ON DUPLICATE KEY UPDATE
          id = LAST_INSERT_ID(id),
          content = VALUES(content),
          overlay_data = VALUES(overlay_data),
          source_url = COALESCE(VALUES(source_url), source_url),
          source_lang = COALESCE(VALUES(source_lang), source_lang),
          target_lang = VALUES(target_lang),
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
          targetLang
        ]
      );

      return {
        id: Number(result.insertId || 0),
        story_name: storyName,
        story_type: storyType,
        chapter,
        website
      };
    },

    async updateChapter(id, { content, overlayDataStr, hasOverlayData = false, sourceUrl, hasSourceUrl = false }) {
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
      if (sets.length === 0) {
        return this.getChapterById(id);
      }

      sets.push('updated_at = NOW()');
      params.push(id);

      const [result] = await pool.execute(
        `UPDATE story_chapters SET ${sets.join(', ')} WHERE id = ?`,
        params
      );
      if (Number(result.affectedRows || 0) === 0) {
        return null;
      }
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
        INSERT INTO users (username, email, password_hash, display_name)
        VALUES (?, ?, ?, ?)
        `,
        [username, email, passwordHash, displayName || username]
      );
      return {
        id: Number(result.insertId),
        username,
        email,
        display_name: displayName || username,
        role: 'user'
      };
    },

    async findUserByIdentifier(identifier) {
      const [rows] = await pool.execute(
        `
        SELECT id, username, email, password_hash, display_name, avatar_url, role, is_active, last_login_at, created_at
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
        SELECT id, username, email, password_hash, display_name, avatar_url, role, is_active, last_login_at, created_at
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
      if (!u) return null;
      return {
        id: u.id,
        username: u.username,
        email: u.email,
        display_name: u.display_name,
        avatar_url: u.avatar_url,
        role: u.role
      };
    },

    async updateUserPassword(userId, passwordHash) {
      await pool.execute(
        'UPDATE users SET password_hash = ?, updated_at = NOW() WHERE id = ?',
        [passwordHash, userId]
      );
    },

    async touchUserLastLogin(userId) {
      await pool.execute('UPDATE users SET last_login_at = NOW() WHERE id = ?', [userId]);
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
        SELECT u.id, u.username, u.email, u.display_name, u.avatar_url, u.role, u.is_active
        FROM user_sessions s
        INNER JOIN users u ON u.id = s.user_id
        WHERE s.token_hash = ? AND s.expires_at > NOW() AND u.is_active = 1
        LIMIT 1
        `,
        [tokenHash]
      );
      return rows[0] || null;
    },

    async deleteSessionByTokenHash(tokenHash) {
      const [result] = await pool.execute(
        'DELETE FROM user_sessions WHERE token_hash = ?',
        [tokenHash]
      );
      return Number(result.affectedRows || 0) > 0;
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
    }
  };
}
