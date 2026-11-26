/**
 * Prompt engineering module for NovelLens AI.
 * Builds structured prompts for:
 *  1) Novel context discovery using Google Search Grounding
 *  2) Literary chapter translation preserving tone, pronouns, character names, and continuity
 */

import { getLanguageEnglishName, getLanguageName, TRANSLATION_STYLES } from './constants.js';

/**
 * Builds the prompt for researching a Light Novel / Web Novel using Gemini + Google Search.
 */
export function buildNovelResearchPrompt({ title, sourceLang = 'auto', targetLang = 'vi' }) {
  const targetName = getLanguageName(targetLang);
  const targetEn = getLanguageEnglishName(targetLang);
  const sourceHint =
    sourceLang && sourceLang !== 'auto'
      ? `The chapter being read is in ${getLanguageEnglishName(sourceLang)}.`
      : 'The source language may be English, Japanese, Chinese, or Korean.';

  const viNote =
    targetLang === 'vi'
      ? `Đặc biệt chú trọng tra cứu xem bộ truyện này đã có bản dịch tiếng Việt phổ biến (trên Hako/DocLN, TruyenFull, Wiki tiếng Việt, hoặc bản xuất bản chính thức ở Việt Nam) hay chưa để lấy đúng:
- Tên tiếng Việt thường dùng của truyện.
- Cách gọi/phiên âm tên nhân vật (giữ nguyên tên phương Tây/Nhật hay Hán Việt tùy thể loại).
- Cách xưng hô đặc trưng giữa các nhân vật (ví dụ: tôi/cậu, ta/ngươi, anh/em, sư phụ/đệ tử, ngài...).
- Thuật ngữ, tên kỹ năng, danh hiệu, địa danh quen thuộc với độc giả Việt Nam.`
      : `Search for official and popular fan translation conventions in ${targetEn} (${targetName}), including character names, honorifics/pronouns, and key world-building terms.`;

  return `Bạn là chuyên gia biên tập và dịch thuật Light Novel / Web Novel.
Người dùng đang đọc bộ truyện có tên (có thể là tiếng Việt, tiếng Anh, tiếng Nhật hoặc tiếng Trung): "${title.trim()}".
${sourceHint}

Hãy dùng Google Search để tra cứu chính xác thông tin về bộ truyện này.
${viNote}

Yêu cầu ĐẦU RA: Trả về DUY NHẤT một khối JSON hợp lệ (không giải thích thừa ngoài JSON), viết phần mô tả/giọng điệu/xưng hô bằng ${targetName} (${targetEn}), theo đúng cấu trúc sau:
\`\`\`json
{
  "canonicalTitle": "Tên gốc hoặc tên tiếng Anh chuẩn của truyện",
  "vietnameseTitle": "Tên phổ biến bằng ${targetName} (hoặc để trống nếu thường giữ tên gốc)",
  "genre": "Các thể loại chính, cách nhau bằng dấu phẩy",
  "toneAndStyle": "Mô tả chi tiết giọng văn và phong cách dịch phù hợp (2-3 câu: ngôi kể, sắc thái hài hước/u ám/nghiêm túc, mức độ dùng từ Hán Việt hay hiện đại...)",
  "summary": "Tóm tắt ngắn gọn bối cảnh thế giới và cốt truyện chính (2-4 câu, không spoiler quá sâu)",
  "pronounRules": "Quy tắc xưng hô tổng quát giữa nhân vật chính và các nhóm nhân vật khác bằng ${targetName}",
  "characters": [
    {
      "nameOriginal": "Tên nhân vật trong bản gốc/tiếng Anh",
      "nameTranslated": "Tên nên dùng trong bản dịch ${targetName}",
      "gender": "Nam / Nữ / Khác",
      "personality": "Tính cách và khẩu khí khi nói chuyện",
      "pronouns": "Cách nhân vật này tự xưng và gọi người khác (và người khác gọi họ)"
    }
  ],
  "glossary": [
    {
      "term": "Thuật ngữ / kỹ năng / tổ chức / địa danh gốc",
      "translation": "Bản dịch chuẩn bằng ${targetName}",
      "note": "Ghi chú ngắn (nếu cần)"
    }
  ]
}
\`\`\`

Hãy liệt kê khoảng 6–12 nhân vật quan trọng nhất và 8–15 thuật ngữ quan trọng nhất của bộ truyện (nếu tìm thấy). Nếu tên truyện chưa thật rõ ràng, hãy chọn bộ truyện Light Novel / Web Novel nổi tiếng nhất khớp với tên đó.`;
}

/**
 * Formats a saved Novel Context Profile into a concise, high-signal reference block
 * injected into the translation system instruction.
 */
