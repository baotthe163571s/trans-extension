/**
 * NovelLens AI — Options Dashboard Controller (Context Profiles + Phase 2 Library, History & Account).
 */

import { ACTIONS, STORAGE_KEYS } from '../shared/constants.js';
import { createAccountView } from './account-view.js';
import { createServerView } from './server-view.js';
import { createHistoryView } from './history-view.js';
import { createChapterLibraryView } from './chapter-library-view.js';

const $ = (id) => document.getElementById(id);

let state = { settings: {}, novels: [], auth: { loggedIn: false, tier: 'guest', user: null } };
let selectedNovelId = null;
let activeSection = 'profiles'; // 'profiles' | 'library' | 'history' | 'account'

function sendBg(action, payload = {}) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage({ action, payload }, (res) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }
      if (!res || !res.ok) {
        reject(new Error(res?.error || 'Lỗi không xác định.'));
        return;
      }
      resolve(res.data);
    });
  });
}

function setMsg(el, text, type = '') {
  if (!el) return;
  if (!text) {
    el.classList.add('hidden');
    el.textContent = '';
    return;
  }
  el.textContent = text;
  el.className = `msg${type ? ` ${type}` : ''}`;
}

function createCharRow(c = {}) {
  const tr = document.createElement('tr');
  const fields = [
    { cls: 'c-orig', val: c.nameOriginal || '', ph: 'VD: Rudeus Greyrat' },
    { cls: 'c-trans', val: c.nameTranslated || '', ph: 'VD: Rudeus' },
    { cls: 'c-gender', val: c.gender || '', ph: 'Nam/Nữ' },
    { cls: 'c-pers', val: c.personality || '', ph: 'Hài hước, trưởng thành...' },
    { cls: 'c-pron', val: c.pronouns || '', ph: 'Xưng tôi, gọi Roxy là sư phụ...' }
  ];
  for (const f of fields) {
    const td = document.createElement('td');
    const inp = document.createElement('input');
    inp.type = 'text';
    inp.className = f.cls;
    inp.value = f.val;
    inp.placeholder = f.ph;
    td.appendChild(inp);
    tr.appendChild(td);
  }
  const tdDel = document.createElement('td');
  const delBtn = document.createElement('button');
  delBtn.className = 'btn-row-del';
  delBtn.textContent = '×';
  delBtn.title = 'Xóa dòng này';
  delBtn.addEventListener('click', () => tr.remove());
  tdDel.appendChild(delBtn);
  tr.appendChild(tdDel);
  return tr;
}

function createGlossaryRow(g = {}) {
  const tr = document.createElement('tr');
  const fields = [
    { cls: 'g-term', val: g.term || '', ph: 'VD: Spell / Mana / Sequence 9' },
    { cls: 'g-trans', val: g.translation || '', ph: 'VD: Ma pháp / Danh sách 9' },
    { cls: 'g-note', val: g.note || '', ph: 'Ghi chú ngữ cảnh' }
  ];
  for (const f of fields) {
    const td = document.createElement('td');
    const inp = document.createElement('input');
    inp.type = 'text';
    inp.className = f.cls;
    inp.value = f.val;
    inp.placeholder = f.ph;
    td.appendChild(inp);
    tr.appendChild(td);
  }
  const tdDel = document.createElement('td');
  const delBtn = document.createElement('button');
  delBtn.className = 'btn-row-del';
  delBtn.textContent = '×';
  delBtn.addEventListener('click', () => tr.remove());
  tdDel.appendChild(delBtn);
  tr.appendChild(tdDel);
  return tr;
}

