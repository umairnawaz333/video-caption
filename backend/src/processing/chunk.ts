import { randomUUID } from 'crypto';
import { Segment, Word } from '../jobs/types';

/** Segment shape as produced by the whisper sidecar (no id yet). */
export interface RawSegment {
  start: number;
  end: number;
  text: string;
  words?: Word[];
}

const MAX_WORDS = 4;
const DEFAULT_MAX_CHARS = 28;
const MAX_GAP_S = 0.8;      // silence longer than this starts a new caption
const MAX_DURATION_S = 3.5; // no caption may sit on screen longer than this
const MIN_DURATION_S = 0.4; // floor for a caption that has no usable timing at all

/**
 * Character budget per line by language. Scripts rendered with a size boost
 * (langfonts.ts) occupy more width per character, so they need a tighter cap.
 */
const MAX_CHARS_BY_LANG: Record<string, number> = { ur: 18, ar: 20, fa: 20, he: 20, hi: 22 };

/**
 * Append a chunk, guaranteeing it is displayable (`end > start`).
 *
 * faster-whisper's translate pass routinely stamps a segment's trailing words
 * with the segment's own end time, so `start === end`. Such a chunk renders for
 * zero frames AND is rejected by PATCH /transcript's validator, which broke
 * export outright. Those words were spoken as part of the preceding phrase, so
 * merging them into the previous chunk is the temporally honest fix and loses no
 * text. Only when nothing precedes them do we fall back to a minimum duration,
 * where there is no neighbour to overlap.
 *
 * Every emission goes through here so the invariant holds for both the
 * word-timing path and splitByDuration.
 */
function emit(out: Segment[], chunk: Segment): void {
  if (chunk.end > chunk.start) {
    out.push(chunk);
    return;
  }
  const prev = out[out.length - 1];
  if (prev) {
    prev.text = `${prev.text} ${chunk.text}`.trim();
    if (chunk.words?.length) prev.words = [...(prev.words ?? []), ...chunk.words];
    return;
  }
  out.push({ ...chunk, end: chunk.start + MIN_DURATION_S });
}

/** Split a segment with no word timings into <=MAX_DURATION_S slices. */
function splitByDuration(seg: RawSegment): Segment[] {
  const dur = seg.end - seg.start;
  if (dur <= MAX_DURATION_S) {
    return [{ id: randomUUID(), start: seg.start, end: seg.end, text: seg.text }];
  }
  const parts = Math.ceil(dur / MAX_DURATION_S);
  const toks = seg.text.split(/\s+/).filter(Boolean);
  if (toks.length === 0) {
    // No tokens to distribute (e.g. whitespace-only text). An ASS event with
    // empty text renders nothing, so a long empty event is not a visible
    // frozen caption -- the defect this cap targets requires visible text.
    return [{ id: randomUUID(), start: seg.start, end: seg.end, text: seg.text }];
  }
  const per = Math.ceil(toks.length / parts);
  const slices: string[] = [];
  for (let p = 0; p < parts; p++) {
    const slice = toks.slice(p * per, (p + 1) * per);
    if (slice.length === 0) continue;
    slices.push(slice.join(' '));
  }
  // Distribute the segment's duration evenly across the slices actually
  // produced (may be fewer than `parts` when tokens run out early), so slice
  // k of n spans exactly [start + dur*k/n, start + dur*(k+1)/n). The last
  // slice lands on seg.end by construction -- no trailing fixup needed.
  const n = slices.length;
  return slices.map((text, k) => ({
    id: randomUUID(),
    start: seg.start + (dur * k) / n,
    end: seg.start + (dur * (k + 1)) / n,
    text,
  }));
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
      for (const c of splitByDuration(seg)) emit(out, c);
      continue;
    }

    let current: Word[] = [];
    const flush = () => {
      if (current.length === 0) return;
      emit(out, {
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
