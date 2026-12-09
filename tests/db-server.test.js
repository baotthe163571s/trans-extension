import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createAppServer } from '../server/src/app.js';
import { buildMysqlConfig, buildServerConfig } from '../server/src/db-config.js';
import { ensureSeedAdmin, prepareSchemaSql } from '../server/src/bootstrap.js';
import { parseSeedAdminArgs } from '../server/seed-admin.js';
import { createInMemoryRepo } from './helpers/in-memory-repo.js';
import {
  checkDbHealth,
  lookupChapterInDb,
  saveChapterToDb
} from '../src/shared/db-client.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

test('database/schema.sql defines required tables, columns, unique keys, foreign keys, and Phase 2 views', () => {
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
  assert.match(sql, /CREATE TABLE IF NOT EXISTS `roles`/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS `permissions`/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS `role_permissions`/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS `feature_flags`/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS `role_feature_flags`/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS `user_feature_overrides`/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS `storage_plans`/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS `admin_audit_logs`/);
  assert.match(sql, /FOREIGN KEY \(`user_id`\) REFERENCES `users` \(`id`\)/);
  assert.match(sql, /FOREIGN KEY \(`chapter_id`\) REFERENCES `story_chapters` \(`id`\)/);
  assert.match(sql, /CREATE OR REPLACE VIEW `v_story_chapters_vi`/);
  assert.match(sql, /CREATE OR REPLACE VIEW `v_user_read_history_vi`/);
  assert.match(sql, /CREATE OR REPLACE VIEW `v_users_rbac_vi`/);
});

test('db-config builds secure local and cloud configs without hardcoded passwords', () => {
  const localDb = buildMysqlConfig({});
  assert.equal(localDb.password, '');
  assert.equal(localDb.allowPublicKeyRetrieval, true);
  assert.equal(localDb.ssl, undefined);

  const cloudDb = buildMysqlConfig({
    MYSQL_HOST: 'db.cloud.example.com',
    MYSQL_PASSWORD: 'strong-secret',
    MYSQL_SSL: 'true'
  });
  assert.equal(cloudDb.password, 'strong-secret');
  assert.equal(cloudDb.allowPublicKeyRetrieval, false);
  assert.deepEqual(cloudDb.ssl, { minVersion: 'TLSv1.2', rejectUnauthorized: true });

  const localSrv = buildServerConfig({});
  assert.equal(localSrv.serverMode, 'local');
  assert.equal(localSrv.host, '127.0.0.1');
  assert.equal(localSrv.requireAuthForWrite, false);
  assert.equal(localSrv.autoInitDb, false);
  assert.equal(localSrv.autoSeedAdmin, false);

  const cloudSrv = buildServerConfig({
    SERVER_MODE: 'cloud',
    CORS_ALLOWED_ORIGINS: 'chrome-extension://*,https://reader.example.com',
    AUTO_INIT_DB: 'true',
    AUTO_SEED_ADMIN: 'true'
  });
  assert.equal(cloudSrv.serverMode, 'cloud');
  assert.equal(cloudSrv.host, '0.0.0.0');
  assert.equal(cloudSrv.requireAuthForWrite, true);
  assert.equal(cloudSrv.autoInitDb, true);
  assert.equal(cloudSrv.autoSeedAdmin, true);
  assert.deepEqual(cloudSrv.corsAllowedOrigins, ['chrome-extension://*', 'https://reader.example.com']);
});

test('seed-admin validates CLI/env inputs and refuses missing or weak passwords', () => {
  assert.throws(() => parseSeedAdminArgs([], {}), /mật khẩu/i);
  assert.throws(() => parseSeedAdminArgs(['--password', '12345'], {}), /mật khẩu/i);

  const parsed = parseSeedAdminArgs(
    ['--username', 'AdminRoot', '--email', 'Admin@NovelLens.Local', '--password', 'StrongPass#123', '--display-name', 'Super Admin'],
    {}
  );
  assert.equal(parsed.username, 'adminroot');
  assert.equal(parsed.email, 'admin@novellens.local');
  assert.equal(parsed.displayName, 'Super Admin');
  assert.equal(parsed.password, 'StrongPass#123');
});

