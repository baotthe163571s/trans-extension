/**
 * Extensible Manga / Image Translation Pipeline (Architecture Ready — v2 Roadmap).
 *
 * Planned 3-stage pipeline:
 *  Stage 1: Detect speech bubbles / SFX regions + OCR + contextual translation via Gemini Vision
 *           reusing the exact same Novel Context Profile (characters, pronouns, tone, glossary).
 *  Stage 2: Render a synchronized <canvas> overlay over the comic <img>, apply Gaussian blur
 *           (or adaptive bubble fill) inside each detected bounding box to obscure source text.
 *  Stage 3: Auto-fit and typeset the translated Vietnamese/target text inside each region.
 */

import { formatNovelContextBlock } from '../shared/prompts.js';
import { getLanguageName } from '../shared/constants.js';
import { createDefaultOverlayStyle, normalizeBBoxToPixels } from './types.js';

export class MangaTranslatorPipeline {
  constructor({ style = {} } = {}) {
    this.style = createDefaultOverlayStyle(style);
    this.status = 'planned';
  }

  /**
   * Builds a Gemini Vision prompt that asks the model to locate every speech bubble
   * / text region in normalized [ymin, xmin, ymax, xmax] coordinates (0..1000),
   * transcribe the original text, and translate it using the active Novel Context Profile.
   */
  buildVisionPrompt({
    sourceLang = 'auto',
    targetLang = 'vi',
    novelProfile = null,
    translateSfx = true
  } = {}) {
    const targetName = getLanguageName(targetLang);
    const contextBlock = formatNovelContextBlock(novelProfile);
    const scopeLine = translateSfx
      ? `Hãy phát hiện TẤT CẢ các khung thoại và vùng chữ trong ảnh (ngôn ngữ gốc: ${sourceLang}), bao gồm cả chữ KHÔNG CÓ BONG BÓNG (suy nghĩ nhân vật, dẫn chuyện ngoài khung, chữ lơ lửng/tiếng động SFX).`
      : `CHỈ phát hiện và dịch chữ nằm BÊN TRONG bong bóng thoại, bong bóng suy nghĩ và hộp dẫn chuyện có viền rõ ràng (ngôn ngữ gốc: ${sourceLang}). TUYỆT ĐỐI BỎ QUA mọi tiếng động/âm thanh (SFX) và chữ nổi, chữ viết tay, chữ nền nằm NGOÀI bong bóng thoại.`;
    const kindLine = translateSfx
      ? '- kind: "speech" | "thought" | "narration" | "floating" | "sfx"'
      : '- kind: "speech" | "thought" | "narration" (KHÔNG xuất "sfx" hoặc "floating")';

    return [
      `Bạn là chuyên gia dịch truyện tranh (Manga / Manhwa / Manhua / Webtoon) sang ${targetName}.`,
      scopeLine,
      'Với mỗi vùng chữ, trả về JSON gồm:',
      '- box_2d: [ymin, xmin, ymax, xmax] theo thang chuẩn 0..1000',
      '- originalText: chữ gốc đọc được',
      `- translatedText: bản dịch ${targetName} ngắn gọn, tự nhiên, phù hợp độ dài khung thoại`,
      kindLine,
      contextBlock
    ]
      .filter(Boolean)
      .join('\n\n');
  }

