/**
 * NovelLens AI — Shadow DOM Floating Reader Toolbar & Selection Translation Card.
 * Isolated via Shadow DOM so host website CSS never breaks the controls.
 */
(() => {
  window.NovelLens = window.NovelLens || {};

  let hostEl = null;
  let shadow = null;
  let collapsed = true; // Starts as a sleek discreet edge pill until hovered/clicked
  let callbacks = {};
  let state = {
    novelTitle: '',
    displayMode: 'replace',
    autoPullBack: true,
    status: 'idle', // idle | translating | translated | error
    progressText: '',
    errorText: '',
    resumeInfo: null, // Phase 2 Member-only: { lastPageIndex, storyType } | null
    showTtsPanel: false,
    ttsPicking: false,
    ttsAutoNextChapter: false,
    zenReaderOpen: false,
    customTts: { enabled: false, voice: '' },
    bgm: { theme: 'off', volume: 18, customUrl: '' },
    tts: {
      playing: false,
      paused: false,
      loading: false,
      index: 0,
      total: 0,
      voice: 'vieneu:Ngọc Huyền',
      roleMode: 'single',
      dialogueVoice: 'vieneu:Hải Đăng',
      rate: 1.15,
      voiceVolume: 100,
      engineUsed: 'vieneu-gpu',
      sleepTimer: { mode: 'off', remainingMs: 0, label: '' }
    }
  };

  const TOOLBAR_CSS = `
    :host {
      all: initial;
      font-family: "Be Vietnam Pro", "Inter", system-ui, -apple-system, sans-serif;
    }
    .nl-dock {
      position: fixed;
      right: 18px;
      bottom: 22px;
      z-index: 2147483646;
      display: flex;
      flex-direction: column;
      align-items: flex-end;
      gap: 8px;
    }
    .nl-pill {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      background: #1c1917;
      color: #fafaf9;
      border: 1px solid rgba(245, 158, 11, 0.45);
      border-radius: 999px;
      padding: 8px 14px;
      font-size: 13px;
      font-weight: 600;
      cursor: pointer;
      box-shadow: 0 8px 24px rgba(0, 0, 0, 0.28);
      transition: transform 0.16s ease, box-shadow 0.16s ease, border-color 0.16s ease;
    }
    .nl-pill:hover {
      transform: translateY(-1px);
      border-color: #f59e0b;
      box-shadow: 0 12px 28px rgba(0, 0, 0, 0.34);
    }
    .nl-resume-pill {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      background: rgba(217, 119, 6, 0.92);
      color: #1c1917;
      border: 1px solid #fde68a;
      border-radius: 999px;
      padding: 6px 12px;
      font-size: 12px;
      font-weight: 700;
      cursor: pointer;
      box-shadow: 0 8px 20px rgba(0, 0, 0, 0.32);
      transition: transform 0.15s ease, opacity 0.15s ease;
    }
    .nl-resume-pill:hover {
      transform: translateY(-1px);
      background: #f59e0b;
    }
    .nl-dot {
      width: 8px;
      height: 8px;
      border-radius: 50%;
      background: #f59e0b;
    }
    .nl-dot.translating {
      background: #38bdf8;
      animation: nlPulse 1s infinite;
    }
    .nl-dot.translated {
      background: #22c55e;
    }
    .nl-dot.error {
      background: #ef4444;
    }
    @keyframes nlPulse {
      0%, 100% { opacity: 1; transform: scale(1); }
      50% { opacity: 0.45; transform: scale(1.25); }
    }
    .nl-panel {
      background: rgba(24, 24, 27, 0.96);
      backdrop-filter: blur(12px);
      color: #fafaf9;
      border: 1px solid rgba(255, 255, 255, 0.12);
      border-radius: 14px;
      padding: 12px;
      width: 316px;
      box-shadow: 0 16px 40px rgba(0, 0, 0, 0.42);
      display: flex;
      flex-direction: column;
      gap: 9px;
    }
    .nl-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }
    .nl-brand {
      display: flex;
      align-items: center;
      gap: 7px;
      font-size: 13px;
      font-weight: 700;
      color: #fde68a;
    }
    .nl-close-btn {
      background: transparent;
      border: none;
      color: #a8a29e;
      cursor: pointer;
      font-size: 16px;
      line-height: 1;
      padding: 4px;
      border-radius: 6px;
    }
    .nl-close-btn:hover {
      color: #fff;
      background: rgba(255,255,255,0.08);
    }
    .nl-novel-badge {
      background: rgba(245, 158, 11, 0.12);
      border: 1px solid rgba(245, 158, 11, 0.28);
      color: #fef3c7;
      border-radius: 8px;
      padding: 6px 9px;
      font-size: 12px;
      line-height: 1.4;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .nl-novel-badge.empty {
      background: rgba(255, 255, 255, 0.05);
      border-color: rgba(255, 255, 255, 0.1);
      color: #a8a29e;
    }
    .nl-btn-row {
      display: flex;
      gap: 6px;
    }
    .nl-btn {
      flex: 1;
      border: 1px solid rgba(255, 255, 255, 0.12);
      background: rgba(255, 255, 255, 0.06);
      color: #fafaf9;
      padding: 7px 8px;
      border-radius: 8px;
      font-size: 11.5px;
      font-weight: 600;
      white-space: nowrap;
      cursor: pointer;
      transition: background 0.15s ease, border-color 0.15s ease;
    }
    .nl-btn:hover {
      background: rgba(255, 255, 255, 0.12);
    }
    .nl-btn.primary {
      background: linear-gradient(135deg, #d97706, #b45309);
      border-color: #f59e0b;
      color: #fff;
    }
    .nl-btn.primary:hover {
      background: linear-gradient(135deg, #f59e0b, #d97706);
    }
    .nl-btn.danger {
      background: rgba(239, 68, 68, 0.18);
      border-color: rgba(239, 68, 68, 0.5);
      color: #fecaca;
    }
    .nl-btn.active {
      background: rgba(245, 158, 11, 0.22);
      border-color: #f59e0b;
      color: #fde68a;
    }
    .nl-status {
      font-size: 11.5px;
      color: #d6d3d1;
      line-height: 1.4;
    }
    .nl-status.error {
      color: #fca5a5;
    }
    .nl-modal {
      position: fixed;
      right: 18px;
      bottom: 76px;
      width: 340px;
      max-height: 60vh;
      overflow-y: auto;
      background: #18181b;
      color: #fafaf9;
      border: 1px solid rgba(245, 158, 11, 0.45);
      border-radius: 14px;
      padding: 14px;
      box-shadow: 0 20px 48px rgba(0, 0, 0, 0.5);
      z-index: 2147483647;
    }
    .nl-modal-title {
      font-size: 12px;
      font-weight: 700;
      color: #fde68a;
      margin-bottom: 8px;
      display: flex;
      justify-content: space-between;
      align-items: center;
    }
    .nl-modal-body {
      font-size: 13.5px;
      line-height: 1.65;
      color: #f5f5f4;
      white-space: pre-wrap;
    }
  `;

  function ensureMounted() {
    if (hostEl && hostEl.isConnected) return;
    hostEl = document.createElement('div');
    hostEl.id = 'novellens-toolbar-host';
    shadow = hostEl.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = TOOLBAR_CSS;
    shadow.appendChild(style);

    const container = document.createElement('div');
    container.className = 'nl-dock';
    shadow.appendChild(container);

    document.documentElement.appendChild(hostEl);
  }

  function render() {
    if (!shadow) return;
    const dock = shadow.querySelector('.nl-dock');
    if (!dock) return;
    dock.textContent = '';

    if (collapsed) {
      // Phase 2 Member-only quick resume pill (strictly absent in Guest Mode)
      if (state.resumeInfo && Number(state.resumeInfo.lastPageIndex) > 0) {
        const unit = state.resumeInfo.storyType === 'manga' ? 'ảnh' : 'đoạn';
        const num = Number(state.resumeInfo.lastPageIndex) + 1;
        const resumeBtn = document.createElement('button');
        resumeBtn.className = 'nl-resume-pill';
        resumeBtn.textContent = `🔖 Tiếp tục ${unit} #${num}`;
        resumeBtn.title = `Nhảy tới vị trí đọc dở gần nhất (${unit} #${num})`;
        resumeBtn.addEventListener('click', () => {
          const info = state.resumeInfo;
          state.resumeInfo = null;
          render();
          callbacks.onResumePosition?.(info);
        });
        dock.appendChild(resumeBtn);
      }

      const pill = document.createElement('button');
      pill.className = 'nl-pill';
      pill.title = 'Mở thanh công cụ dịch Light Novel (NovelLens AI)';

      const dot = document.createElement('span');
      dot.className = `nl-dot ${state.status}`;
      pill.appendChild(dot);

      const label = document.createElement('span');
      if (state.status === 'translating') {
        label.textContent = state.progressText || 'Đang dịch...';
      } else if (state.status === 'translated') {
        label.textContent = 'NovelLens ✓';
      } else {
        label.textContent = 'NovelLens AI';
      }
      pill.appendChild(label);

      pill.addEventListener('click', () => {
        collapsed = false;
        render();
      });
      dock.appendChild(pill);
      return;
    }

    const panel = document.createElement('div');
    panel.className = 'nl-panel';

    // Header
    const header = document.createElement('div');
    header.className = 'nl-header';
    const brand = document.createElement('div');
    brand.className = 'nl-brand';
    const dot = document.createElement('span');
    dot.className = `nl-dot ${state.status}`;
    brand.appendChild(dot);
    const brandText = document.createElement('span');
    brandText.textContent = 'NovelLens AI';
    brand.appendChild(brandText);

    const closeBtn = document.createElement('button');
    closeBtn.className = 'nl-close-btn';
    closeBtn.textContent = '—';
    closeBtn.title = 'Thu gọn';
    closeBtn.addEventListener('click', () => {
      collapsed = true;
      render();
    });
    header.append(brand, closeBtn);
    panel.appendChild(header);

    // Active novel badge
    const badge = document.createElement('div');
    badge.className = `nl-novel-badge${state.novelTitle ? '' : ' empty'}`;
    badge.textContent = state.novelTitle
      ? `📖 ${state.novelTitle}`
      : 'Chưa gắn truyện (mở icon tiện ích để tìm ngữ cảnh)';
    badge.title = badge.textContent;
    panel.appendChild(badge);

    // Phase 2 Member-only quick resume action inside expanded panel
    if (state.resumeInfo && Number(state.resumeInfo.lastPageIndex) > 0) {
      const unit = state.resumeInfo.storyType === 'manga' ? 'ảnh' : 'đoạn';
      const num = Number(state.resumeInfo.lastPageIndex) + 1;
      const resumeRow = document.createElement('button');
      resumeRow.className = 'nl-btn active';
      resumeRow.textContent = `🔖 Tiếp tục vị trí cũ (${unit} #${num})`;
      resumeRow.addEventListener('click', () => {
        const info = state.resumeInfo;
        state.resumeInfo = null;
        render();
        callbacks.onResumePosition?.(info);
      });
      panel.appendChild(resumeRow);
    }

    // Primary action row: Dịch với Gemini (0 API) + Đắp về toggle + dropdown arrow for API
    const ultraRow = document.createElement('div');
    ultraRow.className = 'nl-btn-row';
    const ultraBtn = document.createElement('button');
    ultraBtn.className = 'nl-btn primary';
    ultraBtn.textContent = '💎 Dịch Gemini';
    ultraBtn.title = 'Dịch cả chương qua Gemini Web (Free/Pro/Ultra — 0 tốn quota API)';
    ultraBtn.addEventListener('click', () => callbacks.onSendGeminiUltra?.({}));

    const pullBtn = document.createElement('button');
    pullBtn.className = `nl-btn${state.autoPullBack ? ' active' : ''}`;
    pullBtn.style.flex = '0 0 auto';
    pullBtn.textContent = 'Đắp về';
    pullBtn.title = state.autoPullBack
      ? 'Đang BẬT tự động đắp bản dịch từ Gemini lên trang (bấm để tắt)'
      : 'Đang TẮT tự động đắp bản dịch lên trang (bấm để bật)';
    pullBtn.addEventListener('click', () => callbacks.onToggleAutoPullBack?.(!state.autoPullBack));

    const pullManualBtn = document.createElement('button');
    pullManualBtn.className = 'nl-btn';
    pullManualBtn.style.flex = '0 0 auto';
    pullManualBtn.textContent = '⬇ Đắp ngay';
    pullManualBtn.title = 'Kéo bản dịch từ tab Gemini đang mở và đắp ngay lên trang';
    pullManualBtn.addEventListener('click', () => callbacks.onPullManual?.());

    const moreBtn = document.createElement('button');
    moreBtn.className = 'nl-btn';
    moreBtn.style.flex = '0 0 auto';
    moreBtn.style.padding = '8px 9px';
    moreBtn.textContent = state.showApiMenu ? '▴' : '▾';
    moreBtn.title = 'Hiện tùy chọn Dịch với API';
    moreBtn.addEventListener('click', () => {
      state.showApiMenu = !state.showApiMenu;
      render();
    });

    ultraRow.append(ultraBtn, pullBtn, pullManualBtn, moreBtn);
    panel.appendChild(ultraRow);

    // Collapsible API translation row (or stop/restore controls when active)
    if (state.showApiMenu || state.status === 'translating' || state.status === 'translated') {
      const apiRow = document.createElement('div');
      apiRow.className = 'nl-btn-row';
      if (state.status === 'translating') {
        const stopBtn = document.createElement('button');
        stopBtn.className = 'nl-btn danger';
        stopBtn.textContent = 'Dừng dịch';
        stopBtn.addEventListener('click', () => callbacks.onStop?.());
        apiRow.appendChild(stopBtn);
      } else if (state.status === 'translated') {
        const restoreBtn = document.createElement('button');
        restoreBtn.className = 'nl-btn';
        restoreBtn.textContent = 'Xem bản gốc';
        restoreBtn.addEventListener('click', () => callbacks.onRestore?.());
        apiRow.appendChild(restoreBtn);

        if (state.showApiMenu) {
          const apiBtn = document.createElement('button');
          apiBtn.className = 'nl-btn';
          apiBtn.textContent = '✨ Dịch với API';
          apiBtn.addEventListener('click', () => callbacks.onTranslate?.({ forceFresh: true }));
          apiRow.appendChild(apiBtn);
        }
      } else {
        const apiBtn = document.createElement('button');
        apiBtn.className = 'nl-btn';
        apiBtn.textContent = '✨ Dịch với API';
        apiBtn.title = 'Dịch với API nhanh và chính xác hơn nhưng cần gắn API Key trong Cài đặt';
        apiBtn.addEventListener('click', () => callbacks.onTranslate?.({}));
        apiRow.appendChild(apiBtn);
      }
      panel.appendChild(apiRow);
    }

    // Mode switch & Picker row
    const modeRow = document.createElement('div');
    modeRow.className = 'nl-btn-row';

    const replaceBtn = document.createElement('button');
    replaceBtn.className = `nl-btn${state.displayMode === 'replace' ? ' active' : ''}`;
    replaceBtn.textContent = 'Thay thế';
    replaceBtn.addEventListener('click', () => callbacks.onChangeMode?.('replace'));

    const bilingualBtn = document.createElement('button');
    bilingualBtn.className = `nl-btn${state.displayMode === 'bilingual' ? ' active' : ''}`;
    bilingualBtn.textContent = 'Song ngữ';
    bilingualBtn.addEventListener('click', () => callbacks.onChangeMode?.('bilingual'));

    const pickBtn = document.createElement('button');
    pickBtn.className = 'nl-btn';
    pickBtn.textContent = 'Chọn vùng';
    pickBtn.title = 'Chọn thủ công khung chứa nội dung chương truyện';
    pickBtn.addEventListener('click', () => callbacks.onPickRegion?.());

    const zenBtn = document.createElement('button');
    zenBtn.className = `nl-btn${state.zenReaderOpen ? ' active' : ''}`;
    zenBtn.style.flex = '0 0 auto';
    zenBtn.textContent = '📖';
    zenBtn.title = state.zenReaderOpen ? 'Thoát chế độ Đọc Sạch' : 'Bật chế độ Đọc Sạch (Zen Reader — ẩn quảng cáo)';
    zenBtn.addEventListener('click', () => callbacks.onToggleZenReader?.());

    const ttsToggleBtn = document.createElement('button');
    const ttsActive = Boolean(state.tts?.playing);
    ttsToggleBtn.className = `nl-btn${state.showTtsPanel || ttsActive ? ' active' : ''}`;
    ttsToggleBtn.style.flex = '0 0 auto';
    ttsToggleBtn.textContent = ttsActive ? (state.tts?.paused ? '🔇' : '🔊') : '🔊';
    ttsToggleBtn.title = 'Nghe đọc chương bằng giọng AI (Review truyện/phim)';
    ttsToggleBtn.addEventListener('click', () => {
      state.showTtsPanel = !state.showTtsPanel;
      render();
    });

    modeRow.append(replaceBtn, bilingualBtn, pickBtn, zenBtn, ttsToggleBtn);
    panel.appendChild(modeRow);

    // Compact AI Voice Reader (TTS) Mini-Player
    if (state.showTtsPanel || ttsActive) {
      const ttsBox = document.createElement('div');
      ttsBox.style.cssText =
        'margin-top:8px;padding:8px;border-radius:8px;background:rgba(255,255,255,0.04);border:1px solid rgba(255,255,255,0.08);display:flex;flex-direction:column;gap:6px;';

      const ctrlRow = document.createElement('div');
      ctrlRow.className = 'nl-btn-row';

      const playBtn = document.createElement('button');
      playBtn.className = 'nl-btn nl-btn-primary';
      const resumeIdx = Number(state.tts?.resumeIndex || 0);
      const resumeTotal = Number(state.tts?.resumeTotal || 0);
      playBtn.textContent = !ttsActive
        ? resumeIdx > 0
          ? `▶ Đọc tiếp (${resumeIdx + 1}${resumeTotal > 0 ? `/${resumeTotal}` : ''})`
          : '▶ Nghe đọc'
        : state.tts.paused
          ? '▶ Tiếp tục'
          : '⏸ Tạm dừng';
      playBtn.addEventListener('click', () => callbacks.onTtsTogglePlay?.());

      const pickTtsBtn = document.createElement('button');
      pickTtsBtn.className = `nl-btn${state.ttsPicking ? ' active' : ''}`;
      pickTtsBtn.style.flex = '0 0 auto';
      pickTtsBtn.textContent = '🎯';
      pickTtsBtn.title = state.ttsPicking
        ? 'Đang chọn đoạn đọc — bấm vào câu bất kỳ trên trang (hoặc Esc để hủy)'
        : 'Chọn đoạn/câu trên trang để bắt đầu đọc từ đó';
      pickTtsBtn.addEventListener('click', () => callbacks.onTtsPickStart?.());

      const prevBtn = document.createElement('button');
      prevBtn.className = 'nl-btn';
      prevBtn.style.flex = '0 0 auto';
      prevBtn.textContent = '⏮';
      prevBtn.title = 'Đoạn trước';
      prevBtn.addEventListener('click', () => callbacks.onTtsPrev?.());

      const nextBtn = document.createElement('button');
      nextBtn.className = 'nl-btn';
      nextBtn.style.flex = '0 0 auto';
      nextBtn.textContent = '⏭';
      nextBtn.title = 'Đoạn sau';
      nextBtn.addEventListener('click', () => callbacks.onTtsNext?.());

      const stopBtn = document.createElement('button');
      stopBtn.className = 'nl-btn';
      stopBtn.style.flex = '0 0 auto';
      stopBtn.textContent = '⏹';
      stopBtn.title = ttsActive
        ? 'Dừng đọc (giữ vị trí đang đọc)'
        : resumeIdx > 0
          ? 'Đặt lại về đoạn đầu tiên'
          : 'Dừng đọc';
      stopBtn.addEventListener('click', () => callbacks.onTtsStop?.());

      ctrlRow.append(playBtn, pickTtsBtn, prevBtn, nextBtn, stopBtn);

      const optRow = document.createElement('div');
      optRow.className = 'nl-btn-row';

      const voiceSel = document.createElement('select');
      voiceSel.style.cssText =
        'flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;background:#1e1b18;color:#f5ede0;border:1px solid rgba(255,255,255,0.14);border-radius:6px;padding:4px 6px;font-size:11px;';
      const voiceGroups = [
        ...(state.customTts?.enabled
          ? [
              {
                label: '★ Đã lưu trong Cài đặt',
                options: [
                  {
                    id: 'custom',
                    label: state.customTts.voice
                      ? `🎙 VieNeu: ${state.customTts.voice}`
                      : '🎙 VieNeu / Custom TTS'
                  }
                ]
              }
            ]
          : []),
        {
          label: "★ VieNeu — Editor's pick",
          options: [
            { id: 'vieneu:Ngọc Huyền', label: '🎙 Ngọc Huyền (Nữ • Bắc)' },
            { id: 'vieneu:Hải Đăng', label: '🎙 Hải Đăng (Nam • Bắc)' },
            { id: 'vieneu:Adam bựa', label: '🎙 Adam bựa (Nam • Bắc)' },
            { id: 'vieneu:Trúc Ly', label: '🎙 Trúc Ly (Nữ • Bắc)' },
            { id: 'vieneu:Thiện Minh', label: '🎙 Thiện Minh (Nam • Bắc)' },
            { id: 'vieneu:Mai Anh 1', label: '🎙 Mai Anh 1 (Nữ • Bắc)' },
            { id: 'vieneu:Thùy Dung', label: '🎙 Thùy Dung (Nữ • Nam)' },
            { id: 'vieneu:Thiền Tâm Đức', label: '🎙 Thiền Tâm Đức (Nam • Bắc)' },
            { id: 'vieneu:Quang Sơn', label: '🎙 Quang Sơn (Nam • Trung)' },
            { id: 'vieneu:Ngọc Trân', label: '🎙 Ngọc Trân (Nữ • Trung)' }
          ]
        },
        {
          label: '🎙 VieNeu — Giọng nổi bật & GPU',
          options: [
            { id: 'vieneu:Adam', label: '🎙 Adam (Nam • Nam)' },
            { id: 'vieneu:Đoan Trang', label: '🎙 Đoan Trang (Nữ • Bắc)' },
            { id: 'vieneu:Đức Trí', label: '🎙 Đức Trí (Nam • Nam)' },
            { id: 'vieneu:Kim Thanh', label: '🎙 Kim Thanh (Nữ • Nam)' },
            { id: 'vieneu:Minh Đức', label: '🎙 Minh Đức (Nam • Bắc)' },
            { id: 'vieneu:Minh Triết', label: '🎙 Minh Triết (Nam • Nam)' },
            { id: 'vieneu:Bình', label: '🎙 Bình (GPU • Nam Bắc)' },
            { id: 'vieneu:Tuyên', label: '🎙 Tuyên (GPU • Nam Trầm)' },
            { id: 'vieneu:Ngọc', label: '🎙 Ngọc (GPU • Nữ Bắc)' },
            { id: 'vieneu:Ly', label: '🎙 Ly (GPU • Nữ Nam)' }
          ]
        },
        {
          label: '🔊 Dự phòng (AI / Trình duyệt)',
          options: [
            { id: 'vi-VN-NamMinhNeural', label: '🎙 Nam Minh (Review)' },
            { id: 'vi-VN-HoaiMyNeural', label: '🎙 Hoài My (Review)' },
            { id: 'browser', label: '🔊 Trình duyệt (0 server)' }
          ]
        }
      ];
      const activeVoice = state.tts?.voice || 'vieneu:Ngọc Huyền';
      for (const grp of voiceGroups) {
        const og = document.createElement('optgroup');
        og.label = grp.label;
        for (const optDef of grp.options) {
          const o = document.createElement('option');
          o.value = optDef.id;
          o.textContent = optDef.label;
          if (activeVoice === optDef.id) o.selected = true;
          og.appendChild(o);
        }
        voiceSel.appendChild(og);
      }
      voiceSel.addEventListener('change', () => callbacks.onTtsVoiceChange?.(voiceSel.value));

      const rateSel = document.createElement('select');
      rateSel.style.cssText =
        'width:64px;background:#1e1b18;color:#f5ede0;border:1px solid rgba(255,255,255,0.14);border-radius:6px;padding:4px 4px;font-size:11px;';
      for (const r of [0.9, 1.0, 1.15, 1.3, 1.5]) {
        const o = document.createElement('option');
        o.value = String(r);
        o.textContent = `${r}x`;
        if (Math.abs((state.tts?.rate || 1.15) - r) < 0.03) o.selected = true;
        rateSel.appendChild(o);
      }
      rateSel.addEventListener('change', () => callbacks.onTtsRateChange?.(Number(rateSel.value)));

      optRow.append(voiceSel, rateSel);

      // Role Mode row (v2.4.2): 1 vai (Single) vs Phân vai (Narration + Dialogue)
      const roleRow = document.createElement('div');
      roleRow.className = 'nl-btn-row';
      roleRow.style.alignItems = 'center';

      const activeRoleMode = state.tts?.roleMode === 'dialogue' ? 'dialogue' : 'single';
      const roleFlex = activeRoleMode === 'dialogue' ? '0 0 auto' : '1';
      const singleRoleBtn = document.createElement('button');
      singleRoleBtn.className = `nl-btn${activeRoleMode === 'single' ? ' active' : ''}`;
      singleRoleBtn.style.cssText = `flex:${roleFlex};font-size:11px;padding:5px 8px;`;
      singleRoleBtn.textContent = '🎙 1 vai';
      singleRoleBtn.title = 'Đọc toàn bộ chương bằng 1 giọng duy nhất';
      singleRoleBtn.addEventListener('click', () => callbacks.onTtsRoleModeChange?.('single'));

      const dialogueRoleBtn = document.createElement('button');
      dialogueRoleBtn.className = `nl-btn${activeRoleMode === 'dialogue' ? ' active' : ''}`;
      dialogueRoleBtn.style.cssText = `flex:${roleFlex};font-size:11px;padding:5px 8px;`;
      dialogueRoleBtn.textContent = '🎭 Phân vai';
      dialogueRoleBtn.title = 'Tự tách lời dẫn chuyện và lời thoại trong ngoặc kép để đọc bằng 2 giọng khác nhau';
      dialogueRoleBtn.addEventListener('click', () => callbacks.onTtsRoleModeChange?.('dialogue'));

      roleRow.append(singleRoleBtn, dialogueRoleBtn);

      if (activeRoleMode === 'dialogue') {
        const dlgVoiceSel = document.createElement('select');
        dlgVoiceSel.style.cssText =
          'flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;background:#1e1b18;color:#f5ede0;border:1px solid rgba(245,158,11,0.38);border-radius:6px;padding:4px 5px;font-size:11px;';
        dlgVoiceSel.title = 'Giọng đọc riêng cho lời thoại nhân vật ("...")';
        const activeDlgVoice = state.tts?.dialogueVoice || 'vieneu:Hải Đăng';
        const dlgVoices = [
          { id: 'vieneu:Hải Đăng', label: '💬 Thoại: Hải Đăng (Nam)' },
          { id: 'vieneu:Bình', label: '💬 Thoại: Bình (GPU Nam)' },
          { id: 'vieneu:Tuyên', label: '💬 Thoại: Tuyên (GPU Trầm)' },
          { id: 'vieneu:Thiện Minh', label: '💬 Thoại: Thiện Minh (Nam)' },
          { id: 'vieneu:Ngọc Huyền', label: '💬 Thoại: Ngọc Huyền (Nữ)' },
          { id: 'vieneu:Ngọc', label: '💬 Thoại: Ngọc (GPU Nữ)' },
          { id: 'vieneu:Trúc Ly', label: '💬 Thoại: Trúc Ly (Nữ)' },
          { id: 'vieneu:Ly', label: '💬 Thoại: Ly (GPU Nam Bộ)' },
          { id: 'vi-VN-NamMinhNeural', label: '💬 Thoại: Nam Minh (Edge)' },
          { id: 'vi-VN-HoaiMyNeural', label: '💬 Thoại: Hoài My (Edge)' }
        ];
        for (const dv of dlgVoices) {
          const o = document.createElement('option');
          o.value = dv.id;
          o.textContent = dv.label;
          if (activeDlgVoice === dv.id) o.selected = true;
          dlgVoiceSel.appendChild(o);
        }
        dlgVoiceSel.addEventListener('change', () => callbacks.onTtsDialogueVoiceChange?.(dlgVoiceSel.value));
        roleRow.appendChild(dlgVoiceSel);
      }

      // Voice Volume Slider Row
      const voiceVolRow = document.createElement('div');
      voiceVolRow.className = 'nl-btn-row';
      voiceVolRow.style.alignItems = 'center';

      const voiceVolTitle = document.createElement('span');
      voiceVolTitle.style.cssText = 'font-size:11px;color:#d6cbb8;white-space:nowrap;';
      voiceVolTitle.textContent = '🔊 Giọng đọc';

      const voiceVolSlider = document.createElement('input');
      voiceVolSlider.type = 'range';
      voiceVolSlider.min = '0';
      voiceVolSlider.max = '100';
      voiceVolSlider.value = String(state.tts?.voiceVolume ?? 100);
      voiceVolSlider.title = 'Âm lượng giọng đọc';
      voiceVolSlider.style.cssText = 'flex:1;accent-color:#f59e0b;cursor:pointer;';

      const voiceVolLabel = document.createElement('span');
      voiceVolLabel.style.cssText = 'font-size:10px;color:#d6cbb8;width:30px;text-align:right;';
      voiceVolLabel.textContent = `${state.tts?.voiceVolume ?? 100}%`;

      voiceVolSlider.addEventListener('input', () => {
        voiceVolLabel.textContent = `${voiceVolSlider.value}%`;
        callbacks.onTtsVoiceVolumeChange?.(Number(voiceVolSlider.value), false);
      });
      voiceVolSlider.addEventListener('change', () => {
        callbacks.onTtsVoiceVolumeChange?.(Number(voiceVolSlider.value), true);
      });

      voiceVolRow.append(voiceVolTitle, voiceVolSlider, voiceVolLabel);

      // Compact Background Theme Music row
      const bgmRow = document.createElement('div');
      bgmRow.className = 'nl-btn-row';
      bgmRow.style.alignItems = 'center';

      const bgmSel = document.createElement('select');
      bgmSel.style.cssText =
        'flex:1;background:#1e1b18;color:#f5ede0;border:1px solid rgba(255,255,255,0.14);border-radius:6px;padding:4px 6px;font-size:11px;';
      const bgmOptions = [
        { id: 'off', label: '🔇 Tắt nhạc nền' },
        { id: 'review-chill', label: '🎬 Nhạc: Review Phim' },
        { id: 'cinematic', label: '⚔️ Nhạc: Kịch tính' },
        { id: 'ancient', label: '🏮 Nhạc: Cổ phong' },
        ...(state.bgm?.customUrl ? [{ id: 'custom', label: '🎵 Nhạc riêng (MP3)' }] : [])
      ];
      const activeBgm = state.bgm?.theme || 'off';
      for (const bOpt of bgmOptions) {
        const o = document.createElement('option');
        o.value = bOpt.id;
        o.textContent = bOpt.label;
        if (activeBgm === bOpt.id) o.selected = true;
        bgmSel.appendChild(o);
      }
      bgmSel.addEventListener('change', () => callbacks.onTtsBgmThemeChange?.(bgmSel.value));

      const bgmVol = document.createElement('input');
      bgmVol.type = 'range';
      bgmVol.min = '0';
      bgmVol.max = '60';
      bgmVol.value = String(state.bgm?.volume ?? 18);
      bgmVol.title = 'Âm lượng nhạc nền';
      bgmVol.style.cssText = 'width:58px;accent-color:#f59e0b;cursor:pointer;';

      const bgmVolLabel = document.createElement('span');
      bgmVolLabel.style.cssText = 'font-size:10px;color:#d6cbb8;width:28px;text-align:right;';
      bgmVolLabel.textContent = `${state.bgm?.volume ?? 18}%`;

      bgmVol.addEventListener('input', () => {
        bgmVolLabel.textContent = `${bgmVol.value}%`;
        callbacks.onTtsBgmVolumeChange?.(Number(bgmVol.value), false);
      });
      bgmVol.addEventListener('change', () => {
        callbacks.onTtsBgmVolumeChange?.(Number(bgmVol.value), true);
      });

      bgmRow.append(bgmSel, bgmVol, bgmVolLabel);

      // Hands-Free Audiobook row (v2.4.1): Auto-Next Chapter toggle + Sleep Timer
      const handsFreeRow = document.createElement('div');
      handsFreeRow.className = 'nl-btn-row';
      handsFreeRow.style.alignItems = 'center';

      const autoNextBtn = document.createElement('button');
      autoNextBtn.className = `nl-btn${state.ttsAutoNextChapter ? ' active' : ''}`;
      autoNextBtn.style.cssText = 'flex:1;font-size:11px;padding:5px 8px;white-space:nowrap;';
      autoNextBtn.textContent = state.ttsAutoNextChapter ? '⏭ Tự qua chương: BẬT' : '⏭ Tự qua chương';
      autoNextBtn.title = 'Tự động bấm Chương sau, chờ đắp dịch và đọc nối tiếp khi hết chương';
      autoNextBtn.addEventListener('click', () =>
        callbacks.onTtsAutoNextToggle?.(!state.ttsAutoNextChapter)
      );

      const sleepSel = document.createElement('select');
      sleepSel.style.cssText =
        'width:104px;flex:0 0 auto;background:#1e1b18;color:#f5ede0;border:1px solid rgba(255,255,255,0.14);border-radius:7px;padding:5px 6px;font-size:11px;';
      sleepSel.title = 'Hẹn giờ tự động giảm âm lượng và dừng đọc';
      const activeSleep = state.tts?.sleepTimer?.mode || 'off';
      const sleepOpts = [
        { id: 'off', label: '🌙 Hẹn giờ' },
        { id: '15', label: '🌙 15 phút' },
        { id: '30', label: '🌙 30 phút' },
        { id: '60', label: '🌙 60 phút' },
        { id: 'end-of-chapter', label: '🌙 Hết chương' }
      ];
      for (const sOpt of sleepOpts) {
        const o = document.createElement('option');
        o.value = sOpt.id;
        o.textContent = sOpt.label;
        if (activeSleep === sOpt.id) o.selected = true;
        sleepSel.appendChild(o);
      }
      sleepSel.addEventListener('change', () => callbacks.onTtsSleepTimerChange?.(sleepSel.value));

      handsFreeRow.append(autoNextBtn, sleepSel);

      // Export row: Download MP3 + Export Audiobook Video cleanly on their own balanced line
      const exportRow = document.createElement('div');
      exportRow.className = 'nl-btn-row';
      exportRow.style.alignItems = 'center';

      const dlMp3Btn = document.createElement('button');
      const cachedCnt = Number(state.tts?.cachedAudioCount || 0);
      dlMp3Btn.className = `nl-btn${cachedCnt > 0 ? ' active' : ''}`;
      dlMp3Btn.style.cssText = 'flex:1;font-size:11px;padding:5px 8px;white-space:nowrap;';
      dlMp3Btn.textContent = cachedCnt > 0 ? `⬇ Tải MP3 (${cachedCnt})` : '⬇ Tải MP3';
      dlMp3Btn.title = 'Tải file ghi âm (.mp3) các đoạn đã lưu của chương này (nghe offline không cần RTX)';
      dlMp3Btn.addEventListener('click', () => callbacks.onTtsDownloadMp3?.());

      const exportVidBtn = document.createElement('button');
      exportVidBtn.className = `nl-btn${cachedCnt > 0 ? ' active' : ''}`;
      exportVidBtn.style.cssText = 'flex:1;font-size:11px;padding:5px 8px;white-space:nowrap;';
      exportVidBtn.textContent = '🎬 Xuất Video';
      exportVidBtn.title = 'Xuất video Audiobook (.webm) kèm chữ focus theo từng đoạn âm thanh (0 lưu DB)';
      exportVidBtn.addEventListener('click', () => callbacks.onTtsExportVideo?.());

      const clearCacheBtn = document.createElement('button');
      clearCacheBtn.className = 'nl-btn';
      clearCacheBtn.style.cssText = 'flex:0 0 auto;font-size:11px;padding:5px 8px;white-space:nowrap;';
      clearCacheBtn.textContent = '🗑 Xóa cache';
      clearCacheBtn.title = 'Xóa cache giọng đọc cũ của chương này (Local + R2) để tạo lại giọng mới';
      clearCacheBtn.addEventListener('click', () => callbacks.onTtsClearCache?.());

      exportRow.append(dlMp3Btn, exportVidBtn, clearCacheBtn);
      ttsBox.append(ctrlRow, optRow, roleRow, voiceVolRow, bgmRow, handsFreeRow, exportRow);

      const sleepLabel = state.tts?.sleepTimer?.label || '';
      if (ttsActive && state.tts.total > 0) {
        const info = document.createElement('div');
        info.style.cssText = 'font-size:11px;color:#fcd34d;';
        const eng =
          state.tts.engineUsed === 'audio-cache'
            ? 'Cache Offline (0ms)'
            : state.tts.engineUsed === 'vieneu-gpu'
              ? 'VieNeu GPU (RTX 3050)'
            : state.tts.engineUsed === 'custom-tts'
              ? 'VieNeu / Custom TTS'
              : state.tts.engineUsed === 'gemini'
                ? 'Gemini AI (Cảm xúc)'
                : state.tts.engineUsed === 'google-tts'
                  ? 'Google TTS (Mượt)'
                  : state.tts.engineUsed === 'edge'
                    ? 'Edge Neural'
                    : 'Trình duyệt';
        const sleepSuffix = sleepLabel ? ` • 🌙 ${sleepLabel}` : '';
        info.textContent = state.tts.loading
          ? `⏳ Đang tạo giọng đọc đoạn ${state.tts.index + 1}/${state.tts.total}...${sleepSuffix}`
          : `${state.tts.paused ? '⏸ Tạm dừng' : '🔊 Đang đọc'} đoạn ${state.tts.index + 1}/${state.tts.total} • ${eng}${sleepSuffix}`;
        ttsBox.appendChild(info);

        if (state.tts.engineUsed === 'browser' && state.tts.voice !== 'browser') {
          const tip = document.createElement('div');
          tip.style.cssText = 'font-size:10px;color:#98a2b3;line-height:1.35;';
          tip.textContent = 'Mẹo: Gắn Gemini API Key (miễn phí) trong Cài đặt để bật giọng kể chuyện cảm xúc Nam/Nữ!';
          ttsBox.appendChild(tip);
        }
      } else if (sleepLabel) {
        const sleepInfo = document.createElement('div');
        sleepInfo.style.cssText = 'font-size:11px;color:#fcd34d;';
        sleepInfo.textContent = `🌙 Hẹn giờ tắt đang bật: ${sleepLabel}`;
        ttsBox.appendChild(sleepInfo);
      }

      panel.appendChild(ttsBox);
    }

    // Progress or error feedback
    if (state.errorText) {
      const errEl = document.createElement('div');
      errEl.className = 'nl-status error';
      errEl.textContent = state.errorText;
      panel.appendChild(errEl);
    } else if (state.progressText) {
      const progEl = document.createElement('div');
      progEl.className = 'nl-status';
      progEl.textContent = state.progressText;
      panel.appendChild(progEl);
    }

    dock.appendChild(panel);
  }

  function showSelectionResult(title, bodyText) {
    ensureMounted();
    const old = shadow.querySelector('.nl-modal');
    if (old) old.remove();

    const modal = document.createElement('div');
    modal.className = 'nl-modal';

    const head = document.createElement('div');
    head.className = 'nl-modal-title';
    const titleSpan = document.createElement('span');
    titleSpan.textContent = title;
    const closeBtn = document.createElement('button');
    closeBtn.className = 'nl-close-btn';
    closeBtn.textContent = '✕';
    closeBtn.addEventListener('click', () => modal.remove());
    head.append(titleSpan, closeBtn);

    const body = document.createElement('div');
    body.className = 'nl-modal-body';
    body.textContent = bodyText;

    modal.append(head, body);
    shadow.appendChild(modal);
  }

  function init(cbs = {}) {
    callbacks = cbs;
    ensureMounted();
    render();
  }

  function setVisible(visible) {
    if (!visible) {
      if (hostEl && hostEl.isConnected) hostEl.remove();
      hostEl = null;
      shadow = null;
      return;
    }
    ensureMounted();
    render();
  }

  function update(partialState = {}) {
    state = { ...state, ...partialState };
    if (partialState.expand) {
      collapsed = false;
    }
    render();
  }

  window.NovelLens.Toolbar = {
    init,
    setVisible,
    update,
    showSelectionResult
  };
})();
