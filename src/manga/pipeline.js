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
  buildVisionPrompt({ sourceLang = 'auto', targetLang = 'vi', novelProfile = null } = {}) {
    const targetName = getLanguageName(targetLang);
    const contextBlock = formatNovelContextBlock(novelProfile);

    return [
      `Bạn là chuyên gia dịch truyện tranh (Manga / Manhwa / Manhua / Webtoon) sang ${targetName}.`,
      `Hãy phát hiện tất cả các khung thoại và vùng chữ trong ảnh (ngôn ngữ gốc: ${sourceLang}).`,
      'Với mỗi vùng chữ, trả về JSON gồm:',
      '- box_2d: [ymin, xmin, ymax, xmax] theo thang chuẩn 0..1000',
      '- originalText: chữ gốc đọc được',
      `- translatedText: bản dịch ${targetName} ngắn gọn, tự nhiên, phù hợp độ dài khung thoại`,
      '- kind: "speech" | "thought" | "narration" | "sfx"',
      contextBlock
    ]
      .filter(Boolean)
      .join('\n\n');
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

  /**
   * Entry point reserved for v2 activation.
   */
  async processImage() {
    return {
      ok: false,
      planned: true,
      message:
        'Tính năng dịch truyện tranh trên ảnh (làm mờ chữ gốc & chèn chữ dịch) đã được chuẩn bị sẵn kiến trúc cho phiên bản 2.0.'
    };
  }
}
