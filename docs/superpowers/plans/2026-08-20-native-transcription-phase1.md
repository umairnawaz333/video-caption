# Native Transcription + RTL Highlighting (Phase 1) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Transcribe non-English video natively from audio instead of translating it to English and back, and make word-level highlighting work on right-to-left and code-switched caption lines.

**Architecture:** The Whisper sidecar gains a second pass (`task=transcribe`, explicit `language`) that runs in the *same* process as the existing English pass, reusing one loaded model, and returns a list of tracks instead of one segment list. The backend maps those tracks straight into `Job.tracks`. Separately, ASS generation reorders word runs into *visual* order before emitting them, which is what makes RTL highlighting render correctly and lets the existing RTL guard be deleted.

**Tech Stack:** Python 3.14 + faster-whisper (sidecar), NestJS + TypeScript + Jest (backend), Next.js + React + Vitest (frontend), FFmpeg/libass (burn-in).

**Spec:** `docs/superpowers/specs/2026-08-20-native-transcription-design.md`

## Global Constraints

- Phase 1 must require **no model downloads**. Everything here works with the already-cached `small` model. Measured downlink is ~29 KB/s, so any new weights would block the work.
- English-only videos must not regress. When the detected language is `en`, exactly one pass runs and output is byte-identical to today.
- Word text is always stored and edited in **logical** order. Visual reordering happens only at ASS emission time, never in `Job.tracks`.
- Any test that checks run splitting in libass **must use distinct colours per word**. Identical colours collapse into one run and produce a false pass (see spec, "methodological note").
- Argos keeps serving on-demand languages. Do not remove `translation.controller.ts` behaviour.
- Backend unit tests: `cd backend && npx jest <path>`. Frontend: `cd frontend && npx vitest run <path>`.
- Commit after every task. No Claude/AI attribution in commit messages.

## File Structure

| File | Responsibility | Change |
|---|---|---|
| `backend/src/rendering/bidi.ts` | Token-level visual ordering (UBA rule L2). Pure, no deps. | **Create** |
| `backend/src/rendering/bidi.spec.ts` | Tests for the above. | **Create** |
| `backend/src/rendering/ass.ts` | Emit highlighted words in visual order; drop RTL karaoke guard. | Modify |
| `backend/src/rendering/ass.spec.ts` | RTL/code-switched highlight coverage. | Modify |
| `backend/src/processing/chunk.ts` | Duration cap for all segments; per-language width cap. | Modify |
| `backend/src/processing/chunk.spec.ts` | Tests for both caps. | Modify |
| `transcriber/transcribe.py` | Two passes, one model load, multi-track JSON. | Modify |
| `backend/src/processing/transcription.service.ts` | Parse multi-track JSON; pass `--native`; raise timeout. | Modify |
| `backend/src/processing/transcription.service.spec.ts` | Multi-track parsing. | Modify |
| `backend/src/processing/pipeline.service.ts` | Build `Job.tracks` from sidecar tracks. | Modify |
| `backend/src/jobs/types.ts` | Correct the stale `tracks` comment. | Modify |
| `frontend/lib/captionStyle.ts` | `shouldHighlightWords` helper. | Modify |
| `frontend/lib/captionStyle.test.ts` | Test the helper. | Modify |
| `frontend/components/CaptionOverlay.tsx` | Use the helper; drop the RTL guard and now-unused prop. | Modify |

Tasks 1–2 are independent of tasks 3–6 and can be done in either order. Task 7 depends on nothing. Task 8 is optional and depends on 4–6.

---

### Task 1: Token-level visual ordering

The core of the RTL fix. Pure function, no dependencies, fully testable — build it first so the ASS change in Task 2 has something correct to call.

**Files:**
- Create: `backend/src/rendering/bidi.ts`
- Test: `backend/src/rendering/bidi.spec.ts`

**Interfaces:**
- Consumes: nothing.
- Produces: `visualOrder(tokens: string[], paragraphRtl: boolean): number[]` — returns token indices in left-to-right visual order. `resolveDirections(tokens: string[], paragraphRtl: boolean): ('rtl' | 'ltr')[]` is exported for testing.

- [ ] **Step 1: Write the failing test**

Create `backend/src/rendering/bidi.spec.ts`:

```typescript
import { visualOrder, resolveDirections } from './bidi';

describe('resolveDirections', () => {
  it('classifies by script and inherits for neutral tokens', () => {
    expect(resolveDirections(['آج', 'value', '2024'], true)).toEqual(['rtl', 'ltr', 'ltr']);
    // leading neutral falls back to the paragraph direction
    expect(resolveDirections(['2024', 'آج'], true)).toEqual(['rtl', 'rtl']);
  });
});

describe('visualOrder', () => {
  it('leaves a pure LTR line untouched', () => {
    expect(visualOrder(['the', 'first', 'one'], false)).toEqual([0, 1, 2]);
  });

  it('reverses a pure RTL line', () => {
    expect(visualOrder(['آج', 'ہم', 'اس'], true)).toEqual([2, 1, 0]);
  });

  it('keeps a multi-word English run in order inside an RTL line', () => {
    // logical: یہ | the first one | ہے
    // visual L->R must be: ہے | the first one | یہ
    expect(visualOrder(['یہ', 'the', 'first', 'one', 'ہے'], true)).toEqual([4, 1, 2, 3, 0]);
  });

  it('reverses an embedded RTL run inside an LTR line', () => {
    // logical: value | آج ہم | now
    expect(visualOrder(['value', 'آج', 'ہم', 'now'], false)).toEqual([0, 2, 1, 3]);
  });

  it('is a no-op for a single token', () => {
    expect(visualOrder(['آج'], true)).toEqual([0]);
    expect(visualOrder([], true)).toEqual([]);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd backend && npx jest src/rendering/bidi.spec.ts`
