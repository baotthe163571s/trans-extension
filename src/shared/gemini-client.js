/**
 * Google Gemini REST API client for NovelLens AI.
 *
 * Compatible with Gemini 2.5, 3.5, 3.6, 3.8 and newer models:
 * - Authenticates via `x-goog-api-key` header
 * - Avoids deprecated sampling params (temperature/topP/topK/candidateCount)
 * - Supports Google Search Grounding (`tools: [{ google_search: {} }]`) for novel research
 * - Uses structured JSON outputs (`responseMimeType` + `responseSchema`) for 1-to-1 batch translation
 */

import { GEMINI_API_BASE } from './constants.js';
import {
  buildNovelResearchPrompt,
  buildTranslationSystemInstruction,
  buildTranslationUserPrompt
} from './prompts.js';

const RETRYABLE_STATUS = new Set([429, 500, 502, 503, 504]);

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Extracts raw text from Gemini generateContent candidate parts.
 */
export function extractCandidateText(apiResponse) {
  const candidate = apiResponse?.candidates?.[0];
  if (!candidate) {
    const blockReason = apiResponse?.promptFeedback?.blockReason;
    if (blockReason) {
      throw new Error(`Nội dung bị bộ lọc an toàn Gemini chặn (${blockReason}).`);
    }
    throw new Error('Gemini không trả về kết quả nào.');
  }
  const parts = candidate?.content?.parts || [];
  const textParts = parts
    .filter((p) => typeof p.text === 'string' && !p.thought)
    .map((p) => p.text);
  const combined = textParts.join('\n').trim();
  if (!combined) {
    const finishReason = candidate.finishReason;
    throw new Error(`Phản hồi trống từ Gemini (finishReason: ${finishReason || 'UNKNOWN'}).`);
  }
  return combined;
}

/**
 * Resiliently parses JSON from a model response that may contain markdown code fences
 * or extra leading/trailing commentary (common when Google Search Grounding is active).
 */
export function parseJsonResilient(rawText) {
  if (!rawText || typeof rawText !== 'string') {
    throw new Error('Không thể phân tích JSON từ văn bản rỗng.');
  }

  const trimmed = rawText.trim();

  // 1. Direct parse
  try {
    return JSON.parse(trimmed);
  } catch {
    // continue
  }

  // 2. Extract fenced ```json ... ``` block
  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch && fenceMatch[1]) {
    try {
      return JSON.parse(fenceMatch[1].trim());
    } catch {
      // continue
    }
  }

  // 3. Extract outermost { ... } or [ ... ]
  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    const candidate = trimmed.slice(firstBrace, lastBrace + 1);
    try {
      return JSON.parse(candidate);
    } catch {
      // continue
    }
  }

  const firstBracket = trimmed.indexOf('[');
  const lastBracket = trimmed.lastIndexOf(']');
  if (firstBracket !== -1 && lastBracket > firstBracket) {
    const candidate = trimmed.slice(firstBracket, lastBracket + 1);
    try {
      return JSON.parse(candidate);
    } catch {
      // continue
    }
  }

  throw new Error('Không thể phân tích dữ liệu JSON từ phản hồi của Gemini.');
}

/**
 * Extracts Google Search grounding citations and executed queries from the API response.
 */
export function extractGroundingInfo(apiResponse) {
  const meta = apiResponse?.candidates?.[0]?.groundingMetadata;
  if (!meta) {
    return { grounded: false, searchQueries: [], sources: [] };
  }

  const searchQueries = Array.isArray(meta.webSearchQueries)
    ? meta.webSearchQueries.filter(Boolean)
    : [];

  const chunks = Array.isArray(meta.groundingChunks) ? meta.groundingChunks : [];
  const seenUrls = new Set();
  const sources = [];
  for (const chunk of chunks) {
    const web = chunk?.web;
    if (web?.uri && !seenUrls.has(web.uri)) {
      seenUrls.add(web.uri);
      sources.push({
        title: web.title || web.uri,
        url: web.uri
      });
    }
  }

  return {
    grounded: searchQueries.length > 0 || sources.length > 0,
    searchQueries,
    sources: sources.slice(0, 8)
  };
}

/**
 * Low-level Gemini generateContent caller with automatic retry on transient 429/5xx errors.
 */