function renderSidebarAuthBadges() {
  const loggedIn = Boolean(state?.auth?.loggedIn);
  const summary = $('sidebarTierSummary');
  if (summary) {
    summary.textContent = loggedIn
      ? `✨ Thành viên: ${state.auth.user?.display_name || state.auth.user?.username}`
      : 'Chế độ Khách • Cache trình duyệt';
  }

  const updateTag = (id, unlockedText, lockedText) => {
    const el = $(id);
    if (!el) return;
    el.textContent = loggedIn ? unlockedText : lockedText;
    el.className = `nav-tag ${loggedIn ? 'unlocked' : 'lock'}`;
  };
  updateTag('navLibraryLockTag', 'Đã mở', '🔒 Thành viên');
  updateTag('navHistoryLockTag', 'Đã mở', '🔒 Thành viên');
  if ($('navAccountTag')) {
    $('navAccountTag').textContent = loggedIn ? `@${state.auth.user?.username || 'member'}` : 'Khách';
    $('navAccountTag').className = `nav-tag ${loggedIn ? 'unlocked' : ''}`;
  }

  const isAdmin = Boolean(loggedIn && state?.auth?.isAdmin);
  $('navAdminGroup')?.classList.toggle('hidden', !isAdmin);
  if ($('navServerRoleTag')) {
    $('navServerRoleTag').textContent = state?.auth?.isSuperAdmin ? 'Super Admin' : 'Admin';
  }
}

function renderSidebarNovels() {
  const container = $('sidebarNovelList');
  if (!container) return;
  container.textContent = '';

  if (state.novels.length === 0) {
    const p = document.createElement('p');
    p.className = 'muted';
    p.textContent = 'Chưa có hồ sơ truyện nào.';
    container.appendChild(p);
    return;
  }

  for (const novel of state.novels) {
    const btn = document.createElement('button');
    btn.className = `nav-item${novel.id === selectedNovelId ? ' active' : ''}`;

    const title = document.createElement('span');
    title.className = 'nav-item-title';
    title.textContent = novel.vietnameseTitle || novel.canonicalTitle;

    const sub = document.createElement('span');
    sub.className = 'nav-item-sub';
    sub.textContent = `${novel.characters?.length || 0} nhân vật • ${novel.glossary?.length || 0} thuật ngữ`;

    btn.append(title, sub);
    btn.addEventListener('click', () => {
      navigateTo('profiles');
      selectNovel(novel.id);
    });
    container.appendChild(btn);
  }
}

function selectNovel(novelId) {
  selectedNovelId = novelId;
  renderSidebarNovels();
  setMsg($('editorMsg'), '');

  const novel = state.novels.find((n) => n.id === novelId);
  if (!novel) {
    $('emptyEditor')?.classList.remove('hidden');
    $('novelEditor')?.classList.add('hidden');
    return;
  }

  $('emptyEditor')?.classList.add('hidden');
  $('novelEditor')?.classList.remove('hidden');

  $('editorHeading').textContent = novel.vietnameseTitle || novel.canonicalTitle;
  $('fCanonicalTitle').value = novel.canonicalTitle || '';
  $('fVietnameseTitle').value = novel.vietnameseTitle || '';
  $('fGenre').value = novel.genre || '';
  $('fTone').value = novel.toneAndStyle || '';
  $('fPronouns').value = novel.pronounRules || '';
  $('fSummary').value = novel.summary || '';

  const cBody = $('charactersBody');
  cBody.textContent = '';
  const chars = Array.isArray(novel.characters) && novel.characters.length > 0 ? novel.characters : [{}];
  chars.forEach((c) => cBody.appendChild(createCharRow(c)));

  const gBody = $('glossaryBody');
  gBody.textContent = '';
  const gloss = Array.isArray(novel.glossary) && novel.glossary.length > 0 ? novel.glossary : [{}];
  gloss.forEach((g) => gBody.appendChild(createGlossaryRow(g)));

  const sourcesBox = $('sourcesSection');
  const sourcesList = $('sourcesList');
  sourcesList.textContent = '';
  if (Array.isArray(novel.sources) && novel.sources.length > 0) {
    sourcesBox.classList.remove('hidden');
    for (const s of novel.sources) {
      const li = document.createElement('li');
      const a = document.createElement('a');
      a.href = s.url;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.textContent = s.title || s.url;
      li.appendChild(a);
      sourcesList.appendChild(li);
    }
  } else {
    sourcesBox.classList.add('hidden');
  }
}

