import { apiRequest, el } from '/admin/js/api.js';

export async function renderFeaturesView(container, { showToast, refreshView }) {
  const [featData, rolesData] = await Promise.all([
    apiRequest('/api/admin/features'),
    apiRequest('/api/admin/roles')
  ]);

  const flags = featData.features || [];
  const roleOverrides = featData.role_overrides || [];
  const roles = (rolesData.roles || []).map((r) => r.code);

  const overrideMap = new Map(
    roleOverrides.map((rf) => [`${rf.role_code}|${rf.flag_key}`, Boolean(Number(rf.enabled))])
  );

  const table = el('table', {}, [
    el('thead', {}, [
      el('tr', {}, [
        el('th', { textContent: 'Tính năng' }),
        el('th', { textContent: 'Mặc định Toàn hệ thống' }),
        ...roles.map((r) => el('th', { textContent: r }))
      ])
    ]),
    el(
      'tbody',
      {},
      flags.map((flag) => {
        const globalChecked = Boolean(Number(flag.default_enabled));
        const globalBtn = el('button', {
          type: 'button',
          className: globalChecked ? 'btn btn-sm btn-primary' : 'btn btn-sm btn-danger',
          textContent: globalChecked ? 'Đang BẬT' : 'Đang TẮT',
          onClick: async () => {
            try {
              await apiRequest(`/api/admin/features/${encodeURIComponent(flag.flag_key)}`, {
                method: 'PATCH',
                body: { enabled: !globalChecked }
              });
              showToast(`Đã ${!globalChecked ? 'bật' : 'tắt'} ${flag.flag_key}.`);
              await refreshView();
            } catch (err) {
              showToast(err.message, true);
            }
          }
        });

        return el('tr', {}, [
          el('td', {}, [
            el('div', { textContent: flag.label || flag.flag_key }),
            el('div', { className: 'muted small', textContent: `${flag.flag_key} • ${flag.category}` })
          ]),
          el('td', {}, [globalBtn]),
          ...roles.map((roleCode) => {
            const key = `${roleCode}|${flag.flag_key}`;
            const hasOverride = overrideMap.has(key);
            const effective = hasOverride ? overrideMap.get(key) : globalChecked;
            return el('td', {}, [
              el('button', {
                type: 'button',
                className: effective ? 'btn btn-sm' : 'btn btn-sm btn-danger',
                textContent: hasOverride ? (effective ? 'Bật (riêng)' : 'Tắt (riêng)') : 'Theo chung',
                onClick: async () => {
                  try {
                    await apiRequest(`/api/admin/features/${encodeURIComponent(flag.flag_key)}`, {
                      method: 'PATCH',
                      body: { role_code: roleCode, enabled: !effective }
                    });
                    showToast(`Đã cập nhật ${flag.flag_key} cho ${roleCode}.`);
                    await refreshView();
                  } catch (err) {
                    showToast(err.message, true);
                  }
                }
              })
            ]);
          })
        ]);
      })
    )
  ]);

  container.appendChild(el('div', { className: 'card table-wrap' }, [table]));
}
