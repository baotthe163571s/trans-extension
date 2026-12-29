/**
 * NovelLens AI — Smart Chapter Content Extractor & Interactive Element Picker.
 * Attached to window.NovelLens.Extractor (MV3 content script scope).
 */
(() => {
  window.NovelLens = window.NovelLens || {};

  const KNOWN_CHAPTER_SELECTORS = [
    '.read-content',        // Qidian / Chinese novels
    'main.content',         // Qidian new reader
    '.j_readContent',       // Qidian legacy
    '#chapter-content',
    '.chapter-content',
    '#chr-content',
    '.chr-c',
    '.chapter-c',
    '.chapter-inner',
    '.chapter-body',
    '.reading-content',
    '.reader-content',
    '.novel-body',
    '.entry-content',
    '.post-content',
    '.story-content',
    '.storytext',
    '.txt-content',
    '#content',
    '#novel_honbun',        // Syosetsu (Narou)
    '.widget-episodeBody',  // Kakuyomu
    '.userstuff',           // AO3
    'article .content',
    'article',
    'main'
  ];

  const EXCLUDED_ANCESTOR_SELECTOR = [
    'nav',
    'header',
    'footer',
    'aside',
    'script',
    'style',
    'noscript',
    'form',
    'button',
    '[role="navigation"]',
    '[role="banner"]',
    '[role="contentinfo"]',
    '.comments',
    '#comments',
    '.comment-list',
    '.disqus',
    '.sidebar',
    '.widget',
    '.ads',
    '.advertisement',
    '.related-posts',
    '.chapter-nav',
    '.nav-links',
    '#novellens-toolbar-host'
  ].join(',');

  const BOILERPLATE_EXACT = new Set([
    'prev',
    'next',
    'previous',
    'previous chapter',
    'next chapter',
    'table of contents',
    'toc',
    'home',
    'bookmark',
    'report',
    'comments',
    'leave a comment',
    'login',
    'register',
    'sign in',
    'share',
    'donate',
    'support us',
    'advertisement',
    'sponsored'
  ]);

  function isVisible(el) {
    if (!el || el.nodeType !== Node.ELEMENT_NODE) return false;
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
      return false;
    }
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  function isTranslatableText(text) {
    if (!text) return false;
    const cleaned = text.replace(/\s+/g, ' ').trim();
    if (cleaned.length < 2) return false;
    if (/^[\d\s.,:;!?#*~—–\-_=+/\\|()[\]{}<>]+$/.test(cleaned)) return false;
    if (BOILERPLATE_EXACT.has(cleaned.toLowerCase())) return false;
    return true;
  }

  const BLOCK_CHILD_SELECTOR =
    'div, p, section, article, main, ul, ol, table, nav, header, footer, aside, form, blockquote, h1, h2, h3';

  function isLeafTextDiv(el) {
    if (!el || el.tagName !== 'DIV') return false;
    if (el.querySelector(BLOCK_CHILD_SELECTOR)) return false;
    const t = (el.innerText || '').trim();
    return t.length >= 2;
  }

  function collectCandidateParagraphElements(container) {
    const pNodes = Array.from(container.querySelectorAll('p')).filter(
      (p) => !p.closest(EXCLUDED_ANCESTOR_SELECTOR) && (p.innerText || '').trim().length >= 10
    );
    if (pNodes.length >= 3) {
      return pNodes;
    }

    // Modern React/Next.js sites (e.g. Novellunar, Webnovel) often render each paragraph as a leaf <div>
    const leafDivs = Array.from(container.querySelectorAll('div')).filter(
      (d) => !d.closest(EXCLUDED_ANCESTOR_SELECTOR) && isLeafTextDiv(d) && (d.innerText || '').trim().length >= 10
    );
    if (leafDivs.length > pNodes.length) {
      return leafDivs;
    }
    return pNodes;
  }

  function scoreContainer(el) {
    if (!el || !isVisible(el)) return -1;
    if (el.closest(EXCLUDED_ANCESTOR_SELECTOR)) return -1;

    const paragraphs = collectCandidateParagraphElements(el);
    let textLen = 0;
    let validCount = 0;
    for (const p of paragraphs) {
      const t = (p.innerText || '').trim();
      if (t.length >= 12) {
        validCount++;
        textLen += t.length;
      }
    }

    // Fallback for sites using <br> inside a single div (e.g. Syosetsu/raw sites)
    if (validCount < 3) {
      const rawText = (el.innerText || '').trim();
      const brCount = el.querySelectorAll('br').length;
      if (brCount >= 5 && rawText.length > 350) {
        textLen = Math.max(textLen, rawText.length);
        validCount = Math.max(validCount, Math.floor(brCount / 2));
      }
    }

    if (textLen < 200) return 0;

    // Penalize link-heavy containers (menus, chapter lists)
    let linkTextLen = 0;
    for (const a of el.querySelectorAll('a')) {
      linkTextLen += (a.innerText || '').trim().length;
    }
    const linkDensity = textLen > 0 ? linkTextLen / textLen : 1;
    if (linkDensity > 0.35) return 0;

    return textLen * (1 - linkDensity) + validCount * 60;
  }

  function detectChapterContainer() {
    // 1. Check known novel reader selectors first
    let bestKnown = null;
    let bestKnownScore = 0;
    for (const selector of KNOWN_CHAPTER_SELECTORS) {
      const matches = document.querySelectorAll(selector);
      for (const el of matches) {
        const sc = scoreContainer(el);
        if (sc > bestKnownScore) {
          bestKnownScore = sc;
          bestKnown = el;
        }
      }
    }
    if (bestKnown && bestKnownScore >= 400) {
      return bestKnown;
    }

    // 2. Heuristic scan across block containers, preferring tighter wrappers
    const candidates = document.querySelectorAll('div, section, article, main');
    let best = bestKnown;
    let bestScore = bestKnownScore;
    for (const el of candidates) {
      const sc = scoreContainer(el);
      if (sc <= 0) continue;
      // If `el` is a child of `best` and retains >= 88% of `best`'s score, prefer the tighter child!
      if (best && best.contains(el) && sc >= bestScore * 0.88) {
        best = el;
        bestScore = sc;
      } else if (sc > bestScore * 1.05) {
        best = el;
        bestScore = sc;
      }
    }
    return best || document.body;
  }

  /**
   * Handles containers where story paragraphs are separated by <br> tags instead of <p>.
   * Wraps each text line into a clean <span class="nl-br-line"> so it can be translated 1-to-1.
   */
  function normalizeBrSeparatedContainer(container) {
    const existingP = container.querySelectorAll('p');
    if (existingP.length >= 3) return;
    const brs = container.querySelectorAll('br');
    if (brs.length < 4) return;
    if (container.dataset.nlBrNormalized === '1') return;

    const childNodes = Array.from(container.childNodes);
    const hasDirectText = childNodes.some(
      (n) => n.nodeType === Node.TEXT_NODE && n.textContent.trim().length > 20
    );
    if (!hasDirectText) return;

    let currentGroup = [];
    const flushGroup = (beforeNode) => {
      const combinedText = currentGroup.map((n) => n.textContent).join('').trim();
      if (combinedText.length > 0) {
        const wrapper = document.createElement('span');
        wrapper.className = 'nl-br-line';
        wrapper.style.display = 'block';
        wrapper.style.marginBottom = '0.5em';
        currentGroup.forEach((n) => wrapper.appendChild(n));
        if (beforeNode && beforeNode.parentNode === container) {
          container.insertBefore(wrapper, beforeNode);
        } else {
          container.appendChild(wrapper);
        }
      }
      currentGroup = [];
    };

    for (const node of childNodes) {
      if (node.nodeType === Node.ELEMENT_NODE && node.tagName === 'BR') {
        flushGroup(node);
      } else if (
        node.nodeType === Node.TEXT_NODE ||
        (node.nodeType === Node.ELEMENT_NODE &&
          ['SPAN', 'EM', 'I', 'B', 'STRONG', 'RUBY', 'U'].includes(node.tagName))
      ) {
        currentGroup.push(node);
      } else {
        flushGroup(node);
      }
    }
    flushGroup(null);
    container.dataset.nlBrNormalized = '1';
  }

  const INLINE_BADGE_SELECTOR =
    '.review-count, .comment-count, .review-badge, .paragraph-comment, [class*="review-count"], [class*="comment-num"]';

  function extractCleanParagraphText(el) {
    if (!el) return '';
    let raw = '';
    if (el.querySelector && el.querySelector(INLINE_BADGE_SELECTOR)) {
      const clone = el.cloneNode(true);
      clone.querySelectorAll(INLINE_BADGE_SELECTOR).forEach((n) => n.remove());
      raw = clone.innerText || clone.textContent || '';
    } else {
      raw = el.innerText || '';
    }
    return raw
      .replace(/\r\n/g, '\n')
      .replace(/[ \t]+/g, ' ')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  /**
   * Extracts ordered, translatable paragraph elements from the detected or user-picked container.
   */
  function extractParagraphNodes(customContainer = null) {
    const container = customContainer || detectChapterContainer();
    if (!container) return { container: null, items: [] };

    normalizeBrSeparatedContainer(container);

    // Collect standard blocks AND leaf <div> paragraphs (for Next.js/React novel readers)
    const rawBlocks = Array.from(
      container.querySelectorAll('h1, h2, h3, p, blockquote, .nl-br-line, div')
    ).filter((el) => {
      if (el.tagName === 'DIV') {
        return isLeafTextDiv(el);
      }
      return true;
    });

    const seen = new Set();
    const items = [];

    // Also include chapter title h1/h2 immediately above container if outside container
    if (!customContainer) {
      const pageHeading = document.querySelector(
        '.cha-tit h1, .cha-tit h2, .cha-tit h3, .cha-tit, .chapter-title, .chr-title, .entry-title, h1.title, h1.j_chapterName, article h1, main h1'
      );
      if (
        pageHeading &&
        !container.contains(pageHeading) &&
        isVisible(pageHeading) &&
        !pageHeading.closest(EXCLUDED_ANCESTOR_SELECTOR)
      ) {
        const headingText = extractCleanParagraphText(pageHeading);
        if (isTranslatableText(headingText) && headingText.length < 220) {
          seen.add(pageHeading);
          items.push({ id: `p_${items.length}`, element: pageHeading, text: headingText });
        }
      }
    }

    for (const el of rawBlocks) {
      if (seen.has(el)) continue;
      if (el.classList.contains('nl-bilingual-block')) continue;
      if (!isVisible(el)) continue;
      if (!customContainer && el.closest(EXCLUDED_ANCESTOR_SELECTOR)) continue;
      // Avoid nested block duplication (e.g. <p> inside <blockquote>)
      if (el.tagName === 'BLOCKQUOTE' && el.querySelector('p')) continue;
      // Avoid link-only navigation paragraphs (preserve internal line breaks for single-block chapters)
      const text = extractCleanParagraphText(el);
      if (!isTranslatableText(text)) continue;

      const links = el.querySelectorAll('a');
      if (links.length > 0) {
        let linkChars = 0;
        links.forEach((a) => {
          linkChars += (a.innerText || '').trim().length;
        });
        if (linkChars / text.length > 0.7 && text.length < 100) continue;
      }

      seen.add(el);
      items.push({
        id: `p_${items.length}`,
        element: el,
        text
      });
    }

    return { container, items };
  }

  /**
   * Interactive Element Picker so users on unusual websites can click the exact story container.
   */
  let pickerActive = false;
  let pickerCleanup = null;

  function startElementPicker(onSelect, onCancel) {
    if (pickerActive && pickerCleanup) {
      pickerCleanup();
    }
    pickerActive = true;

    let hoveredEl = null;
    const banner = document.createElement('div');
    banner.id = 'novellens-picker-banner';
    banner.textContent = 'NovelLens: Di chuột và CLICK vào vùng nội dung chương truyện (nhấn ESC để hủy)';
    document.body.appendChild(banner);

    const onMouseMove = (e) => {
      const target = e.target;
      if (!target || target === banner || target.closest('#novellens-toolbar-host')) return;
      if (hoveredEl && hoveredEl !== target) {
        hoveredEl.classList.remove('nl-picker-hover');
      }
      hoveredEl = target;
      hoveredEl.classList.add('nl-picker-hover');
    };

    const onClick = (e) => {
      const target = e.target;
      if (!target || target === banner || target.closest('#novellens-toolbar-host')) return;
      e.preventDefault();
      e.stopPropagation();
      const chosen = target;
      cleanup();
      if (typeof onSelect === 'function') onSelect(chosen);
    };

    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        cleanup();
        if (typeof onCancel === 'function') onCancel();
      }
    };

    const cleanup = () => {
      pickerActive = false;
      if (hoveredEl) hoveredEl.classList.remove('nl-picker-hover');
      banner.remove();
      document.removeEventListener('mousemove', onMouseMove, true);
      document.removeEventListener('click', onClick, true);
      document.removeEventListener('keydown', onKeyDown, true);
      pickerCleanup = null;
    };

    pickerCleanup = cleanup;
    document.addEventListener('mousemove', onMouseMove, true);
    document.addEventListener('click', onClick, true);
    document.addEventListener('keydown', onKeyDown, true);
  }

  function guessPageNovelTitle() {
    let cleaned = (document.title || '').trim();
    cleaned = cleaned.replace(
      /\s*[-|–—•:]\s*(read\s+)?(light\s*novel|web\s*novel|novelfire|novelbin|wuxiaworld|royal\s*road|syosetsu|docln|hako|truyenfull|free\s*online).*$/i,
      ''
    );
    cleaned = cleaned.replace(
      /\s*[-|–—:,]?\s*(chapter|ch\.?|chap\.?|chương|episode|ep\.?|vol\.?|volume)\s*\d+.*$/i,
      ''
    );
    return cleaned.trim();
  }

  /**
   * Collects lightweight DOM hints (og:title, chapter heading, series title link/breadcrumb)
   * so Service Worker can accurately derive (story_name, chapter, website) for MySQL lookup/save.
   */
  function extractPageHints() {
    const ogTitle = (
      document.querySelector('meta[property="og:title"]')?.getAttribute('content') ||
      document.querySelector('meta[name="title"]')?.getAttribute('content') ||
      ''
    ).trim();

    let heading = '';
    const headingEl = document.querySelector(
      '.cha-tit h1, .cha-tit h2, .cha-tit h3, .cha-tit, .chapter-title, .chr-title, .entry-title, h1.title, h1.j_chapterName, .tit_area h2, .subj_info h1, article h1, main h1, h1'
    );
    if (headingEl && isVisible(headingEl)) {
      const t = (headingEl.innerText || headingEl.textContent || '').replace(/\s+/g, ' ').trim();
      if (t && t.length <= 220) heading = t;
    }

    let seriesTitle = '';
    const seriesSelectors = [
      'a.truyen-title',
      '.booktitle a',
      '.booktitle',
      '.novel-title a',
      '.novel-title',
      '.story-title a',
      '.story-title',
      '.manga-title a',
      '.manga-title',
      '.comic-title a',
      '.comic-title',
      '.subj_info a.subj',
      '.tit_area .title',
      'a[href*="/series/"]',
      'a[href*="/manga/"]',
      'a[href*="/book/"]',
      'a[href*="/novel/"]',
      'a[href*="/truyen-tranh/"]'
    ];
    for (const sel of seriesSelectors) {
      const el = document.querySelector(sel);
      if (!el || !isVisible(el)) continue;
      if (el.closest('#novellens-toolbar-host')) continue;
      const t = (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
      if (t && t.length >= 2 && t.length <= 160 && !/^(home|trang chủ|manga|novel|truyện|chapter|chap|chương)/i.test(t)) {
        seriesTitle = t;
        break;
      }
    }

    // Breadcrumb fallback (usually Home > Story Title > Chapter X)
    if (!seriesTitle) {
      const crumbs = Array.from(
        document.querySelectorAll('.breadcrumb a, nav[aria-label*="breadcrumb" i] a, ol.breadcrumb a')
      )
        .filter((a) => isVisible(a))
        .map((a) => (a.innerText || a.textContent || '').replace(/\s+/g, ' ').trim())
        .filter(
          (t) =>
            t.length >= 2 &&
            t.length <= 140 &&
            !/^(home|trang chủ|index|truyện|truyện tranh|truyện chữ|novels?|manga|manhwa|webtoons?|danh sách)$/i.test(t) &&
            !/^(chapter|chap\.?|ch\.?|chương|episode|ep\.?)\s*\d+/i.test(t)
        );
      if (crumbs.length > 0) {
        seriesTitle = crumbs[crumbs.length - 1];
      }
    }

    return {
      pageTitle: (document.title || '').trim(),
      ogTitle,
      heading,
      seriesTitle
    };
  }

  window.NovelLens.Extractor = {
    detectChapterContainer,
    extractParagraphNodes,
    startElementPicker,
    guessPageNovelTitle,
    extractPageHints
  };
})();
