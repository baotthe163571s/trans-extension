/**
 * Shared constants for NovelLens AI.
 * Centralizes supported languages, recommended Gemini models, default settings,
 * and message action identifiers used between popup, options, content scripts, and service worker.
 */

export const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta';

export const DEFAULT_MODELS = [
  {
    id: 'gemini-3.5-flash-lite',
    label: 'Gemini 3.5 Flash-Lite (Nhanh & Tiết kiệm — Khuyên dùng)',
    description: 'Tốc độ cao, chi phí thấp nhất dòng Gemini 3, phù hợp dịch chương dài.'
  },
  {
    id: 'gemini-3.8-flash',
    label: 'Gemini 3.8 Flash (Văn phong xuất sắc nhất)',
    description: 'Hiểu ngữ cảnh sâu, câu cú mượt mà, phù hợp chương nhiều hội thoại phức tạp.'
  },
  {
    id: 'gemini-3.6-flash',
    label: 'Gemini 3.6 Flash (Cân bằng tốc độ & chất lượng)',
    description: 'Cân bằng tốt giữa chất lượng dịch văn học và tốc độ phản hồi.'
  },
  {
    id: 'gemini-2.5-flash-lite',
    label: 'Gemini 2.5 Flash-Lite (Siêu nhẹ)',
    description: 'Dòng tiết kiệm ổn định, chi phí rất thấp.'
  }
];

export const SOURCE_LANGUAGES = [
  { code: 'auto', name: 'Tự động nhận diện', nativeName: 'Auto Detect' },
  { code: 'en', name: 'Tiếng Anh', nativeName: 'English' },
  { code: 'ja', name: 'Tiếng Nhật', nativeName: '日本語' },
  { code: 'zh', name: 'Tiếng Trung', nativeName: '中文' },
  { code: 'ko', name: 'Tiếng Hàn', nativeName: '한국어' },
  { code: 'vi', name: 'Tiếng Việt', nativeName: 'Tiếng Việt' },
  { code: 'fr', name: 'Tiếng Pháp', nativeName: 'Français' },
  { code: 'de', name: 'Tiếng Đức', nativeName: 'Deutsch' },
  { code: 'es', name: 'Tiếng Tây Ban Nha', nativeName: 'Español' },
  { code: 'ru', name: 'Tiếng Nga', nativeName: 'Русский' }
];

export const TARGET_LANGUAGES = SOURCE_LANGUAGES.filter((l) => l.code !== 'auto');

export const DISPLAY_MODES = {
  REPLACE: 'replace',
  BILINGUAL: 'bilingual'
};

export const TRANSLATION_STYLES = [
  {
    id: 'natural-ln',
    label: 'Light Novel tự nhiên (mặc định)',
    instruction: 'Dịch tự nhiên, trôi chảy như dịch giả Light Novel chuyên nghiệp, câu thoại sống động, đúng sắc thái nhân vật.'
  },
  {
    id: 'xianxia',
    label: 'Tiên hiệp / Huyền huyễn (Hán Việt)',
    instruction: 'Sử dụng từ Hán Việt hợp lý cho chiêu thức, cảnh giới, danh xưng, giữ khí chất cổ trang/huyền huyễn nhưng vẫn dễ đọc.'
  },
  {
    id: 'western-fantasy',
    label: 'Fantasy phương Tây (Trang trọng)',
    instruction: 'Giữ tên riêng phương Tây nguyên bản hoặc phiên âm chuẩn, văn phong giàu hình ảnh, mượt mà, không lạm dụng Hán Việt.'
  },
  {
    id: 'faithful',
    label: 'Sát nghĩa (Học ngoại ngữ)',
    instruction: 'Dịch sát cấu trúc và sắc thái nguyên tác, tránh thêm bớt ý, vẫn đảm bảo tiếng Việt tự nhiên.'
  }
];

