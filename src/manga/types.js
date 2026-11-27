/**
 * Data types and coordinate helpers for the future Manga / Image Translation module.
 *
 * Gemini Vision returns normalized bounding boxes in [ymin, xmin, ymax, xmax]
 * on a 0..1000 scale. These helpers convert coordinates safely into image pixels
 * for Canvas blur masking and translated text typesetting.
 */

export const MANGA_MASK_MODES = {
  SMART: 'smart',
  BLUR: 'blur',
  SOLID_FILL: 'solid-fill'
};

export const MANGA_TEXT_KINDS = {
  SPEECH: 'speech',
  THOUGHT: 'thought',
  NARRATION: 'narration',
  FLOATING: 'floating',
  SFX: 'sfx'
};

/**
 * Creates a default visual style configuration for overlaid manga text.
 */
export function createDefaultOverlayStyle(overrides = {}) {
  return {
    maskMode: MANGA_MASK_MODES.BLUR,
    blurRadiusPx: 10,
    paddingPx: 4,
    backgroundColor: 'rgba(255, 255, 255, 0.88)',
    textColor: '#111827',
    strokeColor: '#ffffff',
    strokeWidth: 2,
    fontFamily: '"Be Vietnam Pro", "Segoe UI", system-ui, sans-serif',
    minFontSizePx: 11,
    maxFontSizePx: 22,
    ...overrides
  };
}

/**
 * Converts a Gemini normalized bounding box [ymin, xmin, ymax, xmax] (0..1000)
 * into clamped pixel rectangle coordinates { x, y, width, height }.
 */
export function normalizeBBoxToPixels(bbox, imageWidth, imageHeight, paddingPx = 0) {
  if (!Array.isArray(bbox) || bbox.length !== 4) {
    throw new Error('Bounding box must be a 4-element array [ymin, xmin, ymax, xmax].');
  }
  const [ymin, xmin, ymax, xmax] = bbox.map((v) => Math.max(0, Math.min(1000, Number(v) || 0)));
  const x1 = Math.max(0, Math.floor((xmin / 1000) * imageWidth) - paddingPx);
  const y1 = Math.max(0, Math.floor((ymin / 1000) * imageHeight) - paddingPx);
  const x2 = Math.min(imageWidth, Math.ceil((xmax / 1000) * imageWidth) + paddingPx);
  const y2 = Math.min(imageHeight, Math.ceil((ymax / 1000) * imageHeight) + paddingPx);

  return {
    x: x1,
    y: y1,
    width: Math.max(0, x2 - x1),
    height: Math.max(0, y2 - y1)
  };
}
