import { generateAss, generateAssTracks, hexToAssColor, formatAssTime, escapeAssText } from './ass';
import { CaptionStyle, Segment } from '../jobs/types';

const baseStyle: CaptionStyle = {
  fontFamily: 'Arial',
  fontSizePct: 5,
  textColor: '#FFFFFF',
  uppercase: false,
  bold: false,
  singleWord: false,
  background: { enabled: true, color: '#000000', opacity: 0.6, rounded: true },
  outline: { enabled: false, color: '#000000' },
  highlight: { enabled: false, color: '#FDE047', mode: 'color' },
  wordLagSec: 0,
  position: 'bottom',
  verticalOffsetPct: 5,
};
const segments: Segment[] = [
  { id: '1', start: 0, end: 1.5, text: 'Hello world' },
  { id: '2', start: 61.25, end: 62, text: 'Line {two}\nhere' },
];
const video = { width: 1920, height: 1080 };

describe('hexToAssColor', () => {
  it('converts RGB to &HAABBGGRR', () => {
    expect(hexToAssColor('#FF8800')).toBe('&H000088FF');
    expect(hexToAssColor('#000000', 0.4)).toBe('&H66000000');
  });
});

describe('formatAssTime', () => {
  it('formats h:mm:ss.cc', () => {
    expect(formatAssTime(0)).toBe('0:00:00.00');
    expect(formatAssTime(61.25)).toBe('0:01:01.25');
    expect(formatAssTime(3599.999)).toBe('1:00:00.00');
  });
});

describe('escapeAssText', () => {
  it('strips braces and converts newlines', () => {
    expect(escapeAssText('a {b}\nc')).toBe('a b\\Nc');
  });
});

describe('generateAss', () => {
  it('emits resolution, style and dialogue lines', () => {
    const ass = generateAss(segments, baseStyle, video);
    expect(ass).toContain('PlayResX: 1920');
    expect(ass).toContain('PlayResY: 1080');
    // 5% of 1080 = 54px font; background → BorderStyle 3; bottom → alignment 2; offset 5% of 1080 = 54
    expect(ass).toMatch(/Style: Caption,Arial,54,&H00FFFFFF,.*,3,\d+,0,2,60,60,54,1/);
    expect(ass).toContain('Dialogue: 0,0:00:00.00,0:00:01.50,Caption,,0,0,0,,Hello world');
    expect(ass).toContain('Line two\\Nhere');
  });

  it('uses outline style when background disabled', () => {
    const style: CaptionStyle = {
      ...baseStyle,
      background: { ...baseStyle.background, enabled: false },
      outline: { enabled: true, color: '#112233' },
      position: 'middle',
    };
    const ass = generateAss(segments, style, video);
    expect(ass).toMatch(/,1,\d+,0,5,60,60,0,1/); // BorderStyle 1, align 5 (middle), marginV 0
    expect(ass).toContain('&H00332211'); // outline color BGR
  });
});

describe('generateAss word highlight (karaoke)', () => {
  const highlightStyle: CaptionStyle = {
    ...baseStyle,
    highlight: { enabled: true, color: '#FFD700', mode: 'color' },
  };
  const wordSegments: Segment[] = [
    {
      id: '1',
      start: 0,
      end: 1.6,
      text: 'hello brave world',
      words: [
        { start: 0, end: 0.5, text: 'hello' },
        { start: 0.5, end: 1.0, text: 'brave' },
        { start: 1.1, end: 1.6, text: 'world' },
      ],
    },
  ];

  it('emits one dialogue event per word, covering the whole chunk', () => {
    const ass = generateAss(wordSegments, highlightStyle, video);
    const events = ass.split('\n').filter((l) => l.startsWith('Dialogue:'));
    expect(events).toHaveLength(3);
    // each event shows the full text with the active word wrapped in a color override
    expect(events[0]).toContain('{\\1c&H00D7FF&}hello{\\1c&HFFFFFF&} brave world');
    expect(events[1]).toContain('hello {\\1c&H00D7FF&}brave{\\1c&HFFFFFF&} world');
    expect(events[2]).toContain('hello brave {\\1c&H00D7FF&}world{\\1c&HFFFFFF&}');
    // word events tile the chunk without gaps: each starts when the previous ends
    expect(events[0]).toContain('Dialogue: 0,0:00:00.00,0:00:00.50');
    expect(events[1]).toContain('Dialogue: 0,0:00:00.50,0:00:01.10');
    expect(events[2]).toContain('Dialogue: 0,0:00:01.10,0:00:01.60');
  });

  it('falls back to a plain event when a segment has no word timings', () => {
    const plain: Segment[] = [{ id: '2', start: 2, end: 3, text: 'edited text' }];
    const ass = generateAss(plain, highlightStyle, video);
    expect(ass).toContain('Dialogue: 0,0:00:02.00,0:00:03.00,Caption,,0,0,0,,edited text');
  });

  it('emits plain events when highlight is disabled even with words present', () => {
    const ass = generateAss(wordSegments, baseStyle, video);
    const events = ass.split('\n').filter((l) => l.startsWith('Dialogue:'));
    expect(events).toHaveLength(1);
    expect(events[0]).toContain('hello brave world');
    expect(events[0]).not.toContain('\\1c');
  });
});

