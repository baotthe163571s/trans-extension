/**
 * NovelLens AI — Role-Based Access Control (RBAC), Super Admin Protection,
 * and 3-Layer Tool Feature Flag Resolver (zero external dependencies).
 */

export const ROLE_PRIORITY = Object.freeze({
  super_admin: 100,
  admin: 80,
  moderator: 50,
  vip: 20,
  user: 10
});

export const DEFAULT_ROLES = Object.freeze([
  {
    code: 'super_admin',
    name: 'Super Admin (Toàn quyền tối cao)',
    description: 'Toàn quyền cao nhất, bảo vệ chống khóa/hạ quyền, quản trị Admin, máy chủ và mọi chức năng.',
    priority: 100,
    is_system: 1
  },
  {
    code: 'admin',
    name: 'Quản trị viên (Admin)',
    description: 'Quản lý cấu hình máy chủ, tài khoản thành viên, bật/tắt chức năng và nhật ký bảo mật.',
    priority: 80,
    is_system: 1
  },
  {
    code: 'moderator',
    name: 'Điều hành viên Kho truyện',
    description: 'Duyệt, chỉnh sửa và dọn dẹp chapter trong Kho Chapter DB.',
    priority: 50,
    is_system: 1
  },
  {
    code: 'vip',
    name: 'Thành viên VIP',
    description: 'Mở khóa hạn mức nâng cao và đầy đủ tính năng đồng bộ.',
    priority: 20,
    is_system: 1
  },
  {
    code: 'user',
    name: 'Thành viên tiêu chuẩn',
    description: 'Đồng bộ Cloud DB theo hạn mức tiêu chuẩn, lịch sử đọc và đọc tiếp 1 chạm.',
    priority: 10,
    is_system: 1
  }
]);

export const DEFAULT_PERMISSIONS = Object.freeze([
  { code: '*', module: 'system', description: 'Toàn quyền hệ thống (Wildcard)' },
  { code: 'server.config.manage', module: 'server', description: 'Xem và thay đổi cấu hình máy chủ Cloud / Local' },
  { code: 'chapters.read', module: 'chapters', description: 'Tra cứu và đọc chapter từ DB' },
  { code: 'chapters.write', module: 'chapters', description: 'Lưu bản dịch chapter mới lên DB' },
  { code: 'chapters.edit_any', module: 'chapters', description: 'Chỉnh sửa nội dung chapter trong Kho DB' },
  { code: 'chapters.delete_any', module: 'chapters', description: 'Xóa chapter khỏi Kho DB' },
  { code: 'history.read_own', module: 'history', description: 'Xem lịch sử đọc cá nhân' },
  { code: 'history.write_own', module: 'history', description: 'Lưu và xóa lịch sử đọc cá nhân' },
  { code: 'admin.dashboard.view', module: 'admin', description: 'Xem tổng quan quản trị hệ thống' },
  { code: 'admin.users.manage', module: 'admin', description: 'Quản lý tài khoản, khóa/mở khóa và gói lưu trữ' },
  { code: 'admin.roles.manage', module: 'admin', description: 'Quản lý vai trò và ma trận phân quyền' },
  { code: 'admin.features.manage', module: 'admin', description: 'Bật/tắt chức năng công cụ theo toàn cục, vai trò hoặc từng user' },
  { code: 'admin.audit.view', module: 'admin', description: 'Xem nhật ký kiểm toán bảo mật' }
]);

export const DEFAULT_ROLE_PERMISSIONS = Object.freeze({
  super_admin: ['*'],
  admin: [
    'server.config.manage',
    'chapters.read',
    'chapters.write',
    'chapters.edit_any',
    'chapters.delete_any',
    'history.read_own',
    'history.write_own',
    'admin.dashboard.view',
    'admin.users.manage',
    'admin.features.manage',
    'admin.audit.view'
  ],
  moderator: [
    'chapters.read',
    'chapters.write',
    'chapters.edit_any',
    'chapters.delete_any',
    'history.read_own',
    'history.write_own',
    'admin.dashboard.view'
  ],
  vip: [
    'chapters.read',
    'chapters.write',
    'history.read_own',
    'history.write_own'
  ],
  user: [
    'chapters.read',
    'chapters.write',
    'history.read_own',
    'history.write_own'
  ]
});

export const DEFAULT_STORAGE_PLANS = Object.freeze([
  {
    code: 'standard',
    name: 'Tiêu chuẩn (Mặc định)',
    max_stories: 5,
    max_chapters: 150,
    retention_days: 10,
    allow_pin_chapter: 0
  },
  {
    code: 'pro',
    name: 'Nâng cấp Pro',
    max_stories: 30,
    max_chapters: 1500,
    retention_days: 90,
    allow_pin_chapter: 1
  },
  {
    code: 'unlimited',
    name: 'Không giới hạn (VIP / Admin)',
    max_stories: 0,
    max_chapters: 0,
    retention_days: 0,
    allow_pin_chapter: 1
  }
]);