Expected: FAIL — `Cannot find module './bidi'`.

- [ ] **Step 3: Write minimal implementation**

Create `backend/src/rendering/bidi.ts`:

```typescript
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
const RTL_CHAR = /[֐-ࣿיִ-﷿ﹰ-﻿]/;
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
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd backend && npx jest src/rendering/bidi.spec.ts`
Expected: PASS, 6 tests.

- [ ] **Step 5: Commit**

```bash
git add backend/src/rendering/bidi.ts backend/src/rendering/bidi.spec.ts
git commit -m "Add token-level bidi visual ordering for caption word runs"
```

---

### Task 2: Emit highlighted words in visual order and remove the RTL guard

**Files:**
- Modify: `backend/src/rendering/ass.ts` (karaoke branch, ~lines 102–172)
- Modify: `backend/src/rendering/ass.spec.ts`

**Interfaces:**
- Consumes: `visualOrder` from Task 1.
- Produces: no signature change. `generateAssTracks` now emits highlight tags for RTL and mixed-script segments where it previously emitted a plain line.

- [ ] **Step 1: Write the failing test**

Append to `backend/src/rendering/ass.spec.ts`:

```typescript
describe('RTL word highlighting', () => {
  const hl: CaptionStyle = {
    ...baseStyle,
    highlight: { enabled: true, color: '#FDE047', mode: 'color' },
  };
  const urduSeg: Segment = {
    id: 'u1', start: 0, end: 1.2, text: 'آج ہم اس',
    words: [
      { start: 0, end: 0.4, text: 'آج' },
      { start: 0.4, end: 0.8, text: 'ہم' },
      { start: 0.8, end: 1.2, text: 'اس' },
    ],
  };

  it('emits one karaoke event per word for an RTL track', () => {
    const ass = generateAssTracks([{ segments: [urduSeg], style: hl, rtl: true }], video);
    const events = ass.split('\n').filter((l) => l.startsWith('Dialogue:'));
    expect(events).toHaveLength(3);
  });

  it('orders RTL words right-to-left in the emitted line', () => {
    const ass = generateAssTracks([{ segments: [urduSeg], style: hl, rtl: true }], video);
    const first = ass.split('\n').find((l) => l.startsWith('Dialogue:'))!;
    const body = first.slice(first.indexOf(',,') + 2);
    // visual left-to-right is the reverse of logical, so 'اس' comes first
    expect(body.indexOf('اس')).toBeLessThan(body.indexOf('ہم'));
    expect(body.indexOf('ہم')).toBeLessThan(body.indexOf('آج'));
  });

  it('keeps an embedded English phrase forwards in a code-switched line', () => {
    const mixed: Segment = {
      id: 'm1', start: 0, end: 1.6, text: 'یہ the first one',
      words: [
        { start: 0, end: 0.4, text: 'یہ' },
        { start: 0.4, end: 0.8, text: 'the' },
        { start: 0.8, end: 1.2, text: 'first' },
        { start: 1.2, end: 1.6, text: 'one' },
      ],
    };
    const ass = generateAssTracks([{ segments: [mixed], style: hl, rtl: true }], video);
    const first = ass.split('\n').find((l) => l.startsWith('Dialogue:'))!;
    const body = first.slice(first.indexOf(',,') + 2);
    expect(body.indexOf('the')).toBeLessThan(body.indexOf('first'));
    expect(body.indexOf('first')).toBeLessThan(body.indexOf('one'));
    // the Urdu word sits to the right of the English run
    expect(body.indexOf('one')).toBeLessThan(body.indexOf('یہ'));
  });

  it('still emits a plain line when highlight is disabled', () => {
    const ass = generateAssTracks([{ segments: [urduSeg], style: baseStyle, rtl: true }], video);
    const events = ass.split('\n').filter((l) => l.startsWith('Dialogue:'));
    expect(events).toHaveLength(1);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd backend && npx jest src/rendering/ass.spec.ts`
Expected: FAIL — the first test gets 1 event instead of 3, because `canSplitWords` is false for `rtl: true`.

- [ ] **Step 3: Write minimal implementation**

In `backend/src/rendering/ass.ts`, add the import at the top:

```typescript
import { visualOrder } from './bidi';
```

Find this exact block. **Keep `const multi` and `const hasWords` — they are
used elsewhere in the function.** Replace only the comment and the three
`driverIdx` lines:

```typescript
  // BEFORE — replace from the comment through the third driverIdx line:
  // Prefer an LTR track with words — RTL lines cannot be karaoke-split.
  let driverIdx = tracks.findIndex((t) => !t.rtl && hasWords(t));
  if (driverIdx === -1) driverIdx = tracks.findIndex(hasWords);
  if (driverIdx === -1) driverIdx = 0;
```

```typescript
  // AFTER:
  // Any track with word timings can drive: word runs are emitted in visual
  // order, so an RTL driver is no longer a problem.
  let driverIdx = tracks.findIndex(hasWords);
  if (driverIdx === -1) driverIdx = 0;
```

Then delete this line entirely (it sits a few lines below, after `const dr`):

```typescript
  // DELETE:
  // RTL drivers may single-word (one word per event is order-safe) but never word-split
  const canSplitWords = !driver.rtl;
```

Note: with Task 6 putting the native track first, `driverIdx` resolves to the
native (often RTL) track, so it drives the karaoke. That is intended.

Replace the karaoke branch's guard and body. The guard loses `!canSplitWords` and `hasRtlText(s.text)`:

```typescript
    if (!dr.style.highlight.enabled || !segWords) {
      return [event(s.start, s.end, assemble(si, dr.tx(s.text)))];
    }

    // karaoke: one event per word. libass lays tag-separated runs out
    // left-to-right in file order, so hand it the words already in visual
    // order — otherwise RTL and code-switched lines come out scrambled.
    const rtlLine = !!driver.rtl || hasRtlText(s.text);
    const order = visualOrder(s.words!.map((w) => w.text), rtlLine);
    return s.words!.map((_, i) => {
      const line = order
        .map((j) => {
          const w = s.words![j];
          if (j !== i) return dr.tx(w.text);
          return dr.style.highlight.mode === 'box'
            ? `${boxOnTag}${dr.tx(w.text)}${boxOffTag}`
            : `${highlightTag}${dr.tx(w.text)}${primaryTag}`;
        })
        .join(' ');
      return event(...wordSpan(s, i), assemble(si, line));
    });
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd backend && npx jest src/rendering/ass.spec.ts`
Expected: PASS, including the pre-existing tests (LTR output must be unchanged — `visualOrder(tokens, false)` is the identity for pure-Latin lines).

- [ ] **Step 5: Update the stale comments**

In `backend/src/rendering/langfonts.ts`, replace the `RTL_LANGS` doc comment:

```typescript
/**
 * Right-to-left languages. Used for paragraph direction when reordering word
 * runs into visual order at burn time (see rendering/bidi.ts).
 */
```

In `backend/src/rendering/ass.ts`, update the `AssTrack.rtl` field comment:

```typescript
  rtl?: boolean;       // right-to-left script: sets paragraph direction for word ordering
```

- [ ] **Step 6: Run the full backend suite**

Run: `cd backend && npx jest`
Expected: PASS, no regressions.

- [ ] **Step 7: Commit**

```bash
git add backend/src/rendering/ass.ts backend/src/rendering/ass.spec.ts backend/src/rendering/langfonts.ts
git commit -m "Highlight words in RTL and code-switched captions via visual-order emission"
```

---

### Task 3: Verify the fix actually renders (visual regression)

Task 2's unit tests assert emission *order*. This task asserts the rendered *pixels*, which is the check that would have caught the original bug. It is a script rather than a unit test because it needs FFmpeg and fonts.

**Files:**
- Create: `backend/test/rtl-render-check.mjs`

**Interfaces:**
- Consumes: `generateAssTracks` output shape only (invoked via a generated ASS file).
- Produces: an executable check; exits non-zero if RTL word order is wrong.

- [ ] **Step 1: Write the check script**

Create `backend/test/rtl-render-check.mjs`:

```javascript
// Renders an RTL karaoke line and asserts word order by locating each word
// by colour. MUST use distinct colours per word: identical colours collapse
// into a single libass run and the test passes even when order is broken.
import { execFileSync } from 'child_process';
import { mkdtempSync, writeFileSync, readFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

const WORDS = ['آج', 'ہم', 'اس', 'نئی', 'فیچر'];
const COLS = ['&H0000FF&', '&H00FF00&', '&HFF0000&', '&H00FFFF&', '&HFF00FF&'];
const W = 1280, H = 200;
const dir = mkdtempSync(join(tmpdir(), 'rtlcheck-'));
const fonts = join(import.meta.dirname, '..', '..', 'fonts');

const header = `[Script Info]
ScriptType: v4.00+
PlayResX: ${W}
PlayResY: ${H}
WrapStyle: 2

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: C,Noto Naskh Arabic,48,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,5,10,10,10,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`;

// visual order for a pure-RTL line is reversed logical order
const visual = [...WORDS.keys()].reverse();
const line = visual.map((j) => `{\\1c${COLS[j]}}${WORDS[j]}`).join(' ');
const assPath = join(dir, 'c.ass');
writeFileSync(assPath, header + `Dialogue: 0,0:00:00.00,0:00:02.00,C,,0,0,0,,${line}\n`);

const raw = join(dir, 'c.raw');
execFileSync('ffmpeg', ['-y', '-hide_banner', '-v', 'error', '-f', 'lavfi', '-i',
  `color=c=black:s=${W}x${H}:r=5:d=2`, '-vf', `ass=${assPath}:fontsdir=${fonts}`,
  '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', raw]);

const buf = readFileSync(raw);
const centre = (test) => {
  let sum = 0, n = 0;
  for (let p = 0; p < W * H; p++) {
    const r = buf[p * 3], g = buf[p * 3 + 1], b = buf[p * 3 + 2];
    if (test(r, g, b)) { sum += p % W; n++; }
  }
  return n === 0 ? null : sum / n;
};
const centres = [
  centre((r, g, b) => r > 100 && g < 80 && b < 80),   // w0 red
  centre((r, g, b) => g > 100 && r < 80 && b < 80),   // w1 green
  centre((r, g, b) => b > 100 && r < 80 && g < 80),   // w2 blue
  centre((r, g, b) => r > 100 && g > 100 && b < 80),  // w3 yellow
  centre((r, g, b) => r > 100 && b > 100 && g < 80),  // w4 magenta
];

let failed = false;
centres.forEach((c, i) => {
  if (c === null) { console.error(`word ${i} not found in render`); failed = true; }
});
if (!failed) {
  for (let i = 0; i < centres.length - 1; i++) {
    if (!(centres[i] > centres[i + 1])) {
      console.error(`word ${i} (x=${centres[i].toFixed(1)}) must be right of word ${i + 1} (x=${centres[i + 1].toFixed(1)})`);
      failed = true;
    }
  }
}
console.log('x-centres:', centres.map((c) => c === null ? 'none' : c.toFixed(1)).join(' '));
console.log(failed ? 'FAIL: RTL word order wrong' : 'PASS: RTL word order correct (descending left-to-right)');
process.exit(failed ? 1 : 0);
```

- [ ] **Step 2: Run the check**

Run: `cd backend && node test/rtl-render-check.mjs`
Expected: `PASS: RTL word order correct`, with x-centres strictly descending (reference measurement was `711.8 685.2 657.3 621.6 580.5`).

- [ ] **Step 3: Commit**

