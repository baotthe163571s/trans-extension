import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_ROLE_PERMISSIONS,
  DEFAULT_STORAGE_PLANS,
  resolveEffectiveFeatures,
  resolveEffectiveStoragePlan
} from '../server/src/rbac.js';

test('resolveEffectiveStoragePlan resolves standard, pro, unlimited, expiry downgrade, and admin bypass', () => {
  const plans = DEFAULT_STORAGE_PLANS;

  // 1. Standard user uses default/plan caps
  const standard = resolveEffectiveStoragePlan({
    user: { id: 1, role: 'user', plan_code: 'standard', plan_expires_at: null },
    plans,
    dbMaxStories: 5,
    dbMaxChapters: 150,
    dbRetentionDays: 10
  });
  assert.equal(standard.code, 'standard');
  assert.equal(standard.maxStories, 5);
  assert.equal(standard.maxChapters, 150);
  assert.equal(standard.retentionDays, 10);
  assert.equal(standard.allowPinChapter, false);
  assert.equal(standard.adminBypass, false);

  // 2. Active Pro user gets Pro caps and pin permission
  const futureDate = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
  const pro = resolveEffectiveStoragePlan({
    user: { id: 2, role: 'vip', plan_code: 'pro', plan_expires_at: futureDate },
    plans
  });
  assert.equal(pro.code, 'pro');
  assert.equal(pro.maxStories, 30);
  assert.equal(pro.maxChapters, 1500);
  assert.equal(pro.retentionDays, 90);
  assert.equal(pro.allowPinChapter, true);
  assert.equal(pro.adminBypass, false);

  // 3. Expired Pro user downgrades cleanly to Standard
  const pastDate = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const expiredPro = resolveEffectiveStoragePlan({
    user: { id: 3, role: 'vip', plan_code: 'pro', plan_expires_at: pastDate },
    plans
  });
  assert.equal(expiredPro.code, 'standard');
  assert.equal(expiredPro.maxStories, 5);
  assert.equal(expiredPro.allowPinChapter, false);
  assert.equal(expiredPro.expiresAt, null);

  // 4. Unlimited user gets 0 (unlimited) caps
  const unlimited = resolveEffectiveStoragePlan({
    user: { id: 4, role: 'user', plan_code: 'unlimited', plan_expires_at: null },
    plans
  });
  assert.equal(unlimited.code, 'unlimited');
  assert.equal(unlimited.maxStories, 0);
  assert.equal(unlimited.maxChapters, 0);
  assert.equal(unlimited.retentionDays, 0);
  assert.equal(unlimited.allowPinChapter, true);

  // 5. Admin & Super Admin bypass quota regardless of plan_code
  const admin = resolveEffectiveStoragePlan({
    user: { id: 5, role: 'admin', plan_code: 'standard', plan_expires_at: null },
    plans,
    dbQuotaAdminBypass: true
  });
  assert.equal(admin.maxStories, 0);
  assert.equal(admin.maxChapters, 0);
  assert.equal(admin.retentionDays, 0);
  assert.equal(admin.allowPinChapter, true);
  assert.equal(admin.adminBypass, true);
});

test('DEFAULT_ROLE_PERMISSIONS restricts edit_any and delete_any to moderator/admin/super_admin', () => {
  assert.equal(DEFAULT_ROLE_PERMISSIONS.user.includes('chapters.edit_any'), false);
  assert.equal(DEFAULT_ROLE_PERMISSIONS.user.includes('chapters.delete_any'), false);
  assert.equal(DEFAULT_ROLE_PERMISSIONS.vip.includes('chapters.edit_any'), false);
  assert.equal(DEFAULT_ROLE_PERMISSIONS.vip.includes('chapters.delete_any'), false);

  assert.equal(DEFAULT_ROLE_PERMISSIONS.moderator.includes('chapters.edit_any'), true);
  assert.equal(DEFAULT_ROLE_PERMISSIONS.moderator.includes('chapters.delete_any'), true);
  assert.equal(DEFAULT_ROLE_PERMISSIONS.admin.includes('chapters.edit_any'), true);
  assert.equal(DEFAULT_ROLE_PERMISSIONS.super_admin.includes('*'), true);

  const features = resolveEffectiveFeatures({
    role: 'user',
    permissions: DEFAULT_ROLE_PERMISSIONS.user,
    globalFlags: [{ flag_key: 'manga.translate_sfx', default_enabled: 1 }],
    roleFlags: [{ role_code: 'user', flag_key: 'manga.translate_sfx', enabled: 0 }],
    userOverrides: []
  });
  assert.equal(features['manga.translate_sfx'].enabled, false);
});