export async function callGeminiGenerateContent({
  apiKey,
  model,
  body,
  fetchImpl = fetch,
  maxRetries = 2
}) {
  if (!apiKey || !apiKey.trim()) {
    throw new Error('Chưa nhập Google Gemini API Key. Hãy vào mục Cài đặt để nhập khóa API.');
  }

  const cleanModel = (model || 'gemini-3.5-flash-lite').replace(/^models\//, '');
  const endpoint = `${GEMINI_API_BASE}/models/${encodeURIComponent(cleanModel)}:generateContent`;

  let lastError = null;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const response = await fetchImpl(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey.trim()
        },
        body: JSON.stringify(body)
      });

      const payload = await response.json().catch(() => ({}));

      if (!response.ok) {
        const apiMessage = payload?.error?.message || `HTTP ${response.status}`;
        if (RETRYABLE_STATUS.has(response.status) && attempt < maxRetries) {
          await delay(800 * Math.pow(2, attempt));
          continue;
        }
        if (response.status === 400 && /API key not valid/i.test(apiMessage)) {
          throw new Error('Gemini API Key không hợp lệ. Vui lòng kiểm tra lại trong Google AI Studio.');
        }
        if (response.status === 403) {
          throw new Error(`API Key không có quyền truy cập model "${cleanModel}": ${apiMessage}`);
        }
        if (response.status === 404) {
          throw new Error(
            `Không tìm thấy model "${cleanModel}". Hãy bấm "Tải danh sách model" trong Cài đặt để chọn model khả dụng.`
          );
        }
        if (response.status === 429) {
          throw new Error('Vượt giới hạn tốc độ (Rate Limit / Quota) của Gemini API. Vui lòng đợi vài giây rồi thử lại.');
        }
        throw new Error(`Lỗi Gemini API (${response.status}): ${apiMessage}`);
      }

      return payload;
    } catch (err) {
      lastError = err;
      // Network error retry
      if (attempt < maxRetries && err instanceof TypeError) {
        await delay(800 * Math.pow(2, attempt));
        continue;
      }
      throw err;
    }
  }

  throw lastError || new Error('Không thể kết nối tới Gemini API.');
}

/**
 * Fetches available Gemini text/multimodal models for the user's API key.
 */
