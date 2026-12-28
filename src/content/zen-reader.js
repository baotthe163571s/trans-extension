/**
 * NovelLens AI — Zen Reader Mode (Chế độ Đọc Sạch — v2.4.3).
 * Isolated Shadow DOM overlay that removes host website clutter/ads and provides
 * Dark / Sepia / Light themes, adjustable font size, TTS Play, and Next Chapter controls.
 */
(() => {
  window.NovelLens = window.NovelLens || {};
  if (window.NovelLens.ZenReader) return;

  let hostEl = null;
  let shadow = null;
  let open = false;
  let callbacks = {};
  let config = {
    theme: 'sepia', // 'dark' | 'sepia' | 'light'
    fontSize: 19,
    maxWidth: 760
  };
  let currentData = {
    title: '',
    paragraphs: []
  };

  const ZEN_CSS = `
    :host {
      all: initial;
      font-family: "Segoe UI", "Inter", system-ui, -apple-system, Roboto, "Helvetica Neue", Arial, sans-serif;
      -webkit-font-smoothing: antialiased;
      text-rendering: optimizeLegibility;
    }
    .nl-zen-backdrop {
      position: fixed;
      inset: 0;
      z-index: 2147483645;
      overflow-y: auto;
      display: flex;
      flex-direction: column;
      align-items: center;
      transition: background 0.2s ease, color 0.2s ease;
    }
    .nl-zen-backdrop.theme-dark {
      background: #141312;
      color: #e7e2d9;
    }
    .nl-zen-backdrop.theme-sepia {
      background: #f5efe0;
      color: #2c241b;
    }
    .nl-zen-backdrop.theme-light {
      background: #fafafa;
      color: #1c1917;
    }
    .nl-zen-bar {
      position: sticky;
      top: 0;
      width: 100%;
      box-sizing: border-box;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 10px 18px;
      backdrop-filter: blur(10px);
      border-bottom: 1px solid rgba(128, 128, 128, 0.22);
      background: rgba(24, 22, 20, 0.85);
      color: #fafaf9;
      z-index: 2;
    }
    .nl-zen-bar-group {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
    }
    .nl-zen-btn {
      border: 1px solid rgba(255, 255, 255, 0.18);
      background: rgba(255, 255, 255, 0.08);
      color: #fafaf9;
      border-radius: 7px;
      padding: 5px 10px;
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
      font-family: inherit;
    }
    .nl-zen-btn:hover {
      background: rgba(255, 255, 255, 0.16);
    }
    .nl-zen-btn.active {
      background: rgba(245, 158, 11, 0.28);
      border-color: #f59e0b;
      color: #fde68a;
    }
    .nl-zen-article {
      width: 100%;
      box-sizing: border-box;
      padding: 36px 24px 96px;
      line-height: 1.85;
    }
    .nl-zen-title {
      font-size: 1.45em;
      font-weight: 700;
      margin: 0 0 24px;
      line-height: 1.35;
    }
    .nl-zen-para {
      margin: 0 0 1.15em;
      text-align: justify;
      white-space: pre-wrap;
    }
    .nl-zen-footer {
      display: flex;
      justify-content: center;
      gap: 12px;
      margin-top: 32px;
      padding-top: 20px;
      border-top: 1px solid rgba(128, 128, 128, 0.22);
    }
  `;

  function onKeyDown(e) {
    if (e.key === 'Escape' && open) {
      close();
    }
  }

  function render() {
    if (!shadow) return;
    const root = shadow.querySelector('.nl-zen-root');
    if (!root) return;
    root.textContent = '';

    const backdrop = document.createElement('div');
    backdrop.className = `nl-zen-backdrop theme-${config.theme || 'sepia'}`;

    const bar = document.createElement('div');
    bar.className = 'nl-zen-bar';

    const leftGrp = document.createElement('div');
    leftGrp.className = 'nl-zen-bar-group';

    const themes = [
      { id: 'dark', label: '🌙 Tối' },
      { id: 'sepia', label: '📜 Giấy' },
      { id: 'light', label: '☀️ Sáng' }
    ];
    for (const t of themes) {
      const b = document.createElement('button');
      b.className = `nl-zen-btn${config.theme === t.id ? ' active' : ''}`;
      b.textContent = t.label;
      b.addEventListener('click', () => {
        config.theme = t.id;
        callbacks.onConfigChange?.({ ...config });
        render();
      });
      leftGrp.appendChild(b);
    }

    const decFont = document.createElement('button');
    decFont.className = 'nl-zen-btn';
    decFont.textContent = 'A-';
    decFont.addEventListener('click', () => {
      config.fontSize = Math.max(15, (config.fontSize || 19) - 1);
      callbacks.onConfigChange?.({ ...config });
      render();
    });

    const incFont = document.createElement('button');
    incFont.className = 'nl-zen-btn';
    incFont.textContent = 'A+';
    incFont.addEventListener('click', () => {
      config.fontSize = Math.min(28, (config.fontSize || 19) + 1);
      callbacks.onConfigChange?.({ ...config });
      render();
    });

    leftGrp.append(decFont, incFont);

    const rightGrp = document.createElement('div');
    rightGrp.className = 'nl-zen-bar-group';

    const ttsBtn = document.createElement('button');
    ttsBtn.className = 'nl-zen-btn';
    ttsBtn.textContent = '🔊 Nghe đọc';
    ttsBtn.addEventListener('click', () => callbacks.onTtsTogglePlay?.());

    const txtBtn = document.createElement('button');
    txtBtn.className = 'nl-zen-btn';
    txtBtn.textContent = '⬇ .TXT';
    txtBtn.title = 'Tải chương truyện sạch dạng file .txt';
    txtBtn.addEventListener('click', () => {
      const content = [currentData.title, '', ...currentData.paragraphs].join('\n\n');
      const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      const safe = (currentData.title || 'novellens-chapter')
        .replace(/[<>:"/\\|?*\x00-\x1F]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 75) || 'novellens-chapter';
      a.href = url;
      a.download = `${safe}.txt`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
    });

    const nextBtn = document.createElement('button');
    nextBtn.className = 'nl-zen-btn';
    nextBtn.textContent = '⏭ Chương sau';
    nextBtn.addEventListener('click', () => callbacks.onNextChapter?.());

    const closeBtn = document.createElement('button');
    closeBtn.className = 'nl-zen-btn';
    closeBtn.textContent = '✕ Thoát (Esc)';
    closeBtn.addEventListener('click', () => close());

    rightGrp.append(ttsBtn, txtBtn, nextBtn, closeBtn);
    bar.append(leftGrp, rightGrp);

    const article = document.createElement('article');
    article.className = 'nl-zen-article';
    article.style.maxWidth = `${config.maxWidth || 760}px`;
    article.style.fontSize = `${config.fontSize || 19}px`;

    if (currentData.title) {
      const h1 = document.createElement('h1');
      h1.className = 'nl-zen-title';
      h1.textContent = String(currentData.title).normalize('NFC');
      article.appendChild(h1);
    }

    for (const pText of currentData.paragraphs) {
      const p = document.createElement('p');
      p.className = 'nl-zen-para';
      p.textContent = String(pText).normalize('NFC');
      article.appendChild(p);
    }

    const footer = document.createElement('div');
    footer.className = 'nl-zen-footer';
    const nextFooterBtn = document.createElement('button');
    nextFooterBtn.className = 'nl-zen-btn active';
    nextFooterBtn.textContent = '⏭ Sang Chương sau';
    nextFooterBtn.addEventListener('click', () => callbacks.onNextChapter?.());
    footer.appendChild(nextFooterBtn);
    article.appendChild(footer);

    backdrop.append(bar, article);
    root.appendChild(backdrop);
  }

  function openReader({ title = '', paragraphs = [], settings = {}, cbs = {} } = {}) {
    callbacks = { ...callbacks, ...cbs };
    if (settings.zenTheme) config.theme = settings.zenTheme;
    if (settings.zenFontSize) config.fontSize = Number(settings.zenFontSize) || 19;
    currentData = {
      title: String(title || document.title || '').trim(),
      paragraphs: Array.isArray(paragraphs) ? paragraphs.filter(Boolean) : []
    };

    if (!hostEl || !hostEl.isConnected) {
      hostEl = document.createElement('div');
      hostEl.id = 'novellens-zen-reader-host';
      shadow = hostEl.attachShadow({ mode: 'open' });
      const style = document.createElement('style');
      style.textContent = ZEN_CSS;
      const root = document.createElement('div');
      root.className = 'nl-zen-root';
      shadow.append(style, root);
      document.documentElement.appendChild(hostEl);
    }

    open = true;
    document.documentElement.style.overflow = 'hidden';
    window.addEventListener('keydown', onKeyDown);
    render();
    callbacks.onStateChange?.(true);
  }

  function close() {
    open = false;
    window.removeEventListener('keydown', onKeyDown);
    document.documentElement.style.overflow = '';
    if (hostEl && hostEl.isConnected) hostEl.remove();
    hostEl = null;
    shadow = null;
    callbacks.onStateChange?.(false);
  }

  window.NovelLens.ZenReader = {
    isOpen: () => open,
    open: openReader,
    close
  };
})();
