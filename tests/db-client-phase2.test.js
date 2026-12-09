import test from 'node:test';
import assert from 'node:assert/strict';

import { createAppServer } from '../server/src/app.js';
import { createInMemoryRepo } from './helpers/in-memory-repo.js';
import {
  deleteChapterInDb,
  deleteReadHistoryInDb,
  getAuthMe,
  getChapterByIdInDb,
  isLocalApiUrl,
  listChaptersInDb,
  listReadHistoryInDb,
  listResumeHistoryInDb,
  listStoriesInDb,
  loginAuth,
  logoutAuth,
  registerAuth,
  resolveRequestTimeoutMs,
  saveChapterToDb,
  updateAuthProfile,
  updateChapterInDb,
  upsertReadHistoryInDb
} from '../src/shared/db-client.js';
import {
  isAuthSessionRecordValid,
  normalizeOriginKey,
  projectSanitizedAuth
} from '../src/shared/storage.js';

test('Origin-scoped auth session helpers isolate Local vs Cloud origins and enforce Guest vs Member tier projection', () => {
  assert.equal(normalizeOriginKey('http://localhost:3845/api/health'), 'http://localhost:3845');
  assert.equal(normalizeOriginKey('https://API.NovelLens.Example:8443/v2/'), 'https://api.novellens.example:8443');
  assert.equal(normalizeOriginKey('not-a-url'), 'https://novellens-bridge-api.onrender.com');

  // Guest projection (no record or expired record)
  const guestEmpty = projectSanitizedAuth(null, 'http://localhost:3845');
  assert.equal(guestEmpty.loggedIn, false);
  assert.equal(guestEmpty.tier, 'guest');
  assert.equal(guestEmpty.user, null);
  assert.equal('token' in guestEmpty, false);

  const expiredRec = {
    token: 'secret-token-123',
    expiresAt: '2020-01-01T00:00:00.000Z',
    user: { id: 1, username: 'old' }
  };
  assert.equal(isAuthSessionRecordValid(expiredRec, Date.now()), false);
  assert.equal(projectSanitizedAuth(expiredRec, 'http://localhost:3845').tier, 'guest');

  // Member projection strips Bearer token before sharing with Content/Popup
  const activeRec = {
    token: 'super-secret-bearer',
    expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    user: { id: 7, username: 'reader07', email: 'r7@example.com', display_name: 'Độc giả 07', role: 'user' }
  };
  const member = projectSanitizedAuth(activeRec, 'https://api.novellens.example');
  assert.equal(member.loggedIn, true);
  assert.equal(member.tier, 'member');
  assert.equal(member.isAdmin, false);
  assert.equal(member.isSuperAdmin, false);
  assert.equal(member.user.username, 'reader07');
  assert.equal('token' in member, false);

  const superAdmin = projectSanitizedAuth(
    { ...activeRec, user: { ...activeRec.user, role: 'super_admin' }, permissions: ['*'] },
    'https://api.novellens.example'
  );
  assert.equal(superAdmin.isAdmin, true);
  assert.equal(superAdmin.isSuperAdmin, true);
  assert.equal('token' in superAdmin, false);

  // Adaptive Cloud vs Local timeout detection
  assert.equal(isLocalApiUrl('http://localhost:3845'), true);
  assert.equal(isLocalApiUrl('http://127.0.0.1:3845'), true);
  assert.equal(isLocalApiUrl('https://novellens-bridge-api.onrender.com'), false);
  assert.equal(resolveRequestTimeoutMs('http://localhost:3845', 3000, 15000), 3000);
  assert.equal(resolveRequestTimeoutMs('https://novellens-bridge-api.onrender.com', 3000, 15000), 15000);
  assert.equal(resolveRequestTimeoutMs('https://novellens-bridge-api.onrender.com', 3000, 15000, 7777), 7777);
});

