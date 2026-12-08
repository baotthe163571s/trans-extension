import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createAppServer } from '../server/src/app.js';
import {
  checkDbHealth,
  lookupChapterInDb,
  saveChapterToDb
} from '../src/shared/db-client.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

/**
 * Faithful in-memory mock of createMysqlRepository for fast zero-daemon HTTP integration tests.
 */
function createInMemoryRepo() {
  let nextChapterId = 1;
  let nextUserId = 1;
  let nextReadId = 1;
  const chapters = new Map(); // compositeKey -> row
  const users = new Map(); // id -> row
  const sessions = new Map(); // tokenHash -> { userId, expiresAt }
  const readHistory = new Map(); // compositeKey -> row

  const chapterKey = (storyName, chapter, website, storyType) =>
    `${storyName.toLowerCase()}|${chapter.toLowerCase()}|${website.toLowerCase()}|${storyType}`;

  return {
    async healthCheck() {
      const all = Array.from(chapters.values());
      return {
        database: 'novellens_db',
        counts: {
          chapters: all.length,
          manga: all.filter((c) => c.story_type === 'manga').length,
          novel: all.filter((c) => c.story_type === 'novel').length,
          users: users.size,
          readHistory: readHistory.size
        }
      };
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
      const now = new Date().toISOString();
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

    async listChapters({ storyType = null, storyName = '', website = '' } = {}) {
      return Array.from(chapters.values()).filter((r) => {
        if (storyType && r.story_type !== storyType) return false;
        if (storyName && !r.story_name.toLowerCase().includes(storyName.toLowerCase())) return false;
        if (website && r.website !== website) return false;
        return true;
      });
    },

    async deleteChapter(id) {
      for (const [k, v] of chapters.entries()) {
        if (v.id === id) {
          chapters.delete(k);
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

    async touchUserLastLogin(userId) {
      const u = users.get(userId);
      if (u) u.last_login_at = new Date().toISOString();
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
        role: u.role
      };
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
        chapter_id: cached ? cached.id : null,
        story_name: storyName,
        story_type: storyType,
        chapter,
        website,
        chapter_url: chapterUrl,
        last_page_index: lastPageIndex,
        is_completed: isCompleted,
        read_at: new Date().toISOString()
      };
      readHistory.set(key, rec);
      return rec;
    },

    async listReadChapters({ userId, storyType = null, storyName = '' }) {
      return Array.from(readHistory.values()).filter((r) => {
        if (r.user_id !== userId) return false;
        if (storyType && r.story_type !== storyType) return false;
        if (storyName && !r.story_name.toLowerCase().includes(storyName.toLowerCase())) return false;
        return true;
      });
    }
  };
}

test('database/schema.sql defines required tables, columns, unique keys, and foreign keys for MySQL Workbench', () => {
  const schemaPath = path.resolve(__dirname, '..', 'database', 'schema.sql');
  const sql = fs.readFileSync(schemaPath, 'utf8');

  assert.match(sql, /CREATE DATABASE IF NOT EXISTS `novellens_db`/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS `story_chapters`/);
  assert.match(sql, /`story_name` VARCHAR\(200\) NOT NULL/);
  assert.match(sql, /`story_type` ENUM\('manga', 'novel'\) NOT NULL/);
  assert.match(sql, /`chapter` VARCHAR\(80\) NOT NULL/);
  assert.match(sql, /`website` VARCHAR\(180\) NOT NULL/);
  assert.match(sql, /`content` LONGTEXT NOT NULL/);
  assert.match(sql, /`saved_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP/);
  assert.match(sql, /UNIQUE KEY `uq_story_chapter_website` \(`story_name`, `chapter`, `website`, `story_type`\)/);

  assert.match(sql, /CREATE TABLE IF NOT EXISTS `users`/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS `user_sessions`/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS `user_read_chapters`/);
  assert.match(sql, /FOREIGN KEY \(`user_id`\) REFERENCES `users` \(`id`\)/);
  assert.match(sql, /FOREIGN KEY \(`chapter_id`\) REFERENCES `story_chapters` \(`id`\)/);
  assert.match(sql, /CREATE OR REPLACE VIEW `v_story_chapters_vi`/);
});

test('Local MySQL Bridge HTTP server + db-client save, deduplicate, overlay lookup, auth, and read history end-to-end', async () => {
  const repo = createInMemoryRepo();
  const server = createAppServer(repo);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 1. Health check via extension db-client
    const health0 = await checkDbHealth(baseUrl);
    assert.equal(health0.ok, true);
    assert.equal(health0.database, 'novellens_db');
    assert.equal(health0.counts.chapters, 0);

    // 2. Save a novel chapter with special characters in story_name & leading zeros in chapter
    const saveNovel = await saveChapterToDb(baseUrl, {
      storyName: 'Đấu La Đại Lục 3: Long Vương! [Full]',
      storyType: 'novel',
      chapter: 'Chương 005',
      website: 'https://www.TruyenFull.vn/dau-la-3/chuong-5/',
      content: 'Đường Vũ Lân thức tỉnh Lam Ngân Thảo.',
      overlayData: {
        version: 1,
        paragraphs: [{ index: 0, hash: 'abc', translated: 'Đường Vũ Lân thức tỉnh Lam Ngân Thảo.' }]
      }
    });
    assert.equal(saveNovel.saved, true);
    assert.equal(saveNovel.story_name, 'Đấu La Đại Lục 3 Long Vương Full');
    assert.equal(saveNovel.chapter, '5');
    assert.equal(saveNovel.website, 'truyenfull.vn');

    // 3. Lookup matching (story_name + chapter + website) -> instant hit for direct overlay
    const lookupNovel = await lookupChapterInDb(baseUrl, {
      storyName: 'Đấu La Đại Lục 3 Long Vương Full',
      storyType: 'novel',
      chapter: '5',
      website: 'truyenfull.vn'
    });
    assert.equal(lookupNovel.found, true);
    assert.equal(lookupNovel.chapter.content, 'Đường Vũ Lân thức tỉnh Lam Ngân Thảo.');
    assert.equal(lookupNovel.chapter.overlay_data.paragraphs[0].translated, 'Đường Vũ Lân thức tỉnh Lam Ngân Thảo.');

    // 4. Save a manga chapter & test upsert on duplicate key (updates content without duplicating row)
    const saveManga1 = await saveChapterToDb(baseUrl, {
      storyName: 'Solo Leveling: Arise!',
      storyType: 'manga',
      chapter: '045',
      website: 'comic.naver.com',
      content: '[Ảnh 1]\n- Bản cũ',
      overlayData: { version: 1, images: [{ index: 0, src: 'https://img/1.jpg', regions: [] }] }
    });
    const saveManga2 = await saveChapterToDb(baseUrl, {
      storyName: 'Solo Leveling Arise',
      storyType: 'manga',
      chapter: '45',
      website: 'comic.naver.com',
      content: '[Ảnh 1]\n- Đứng dậy đi!',
      overlayData: {
        version: 1,
        images: [{ index: 0, src: 'https://img/1.jpg', regions: [{ box_2d: [10, 10, 100, 100], translatedText: 'Đứng dậy đi!' }] }]
      }
    });
    assert.equal(saveManga1.id, saveManga2.id);

    const lookupManga = await lookupChapterInDb(baseUrl, {
      storyName: 'Solo Leveling: Arise!',
      storyType: 'manga',
      chapter: 'Chapter 45',
      website: 'www.comic.naver.com'
    });
    assert.equal(lookupManga.found, true);
    assert.equal(lookupManga.chapter.overlay_data.images[0].regions[0].translatedText, 'Đứng dậy đi!');

    // 5. Auth (register + login) & Manga read history linked to users + story_chapters
    const regRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'reader01',
        email: 'reader01@example.com',
        password: 'secretPassword123',
        display_name: 'Độc giả 01'
      })
    }).then((r) => r.json());
    assert.equal(regRes.ok, true);
    assert.equal(regRes.user.username, 'reader01');

    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'reader01', password: 'secretPassword123' })
    }).then((r) => r.json());
    assert.equal(loginRes.ok, true);
    assert.ok(loginRes.token);

    const readSaveRes = await fetch(`${baseUrl}/api/read-history`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${loginRes.token}`
      },
      body: JSON.stringify({
        story_name: 'Solo Leveling: Arise!',
        story_type: 'manga',
        chapter: '45',
        website: 'comic.naver.com',
        last_page_index: 18,
        is_completed: true
      })
    }).then((r) => r.json());
    assert.equal(readSaveRes.ok, true);
    assert.equal(readSaveRes.record.chapter_id, saveManga2.id); // Auto-linked to cached story_chapters row!

    const historyRes = await fetch(`${baseUrl}/api/read-history?story_type=manga`, {
      headers: { Authorization: `Bearer ${loginRes.token}` }
    }).then((r) => r.json());
    assert.equal(historyRes.ok, true);
    assert.equal(historyRes.count, 1);
    assert.equal(historyRes.history[0].story_name, 'Solo Leveling Arise');
    assert.equal(historyRes.history[0].last_page_index, 18);

    // 6. Health counts reflect all stored entities
    const healthFinal = await checkDbHealth(baseUrl);
    assert.equal(healthFinal.counts.chapters, 2);
    assert.equal(healthFinal.counts.novel, 1);
    assert.equal(healthFinal.counts.manga, 1);
    assert.equal(healthFinal.counts.users, 1);
    assert.equal(healthFinal.counts.readHistory, 1);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