/**
 * Resolves effective per-user storage plan, enforcing expiry fallback to 'standard'
 * and Admin / Super Admin unlimited bypass when enabled.
 */
export function resolveEffectiveStoragePlan({
  user = null,
  plans = DEFAULT_STORAGE_PLANS,
  dbMaxStories = 5,
  dbMaxChapters = 150,
  dbRetentionDays = 10,
  dbQuotaAdminBypass = true,
  now = Date.now()
} = {}) {
  const planMap = new Map();
  for (const p of plans || DEFAULT_STORAGE_PLANS) {
    planMap.set(String(p.code).toLowerCase(), p);
  }
  const standardFallback = planMap.get('standard') || {
    code: 'standard',
    name: 'Tiêu chuẩn (Mặc định)',
    max_stories: dbMaxStories,
    max_chapters: dbMaxChapters,
    retention_days: dbRetentionDays,
    allow_pin_chapter: 0
  };

  if (user && dbQuotaAdminBypass && isAdminRole(user.role)) {
    const unl = planMap.get('unlimited') || {
      code: 'unlimited',
      name: 'Không giới hạn (VIP / Admin)',
      max_stories: 0,
      max_chapters: 0,
      retention_days: 0,
      allow_pin_chapter: 1
    };
    return {
      code: 'unlimited',
      name: unl.name,
      maxStories: 0,
      maxChapters: 0,
      retentionDays: 0,
      allowPinChapter: true,
      adminBypass: true,
      expiresAt: null
    };
  }

  let effectiveCode = String(user?.plan_code || 'standard').trim().toLowerCase() || 'standard';
  let expiresAt = user?.plan_expires_at || null;
  if (effectiveCode !== 'standard' && expiresAt) {
    const expMs = Date.parse(expiresAt);
    if (Number.isFinite(expMs) && expMs <= now) {
      effectiveCode = 'standard';
      expiresAt = null;
    }
  }

  const chosen = planMap.get(effectiveCode) || standardFallback;
  const maxStories =
    effectiveCode === 'standard' && dbMaxStories !== undefined
      ? Number(chosen.max_stories ?? dbMaxStories)
      : Number(chosen.max_stories ?? 0);
  const maxChapters =
    effectiveCode === 'standard' && dbMaxChapters !== undefined
      ? Number(chosen.max_chapters ?? dbMaxChapters)
      : Number(chosen.max_chapters ?? 0);
  const retentionDays =
    effectiveCode === 'standard' && dbRetentionDays !== undefined
      ? Number(chosen.retention_days ?? dbRetentionDays)
      : Number(chosen.retention_days ?? 0);

  return {
    code: chosen.code || effectiveCode,
    name: chosen.name || effectiveCode,
    maxStories: Math.max(0, maxStories),
    maxChapters: Math.max(0, maxChapters),
    retentionDays: Math.max(0, retentionDays),
    allowPinChapter: Boolean(Number(chosen.allow_pin_chapter)),
    adminBypass: false,
    expiresAt: expiresAt ? new Date(expiresAt).toISOString() : null
  };
}

export const DEFAULT_FEATURE_FLAGS = Object.freeze([
  { flag_key: 'web_novel_translate', label: 'Dịch truyện chữ (Web Novel)', category: 'translation', description: 'Cho phép dịch Web Novel theo ngữ cảnh', default_enabled: 1 },
  { flag_key: 'manga_translate', label: 'Dịch truyện tranh (Manga/Webtoon)', category: 'translation', description: 'Cho phép dịch thoại trên ảnh truyện tranh', default_enabled: 1 },
  { flag_key: 'manga_pdf_export', label: 'Xuất PDF truyện tranh', category: 'translation', description: 'Xuất chapter truyện tranh đã dịch sang PDF offline', default_enabled: 1 },
  { flag_key: 'db_chapter_sync', label: 'Đồng bộ & đắp từ Cloud DB', category: 'db', description: 'Tự động lưu và tải bản dịch từ DB', default_enabled: 1 },
  { flag_key: 'db_chapter_library_read', label: 'Đọc Kho Chapter DB', category: 'db', description: 'Xem và đọc offline trong Kho Chapter DB', default_enabled: 1 },
  { flag_key: 'db_chapter_library_edit', label: 'Sửa bản dịch trong Kho DB', category: 'db', description: 'Chỉnh sửa nội dung chapter đã lưu trong DB', default_enabled: 1 },
  { flag_key: 'db_chapter_library_delete', label: 'Xóa chapter trong Kho DB', category: 'db', description: 'Xóa chapter khỏi Kho Chapter DB', default_enabled: 1 },
  { flag_key: 'reading_history_sync', label: 'Lịch sử đọc & Đọc tiếp', category: 'history', description: 'Tự động ghi nhớ chapter và vị trí đang đọc', default_enabled: 1 },
  { flag_key: 'inpage_quick_resume', label: 'Nút nhảy nhanh vị trí đọc', category: 'history', description: 'Hiển thị nút quay lại vị trí đọc dở trên trang truyện', default_enabled: 1 },
  { flag_key: 'gemini_api_mode', label: 'Chế độ Gemini API Key', category: 'ai', description: 'Cho phép dịch và tra cứu bằng Gemini API Key', default_enabled: 1 }
]);

