/**
 * Shared pure helpers for safely identifying Gemini Web Send buttons
 * and strictly rejecting Mic / Voice / Gemini Live / Stop / Tool buttons
 * across both Vietnamese and English Gemini Web UIs.
 */

export const NON_SEND_BUTTON_REGEX =
  /(stop|dừng|ngừng|cancel|hủy|mic|micrô|micro|voice|live|talk|speak|speech|audio|dictat|listen|trò chuyện|nói chuyện|giọng nói|thoại|đàm thoại|âm thanh|ghi âm|cuộc gọi|call|waveform|graphic_eq|record|upload|add|plus|thêm|tải|menu|more|tool|công cụ|model|close|đóng|remove|xóa|attach|đính kèm|image|ảnh|file|tệp|canvas|deep research|nghiên cứu)/i;

export const EXPLICIT_SEND_LABEL_REGEX = /(send|gửi|submit)/i;

export const EXPLICIT_SEND_ICON_REGEX = /(^send$|arrow_upward|send_spark)/i;

/**
 * Evaluates a button descriptor extracted from Gemini's input area.
 * Returns true ONLY for genuine Send buttons; strictly rejects Mic/Voice/Live/Thoại/Stop/Attach controls.
 */
export function isSafeGeminiSendButtonDescriptor({
  ariaLabel = '',
  tooltip = '',
  className = '',
  dataTestId = '',
  fontIcon = '',
  text = '',
  disabled = false
} = {}) {
  if (disabled) return false;

  const combinedText = `${ariaLabel} ${tooltip} ${text}`.trim();
  const combinedMeta = `${className} ${dataTestId} ${fontIcon}`.trim();

  if (NON_SEND_BUTTON_REGEX.test(combinedText)) return false;
  if (
    /(^|[\s_-])(stop|mic|microphone|voice|live|speech|dictation|waveform|graphic_eq|upload|attach|menu|more|tool|close|remove)([\s_-]|$)/i.test(
      combinedMeta
    )
  ) {
    return false;
  }

  if (EXPLICIT_SEND_LABEL_REGEX.test(combinedText)) return true;
  if (/send-button|send_button|submit/i.test(`${className} ${dataTestId}`)) return true;
  if (EXPLICIT_SEND_ICON_REGEX.test(fontIcon.trim())) return true;

  return false;
}
