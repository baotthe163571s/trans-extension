/**
 * Shared faithful in-memory repository double for NovelLens AI HTTP server & db-client tests.
 */

import {
  DEFAULT_FEATURE_FLAGS,
  DEFAULT_ROLE_PERMISSIONS,
  DEFAULT_ROLES,
  DEFAULT_STORAGE_PLANS,
  resolveEffectiveFeatures,
  resolveEffectiveStoragePlan,
  sanitizeUserForApi
} from '../../server/src/rbac.js';

export function createInMemoryRepo() {
  let nextChapterId = 1;
  let nextUserId = 1;
  let nextReadId = 1;
  let nextAuditId = 1;
  let tick = 1796700000000;
  const nextIso = () => new Date((tick += 1000)).toISOString();

  const chapters = new Map();
  const users = new Map();
  const sessions = new Map();
  const readHistory = new Map();
  const featureFlags = new Map(DEFAULT_FEATURE_FLAGS.map((f) => [f.flag_key, { ...f }]));
  const roleFeatureFlags = new Map(); // `${role}|${flagKey}` -> { role_code, flag_key, enabled }
  const userFeatureOverrides = new Map(); // `${userId}|${flagKey}` -> { user_id, flag_key, enabled, reason, expires_at, updated_by }
  const storagePlans = new Map(DEFAULT_STORAGE_PLANS.map((p) => [p.code, { ...p }]));
  const auditLogs = [];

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
    async ping() {
      return { ok: true, database: 'novellens_db' };
    },

    invalidateEntitlementsCache() {},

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

    async getStorageUsage() {
      const all = Array.from(chapters.values());
      return {
        usedStories: new Set(all.map((c) => c.story_name.toLowerCase())).size,
        usedChapters: all.length
      };
    },

    async getStorageUsageForUser(ownerUserId) {
      if (!ownerUserId) return { usedStories: 0, usedChapters: 0 };
      const owned = Array.from(chapters.values()).filter((c) => c.owner_user_id === ownerUserId);
      return {
        usedStories: new Set(owned.map((c) => c.story_name.toLowerCase())).size,
        usedChapters: owned.length
      };
    },

    async hasStoryName(storyName) {
      const needle = String(storyName || '').toLowerCase();
      for (const row of chapters.values()) {
        if (row.story_name.toLowerCase() === needle) return true;
      }
      return false;
    },

    async hasStoryNameForUser(ownerUserId, storyName) {
      if (!ownerUserId) return false;
      const needle = String(storyName || '').toLowerCase();
      for (const row of chapters.values()) {
        if (row.owner_user_id === ownerUserId && row.story_name.toLowerCase() === needle) return true;
      }
      return false;
    },

    async pruneExpiredChapters(retentionDays = 10) {
      const days = Math.floor(Number(retentionDays) || 0);
      if (days <= 0) return 0;
      const cutoffMs = Date.now() - days * 24 * 60 * 60 * 1000;
      const plansList = Array.from(storagePlans.values());
      let removed = 0;
      for (const [k, row] of chapters.entries()) {
        if (Number(row.is_pinned) === 1) continue;
        if (row.owner_user_id != null) {
          const owner = users.get(row.owner_user_id);
          if (owner && (owner.role === 'admin' || owner.role === 'super_admin')) continue;
          const plan = resolveEffectiveStoragePlan({ user: owner, plans: plansList });
          if (plan.retentionDays === 0) continue;
        }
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

    _promoteUserToAdminForTest(userId, role = 'super_admin') {
      const u = users.get(userId);
      if (u) {
        u.role = role;
        if (role === 'super_admin' || role === 'admin') {
          u.plan_code = 'unlimited';
        }
      }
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
      targetLang,
      ownerUserId = null,
      isPinned = false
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
        owner_user_id: existing?.owner_user_id ?? ownerUserId ?? null,
        is_pinned: existing ? Math.max(Number(existing.is_pinned || 0), isPinned ? 1 : 0) : isPinned ? 1 : 0,
        saved_at: now,
        updated_at: now
      };
      chapters.set(key, row);
      return {
        id: row.id,
        story_name: row.story_name,
        story_type: row.story_type,
        chapter: row.chapter,
        website: row.website,
        owner_user_id: row.owner_user_id,
        is_pinned: row.is_pinned
      };
    },

    async updateChapter(id, { content, overlayDataStr, hasOverlayData = false, sourceUrl, hasSourceUrl = false, isPinned }) {
      const row = await this.getChapterById(id);
      if (!row) return null;
      if (content !== undefined) row.content = content;
      if (hasOverlayData) row.overlay_data = overlayDataStr;
      if (hasSourceUrl) row.source_url = sourceUrl;
      if (isPinned !== undefined) row.is_pinned = isPinned ? 1 : 0;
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
        owner_user_id: r.owner_user_id ?? null,
        is_pinned: Number(r.is_pinned || 0),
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
        plan_code: 'standard',
        plan_expires_at: null,
        is_active: 1,
        failed_login_attempts: 0,
        locked_until: null,
        last_login_at: null,
        created_at: nextIso()
      };
      users.set(user.id, user);
      return sanitizeUserForApi(user);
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
      return sanitizeUserForApi(u);
    },

    async updateUserPassword(userId, passwordHash) {
      const u = users.get(userId);
      if (u) {
        u.password_hash = passwordHash;
        u.failed_login_attempts = 0;
        u.locked_until = null;
      }
    },

    async recordFailedLoginAttempt(userId, { maxAttempts = 5, lockMinutes = 15 } = {}) {
      const u = users.get(userId);
      if (!u) return { attempts: 0, lockedUntil: null };
      u.failed_login_attempts = Number(u.failed_login_attempts || 0) + 1;
      if (u.failed_login_attempts >= maxAttempts) {
        u.locked_until = new Date(Date.now() + lockMinutes * 60 * 1000).toISOString();
        return { attempts: u.failed_login_attempts, lockedUntil: u.locked_until };
      }
      return { attempts: u.failed_login_attempts, lockedUntil: null };
    },

    async resetFailedLoginAttempts(userId) {
      const u = users.get(userId);
      if (u) {
        u.failed_login_attempts = 0;
        u.locked_until = null;
      }
    },

    async touchUserLastLogin(userId) {
      const u = users.get(userId);
      if (u) {
        u.last_login_at = nextIso();
        u.failed_login_attempts = 0;
        u.locked_until = null;
      }
    },

    async createSession({ userId, tokenHash, expiresAt }) {
      sessions.set(tokenHash, { userId, expiresAt });
    },

    async findUserBySessionTokenHash(tokenHash) {
      const s = sessions.get(tokenHash);
      if (!s || s.expiresAt.getTime() <= Date.now()) return null;
      const u = users.get(s.userId);
      if (!u || !u.is_active) return null;
      return sanitizeUserForApi(u);
    },

    async deleteSessionByTokenHash(tokenHash) {
      return sessions.delete(tokenHash);
    },

    async deleteOtherSessionsForUser(userId, keepTokenHash) {
      let count = 0;
      for (const [k, s] of sessions.entries()) {
        if (s.userId === userId && k !== keepTokenHash) {
          sessions.delete(k);
          count++;
        }
      }
      return count;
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
    },

    async getPermissionsForRole(roleCode) {
      const code = String(roleCode || 'user').toLowerCase();
      return [...(DEFAULT_ROLE_PERMISSIONS[code] || DEFAULT_ROLE_PERMISSIONS.user)];
    },

    async listFeatureFlags() {
      return Array.from(featureFlags.values()).map((f) => ({ ...f }));
    },

    async listRoleFeatureFlags(roleCode = null) {
      const all = Array.from(roleFeatureFlags.values());
      return roleCode ? all.filter((r) => r.role_code === roleCode) : all;
    },

    async listUserFeatureOverrides(userId) {
      return Array.from(userFeatureOverrides.values()).filter((o) => o.user_id === userId);
    },

    async resolveUserEntitlements(user, serverQuotaConfig = {}) {
      const role = String(user?.role || 'user').toLowerCase();
      const permissions = await this.getPermissionsForRole(role);
      const globalFlags = await this.listFeatureFlags();
      const roleFlags = await this.listRoleFeatureFlags(role);
      const userOverrides = user?.id ? await this.listUserFeatureOverrides(user.id) : [];
      const plans = await this.listStoragePlans();
      const storagePlan = resolveEffectiveStoragePlan({
        user,
        plans,
        dbMaxStories: serverQuotaConfig.dbMaxStories ?? 5,
        dbMaxChapters: serverQuotaConfig.dbMaxChapters ?? 150,
        dbRetentionDays: serverQuotaConfig.dbRetentionDays ?? 10,
        dbQuotaAdminBypass: serverQuotaConfig.dbQuotaAdminBypass !== false
      });
      return {
        role,
        permissions,
        features: resolveEffectiveFeatures({ role, permissions, globalFlags, roleFlags, userOverrides }),
        storagePlan
      };
    },

    async roleExists(roleCode) {
      return DEFAULT_ROLES.some((r) => r.code === String(roleCode || '').toLowerCase());
    },

    async listStoragePlans() {
      return Array.from(storagePlans.values()).map((p) => ({ ...p }));
    },

    async getStoragePlanByCode(planCode) {
      const p = storagePlans.get(String(planCode || '').toLowerCase());
      return p ? { ...p } : null;
    },

    async upsertStoragePlan(planCode, { name, maxStories, maxChapters, retentionDays, allowPinChapter }) {
      const code = String(planCode || '').toLowerCase();
      const existing = storagePlans.get(code) || {
        code,
        name: code,
        max_stories: 5,
        max_chapters: 150,
        retention_days: 10,
        allow_pin_chapter: 0
      };
      const updated = {
        ...existing,
        name: name !== undefined ? name : existing.name,
        max_stories: maxStories !== undefined ? maxStories : existing.max_stories,
        max_chapters: maxChapters !== undefined ? maxChapters : existing.max_chapters,
        retention_days: retentionDays !== undefined ? retentionDays : existing.retention_days,
        allow_pin_chapter: allowPinChapter !== undefined ? (allowPinChapter ? 1 : 0) : existing.allow_pin_chapter
      };
      storagePlans.set(code, updated);
      return { ...updated };
    },

    async listRolesWithPermissions() {
      return DEFAULT_ROLES.map((r) => ({
        ...r,
        permissions: [...(DEFAULT_ROLE_PERMISSIONS[r.code] || [])],
        feature_overrides: Object.fromEntries(
          Array.from(roleFeatureFlags.values())
            .filter((rf) => rf.role_code === r.code)
            .map((rf) => [rf.flag_key, Boolean(rf.enabled)])
        )
      }));
    },

    async updateFeatureFlagDefault(flagKey, enabled) {
      const existing = featureFlags.get(flagKey);
      if (!existing) return false;
      existing.default_enabled = enabled ? 1 : 0;
      return true;
    },

    async setRoleFeatureFlag(roleCode, flagKey, enabled) {
      roleFeatureFlags.set(`${roleCode}|${flagKey}`, {
        role_code: roleCode,
        flag_key: flagKey,
        enabled: enabled ? 1 : 0
      });
      return true;
    },

    async setUserFeatureOverride({ userId, flagKey, enabled, reason = null, expiresAt = null, updatedBy = null }) {
      userFeatureOverrides.set(`${userId}|${flagKey}`, {
        user_id: userId,
        flag_key: flagKey,
        enabled: enabled ? 1 : 0,
        reason,
        expires_at: expiresAt ? new Date(expiresAt).toISOString() : null,
        updated_by: updatedBy
      });
      return true;
    },

    async clearUserFeatureOverride(userId, flagKey) {
      return userFeatureOverrides.delete(`${userId}|${flagKey}`);
    },

    async countActiveSuperAdmins() {
      let total = 0;
      for (const u of users.values()) {
        if (u.role === 'super_admin' && u.is_active) total++;
      }
      return total;
    },

    async listUsersForAdmin({ q = '', role = '', isActive = null, limit = 50, offset = 0 } = {}) {
      const all = Array.from(users.values())
        .filter((u) => {
          if (q && !`${u.username} ${u.email} ${u.display_name}`.toLowerCase().includes(q.toLowerCase())) return false;
          if (role && u.role !== role) return false;
          if (isActive !== null && isActive !== undefined && isActive !== '' && Number(u.is_active) !== (Number(isActive) ? 1 : 0)) {
            return false;
          }
          return true;
        })
        .sort((a, b) => b.id - a.id);
      return {
        total: all.length,
        users: all.slice(offset, offset + limit).map((u) => ({
          ...sanitizeUserForApi(u),
          is_locked: Boolean(u.locked_until && Date.parse(u.locked_until) > Date.now()),
          locked_until: u.locked_until || null
        }))
      };
    },

    async adminCreateUser({
      username,
      email,
      passwordHash,
      displayName,
      role = 'user',
      planCode = 'standard',
      planExpiresAt = null
    }) {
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
        role,
        plan_code: planCode,
        plan_expires_at: planExpiresAt ? new Date(planExpiresAt).toISOString() : null,
        is_active: 1,
        failed_login_attempts: 0,
        locked_until: null,
        last_login_at: null,
        created_at: nextIso()
      };
      users.set(user.id, user);
      return sanitizeUserForApi(user);
    },

    async adminUpdateUser(userId, { role, isActive, planCode, planExpiresAt, hasPlanExpiresAt = false, unlock = false } = {}) {
      const u = users.get(userId);
      if (!u) return null;
      if (role !== undefined) u.role = role;
      if (isActive !== undefined) u.is_active = isActive ? 1 : 0;
      if (planCode !== undefined) u.plan_code = planCode;
      if (hasPlanExpiresAt) u.plan_expires_at = planExpiresAt ? new Date(planExpiresAt).toISOString() : null;
      if (unlock) {
        u.failed_login_attempts = 0;
        u.locked_until = null;
      }
      return sanitizeUserForApi(u);
    },

    async countActiveSessionsForUser(userId) {
      let total = 0;
      const now = Date.now();
      for (const s of sessions.values()) {
        if (s.userId === userId && s.expiresAt.getTime() > now) total++;
      }
      return total;
    },

    async getAdminDashboardKpis() {
      const now = Date.now();
      let activeUsers = 0;
      let lockedUsers = 0;
      for (const u of users.values()) {
        if (u.is_active) activeUsers++;
        if (u.locked_until && Date.parse(u.locked_until) > now) lockedUsers++;
      }
      let activeSessions = 0;
      for (const s of sessions.values()) {
        if (s.expiresAt.getTime() > now) activeSessions++;
      }
      const allChapters = Array.from(chapters.values());
      return {
        totalUsers: users.size,
        activeUsers,
        lockedUsers,
        activeSessions,
        totalChapters: allChapters.length,
        pinnedChapters: allChapters.filter((c) => Number(c.is_pinned) === 1).length,
        storiesCount: new Set(allChapters.map((c) => c.story_name.toLowerCase())).size,
        readHistoryCount: readHistory.size
      };
    },

    async createAuditLog({ actorUserId = null, action, targetType, targetId = null, beforeObj = null, afterObj = null, ipAddress = null }) {
      const actor = actorUserId ? users.get(actorUserId) : null;
      auditLogs.unshift({
        id: nextAuditId++,
        actor_user_id: actorUserId,
        actor_username: actor?.username || null,
        action,
        target_type: targetType,
        target_id: targetId,
        before_json: beforeObj ? JSON.stringify(beforeObj) : null,
        after_json: afterObj ? JSON.stringify(afterObj) : null,
        ip_address: ipAddress,
        created_at: nextIso()
      });
    },

    async listAuditLogs({ action = '', targetType = '', actorId = null, targetId = '', q = '', limit = 50, offset = 0 } = {}) {
      const filtered = auditLogs.filter((l) => {
        if (action && l.action !== action) return false;
        if (targetType && l.target_type !== targetType) return false;
        if (actorId && l.actor_user_id !== actorId) return false;
        if (targetId && l.target_id !== targetId) return false;
        if (q) {
          const hay = `${l.action} ${l.target_type} ${l.target_id || ''} ${l.actor_username || ''} ${l.after_json || ''}`.toLowerCase();
          if (!hay.includes(q.toLowerCase())) return false;
        }
        return true;
      });
      return { total: filtered.length, logs: filtered.slice(offset, offset + limit) };
    }
  };
}