export function isSuperAdminRole(role) {
  return String(role || '').trim().toLowerCase() === 'super_admin';
}

export function isAdminRole(role) {
  const r = String(role || '').trim().toLowerCase();
  return r === 'super_admin' || r === 'admin';
}

export function getRolePriority(role) {
  const r = String(role || '').trim().toLowerCase();
  return ROLE_PRIORITY[r] ?? 0;
}

export function hasPermission(permissions = [], requiredCode = '') {
  if (!requiredCode) return true;
  if (!Array.isArray(permissions)) return false;
  return permissions.includes('*') || permissions.includes(requiredCode);
}

/**
 * Enforces strict role hierarchy so lower admins can NEVER modify or impersonate Super Admin.
 */
export function canActorManageTargetUser({ actorRole, targetCurrentRole, targetNextRole = null }) {
  const actor = String(actorRole || '').toLowerCase();
  const current = String(targetCurrentRole || 'user').toLowerCase();
  const next = targetNextRole ? String(targetNextRole).toLowerCase() : null;

  if (actor === 'super_admin') {
    return true;
  }
  if (actor === 'admin') {
    // Regular admin cannot touch super_admin or fellow admins, and cannot promote anyone to admin/super_admin
    if (current === 'super_admin' || current === 'admin') return false;
    if (next && (next === 'super_admin' || next === 'admin')) return false;
    return true;
  }
  return false;
}

/**
 * Deterministic 3-layer Feature Flag resolver:
 * 1. Super Admin / Admin / wildcard '*' -> always enabled (admin_bypass)
 * 2. Non-expired user_feature_overrides -> user_override
 * 3. role_feature_flags -> role_default
 * 4. feature_flags.default_enabled -> global_default
 */
export function resolveEffectiveFeatures({
  role = 'user',
  permissions = [],
  globalFlags = DEFAULT_FEATURE_FLAGS,
  roleFlags = [],
  userOverrides = [],
  now = Date.now()
} = {}) {
  const isBypass = isAdminRole(role) || hasPermission(permissions, '*');
  const roleMap = new Map();
  for (const rf of roleFlags || []) {
    roleMap.set(rf.flag_key, Boolean(Number(rf.enabled)));
  }

  const userMap = new Map();
  for (const uo of userOverrides || []) {
    if (uo.expires_at) {
      const exp = Date.parse(uo.expires_at);
      if (Number.isFinite(exp) && exp <= now) continue;
    }
    userMap.set(uo.flag_key, {
      enabled: Boolean(Number(uo.enabled)),
      reason: uo.reason || null,
      expiresAt: uo.expires_at || null
    });
  }

  const resolved = {};
  for (const gf of globalFlags || []) {
    const key = gf.flag_key;
    if (isBypass) {
      resolved[key] = {
        enabled: true,
        source: 'admin_bypass',
        label: gf.label || key,
        category: gf.category || 'general'
      };
      continue;
    }

    if (userMap.has(key)) {
      const ov = userMap.get(key);
      resolved[key] = {
        enabled: ov.enabled,
        source: 'user_override',
        reason: ov.reason,
        expiresAt: ov.expiresAt,
        label: gf.label || key,
        category: gf.category || 'general'
      };
      continue;
    }

    if (roleMap.has(key)) {
      resolved[key] = {
        enabled: roleMap.get(key),
        source: 'role_default',
        label: gf.label || key,
        category: gf.category || 'general'
      };
      continue;
    }

    resolved[key] = {
      enabled: Boolean(Number(gf.default_enabled)),
      source: 'global_default',
      label: gf.label || key,
      category: gf.category || 'general'
    };
  }

  return resolved;
}

/**
 * Strict allowlist projection for user objects returned over HTTP APIs.
 * Never exposes password_hash, token_hash, or raw brute-force internals.
 */
export function sanitizeUserForApi(user) {
  if (!user) return null;
  return {
    id: Number(user.id),
    username: user.username,
    email: user.email,
    display_name: user.display_name || user.username,
    avatar_url: user.avatar_url || null,
    role: user.role || 'user',
    plan_code: user.plan_code || 'standard',
    plan_expires_at: user.plan_expires_at || null,
    is_active: user.is_active === undefined ? 1 : Number(user.is_active),
    last_login_at: user.last_login_at || null,
    created_at: user.created_at || null
  };
}
