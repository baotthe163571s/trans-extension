import { apiRequest, el } from '/admin/js/api.js';

export async function renderPlansView(container, { showToast, refreshView }) {
  const data = await apiRequest('/api/admin/plans');
  const plans = data.plans || [];

  const card = el('div', { className: 'card stack' }, [
    el('p', { className: 'muted small', textContent: 'Giá trị 0 tương ứng Không giới hạn / Không tự xóa.' })
  ]);

  for (const plan of plans) {
    const storiesIn = el('input', { type: 'number', min: '0', value: String(plan.max_stories) });
    const chapIn = el('input', { type: 'number', min: '0', value: String(plan.max_chapters) });
    const daysIn = el('input', { type: 'number', min: '0', value: String(plan.retention_days) });
    const pinCheck = el('input', { type: 'checkbox' });
    pinCheck.checked = Boolean(Number(plan.allow_pin_chapter));

    const saveBtn = el('button', {
      type: 'button',
      className: 'btn btn-primary btn-sm',
      textContent: 'Lưu gói',
      onClick: async () => {
        try {
          await apiRequest(`/api/admin/plans/${encodeURIComponent(plan.code)}`, {
            method: 'PUT',
            body: {
              name: plan.name,
              max_stories: Number(storiesIn.value),
              max_chapters: Number(chapIn.value),
              retention_days: Number(daysIn.value),
              allow_pin_chapter: pinCheck.checked
            }
          });
          showToast(`Đã cập nhật gói ${plan.code}.`);
          await refreshView();
        } catch (err) {
          showToast(err.message, true);
        }
      }
    });

    card.appendChild(
      el('div', { className: 'card row' }, [
        el('div', { className: 'plan-meta' }, [
          el('strong', { textContent: plan.code.toUpperCase() }),
          el('div', { className: 'muted small', textContent: plan.name })
        ]),
        el('label', { className: 'field' }, [el('span', { textContent: 'Max truyện' }), storiesIn]),
        el('label', { className: 'field' }, [el('span', { textContent: 'Max chapter' }), chapIn]),
        el('label', { className: 'field' }, [el('span', { textContent: 'Giữ (ngày)' }), daysIn]),
        el('label', { className: 'row' }, [pinCheck, el('span', { textContent: 'Cho phép Ghim' })]),
        saveBtn
      ])
    );
  }

  container.appendChild(card);
}
