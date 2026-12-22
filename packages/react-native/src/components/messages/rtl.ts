// First strong directional Unicode character determines natural paragraph
// direction (Unicode UAX #9 P2/P3): Hebrew, Arabic, Syriac, Thaana, NKo, etc.
const STRONG_LTR =
  /[A-Za-z\u00C0-\u02B8\u0370-\u058F\u0900-\u1FFF\u2C00-\u2DFF\u3040-\uD7FF]/;
const STRONG_RTL =
  /[\u0590-\u05FF\u0600-\u06FF\u0700-\u074F\u0750-\u077F\u0780-\u07BF\u07C0-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/;

/**
 * True when the first strong directional character in `text` is right-to-left
 * (Arabic, Hebrew, Syriac, Thaana, NKo). Used so RTL bubbles align naturally
 * on the right even when the host app locale is LTR.
 */
export function isRtlParagraph(text: string): boolean {
  for (const ch of text) {
    if (STRONG_RTL.test(ch)) return true;
    if (STRONG_LTR.test(ch)) return false;
  }
  return false;
}
