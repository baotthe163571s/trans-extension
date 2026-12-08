/**
 * Shared faithful in-memory repository double for NovelLens AI HTTP server & db-client tests.
 */

export function createInMemoryRepo() {
  let nextChapterId = 1;
  let nextUserId = 1;
  let nextReadId = 1;
  let tick = 1796700000000;
  const nextIso = () => new Date((tick += 1000)).toISOString();

  const chapters = new Map();
  const users = new Map();
  const sessions = new Map();
  const readHistory = new Map();

  const chapterKey = (storyName, chapter, website, storyType) =>
    `${storyName.toLowerCase()}|${chapter.toLowerCase()}|${website.toLowerCase()}|${storyType}`;

  const filterChapters = ({ storyType = null, storyName = '', website = '' } = {}) =>
    Array.from(chapters.values()).filter((r) => {
      if (storyType && r.story_type !== storyType) return false;
      if (storyName && !r.story_name.toLowerCase().includes(storyName.toLowerCase())) return false;
      if (website && r.website !== website) return false;
      return true;
    });

  const filterHistory = ({ userId, storyType = null, storyName = '', website = '', chapter = '' } = {}) =>
    Array.from(readHistory.values()).filter((r) => {
      if (r.user_id !== userId) return false;
      if (storyType && r.story_type !== storyType) return false;
      if (storyName && !r.story_name.toLowerCase().includes(storyName.toLowerCase())) return false;
      if (website && r.website !== website) return false;
      if (chapter && r.chapter !== chapter) return false;
      return true;
    });

  return {
    async healthCheck() {
      const all = Array.from(chapters.values());
      const distinctStories = new Set(all.map((c) => c.story_name.toLowerCase())).size;
      return {
        database: 'novellens_db',
        counts: {
          stories: distinctStories,
          chapters: all.length,
          manga: all.filter((c) => c.story_type === 'manga').length,
          novel: all.filter((c) => c.story_type === 'novel').length,
          users: users.size,
          readHistory: readHistory.size
        }
      };
    },

    async getStorageUsage() {
      const all = Array.from(chapters.values());
      return {
        usedStories: new Set(all.map((c) => c.story_name.toLowerCase())).size,
        usedChapters: all.length
      };
    },

    async hasStoryName(storyName) {
      const needle = String(storyName || '').toLowerCase();
      for (const row of chapters.values()) {
        if (row.story_name.toLowerCase() === needle) return true;
      }
      return false;
    },

    async pruneExpiredChapters(retentionDays = 10) {
      const days = Math.floor(Number(retentionDays) || 0);
      if (days <= 0) return 0;
      const cutoffMs = Date.now() - days * 24 * 60 * 60 * 1000;
      let removed = 0;
      for (const [k, row] of chapters.entries()) {
        const ts = Date.parse(row.updated_at || row.saved_at || '');
        if (Number.isFinite(ts) && ts < cutoffMs) {
          chapters.delete(k);
          removed++;
        }
      }
      return removed;
    },

    _setChapterUpdatedAtForTest(id, isoTimestamp) {
      for (const row of chapters.values()) {
        if (row.id === id) {
          row.updated_at = isoTimestamp;
          row.saved_at = isoTimestamp;
          return true;
        }
      }
      return false;
    },

    _promoteUserToAdminForTest(userId) {
      const u = users.get(userId);
      if (u) u.role = 'admin';
    },

    async lookupChapter({ storyName, chapter, website, storyType = null }) {
      if (storyType) {
        return chapters.get(chapterKey(storyName, chapter, website, storyType)) || null;
      }
      for (const row of chapters.values()) {
        if (
          row.story_name.toLowerCase() === storyName.toLowerCase() &&
          row.chapter.toLowerCase() === chapter.toLowerCase() &&
          row.website.toLowerCase() === website.toLowerCase()
        ) {
          return row;
        }
      }
      return null;
    },

    async getChapterById(id) {
      for (const row of chapters.values()) {
        if (row.id === id) return row;
      }
      return null;
    },

    async upsertChapter({
      storyName,
      storyType,
      chapter,
      website,
      content,
      overlayDataStr,
      sourceUrl,
      sourceLang,
      targetLang
    }) {
      const key = chapterKey(storyName, chapter, website, storyType);
      const existing = chapters.get(key);
      const now = nextIso();
      const row = {
        id: existing ? existing.id : nextChapterId++,
        story_name: storyName,
        story_type: storyType,
        chapter,
        website,
        content,
        overlay_data: overlayDataStr,
        source_url: sourceUrl || existing?.source_url || null,
        source_lang: sourceLang || 'auto',
        target_lang: targetLang || 'vi',
        saved_at: now,
        updated_at: now
      };
      chapters.set(key, row);
      return {
        id: row.id,
        story_name: row.story_name,
        story_type: row.story_type,
        chapter: row.chapter,
        website: row.website
      };
    },

    async updateChapter(id, { content, overlayDataStr, hasOverlayData = false, sourceUrl, hasSourceUrl = false }) {
      const row = await this.getChapterById(id);
      if (!row) return null;
      if (content !== undefined) row.content = content;
      if (hasOverlayData) row.overlay_data = overlayDataStr;
      if (hasSourceUrl) row.source_url = sourceUrl;
      row.updated_at = nextIso();
      return row;
    },

    async countChapters(filters = {}) {
      return filterChapters(filters).length;
    },

    async listChapters({
      storyType = null,
      storyName = '',
      website = '',
      sort = 'saved_desc',
      limit = 50,
      offset = 0
    } = {}) {
      const rows = filterChapters({ storyType, storyName, website });
      if (sort === 'story_asc') {
        rows.sort((a, b) => a.story_name.localeCompare(b.story_name) || a.chapter.localeCompare(b.chapter));
      } else if (sort === 'updated_desc') {
        rows.sort((a, b) => b.updated_at.localeCompare(a.updated_at) || b.id - a.id);
      } else {
        rows.sort((a, b) => b.saved_at.localeCompare(a.saved_at) || b.id - a.id);
      }
      return rows.slice(offset, offset + limit).map((r) => ({
        id: r.id,
        story_name: r.story_name,
        story_type: r.story_type,
        chapter: r.chapter,
        website: r.website,
        content_preview: r.content.slice(0, 240),
        source_url: r.source_url,
        source_lang: r.source_lang,
        target_lang: r.target_lang,
        saved_at: r.saved_at,
        updated_at: r.updated_at
      }));
    },

    async listStories({ storyType = null, query = '', limit = 50, offset = 0 } = {}) {
      const grouped = new Map();
      for (const r of chapters.values()) {
        if (storyType && r.story_type !== storyType) continue;
        if (
          query &&
          !r.story_name.toLowerCase().includes(query.toLowerCase()) &&
          !r.website.toLowerCase().includes(query.toLowerCase())
        ) {
          continue;
        }
        const key = `${r.story_name}|${r.story_type}|${r.website}`;
        const prev = grouped.get(key);
        if (!prev) {
          grouped.set(key, {
            story_name: r.story_name,
            story_type: r.story_type,
            website: r.website,
            chapter_count: 1,
            latest_saved_at: r.saved_at
          });
        } else {
          prev.chapter_count += 1;
          if (r.saved_at > prev.latest_saved_at) prev.latest_saved_at = r.saved_at;
        }
      }
      const all = Array.from(grouped.values()).sort((a, b) => b.latest_saved_at.localeCompare(a.latest_saved_at));
      return { total: all.length, stories: all.slice(offset, offset + limit) };
    },

    async deleteChapter(id) {
      for (const [k, v] of chapters.entries()) {
        if (v.id === id) {
          chapters.delete(k);
          for (const h of readHistory.values()) {
            if (h.chapter_id === id) h.chapter_id = null;
          }
          return true;
        }
      }
      return false;
    },

    async createUser({ username, email, passwordHash, displayName }) {
      for (const u of users.values()) {
        if (u.username === username || u.email === email) {
          const err = new Error('Duplicate entry');
          err.code = 'ER_DUP_ENTRY';
          throw err;
        }
      }
      const user = {
        id: nextUserId++,
        username,
        email,
        password_hash: passwordHash,
        display_name: displayName || username,
        avatar_url: null,
        role: 'user',
        is_active: 1,
        last_login_at: null
      };
      users.set(user.id, user);
      return {
        id: user.id,
        username: user.username,
        email: user.email,
        display_name: user.display_name,
        role: user.role
      };
    },

    async findUserByIdentifier(identifier) {
      for (const u of users.values()) {
        if (u.username === identifier || u.email === identifier) return u;
      }
      return null;
    },

    async findUserById(userId) {
      return users.get(userId) || null;
    },

    async updateUserProfile(userId, { displayName }) {
      const u = users.get(userId);
      if (!u) return null;
      u.display_name = displayName;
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
      const u = users.get(userId);
      if (u) u.password_hash = passwordHash;
    },

    async touchUserLastLogin(userId) {
      const u = users.get(userId);
      if (u) u.last_login_at = nextIso();
    },

    async createSession({ userId, tokenHash, expiresAt }) {
      sessions.set(tokenHash, { userId, expiresAt });
    },

    async findUserBySessionTokenHash(tokenHash) {
      const s = sessions.get(tokenHash);
      if (!s || s.expiresAt.getTime() <= Date.now()) return null;
      const u = users.get(s.userId);
      if (!u || !u.is_active) return null;
      return {
        id: u.id,
        username: u.username,
        email: u.email,
        display_name: u.display_name,
        avatar_url: u.avatar_url,
        role: u.role,
        is_active: u.is_active
      };
    },

    async deleteSessionByTokenHash(tokenHash) {
      return sessions.delete(tokenHash);
    },

    async deleteAllSessionsForUser(userId) {
      let count = 0;
      for (const [k, s] of sessions.entries()) {
        if (s.userId === userId) {
          sessions.delete(k);
          count++;
        }
      }
      return count;
    },

    async pruneExpiredSessions() {
      let count = 0;
      const now = Date.now();
      for (const [k, s] of sessions.entries()) {
        if (s.expiresAt.getTime() <= now) {
          sessions.delete(k);
          count++;
        }
      }
      return count;
    },

    async upsertReadChapter({
      userId,
      storyName,
      storyType,
      chapter,
      website,
      chapterUrl,
      lastPageIndex,
      isCompleted
    }) {
      const cached = await this.lookupChapter({ storyName, chapter, website, storyType });
      const key = `${userId}|${chapterKey(storyName, chapter, website, storyType)}`;
      const existing = readHistory.get(key);
      const rec = {
        id: existing ? existing.id : nextReadId++,
        user_id: userId,
        chapter_id: cached ? cached.id : existing?.chapter_id ?? null,
        story_name: storyName,
        story_type: storyType,
        chapter,
        website,
        chapter_url: chapterUrl || existing?.chapter_url || null,
        last_page_index: lastPageIndex,
        is_completed: isCompleted,
        read_at: nextIso()
      };
      readHistory.set(key, rec);
      return rec;
    },

    async countReadChapters(filters) {
      return filterHistory(filters).length;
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
      return filterHistory({ userId, storyType, storyName, website, chapter })
        .sort((a, b) => b.read_at.localeCompare(a.read_at) || b.id - a.id)
        .slice(offset, offset + limit);
    },

    async listResumeReadChapters({ userId, storyType = null, limit = 20 }) {
      const rows = filterHistory({ userId, storyType }).sort(
        (a, b) => b.read_at.localeCompare(a.read_at) || b.id - a.id
      );
      const counts = new Map();
      const latest = new Map();
      for (const r of rows) {
        const k = `${r.story_name}|${r.website}|${r.story_type}`;
        counts.set(k, (counts.get(k) || 0) + 1);
        if (!latest.has(k)) latest.set(k, r);
      }
      return Array.from(latest.entries())
        .slice(0, limit)
        .map(([k, r]) => ({ ...r, chapters_read_count: counts.get(k) }));
    },

    async deleteReadChapter(id, userId) {
      for (const [k, v] of readHistory.entries()) {
        if (v.id === id && v.user_id === userId) {
          readHistory.delete(k);
          return true;
        }
      }
      return false;
    }
  };
}