```bash
git add backend/test/rtl-render-check.mjs
git commit -m "Add rendered-pixel check for RTL caption word order"
```

---

### Task 4: Cap caption duration and make width per-language

Fixes the 12.9s caption observed on the real test video, and Nastaliq overflow.

**Files:**
- Modify: `backend/src/processing/chunk.ts`
- Modify: `backend/src/processing/chunk.spec.ts`

**Interfaces:**
- Consumes: nothing from earlier tasks.
- Produces: `chunkSegments(raw: RawSegment[], language = 'en'): Segment[]` — the second parameter is new and optional, so existing call sites keep compiling.

- [ ] **Step 1: Write the failing test**

Append to `backend/src/processing/chunk.spec.ts`:

```typescript
describe('duration cap', () => {
  it('splits a long segment that has no word timings', () => {
    const raw: RawSegment[] = [
      { start: 17.2, end: 30.1, text: 'they do not understand how to move on from here at all' },
    ];
    const chunks = chunkSegments(raw);
    expect(chunks.length).toBeGreaterThan(1);
    for (const c of chunks) expect(c.end - c.start).toBeLessThanOrEqual(3.5 + 1e-9);
    // no text is lost or reordered
    expect(chunks.map((c) => c.text).join(' ')).toBe(
      'they do not understand how to move on from here at all',
    );
    // the split spans the original range exactly
    expect(chunks[0].start).toBeCloseTo(17.2);
    expect(chunks[chunks.length - 1].end).toBeCloseTo(30.1);
  });

  it('leaves a short timing-less segment alone', () => {
    const raw: RawSegment[] = [{ start: 0, end: 2, text: 'short line' }];
    expect(chunkSegments(raw)).toHaveLength(1);
  });

  it('caps duration on the word-timing path too', () => {
    // 9 one-second words: MAX_WORDS alone would allow a 4s chunk, so this
    // only passes once the duration cap applies to the word path as well.
    const words = Array.from({ length: 9 }, (_, i) => ({
      start: i, end: i + 1, text: `w${i}`,
    }));
    const raw: RawSegment[] = [
      { start: 0, end: 9, text: words.map((w) => w.text).join(' '), words },
    ];
    const chunks = chunkSegments(raw);
    expect(chunks.length).toBeGreaterThan(2);
    for (const c of chunks) {
      expect(c.end - c.start).toBeLessThanOrEqual(3.5 + 1e-9);
    }
  });
});

describe('per-language width', () => {
  it('uses a tighter character cap for Urdu than for English', () => {
    const words = [
      { start: 0, end: 0.4, text: 'آجآجآج' },
      { start: 0.4, end: 0.8, text: 'ہمہمہم' },
      { start: 0.8, end: 1.2, text: 'اساساس' },
      { start: 1.2, end: 1.6, text: 'نئینئی' },
    ];
    const raw: RawSegment[] = [{ start: 0, end: 1.6, text: 'آجآجآج ہمہمہم اساساس نئینئی', words }];
    const en = chunkSegments(raw, 'en');
    const ur = chunkSegments(raw, 'ur');
    expect(ur.length).toBeGreaterThan(en.length);
    for (const c of ur) expect(c.text.length).toBeLessThanOrEqual(18);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd backend && npx jest src/processing/chunk.spec.ts`
Expected: FAIL — the timing-less long segment comes back as one chunk of 12.9s.

- [ ] **Step 3: Write minimal implementation**

Replace the constants and the function in `backend/src/processing/chunk.ts`:

```typescript
const MAX_WORDS = 4;
const DEFAULT_MAX_CHARS = 28;
const MAX_GAP_S = 0.8;      // silence longer than this starts a new caption
const MAX_DURATION_S = 3.5; // no caption may sit on screen longer than this

/**
 * Character budget per line by language. Scripts rendered with a size boost
 * (langfonts.ts) occupy more width per character, so they need a tighter cap.
 */
const MAX_CHARS_BY_LANG: Record<string, number> = { ur: 18, ar: 20, fa: 20, he: 20, hi: 22 };

/** Split a segment with no word timings into <=MAX_DURATION_S slices. */
function splitByDuration(seg: RawSegment): Segment[] {
  const dur = seg.end - seg.start;
  if (dur <= MAX_DURATION_S) {
    return [{ id: randomUUID(), start: seg.start, end: seg.end, text: seg.text }];
  }
  const parts = Math.ceil(dur / MAX_DURATION_S);
  const toks = seg.text.split(/\s+/).filter(Boolean);
  if (toks.length === 0) {
    return [{ id: randomUUID(), start: seg.start, end: seg.end, text: seg.text }];
  }
  const per = Math.ceil(toks.length / parts);
  const out: Segment[] = [];
  for (let p = 0; p < parts; p++) {
    const slice = toks.slice(p * per, (p + 1) * per);
    if (slice.length === 0) continue;
    out.push({
      id: randomUUID(),
      start: seg.start + (dur * p) / parts,
      end: seg.start + (dur * (p + 1)) / parts,
      text: slice.join(' '),
    });
  }
  // trailing slice must land exactly on the original end
  out[out.length - 1].end = seg.end;
  return out;
}

/**
 * Split whisper sentences into short one-line caption chunks that flip quickly
 * as speech flows. Segments without word timings are split by duration so a
 * long sentence can never freeze on screen.
 */
export function chunkSegments(raw: RawSegment[], language = 'en'): Segment[] {
  const maxChars = MAX_CHARS_BY_LANG[language] ?? DEFAULT_MAX_CHARS;
  const out: Segment[] = [];

  for (const seg of raw) {
    if (!seg.words || seg.words.length === 0) {
      out.push(...splitByDuration(seg));
      continue;
    }

    let current: Word[] = [];
    const flush = () => {
      if (current.length === 0) return;
      out.push({
        id: randomUUID(),
        start: current[0].start,
        end: current[current.length - 1].end,
        text: current.map((w) => w.text).join(' '),
        words: current,
      });
      current = [];
    };

    for (const word of seg.words) {
      const prev = current[current.length - 1];
      const joinedLength =
        current.reduce((n, w) => n + w.text.length + 1, 0) + word.text.length;
      if (
        current.length >= MAX_WORDS ||
        (prev && word.start - prev.end > MAX_GAP_S) ||
        (current.length > 0 && word.end - current[0].start > MAX_DURATION_S) ||
        (current.length > 0 && joinedLength > maxChars)
      ) {
        flush();
      }
      current.push(word);
    }
    flush();
  }

  return out;
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd backend && npx jest src/processing/chunk.spec.ts`
Expected: PASS. The pre-existing English test still passes because `DEFAULT_MAX_CHARS` is unchanged at 28.