describe('generateAss style expansion', () => {
  const wordSegs: Segment[] = [
    {
      id: '1', start: 0, end: 1.0, text: 'hello brave world',
      words: [
        { start: 0, end: 0.3, text: 'hello' },
        { start: 0.3, end: 0.6, text: 'brave' },
        { start: 0.6, end: 1.0, text: 'world' },
      ],
    },
  ];

  it('sets Bold=-1 in the style line when bold', () => {
    const ass = generateAss(wordSegs, { ...baseStyle, bold: true }, video);
    expect(ass).toMatch(/Style: Caption,Arial,54,[^,]+,[^,]+,[^,]+,[^,]+,-1,0,0,0/);
  });

  it('uppercases text when uppercase is on', () => {
    const ass = generateAss(wordSegs, { ...baseStyle, uppercase: true }, video);
    expect(ass).toContain('HELLO BRAVE WORLD');
  });

  it('single-word mode emits one event per word with only that word', () => {
    const ass = generateAss(wordSegs, { ...baseStyle, singleWord: true, uppercase: true }, video);
    const events = ass.split('\n').filter((l) => l.startsWith('Dialogue:'));
    expect(events).toHaveLength(3);
    expect(events[0]).toContain(',HELLO');
    expect(events[0]).not.toContain('BRAVE');
    expect(events[1]).toContain(',BRAVE');
    expect(events[2]).toContain(',WORLD');
  });

  it('single-word mode falls back to the full chunk without word timings', () => {
    const plain: Segment[] = [{ id: '2', start: 0, end: 1, text: 'edited text' }];
    const ass = generateAss(plain, { ...baseStyle, singleWord: true }, video);
    expect(ass).toContain(',edited text');
  });

  it('box highlight mode wraps the active word in a thick colored outline', () => {
    const style: CaptionStyle = {
      ...baseStyle,
      background: { ...baseStyle.background, enabled: false },
      highlight: { enabled: true, color: '#22C55E', mode: 'box' },
    };
    const ass = generateAss(wordSegs, style, video);
    const events = ass.split('\n').filter((l) => l.startsWith('Dialogue:'));
    expect(events).toHaveLength(3);
    // active word: thick outline in highlight color; text keeps primary color
    expect(events[0]).toMatch(/\{\\bord\d+\\3c&H5EC522&\}hello\{\\bord\d+\\3c&H[0-9A-F]{6}&\}/);
    expect(events[0]).not.toContain('\\1c'); // box mode does not tint the text
  });
});