function collectEditorNovel() {
  const existing = state.novels.find((n) => n.id === selectedNovelId) || {};

  const characters = Array.from($('charactersBody').querySelectorAll('tr'))
    .map((tr) => ({
      nameOriginal: tr.querySelector('.c-orig').value.trim(),
      nameTranslated: tr.querySelector('.c-trans').value.trim(),
      gender: tr.querySelector('.c-gender').value.trim(),
      personality: tr.querySelector('.c-pers').value.trim(),
      pronouns: tr.querySelector('.c-pron').value.trim()
    }))
    .filter((c) => c.nameOriginal || c.nameTranslated);

  const glossary = Array.from($('glossaryBody').querySelectorAll('tr'))
    .map((tr) => ({
      term: tr.querySelector('.g-term').value.trim(),
      translation: tr.querySelector('.g-trans').value.trim(),
      note: tr.querySelector('.g-note').value.trim()
    }))
    .filter((g) => g.term);

  return {
    ...existing,
    canonicalTitle: $('fCanonicalTitle').value.trim() || 'Truyện chưa đặt tên',
    vietnameseTitle: $('fVietnameseTitle').value.trim(),
    genre: $('fGenre').value.trim(),
    toneAndStyle: $('fTone').value.trim(),
    pronounRules: $('fPronouns').value.trim(),
    summary: $('fSummary').value.trim(),
    characters,
    glossary
  };
}

let accountView;
let serverView;
let historyView;
let libraryView;

function navigateTo(sectionName, { updateHash = true } = {}) {
  const valid = ['profiles', 'library', 'history', 'account', 'server'];
  activeSection = valid.includes(sectionName) ? sectionName : 'profiles';

  document.querySelectorAll('.dash-nav-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.section === activeSection);
  });
  document.querySelectorAll('.dash-section').forEach((sec) => {
    sec.classList.toggle('hidden', sec.id !== `section-${activeSection}`);
  });
  $('profilesSidebarBlock')?.classList.toggle('hidden', activeSection !== 'profiles');

  if (updateHash && window.location.hash !== `#${activeSection}`) {
    window.history.replaceState(null, '', `#${activeSection}`);
  }

  if (activeSection === 'account') accountView?.activate();
  if (activeSection === 'server') serverView?.activate();
  if (activeSection === 'history') historyView?.activate();
  if (activeSection === 'library') libraryView?.activate();
}

async function loadAll(preferredId = null) {
  const data = await sendBg(ACTIONS.GET_STATE_FOR_URL, { url: '' });
  state = data;

  $('advBatchChars').value = state.settings.batchCharLimit || 1600;
  $('advCustomPrompt').value = state.settings.customInstructions || '';
  if ($('optCustomTtsUrl')) $('optCustomTtsUrl').value = state.settings.customTtsUrl || '';
  if ($('optCustomTtsVoice')) $('optCustomTtsVoice').value = state.settings.customTtsVoice || '';
  if ($('optCustomTtsModel')) $('optCustomTtsModel').value = state.settings.customTtsModel || 'vieneu-tts';
  if ($('optCustomTtsApiKey')) $('optCustomTtsApiKey').value = state.settings.customTtsApiKey || '';

  const targetId =
    preferredId ||
    selectedNovelId ||
    new URLSearchParams(window.location.search).get('novelId') ||
    state.settings.activeNovelId ||
    state.novels[0]?.id ||
    null;

  renderSidebarAuthBadges();
  renderSidebarNovels();
  selectNovel(targetId);

  accountView?.render();
  serverView?.render();
  historyView?.render();
  libraryView?.render();

  if (activeSection === 'library') libraryView?.activate();
  if (activeSection === 'history') historyView?.activate();
  if (activeSection === 'server') serverView?.activate();
}

const sharedCtx = {
  sendBg,
  setMsg,
  getState: () => state,
  refreshAll: () => loadAll(),
  navigateTo,
  openChapterDetailById: (chapterId) => {
    navigateTo('library');
    libraryView?.openChapterModal(chapterId);
  }
};

