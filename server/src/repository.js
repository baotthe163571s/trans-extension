/**
 * MySQL2 data access layer for novellens_db.
 * All queries strictly use parameterized placeholders (?) to prevent SQL injection.
 */

export function createMysqlRepository(pool, databaseName = 'novellens_db') {
  return {
    async healthCheck() {
      await pool.query('SELECT 1 AS alive');

      const [countsRows] = await pool.query(`
        SELECT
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
          chapters: Number(c.chapters || 0),
          manga: Number(c.manga || 0),
          novel: Number(c.novel || 0),
          users: Number(c.users || 0),
          readHistory: Number(c.readHistory || 0)
        }
      };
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

    async listChapters({ storyType = null, storyName = '', website = '', limit = 50, offset = 0 } = {}) {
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
      const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
      const safeLimit = Math.max(1, Math.min(200, Number(limit) || 50));
      const safeOffset = Math.max(0, Number(offset) || 0);

      const [rows] = await pool.query(
        `
        SELECT id, story_name, story_type, chapter, website,
               LEFT(content, 240) AS content_preview,
               source_url, source_lang, target_lang, saved_at, updated_at
        FROM story_chapters
        ${whereSql}
        ORDER BY saved_at DESC
        LIMIT ? OFFSET ?
        `,
        [...params, safeLimit, safeOffset]
      );
      return rows;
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
      // Auto-link to story_chapters.id if this chapter is already cached in DB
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
        website
      };
    },

    async listReadChapters({ userId, storyType = null, storyName = '', limit = 50, offset = 0 }) {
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
      const safeLimit = Math.max(1, Math.min(200, Number(limit) || 50));
      const safeOffset = Math.max(0, Number(offset) || 0);

      const [rows] = await pool.query(
        `
        SELECT id, user_id, chapter_id, story_name, story_type, chapter, website,
               chapter_url, last_page_index, is_completed, read_at
        FROM user_read_chapters
        WHERE ${where.join(' AND ')}
        ORDER BY read_at DESC
        LIMIT ? OFFSET ?
        `,
        [...params, safeLimit, safeOffset]
      );
      return rows;
    }
  };
}