test('Local MySQL Bridge HTTP server + db-client save, deduplicate, overlay lookup, auth, and read history end-to-end', async () => {
  const repo = createInMemoryRepo();
  const server = createAppServer(repo);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const health0 = await checkDbHealth(baseUrl);
    assert.equal(health0.ok, true);
    assert.equal(health0.apiVersion, '2.0');
    assert.equal(health0.serverMode, 'local');
    assert.equal(health0.authRequiredForWrite, false);
    assert.equal(health0.database, 'novellens_db');
    assert.equal(health0.counts.chapters, 0);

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

    const lookupNovel = await lookupChapterInDb(baseUrl, {
      storyName: 'Đấu La Đại Lục 3 Long Vương Full',
      storyType: 'novel',
      chapter: '5',
      website: 'truyenfull.vn'
    });
    assert.equal(lookupNovel.found, true);
    assert.equal(lookupNovel.chapter.content, 'Đường Vũ Lân thức tỉnh Lam Ngân Thảo.');
    assert.equal(lookupNovel.chapter.overlay_data.paragraphs[0].translated, 'Đường Vũ Lân thức tỉnh Lam Ngân Thảo.');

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
    assert.ok(regRes.token); // Phase 2 auto_login issues token immediately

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
    assert.equal(readSaveRes.record.chapter_id, saveManga2.id);

    const historyRes = await fetch(`${baseUrl}/api/read-history?story_type=manga`, {
      headers: { Authorization: `Bearer ${loginRes.token}` }
    }).then((r) => r.json());
    assert.equal(historyRes.ok, true);
    assert.equal(historyRes.total, 1);
    assert.equal(historyRes.count, 1);
    assert.equal(historyRes.history[0].story_name, 'Solo Leveling Arise');
    assert.equal(historyRes.history[0].last_page_index, 18);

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

test('Phase 2 Auth: profile update, password change, logout, and logout-all revoke tokens cleanly', async () => {
  const repo = createInMemoryRepo();
  const server = createAppServer(repo);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const reg = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'member_a',
        email: 'member_a@example.com',
        password: 'oldPassword1',
        display_name: 'Thành viên A'
      })
    }).then((r) => r.json());
    const token1 = reg.token;
    assert.ok(token1);

    // Second device login
    const login2 = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: 'member_a@example.com', password: 'oldPassword1' })
    }).then((r) => r.json());
    const token2 = login2.token;
    assert.ok(token2 && token2 !== token1);

    // Update display_name + password
    const patchWrongPw = await fetch(`${baseUrl}/api/auth/me`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token1}` },
      body: JSON.stringify({ current_password: 'wrong', new_password: 'newPassword2' })
    });
    assert.equal(patchWrongPw.status, 401);

    const patchOk = await fetch(`${baseUrl}/api/auth/me`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token1}` },
      body: JSON.stringify({
        display_name: 'Đại Hiệp A',
        current_password: 'oldPassword1',
        new_password: 'newPassword2'
      })
    }).then((r) => r.json());
    assert.equal(patchOk.ok, true);
    assert.equal(patchOk.user.display_name, 'Đại Hiệp A');
    assert.equal(patchOk.revoked_other_sessions, 1);

    // Changing password automatically revoked token2 (other device security hygiene)
    const me2RevokedByPw = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Authorization: `Bearer ${token2}` }
    });
    assert.equal(me2RevokedByPw.status, 401);

    // Log in on 2 fresh devices with the new password, then verify single logout vs logout-all
    const loginNew1 = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: 'member_a', password: 'newPassword2' })
    }).then((r) => r.json());
    assert.equal(loginNew1.ok, true);

    const loginNew2 = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: 'member_a', password: 'newPassword2' })
    }).then((r) => r.json());
    assert.equal(loginNew2.ok, true);

    // Logout token1 only -> token1 rejected (401), loginNew1 & loginNew2 still valid (200)
    const logout1 = await fetch(`${baseUrl}/api/auth/logout`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token1}` }
    }).then((r) => r.json());
    assert.equal(logout1.logged_out, true);

    const me1 = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Authorization: `Bearer ${token1}` }
    });
    assert.equal(me1.status, 401);

    const me2 = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Authorization: `Bearer ${loginNew1.token}` }
    });
    assert.equal(me2.status, 200);

    // logout-all revokes both loginNew1 and loginNew2
    const logoutAll = await fetch(`${baseUrl}/api/auth/logout-all`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${loginNew2.token}` }
    }).then((r) => r.json());
    assert.equal(logoutAll.ok, true);
    assert.equal(logoutAll.revoked_sessions, 2);

    const me2After = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Authorization: `Bearer ${loginNew1.token}` }
    });
    assert.equal(me2After.status, 401);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('Phase 2 Reading History: grouped /resume, chapter exact filter, and IDOR-protected DELETE', async () => {
  const repo = createInMemoryRepo();
  const server = createAppServer(repo);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const userA = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'user_a', email: 'a@test.io', password: 'password1' })
    }).then((r) => r.json());

    const userB = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'user_b', email: 'b@test.io', password: 'password2' })
    }).then((r) => r.json());

    // User A reads chapters 10 and 11 of same manga + chapter 1 of a novel
    const postH = (token, payload) =>
      fetch(`${baseUrl}/api/read-history`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify(payload)
      }).then((r) => r.json());

    const h1 = await postH(userA.token, {
      story_name: 'Omniscient Reader',
      story_type: 'manga',
      chapter: '10',
      website: 'webtoons.com',
      chapter_url: 'https://webtoons.com/ep10',
      last_page_index: 25,
      is_completed: true
    });
    await postH(userA.token, {
      story_name: 'Omniscient Reader',
      story_type: 'manga',
      chapter: '11',
      website: 'webtoons.com',
      chapter_url: 'https://webtoons.com/ep11',
      last_page_index: 9,
      is_completed: false
    });
    await postH(userA.token, {
      story_name: 'Shadow Slave',
      story_type: 'novel',
      chapter: '100',
      website: 'novelfire.net',
      chapter_url: 'https://novelfire.net/ch100',
      last_page_index: 12,
      is_completed: false
    });

    // Resume endpoint groups Omniscient Reader into 1 latest row (ch 11) with count=2
    const resume = await fetch(`${baseUrl}/api/read-history/resume`, {
      headers: { Authorization: `Bearer ${userA.token}` }
    }).then((r) => r.json());
    assert.equal(resume.ok, true);
    assert.equal(resume.count, 2);
    const orv = resume.items.find((i) => i.story_name === 'Omniscient Reader');
    assert.equal(orv.chapter, '11');
    assert.equal(orv.last_page_index, 9);
    assert.equal(orv.is_completed, 0);
    assert.equal(orv.chapters_read_count, 2);

    // Exact chapter lookup for quick-resume
    const exact = await fetch(
      `${baseUrl}/api/read-history?story_type=manga&story_name=Omniscient+Reader&website=webtoons.com&chapter=11`,
      { headers: { Authorization: `Bearer ${userA.token}` } }
    ).then((r) => r.json());
    assert.equal(exact.total, 1);
    assert.equal(exact.history[0].last_page_index, 9);

    // User B cannot delete User A's history record (IDOR protection)
    const crossDel = await fetch(`${baseUrl}/api/read-history/${h1.record.id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${userB.token}` }
    });
    assert.equal(crossDel.status, 404);

    // User A deletes own record cleanly
    const ownDel = await fetch(`${baseUrl}/api/read-history/${h1.record.id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${userA.token}` }
    }).then((r) => r.json());
    assert.equal(ownDel.ok, true);
    assert.equal(ownDel.deleted, true);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('Phase 2 Saved Chapter Library: paginated list, /api/stories, GET/:id, and PATCH/:id edit round-trip', async () => {
  const repo = createInMemoryRepo();
  const server = createAppServer(repo);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const ch1 = await saveChapterToDb(baseUrl, {
      storyName: 'Lord of Mysteries',
      storyType: 'novel',
      chapter: '1',
      website: 'novelfire.net',
      content: 'Chu Minh Thụy tỉnh dậy.',
      overlayData: {
        version: 1,
        type: 'novel',
        paragraphs: [{ index: 0, hash: 'h1', translated: 'Chu Minh Thụy tỉnh dậy.' }]
      }
    });
    await saveChapterToDb(baseUrl, {
      storyName: 'Lord of Mysteries',
      storyType: 'novel',
      chapter: '2',
      website: 'novelfire.net',
      content: 'Klein nhìn vào gương.'
    });
    await saveChapterToDb(baseUrl, {
      storyName: 'Return of Mount Hua',
      storyType: 'manga',
      chapter: '50',
      website: 'comic.naver.com',
      content: '[Ảnh 1]\n- Kiếm khí Hoa Sơn!'
    });

    // Paginated list with total count (excludes overlay_data)
    const page1 = await fetch(`${baseUrl}/api/chapters?story_type=novel&limit=1&offset=0`).then((r) => r.json());
    assert.equal(page1.ok, true);
    assert.equal(page1.total, 2);
    assert.equal(page1.count, 1);
    assert.equal(page1.chapters[0].overlay_data, undefined);

    // Story summaries
    const stories = await fetch(`${baseUrl}/api/stories`).then((r) => r.json());
    assert.equal(stories.ok, true);
    assert.equal(stories.total, 2);
    const lotm = stories.stories.find((s) => s.story_name === 'Lord of Mysteries');
    assert.equal(lotm.chapter_count, 2);

    // Full detail GET /api/chapters/:id
    const detail = await fetch(`${baseUrl}/api/chapters/${ch1.id}`).then((r) => r.json());
    assert.equal(detail.ok, true);
    assert.equal(detail.chapter.overlay_data.paragraphs[0].hash, 'h1');

    // Edit PATCH /api/chapters/:id preserving unique key & updating overlay_data
    const patched = await fetch(`${baseUrl}/api/chapters/${ch1.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        content: 'Chu Minh Thụy bừng tỉnh trong cơn đau đầu.',
        overlay_data: {
          version: 1,
          type: 'novel',
          paragraphs: [{ index: 0, hash: 'h1', translated: 'Chu Minh Thụy bừng tỉnh trong cơn đau đầu.' }]
        }
      })
    }).then((r) => r.json());
    assert.equal(patched.ok, true);
    assert.equal(patched.updated, true);

    // Lookup immediately reflects edited text
    const lookupAfterEdit = await lookupChapterInDb(baseUrl, {
      storyName: 'Lord of Mysteries',
      storyType: 'novel',
      chapter: '1',
      website: 'novelfire.net'
    });
    assert.equal(lookupAfterEdit.chapter.content, 'Chu Minh Thụy bừng tỉnh trong cơn đau đầu.');
    assert.equal(lookupAfterEdit.chapter.overlay_data.paragraphs[0].hash, 'h1');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('Phase 2 Hybrid Cloud Hardening: REQUIRE_AUTH_FOR_WRITE, CORS allowlist, and Auth IP rate limit', async () => {
  const repo = createInMemoryRepo();
  const server = createAppServer(repo, {
    serverMode: 'cloud',
    requireAuthForWrite: true,
    corsAllowedOrigins: ['chrome-extension://*', 'https://allowed.example.com'],
    rateLimitAuthMax: 2,
    rateLimitAuthWindowMs: 60_000
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 1. Health reports cloud capabilities
    const health = await checkDbHealth(baseUrl);
    assert.equal(health.serverMode, 'cloud');
    assert.equal(health.authRequiredForWrite, true);

    // 2. CORS blocks disallowed origin (403) and allows chrome-extension://* (200)
    const blockedCors = await fetch(`${baseUrl}/api/health`, {
      headers: { Origin: 'https://evil.example.net' }
    });
    assert.equal(blockedCors.status, 403);

    const allowedCors = await fetch(`${baseUrl}/api/health`, {
      headers: { Origin: 'chrome-extension://abcdefghijklmnop' }
    });
    assert.equal(allowedCors.status, 200);
    assert.equal(allowedCors.headers.get('access-control-allow-origin'), 'chrome-extension://abcdefghijklmnop');

    // 3. Anonymous chapter write blocked with 401
    const anonWrite = await fetch(`${baseUrl}/api/chapters`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        story_name: 'Cloud Novel',
        story_type: 'novel',
        chapter: '1',
        website: 'example.com',
        content: 'Blocked'
      })
    });
    assert.equal(anonWrite.status, 401);

    // 4. Register & use Bearer token to write/patch/delete
    const reg = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'clouduser', email: 'c@example.com', password: 'password123' })
    }).then((r) => r.json());
    assert.ok(reg.token);

    const authedSave = await saveChapterToDb(
      baseUrl,
      {
        storyName: 'Cloud Novel',
        storyType: 'novel',
        chapter: '1',
        website: 'example.com',
        content: 'Allowed with Bearer'
      },
      { token: reg.token }
    );
    assert.equal(authedSave.saved, true);

    const anonPatch = await fetch(`${baseUrl}/api/chapters/${authedSave.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: 'Hacked' })
    });
    assert.equal(anonPatch.status, 401);

    const anonDel = await fetch(`${baseUrl}/api/chapters/${authedSave.id}`, { method: 'DELETE' });
    assert.equal(anonDel.status, 401);

    // 5. Rate limit on /api/auth/login (max 2 requests -> 3rd gets 429 + Retry-After)
    const loginAttempt = () =>
      fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: 'clouduser', password: 'wrong' })
      });
    assert.equal((await loginAttempt()).status, 401);
    assert.equal((await loginAttempt()).status, 401);
    const limited = await loginAttempt();
    assert.equal(limited.status, 429);
    assert.ok(Number(limited.headers.get('retry-after')) >= 1);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('DB Storage Quota enforces max 5 stories, max 150 chapters, 10-day auto-clear, and Admin unlimited bypass', async () => {
  const repo = createInMemoryRepo();
  // Use small chapter cap (7) alongside 5-story cap & 10-day retention to test all boundaries fast
  const server = createAppServer(repo, {
    dbMaxStories: 5,
    dbMaxChapters: 7,
    dbRetentionDays: 10,
    dbQuotaAdminBypass: true
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // Save 5 distinct stories (1 chapter each) -> all allowed
    let firstChapterId = null;
    for (let i = 1; i <= 5; i++) {
      const res = await saveChapterToDb(baseUrl, {
        storyName: `Truyen So ${i}`,
        storyType: 'novel',
        chapter: '1',
        website: 'example.com',
        content: `Noi dung truyen ${i}`
      });
      assert.equal(res.saved, true);
      if (i === 1) firstChapterId = res.id;
    }

    // 6th distinct story blocked with QUOTA_STORIES_LIMIT
    const blockedStory = await saveChapterToDb(baseUrl, {
      storyName: 'Truyen So 6',
      storyType: 'novel',
      chapter: '1',
      website: 'example.com',
      content: 'Bi chan vuot 5 truyen'
    });
    assert.equal(blockedStory.saved, false);
    assert.equal(blockedStory.code, 'QUOTA_STORIES_LIMIT');

    // Adding chapters to existing 5 stories works up to maxChapters (7)
    const ch6 = await saveChapterToDb(baseUrl, {
      storyName: 'Truyen So 1',
      storyType: 'novel',
      chapter: '2',
      website: 'example.com',
      content: 'Chap 2 truyen 1'
    });
    assert.equal(ch6.saved, true);
    const ch7 = await saveChapterToDb(baseUrl, {
      storyName: 'Truyen So 1',
      storyType: 'novel',
      chapter: '3',
      website: 'example.com',
      content: 'Chap 3 truyen 1'
    });
    assert.equal(ch7.saved, true);

    // 8th chapter blocked with QUOTA_CHAPTERS_LIMIT
    const blockedChap = await saveChapterToDb(baseUrl, {
      storyName: 'Truyen So 1',
      storyType: 'novel',
      chapter: '4',
      website: 'example.com',
      content: 'Bi chan vuot chapter'
    });
    assert.equal(blockedChap.saved, false);
    assert.equal(blockedChap.code, 'QUOTA_CHAPTERS_LIMIT');

    // Updating an existing chapter is ALWAYS allowed even when at quota
    const updateExisting = await saveChapterToDb(baseUrl, {
      storyName: 'Truyen So 1',
      storyType: 'novel',
      chapter: '3',
      website: 'example.com',
      content: 'Chap 3 cap nhat moi'
    });
    assert.equal(updateExisting.saved, true);

    // Admin account bypasses both story and chapter quotas completely!
    const regAdmin = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'superadmin', email: 'sa@test.local', password: 'password123' })
    }).then((r) => r.json());
    repo._promoteUserToAdminForTest(regAdmin.user.id);

    const adminSave = await saveChapterToDb(
      baseUrl,
      {
        storyName: 'Truyen Admin Thu 6',
        storyType: 'novel',
        chapter: '1',
        website: 'example.com',
        content: 'Admin khong gioi han'
      },
      { token: regAdmin.token }
    );
    assert.equal(adminSave.saved, true);

    // 10-day retention auto-clear removes chapters older than 10 days cleanly
    const oldDate = new Date(Date.now() - 11 * 24 * 60 * 60 * 1000).toISOString();
    repo._setChapterUpdatedAtForTest(firstChapterId, oldDate);
    const pruned = await repo.pruneExpiredChapters(10);
    assert.equal(pruned, 1);

    // Health endpoint exposes accurate quota metadata
    const health = await checkDbHealth(baseUrl);
    assert.equal(health.quota.maxStories, 5);
    assert.equal(health.quota.maxChapters, 7);
    assert.equal(health.quota.retentionDays, 10);
    assert.equal(health.quota.adminBypass, true);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('Cloud bootstrap helpers (prepareSchemaSql, ensureSeedAdmin), Render Blueprint, and HEAD/root health checks work cleanly', async () => {
  // 1. prepareSchemaSql adapts custom database name safely and rejects invalid characters
  const sampleSql = 'CREATE DATABASE IF NOT EXISTS `novellens_db`;\nUSE `novellens_db`;';
  assert.match(prepareSchemaSql(sampleSql, 'test'), /`test`[\s\S]*USE `test`/);
  assert.equal(prepareSchemaSql(sampleSql, 'invalid; DROP TABLE users;'), sampleSql);

  // 2. ensureSeedAdmin skips cleanly when ADMIN_PASSWORD is unset, creates once, and preserves existing admin password
  const users = [];
  const fakePool = {
    async execute(sql, params) {
      if (sql.includes('SELECT id, username')) {
        const found = users.filter((u) => u.username === params[0] || u.email === params[1]);
        return [found];
      }
      if (sql.includes('INSERT INTO users')) {
        const rec = {
          id: users.length + 1,
          username: params[0],
          email: params[1],
          password_hash: params[2],
          display_name: params[3],
          role: params[4] || 'super_admin',
          is_active: 1
        };
        users.push(rec);
        return [{ insertId: rec.id }];
      }
      if (sql.includes('UPDATE users SET role')) {
        const rec = users.find((u) => u.id === params[1]);
        if (rec) {
          rec.role = params[0];
          rec.is_active = 1;
        }
        return [{ affectedRows: 1 }];
      }
      throw new Error(`Unexpected SQL: ${sql}`);
    }
  };

  const skipRes = await ensureSeedAdmin(fakePool, {});
  assert.equal(skipRes.skipped, true);

  const created = await ensureSeedAdmin(fakePool, {
    ADMIN_USERNAME: 'admin',
    ADMIN_EMAIL: 'admin@novellens.local',
    ADMIN_PASSWORD: 'StrongPassword#2026'
  });
  assert.equal(created.action, 'created');
  assert.equal(users.length, 1);
  const originalHash = users[0].password_hash;

  // Running again on restart preserves existing admin & password
  const secondRun = await ensureSeedAdmin(fakePool, {
    ADMIN_USERNAME: 'admin',
    ADMIN_EMAIL: 'admin@novellens.local',
    ADMIN_PASSWORD: 'DifferentPassword#999'
  });
  assert.equal(secondRun.action, 'exists');
  assert.equal(users[0].password_hash, originalHash);

  // 3. render.yaml Blueprint exists and configures secure Cloud + TiDB defaults with no hardcoded passwords
  const renderYamlPath = path.resolve(__dirname, '..', 'render.yaml');
  const renderYaml = fs.readFileSync(renderYamlPath, 'utf8');
  assert.match(renderYaml, /rootDir:\s*server/);
  assert.match(renderYaml, /region:\s*singapore/);
  assert.match(renderYaml, /plan:\s*free/);
  assert.match(renderYaml, /healthCheckPath:\s*\/api\/health/);
  assert.match(renderYaml, /key:\s*MYSQL_SSL[\s\S]*?value:\s*"true"/);
  assert.match(renderYaml, /key:\s*MYSQL_PASSWORD[\s\S]*?sync:\s*false/);
  assert.match(renderYaml, /key:\s*ADMIN_PASSWORD[\s\S]*?sync:\s*false/);

  // 4. GET /, HEAD /, and HEAD /api/health return 200 OK (UptimeRobot & Render probe support)
  const repo = createInMemoryRepo();
  const server = createAppServer(repo, { serverMode: 'cloud', corsAllowedOrigins: ['chrome-extension://*'] });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    const rootGet = await fetch(`${baseUrl}/`);
    assert.equal(rootGet.status, 200);
    const rootJson = await rootGet.json();
    assert.equal(rootJson.ok, true);
    assert.equal(rootJson.health, '/api/health');

    const rootHead = await fetch(`${baseUrl}/`, { method: 'HEAD' });
    assert.equal(rootHead.status, 200);

    const healthHead = await fetch(`${baseUrl}/api/health`, { method: 'HEAD' });
    assert.equal(healthHead.status, 200);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('Security & RBAC: Super Admin shield, account lockout, password session revocation, feature flags, and audit logs', async () => {
  const repo = createInMemoryRepo();
  const server = createAppServer(repo, {
    serverMode: 'cloud',
    requireAuthForWrite: true,
    rateLimitAuthMax: 50
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 1. Register 3 accounts: super_admin, admin, and regular user
    const regSuper = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'rootboss', email: 'root@novellens.local', password: 'SuperSecret#1' })
    });
    assert.equal(regSuper.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(regSuper.headers.get('x-frame-options'), 'DENY');
    assert.equal(regSuper.headers.get('cache-control'), 'no-store');
    const superData = await regSuper.json();
    assert.equal('password_hash' in superData.user, false);
    repo._promoteUserToAdminForTest(superData.user.id, 'super_admin');

    const regAdmin = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'subadmin', email: 'sub@novellens.local', password: 'AdminSecret#1' })
    }).then((r) => r.json());
    repo._promoteUserToAdminForTest(regAdmin.user.id, 'admin');

    const regUser = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'normalreader', email: 'reader@novellens.local', password: 'UserSecret#1' })
    }).then((r) => r.json());

    // 2. Regular user is strictly forbidden from Admin APIs
    const userTryAdmin = await fetch(`${baseUrl}/api/admin/overview`, {
      headers: { Authorization: `Bearer ${regUser.token}` }
    });
    assert.equal(userTryAdmin.status, 403);

    // 3. Regular admin CANNOT modify or deactivate Super Admin (SUPER_ADMIN_PROTECTED)
    const adminAttackSuper = await fetch(`${baseUrl}/api/admin/users/${superData.user.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${regAdmin.token}` },
      body: JSON.stringify({ role: 'user', is_active: 0 })
    });
    assert.equal(adminAttackSuper.status, 403);
    const attackJson = await adminAttackSuper.json();
    assert.equal(attackJson.code, 'SUPER_ADMIN_PROTECTED');

    // 4. Even Super Admin cannot deactivate or demote the LAST active Super Admin
    const selfDemote = await fetch(`${baseUrl}/api/admin/users/${superData.user.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${superData.token}` },
      body: JSON.stringify({ role: 'user' })
    });
    assert.equal(selfDemote.status, 409);
    assert.equal((await selfDemote.json()).code, 'LAST_SUPER_ADMIN_PROTECTED');

    // 5. Admin user listing NEVER leaks password_hash
    const usersListRes = await fetch(`${baseUrl}/api/admin/users`, {
      headers: { Authorization: `Bearer ${superData.token}` }
    }).then((r) => r.json());
    assert.equal(usersListRes.ok, true);
    assert.equal(usersListRes.users.length, 3);
    for (const u of usersListRes.users) {
      assert.equal('password_hash' in u, false);
    }

    // 6. Account lockout after 5 consecutive wrong passwords (423 ACCOUNT_LOCKED)
    for (let i = 0; i < 4; i++) {
      const bad = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: 'normalreader', password: 'WrongPassword!' })
      });
      assert.equal(bad.status, 401);
    }
    const fifthBad = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: 'normalreader', password: 'WrongPassword!' })
    });
    assert.equal(fifthBad.status, 423);
    assert.equal((await fifthBad.json()).code, 'ACCOUNT_LOCKED');

    // Even correct password is rejected while locked
    const lockedGood = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: 'normalreader', password: 'UserSecret#1' })
    });
    assert.equal(lockedGood.status, 423);

    // Super Admin unlocks the account -> login succeeds immediately
    const unlockRes = await fetch(`${baseUrl}/api/admin/users/${regUser.user.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${superData.token}` },
      body: JSON.stringify({ unlock: true })
    });
    assert.equal(unlockRes.status, 200);

    const loginAfterUnlock = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: 'normalreader', password: 'UserSecret#1' })
    }).then((r) => r.json());
    assert.equal(loginAfterUnlock.ok, true);
    const secondUserToken = loginAfterUnlock.token;

    // 7. Changing password revokes all OTHER active sessions while keeping current session valid
    const chgPw = await fetch(`${baseUrl}/api/auth/me`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${secondUserToken}` },
      body: JSON.stringify({ current_password: 'UserSecret#1', new_password: 'NewUserSecret#2' })
    }).then((r) => r.json());
    assert.equal(chgPw.ok, true);
    assert.equal(chgPw.revoked_other_sessions, 1);

    const oldTokenCheck = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Authorization: `Bearer ${regUser.token}` }
    });
    assert.equal(oldTokenCheck.status, 401);

    const currentTokenCheck = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Authorization: `Bearer ${secondUserToken}` }
    });
    assert.equal(currentTokenCheck.status, 200);

    // 8. Tool Feature Flag enforcement (3-layer: global toggle + per-user override + Admin bypass)
    const disableHistory = await fetch(`${baseUrl}/api/admin/features/reading_history_sync`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${superData.token}` },
      body: JSON.stringify({ default_enabled: false })
    });
    assert.equal(disableHistory.status, 200);

    // Regular user gets 403 FEATURE_DISABLED on read history
    const blockedHist = await fetch(`${baseUrl}/api/read-history`, {
      headers: { Authorization: `Bearer ${secondUserToken}` }
    });
    assert.equal(blockedHist.status, 403);
    assert.equal((await blockedHist.json()).code, 'FEATURE_DISABLED');

    // Super Admin still bypasses disabled flag seamlessly
    const superHist = await fetch(`${baseUrl}/api/read-history`, {
      headers: { Authorization: `Bearer ${superData.token}` }
    });
    assert.equal(superHist.status, 200);

    // Per-user override re-enables reading_history_sync specifically for this user
    const overrideEnable = await fetch(`${baseUrl}/api/admin/users/${regUser.user.id}/features/reading_history_sync`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${superData.token}` },
      body: JSON.stringify({ enabled: true, reason: 'Beta tester' })
    });
    assert.equal(overrideEnable.status, 200);

    const restoredHist = await fetch(`${baseUrl}/api/read-history`, {
      headers: { Authorization: `Bearer ${secondUserToken}` }
    });
    assert.equal(restoredHist.status, 200);

    // 9. Audit logs captured all security & admin actions
    const auditRes = await fetch(`${baseUrl}/api/admin/audit-logs`, {
      headers: { Authorization: `Bearer ${superData.token}` }
    }).then((r) => r.json());
    assert.equal(auditRes.ok, true);
    assert.ok(auditRes.logs.some((l) => l.action === 'auth.account_locked'));
    assert.ok(auditRes.logs.some((l) => l.action === 'auth.password_changed'));
    assert.ok(auditRes.logs.some((l) => l.action === 'admin.feature.global_toggle'));
    assert.ok(auditRes.logs.some((l) => l.action === 'admin.user_feature.set'));
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