  /**
   * Builds a batch Gemini Web Vision prompt for multiple sequential webtoon/manga images
   * attached in a single message (0 API quota).
   */
  buildBatchVisionPrompt({
    imageCount = 1,
    sourceLang = 'auto',
    targetLang = 'vi',
    novelProfile = null,
    translateSfx = true,
    compactPrompt = false,
    totalChapterImages = 0,
    batchIndex = 0,
    totalBatches = 0
  } = {}) {
    const targetName = getLanguageName(targetLang);
    const contextBlock = formatNovelContextBlock(novelProfile);
    const chapterMeta =
      totalChapterImages > 0 && totalBatches > 0
        ? `[Chapter: tổng ${totalChapterImages} ảnh • Lô ${batchIndex + 1}/${totalBatches}] `
        : '';

    if (compactPrompt) {
      const sfxTag = translateSfx
        ? 'kèm chữ không bong bóng & SFX'
        : 'CHỈ dịch chữ TRONG bong bóng thoại/khung dẫn chuyện, TUYỆT ĐỐI BỎ QUA SFX & chữ nổi ngoài bong bóng';
      return [
        `${chapterMeta}Dịch ${imageCount} ảnh (imageIndex 0..${Math.max(0, imageCount - 1)}, gốc: ${sourceLang} -> ${targetName}, ${sfxTag}). Chỉ trả JSON đúng mẫu Gem.`,
        contextBlock
      ]
        .filter(Boolean)
        .join('\n');
    }

    const sfxRule = translateSfx
      ? 'BAO GỒM cả chữ tự do không có bong bóng (suy nghĩ nhân vật, lời dẫn ngoài khung, chữ viết tay/tiếng động SFX như tiếng cười, cảm thán).'
      : 'QUY TẮC LỌC BẮT BUỘC: CHỈ dịch chữ nằm BÊN TRONG bong bóng thoại, bong bóng suy nghĩ và khung/hộp dẫn chuyện có viền rõ ràng. TUYỆT ĐỐI BỎ QUA toàn bộ hiệu ứng âm thanh (SFX) và các chữ nổi, chữ viết tay, chữ nền nằm NGOÀI bong bóng thoại — KHÔNG đưa chúng vào JSON.';

    const kindRule = translateSfx
      ? '- `kind` nhận một trong 5 giá trị: "speech" (bong bóng thoại), "thought" (suy nghĩ, kể cả không có bong bóng), "narration" (hộp/dòng dẫn chuyện), "floating" (chữ tự do ngoài viền khung hoặc đè lên nền), "sfx" (tiếng động).'
      : '- `kind` CHỈ nhận một trong 3 giá trị: "speech" (trong bong bóng thoại), "thought" (trong bong bóng suy nghĩ), "narration" (trong khung/hộp dẫn chuyện). KHÔNG trả về "sfx" hay "floating".';

    return [
      `Bạn là chuyên gia dịch Manga / Manhwa / Webtoon sang ${targetName}.`,
      `${chapterMeta}Tôi vừa đính kèm ${imageCount} ảnh liên tiếp của cùng một chương truyện theo thứ tự từ trên xuống dưới (chỉ số imageIndex từ 0 đến ${Math.max(0, imageCount - 1)}).`,
      `Nhiệm vụ: Phát hiện các vùng chữ hợp lệ (ngôn ngữ gốc: ${sourceLang}) trên từng ảnh và dịch sang ${targetName} mượt mà, đúng ngữ cảnh, đúng xưng hô.`,
      sfxRule,
      'QUY TẮC ĐỊNH DẠNG BẮT BUỘC:',
      '- CHỈ trả về DUY NHẤT một khối JSON hợp lệ (không giải thích, không viết thêm văn bản ngoài JSON).',
      '- Cấu trúc JSON chính xác:',
      '```json',
      '{"images":[{"imageIndex":0,"regions":[{"box_2d":[ymin,xmin,ymax,xmax],"originalText":"...","translatedText":"...","kind":"speech"}]}]}',
      '```',
      '- `box_2d` là mảng 4 số nguyên [ymin, xmin, ymax, xmax] theo thang chuẩn 0..1000 ôm khít vùng chữ.',
      kindRule,
      '- Nếu ảnh nào không có chữ hợp lệ, trả về `"regions": []` cho ảnh đó.',
      contextBlock
    ]
      .filter(Boolean)
      .join('\n');
  }

  /**
   * Converts raw detected regions into concrete pixel-level blur & text drawing instructions
   * for a Canvas overlay renderer.
   */
  planOverlayOperations(regions, imageWidth, imageHeight) {
    if (!Array.isArray(regions) || imageWidth <= 0 || imageHeight <= 0) {
      return [];
    }

    return regions
      .filter((r) => r && Array.isArray(r.box_2d) && r.translatedText)
      .map((region, index) => {
        const rect = normalizeBBoxToPixels(
          region.box_2d,
          imageWidth,
          imageHeight,
          this.style.paddingPx
        );
        // Heuristic font size proportional to bubble area and character count
        const charCount = Math.max(1, region.translatedText.length);
        const areaPerChar = (rect.width * rect.height) / charCount;
        const estimatedSize = Math.round(Math.sqrt(areaPerChar) * 0.72);
        const fontSizePx = Math.max(
          this.style.minFontSizePx,
          Math.min(this.style.maxFontSizePx, estimatedSize)
        );

        return {
          id: `region_${index}`,
          kind: region.kind || 'speech',
          originalText: region.originalText || '',
          translatedText: region.translatedText,
          rect,
          maskMode: this.style.maskMode,
          blurRadiusPx: this.style.blurRadiusPx,
          fontSizePx
        };
      })
      .filter((op) => op.rect.width > 4 && op.rect.height > 4);
  }

