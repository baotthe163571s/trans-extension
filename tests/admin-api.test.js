import test from 'node:test';
import assert from 'node:assert/strict';
import { createAppServer } from '../server/src/app.js';
import { createInMemoryRepo } from './helpers/in-memory-repo.js';

async function startServer(repo, config = {}) {
  const server = createAppServer(repo, {
    serverMode: 'cloud',
    requireAuthForRead: true,
    requireAuthForWrite: true,
    rateLimitAuthMax: 100,
    rateLimitApiMax: 200,
    ...config
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    server,
    baseUrl: `http://127.0.0.1:${port}`
  };
}

async function registerAndLogin(baseUrl, { username, email, password = 'Password123!' }) {
  const regRes = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, email, password, displayName: username })
  });
  const regJson = await regRes.json();
  assert.equal(regRes.status, 201, JSON.stringify(regJson));
  return { user: regJson.user, token: regJson.token };
}

test('Sprint 1 Cloud Auth, /ping 0-SQL, redacted /api/health, and READ auth guard', async () => {
  const repo = createInMemoryRepo();
  let healthCheckCalls = 0;
  const origHealthCheck = repo.healthCheck.bind(repo);
  repo.healthCheck = async () => {
    healthCheckCalls++;
    return origHealthCheck();
  };

  const { server, baseUrl } = await startServer(repo);
  try {
    // 1. GET & HEAD /ping do NOT call repo.healthCheck (0 SQL)
    const pingGet = await fetch(`${baseUrl}/ping`);
    assert.equal(pingGet.status, 200);
    const pingJson = await pingGet.json();
    assert.equal(pingJson.ok, true);
    assert.equal(pingJson.pong, true);
    const pingHead = await fetch(`${baseUrl}/ping`, { method: 'HEAD' });
    assert.equal(pingHead.status, 200);
    assert.equal(healthCheckCalls, 0);

    // 2. Anonymous GET /api/health on Cloud is redacted (no counts/database)
    const anonHealth = await fetch(`${baseUrl}/api/health`);
    assert.equal(anonHealth.status, 200);
    const anonHealthJson = await anonHealth.json();
    assert.equal(anonHealthJson.ok, true);
    assert.equal(anonHealthJson.counts, undefined);
    assert.equal(anonHealthJson.database, undefined);

    // 3. Anonymous read routes return 401 when REQUIRE_AUTH_FOR_READ=true
    for (const url of [
      `${baseUrl}/api/chapters`,
      `${baseUrl}/api/stories`,
      `${baseUrl}/api/chapters/lookup?storyName=Test&chapter=1&website=example.com`,
      `${baseUrl}/api/chapters/1`
    ]) {
      const r = await fetch(url);
      assert.equal(r.status, 401, `Expected 401 for ${url}, got ${r.status}`);
    }

    // 4. Authenticated admin gets full /api/health details and 200 on read routes
    const admin = await registerAndLogin(baseUrl, { username: 'cloudadmin', email: 'cloudadmin@test.local' });
    repo._promoteUserToAdminForTest(admin.user.id, 'super_admin');

    const adminHealth = await fetch(`${baseUrl}/api/health`, {
      headers: { Authorization: `Bearer ${admin.token}` }
    });
    assert.equal(adminHealth.status, 200);
    const adminHealthJson = await adminHealth.json();
    assert.equal(adminHealthJson.database, 'novellens_db');
    assert.ok(adminHealthJson.counts);

    const chaptersRes = await fetch(`${baseUrl}/api/chapters`, {
      headers: { Authorization: `Bearer ${admin.token}` }
    });
    assert.equal(chaptersRes.status, 200);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('Sprint 1 Per-user Quota isolation, ownership PATCH/DELETE, and Pinning retention exemption', async () => {
  const repo = createInMemoryRepo();
  const { server, baseUrl } = await startServer(repo, {
    dbMaxStories: 5,
    dbMaxChapters: 50,
    dbRetentionDays: 10
  });
  try {
    const userA = await registerAndLogin(baseUrl, { username: 'usera', email: 'a@test.local' });
    const userB = await registerAndLogin(baseUrl, { username: 'userb', email: 'b@test.local' });
    const mod = await registerAndLogin(baseUrl, { username: 'moduser', email: 'mod@test.local' });
    repo._promoteUserToAdminForTest(mod.user.id, 'moderator');

    // User A saves 5 stories -> hits 5 story cap
    let userAChapterId = null;
    for (let i = 1; i <= 5; i++) {
      const r = await fetch(`${baseUrl}/api/chapters`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userA.token}` },
        body: JSON.stringify({
          storyName: `Story A ${i}`,
          storyType: 'novel',
          chapter: '1',
          website: 'a.com',
          content: `Content A ${i}`
        })
      });
      assert.equal(r.status, 200);
      const j = await r.json();
      if (i === 1) userAChapterId = j.id;
    }

    const blockedA = await fetch(`${baseUrl}/api/chapters`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userA.token}` },
      body: JSON.stringify({
        storyName: 'Story A 6',
        storyType: 'novel',
        chapter: '1',
        website: 'a.com',
        content: 'Blocked'
      })
    });
    assert.equal(blockedA.status, 403);
    assert.equal((await blockedA.json()).code, 'QUOTA_STORIES_LIMIT');

    // User B is NOT affected by User A's quota
    const okB = await fetch(`${baseUrl}/api/chapters`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userB.token}` },
      body: JSON.stringify({
        storyName: 'Story B 1',
        storyType: 'novel',
        chapter: '1',
        website: 'b.com',
        content: 'Content B 1'
      })
    });
    assert.equal(okB.status, 200);
    const okBJson = await okB.json();

    // Standard user cannot pin chapter -> PLAN_UPGRADE_REQUIRED
    const pinFail = await fetch(`${baseUrl}/api/chapters/${userAChapterId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userA.token}` },
      body: JSON.stringify({ is_pinned: true })
    });
    assert.equal(pinFail.status, 403);
    assert.equal((await pinFail.json()).code, 'PLAN_UPGRADE_REQUIRED');

    // Ownership enforcement: User B cannot PATCH or DELETE User A's chapter
    const patchForbidden = await fetch(`${baseUrl}/api/chapters/${userAChapterId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userB.token}` },
      body: JSON.stringify({ content: 'Hacked' })
    });
    assert.equal(patchForbidden.status, 403);

    const delForbidden = await fetch(`${baseUrl}/api/chapters/${userAChapterId}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${userB.token}` }
    });
    assert.equal(delForbidden.status, 403);

    // Owner CAN edit own chapter
    const patchOwn = await fetch(`${baseUrl}/api/chapters/${userAChapterId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userA.token}` },
      body: JSON.stringify({ content: 'Updated by A' })
    });
    assert.equal(patchOwn.status, 200);

    // Moderator (has chapters.edit_any) CAN edit User B's chapter
    const patchMod = await fetch(`${baseUrl}/api/chapters/${okBJson.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${mod.token}` },
      body: JSON.stringify({ content: 'Moderated' })
    });
    assert.equal(patchMod.status, 200);

    // Pro user can pin chapter and is exempt from pruneExpiredChapters; legacy null owner is pruned
    const legacy = await repo.upsertChapter({
      storyName: 'Legacy Story',
      storyType: 'novel',
      chapter: '1',
      website: 'old.com',
      content: 'Old anonymous chapter',
      ownerUserId: null
    });
    await repo.adminUpdateUser(userB.user.id, { planCode: 'pro' });
    const pinOk = await fetch(`${baseUrl}/api/chapters/${okBJson.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userB.token}` },
      body: JSON.stringify({ is_pinned: true })
    });
    assert.equal(pinOk.status, 200);

    const expiredIso = new Date(Date.now() - 20 * 24 * 60 * 60 * 1000).toISOString();
    await repo._setChapterUpdatedAtForTest(legacy.id, expiredIso);
    await repo._setChapterUpdatedAtForTest(okBJson.id, expiredIso);

    const pruned = await repo.pruneExpiredChapters(10);
    assert.equal(pruned, 1);
    assert.equal(await repo.getChapterById(legacy.id), null);
    assert.ok(await repo.getChapterById(okBJson.id));
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('Sprint 1 Admin Lifecycle APIs: create user, detail, reset password, revoke sessions, plans, KPIs, validation', async () => {
  const repo = createInMemoryRepo();
  const { server, baseUrl } = await startServer(repo);
  try {
    const admin = await registerAndLogin(baseUrl, { username: 'superboss', email: 'boss@test.local' });
    repo._promoteUserToAdminForTest(admin.user.id, 'super_admin');
    const authHeader = { Authorization: `Bearer ${admin.token}`, 'Content-Type': 'application/json' };

    // 1. Validation rejects invalid role / plan / date with 400
    const badCreate = await fetch(`${baseUrl}/api/admin/users`, {
      method: 'POST',
      headers: authHeader,
      body: JSON.stringify({
        username: 'baduser',
        email: 'bad@test.local',
        password: 'Password123!',
        role: 'nonexistent_role'
      })
    });
    assert.equal(badCreate.status, 400);

    // 2. POST /api/admin/users creates user cleanly
    const createdRes = await fetch(`${baseUrl}/api/admin/users`, {
      method: 'POST',
      headers: authHeader,
      body: JSON.stringify({
        username: 'member1',
        email: 'member1@test.local',
        password: 'Password123!',
        displayName: 'Member One',
        role: 'vip',
        plan_code: 'pro'
      })
    });
    assert.equal(createdRes.status, 201);
    const createdJson = await createdRes.json();
    const memberId = createdJson.user.id;
    assert.equal(createdJson.user.role, 'vip');
    assert.equal(createdJson.user.plan_code, 'pro');

    // Member logs in -> 1 active session
    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: 'member1', password: 'Password123!' })
    });
    const loginJson = await loginRes.json();
    assert.equal(loginRes.status, 200);
    const memberToken = loginJson.token;

    // 3. GET /api/admin/users/:id & GET /api/admin/users/:id/features
    const detailRes = await fetch(`${baseUrl}/api/admin/users/${memberId}`, { headers: authHeader });
    assert.equal(detailRes.status, 200);
    const detailJson = await detailRes.json();
    assert.equal(detailJson.active_sessions, 1);
    assert.equal(detailJson.storage.code, 'pro');

    const featuresRes = await fetch(`${baseUrl}/api/admin/users/${memberId}/features`, { headers: authHeader });
    assert.equal(featuresRes.status, 200);
    assert.ok((await featuresRes.json()).features);

    // 4. POST /api/admin/users/:id/revoke-sessions invalidates member's token
    const revokeRes = await fetch(`${baseUrl}/api/admin/users/${memberId}/revoke-sessions`, {
      method: 'POST',
      headers: authHeader
    });
    assert.equal(revokeRes.status, 200);
    assert.equal((await revokeRes.json()).revoked_sessions, 1);

    const meAfterRevoke = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Authorization: `Bearer ${memberToken}` }
    });
    assert.equal(meAfterRevoke.status, 401);

    // 5. POST /api/admin/users/:id/reset-password sets new password
    const resetRes = await fetch(`${baseUrl}/api/admin/users/${memberId}/reset-password`, {
      method: 'POST',
      headers: authHeader,
      body: JSON.stringify({ new_password: 'NewPassword#999' })
    });
    assert.equal(resetRes.status, 200);
    const reloginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: 'member1', password: 'NewPassword#999' })
    });
    assert.equal(reloginRes.status, 200);

    // 6. GET/PUT /api/admin/plans & PUT /api/admin/users/:id/plan
    const plansRes = await fetch(`${baseUrl}/api/admin/plans`, { headers: authHeader });
    assert.equal(plansRes.status, 200);
    assert.ok((await plansRes.json()).plans.length >= 3);

    const putPlanRes = await fetch(`${baseUrl}/api/admin/plans/pro`, {
      method: 'PUT',
      headers: authHeader,
      body: JSON.stringify({ max_stories: 80, max_chapters: 3000, retention_days: 120, allow_pin_chapter: true })
    });
    assert.equal(putPlanRes.status, 200);
    assert.equal((await putPlanRes.json()).plan.max_stories, 80);

    const assignPlanRes = await fetch(`${baseUrl}/api/admin/users/${memberId}/plan`, {
      method: 'PUT',
      headers: authHeader,
      body: JSON.stringify({ plan_code: 'unlimited', plan_expires_at: null })
    });
    assert.equal(assignPlanRes.status, 200);
    assert.equal((await assignPlanRes.json()).user.plan_code, 'unlimited');

    // 7. GET /api/admin/overview includes KPIs
    const overviewRes = await fetch(`${baseUrl}/api/admin/overview`, { headers: authHeader });
    assert.equal(overviewRes.status, 200);
    const overviewJson = await overviewRes.json();
    assert.ok(overviewJson.kpis);
    assert.equal(overviewJson.kpis.totalUsers, 2);

    // 8. Audit logs record before_json on feature toggle & support filtering
    const toggleRes = await fetch(`${baseUrl}/api/admin/features/manga_pdf_export`, {
      method: 'PATCH',
      headers: authHeader,
      body: JSON.stringify({ enabled: false })
    });
    assert.equal(toggleRes.status, 200);
    const logsRes = await fetch(`${baseUrl}/api/admin/audit-logs?action=admin.feature.global_toggle`, {
      headers: authHeader
    });
    assert.equal(logsRes.status, 200);
    const logsJson = await logsRes.json();
    assert.equal(logsJson.logs.length, 1);
    assert.ok(logsJson.logs[0].before_json);
    assert.ok(logsJson.logs[0].after_json);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