export function formatNovelContextBlock(novelProfile) {
  if (!novelProfile) return '';

  const lines = [];
  lines.push('=== HỒ SƠ NGỮ CẢNH TRUYỆN (BẮT BUỘC TUÂN THỦ) ===');
  lines.push(`- Tên truyện: ${novelProfile.canonicalTitle || novelProfile.queryTitle}`);
  if (novelProfile.vietnameseTitle) {
    lines.push(`- Tên dịch phổ biến: ${novelProfile.vietnameseTitle}`);
  }
  if (novelProfile.genre) {
    lines.push(`- Thể loại: ${novelProfile.genre}`);
  }
  if (novelProfile.summary) {
    lines.push(`- Bối cảnh: ${novelProfile.summary}`);
  }
  if (novelProfile.toneAndStyle) {
    lines.push(`- Giọng văn & phong cách: ${novelProfile.toneAndStyle}`);
  }
  if (novelProfile.pronounRules) {
    lines.push(`- Quy tắc xưng hô tổng quát: ${novelProfile.pronounRules}`);
  }

  if (Array.isArray(novelProfile.characters) && novelProfile.characters.length > 0) {
    lines.push('- Danh sách nhân vật & cách xưng hô:');
    for (const c of novelProfile.characters.slice(0, 30)) {
      if (!c.nameOriginal && !c.nameTranslated) continue;
      const parts = [
        `${c.nameOriginal || c.nameTranslated} -> ${c.nameTranslated || c.nameOriginal}`
      ];
      if (c.gender) parts.push(`(${c.gender})`);
      if (c.personality) parts.push(`Tính cách: ${c.personality}`);
      if (c.pronouns) parts.push(`Xưng hô: ${c.pronouns}`);
      lines.push(`  * ${parts.join(' | ')}`);
    }
  }

  if (Array.isArray(novelProfile.glossary) && novelProfile.glossary.length > 0) {
    lines.push('- Thuật ngữ & địa danh cố định:');
    for (const g of novelProfile.glossary.slice(0, 40)) {
      if (!g.term) continue;
      const noteStr = g.note ? ` (${g.note})` : '';
      lines.push(`  * ${g.term} => ${g.translation || g.term}${noteStr}`);
    }
  }

  return lines.join('\n');
}

/**
 * Builds the system instruction for literary translation.
 */
export function buildTranslationSystemInstruction({
  sourceLang = 'auto',
  targetLang = 'vi',
  novelProfile = null,
  styleId = 'natural-ln',
  customInstructions = ''
}) {
  const targetName = getLanguageName(targetLang);
  const targetEn = getLanguageEnglishName(targetLang);
  const sourceDesc =
    sourceLang === 'auto'
      ? 'ngôn ngữ gốc tự động nhận diện'
      : `${getLanguageName(sourceLang)} (${getLanguageEnglishName(sourceLang)})`;

  const styleObj =
    TRANSLATION_STYLES.find((s) => s.id === styleId) || TRANSLATION_STYLES[0];

  const blocks = [
    `Bạn là dịch giả văn học / Light Novel chuyên nghiệp, dịch từ ${sourceDesc} sang ${targetName} (${targetEn}).`,
    `Nguyên tắc cốt lõi:
1. Dịch mượt mà, tự nhiên, giàu cảm xúc theo đúng văn phong tiểu thuyết — TUYỆT ĐỐI KHÔNG dịch word-by-word thô cứng kiểu Google Translate.
2. Giữ đúng mạch hội thoại, phân biệt rõ lời thoại nhân vật với lời dẫn chuyện/nội tâm, giữ nhất quán đại từ xưng hô theo quan hệ nhân vật.
3. Giữ nguyên cấu trúc từng đoạn: mỗi phần tử đầu vào có mã \`id\` riêng, bạn PHẢI trả về đúng từng \`id\` đó với bản dịch tương ứng, không gộp đoạn, không bỏ sót đoạn, không thêm lời bình luận hay ghi chú ngoài bản dịch.
4. Giữ các dấu câu nghệ thuật hợp lý (dấu ngoặc kép thoại, dấu ba chấm, ngắt nhịp cảm xúc). Nếu đoạn chỉ là ký tự phân cách (như "***", "---") hoặc số chương ngắn, giữ nguyên hoặc dịch tự nhiên ngắn gọn.
5. Phong cách dịch ưu tiên: ${styleObj.instruction}`
  ];

  const contextBlock = formatNovelContextBlock(novelProfile);
  if (contextBlock) {
    blocks.push(contextBlock);
  }

  if (customInstructions && customInstructions.trim()) {
    blocks.push(`=== YÊU CẦU BỔ SUNG CỦA NGƯỜI ĐỌC ===\n${customInstructions.trim()}`);
  }

  return blocks.join('\n\n');
}

/**
 * Builds the user prompt for translating a batch of indexed paragraphs,
 * optionally including rolling context from the end of the previous batch.
 */
export function buildTranslationUserPrompt({ paragraphs, previousContext = [] }) {
  const parts = [];

  if (Array.isArray(previousContext) && previousContext.length > 0) {
    parts.push(
      'Ngữ cảnh 2–3 đoạn liền trước (CHỈ ĐỂ THAM KHẢO giữ mạch xưng hô và bối cảnh, KHÔNG dịch lại phần này):'
    );
    for (const item of previousContext.slice(-3)) {
      parts.push(`- Gốc: ${item.original}`);
      parts.push(`  Đã dịch: ${item.translated}`);
    }
    parts.push('');
  }

  parts.push('Hãy dịch các đoạn văn sau và trả về đúng JSON theo schema yêu cầu (giữ nguyên mã id của từng đoạn):');
  parts.push(
    JSON.stringify(
      paragraphs.map((p) => ({ id: p.id, text: p.text })),
      null,
      2
    )
  );

  return parts.join('\n');
}
