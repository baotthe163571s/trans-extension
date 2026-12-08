/**
 * NovelLens AI Phase 2 — Options Dashboard: Reading History & Continue Reading View (#history).
 * Strictly unlocked for authenticated Members; displays clean upgrade gate for Guest Tier.
 */

import { ACTIONS } from '../shared/constants.js';

const $ = (id) => document.getElementById(id);

function formatDateTime(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleString('vi-VN', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  });
}

export function createHistoryView(ctx) {
  let pageOffset = 0;
  const pageSize = 25;
  let searchTimer = null;

  function isLoggedIn() {
    return Boolean(ctx.getState()?.auth?.loggedIn);
  }

  function renderGuestGate() {
    const loggedIn = isLoggedIn();
    $('historyGuestGate')?.classList.toggle('hidden', loggedIn);
    $('historyMemberContent')?.classList.toggle('hidden', !loggedIn);
  }

  async function loadResumeCards() {
    const grid = $('historyResumeGrid');
    if (!grid) return;
    grid.textContent = '';

    const storyType = $('historyTypeFilter')?.value || '';
    const res = await ctx.sendBg(ACTIONS.HISTORY_RESUME_LIST, { storyType, limit: 12 });
    const items = Array.isArray(res?.items) ? res.items : [];

    if (items.length === 0) {
      const p = document.createElement('p');
      p.className = 'muted';
      p.textContent = 'Chưa có bộ truyện nào trong danh sách Đọc tiếp.';
      grid.appendChild(p);
      return;
    }

    for (const item of items) {
      const card = document.createElement('div');
      card.className = 'resume-card';

      const head = document.createElement('div');
      head.className = 'resume-card-head';
      const badge = document.createElement('span');
      badge.className = `type-pill ${item.story_type}`;
      badge.textContent = item.story_type === 'manga' ? '🖼️ Truyện tranh' : '📖 Truyện chữ';
      const countPill = document.createElement('span');
      countPill.className = 'muted small';
      countPill.textContent = `${item.chapters_read_count || 1} chap đã đọc`;
      head.append(badge, countPill);

      const title = document.createElement('h4');
      title.className = 'resume-card-title';
      title.textContent = item.story_name;

      const meta = document.createElement('p');
      meta.className = 'muted small';
      const unit = item.story_type === 'manga' ? 'ảnh' : 'đoạn';
      const statusText = item.is_completed
        ? '✓ Đã đọc xong'
        : `Đang đọc dở tại ${unit} #${Number(item.last_page_index || 0) + 1}`;
      meta.textContent = `Chap ${item.chapter} • ${statusText} • ${item.website}`;

      const time = document.createElement('p');
      time.className = 'muted tiny';
      time.textContent = `Lần đọc gần nhất: ${formatDateTime(item.read_at)}`;

      const actions = document.createElement('div');
      actions.className = 'row mt-8';
      if (item.chapter_url) {
        const openBtn = document.createElement('a');
        openBtn.href = item.chapter_url;
        openBtn.target = '_blank';
        openBtn.rel = 'noopener noreferrer';
        openBtn.className = 'btn btn-primary btn-sm flex-1 text-center';
        openBtn.textContent = '🔖 Mở đọc tiếp ↗';
        actions.appendChild(openBtn);
      }
      if (item.chapter_id) {
        const viewDbBtn = document.createElement('button');
        viewDbBtn.type = 'button';
        viewDbBtn.className = 'btn btn-ghost btn-sm';
        viewDbBtn.textContent = 'Xem DB';
        viewDbBtn.addEventListener('click', () => {
          ctx.openChapterDetailById(item.chapter_id);
        });
        actions.appendChild(viewDbBtn);
      }

      card.append(head, title, meta, time, actions);
      grid.appendChild(card);
    }
  }

  async function loadHistoryTable() {
    const tbody = $('historyTableBody');
    const pager = $('historyPagination');
    if (!tbody) return;
    tbody.textContent = '';

    const storyType = $('historyTypeFilter')?.value || '';
    const storyName = $('historySearchInput')?.value.trim() || '';

    const res = await ctx.sendBg(ACTIONS.HISTORY_LIST, {
      storyType,
      storyName,
      limit: pageSize,
      offset: pageOffset
    });
    const rows = Array.isArray(res?.history) ? res.history : [];
    const total = Number(res?.total ?? rows.length);

    if ($('historyTotalBadge')) {
      $('historyTotalBadge').textContent = `${total} bản ghi`;
    }

    if (rows.length === 0) {
      const tr = document.createElement('tr');
      const td = document.createElement('td');
      td.colSpan = 6;
      td.className = 'muted text-center';
      td.textContent = 'Chưa có lịch sử đọc phù hợp bộ lọc.';
      tr.appendChild(td);
      tbody.appendChild(tr);
    } else {
      for (const r of rows) {
        const tr = document.createElement('tr');

        const tdStory = document.createElement('td');
        const strong = document.createElement('strong');
        strong.textContent = r.story_name;
        const webDiv = document.createElement('div');
        webDiv.className = 'muted tiny';
        webDiv.textContent = r.website;
        tdStory.append(strong, webDiv);

        const tdType = document.createElement('td');
        const pill = document.createElement('span');
        pill.className = `type-pill ${r.story_type}`;
        pill.textContent = r.story_type === 'manga' ? 'Truyện tranh' : 'Truyện chữ';
        tdType.appendChild(pill);

        const tdChap = document.createElement('td');
        tdChap.textContent = `Chap ${r.chapter}`;

        const tdProgress = document.createElement('td');
        const unit = r.story_type === 'manga' ? 'ảnh' : 'đoạn';
        tdProgress.textContent = r.is_completed
          ? '✓ Đã xong'
          : `Đọc dở (${unit} #${Number(r.last_page_index || 0) + 1})`;

        const tdTime = document.createElement('td');
        tdTime.className = 'muted small';
        tdTime.textContent = formatDateTime(r.read_at);

        const tdAct = document.createElement('td');
        const actWrap = document.createElement('div');
        actWrap.className = 'row';
        if (r.chapter_url) {
          const a = document.createElement('a');
          a.href = r.chapter_url;
          a.target = '_blank';
          a.rel = 'noopener noreferrer';
          a.className = 'btn btn-ghost btn-sm';
          a.textContent = 'Mở ↗';
          actWrap.appendChild(a);
        }
        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'btn btn-danger btn-sm';
        delBtn.textContent = 'Xóa';
        delBtn.addEventListener('click', async () => {
          try {
            await ctx.sendBg(ACTIONS.HISTORY_DELETE, { id: r.id });
            await refresh();
          } catch (err) {
            ctx.setMsg($('historyMsg'), err.message, 'error');
          }
        });
        actWrap.appendChild(delBtn);
        tdAct.appendChild(actWrap);

        tr.append(tdStory, tdType, tdChap, tdProgress, tdTime, tdAct);
        tbody.appendChild(tr);
      }
    }

    if (pager) {
      pager.textContent = '';
      const totalPages = Math.max(1, Math.ceil(total / pageSize));
      const curPage = Math.floor(pageOffset / pageSize) + 1;

      const prevBtn = document.createElement('button');
      prevBtn.type = 'button';
      prevBtn.className = 'btn btn-ghost btn-sm';
      prevBtn.textContent = '← Trước';
      prevBtn.disabled = pageOffset <= 0;
      prevBtn.addEventListener('click', () => {
        pageOffset = Math.max(0, pageOffset - pageSize);
        refresh();
      });

      const info = document.createElement('span');
      info.className = 'muted small';
      info.textContent = `Trang ${curPage} / ${totalPages}`;

      const nextBtn = document.createElement('button');
      nextBtn.type = 'button';
      nextBtn.className = 'btn btn-ghost btn-sm';
      nextBtn.textContent = 'Sau →';
      nextBtn.disabled = pageOffset + pageSize >= total;
      nextBtn.addEventListener('click', () => {
        pageOffset += pageSize;
        refresh();
      });

      pager.append(prevBtn, info, nextBtn);
    }
  }

  async function refresh() {
    renderGuestGate();
    if (!isLoggedIn()) return;
    ctx.setMsg($('historyMsg'), '');
    try {
      await Promise.all([loadResumeCards(), loadHistoryTable()]);
    } catch (err) {
      ctx.setMsg($('historyMsg'), err.message, 'error');
    }
  }

  function wire() {
    $('btnHistoryGoLogin')?.addEventListener('click', () => ctx.navigateTo('account'));
    $('btnRefreshHistory')?.addEventListener('click', () => refresh());
    $('historyTypeFilter')?.addEventListener('change', () => {
      pageOffset = 0;
      refresh();
    });
    $('historySearchInput')?.addEventListener('input', () => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => {
        pageOffset = 0;
        refresh();
      }, 300);
    });
  }

  return {
    wire,
    render: renderGuestGate,
    activate: refresh
  };
}