export async function fetchAvailableModels(apiKey, fetchImpl = fetch) {
  if (!apiKey || !apiKey.trim()) {
    throw new Error('Vui lòng nhập API Key trước khi tải danh sách model.');
  }
  const response = await fetchImpl(`${GEMINI_API_BASE}/models?pageSize=100`, {
    method: 'GET',
    headers: {
      'x-goog-api-key': apiKey.trim()
    }
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data?.error?.message || `Không thể tải danh sách model (HTTP ${response.status}).`);
  }

  const models = Array.isArray(data.models) ? data.models : [];
  return models
    .filter((m) => {
      const methods = m.supportedGenerationMethods || [];
      const id = (m.name || '').replace(/^models\//, '');
      return (
        methods.includes('generateContent') &&
        /^gemini-/i.test(id) &&
        !/(tts|audio|live|embedding|imagen|veo|robotics|computer-use)/i.test(id)
      );
    })
    .map((m) => ({
      id: (m.name || '').replace(/^models\//, ''),
      label: m.displayName || (m.name || '').replace(/^models\//, ''),
      description: m.description || ''
    }));
}

/**
 * Researches a novel using Gemini + Google Search Grounding to build a structured
 * Novel Context Profile (characters, pronouns, tone, glossary, summary, sources).
 */
export async function researchNovelContext({
  apiKey,
  model = 'gemini-3.8-flash',
  title,
  sourceLang = 'auto',
  targetLang = 'vi',
  useSearchGrounding = true,
  fetchImpl = fetch
}) {
  if (!title || !title.trim()) {
    throw new Error('Vui lòng nhập tên truyện cần tra cứu.');
  }

  const prompt = buildNovelResearchPrompt({ title, sourceLang, targetLang });

  const baseBody = {
    contents: [
      {
        role: 'user',
        parts: [{ text: prompt }]
      }
    ]
  };

  let apiResponse;
  let usedSearch = false;

  if (useSearchGrounding) {
    try {
      apiResponse = await callGeminiGenerateContent({
        apiKey,
        model,
        body: {
          ...baseBody,
          tools: [{ google_search: {} }]
        },
        fetchImpl
      });
      usedSearch = true;
    } catch (err) {
      // If search grounding fails due to tool unsupported on a custom model, gracefully retry without tool
      if (/google_search|search.*not supported|tool/i.test(err.message)) {
        apiResponse = await callGeminiGenerateContent({
          apiKey,
          model,
          body: baseBody,
          fetchImpl
        });
        usedSearch = false;
      } else {
        throw err;
      }
    }
  } else {
    apiResponse = await callGeminiGenerateContent({
      apiKey,
      model,
      body: baseBody,
      fetchImpl
    });
  }

  const rawText = extractCandidateText(apiResponse);
  const parsed = parseJsonResilient(rawText);
  const grounding = extractGroundingInfo(apiResponse);

  const normalizeCharacter = (c) => ({
    nameOriginal: String(c?.nameOriginal || c?.name || '').trim(),
    nameTranslated: String(c?.nameTranslated || c?.nameOriginal || c?.name || '').trim(),
    gender: String(c?.gender || '').trim(),
    personality: String(c?.personality || '').trim(),
    pronouns: String(c?.pronouns || '').trim()
  });

  const normalizeGlossary = (g) => ({
    term: String(g?.term || g?.original || '').trim(),
    translation: String(g?.translation || g?.translated || '').trim(),
    note: String(g?.note || '').trim()
  });

  return {
    queryTitle: title.trim(),
    canonicalTitle: String(parsed.canonicalTitle || title.trim()).trim(),
    vietnameseTitle: String(parsed.vietnameseTitle || '').trim(),
    genre: String(parsed.genre || '').trim(),
    toneAndStyle: String(parsed.toneAndStyle || '').trim(),
    summary: String(parsed.summary || '').trim(),
    pronounRules: String(parsed.pronounRules || '').trim(),
    characters: Array.isArray(parsed.characters)
      ? parsed.characters.map(normalizeCharacter).filter((c) => c.nameOriginal || c.nameTranslated)
      : [],
    glossary: Array.isArray(parsed.glossary)
      ? parsed.glossary.map(normalizeGlossary).filter((g) => g.term)
      : [],
    sources: grounding.sources,
    searchQueries: grounding.searchQueries,
    grounded: usedSearch && grounding.grounded
  };
}

/**
 * Returns the fastest valid thinkingConfig for a given Gemini model ID
 * so chapter translation doesn't waste 10-20s on unnecessary chain-of-thought.
 */
export function getFastThinkingConfig(modelId) {
  const id = (modelId || '').toLowerCase();
  if (id.includes('gemini-3.8')) {
    return { thinkingLevel: 'LOW' };
  }
  if (id.includes('gemini-3')) {
    return { thinkingLevel: 'MINIMAL' };
  }
  if (id.includes('gemini-2.5')) {
    return { thinkingBudget: 0 };
  }
  return null;
}

/**
 * Translates a batch of paragraphs ({ id, text }) using structured JSON output
 * so every paragraph aligns 1-to-1 with its original DOM element.
 */
export async function translateParagraphBatch({
  apiKey,
  model = 'gemini-3.5-flash-lite',
  paragraphs,
  sourceLang = 'auto',
  targetLang = 'vi',
  novelProfile = null,
  styleId = 'natural-ln',
  customInstructions = '',
  previousContext = [],
  fetchImpl = fetch
}) {
  if (!Array.isArray(paragraphs) || paragraphs.length === 0) {
    return {};
  }

  const systemText = buildTranslationSystemInstruction({
    sourceLang,
    targetLang,
    novelProfile,
    styleId,
    customInstructions
  });

  const userText = buildTranslationUserPrompt({
    paragraphs,
    previousContext
  });

  const baseGenConfig = {
    responseMimeType: 'application/json',
    responseSchema: {
      type: 'OBJECT',
      properties: {
        translations: {
          type: 'ARRAY',
          items: {
            type: 'OBJECT',
            properties: {
              id: { type: 'STRING' },
              text: { type: 'STRING' }
            },
            required: ['id', 'text']
          }
        }
      },
      required: ['translations']
    }
  };

  const thinkingConfig = getFastThinkingConfig(model);
  const body = {
    systemInstruction: {
      parts: [{ text: systemText }]
    },
    contents: [
      {
        role: 'user',
        parts: [{ text: userText }]
      }
    ],
    generationConfig: thinkingConfig
      ? { ...baseGenConfig, thinkingConfig }
      : baseGenConfig
  };

  let apiResponse;
  try {
    apiResponse = await callGeminiGenerateContent({
      apiKey,
      model,
      body,
      fetchImpl
    });
  } catch (err) {
    // Fallback gracefully if a custom model rejects thinkingConfig
    if (thinkingConfig && /thinking|unknown name|invalid/i.test(err.message)) {
      apiResponse = await callGeminiGenerateContent({
        apiKey,
        model,
        body: { ...body, generationConfig: baseGenConfig },
        fetchImpl
      });
    } else {
      throw err;
    }
  }

  const rawText = extractCandidateText(apiResponse);
  const parsed = parseJsonResilient(rawText);

  const items = Array.isArray(parsed)
    ? parsed
    : Array.isArray(parsed?.translations)
      ? parsed.translations
      : [];

  const resultMap = {};
  for (const item of items) {
    if (item && item.id != null && typeof item.text === 'string') {
      resultMap[String(item.id)] = item.text.trim();
    }
  }

  // Fallback positional mapping if model returned exact array length with mismatched IDs
  if (Object.keys(resultMap).length === 0 && items.length === paragraphs.length) {
    paragraphs.forEach((p, idx) => {
      const candidate = items[idx];
      if (candidate && typeof candidate.text === 'string') {
        resultMap[String(p.id)] = candidate.text.trim();
      }
    });
  }

  return resultMap;
}