  async processImage() {
    return {
      ok: true,
      planned: false,
      message: 'Manga Vision pipeline (v2.0 — 0 API Gemini Web) is active.'
    };
  }
}

/**
 * Resiliently extracts per-image regions from Gemini Web Vision JSON output.
 * Handles clean DOM codeBlocks, markdown code fences, multiple JSON blocks,
 * prose wrappers, single-image arrays, and common field-name aliases.
 */
export function parseMangaBatchResponse(rawText, expectedImageCount = 1, codeBlocks = []) {
  const tryParse = (str) => {
    if (!str || typeof str !== 'string') return null;
    try {
      return JSON.parse(str.trim());
    } catch {
      return null;
    }
  };

  const sanitizeRegion = (r) => {
    if (!r || typeof r !== 'object') return null;
    const rawBox = r.box_2d || r.box2d || r.bbox || r.box;
    let box = null;
    if (Array.isArray(rawBox) && rawBox.length === 4) {
      box = rawBox.map((n) => Math.max(0, Math.min(1000, Number(n) || 0)));
    } else if (rawBox && typeof rawBox === 'object' && 'ymin' in rawBox && 'xmin' in rawBox) {
      box = [rawBox.ymin, rawBox.xmin, rawBox.ymax, rawBox.xmax].map((n) =>
        Math.max(0, Math.min(1000, Number(n) || 0))
      );
    }
    if (!box) return null;

    const translatedText = String(
      r.translatedText || r.translated || r.translation || r.vi || r.text || ''
    ).trim();
    if (!translatedText) return null;

    return {
      box_2d: box,
      originalText: String(r.originalText || r.original || r.sourceText || '').trim(),
      translatedText,
      kind: ['speech', 'thought', 'narration', 'floating', 'sfx'].includes(r.kind)
        ? r.kind
        : 'speech'
    };
  };

  const normalizeParsed = (parsed) => {
    if (!parsed) return [];
    // Format 1: { images: [{ imageIndex, regions: [...] }] }
    if (Array.isArray(parsed.images)) {
      return parsed.images.map((item, idx) => ({
        imageIndex: typeof item?.imageIndex === 'number' ? item.imageIndex : idx,
        regions: Array.isArray(item?.regions) ? item.regions.map(sanitizeRegion).filter(Boolean) : []
      }));
    }
    // Format 2: { regions: [...] } (single image object)
    if (Array.isArray(parsed.regions)) {
      return [
        {
          imageIndex: typeof parsed.imageIndex === 'number' ? parsed.imageIndex : 0,
          regions: parsed.regions.map(sanitizeRegion).filter(Boolean)
        }
      ];
    }
    // Format 3: top-level array of image objects OR flat array of regions
    if (Array.isArray(parsed)) {
      if (parsed.length > 0 && Array.isArray(parsed[0]?.regions)) {
        return parsed.map((item, idx) => ({
          imageIndex: typeof item?.imageIndex === 'number' ? item.imageIndex : idx,
          regions: item.regions.map(sanitizeRegion).filter(Boolean)
        }));
      }
      const flatRegions = parsed.map(sanitizeRegion).filter(Boolean);
      if (flatRegions.length > 0 && expectedImageCount >= 1) {
        return [{ imageIndex: 0, regions: flatRegions }];
      }
    }
    return [];
  };

  // Priority 1: Try clean DOM <pre><code> blocks extracted directly from Gemini response
  if (Array.isArray(codeBlocks) && codeBlocks.length > 0) {
    const merged = [];
    for (let i = 0; i < codeBlocks.length; i++) {
      const p = tryParse(codeBlocks[i]);
      const norm = normalizeParsed(p);
      if (norm.length > 0) {
        // If Gemini emitted 1 separate JSON block per image, keep incrementing imageIndex
        if (norm.length === 1 && codeBlocks.length > 1 && norm[0].imageIndex === 0 && merged.length > 0) {
          norm[0].imageIndex = merged.length;
        }
        merged.push(...norm);
      }
    }
    if (merged.length > 0) return merged;
  }

  if (!rawText || typeof rawText !== 'string') return [];

  // Priority 2: Extract all markdown ```json ... ``` fenced blocks
  const fenceRegex = /```(?:json)?\s*([\s\S]*?)```/gi;
  const fencedMerged = [];
  let m;
  while ((m = fenceRegex.exec(rawText)) !== null) {
    const p = tryParse(m[1]);
    const norm = normalizeParsed(p);
    if (norm.length > 0) {
      if (norm.length === 1 && fencedMerged.length > 0 && norm[0].imageIndex === 0) {
        norm[0].imageIndex = fencedMerged.length;
      }
      fencedMerged.push(...norm);
    }
  }
  if (fencedMerged.length > 0) return fencedMerged;

  // Priority 3: Direct or brace/bracket-sliced JSON from rawText
  const candidate = rawText.trim();
  let parsed = tryParse(candidate);
  if (!parsed) {
    const firstBrace = candidate.indexOf('{');
    const lastBrace = candidate.lastIndexOf('}');
    if (firstBrace >= 0 && lastBrace > firstBrace) {
      parsed = tryParse(candidate.slice(firstBrace, lastBrace + 1));
    }
  }
  if (!parsed) {
    const firstBracket = candidate.indexOf('[');
    const lastBracket = candidate.lastIndexOf(']');
    if (firstBracket >= 0 && lastBracket > firstBracket) {
      parsed = tryParse(candidate.slice(firstBracket, lastBracket + 1));
    }
  }

  return normalizeParsed(parsed);
}

