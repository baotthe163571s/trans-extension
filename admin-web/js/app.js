import {
  apiRequest,
  clearAdminToken,
  getAdminToken,
  setAdminToken,
  setOnUnauthorized
} from '/admin/js/api.js';
import { renderDashboardView } from '/admin/js/dashboard-view.js';
import { renderUsersView } from '/admin/js/users-view.js';
import { renderPlansView } from '/admin/js/plans-view.js';
import { renderFeaturesView } from '/admin/js/features-view.js';
import { renderAuditView } from '/admin/js/audit-view.js';

const VIEWS = {
  dashboard: { title: 'Tổng quan KPI', render: renderDashboardView },
  users: { title: 'Quản lý Tài khoản & Phân quyền', render: renderUsersView },
  plans: { title: 'Gói lưu trữ (Storage Plans)', render: renderPlansView },
  features: { title: 'Feature Flags (3 tầng)', render: renderFeaturesView },
  audit: { title: 'Nhật ký kiểm toán (Audit Logs)', render: renderAuditView }
};

let currentUser = null;
let currentView = 'dashboard';
let toastTimer = null;

const loginScreen = document.getElementById('login-screen');
const portalShell = document.getElementById('portal-shell');
const loginForm = document.getElementById('login-form');
const loginError = document.getElementById('login-error');
const actorBadge = document.getElementById('actor-badge');
const viewTitle = document.getElementById('view-title');
const viewContainer = document.getElementById('view-container');
const toastBar = document.getElementById('toast-bar');

export function showToast(msg, isError = false) {
  toastBar.textContent = msg;
  toastBar.classList.toggle('error', Boolean(isError));
  toastBar.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastBar.classList.add('hidden'), 3500);
}

function showLogin(errorMessage = '') {
  currentUser = null;
  portalShell.classList.add('hidden');
  loginScreen.classList.remove('hidden');
  if (errorMessage) {
    loginError.textContent = errorMessage;
    loginError.classList.remove('hidden');
  } else {
    loginError.classList.add('hidden');
  }
}

async function switchView(viewKey) {
  const def = VIEWS[viewKey] || VIEWS.dashboard;
  currentView = viewKey;
  viewTitle.textContent = def.title;
  document.querySelectorAll('.nav-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.view === viewKey);
  });
  viewContainer.replaceChildren();
  try {
    await def.render(viewContainer, { currentUser, showToast, refreshView: () => switchView(currentView) });
  } catch (err) {
    showToast(err.message || 'Lỗi tải dữ liệu', true);
  }
}

async function bootstrapPortal() {
  const token = getAdminToken();
  if (!token) {
    showLogin();
    return;
  }
  try {
    const me = await apiRequest('/api/auth/me');
    const role = String(me.user?.role || '').toLowerCase();
    if (!['super_admin', 'admin', 'moderator'].includes(role)) {
      clearAdminToken();
      showLogin('Tài khoản của bạn không có quyền truy cập Admin Portal.');
      return;
    }
    currentUser = me.user;
    actorBadge.textContent = `@${currentUser.username} (${currentUser.role})`;
    loginScreen.classList.add('hidden');
    portalShell.classList.remove('hidden');
    await switchView(currentView);
  } catch (err) {
    clearAdminToken();
    showLogin(err.message || 'Phiên đăng nhập hết hạn.');
  }
}

setOnUnauthorized(() => showLogin('Phiên đăng nhập đã hết hạn hoặc bị thu hồi.'));

loginForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  loginError.classList.add('hidden');
  const identifier = document.getElementById('login-identifier').value.trim();
  const password = document.getElementById('login-password').value;
  try {
    const res = await apiRequest('/api/auth/login', {
      method: 'POST',
      body: { identifier, password },
      skipAuth: true
    });
    const role = String(res.user?.role || '').toLowerCase();
    if (!['super_admin', 'admin', 'moderator'].includes(role)) {
      showLogin('Tài khoản này không có quyền quản trị.');
      return;
    }
    setAdminToken(res.token);
    document.getElementById('login-password').value = '';
    await bootstrapPortal();
  } catch (err) {
    showLogin(err.message || 'Đăng nhập thất bại.');
  }
});

document.getElementById('logout-btn').addEventListener('click', async () => {
  try {
    await apiRequest('/api/auth/logout', { method: 'POST' });
  } catch {
    // ignore
  }
  clearAdminToken();
  showLogin();
});

document.getElementById('nav-list').addEventListener('click', (e) => {
  const btn = e.target.closest('.nav-btn');
  if (!btn || !btn.dataset.view) return;
  switchView(btn.dataset.view);
});

bootstrapPortal();