- [ ] **Step 5: Commit**

```bash
git add backend/src/processing/chunk.ts backend/src/processing/chunk.spec.ts
git commit -m "Cap caption duration for all segments and scale line width by script"
```

---

### Task 5: Two-pass multi-track transcriber

**Files:**
- Modify: `transcriber/transcribe.py`

**Interfaces:**
- Consumes: nothing from earlier tasks.
- Produces: new stdout contract, consumed by Task 6:

```json
{"detected": "ur",
 "tracks": [{"language": "en", "task": "translate",  "segments": [...]},
            {"language": "ur", "task": "transcribe", "segments": [...]}]}
```

  New CLI flag: `--native <auto|off|CODE>`, default `auto`. Segment objects are
  unchanged (`start`, `end`, `text`, `words[]`).

- [ ] **Step 1: Replace `transcribe.py`**

There is no Python test harness in this repo, so this task is verified against the real fixture in Step 2 rather than by unit test. Write `transcriber/transcribe.py`:

```python
#!/usr/bin/env python3
"""Transcribe audio with faster-whisper (local, free).

Runs up to two passes over one loaded model:
  1. task=translate  -> English track (always)
  2. task=transcribe -> native-language track, when the detected language
     is not English and --native is not 'off'

Prints JSON to stdout:
{"detected": str,
 "tracks": [{"language": str, "task": str,
             "segments": [{"start","end","text","words":[...]}]}]}

Both passes share one WhisperModel instance: the backend spawns a fresh
process per job, so loading the model twice would double an already
significant fixed cost.
"""
import argparse
import json
import sys


def collect(segments, info, lo, hi):
    """Drain the segment generator, emitting PROGRESS lines on stderr.

    stdout stays reserved for the final JSON; the backend parses these stderr
    lines to drive the UI progress bar. Each pass reports within [lo, hi] so
    the bar stays monotonic across two passes.
    """
    total = getattr(info, "duration", 0) or 0
    segs = []
    for s in segments:
        segs.append(s)
        if total > 0:
            frac = min(1.0, s.end / total)
            print("PROGRESS %d" % min(hi, int(lo + frac * (hi - lo))),
                  file=sys.stderr, flush=True)
    return segs


def serialize(segs):
    out = []
    for s in segs:
        text = s.text.strip()
        if not text:
            continue
        words = [
            {"start": round(w.start, 3), "end": round(w.end, 3), "text": w.word.strip()}
            for w in (s.words or [])
            if w.word.strip()
        ]
        out.append(
            {"start": round(s.start, 3), "end": round(s.end, 3), "text": text, "words": words}
        )
    return out


def run_pass(model, audio, task, language, lo, hi):
    segments, info = model.transcribe(
        audio, task=task, language=language, vad_filter=True, word_timestamps=True
    )
    return collect(segments, info, lo, hi), info


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--audio", required=True)
    parser.add_argument("--model", default="base")
    parser.add_argument(
        "--native", default="auto",
        help="'auto' (use detected language), 'off' (English only), or a language code",
    )
    args = parser.parse_args()

    try:
        from faster_whisper import WhisperModel
    except ImportError:
        print("faster-whisper not installed; run: pip install -r requirements.txt", file=sys.stderr)
        return 2

    model = WhisperModel(args.model, device="cpu", compute_type="int8")

    # pass 1: English, always. Also gives us language detection.
    en_segs, info = run_pass(model, args.audio, "translate", None, 0, 50)
    detected = info.language
    tracks = [{"language": "en", "task": "translate", "segments": serialize(en_segs)}]

    native = detected if args.native == "auto" else args.native
    if args.native != "off" and native and native != "en":
        # pass 2 is best-effort: a failure here must not lose the English track
        try:
            nat_segs, _ = run_pass(model, args.audio, "transcribe", native, 50, 100)
            tracks.append(
                {"language": native, "task": "transcribe", "segments": serialize(nat_segs)}
            )
        except Exception as e:  # noqa: BLE001 - degrade, don't fail the job
            print("WARN native pass (%s) failed: %s" % (native, e), file=sys.stderr, flush=True)

    print("PROGRESS 100", file=sys.stderr, flush=True)
    json.dump({"detected": detected, "tracks": tracks}, sys.stdout)
    return 0


if __name__ == "__main__":
    sys.exit(main())
```

- [ ] **Step 2: Verify against the real fixture**

Run (substitute your own path; the video that motivated this work lives in `~/Downloads`):

```bash
cd /Users/umairnawaz/Projects/Video-caption
ffmpeg -y -v error -i ~/Downloads/'4 Dials of Earning Power #GKMBA #career.mp4' \
  -vn -ac 1 -ar 16000 -c:a pcm_s16le /tmp/real.wav
transcriber/.venv/bin/python transcriber/transcribe.py \
  --audio /tmp/real.wav --model small > /tmp/out.json
python3 -c "
import json; d=json.load(open('/tmp/out.json'))
print('detected:', d['detected'])
for t in d['tracks']:
    nw=sum(len(s.get('words') or []) for s in t['segments'])
    print(f\"  {t['language']:3} task={t['task']:10} segs={len(t['segments']):3} words={nw}\")
    print('   ', t['segments'][0]['text'][:70])
"
```