test('db-client Phase 2 wrappers handle auth, 401 unauthorized flags, reading history, and chapter CRUD end-to-end', async () => {
  const repo = createInMemoryRepo();
  const server = createAppServer(repo, { serverMode: 'cloud', requireAuthForWrite: true });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 1. Register -> auto-login token
    const reg = await registerAuth(baseUrl, {
      username: 'client_user',
      email: 'client@example.com',
      password: 'password123',
      displayName: 'Client Reader'
    });
    assert.equal(reg.ok, true);
    const token = reg.data.token;
    assert.ok(token);

    // 2. getAuthMe + updateAuthProfile
    const me = await getAuthMe(baseUrl, token);
    assert.equal(me.ok, true);
    assert.equal(me.data.user.display_name, 'Client Reader');

    const updProfile = await updateAuthProfile(baseUrl, token, { displayName: 'Reader Pro' });
    assert.equal(updProfile.ok, true);
    assert.equal(updProfile.data.user.display_name, 'Reader Pro');

    // 3. Chapter CRUD with Bearer token
    const saved = await saveChapterToDb(
      baseUrl,
      {
        storyName: 'Re:Zero',
        storyType: 'novel',
        chapter: '12',
        website: 'witchculttranslation.com',
        content: 'Subaru thức tỉnh giữa chợ.',
        overlayData: { version: 1, type: 'novel', paragraphs: [{ index: 0, hash: 'rz1', translated: 'Subaru thức tỉnh giữa chợ.' }] }
      },
      { token }
    );
    assert.equal(saved.saved, true);

    const listRes = await listChaptersInDb(baseUrl, { storyType: 'novel', limit: 10 }, { token });
    assert.equal(listRes.ok, true);
    assert.equal(listRes.data.total, 1);

    const storiesRes = await listStoriesInDb(baseUrl, {}, { token });
    assert.equal(storiesRes.ok, true);
    assert.equal(storiesRes.data.stories[0].story_name, 'Re Zero');

    const getRes = await getChapterByIdInDb(baseUrl, saved.id, { token });
    assert.equal(getRes.ok, true);
    assert.equal(getRes.data.chapter.overlay_data.paragraphs[0].hash, 'rz1');

    const patchRes = await updateChapterInDb(
      baseUrl,
      saved.id,
      { content: 'Subaru mở mắt giữa khu chợ đông đúc.' },
      { token }
    );
    assert.equal(patchRes.ok, true);
    assert.equal(patchRes.data.chapter.content, 'Subaru mở mắt giữa khu chợ đông đúc.');

    // 4. Reading history wrappers
    const upH = await upsertReadHistoryInDb(baseUrl, token, {
      storyName: 'Re:Zero',
      storyType: 'novel',
      chapter: '12',
      website: 'witchculttranslation.com',
      chapterUrl: 'https://witchculttranslation.com/ch12',
      lastPageIndex: 5,
      isCompleted: 0
    });
    assert.equal(upH.ok, true);
    assert.equal(upH.data.record.chapter_id, saved.id);

    const resumeRes = await listResumeHistoryInDb(baseUrl, token, { limit: 10 });
    assert.equal(resumeRes.ok, true);
    assert.equal(resumeRes.data.items[0].last_page_index, 5);

    const histList = await listReadHistoryInDb(baseUrl, token, { chapter: '12' });
    assert.equal(histList.ok, true);
    assert.equal(histList.data.total, 1);

    const delH = await deleteReadHistoryInDb(baseUrl, token, upH.data.record.id);
    assert.equal(delH.ok, true);

    const delC = await deleteChapterInDb(baseUrl, saved.id, { token });
    assert.equal(delC.ok, true);

    // 5. Logout revokes token -> subsequent protected calls return unauthorized: true
    const out = await logoutAuth(baseUrl, token);
    assert.equal(out.ok, true);

    const meAfterLogout = await getAuthMe(baseUrl, token);
    assert.equal(meAfterLogout.ok, false);
    assert.equal(meAfterLogout.unauthorized, true);

    // 6. Login back succeeds
    const reLogin = await loginAuth(baseUrl, { identifier: 'client_user', password: 'password123' });
    assert.equal(reLogin.ok, true);
    assert.ok(reLogin.data.token);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
