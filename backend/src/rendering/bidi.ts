/**
 * Token-granular Unicode Bidi Algorithm, rule L2.
 *
 * libass lays tag-separated runs out left-to-right in the order the ASS file
 * supplies them (measured: see the design spec). So to highlight individual
 * words in right-to-left text we must hand libass the words already in visual
 * order. Word granularity is sufficient because highlighting is word-granular;
 * Arabic-script letters only join within a word, never across a space.
 */

/** Arabic, Hebrew, Syriac, Thaana + Arabic presentation forms. */
const RTL_CHAR = /[֐-ࣿיִ-﷿ﹰ-﻿]/;
/** Latin, Latin-1 Supplement and Extended-A letters. */
const LTR_CHAR = /[A-Za-zÀ-ɏ]/;

export type Dir = 'rtl' | 'ltr';

/**
 * Resolve each token to a strong direction. Tokens with no strong character
 * (numbers, punctuation) inherit from the previous token, falling back to the
 * paragraph direction.
 */
export function resolveDirections(tokens: string[], paragraphRtl: boolean): Dir[] {
  let last: Dir = paragraphRtl ? 'rtl' : 'ltr';
  return tokens.map((t) => {
    if (RTL_CHAR.test(t)) last = 'rtl';
    else if (LTR_CHAR.test(t)) last = 'ltr';
    return last;
  });
}

/**
 * Token indices in left-to-right visual order.
 *
 * Rule L2: lay the tokens out in paragraph order, then reverse each maximal
 * run whose direction opposes the paragraph. For an RTL paragraph that means
 * reversing everything, then un-reversing each embedded LTR run so multi-word
 * English phrases still read forwards.
 */
export function visualOrder(tokens: string[], paragraphRtl: boolean): number[] {
  const dirs = resolveDirections(tokens, paragraphRtl);
  const out = tokens.map((_, i) => i);
  if (paragraphRtl) out.reverse();

  const opposing: Dir = paragraphRtl ? 'ltr' : 'rtl';
  let i = 0;
  while (i < out.length) {
    if (dirs[out[i]] !== opposing) {
      i++;
      continue;
    }
    let j = i;
    while (j + 1 < out.length && dirs[out[j + 1]] === opposing) j++;
    const run = out.slice(i, j + 1).reverse();
    for (let k = i; k <= j; k++) out[k] = run[k - i];
    i = j + 1;
  }
  return out;
}