describe('generateAss word lag (sync tuning)', () => {
  const segs: Segment[] = [
    {
      id: '1', start: 0, end: 1.0, text: 'one two three',
      words: [
        { start: 0, end: 0.3, text: 'one' },
        { start: 0.3, end: 0.6, text: 'two' },
        { start: 0.6, end: 1.0, text: 'three' },
      ],
    },
  ];
  const style: CaptionStyle = {
    ...baseStyle,
    highlight: { enabled: true, color: '#FFD700', mode: 'color' },
    wordLagSec: 0.15,
  };

  it('shifts word boundaries later by wordLagSec, keeping chunk edges', () => {
    const ass = generateAss(segs, style, video);
    const events = ass.split('\n').filter((l) => l.startsWith('Dialogue:'));
    // boundaries 0.3/0.6 shift to 0.45/0.75; chunk edges 0.0 and 1.0 stay put
    expect(events[0]).toContain('Dialogue: 0,0:00:00.00,0:00:00.45');
    expect(events[1]).toContain('Dialogue: 0,0:00:00.45,0:00:00.75');
    expect(events[2]).toContain('Dialogue: 0,0:00:00.75,0:00:01.00');
  });

  it('clamps shifted boundaries inside the chunk', () => {
    const big = generateAss(segs, { ...style, wordLagSec: 0.5 }, video);
    const events = big.split('\n').filter((l) => l.startsWith('Dialogue:'));
    // 0.6 + 0.5 = 1.1 clamps to chunk end 1.0
    expect(events[2]).toContain('Dialogue: 0,0:00:01.00,0:00:01.00');
  });
});

describe('generateAssTracks (multi-language)', () => {
  const en: Segment[] = [
    {
      id: 'e1', start: 0, end: 1.0, text: 'hello world',
      words: [
        { start: 0, end: 0.5, text: 'hello' },
        { start: 0.5, end: 1.0, text: 'world' },
      ],
    },
  ];
  const ur: Segment[] = [{ id: 'u1', start: 0, end: 1.0, text: 'ہیلو دنیا' }];

  it('matches generateAss exactly for a single track', () => {
    const one = generateAssTracks([{ segments: en, style: baseStyle }], video);
    expect(one).toBe(generateAss(en, baseStyle, video));
  });

  it('emits one style per track with font override and stacked lines', () => {
    const ass = generateAssTracks(
      [{ segments: ur, style: baseStyle, fontFamily: 'Noto Nastaliq Urdu' }, { segments: en, style: baseStyle }],
      video,
    );
    expect(ass).toMatch(/Style: Caption,Noto Nastaliq Urdu,54,/);
    expect(ass).toMatch(/Style: Caption2,Arial,54,/);
    const events = ass.split('\n').filter((l) => l.startsWith('Dialogue:'));
    expect(events).toHaveLength(1);
    // top line = first track (urdu), bottom line = second (english)
    expect(events[0]).toContain('{\\rCaption}ہیلو دنیا\\N{\\rCaption2}hello world');
  });

  it('karaoke-splits only the track that has words; other line stays static', () => {
    const style: CaptionStyle = {
      ...baseStyle,
      highlight: { enabled: true, color: '#FFD700', mode: 'color' },
    };
    const ass = generateAssTracks(
      [{ segments: ur, style, fontFamily: 'Noto Nastaliq Urdu' }, { segments: en, style }],
      video,
    );
    const events = ass.split('\n').filter((l) => l.startsWith('Dialogue:'));
    expect(events).toHaveLength(2); // one per english word
    for (const e of events) expect(e).toContain('ہیلو دنیا');
    expect(events[0]).toContain('{\\1c&H00D7FF&}hello{\\1c&HFFFFFF&} world');
    expect(events[1]).toContain('hello {\\1c&H00D7FF&}world{\\1c&HFFFFFF&}');
    expect(events[0]).toContain('Dialogue: 0,0:00:00.00,0:00:00.50');
    expect(events[1]).toContain('Dialogue: 0,0:00:00.50,0:00:01.00');
  });

  it('uses the plain-track timings when no track has words', () => {
    const plainEn: Segment[] = [{ id: 'p1', start: 2, end: 3, text: 'plain' }];
    const ass = generateAssTracks(
      [{ segments: plainEn, style: baseStyle }, { segments: ur, style: baseStyle, fontFamily: 'Noto Nastaliq Urdu' }],
      video,
    );
    const events = ass.split('\n').filter((l) => l.startsWith('Dialogue:'));
    expect(events).toHaveLength(1);
    expect(events[0]).toContain('Dialogue: 0,0:00:02.00,0:00:03.00');
    // the urdu segment (0-1s) does not overlap the driver chunk (2-3s), so it
    // is not paired onto this event — lines are matched by time, not by index
    expect(events[0]).toContain('{\\rCaption}plain');
    expect(events[0]).not.toContain('ہیلو دنیا');
  });

  it('pairs the second line by time when the two tracks are chunked differently', () => {
    // both passes carry word timings and are chunked independently: 3 driver
    // chunks against 2 english ones, with boundaries that do not line up
    const withWords = (id: string, start: number, end: number, text: string): Segment => ({
      id, start, end, text,
      words: text.split(' ').map((w, i, a) => ({
        start: start + ((end - start) * i) / a.length,
        end: start + ((end - start) * (i + 1)) / a.length,
        text: w,
      })),
    });
    const driver = [
      withWords('d1', 0, 1, 'alif'),
      withWords('d2', 1, 2, 'bay'),
      withWords('d3', 2, 3, 'jeem'),
    ];
    const other = [withWords('o1', 0, 2, 'first'), withWords('o2', 2, 3, 'second')];

    const ass = generateAssTracks(
      [{ segments: driver, style: baseStyle }, { segments: other, style: baseStyle }],
      video,
    );
    const events = ass.split('\n').filter((l) => l.startsWith('Dialogue:'));
    expect(events).toHaveLength(3);
    // index pairing would put 'second' on chunk 2 and nothing on chunk 3
    expect(events[0]).toContain('{\\rCaption}alif\\N{\\rCaption2}first');
    expect(events[1]).toContain('{\\rCaption}bay\\N{\\rCaption2}first');
    expect(events[2]).toContain('{\\rCaption}jeem\\N{\\rCaption2}second');
  });
});

