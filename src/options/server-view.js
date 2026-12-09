/**
 * NovelLens AI — Options Dashboard: Server Configuration & DB Governance View (#server).
 * Strictly accessible only to authenticated Admin / Super Admin accounts.
 */

import { ACTIONS, DEFAULT_CLOUD_DB_API_URL, DEFAULT_LOCAL_DB_API_URL } from '../shared/constants.js';

const $ = (id) => document.getElementById(id);

function formatRoleLabel(role) {
  const map = {
    super_admin: '👑 Super Admin',
    admin: '🛡️ Admin',
    moderator: '🔧 Moderator',
    vip: '⭐ VIP',
    user: '👤 Thành viên'
  };
  return map[String(role || 'user').toLowerCase()] || role;
}

export function createServerView(ctx) {
  let overviewCache = null;

  function setStatus(id, text, type = '') {
    ctx.setMsg($(id), text, type);
  }

  function isCurrentAdmin() {
    const auth = ctx.getState()?.auth;
    return Boolean(auth?.loggedIn && auth?.isAdmin);
  }

  function render() {
    const state = ctx.getState();
    const auth = state?.auth || {};
    const settings = state?.settings || {};
    const allowed = isCurrentAdmin();

    $('serverAdminGate')?.classList.toggle('hidden', allowed);
    $('serverAdminContent')?.classList.toggle('hidden', !allowed);

    if (!allowed) return;

    const preset = settings.dbPreset === 'local' ? 'local' : 'cloud';
    if ($('optDbPreset')) $('optDbPreset').value = preset;
    if ($('optDbApiUrl')) $('optDbApiUrl').value = settings.dbApiUrl || DEFAULT_CLOUD_DB_API_URL;
    if ($('serverRoleBadge')) {
      $('serverRoleBadge').textContent = `${formatRoleLabel(auth.user?.role)} • @${auth.user?.username || ''}`;
    }

    if (overviewCache) {
      renderOverviewTables(overviewCache);
    }
  }

  function renderOverviewTables(data) {
    const rolesBody = $('adminRolesBody');
    const featuresBody = $('adminFeaturesBody');

    if (rolesBody) {
      rolesBody.textContent = '';
      const roles = Array.isArray(data?.roles) ? data.roles : [];
      for (const r of roles) {
        const tr = document.createElement('tr');

        const tdName = document.createElement('td');
        const strong = document.createElement('strong');
        strong.textContent = formatRoleLabel(r.code);
        const sub = document.createElement('div');
        sub.className = 'muted tiny';
        sub.textContent = r.description || r.name || r.code;
        tdName.append(strong, sub);

        const tdPriority = document.createElement('td');
        tdPriority.textContent = String(r.priority ?? '');

        const tdPerms = document.createElement('td');
        tdPerms.className = 'tiny';
        const perms = Array.isArray(r.permissions) ? r.permissions : [];
        tdPerms.textContent = perms.includes('*') ? 'Toàn quyền (*)' : perms.join(', ') || '—';

        tr.append(tdName, tdPriority, tdPerms);
        rolesBody.appendChild(tr);
      }
    }

    if (featuresBody) {
      featuresBody.textContent = '';
      const flags = Array.isArray(data?.features) ? data.features : [];
      for (const flag of flags) {
        const tr = document.createElement('tr');

        const tdLabel = document.createElement('td');
        const strong = document.createElement('strong');
        strong.textContent = flag.label || flag.flag_key;
        const sub = document.createElement('div');
        sub.className = 'muted tiny';
        sub.textContent = `${flag.flag_key}${flag.description ? ` — ${flag.description}` : ''}`;
        tdLabel.append(strong, sub);

        const tdCat = document.createElement('td');
        tdCat.textContent = flag.category || 'general';

        const tdToggle = document.createElement('td');
        const enabled = Boolean(Number(flag.default_enabled));
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `btn btn-sm ${enabled ? 'btn-primary' : 'btn-ghost'}`;
        btn.textContent = enabled ? '✓ Đang bật' : '✕ Đang tắt';
        btn.addEventListener('click', () => handleToggleFeature(flag.flag_key, !enabled, btn));
        tdToggle.appendChild(btn);

        tr.append(tdLabel, tdCat, tdToggle);
        featuresBody.appendChild(tr);
      }
    }
  }

  async function handleToggleFeature(flagKey, nextEnabled, btn) {
    if (btn) btn.disabled = true;
    setStatus('adminGovernanceMsg', `Đang cập nhật chức năng "${flagKey}" trong DB...`);
    try {
      await ctx.sendBg(ACTIONS.ADMIN_TOGGLE_FEATURE, {
        flagKey,
        defaultEnabled: nextEnabled
      });
      await loadAdminOverview();
      setStatus(
        'adminGovernanceMsg',
        `✓ Đã ${nextEnabled ? 'bật' : 'tắt'} chức năng "${flagKey}" (đã ghi nhật ký kiểm toán bảo mật).`,
        'ok'
      );
    } catch (err) {
      setStatus('adminGovernanceMsg', err.message, 'error');
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  async function loadAdminOverview() {
    if (!isCurrentAdmin()) return;
    setStatus('adminGovernanceMsg', 'Đang tải danh sách quyền & chức năng từ DB...');
    try {
      const data = await ctx.sendBg(ACTIONS.ADMIN_GET_OVERVIEW);
      overviewCache = data;
      renderOverviewTables(data);
      setStatus('adminGovernanceMsg', '');
    } catch (err) {
      setStatus('adminGovernanceMsg', err.message, 'error');
    }
  }

  async function testServerHealth() {
    const dbApiUrl = $('optDbApiUrl')?.value.trim() || DEFAULT_CLOUD_DB_API_URL;
    setStatus('optServerMsg', 'Đang kiểm tra kết nối MySQL Bridge Server...');
    try {
      const info = await ctx.sendBg(ACTIONS.DB_TEST_CONNECTION, { dbApiUrl });
      const c = info?.counts || {};
      const modeLabel = info?.serverMode === 'cloud' ? 'Cloud / VPS' : 'Local MySQL';
      const writeAuth = info?.authRequiredForWrite ? 'Bắt buộc đăng nhập khi ghi' : 'Ghi mở (Local)';
      setStatus(
        'optServerMsg',
        `✓ [${modeLabel} • API v${info?.apiVersion || '2.0'}] Kết nối "${info?.database || 'novellens_db'}" thành công! ` +
          `${c.chapters || 0} chap (${c.manga || 0} tranh, ${c.novel || 0} chữ) • ${c.users || 0} tài khoản • ${c.readHistory || 0} lịch sử đọc • ${writeAuth}.`,
        'ok'
      );
    } catch (err) {
      setStatus('optServerMsg', err.message, 'error');
    }
  }

  function wire() {
    $('btnServerGoAccount')?.addEventListener('click', () => ctx.navigateTo('account'));

    $('optDbPreset')?.addEventListener('change', (e) => {
      const state = ctx.getState();
      if (e.target.value === 'local') {
        $('optDbApiUrl').value = DEFAULT_LOCAL_DB_API_URL;
      } else {
        $('optDbApiUrl').value = state?.settings?.dbCloudUrl || DEFAULT_CLOUD_DB_API_URL;
        $('optDbApiUrl').focus();
      }
    });

    $('btnOptTestServer')?.addEventListener('click', testServerHealth);

    $('btnOptSaveServer')?.addEventListener('click', async () => {
      const preset = $('optDbPreset').value === 'local' ? 'local' : 'cloud';
      const rawUrl = $('optDbApiUrl').value.trim() || DEFAULT_CLOUD_DB_API_URL;
      try {
        const parsed = new URL(rawUrl);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
          throw new Error('URL phải bắt đầu bằng http:// hoặc https://');
        }
      } catch {
        setStatus(
          'optServerMsg',
          'Địa chỉ máy chủ không hợp lệ (VD: https://novellens-bridge-api.onrender.com hoặc http://localhost:3845).',
          'error'
        );
        return;
      }

      try {
        await ctx.sendBg(ACTIONS.SAVE_SETTINGS, {
          dbPreset: preset,
          dbApiUrl: rawUrl,
          ...(preset === 'cloud' ? { dbCloudUrl: rawUrl } : {})
        });
        await ctx.refreshAll();
        setStatus(
          'optServerMsg',
          '✓ Đã lưu cấu hình máy chủ! Phiên đăng nhập luôn được tách riêng theo từng địa chỉ máy chủ.',
          'ok'
        );
      } catch (err) {
        setStatus('optServerMsg', err.message, 'error');
      }
    });

    $('btnRefreshAdminOverview')?.addEventListener('click', loadAdminOverview);
  }

  return {
    wire,
    render,
    async activate() {
      render();
      if (isCurrentAdmin()) {
        await loadAdminOverview();
      }
    }
  };
}