export const DEFAULT_CLOUD_DB_API_URL = 'https://novellens-bridge-api.onrender.com';
export const DEFAULT_LOCAL_DB_API_URL = 'http://localhost:3845';

export const DEFAULT_SETTINGS = {
  apiKey: '',
  model: 'gemini-3.5-flash-lite',
  researchModel: 'gemini-3.8-flash',
  sourceLang: 'auto',
  targetLang: 'vi',
  displayMode: DISPLAY_MODES.REPLACE,
  translationStyle: 'natural-ln',
  batchCharLimit: 3200,
  showFloatingToolbar: true,
  useSearchGrounding: true,
  activeNovelId: null,
  customInstructions: '',
  // Gemini Ultra Gem Mode (0 API quota)
  geminiGemUrl: 'https://gemini.google.com/app',
  geminiOpenMode: 'popup', // 'popup' (side-panel-like docked window) | 'tab' (single reused tab)
  geminiResetEvery: 3,
  geminiAutoPasteSend: true,
  geminiAutoPullBack: true,
  geminiHideAfterFirst: true,
  // Automation on Next / Back chapter & Domain Guard (0 API quota)
  extensionEnabled: true,
  readerType: null, // null (mode picker) | 'web-novel' | 'manga'
  webNovelPaused: false,
  autoDetectChapterNav: true,
  autoTranslateInfiniteScroll: false,
  autoTranslateGemini: true,
  autoTranslateApi: false,
  autoDisableOnDomainChange: true,
  activeReadingDomain: '',
  lastAutoDisableNote: '',
  // Manga / Webtoon dedicated settings (fully independent from Web Novel settings)
  mangaFeatureEnabled: true,
  mangaPaused: false,
  mangaSourceLang: 'auto',
  mangaTargetLang: 'vi',
  mangaMaskMode: 'smart', // 'smart' | 'blur' | 'solid-fill'
  mangaBatchSize: 4,
  mangaTranslateSfx: true,
  mangaGemUrl: 'https://gemini.google.com/app',
  mangaOpenMode: 'popup', // 'popup' | 'tab'
  mangaResetEvery: 4,
  mangaHideAfterFirst: true,
  mangaCompactPrompt: false,
  mangaAutoDetectNav: true,
  mangaAutoInfiniteScroll: false,
  mangaAutoTranslateGemini: true,
  mangaAutoDisableOnDomainChange: true,
  mangaShowFloatingToolbar: true,
  mangaGrayscaleForAi: true,
  // Hybrid Cloud / Local MySQL Database Cache & Member Sync (via Bridge Server)
  settingsSchemaVersion: 2,
  dbSyncEnabled: true,
  dbPreset: 'cloud', // 'cloud' | 'local'
  dbApiUrl: DEFAULT_CLOUD_DB_API_URL,
  dbCloudUrl: DEFAULT_CLOUD_DB_API_URL,
  autoTrackReadHistory: true,
  // Custom AI Voice Reader (VieNeu-TTS / OpenAI-compatible /v1/audio/speech)
  customTtsUrl: '',
  customTtsApiKey: '',
  customTtsVoice: '',
  customTtsModel: 'vieneu-tts',
  ttsBgmTheme: 'off', // 'off' | 'review-chill' | 'cinematic' | 'ancient' | 'custom'
  ttsBgmVolume: 18,
  ttsVoiceVolume: 100,
  ttsCustomBgmUrl: '',
  ttsAutoNextChapter: false,
  ttsRoleMode: 'single', // 'single' (1 vai) | 'dialogue' (Phân vai: dẫn chuyện + lời thoại)
  ttsDialogueVoice: 'vieneu:Hải Đăng',
  zenTheme: 'sepia', // 'dark' | 'sepia' | 'light'
  zenFontSize: 19
};