describe('generateAssTracks RTL safety', () => {
  const arWords: Segment[] = [
    {
      id: 'a1', start: 0, end: 1.0, text: 'مرحبا بكم في تطبيق',
      words: [
        { start: 0, end: 0.25, text: 'مرحبا' },
        { start: 0.25, end: 0.5, text: 'بكم' },
        { start: 0.5, end: 0.75, text: 'في' },
        { start: 0.75, end: 1.0, text: 'تطبيق' },
      ],
    },
  ];
  const enWords: Segment[] = [
    {
      id: 'e1', start: 0, end: 1.0, text: 'welcome to the app',
      words: [
        { start: 0, end: 0.5, text: 'welcome' },
        { start: 0.5, end: 1.0, text: 'app' },
      ],
    },
  ];
  const hlStyle: CaptionStyle = {
    ...baseStyle,
    highlight: { enabled: true, color: '#FFD700', mode: 'color' },
  };

  it('karaoke-splits an RTL driver, emitting words in visual order', () => {
    const ass = generateAssTracks([{ segments: arWords, style: hlStyle, rtl: true }], video);
    const events = ass.split('\n').filter((l) => l.startsWith('Dialogue:'));
    expect(events).toHaveLength(4); // one per word, no longer blocked for RTL
    const first = events[0];
    // visual left-to-right is the reverse of logical for an all-RTL line
    expect(first.indexOf('تطبيق')).toBeLessThan(first.indexOf('في'));
    expect(first.indexOf('في')).toBeLessThan(first.indexOf('بكم'));
    expect(first.indexOf('بكم')).toBeLessThan(first.indexOf('مرحبا'));
    // event 0 highlights logical word 0 ('مرحبا'), which sits rightmost/last
    // in the visual line — this is the case an off-by-one would get wrong
    expect(first).toContain('تطبيق في بكم {\\1c&H00D7FF&}مرحبا{\\1c&HFFFFFF&}');
    // the highlight must move for event 1: logical word 1 ('بكم') tagged,
    // logical word 0 ('مرحبا') now plain
    expect(events[1]).toContain('تطبيق في {\\1c&H00D7FF&}بكم{\\1c&HFFFFFF&} مرحبا');
    expect(events[1]).not.toContain('{\\1c&H00D7FF&}مرحبا');
  });

  it('uses the first track with words as driver, even when it is RTL', () => {
    const ass = generateAssTracks(
      [{ segments: arWords, style: hlStyle, rtl: true }, { segments: enWords, style: hlStyle }],
      video,
    );
    const events = ass.split('\n').filter((l) => l.startsWith('Dialogue:'));
    expect(events).toHaveLength(4); // one per ARABIC word — it drives now
    for (const e of events) expect(e).toContain('welcome to the app'); // english static, unsplit
  });

  it('still allows single-word mode for an RTL driver', () => {
    const ass = generateAssTracks(
      [{ segments: arWords, style: { ...baseStyle, singleWord: true }, rtl: true }],
      video,
    );
    const events = ass.split('\n').filter((l) => l.startsWith('Dialogue:'));
    expect(events).toHaveLength(4);
    expect(events[0]).toContain(',مرحبا');
  });
});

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

  it('wraps the correct logical word, and moves the highlight, across events', () => {
    // hl.highlight.color '#FDE047' -> hexToAssColor -> &H0047E0FD -> tag hex '47E0FD';
    // base textColor '#FFFFFF' -> primary tag hex 'FFFFFF' (see hexToAssColor/trackRender in ass.ts)
    const ass = generateAssTracks([{ segments: [urduSeg], style: hl, rtl: true }], video);
    const events = ass.split('\n').filter((l) => l.startsWith('Dialogue:'));
    // event 0 highlights logical word 0 ('آج'), which sits rightmost/last in
    // the visual line ('اس ہم آج') — an off-by-one would tag 'اس' instead
    expect(events[0]).toContain('اس ہم {\\1c&H47E0FD&}آج{\\1c&HFFFFFF&}');
    // the highlight must move for event 1: logical word 1 ('ہم') tagged,
    // logical word 0 ('آج') now plain and untagged
    expect(events[1]).toContain('اس {\\1c&H47E0FD&}ہم{\\1c&HFFFFFF&} آج');
    expect(events[1]).not.toContain('{\\1c&H47E0FD&}آج');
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
    const events = ass.split('\n').filter((l) => l.startsWith('Dialogue:'));
    const first = events[0];
    const body = first.slice(first.indexOf(',,') + 2);
    expect(body.indexOf('the')).toBeLessThan(body.indexOf('first'));
    expect(body.indexOf('first')).toBeLessThan(body.indexOf('one'));
    // the Urdu word sits to the right of the English run
    expect(body.indexOf('one')).toBeLessThan(body.indexOf('یہ'));
    // event 0 highlights logical word 0 ('یہ'), the RTL word, which sits
    // rightmost/last after the whole (forward) English run
    expect(first).toContain('the first one {\\1c&H47E0FD&}یہ{\\1c&HFFFFFF&}');
    // event 1 highlights logical word 1 ('the'), an LTR word inside the
    // embedded English run — this is where a logical/visual mismatch is
    // most likely to surface
    expect(events[1]).toContain('{\\1c&H47E0FD&}the{\\1c&HFFFFFF&} first one یہ');
  });

  it('still emits a plain line when highlight is disabled', () => {
    const ass = generateAssTracks([{ segments: [urduSeg], style: baseStyle, rtl: true }], video);
    const events = ass.split('\n').filter((l) => l.startsWith('Dialogue:'));
    expect(events).toHaveLength(1);
  });

  it('wraps the correct word in box mode on an RTL segment', () => {
    // baseStyle.background: { color: '#000000', opacity: 0.6 } -> outlineColor
    // hexToAssColor('#000000', 0.4) -> &H66000000 -> hex '000000'; fontSize 54
    // (5% of 1080) -> outlineWidth = max(2, round(54*0.18)) = 10,
    // boxWidth = max(4, round(54*0.22)) = 12 (see trackRender/generateAssTracks in ass.ts)
    const boxStyle: CaptionStyle = {
      ...baseStyle,
      highlight: { enabled: true, color: '#FDE047', mode: 'box' },
    };
    const ass = generateAssTracks([{ segments: [urduSeg], style: boxStyle, rtl: true }], video);
    const events = ass.split('\n').filter((l) => l.startsWith('Dialogue:'));
    // event 0 highlights logical word 0 ('آج'), rightmost/last visually
    expect(events[0]).toContain('اس ہم {\\bord12\\3c&H47E0FD&}آج{\\bord10\\3c&H000000&}');
    // the highlight moves to logical word 1 ('ہم') for event 1
    expect(events[1]).toContain('اس {\\bord12\\3c&H47E0FD&}ہم{\\bord10\\3c&H000000&} آج');
  });
});
