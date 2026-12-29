/**
 * Pure utilities for safely editing & exporting saved `story_chapters` records (Phase 2).
 * Keeps `content` and structured `overlay_data` (v1 novel paragraphs & manga regions) strictly synchronized
 * so edited chapters re-overlay accurately on the original story page.
 */

/**
 * Applies paragraph translation edits to a novel chapter's `overlay_data` while preserving original hashes & indexes.
 * @param {object|null} overlayData
 * @param {Array<string>} editedParagraphTexts - parallel array aligned with `overlayData.paragraphs`
 */
export function applyNovelParagraphEdits(overlayData, editedParagraphTexts = []) {
  if (!overlayData || !Array.isArray(overlayData.paragraphs) || overlayData.paragraphs.length === 0) {
    const plain = (Array.isArray(editedParagraphTexts) ? editedParagraphTexts : [])
      .map((t) => String(t || '').trim())
      .filter(Boolean)
      .join('\n\n');
    return { content: plain, overlayData: overlayData || null };
  }

  const nextParagraphs = overlayData.paragraphs.map((p, idx) => {
    const raw = idx < editedParagraphTexts.length ? editedParagraphTexts[idx] : p.translated;
    return {
      ...p,
      translated: String(raw ?? '').trim()
    };
  });

  const content = nextParagraphs
    .map((p) => p.translated)
    .filter(Boolean)
    .join('\n\n');

  return {
    content,
    overlayData: {
      ...overlayData,
      version: overlayData.version || 1,
      type: 'novel',
      paragraphCount: nextParagraphs.length,
      paragraphs: nextParagraphs
    }
  };
}

/**
 * Applies region translation edits to a manga chapter's `overlay_data` while preserving `box_2d`, `kind`, `src`, `srcPath`.
 * @param {object|null} overlayData
 * @param {Record<string, string>} editsByKey - map keyed by `${imageIdx}:${regionIdx}` -> new translatedText
 */
export function applyMangaRegionEdits(overlayData, editsByKey = {}) {
  if (!overlayData || !Array.isArray(overlayData.images)) {
    return { content: '', overlayData: overlayData || null };
  }

  const transcriptBlocks = [];
  const nextImages = overlayData.images.map((img, imgIdx) => {
    const regions = Array.isArray(img.regions) ? img.regions : [];
    const nextRegions = regions.map((r, regIdx) => {
      const key = `${imgIdx}:${regIdx}`;
      const hasEdit = Object.prototype.hasOwnProperty.call(editsByKey, key);
      const nextText = hasEdit ? String(editsByKey[key] ?? '').trim() : String(r?.translatedText ?? '').trim();
      return {
        ...r,
        translatedText: nextText
      };
    });

    const lines = nextRegions
      .map((r) => (r.translatedText ? `- ${r.translatedText}` : ''))
      .filter(Boolean);
    if (lines.length > 0) {
      transcriptBlocks.push(`[Ảnh ${imgIdx + 1}]\n${lines.join('\n')}`);
    }

    return {
      ...img,
      regions: nextRegions
    };
  });

  const content = transcriptBlocks.join('\n\n') || '(Không có chữ dịch)';

  return {
    content,
    overlayData: {
      ...overlayData,
      version: overlayData.version || 1,
      type: 'manga',
      imageCount: nextImages.length,
      images: nextImages
    }
  };
}

/**
 * Produces a filesystem-safe export filename for a chapter.
 */
export function buildChapterExportFilename(chapter, ext = 'txt') {
  const story = String(chapter?.story_name || 'novellens-story')
    .normalize('NFC')
    .replace(/[^\p{L}\p{N}\s_-]+/gu, '')
    .trim()
    .replace(/\s+/g, '_')
    .slice(0, 60) || 'novellens-story';
  const ch = String(chapter?.chapter || '0')
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .slice(0, 24);
  const cleanExt = String(ext || 'txt').toLowerCase().replace(/^\.+/, '');
  const safeExt = ['txt', 'json', 'mp4', 'webm', 'mp3', 'wav'].includes(cleanExt) ? cleanExt : 'txt';
  return `${story}_ch${ch}.${safeExt}`;
}

/**
 * Formats a saved chapter into a clean UTF-8 `.txt` reading export.
 */
export function formatChapterAsTxt(chapter) {
  const typeLabel = chapter?.story_type === 'manga' ? 'Truyện tranh (Manga/Webtoon)' : 'Truyện chữ (Web Novel)';
  const lines = [
    `Truyện: ${chapter?.story_name || ''}`,
    `Chapter: ${chapter?.chapter || ''}`,
    `Loại: ${typeLabel}`,
    `Website: ${chapter?.website || ''}`,
    ...(chapter?.source_url ? [`URL gốc: ${chapter.source_url}`] : []),
    ...(chapter?.saved_at ? [`Ngày lưu: ${chapter.saved_at}`] : []),
    '============================================================',
    '',
    String(chapter?.content || '').trim(),
    ''
  ];
  return lines.join('\n');
}

/**
 * Formats a saved chapter into a portable UTF-8 `.json` backup.
 */
export function formatChapterAsJson(chapter) {
  return JSON.stringify(
    {
      exportedBy: 'NovelLens AI v2.2',
      exportedAt: new Date().toISOString(),
      chapter: {
        id: chapter?.id ?? null,
        story_name: chapter?.story_name || '',
        story_type: chapter?.story_type || 'novel',
        chapter: chapter?.chapter || '',
        website: chapter?.website || '',
        source_url: chapter?.source_url || null,
        source_lang: chapter?.source_lang || 'auto',
        target_lang: chapter?.target_lang || 'vi',
        saved_at: chapter?.saved_at || null,
        updated_at: chapter?.updated_at || null,
        content: chapter?.content || '',
        overlay_data: chapter?.overlay_data ?? null
      }
    },
    null,
    2
  );
}