Expected: `detected: ur`; an `en` track (~49 segments, ~479 words) and a `ur`
track (~44 segments, ~564 words). The `ur` track must have a non-zero word
count — that is what makes highlighting possible.

- [ ] **Step 3: Verify the English-only path is unaffected**

```bash
say -o /tmp/en.aiff "This is an English only test of the caption pipeline."
ffmpeg -y -v error -i /tmp/en.aiff -ac 1 -ar 16000 -c:a pcm_s16le /tmp/en.wav
transcriber/.venv/bin/python transcriber/transcribe.py --audio /tmp/en.wav --model small \
  | python3 -c "import json,sys; d=json.load(sys.stdin); print('tracks:', [t['language'] for t in d['tracks']])"
```

Expected: `tracks: ['en']` — exactly one pass, no added cost.

- [ ] **Step 4: Commit**

```bash
git add transcriber/transcribe.py
git commit -m "Transcribe the native language directly alongside the English pass"
```

---

### Task 6: Wire multi-track output through the backend

**Files:**
- Modify: `backend/src/processing/transcription.service.ts`
- Modify: `backend/src/processing/transcription.service.spec.ts`
- Modify: `backend/src/processing/pipeline.service.ts`
- Modify: `backend/src/jobs/types.ts:comment`

**Interfaces:**
- Consumes: the sidecar contract from Task 5; `chunkSegments(raw, language)` from Task 4.
- Produces: `TranscriptResult { detected: string; tracks: SidecarTrack[] }` where `SidecarTrack { language: string; task: string; segments: RawSegment[] }`. `Job.tracks` may now contain two entries.

- [ ] **Step 1: Update the existing test and add the multi-track case**

`transcription.service.spec.ts` fakes the sidecar by writing a real Python
script and letting the service spawn it — follow that pattern rather than
parsing a JSON string, so the spawn path is genuinely exercised.

The existing `parses sidecar JSON output` test asserts the **old** contract
(`result.language`, `result.segments`) and must be rewritten, not left in place.
Replace it with:

```typescript
  it('parses multi-track sidecar JSON output', async () => {
    const fake = path.join(dir, 'ok.py');
    fs.writeFileSync(fake, `import json,sys
json.dump({"detected":"ur","tracks":[
  {"language":"en","task":"translate","segments":[{"start":0.0,"end":1.0,"text":"hi","words":[]}]},
  {"language":"ur","task":"transcribe","segments":[{"start":0.0,"end":1.0,"text":"\\u0622\\u062c","words":[{"start":0.0,"end":1.0,"text":"\\u0622\\u062c"}]}]}
]}, sys.stdout)`);
    const result = await makeService(fake).transcribe('/any/audio.wav');
    expect(result.detected).toBe('ur');
    expect(result.tracks.map((t) => t.language)).toEqual(['en', 'ur']);
    expect(result.tracks[1].segments[0].words).toHaveLength(1);
  });

  it('handles an English-only video as a single track', async () => {
    const fake = path.join(dir, 'en.py');
    fs.writeFileSync(fake, `import json,sys
json.dump({"detected":"en","tracks":[
  {"language":"en","task":"translate","segments":[{"start":0.0,"end":1.0,"text":"hi","words":[]}]}
]}, sys.stdout)`);
    const result = await makeService(fake).transcribe('/any/audio.wav');
    expect(result.tracks).toHaveLength(1);
    expect(result.tracks[0].language).toBe('en');
  });
```

Leave the `rejects with stderr on sidecar failure` test unchanged — it still
applies.

- [ ] **Step 2: Run test to verify it fails**

Run: `cd backend && npx jest src/processing/transcription.service.spec.ts`
Expected: FAIL — `TranscriptResult` has no `detected`/`tracks` members yet, so
this is a TypeScript compile error rather than an assertion failure.

- [ ] **Step 3: Update the service**

In `backend/src/processing/transcription.service.ts`, replace the result interface:

```typescript
export interface SidecarTrack {
  language: string;
  task: string;
  segments: RawSegment[];
}

export interface TranscriptResult {
  detected: string;        // language whisper detected in the audio
  tracks: SidecarTrack[];  // English first; native second when detected != en
}
```

Change the spawn arguments and timeout — two passes need more headroom than one:

```typescript
      const proc = spawn(
        config.pythonBin,
        [this.script, '--audio', audioPath, '--model', config.whisperModel, '--native', 'auto'],
        { timeout: 3_600_000 }, // 60 min hard cap; covers two passes
      );
```

- [ ] **Step 4: Update the pipeline**

In `backend/src/processing/pipeline.service.ts`, replace the `this.jobs.update` call that sets `status: 'ready'`:

```typescript
      const built = result.tracks.map((t) => ({
        language: t.language,
        segments: chunkSegments(t.segments, t.language),
      }));
      // The native-language track leads: it is the video's primary language,
      // and tracks[0] anchors the stacked block's style at burn time.
      // English-only videos are unaffected (single track).
      const ordered = [
        ...built.filter((t) => t.language !== 'en'),
        ...built.filter((t) => t.language === 'en'),
      ];

      this.jobs.update(jobId, {
        status: 'ready',
        progress: 100,
        tracks: ordered,
      });
```

- [ ] **Step 5: Fix the stale type comment**

In `backend/src/jobs/types.ts`:

```typescript
  tracks: CaptionTrack[];       // native language first when detected, then 'en'
```

- [ ] **Step 6: Update the e2e fake sidecar**