export const STORAGE_KEYS = {
  SETTINGS: 'novellens_settings',
  NOVELS: 'novellens_novels',
  SITE_BINDINGS: 'novellens_site_bindings',
  TRANSLATION_CACHE: 'novellens_cache',
  MANGA_CHAPTER_CACHE: 'novellens_manga_chapter_cache',
  ULTRA_SESSION: 'novellens_ultra_session',
  DEBUG_LOGS: 'novellens_debug_logs',
  AUTH_SESSIONS: 'novellens_auth_sessions'
};

export const ACTIONS = {
  // Background API actions
  RESEARCH_NOVEL: 'RESEARCH_NOVEL',
  TRANSLATE_BATCH: 'TRANSLATE_BATCH',
  FETCH_MODELS: 'FETCH_MODELS',
  TEST_API_KEY: 'TEST_API_KEY',
  GET_STATE_FOR_URL: 'GET_STATE_FOR_URL',
  SAVE_SETTINGS: 'SAVE_SETTINGS',
  SAVE_NOVEL: 'SAVE_NOVEL',
  DELETE_NOVEL: 'DELETE_NOVEL',
  BIND_SITE_TO_NOVEL: 'BIND_SITE_TO_NOVEL',
  CLEAR_CACHE: 'CLEAR_CACHE',
  OPEN_GEMINI_ULTRA: 'OPEN_GEMINI_ULTRA',
  FOCUS_GEMINI_ULTRA: 'FOCUS_GEMINI_ULTRA',
  RESET_GEMINI_ULTRA_SESSION: 'RESET_GEMINI_ULTRA_SESSION',
  PULL_GEMINI_ULTRA_TRANSLATION: 'PULL_GEMINI_ULTRA_TRANSLATION',
  FETCH_IMAGE_DATA_URL: 'FETCH_IMAGE_DATA_URL',
  TRANSLATE_MANGA_BATCH_ULTRA: 'TRANSLATE_MANGA_BATCH_ULTRA',
  START_MANGA_CHAPTER_JOB: 'START_MANGA_CHAPTER_JOB',
  STOP_MANGA_CHAPTER_JOB: 'STOP_MANGA_CHAPTER_JOB',
  GET_MANGA_JOB_STATUS: 'GET_MANGA_JOB_STATUS',
  GET_MANGA_CHAPTER_CACHE: 'GET_MANGA_CHAPTER_CACHE',
  SAVE_MANGA_CHAPTER_CACHE: 'SAVE_MANGA_CHAPTER_CACHE',
  DB_TEST_CONNECTION: 'DB_TEST_CONNECTION',
  DB_LOOKUP_CHAPTER: 'DB_LOOKUP_CHAPTER',
  DB_SAVE_CHAPTER: 'DB_SAVE_CHAPTER',
  DB_LIST_CHAPTERS: 'DB_LIST_CHAPTERS',
  DB_LIST_STORIES: 'DB_LIST_STORIES',
  DB_GET_CHAPTER: 'DB_GET_CHAPTER',
  DB_UPDATE_CHAPTER: 'DB_UPDATE_CHAPTER',
  DB_DELETE_CHAPTER: 'DB_DELETE_CHAPTER',
  // Phase 2 Auth & Reading History actions (Member Tier)
  AUTH_GET_STATUS: 'AUTH_GET_STATUS',
  AUTH_REGISTER: 'AUTH_REGISTER',
  AUTH_LOGIN: 'AUTH_LOGIN',
  AUTH_UPDATE_PROFILE: 'AUTH_UPDATE_PROFILE',
  AUTH_LOGOUT: 'AUTH_LOGOUT',
  HISTORY_UPSERT: 'HISTORY_UPSERT',
  HISTORY_LOOKUP_CURRENT: 'HISTORY_LOOKUP_CURRENT',
  HISTORY_LIST: 'HISTORY_LIST',
  HISTORY_RESUME_LIST: 'HISTORY_RESUME_LIST',
  HISTORY_DELETE: 'HISTORY_DELETE',
  ADMIN_GET_OVERVIEW: 'ADMIN_GET_OVERVIEW',
  ADMIN_TOGGLE_FEATURE: 'ADMIN_TOGGLE_FEATURE',
  GET_DEBUG_LOGS: 'GET_DEBUG_LOGS',
  CLEAR_DEBUG_LOGS: 'CLEAR_DEBUG_LOGS',
  TTS_SYNTHESIZE: 'TTS_SYNTHESIZE',
  R2_GET_AUDIO_CHUNK: 'R2_GET_AUDIO_CHUNK',
  R2_PUT_AUDIO_CHUNK: 'R2_PUT_AUDIO_CHUNK',
  R2_AUDIO_CHAPTER_STATUS: 'R2_AUDIO_CHAPTER_STATUS',
  R2_AUDIO_CHAPTER_DOWNLOAD: 'R2_AUDIO_CHAPTER_DOWNLOAD',
  R2_AUDIO_CHAPTER_DELETE: 'R2_AUDIO_CHAPTER_DELETE',
  FAST_VIDEO_RENDER: 'FAST_VIDEO_RENDER',
  OPEN_OPTIONS_SECTION: 'OPEN_OPTIONS_SECTION',
  TTS_LOCK_CLAIM: 'TTS_LOCK_CLAIM',
  TTS_LOCK_RELEASE: 'TTS_LOCK_RELEASE',

  // Content script actions
  CONTENT_PING: 'CONTENT_PING',
  CONTENT_GET_STATUS: 'CONTENT_GET_STATUS',
  CONTENT_START_TRANSLATE: 'CONTENT_START_TRANSLATE',
  CONTENT_STOP_TRANSLATE: 'CONTENT_STOP_TRANSLATE',
  CONTENT_SET_DISPLAY_MODE: 'CONTENT_SET_DISPLAY_MODE',
  CONTENT_RESTORE_ORIGINAL: 'CONTENT_RESTORE_ORIGINAL',
  CONTENT_START_PICKER: 'CONTENT_START_PICKER',
  CONTENT_UPDATE_TOOLBAR: 'CONTENT_UPDATE_TOOLBAR',
  CONTENT_TRANSLATE_SELECTION: 'CONTENT_TRANSLATE_SELECTION',
  CONTENT_EXTRACT_FOR_GEMINI_ULTRA: 'CONTENT_EXTRACT_FOR_GEMINI_ULTRA',
  CONTENT_APPLY_ULTRA_TRANSLATION: 'CONTENT_APPLY_ULTRA_TRANSLATION',
  CONTENT_START_MANGA_TRANSLATE: 'CONTENT_START_MANGA_TRANSLATE',
  CONTENT_STOP_MANGA_TRANSLATE: 'CONTENT_STOP_MANGA_TRANSLATE',
  CONTENT_TOGGLE_MANGA_OVERLAY: 'CONTENT_TOGGLE_MANGA_OVERLAY',
  CONTENT_CLEAR_MANGA_OVERLAY: 'CONTENT_CLEAR_MANGA_OVERLAY',
  CONTENT_APPLY_MANGA_BATCH: 'CONTENT_APPLY_MANGA_BATCH',
  CONTENT_TRANSLATE_SINGLE_IMAGE: 'CONTENT_TRANSLATE_SINGLE_IMAGE',
  CONTENT_EXPORT_MANGA_CHAPTER: 'CONTENT_EXPORT_MANGA_CHAPTER',
  CONTENT_RESUME_POSITION: 'CONTENT_RESUME_POSITION'
};

export function getLanguageName(code) {
  const found = SOURCE_LANGUAGES.find((l) => l.code === code);
  return found ? found.name : code;
}

export function getLanguageEnglishName(code) {
  const map = {
    auto: 'Auto-detected language',
    en: 'English',
    ja: 'Japanese',
    zh: 'Chinese',
    ko: 'Korean',
    vi: 'Vietnamese',
    fr: 'French',
    de: 'German',
    es: 'Spanish',
    ru: 'Russian'
  };
  return map[code] || code;
}
