/**
 * Admin RBAC, User Lifecycle, Storage Plans, 3-Layer Feature Flags & Audit Log Routes
 * for NovelLens AI Hybrid Bridge Server.
 */

import { hashPassword } from './sanitize.js';
import { getClientIp } from './security.js';
import {
  canActorManageTargetUser,
  isSuperAdminRole,
  sanitizeUserForApi
} from './rbac.js';

function parseOptionalDate(rawVal, fieldName = 'expires_at') {
  if (rawVal === undefined) return { provided: false, value: undefined };
  if (rawVal === null || String(rawVal).trim() === '') {
    return { provided: true, value: null };
  }
  const parsedMs = Date.parse(rawVal);
  if (!Number.isFinite(parsedMs)) {
    throw Object.assign(new Error(`Định dạng ngày không hợp lệ cho ${fieldName}.`), { statusCode: 400 });
  }
  return { provided: true, value: new Date(parsedMs) };
}

/**
 * Attempts to handle `/api/admin/*` routes. Returns `true` if the route matched and was handled.
 */
export async function handleAdminRoutes({
  req,
  res,
  pathname,
  urlObj,
  repo,
  config,
  sendJson,
  readJsonBody,
  requireAdminPermission,
  writeAuditSafe
}) {
  if (!pathname.startsWith('/api/admin')) {
    return false;
  }

  const ip = getClientIp(req, { trustProxy: config.trustProxy });

  // -------------------------------------------------------------------------
  // GET /api/admin/overview
  // -------------------------------------------------------------------------
  if (req.method === 'GET' && pathname === '/api/admin/overview') {
    const authCtx = await requireAdminPermission(req, res, 'admin.dashboard.view');
    if (!authCtx) return true;

    const [health, kpis, roles, features, plans, audit] = await Promise.all([
      repo.healthCheck(),
      typeof repo.getAdminDashboardKpis === 'function' ? repo.getAdminDashboardKpis() : null,
      typeof repo.listRolesWithPermissions === 'function' ? repo.listRolesWithPermissions() : [],
      typeof repo.listFeatureFlags === 'function' ? repo.listFeatureFlags() : [],
      typeof repo.listStoragePlans === 'function' ? repo.listStoragePlans() : [],
      typeof repo.listAuditLogs === 'function' ? repo.listAuditLogs({ limit: 10, offset: 0 }) : { total: 0, logs: [] }
    ]);

    sendJson(res, 200, {
      ok: true,
      actor: {
        id: authCtx.user.id,
        username: authCtx.user.username,
        role: authCtx.user.role,
        permissions: authCtx.entitlements.permissions
      },
      kpis: kpis || {
        totalUsers: health?.counts?.users || 0,
        activeUsers: health?.counts?.users || 0,
        lockedUsers: 0,
        activeSessions: 0,
        disabledGlobalFlags: features.filter((f) => !Number(f.default_enabled)).length
      },
      health,
      roles,
      features,
      plans,
      recent_audit_logs: audit.logs
    });
    return true;
  }

  // -------------------------------------------------------------------------
  // GET /api/admin/roles
  // -------------------------------------------------------------------------
  if (req.method === 'GET' && pathname === '/api/admin/roles') {
    const authCtx = await requireAdminPermission(req, res, 'admin.dashboard.view');
    if (!authCtx) return true;
    const roles = typeof repo.listRolesWithPermissions === 'function' ? await repo.listRolesWithPermissions() : [];
    sendJson(res, 200, { ok: true, roles });
    return true;
  }

  // -------------------------------------------------------------------------
  // GET /api/admin/features & PATCH /api/admin/features/:flagKey
  // -------------------------------------------------------------------------
  if (req.method === 'GET' && pathname === '/api/admin/features') {
    const authCtx = await requireAdminPermission(req, res, 'admin.features.manage');
    if (!authCtx) return true;
    const [flags, roleFlags] = await Promise.all([
      typeof repo.listFeatureFlags === 'function' ? repo.listFeatureFlags() : [],
      typeof repo.listRoleFeatureFlags === 'function' ? repo.listRoleFeatureFlags() : []
    ]);
    sendJson(res, 200, { ok: true, features: flags, role_overrides: roleFlags });
    return true;
  }

  const featureKeyMatch = pathname.match(/^\/api\/admin\/features\/([a-z0-9_.-]+)$/i);
  if (req.method === 'PATCH' && featureKeyMatch) {
    const authCtx = await requireAdminPermission(req, res, 'admin.features.manage');
    if (!authCtx) return true;
    const flagKey = featureKeyMatch[1];
    const body = await readJsonBody(req);

    const allFlags = typeof repo.listFeatureFlags === 'function' ? await repo.listFeatureFlags() : [];
    const existingFlag = allFlags.find((f) => f.flag_key === flagKey);
    if (!existingFlag) {
      sendJson(res, 404, { ok: false, error: `Không tìm thấy chức năng: ${flagKey}` });
      return true;
    }

    if (body.role_code) {
      const roleCode = String(body.role_code).trim().toLowerCase();
      if (typeof repo.roleExists === 'function' && !(await repo.roleExists(roleCode))) {
        sendJson(res, 404, { ok: false, error: `Không tìm thấy vai trò: ${roleCode}` });
        return true;
      }
      if (body.enabled === undefined) {
        sendJson(res, 400, { ok: false, error: 'Thiếu trường enabled (true/false).' });
        return true;
      }
      const prevRoleFlags = typeof repo.listRoleFeatureFlags === 'function' ? await repo.listRoleFeatureFlags(roleCode) : [];
      const prevEntry = prevRoleFlags.find((rf) => rf.flag_key === flagKey);
      await repo.setRoleFeatureFlag(roleCode, flagKey, Boolean(body.enabled));
      await writeAuditSafe(repo, {
        actorUserId: authCtx.user.id,
        action: 'admin.feature.role_toggle',
        targetType: 'feature_flag',
        targetId: `${roleCode}:${flagKey}`,
        beforeObj: prevEntry ? { enabled: Boolean(Number(prevEntry.enabled)) } : { enabled: null },
        afterObj: { role_code: roleCode, flag_key: flagKey, enabled: Boolean(body.enabled) },
        ipAddress: ip
      });
      sendJson(res, 200, {
        ok: true,
        updated: true,
        role_code: roleCode,
        flag_key: flagKey,
        enabled: Boolean(body.enabled)
      });
      return true;
    }

    if (body.default_enabled === undefined && body.enabled === undefined) {
      sendJson(res, 400, { ok: false, error: 'Thiếu trường default_enabled hoặc enabled.' });
      return true;
    }
    const nextVal = Boolean(body.default_enabled !== undefined ? body.default_enabled : body.enabled);
    await repo.updateFeatureFlagDefault(flagKey, nextVal);
    await writeAuditSafe(repo, {
      actorUserId: authCtx.user.id,
      action: 'admin.feature.global_toggle',
      targetType: 'feature_flag',
      targetId: flagKey,
      beforeObj: { default_enabled: Boolean(Number(existingFlag.default_enabled)) },
      afterObj: { default_enabled: nextVal },
      ipAddress: ip
    });
    sendJson(res, 200, { ok: true, updated: true, flag_key: flagKey, default_enabled: nextVal });
    return true;
  }

  // -------------------------------------------------------------------------
  // Storage Plans: GET /api/admin/plans & PUT /api/admin/plans/:code
  // -------------------------------------------------------------------------
  if (req.method === 'GET' && pathname === '/api/admin/plans') {
    const authCtx = await requireAdminPermission(req, res, 'admin.users.manage');
    if (!authCtx) return true;
    const plans = typeof repo.listStoragePlans === 'function' ? await repo.listStoragePlans() : [];
    sendJson(res, 200, { ok: true, plans });
    return true;
  }

  const planCodeMatch = pathname.match(/^\/api\/admin\/plans\/([a-z0-9_.-]+)$/i);
  if (req.method === 'PUT' && planCodeMatch) {
    const authCtx = await requireAdminPermission(req, res, 'admin.roles.manage');
    if (!authCtx) return true;
    const code = planCodeMatch[1].toLowerCase();
    const existing = typeof repo.getStoragePlanByCode === 'function' ? await repo.getStoragePlanByCode(code) : null;
    if (!existing) {
      sendJson(res, 404, { ok: false, error: `Không tìm thấy gói lưu trữ: ${code}` });
      return true;
    }
    const body = await readJsonBody(req);
    const name = String(body.name || existing.name || code).trim().slice(0, 80);
    const maxStories = Math.max(0, Math.floor(Number(body.max_stories ?? existing.max_stories ?? 0)));
    const maxChapters = Math.max(0, Math.floor(Number(body.max_chapters ?? existing.max_chapters ?? 0)));
    const retentionDays = Math.max(0, Math.floor(Number(body.retention_days ?? existing.retention_days ?? 0)));
    const allowPinChapter =
      body.allow_pin_chapter !== undefined ? Boolean(body.allow_pin_chapter) : Boolean(Number(existing.allow_pin_chapter));

    const updated = await repo.upsertStoragePlan(code, {
      name,
      maxStories,
      maxChapters,
      retentionDays,
      allowPinChapter
    });
    await writeAuditSafe(repo, {
      actorUserId: authCtx.user.id,
      action: 'admin.plan.update',
      targetType: 'storage_plan',
      targetId: code,
      beforeObj: existing,
      afterObj: updated,
      ipAddress: ip
    });
    sendJson(res, 200, { ok: true, plan: updated });
    return true;
  }

  // -------------------------------------------------------------------------
  // Users: GET/POST /api/admin/users
  // -------------------------------------------------------------------------
  if (req.method === 'GET' && pathname === '/api/admin/users') {
    const authCtx = await requireAdminPermission(req, res, 'admin.users.manage');
    if (!authCtx) return true;
    const q = String(urlObj.searchParams.get('q') || '').trim();
    const role = String(urlObj.searchParams.get('role') || '').trim().toLowerCase();
    const isActive = urlObj.searchParams.get('is_active');
    const limit = Math.max(1, Math.min(200, Number(urlObj.searchParams.get('limit') || 50)));
    const offset = Math.max(0, Number(urlObj.searchParams.get('offset') || 0));

    const result = await repo.listUsersForAdmin({ q, role, isActive, limit, offset });
    sendJson(res, 200, { ok: true, total: result.total, count: result.users.length, users: result.users });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/admin/users') {
    const authCtx = await requireAdminPermission(req, res, 'admin.users.manage');
    if (!authCtx) return true;
    const body = await readJsonBody(req);
    const username = String(body.username || '').trim().toLowerCase();
    const email = String(body.email || '').trim().toLowerCase();
    const password = String(body.password || '');
    const displayName = String(body.display_name || body.displayName || '').trim().slice(0, 120);
    const targetRole = String(body.role || 'user').trim().toLowerCase();
    const planCode = String(body.plan_code || 'standard').trim().toLowerCase();
    const expParsed = parseOptionalDate(body.plan_expires_at, 'plan_expires_at');

    if (!/^[a-z0-9_.-]{3,64}$/.test(username)) {
      sendJson(res, 400, { ok: false, error: 'Username phải dài 3–64 ký tự (chữ thường, số, _, ., -).' });
      return true;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      sendJson(res, 400, { ok: false, error: 'Email không hợp lệ.' });
      return true;
    }
    if (password.length < 6 || password.length > 128) {
      sendJson(res, 400, { ok: false, error: 'Mật khẩu phải dài 6–128 ký tự.' });
      return true;
    }
    if (typeof repo.roleExists === 'function' && !(await repo.roleExists(targetRole))) {
      sendJson(res, 400, { ok: false, error: `Vai trò không hợp lệ: ${targetRole}` });
      return true;
    }
    if (typeof repo.getStoragePlanByCode === 'function' && !(await repo.getStoragePlanByCode(planCode))) {
      sendJson(res, 400, { ok: false, error: `Gói lưu trữ không hợp lệ: ${planCode}` });
      return true;
    }
    if (
      !canActorManageTargetUser({
        actorRole: authCtx.user.role,
        targetCurrentRole: 'user',
        targetNextRole: targetRole
      })
    ) {
      sendJson(res, 403, {
        ok: false,
        code: 'SUPER_ADMIN_PROTECTED',
        error: 'Chỉ Super Admin mới có quyền tạo tài khoản Admin hoặc Super Admin.'
      });
      return true;
    }

    const created = await repo.adminCreateUser({
      username,
      email,
      passwordHash: hashPassword(password),
      displayName: displayName || username,
      role: targetRole,
      planCode,
      planExpiresAt: expParsed.provided ? expParsed.value : null
    });

    await writeAuditSafe(repo, {
      actorUserId: authCtx.user.id,
      action: 'admin.user.create',
      targetType: 'user',
      targetId: String(created.id),
      afterObj: { username: created.username, role: created.role, plan_code: created.plan_code },
      ipAddress: ip
    });

    sendJson(res, 201, { ok: true, user: created });
    return true;
  }

  // -------------------------------------------------------------------------
  // User Detail & Lifecycle: GET/PATCH /api/admin/users/:id
  // -------------------------------------------------------------------------
  const adminUserMatch = pathname.match(/^\/api\/admin\/users\/(\d+)$/);
  if (adminUserMatch && req.method === 'GET') {
    const authCtx = await requireAdminPermission(req, res, 'admin.users.manage');
    if (!authCtx) return true;
    const targetId = Number(adminUserMatch[1]);
    const targetUser = await repo.findUserById(targetId);
    if (!targetUser) {
      sendJson(res, 404, { ok: false, error: 'Không tìm thấy tài khoản.' });
      return true;
    }

    const [entitlements, usage, activeSessions, overrides] = await Promise.all([
      repo.resolveUserEntitlements(targetUser, config),
      typeof repo.getStorageUsageForUser === 'function'
        ? repo.getStorageUsageForUser(targetId)
        : { usedStories: 0, usedChapters: 0 },
      typeof repo.countActiveSessionsForUser === 'function' ? repo.countActiveSessionsForUser(targetId) : 0,
      typeof repo.listUserFeatureOverrides === 'function' ? repo.listUserFeatureOverrides(targetId) : []
    ]);

    sendJson(res, 200, {
      ok: true,
      user: {
        ...sanitizeUserForApi(targetUser),
        is_locked: Boolean(targetUser.locked_until && Date.parse(targetUser.locked_until) > Date.now()),
        locked_until: targetUser.locked_until || null
      },
      active_sessions: activeSessions,
      storage: {
        ...entitlements.storagePlan,
        usedStories: usage.usedStories,
        usedChapters: usage.usedChapters
      },
      features: entitlements.features,
      feature_overrides: overrides
    });
    return true;
  }

  if (adminUserMatch && req.method === 'PATCH') {
    const authCtx = await requireAdminPermission(req, res, 'admin.users.manage');
    if (!authCtx) return true;
    const targetId = Number(adminUserMatch[1]);
    const targetUser = await repo.findUserById(targetId);
    if (!targetUser) {
      sendJson(res, 404, { ok: false, error: 'Không tìm thấy tài khoản.' });
      return true;
    }

    const body = await readJsonBody(req);
    const nextRole = body.role !== undefined ? String(body.role).trim().toLowerCase() : undefined;
    const nextActive = body.is_active !== undefined ? (body.is_active ? 1 : 0) : undefined;
    const nextPlan = body.plan_code !== undefined ? String(body.plan_code).trim().toLowerCase() : undefined;
    const expParsed = parseOptionalDate(body.plan_expires_at, 'plan_expires_at');
    const unlock = Boolean(body.unlock);

    if (nextRole !== undefined && typeof repo.roleExists === 'function' && !(await repo.roleExists(nextRole))) {
      sendJson(res, 400, { ok: false, error: `Vai trò không hợp lệ: ${nextRole}` });
      return true;
    }
    if (nextPlan !== undefined && typeof repo.getStoragePlanByCode === 'function' && !(await repo.getStoragePlanByCode(nextPlan))) {
      sendJson(res, 400, { ok: false, error: `Gói lưu trữ không hợp lệ: ${nextPlan}` });
      return true;
    }

    if (
      !canActorManageTargetUser({
        actorRole: authCtx.user.role,
        targetCurrentRole: targetUser.role,
        targetNextRole: nextRole || null
      })
    ) {
      sendJson(res, 403, {
        ok: false,
        code: 'SUPER_ADMIN_PROTECTED',
        error: 'Chỉ Super Admin mới được thay đổi quyền hoặc trạng thái của tài khoản Admin / Super Admin.'
      });
      return true;
    }

    const wouldRemoveSuperAdmin =
      isSuperAdminRole(targetUser.role) &&
      ((nextRole !== undefined && nextRole !== 'super_admin') || nextActive === 0);
    if (wouldRemoveSuperAdmin && typeof repo.countActiveSuperAdmins === 'function') {
      const activeSupers = await repo.countActiveSuperAdmins();
      if (activeSupers <= 1) {
        sendJson(res, 409, {
          ok: false,
          code: 'LAST_SUPER_ADMIN_PROTECTED',
          error: 'Không thể hạ quyền hoặc khóa tài khoản Super Admin hoạt động cuối cùng của hệ thống.'
        });
        return true;
      }
    }

    const updated = await repo.adminUpdateUser(targetId, {
      role: nextRole,
      isActive: nextActive,
      planCode: nextPlan,
      planExpiresAt: expParsed.value,
      hasPlanExpiresAt: expParsed.provided,
      unlock
    });

    let revokedSessions = 0;
    if (nextActive === 0 && typeof repo.deleteAllSessionsForUser === 'function') {
      revokedSessions = await repo.deleteAllSessionsForUser(targetId);
    }

    await writeAuditSafe(repo, {
      actorUserId: authCtx.user.id,
      action: 'admin.user.update',
      targetType: 'user',
      targetId: String(targetId),
      beforeObj: {
        role: targetUser.role,
        is_active: targetUser.is_active,
        plan_code: targetUser.plan_code,
        plan_expires_at: targetUser.plan_expires_at || null
      },
      afterObj: {
        role: updated.role,
        is_active: updated.is_active,
        plan_code: updated.plan_code,
        plan_expires_at: updated.plan_expires_at || null,
        unlock,
        revoked_sessions: revokedSessions
      },
      ipAddress: ip
    });

    sendJson(res, 200, { ok: true, user: updated, revoked_sessions: revokedSessions });
    return true;
  }

  // -------------------------------------------------------------------------
  // PUT /api/admin/users/:id/plan
  // -------------------------------------------------------------------------
  const adminUserPlanMatch = pathname.match(/^\/api\/admin\/users\/(\d+)\/plan$/);
  if (req.method === 'PUT' && adminUserPlanMatch) {
    const authCtx = await requireAdminPermission(req, res, 'admin.users.manage');
    if (!authCtx) return true;
    const targetId = Number(adminUserPlanMatch[1]);
    const targetUser = await repo.findUserById(targetId);
    if (!targetUser) {
      sendJson(res, 404, { ok: false, error: 'Không tìm thấy tài khoản.' });
      return true;
    }
    const body = await readJsonBody(req);
    const planCode = String(body.plan_code || '').trim().toLowerCase();
    if (!planCode || (typeof repo.getStoragePlanByCode === 'function' && !(await repo.getStoragePlanByCode(planCode)))) {
      sendJson(res, 400, { ok: false, error: `Gói lưu trữ không hợp lệ: ${planCode || '(trống)'}` });
      return true;
    }
    const expParsed = parseOptionalDate(body.plan_expires_at ?? body.expires_at, 'plan_expires_at');
    const updated = await repo.adminUpdateUser(targetId, {
      planCode,
      planExpiresAt: expParsed.provided ? expParsed.value : null,
      hasPlanExpiresAt: true
    });
    await writeAuditSafe(repo, {
      actorUserId: authCtx.user.id,
      action: 'admin.user.plan_change',
      targetType: 'user',
      targetId: String(targetId),
      beforeObj: { plan_code: targetUser.plan_code, plan_expires_at: targetUser.plan_expires_at || null },
      afterObj: { plan_code: updated.plan_code, plan_expires_at: updated.plan_expires_at || null },
      ipAddress: ip
    });
    sendJson(res, 200, { ok: true, user: updated });
    return true;
  }

  // -------------------------------------------------------------------------
  // POST /api/admin/users/:id/reset-password & /revoke-sessions
  // -------------------------------------------------------------------------
  const adminResetPwMatch = pathname.match(/^\/api\/admin\/users\/(\d+)\/reset-password$/);
  if (req.method === 'POST' && adminResetPwMatch) {
    const authCtx = await requireAdminPermission(req, res, 'admin.users.manage');
    if (!authCtx) return true;
    const targetId = Number(adminResetPwMatch[1]);
    const targetUser = await repo.findUserById(targetId);
    if (!targetUser) {
      sendJson(res, 404, { ok: false, error: 'Không tìm thấy tài khoản.' });
      return true;
    }
    if (!canActorManageTargetUser({ actorRole: authCtx.user.role, targetCurrentRole: targetUser.role })) {
      sendJson(res, 403, {
        ok: false,
        code: 'SUPER_ADMIN_PROTECTED',
        error: 'Chỉ Super Admin mới được đặt lại mật khẩu cho tài khoản Admin / Super Admin.'
      });
      return true;
    }
    const body = await readJsonBody(req);
    const newPassword = String(body.new_password || body.password || '');
    if (newPassword.length < 6 || newPassword.length > 128) {
      sendJson(res, 400, { ok: false, error: 'Mật khẩu mới phải dài 6–128 ký tự.' });
      return true;
    }
    await repo.updateUserPassword(targetId, hashPassword(newPassword));
    const revokedSessions =
      typeof repo.deleteAllSessionsForUser === 'function' ? await repo.deleteAllSessionsForUser(targetId) : 0;
    await writeAuditSafe(repo, {
      actorUserId: authCtx.user.id,
      action: 'admin.user.reset_password',
      targetType: 'user',
      targetId: String(targetId),
      afterObj: { revoked_sessions: revokedSessions },
      ipAddress: ip
    });
    sendJson(res, 200, { ok: true, reset: true, revoked_sessions: revokedSessions });
    return true;
  }

  const adminRevokeMatch = pathname.match(/^\/api\/admin\/users\/(\d+)\/revoke-sessions$/);
  if (req.method === 'POST' && adminRevokeMatch) {
    const authCtx = await requireAdminPermission(req, res, 'admin.users.manage');
    if (!authCtx) return true;
    const targetId = Number(adminRevokeMatch[1]);
    const targetUser = await repo.findUserById(targetId);
    if (!targetUser) {
      sendJson(res, 404, { ok: false, error: 'Không tìm thấy tài khoản.' });
      return true;
    }
    if (!canActorManageTargetUser({ actorRole: authCtx.user.role, targetCurrentRole: targetUser.role })) {
      sendJson(res, 403, {
        ok: false,
        code: 'SUPER_ADMIN_PROTECTED',
        error: 'Chỉ Super Admin mới được thu hồi phiên của tài khoản Admin / Super Admin.'
      });
      return true;
    }
    const revokedSessions =
      typeof repo.deleteAllSessionsForUser === 'function' ? await repo.deleteAllSessionsForUser(targetId) : 0;
    await writeAuditSafe(repo, {
      actorUserId: authCtx.user.id,
      action: 'admin.user.revoke_sessions',
      targetType: 'user',
      targetId: String(targetId),
      afterObj: { revoked_sessions: revokedSessions },
      ipAddress: ip
    });
    sendJson(res, 200, { ok: true, revoked_sessions: revokedSessions });
    return true;
  }

  // -------------------------------------------------------------------------
  // Per-User Feature Overrides: GET /api/admin/users/:id/features & PUT/DELETE .../:flagKey
  // -------------------------------------------------------------------------
  const adminUserFeaturesListMatch = pathname.match(/^\/api\/admin\/users\/(\d+)\/features$/);
  if (req.method === 'GET' && adminUserFeaturesListMatch) {
    const authCtx = await requireAdminPermission(req, res, 'admin.features.manage');
    if (!authCtx) return true;
    const targetId = Number(adminUserFeaturesListMatch[1]);
    const targetUser = await repo.findUserById(targetId);
    if (!targetUser) {
      sendJson(res, 404, { ok: false, error: 'Không tìm thấy tài khoản.' });
      return true;
    }
    const [entitlements, overrides] = await Promise.all([
      repo.resolveUserEntitlements(targetUser, config),
      typeof repo.listUserFeatureOverrides === 'function' ? repo.listUserFeatureOverrides(targetId) : []
    ]);
    sendJson(res, 200, {
      ok: true,
      user_id: targetId,
      role: targetUser.role,
      features: entitlements.features,
      overrides
    });
    return true;
  }

  const adminUserFeatureMatch = pathname.match(/^\/api\/admin\/users\/(\d+)\/features\/([a-z0-9_.-]+)$/i);
  if ((req.method === 'PUT' || req.method === 'DELETE') && adminUserFeatureMatch) {
    const authCtx = await requireAdminPermission(req, res, 'admin.features.manage');
    if (!authCtx) return true;
    const targetId = Number(adminUserFeatureMatch[1]);
    const flagKey = adminUserFeatureMatch[2];
    const targetUser = await repo.findUserById(targetId);
    if (!targetUser) {
      sendJson(res, 404, { ok: false, error: 'Không tìm thấy tài khoản.' });
      return true;
    }
    const allFlags = typeof repo.listFeatureFlags === 'function' ? await repo.listFeatureFlags() : [];
    if (!allFlags.some((f) => f.flag_key === flagKey)) {
      sendJson(res, 404, { ok: false, error: `Không tìm thấy chức năng: ${flagKey}` });
      return true;
    }
    if (!canActorManageTargetUser({ actorRole: authCtx.user.role, targetCurrentRole: targetUser.role })) {
      sendJson(res, 403, {
        ok: false,
        code: 'SUPER_ADMIN_PROTECTED',
        error: 'Không có quyền ghi đè chức năng của tài khoản quản trị cấp cao hơn hoặc ngang cấp.'
      });
      return true;
    }

    const prevOverrides =
      typeof repo.listUserFeatureOverrides === 'function' ? await repo.listUserFeatureOverrides(targetId) : [];
    const prevEntry = prevOverrides.find((o) => o.flag_key === flagKey) || null;

    if (req.method === 'DELETE') {
      const cleared = await repo.clearUserFeatureOverride(targetId, flagKey);
      await writeAuditSafe(repo, {
        actorUserId: authCtx.user.id,
        action: 'admin.user_feature.clear',
        targetType: 'user_feature',
        targetId: `${targetId}:${flagKey}`,
        beforeObj: prevEntry ? { enabled: Boolean(Number(prevEntry.enabled)), reason: prevEntry.reason } : null,
        ipAddress: ip
      });
      sendJson(res, 200, { ok: true, cleared });
      return true;
    }

    const body = await readJsonBody(req);
    if (body.enabled === undefined) {
      sendJson(res, 400, { ok: false, error: 'Thiếu trường enabled (true/false).' });
      return true;
    }
    const expParsed = parseOptionalDate(body.expires_at, 'expires_at');
    await repo.setUserFeatureOverride({
      userId: targetId,
      flagKey,
      enabled: Boolean(body.enabled),
      reason: typeof body.reason === 'string' ? body.reason.trim().slice(0, 255) : null,
      expiresAt: expParsed.provided ? expParsed.value : null,
      updatedBy: authCtx.user.id
    });
    await writeAuditSafe(repo, {
      actorUserId: authCtx.user.id,
      action: 'admin.user_feature.set',
      targetType: 'user_feature',
      targetId: `${targetId}:${flagKey}`,
      beforeObj: prevEntry ? { enabled: Boolean(Number(prevEntry.enabled)), reason: prevEntry.reason } : null,
      afterObj: {
        enabled: Boolean(body.enabled),
        reason: body.reason || null,
        expires_at: expParsed.value ? expParsed.value.toISOString() : null
      },
      ipAddress: ip
    });
    sendJson(res, 200, {
      ok: true,
      saved: true,
      user_id: targetId,
      flag_key: flagKey,
      enabled: Boolean(body.enabled)
    });
    return true;
  }

  // -------------------------------------------------------------------------
  // Audit Logs: GET /api/admin/audit-logs
  // -------------------------------------------------------------------------
  if (req.method === 'GET' && pathname === '/api/admin/audit-logs') {
    const authCtx = await requireAdminPermission(req, res, 'admin.audit.view');
    if (!authCtx) return true;
    const action = String(urlObj.searchParams.get('action') || '').trim();
    const targetType = String(urlObj.searchParams.get('target_type') || '').trim();
    const actorId = urlObj.searchParams.get('actor_id');
    const targetId = String(urlObj.searchParams.get('target_id') || '').trim();
    const q = String(urlObj.searchParams.get('q') || '').trim();
    const limit = Math.max(1, Math.min(200, Number(urlObj.searchParams.get('limit') || 50)));
    const offset = Math.max(0, Number(urlObj.searchParams.get('offset') || 0));

    const result = await repo.listAuditLogs({ action, targetType, actorId, targetId, q, limit, offset });
    sendJson(res, 200, { ok: true, total: result.total, count: result.logs.length, logs: result.logs });
    return true;
  }

  return false;
}