`backend/test/app.e2e-spec.ts` overrides `TranscriptionService` with a fake that
returns the **old** contract, so it must be updated or the whole e2e suite
fails. Replace the `.useValue({ transcribe: ... })` block (around lines 27–32):

```typescript
      .overrideProvider(TranscriptionService)
      .useValue({
        transcribe: async () => ({
          detected: 'en',
          tracks: [
            {
              language: 'en',
              task: 'translate',
              segments: [{ start: 0, end: 1, text: 'hello world' }],
            },
          ],
        }),
      })
```

The existing `job.tracks[0].language === 'en'` and `job.tracks[1].language ===
'ur'` assertions stay valid: this fake is English-only, so it yields a single
track and the native-first ordering never applies.

- [ ] **Step 7: Run the full backend suite**

Run: `cd backend && npx jest && npx jest --config test/jest-e2e.json`
Expected: PASS, both suites.

- [ ] **Step 8: Commit**

```bash
git add backend/src/processing/transcription.service.ts backend/src/processing/transcription.service.spec.ts backend/src/processing/pipeline.service.ts backend/src/jobs/types.ts backend/test/app.e2e-spec.ts
git commit -m "Build caption tracks from the multi-track transcriber output"
```

---

### Task 7: Preview parity — highlight RTL words in the browser

The burn-time limitation is gone, so the preview no longer needs to match it. Browsers implement bidi natively, so word `<span>`s under `direction: rtl` already lay out correctly and need no reordering.

**Files:**
- Modify: `frontend/lib/captionStyle.ts`
- Modify: `frontend/lib/captionStyle.test.ts`
- Modify: `frontend/components/CaptionOverlay.tsx`

**Interfaces:**
- Consumes: nothing from earlier tasks.
- Produces: `shouldHighlightWords(style: CaptionStyle, segment: Segment): boolean`.

- [ ] **Step 1: Write the failing test**

Append to `frontend/lib/captionStyle.test.ts`. That file already imports both
`CaptionStyle` and `Segment` from `./types`, and its style fixture is the
module-level `style` constant — reuse it. Add `shouldHighlightWords` to the
existing `./captionStyle` import:

```typescript
describe('shouldHighlightWords', () => {
  const words = [
    { start: 0, end: 0.4, text: 'آج' },
    { start: 0.4, end: 0.8, text: 'ہم' },
  ];
  const on: CaptionStyle = { ...style, highlight: { enabled: true, color: '#FDE047', mode: 'color' } };

  it('highlights RTL segments now that the export supports it', () => {
    const seg: Segment = { id: '1', start: 0, end: 0.8, text: 'آج ہم', words };
    expect(shouldHighlightWords(on, seg)).toBe(true);
  });

  it('highlights code-switched segments', () => {
    const seg: Segment = {
      id: '2', start: 0, end: 0.8, text: 'یہ value',
      words: [{ start: 0, end: 0.4, text: 'یہ' }, { start: 0.4, end: 0.8, text: 'value' }],
    };
    expect(shouldHighlightWords(on, seg)).toBe(true);
  });

  it('does not highlight without word timings', () => {
    expect(shouldHighlightWords(on, { id: '3', start: 0, end: 1, text: 'آج ہم' })).toBe(false);
  });

  it('does not highlight when disabled', () => {
    const seg: Segment = { id: '4', start: 0, end: 0.8, text: 'آج ہم', words };
    expect(shouldHighlightWords(style, seg)).toBe(false);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd frontend && npx vitest run lib/captionStyle.test.ts`
Expected: FAIL — `shouldHighlightWords` is not exported.

- [ ] **Step 3: Add the helper**

Append to `frontend/lib/captionStyle.ts`:

```typescript
/**
 * Whether a segment should render as individually highlighted words.
 * Script is deliberately not a factor: the ASS export reorders word runs into
 * visual order (backend rendering/bidi.ts), so RTL and code-switched lines
 * highlight correctly in both preview and burn.
 */
export function shouldHighlightWords(style: CaptionStyle, segment: Segment): boolean {
  return style.highlight.enabled && !!segment.words && segment.words.length > 0;
}
```

`captionStyle.ts` already imports both `CaptionStyle` and `Segment` (they are
used by `styleToCss` and `findActiveWordIndex`), so no import change is needed.

- [ ] **Step 4: Use it in the overlay**

In `frontend/components/CaptionOverlay.tsx`, replace the guard at lines 26–29:

```typescript
  const highlightIdx = shouldHighlightWords(style, segment) ? wordIdx : -1;
  if (highlightIdx === -1) return <>{segment.text}</>;
```

Add `shouldHighlightWords` to the `@/lib/captionStyle` import. The `rtl` prop
on `WordLine` is now unused — remove it from the prop type, the destructuring,
and the call site around line 100 (`rtl={RTL_LANGS.has(language)}`). Then drop
whichever of `hasRtlText` / `RTL_LANGS` no longer has a reference in this file;
`langLineCss` still handles direction, so the rendering is unchanged.

- [ ] **Step 5: Run tests and lint**

Run: `cd frontend && npx vitest run && npx eslint components/CaptionOverlay.tsx lib/captionStyle.ts`
Expected: tests PASS, no unused-import or unused-variable errors.

- [ ] **Step 6: Commit**

```bash
git add frontend/lib/captionStyle.ts frontend/lib/captionStyle.test.ts frontend/components/CaptionOverlay.tsx
git commit -m "Highlight words on RTL and code-switched lines in the live preview"
```

---

### Task 8: End-to-end verification on the real video

Proves the whole chain, in the actual app, on the content that motivated the work.

**Files:** none modified.

- [ ] **Step 1: Start both servers**

```bash
cd backend && PYTHON_BIN=../transcriber/.venv/bin/python WHISPER_MODEL=small npm run start:dev &
cd frontend && npm run dev &
```

