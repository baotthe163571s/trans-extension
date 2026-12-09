/**
 * NovelLens AI Phase 2 — Options Dashboard: Account & Hybrid Server View (#account).
 * Cleanly separates Guest Tier (browser cache only) from Member Tier (MySQL DB + Reading History).
 */

import { ACTIONS, DEFAULT_CLOUD_DB_API_URL, DEFAULT_LOCAL_DB_API_URL } from '../shared/constants.js';

const $ = (id) => document.getElementById(id);

export function createAccountView(ctx) {
  let activeAuthMode = 'login';

  function setStatus(id, text, type = '') {
    ctx.setMsg($(id), text, type);
  }

  function render() {
    const state = ctx.getState();
    const auth = state?.auth || { loggedIn: false, tier: 'guest', user: null, serverOrigin: DEFAULT_CLOUD_DB_API_URL };
    const settings = state?.settings || {};
    const loggedIn = Boolean(auth.loggedIn);

    // Hybrid Server settings form
    const preset = settings.dbPreset === 'local' ? 'local' : 'cloud';
    if ($('optDbPreset')) $('optDbPreset').value = preset;
    if ($('optDbApiUrl')) $('optDbApiUrl').value = settings.dbApiUrl || DEFAULT_CLOUD_DB_API_URL;
    if ($('optDbSyncEnabled')) $('optDbSyncEnabled').checked = settings.dbSyncEnabled !== false;
    if ($('optAutoTrackHistory')) $('optAutoTrackHistory').checked = settings.autoTrackReadHistory !== false;

    // Guest vs Member cards
    $('accountGuestCard')?.classList.toggle('hidden', loggedIn);
    $('accountMemberCard')?.classList.toggle('hidden', !loggedIn);

    if ($('accountActiveOriginBadge')) {
      $('accountActiveOriginBadge').textContent = `${preset === 'cloud' ? 'Cloud' : 'Local'} • ${auth.serverOrigin || settings.dbApiUrl || DEFAULT_CLOUD_DB_API_URL}`;
    }

    if (loggedIn && auth.user) {
      $('memberDisplayNameHeader').textContent = auth.user.display_name || auth.user.username;
      $('memberUsernameMeta').textContent = `@${auth.user.username} • ${auth.user.email} • Quyền: ${auth.user.role || 'user'}`;
      $('editProfileDisplayName').value = auth.user.display_name || '';
      if ($('memberSessionExpires')) {
        $('memberSessionExpires').textContent = auth.expiresAt
          ? `Phiên đăng nhập có hiệu lực đến: ${new Date(auth.expiresAt).toLocaleString('vi-VN')}`
          : 'Phiên đăng nhập đang hoạt động';
      }
    }
  }

  function setAuthMode(mode) {
    activeAuthMode = mode === 'register' ? 'register' : 'login';
    $('optAuthTabLogin')?.classList.toggle('active', activeAuthMode === 'login');
    $('optAuthTabRegister')?.classList.toggle('active', activeAuthMode === 'register');
    $('optLoginForm')?.classList.toggle('hidden', activeAuthMode !== 'login');
    $('optRegisterForm')?.classList.toggle('hidden', activeAuthMode !== 'register');
    setStatus('accountAuthMsg', '');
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
    $('optAuthTabLogin')?.addEventListener('click', () => setAuthMode('login'));
    $('optAuthTabRegister')?.addEventListener('click', () => setAuthMode('register'));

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
        setStatus('optServerMsg', 'Địa chỉ máy chủ không hợp lệ (VD: http://localhost:3845 hoặc https://api.domain.com).', 'error');
        return;
      }

      try {
        await ctx.sendBg(ACTIONS.SAVE_SETTINGS, {
          dbPreset: preset,
          dbApiUrl: rawUrl,
          ...(preset === 'cloud' ? { dbCloudUrl: rawUrl } : {}),
          dbSyncEnabled: $('optDbSyncEnabled').checked,
          autoTrackReadHistory: $('optAutoTrackHistory').checked
        });
        await ctx.refreshAll();
        setStatus(
          'optServerMsg',
          '✓ Đã lưu cấu hình máy chủ Hybrid! Phiên đăng nhập luôn được tách riêng theo từng địa chỉ máy chủ.',
          'ok'
        );
      } catch (err) {
        setStatus('optServerMsg', err.message, 'error');
      }
    });

    $('optLoginForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const identifier = $('optLoginIdentifier').value.trim();
      const password = $('optLoginPassword').value;
      if (!identifier || !password) {
        setStatus('accountAuthMsg', 'Vui lòng nhập đầy đủ tài khoản và mật khẩu.', 'error');
        return;
      }
      setStatus('accountAuthMsg', 'Đang đăng nhập...');
      try {
        await ctx.sendBg(ACTIONS.AUTH_LOGIN, { identifier, password });
        $('optLoginPassword').value = '';
        await ctx.refreshAll();
        setStatus('accountAuthMsg', '✓ Đăng nhập thành công! Toàn bộ tính năng Phase 2 đã được mở khóa.', 'ok');
      } catch (err) {
        setStatus('accountAuthMsg', err.message, 'error');
      }
    });

    $('optRegisterForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const username = $('optRegUsername').value.trim();
      const email = $('optRegEmail').value.trim();
      const displayName = $('optRegDisplayName').value.trim();
      const password = $('optRegPassword').value;
      if (!username || !email || !password) {
        setStatus('accountAuthMsg', 'Vui lòng điền Username, Email và Mật khẩu.', 'error');
        return;
      }
      setStatus('accountAuthMsg', 'Đang tạo tài khoản...');
      try {
        await ctx.sendBg(ACTIONS.AUTH_REGISTER, { username, email, displayName, password });
        $('optRegPassword').value = '';
        await ctx.refreshAll();
        setStatus('accountAuthMsg', '✓ Đăng ký & đăng nhập thành công!', 'ok');
      } catch (err) {
        setStatus('accountAuthMsg', err.message, 'error');
      }
    });

    $('optProfileForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const displayName = $('editProfileDisplayName').value.trim();
      const currentPassword = $('editProfileCurrentPassword').value;
      const newPassword = $('editProfileNewPassword').value;

      if (!displayName && !newPassword) {
        setStatus('memberProfileMsg', 'Không có thay đổi nào để lưu.', 'error');
        return;
      }

      setStatus('memberProfileMsg', 'Đang cập nhật hồ sơ...');
      try {
        await ctx.sendBg(ACTIONS.AUTH_UPDATE_PROFILE, {
          displayName,
          ...(newPassword ? { currentPassword, newPassword } : {})
        });
        $('editProfileCurrentPassword').value = '';
        $('editProfileNewPassword').value = '';
        await ctx.refreshAll();
        setStatus('memberProfileMsg', '✓ Đã cập nhật thông tin tài khoản thành công!', 'ok');
      } catch (err) {
        setStatus('memberProfileMsg', err.message, 'error');
      }
    });

    $('btnOptLogout')?.addEventListener('click', async () => {
      await ctx.sendBg(ACTIONS.AUTH_LOGOUT, { allDevices: false });
      await ctx.refreshAll();
      setStatus('accountAuthMsg', 'Đã đăng xuất. Tiện ích quay về Chế độ Khách (lưu cache trình duyệt).', 'ok');
    });

    $('btnOptLogoutAll')?.addEventListener('click', async () => {
      if (!confirm('Thu hồi toàn bộ phiên đăng nhập trên mọi thiết bị cho tài khoản này?')) return;
      const res = await ctx.sendBg(ACTIONS.AUTH_LOGOUT, { allDevices: true });
      await ctx.refreshAll();
      setStatus(
        'accountAuthMsg',
        `✓ Đã đăng xuất toàn bộ (${res?.revokedSessions || 0} phiên đã thu hồi) và quay về Chế độ Khách.`,
        'ok'
      );
    });
  }

  return {
    wire,
    render,
    async activate() {
      render();
      // Optionally refresh remote session & health softly
      try {
        const remote = await ctx.sendBg(ACTIONS.AUTH_GET_STATUS, { verifyRemote: true });
        if (remote?.expired) {
          await ctx.refreshAll();
          setStatus('accountAuthMsg', 'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.', 'error');
        }
      } catch {
        // Offline is handled gracefully
      }
    }
  };
}
