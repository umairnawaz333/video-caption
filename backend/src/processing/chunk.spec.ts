import { chunkSegments, RawSegment } from './chunk';

function words(...list: [number, number, string][]) {
  return list.map(([start, end, text]) => ({ start, end, text }));
}

describe('chunkSegments', () => {
  it('splits a long segment into short word chunks', () => {
    const raw: RawSegment[] = [
      {
        start: 0,
        end: 4,
        text: 'welcome to the caption test of chunking behavior',
        words: words(
          [0, 0.4, 'welcome'], [0.4, 0.7, 'to'], [0.7, 0.9, 'the'], [0.9, 1.4, 'caption'],
          [1.4, 1.9, 'test'], [1.9, 2.2, 'of'], [2.2, 3.0, 'chunking'], [3.0, 4.0, 'behavior'],
        ),
      },
    ];
    const chunks = chunkSegments(raw);
    expect(chunks.length).toBeGreaterThan(1);
    for (const c of chunks) {
      expect(c.words!.length).toBeLessThanOrEqual(4);
      expect(c.text.length).toBeLessThanOrEqual(28);
      expect(c.id).toBeDefined();
      // chunk boundaries come from its words
      expect(c.start).toBe(c.words![0].start);
      expect(c.end).toBe(c.words![c.words!.length - 1].end);
    }
    // text is words joined by spaces, in order, covering the whole segment
    expect(chunks.map((c) => c.text).join(' ')).toBe(
      'welcome to the caption test of chunking behavior',
    );
  });

  it('splits on long pauses even below the word limit', () => {
    const raw: RawSegment[] = [
      {
        start: 0,
        end: 5,
        text: 'hi there big pause',
        words: words([0, 0.3, 'hi'], [0.3, 0.6, 'there'], [3.0, 3.4, 'big'], [3.4, 4.0, 'pause']),
      },
    ];
    const chunks = chunkSegments(raw);
    expect(chunks).toHaveLength(2);
    expect(chunks[0].text).toBe('hi there');
    expect(chunks[1].text).toBe('big pause');
  });

  it('never splits a single long word and keeps it as its own chunk', () => {
    const raw: RawSegment[] = [
      {
        start: 0,
        end: 2,
        text: 'supercalifragilisticexpialidocious yes',
        words: words([0, 1.5, 'supercalifragilisticexpialidocious'], [1.5, 2, 'yes']),
      },
    ];
    const chunks = chunkSegments(raw);
    expect(chunks[0].text).toBe('supercalifragilisticexpialidocious');
    expect(chunks[1].text).toBe('yes');
  });

  it('passes through segments without word timings unchanged (except id)', () => {
    const raw: RawSegment[] = [{ start: 1, end: 2, text: 'no words here' }];
    const chunks = chunkSegments(raw);
    expect(chunks).toHaveLength(1);
    expect(chunks[0]).toMatchObject({ start: 1, end: 2, text: 'no words here' });
    expect(chunks[0].words).toBeUndefined();
  });

  it('gives every chunk a unique id', () => {
    const raw: RawSegment[] = [
      {
        start: 0,
        end: 2,
        text: 'one two three four five six',
        words: words(
          [0, 0.3, 'one'], [0.3, 0.6, 'two'], [0.6, 0.9, 'three'],
          [0.9, 1.2, 'four'], [1.2, 1.5, 'five'], [1.5, 2, 'six'],
        ),
      },
    ];
    const ids = chunkSegments(raw).map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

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

  it('distributes duration evenly across actual slices when tokens are fewer than time slots (regression)', () => {
    // 3 tokens over 12.9s needs 4 time-slots (ceil(12.9/3.5)), but only 3
    // tokens exist to fill them. The trailing slot is empty and dropped, so
    // only 3 slices are actually produced. Timing must be spread evenly
    // across those 3 real slices (4.3s each), not stretch the last pushed
    // slice out to the full segment end (which used to yield 3.23/3.23/6.45).
    const raw: RawSegment[] = [{ start: 0, end: 12.9, text: 'a b c' }];
    const chunks = chunkSegments(raw);
    const dur = 12.9;
    const evenShare = dur / chunks.length;
    expect(chunks[0].start).toBeCloseTo(0);
    expect(chunks[chunks.length - 1].end).toBeCloseTo(12.9);
    // even-distribution invariant: no chunk exceeds dur / nslices
    for (const c of chunks) {
      expect(c.end - c.start).toBeLessThanOrEqual(evenShare + 1e-9);
    }
    // and each slice actually gets the same even share (not skewed)
    expect(chunks.map((c) => +(c.end - c.start).toFixed(6))).toEqual(
      chunks.map(() => +evenShare.toFixed(6)),
    );
    expect(chunks.map((c) => c.text).join(' ')).toBe('a b c');
  });

  it('leaves a whitespace-only long segment as a single event (no visible text to freeze)', () => {
    // An ASS event with empty/whitespace text renders nothing on screen, so
    // a long whitespace-only event is not a visible frozen caption -- the
    // defect this cap targets requires visible text. Pinned deliberately.
    const raw: RawSegment[] = [{ start: 0, end: 12.9, text: '   ' }];
    const chunks = chunkSegments(raw);
    expect(chunks).toHaveLength(1);
    expect(chunks[0]).toMatchObject({ start: 0, end: 12.9, text: '   ' });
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

describe('degenerate whisper word timings', () => {
  // faster-whisper's translate pass often stamps a segment's trailing words with
  // the segment's own end time, giving start === end. A zero-duration caption
  // renders for zero frames AND is rejected by PATCH /transcript's validator,
  // which broke export entirely. chunkSegments must never emit one.
  it('never emits a zero-duration chunk', () => {
    const raw: RawSegment[] = [
      {
        start: 10.23, end: 11.09, text: 'share it with the WAP people',
        words: [
          { start: 10.23, end: 10.5, text: 'share' },
          { start: 10.5, end: 10.7, text: 'it' },
          { start: 10.7, end: 10.9, text: 'with' },
          { start: 10.9, end: 11.09, text: 'the' },
          { start: 11.09, end: 11.09, text: 'WAP' },
          { start: 11.09, end: 11.09, text: 'people' },
        ],
      },
    ];
    const chunks = chunkSegments(raw);
    for (const c of chunks) expect(c.end).toBeGreaterThan(c.start);
    // no text may be lost
    expect(chunks.map((c) => c.text).join(' ')).toBe('share it with the WAP people');
  });

  it('handles two consecutive zero-duration runs without losing text', () => {
    const raw: RawSegment[] = [
      {
        start: 32.37, end: 34.83, text: 'the value of whatever you are doing You take out the',
        words: [
          { start: 32.37, end: 33.0, text: 'the' },
          { start: 33.0, end: 33.5, text: 'value' },
          { start: 33.5, end: 34.0, text: 'of' },
          { start: 34.0, end: 34.83, text: 'whatever' },
          { start: 34.83, end: 34.83, text: 'you' },
          { start: 34.83, end: 34.83, text: 'are' },
          { start: 34.83, end: 34.83, text: 'doing' },
          { start: 34.83, end: 34.83, text: 'You' },
          { start: 34.83, end: 34.83, text: 'take' },
          { start: 34.83, end: 34.83, text: 'out' },
          { start: 34.83, end: 34.83, text: 'the' },
        ],
      },
    ];
    const chunks = chunkSegments(raw);
    for (const c of chunks) expect(c.end).toBeGreaterThan(c.start);
    expect(chunks.map((c) => c.text).join(' ')).toBe(
      'the value of whatever you are doing You take out the',
    );
  });

  it('gives a wholly zero-duration segment a usable duration', () => {
    // every word degenerate and the parent segment itself has no span
    const raw: RawSegment[] = [
      {
        start: 17.19, end: 17.19, text: 'carrier',
        words: [{ start: 17.19, end: 17.19, text: 'carrier' }],
      },
    ];
    const chunks = chunkSegments(raw);
    expect(chunks).toHaveLength(1);
    expect(chunks[0].end).toBeGreaterThan(chunks[0].start);
    expect(chunks[0].text).toBe('carrier');
  });
});