accountView = createAccountView(sharedCtx);
serverView = createServerView(sharedCtx);
historyView = createHistoryView(sharedCtx);
libraryView = createChapterLibraryView(sharedCtx);

function wireEvents() {
  document.querySelectorAll('.dash-nav-btn').forEach((btn) => {
    btn.addEventListener('click', () => navigateTo(btn.dataset.section));
  });

  window.addEventListener('hashchange', () => {
    const hash = window.location.hash.replace(/^#/, '');
    if (hash) navigateTo(hash, { updateHash: false });
  });

  $('btnAddCharacter').addEventListener('click', () => {
    $('charactersBody').appendChild(createCharRow({}));
  });

  $('btnAddGlossary').addEventListener('click', () => {
    $('glossaryBody').appendChild(createGlossaryRow({}));
  });

  $('btnResearchNew').addEventListener('click', async () => {
    const title = $('newNovelTitle').value.trim();
    if (!title) {
      setMsg($('researchMsg'), 'Vui lòng nhập tên truyện.', 'error');
      return;
    }
    const btn = $('btnResearchNew');
    btn.disabled = true;
    btn.textContent = 'Đang tìm...';
    setMsg($('researchMsg'), 'Gemini đang tra cứu Google Search để xây dựng hồ sơ...');
    try {
      const res = await sendBg(ACTIONS.RESEARCH_NOVEL, { title });
      $('newNovelTitle').value = '';
      setMsg($('researchMsg'), `✓ Đã tạo hồ sơ "${res.novel.vietnameseTitle || res.novel.canonicalTitle}"!`, 'ok');
      await loadAll(res.novel.id);
    } catch (err) {
      setMsg($('researchMsg'), err.message, 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Tìm AI';
    }
  });

  $('btnCreateManual').addEventListener('click', async () => {
    const res = await sendBg(ACTIONS.SAVE_NOVEL, {
      novel: {
        canonicalTitle: 'Bộ truyện mới',
        vietnameseTitle: '',
        characters: [],
        glossary: []
      },
      setActive: true
    });
    await loadAll(res.novel.id);
    $('fCanonicalTitle').focus();
    $('fCanonicalTitle').select();
  });

  $('btnSaveNovel').addEventListener('click', async () => {
    if (!selectedNovelId) return;
    try {
      const updated = collectEditorNovel();
      await sendBg(ACTIONS.SAVE_NOVEL, { novel: updated, setActive: true });
      await loadAll(selectedNovelId);
      setMsg($('editorMsg'), '✓ Đã lưu hồ sơ ngữ cảnh truyện! Các chương dịch sau sẽ áp dụng ngay.', 'ok');
    } catch (err) {
      setMsg($('editorMsg'), err.message, 'error');
    }
  });

  $('btnDeleteNovel').addEventListener('click', async () => {
    if (!selectedNovelId) return;
    if (!confirm('Bạn có chắc muốn xóa hồ sơ truyện này không?')) return;
    await sendBg(ACTIONS.DELETE_NOVEL, { novelId: selectedNovelId });
    selectedNovelId = null;
    await loadAll();
  });

  $('btnSaveAdvanced').addEventListener('click', async () => {
    const batchCharLimit = Math.max(600, Math.min(4500, Number($('advBatchChars').value) || 1600));
    const customInstructions = $('advCustomPrompt').value.trim();
    await sendBg(ACTIONS.SAVE_SETTINGS, { batchCharLimit, customInstructions });
    setMsg($('advMsg'), '✓ Đã lưu cài đặt nâng cao.', 'ok');
  });

  $('btnOptSaveCustomTts')?.addEventListener('click', async () => {
    try {
      const url = $('optCustomTtsUrl')?.value.trim() || '';
      if (url && !/^https?:\/\/.+/i.test(url)) {
        setMsg($('optCustomTtsMsg'), 'URL phải bắt đầu bằng http:// hoặc https://', 'error');
        return;
      }
      await sendBg(ACTIONS.SAVE_SETTINGS, {
        customTtsUrl: url,
        customTtsVoice: $('optCustomTtsVoice')?.value.trim() || '',
        customTtsModel: $('optCustomTtsModel')?.value.trim() || 'vieneu-tts',
        customTtsApiKey: $('optCustomTtsApiKey')?.value.trim() || ''
      });
      await loadAll();
      setMsg(
        $('optCustomTtsMsg'),
        url ? '✓ Đã lưu cấu hình VieNeu / Custom TTS!' : '✓ Đã tắt Custom TTS — dùng server VieNeu mặc định.',
        'ok'
      );
    } catch (err) {
      setMsg($('optCustomTtsMsg'), err.message, 'error');
    }
  });

  $('btnOptTestCustomTts')?.addEventListener('click', async () => {
    const url = $('optCustomTtsUrl')?.value.trim() || '';
    if (!/^https?:\/\/.+/i.test(url)) {
      setMsg($('optCustomTtsMsg'), 'Hãy nhập URL Custom TTS (VD: http://127.0.0.1:8000/v1/audio/speech).', 'error');
      return;
    }
    setMsg($('optCustomTtsMsg'), '⏳ Đang gọi Custom TTS tạo mẫu âm thanh...');
    try {
      const data = await sendBg(ACTIONS.TTS_SYNTHESIZE, {
        text: 'Đôi tai dài và nhọn hoắt khẽ rung lên trong gió đêm, ánh mắt sắc lạnh nhìn thẳng về phía trước.',
        customTtsUrl: url,
        customTtsVoice: $('optCustomTtsVoice')?.value.trim() || '',
        customTtsModel: $('optCustomTtsModel')?.value.trim() || 'vieneu-tts',
        customTtsApiKey: $('optCustomTtsApiKey')?.value.trim() || '',
        testOnly: true
      });
      if (!data?.audioDataUrl) {
        setMsg($('optCustomTtsMsg'), 'Server không trả về dữ liệu âm thanh.', 'error');
        return;
      }
      const audio = new Audio(data.audioDataUrl);
      await audio.play();
      setMsg($('optCustomTtsMsg'), `✓ Kết nối thành công (${data.voice || 'Custom TTS'})! Đang phát thử...`, 'ok');
    } catch (err) {
      setMsg($('optCustomTtsMsg'), err.message || 'Không kết nối được Custom TTS.', 'error');
    }
  });

  $('btnExportJson').addEventListener('click', () => {
    const blob = new Blob([JSON.stringify({ novels: state.novels }, null, 2)], {
      type: 'application/json'
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `novellens-profiles-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  });

  $('btnImportJson').addEventListener('click', () => {
    $('fileImportInput').click();
  });

  $('fileImportInput').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const list = Array.isArray(parsed) ? parsed : parsed.novels;
      if (!Array.isArray(list)) throw new Error('File JSON không đúng định dạng NovelLens.');
      for (const n of list) {
        await sendBg(ACTIONS.SAVE_NOVEL, { novel: n });
      }
      setMsg($('researchMsg'), `✓ Đã nhập ${list.length} hồ sơ truyện!`, 'ok');
      await loadAll();
    } catch (err) {
      setMsg($('researchMsg'), `Lỗi nhập file: ${err.message}`, 'error');
    } finally {
      e.target.value = '';
    }
  });

  accountView.wire();
  serverView.wire();
  historyView.wire();
  libraryView.wire();

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName === 'local' && (changes[STORAGE_KEYS.AUTH_SESSIONS] || changes[STORAGE_KEYS.SETTINGS])) {
      loadAll().catch(() => {});
    }
  });
}

wireEvents();
const initialHash = window.location.hash.replace(/^#/, '');
loadAll()
  .then(() => {
    navigateTo(initialHash || 'profiles', { updateHash: false });
  })
  .catch((err) => setMsg($('researchMsg'), err.message, 'error'));
