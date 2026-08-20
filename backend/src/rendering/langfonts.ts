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

/**
 * Latin-script Whisper language codes. The user-selectable fonts in `fonts/`
 * are all Latin-only, so these render with no override needed.
 */
const LATIN_LANGS = [
  'af', 'sq', 'az', 'eu', 'bs', 'br', 'ca', 'hr', 'cs', 'da', 'nl', 'en',
  'et', 'fo', 'fi', 'fr', 'gl', 'de', 'ht', 'ha', 'haw', 'hu', 'is', 'id',
  'it', 'jv', 'jw', 'la', 'lv', 'lb', 'ln', 'lt', 'mg', 'ms', 'mt', 'mi',
  'nn', 'no', 'oc', 'pl', 'pt', 'ro', 'sk', 'sl', 'sn', 'so', 'es', 'su',
  'sw', 'sv', 'tl', 'tr', 'tk', 'vi', 'cy', 'yo',
];

/**
 * Languages whose script the shipped fonts can actually draw: the Latin set
 * above plus every script that has a LANG_RENDER override (Arabic, Nastaliq,
 * Devanagari). This list is bounded by what `fonts/` ships and by nothing
 * else — the Docker image installs no font packages, so `fontsdir` is the
 * whole font universe libass sees. Hebrew, Greek, Thai, CJK, Hangul, Bengali,
 * Tamil and Cyrillic have no font here and would burn in as tofu, so an
 * auto-detected native track in one of them is dropped (pipeline.service).
 * Add a font to `fonts/` (plus a LANG_RENDER entry) before adding a code.
 */
export const RENDERABLE_LANGS = new Set([...LATIN_LANGS, ...Object.keys(LANG_RENDER)]);