/**
 * Extracts already-completed `{ "imageIndex": k, "regions": [...] }` objects from a
 * partial streaming JSON response while Gemini is still typing subsequent images.
 * Enables live per-image Canvas rendering without waiting for the entire batch to finish.
 */
export function extractCompletedImagesFromStream(rawText) {
  if (!rawText || typeof rawText !== 'string') return [];

  const results = [];
  const seen = new Set();
  const markerRegex = /\{\s*"imageIndex"\s*:\s*(\d+)/g;
  let match;

  while ((match = markerRegex.exec(rawText)) !== null) {
    const startIdx = match.index;
    let depth = 0;
    let inString = false;
    let escaped = false;
    let endIdx = -1;

    for (let i = startIdx; i < rawText.length; i++) {
      const ch = rawText[i];
      if (escaped) {
        escaped = false;
        continue;
      }
      if (ch === '\\' && inString) {
        escaped = true;
        continue;
      }
      if (ch === '"') {
        inString = !inString;
        continue;
      }
      if (inString) continue;
      if (ch === '{') depth++;
      else if (ch === '}') {
        depth--;
        if (depth === 0) {
          endIdx = i;
          break;
        }
      }
    }

    if (endIdx > startIdx) {
      const slice = rawText.slice(startIdx, endIdx + 1);
      const parsed = parseMangaBatchResponse(slice, 1);
      if (parsed.length === 1 && !seen.has(parsed[0].imageIndex)) {
        seen.add(parsed[0].imageIndex);
        results.push(parsed[0]);
      }
    }
  }

  return results;
}

/**
 * Filters detected manga regions according to the user's outside-bubble (SFX/floating text) toggle.
 * When `translateOutsideBubbles` is false, strictly drops `sfx` and `floating` regions so background art stays untouched.
 */
export function filterRegionsByOutsideBubbleSetting(regions, { translateOutsideBubbles = true } = {}) {
  if (!Array.isArray(regions) || regions.length === 0) return [];
  if (translateOutsideBubbles !== false) return regions;
  return regions.filter((r) => {
    const k = String(r?.kind || 'speech').trim().toLowerCase();
    return k !== 'sfx' && k !== 'floating';
  });
}
