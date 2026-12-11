import { apiRequest, el } from '/admin/js/api.js';

export async function renderUsersView(container, { showToast, refreshView }) {
  const state = { q: '', role: '', selectedId: null };

  const searchInput = el('input', { type: 'text', placeholder: 'Tìm username, email, tên...' });
  const roleSelect = el('select', {}, [
    el('option', { value: '', textContent: 'Tất cả vai trò' }),
    el('option', { value: 'super_admin', textContent: 'super_admin' }),
    el('option', { value: 'admin', textContent: 'admin' }),
    el('option', { value: 'moderator', textContent: 'moderator' }),
    el('option', { value: 'vip', textContent: 'vip' }),
    el('option', { value: 'user', textContent: 'user' })
  ]);

  const listCard = el('div', { className: 'card stack' });
  const detailCard = el('div', { className: 'card stack hidden' });

  // Create user form
  const createCard = el('div', { className: 'card stack' }, [
    el('h3', { textContent: 'Tạo tài khoản mới' })
  ]);
  const cUser = el('input', { type: 'text', placeholder: 'username (chữ thường)' });
  const cEmail = el('input', { type: 'email', placeholder: 'email@domain.com' });
  const cPass = el('input', { type: 'password', placeholder: 'Mật khẩu (>= 6 ký tự)' });
  const cRole = el('select', {}, [
    el('option', { value: 'user', textContent: 'user' }),
    el('option', { value: 'vip', textContent: 'vip' }),
    el('option', { value: 'moderator', textContent: 'moderator' }),
    el('option', { value: 'admin', textContent: 'admin' })
  ]);
  const cPlan = el('select', {}, [
    el('option', { value: 'standard', textContent: 'standard' }),
    el('option', { value: 'pro', textContent: 'pro' }),
    el('option', { value: 'unlimited', textContent: 'unlimited' })
  ]);
  const createBtn = el('button', {
    type: 'button',
    className: 'btn btn-primary',
    textContent: 'Tạo tài khoản',
    onClick: async () => {
      try {
        await apiRequest('/api/admin/users', {
          method: 'POST',
          body: {
            username: cUser.value.trim(),
            email: cEmail.value.trim(),
            password: cPass.value,
            role: cRole.value,
            plan_code: cPlan.value
          }
        });
        cUser.value = '';
        cEmail.value = '';
        cPass.value = '';
        showToast('Đã tạo tài khoản mới.');
        await loadUsers();
      } catch (err) {
        showToast(err.message, true);
      }
    }
  });
  createCard.appendChild(el('div', { className: 'row' }, [cUser, cEmail, cPass, cRole, cPlan, createBtn]));

  async function loadDetail(userId) {
    state.selectedId = userId;
    detailCard.replaceChildren();
    detailCard.classList.remove('hidden');
    const detail = await apiRequest(`/api/admin/users/${userId}`);
    const u = detail.user;

    const nextRole = el('select', {}, ['user', 'vip', 'moderator', 'admin', 'super_admin'].map((r) => {
      const opt = el('option', { value: r, textContent: r });
      if (r === u.role) opt.selected = true;
      return opt;
    }));
    const nextPlan = el('select', {}, ['standard', 'pro', 'unlimited'].map((p) => {
      const opt = el('option', { value: p, textContent: p });
      if (p === u.plan_code) opt.selected = true;
      return opt;
    }));
    const expInput = el('input', {
      type: 'text',
      placeholder: 'Hết hạn ISO (trống = không hạn)',
      value: u.plan_expires_at ? u.plan_expires_at.slice(0, 10) : ''
    });
    const newPwInput = el('input', { type: 'password', placeholder: 'Mật khẩu mới (>= 6 ký tự)' });

    detailCard.appendChild(
      el('div', { className: 'row' }, [
        el('h3', { textContent: `Chi tiết: @${u.username} (#${u.id})` }),
        el('span', { className: 'spacer' }),
        el('span', { className: 'pill', textContent: `Phiên đang mở: ${detail.active_sessions ?? 0}` }),
        el('span', {
          className: 'pill',
          textContent: `Đã lưu: ${detail.storage?.usedStories ?? 0} truyện / ${detail.storage?.usedChapters ?? 0} chap`
        })
      ])
    );

    detailCard.appendChild(
      el('div', { className: 'row' }, [
        el('label', { className: 'small muted', textContent: 'Vai trò:' }),
        nextRole,
        el('button', {
          type: 'button',
          className: 'btn btn-sm btn-primary',
          textContent: 'Lưu Vai trò',
          onClick: async () => {
            try {
              await apiRequest(`/api/admin/users/${u.id}`, { method: 'PATCH', body: { role: nextRole.value } });
              showToast('Đã cập nhật vai trò.');
              await loadUsers();
              await loadDetail(u.id);
            } catch (err) {
              showToast(err.message, true);
            }
          }
        }),
        el('button', {
          type: 'button',
          className: u.is_active ? 'btn btn-sm btn-danger' : 'btn btn-sm btn-primary',
          textContent: u.is_active ? 'Khóa tài khoản' : 'Mở khóa tài khoản',
          onClick: async () => {
            try {
              await apiRequest(`/api/admin/users/${u.id}`, {
                method: 'PATCH',
                body: { is_active: !u.is_active, unlock: true }
              });
              showToast(u.is_active ? 'Đã khóa tài khoản.' : 'Đã mở khóa.');
              await loadUsers();
              await loadDetail(u.id);
            } catch (err) {
              showToast(err.message, true);
            }
          }
        }),
        el('button', {
          type: 'button',
          className: 'btn btn-sm btn-danger',
          textContent: 'Thu hồi mọi phiên',
          onClick: async () => {
            try {
              const r = await apiRequest(`/api/admin/users/${u.id}/revoke-sessions`, { method: 'POST' });
              showToast(`Đã thu hồi ${r.revoked_sessions} phiên.`);
              await loadDetail(u.id);
            } catch (err) {
              showToast(err.message, true);
            }
          }
        })
      ])
    );

    detailCard.appendChild(
      el('div', { className: 'row' }, [
        el('label', { className: 'small muted', textContent: 'Gói lưu trữ:' }),
        nextPlan,
        expInput,
        el('button', {
          type: 'button',
          className: 'btn btn-sm btn-primary',
          textContent: 'Gán gói',
          onClick: async () => {
            try {
              await apiRequest(`/api/admin/users/${u.id}/plan`, {
                method: 'PUT',
                body: {
                  plan_code: nextPlan.value,
                  plan_expires_at: expInput.value.trim() || null
                }
              });
              showToast('Đã cập nhật gói lưu trữ.');
              await loadUsers();
              await loadDetail(u.id);
            } catch (err) {
              showToast(err.message, true);
            }
          }
        })
      ])
    );

    detailCard.appendChild(
      el('div', { className: 'row' }, [
        newPwInput,
        el('button', {
          type: 'button',
          className: 'btn btn-sm',
          textContent: 'Đặt lại mật khẩu',
          onClick: async () => {
            try {
              await apiRequest(`/api/admin/users/${u.id}/reset-password`, {
                method: 'POST',
                body: { new_password: newPwInput.value }
              });
              newPwInput.value = '';
              showToast('Đã đặt lại mật khẩu và thu hồi phiên cũ.');
              await loadDetail(u.id);
            } catch (err) {
              showToast(err.message, true);
            }
          }
        })
      ])
    );
  }

  async function loadUsers() {
    const qs = new URLSearchParams();
    if (state.q) qs.set('q', state.q);
    if (state.role) qs.set('role', state.role);
    const data = await apiRequest(`/api/admin/users?${qs.toString()}`);

    listCard.replaceChildren();
    const table = el('table', {}, [
      el('thead', {}, [
        el('tr', {}, [
          el('th', { textContent: 'ID' }),
          el('th', { textContent: 'Tài khoản' }),
          el('th', { textContent: 'Vai trò' }),
          el('th', { textContent: 'Gói' }),
          el('th', { textContent: 'Trạng thái' }),
          el('th', { textContent: 'Thao tác' })
        ])
      ]),
      el(
        'tbody',
        {},
        (data.users || []).map((u) =>
          el('tr', {}, [
            el('td', { textContent: String(u.id) }),
            el('td', {}, [
              el('div', { textContent: `@${u.username}` }),
              el('div', { className: 'muted small', textContent: u.email })
            ]),
            el('td', {}, [el('span', { className: 'pill', textContent: u.role })]),
            el('td', { textContent: u.plan_code || 'standard' }),
            el('td', {}, [
              el('span', {
                className: u.is_active ? (u.is_locked ? 'pill pill-warn' : 'pill pill-ok') : 'pill pill-bad',
                textContent: !u.is_active ? 'Đã khóa' : u.is_locked ? 'Tạm khóa' : 'Hoạt động'
              })
            ]),
            el('td', {}, [
              el('button', {
                type: 'button',
                className: 'btn btn-sm',
                textContent: 'Quản lý',
                onClick: () => loadDetail(u.id)
              })
            ])
          ])
        )
      )
    ]);
    listCard.appendChild(el('div', { className: 'table-wrap' }, [table]));
  }

  const filterBar = el('div', { className: 'card row' }, [
    searchInput,
    roleSelect,
    el('button', {
      type: 'button',
      className: 'btn btn-primary',
      textContent: 'Lọc',
      onClick: () => {
        state.q = searchInput.value.trim();
        state.role = roleSelect.value;
        loadUsers();
      }
    }),
    el('button', { type: 'button', className: 'btn', textContent: 'Làm mới', onClick: refreshView })
  ]);

  container.appendChild(createCard);
  container.appendChild(filterBar);
  container.appendChild(detailCard);
  container.appendChild(listCard);
  await loadUsers();
}
