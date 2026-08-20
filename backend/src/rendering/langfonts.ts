/**
 * Burn-time render overrides for scripts the user-selectable Latin fonts
 * can't display. Fonts live in fonts/ (passed to FFmpeg via fontsdir).
 * `scale` compensates for scripts whose glyphs run small at a given point
 * size (Nastaliq especially). Languages not listed use the style font;
 * libass falls back to system fonts for missing glyphs.
 */
export const LANG_RENDER: Record<string, { font: string; scale?: number }> = {
  ur: { font: 'Noto Nastaliq Urdu', scale: 1.3 },
  ar: { font: 'Noto Naskh Arabic', scale: 1.1 },
  fa: { font: 'Noto Naskh Arabic', scale: 1.1 },
  hi: { font: 'Noto Sans Devanagari', scale: 1.1 },
};

/**
 * Right-to-left languages. Used for paragraph direction when reordering word
 * runs into visual order at burn time (see rendering/bidi.ts).
 */
export const RTL_LANGS = new Set(['ar', 'fa', 'he', 'ur']);