Wait for `{"ok":true}` from `curl -s http://localhost:4000/api/health`.

- [ ] **Step 2: Upload the real video and inspect the tracks**

`curl` must send an explicit MIME type — the upload filter rejects
`application/octet-stream`, which is what curl infers for `.mp4`:

```bash
JOB=$(curl -s -F "file=@/Users/umairnawaz/Downloads/4 Dials of Earning Power #GKMBA #career.mp4;type=video/mp4" \
  http://localhost:4000/api/upload | python3 -c "import json,sys; print(json.load(sys.stdin)['jobId'])")
until [ "$(curl -s http://localhost:4000/api/jobs/$JOB | python3 -c 'import json,sys; print(json.load(sys.stdin)["status"])')" = ready ]; do sleep 5; done
curl -s http://localhost:4000/api/jobs/$JOB | python3 -c "
import json,sys
d=json.load(sys.stdin)
for t in d['tracks']:
    nw=sum(len(s.get('words') or []) for s in t['segments'])
    longest=max(s['end']-s['start'] for s in t['segments'])
    print(f\"{t['language']:3} segs={len(t['segments']):3} words={nw:4} longest={longest:.2f}s\")
"
```

Expected: a `ur` track listed first, both tracks with non-zero word counts, and
**no segment longer than 3.5s** in either track.

- [ ] **Step 3: Export with highlight enabled on the Urdu track and inspect a frame**

```bash
curl -s -X POST http://localhost:4000/api/jobs/$JOB/export \
  -H 'Content-Type: application/json' -d '{"languages":["ur"],"style":{
  "fontFamily":"Anton","fontSizePct":5,"textColor":"#FFFFFF","uppercase":false,
  "bold":true,"singleWord":false,
  "background":{"enabled":false,"color":"#000000","opacity":0.5,"rounded":true},
  "outline":{"enabled":true,"color":"#000000"},
  "highlight":{"enabled":true,"color":"#FDE047","mode":"color"},
  "wordLagSec":0,"position":"bottom","verticalOffsetPct":10}}'
until [ "$(curl -s http://localhost:4000/api/jobs/$JOB | python3 -c 'import json,sys; print(json.load(sys.stdin)["status"])')" = done ]; do sleep 5; done
curl -s -o /tmp/captioned.mp4 http://localhost:4000/api/jobs/$JOB/download
ffmpeg -y -v error -ss 22 -i /tmp/captioned.mp4 -frames:v 1 /tmp/frame.png
```

- [ ] **Step 4: Look at the frame**

Open `/tmp/frame.png`. Confirm, by eye:
- Urdu text renders in Nastaliq, right-to-left, in the correct word order.
- Exactly one word is highlighted in the accent colour.
- The line fits within the frame (this is what the per-language width cap buys).

A blank frame or scrambled word order is a failure — do not mark this task done
on the basis of the export merely completing.

- [ ] **Step 5: Commit nothing, report findings**

This task produces no code. Record the observed track summary and attach or
describe the frame in the task report.

---

### Task 9 (optional): Source-language override

**Deliberate deviation from the spec:** the spec lists a language picker under
Phase 1. Whisper detected `ur` correctly on the real fixture, so this is an
escape hatch for a failure that has not yet been observed, and the spec leaves
its UX as an open question ("re-run on an existing job, or require re-upload?").
Tasks 1–8 deliver working software without it. Build this only if detection
proves unreliable on more videos, or if you want the control regardless.

If built, the recommended shape — resolving the spec's open question in favour
of no re-upload:

- `POST /api/jobs/:id/transcribe` with `{ "language": "ur" }`, following the
  async + poll pattern already used by `translation.controller.ts:20`.
- Re-run only the native pass against the `audio.wav` still in `job.dir`,
  passing `--native <code>`; replace any existing track for that language.
- Reuse the `translating` / `translateError` status-field pattern rather than
  inventing a parallel one.

---

## Self-Review

**Spec coverage:**

| Spec item | Task |
|---|---|
| 1. Multi-track transcriber contract, one model load | 5 |
| 2. Pipeline builds tracks from sidecar | 6 |
| 3. Source language selection | 9 (optional — deviation noted above) |
| 4. `chunk.ts` duration cap + per-language width | 4 |
| 5. Visual-order emission, guard removal | 1, 2 |
| 6. Preview parity | 7 |
| 7. Argos scope unchanged | no change required; asserted by existing suite in 6 |
| Rendering regression test | 3 |
| Error handling: pass 2 degrades gracefully | 5 (Python `try/except`) |
| Error handling: detected `en` skips pass 2 | 5 (verified in Step 3) |
| Error handling: raised sidecar timeout | 6 |
| Testing: chunk, ass, transcription specs | 4, 2, 6 |
| Testing: end-to-end on real fixture | 8 |

Phase 2 items (8–10 in the spec: larger model, Ollama correction, forced
re-alignment) are intentionally out of scope and get their own plan once the
weights can be downloaded.

**Type consistency:** `TranscriptResult { detected, tracks }` and
`SidecarTrack { language, task, segments }` are defined in Task 6 and match the
JSON emitted in Task 5. `chunkSegments(raw, language)` is defined in Task 4 and
called with two arguments in Task 6. `visualOrder(tokens, paragraphRtl)` is
defined in Task 1 and called in Task 2. `shouldHighlightWords(style, segment)`
is defined and consumed within Task 7.

**Known approximations, by design:**
- Token-level bidi is not full UBA. Numbers and trailing punctuation adjacent to
  a direction change are the weak spots; word granularity is sufficient because
  highlighting is word-granular.
- `MAX_CHARS_BY_LANG` values (ur 18, ar/fa/he 20, hi 22) are derived from the
  `langfonts.ts` scale factors, not measured per font. Task 8 Step 4 is the
  check that they hold on a real 720p frame; tune there if a line overflows.
