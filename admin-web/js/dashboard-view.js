import { apiRequest, el } from '/admin/js/api.js';

export async function renderDashboardView(container) {
  const data = await apiRequest('/api/admin/overview');
  const kpis = data.kpis || {};
  const health = data.health || {};

  const cards = [
    { label: 'Tổng tài khoản', value: kpis.totalUsers ?? health.counts?.users ?? 0 },
    { label: 'Đang hoạt động', value: kpis.activeUsers ?? 0 },
    { label: 'Đang bị khóa', value: kpis.lockedUsers ?? 0 },
    { label: 'Phiên đăng nhập mở', value: kpis.activeSessions ?? 0 },
    { label: 'Tổng số truyện', value: kpis.storiesCount ?? health.counts?.stories ?? 0 },
    { label: 'Tổng chapter DB', value: kpis.totalChapters ?? health.counts?.chapters ?? 0 },
    { label: 'Chapter đã ghim', value: kpis.pinnedChapters ?? 0 },
    { label: 'Lịch sử đọc', value: kpis.readHistoryCount ?? health.counts?.readHistory ?? 0 }
  ];

  const grid = el(
    'div',
    { className: 'kpi-grid' },
    cards.map((c) =>
      el('div', { className: 'kpi-card' }, [
        el('div', { className: 'muted small', textContent: c.label }),
        el('div', { className: 'kpi-value', textContent: String(c.value) })
      ])
    )
  );

  const serverCard = el('div', { className: 'card stack' }, [
    el('h3', { textContent: 'Trạng thái hệ thống' }),
    el('div', { className: 'row' }, [
      el('span', { className: 'pill pill-ok', textContent: `Mode: ${data.serverMode || 'cloud'}` }),
      el('span', { className: 'pill', textContent: `DB: ${health.database || 'novellens_db'}` }),
      el('span', { className: 'pill', textContent: `Roles: ${(data.roles || []).length}` }),
      el('span', { className: 'pill', textContent: `Feature Flags: ${(data.features || []).length}` })
    ])
  ]);

  container.appendChild(grid);
  container.appendChild(serverCard);
}
