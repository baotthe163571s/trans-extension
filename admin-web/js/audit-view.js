import { apiRequest, el } from '/admin/js/api.js';

export async function renderAuditView(container) {
  const actionIn = el('input', { type: 'text', placeholder: 'action (vd: admin.user.update)' });
  const qIn = el('input', { type: 'text', placeholder: 'Từ khóa...' });
  const listCard = el('div', { className: 'card table-wrap' });

  async function loadLogs() {
    const qs = new URLSearchParams({ limit: '50' });
    if (actionIn.value.trim()) qs.set('action', actionIn.value.trim());
    if (qIn.value.trim()) qs.set('q', qIn.value.trim());
    const data = await apiRequest(`/api/admin/audit-logs?${qs.toString()}`);

    listCard.replaceChildren(
      el('table', {}, [
        el('thead', {}, [
          el('tr', {}, [
            el('th', { textContent: 'Thời gian' }),
            el('th', { textContent: 'Người thực hiện' }),
            el('th', { textContent: 'Hành động' }),
            el('th', { textContent: 'Đối tượng' }),
            el('th', { textContent: 'Trước / Sau' })
          ])
        ]),
        el(
          'tbody',
          {},
          (data.logs || []).map((log) =>
            el('tr', {}, [
              el('td', { className: 'small muted', textContent: String(log.created_at || '').slice(0, 19) }),
              el('td', { textContent: log.actor_username || `#${log.actor_user_id || '-'}` }),
              el('td', {}, [el('span', { className: 'pill', textContent: log.action })]),
              el('td', { textContent: `${log.target_type}:${log.target_id || '-'}` }),
              el('td', {}, [
                log.before_json ? el('div', { className: 'code-box', textContent: `Trước: ${log.before_json}` }) : null,
                log.after_json ? el('div', { className: 'code-box', textContent: `Sau: ${log.after_json}` }) : null
              ])
            ])
          )
        )
      ])
    );
  }

  container.appendChild(
    el('div', { className: 'card row' }, [
      actionIn,
      qIn,
      el('button', { type: 'button', className: 'btn btn-primary', textContent: 'Lọc nhật ký', onClick: loadLogs })
    ])
  );
  container.appendChild(listCard);
  await loadLogs();
}
