import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ENTITLEMENTS_TTL_MS,
  isEntitlementsStale,
  isFeatureEnabledClient,
  projectSanitizedAuth
} from '../src/shared/storage.js';
import { fetchMyEntitlements } from '../src/shared/db-client.js';
import { createAppServer } from '../server/src/app.js';
import { createInMemoryRepo } from './helpers/in-memory-repo.js';

test('isFeatureEnabledClient enforces Guest invariant, Admin bypass, and Expired override fallback', () => {
  const now = Date.now();

  // 1. Guest mode (!loggedIn) always enabled with 0 server calls
  const guest = projectSanitizedAuth(null, 'https://novellens-bridge-api.onrender.com', now);
  assert.equal(guest.loggedIn, false);
  assert.equal(isFeatureEnabledClient(guest, 'web_novel_translate', now), true);
  assert.equal(isFeatureEnabledClient(guest, 'manga_translate', now), true);

  // 2. Logged-in member respects disabled flag
  const member = projectSanitizedAuth(
    {
      token: 'tok',
      user: { id: 1, username: 'u1', email: 'u1@a.com', role: 'user', plan_code: 'standard' },
      features: {
        manga_translate: { enabled: false, baseEnabled: true },
        web_novel_translate: { enabled: true }
      },
      updatedAt: now
    },
    'https://novellens-bridge-api.onrender.com',
    now
  );
  assert.equal(isFeatureEnabledClient(member, 'manga_translate', now), false);
  assert.equal(isFeatureEnabledClient(member, 'web_novel_translate', now), true);

  // 3. Expired override falls back to baseEnabled
  const memberExpired = projectSanitizedAuth(
    {
      token: 'tok',
      user: { id: 2, username: 'u2', email: 'u2@a.com', role: 'user', plan_code: 'standard' },
      features: {
        manga_pdf_export: {
          enabled: false,
          baseEnabled: true,
          expiresAt: new Date(now - 60000).toISOString()
        }
      },
      updatedAt: now
    },
    'https://novellens-bridge-api.onrender.com',
    now
  );
  assert.equal(isFeatureEnabledClient(memberExpired, 'manga_pdf_export', now), true);

  // 4. Admin bypasses disabled flags
  const admin = projectSanitizedAuth(
    {
      token: 'tok',
      user: { id: 3, username: 'admin', email: 'a@a.com', role: 'admin', plan_code: 'unlimited' },
      features: { manga_translate: { enabled: false } },
      updatedAt: now
    },
    'https://novellens-bridge-api.onrender.com',
    now
  );
  assert.equal(isFeatureEnabledClient(admin, 'manga_translate', now), true);

  // 5. TTL staleness check (5 minutes)
  assert.equal(isEntitlementsStale(member, now + 1000), false);
  assert.equal(isEntitlementsStale(member, now + ENTITLEMENTS_TTL_MS + 1), true);
  assert.equal(isEntitlementsStale(guest, now + ENTITLEMENTS_TTL_MS + 1), false);
});

test('fetchMyEntitlements fetches live permissions, features, and storagePlan from /api/me/entitlements', async () => {
  const repo = createInMemoryRepo();
  const server = createAppServer(repo, { serverMode: 'cloud', requireAuthForRead: true, rateLimitAuthMax: 50 });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const reg = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'entuser',
        email: 'ent@test.local',
        password: 'Password123!'
      })
    });
    const regJson = await reg.json();
    assert.equal(reg.status, 201);

    const entRes = await fetchMyEntitlements(baseUrl, regJson.token);
    assert.equal(entRes.ok, true);
    assert.ok(Array.isArray(entRes.data.permissions));
    assert.ok(entRes.data.features);
    assert.equal(entRes.data.storagePlan.code, 'standard');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
