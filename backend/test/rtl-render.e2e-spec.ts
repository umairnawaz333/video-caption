// Renders a real RTL karaoke caption track through the production ASS
// generator (`generateAssTracks`) and checks the *rendered pixels* to confirm
// libass lays out the words in correct right-to-left visual order.
//
// This replaces the old `rtl-render-check.mjs`, which hand-wrote its own ASS
// file with words already in visual order and hand-derived the expectation —
// it never called `generateAssTracks` or `visualOrder`, so it guarded zero
// production code. This spec calls the real generator and would fail if the
// RTL emission-order fix in ass.ts/bidi.ts ever regressed.
//
// Production emits only ONE highlight colour per event (the driver track's
// own highlight colour), so we cannot give each word a distinct colour in a
// single event the way the old script did. Instead we render all 5 karaoke
// events (one per word, as production actually emits them) as consecutive
// video frames, and for each frame locate the single highlighted word by its
// (shared) highlight colour. For a pure-RTL line the highlighted word must
// move right-to-left as the event index increases, i.e. the collected
// x-centres must be strictly descending.
//
// We deliberately do NOT import `visualOrder`/`resolveDirections` or compute
// the expected order via production code — "strictly descending x-centres
// across events" is derived independently from the RTL property itself.

import { execFileSync } from 'child_process';
import { mkdtempSync, writeFileSync, readFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { generateAssTracks, AssTrack } from '../src/rendering/ass';
import { CaptionStyle, Segment } from '../src/jobs/types';

describe('RTL caption rendering (e2e, real ffmpeg + libass)', () => {
  it('renders karaoke-highlighted RTL words in strictly right-to-left visual order', () => {
    const WORDS = ['آج', 'ہم', 'اس', 'نئی', 'فیچر'];
    const WORD_DUR = 0.4;
    const W = 1280;
    const H = 200;
    const FPS = 1 / WORD_DUR; // one video frame per karaoke event window

    const style: CaptionStyle = {
      fontFamily: 'Noto Naskh Arabic',
      fontSizePct: 24,
      textColor: '#FFFFFF',
      uppercase: false,
      bold: false,
      singleWord: false,
      background: { enabled: false, color: '#000000', opacity: 0.6, rounded: true },
      outline: { enabled: false, color: '#000000' },
      highlight: { enabled: true, color: '#FF0000', mode: 'color' },
      wordLagSec: 0,
      position: 'bottom',
      verticalOffsetPct: 5,
    };

    const words = WORDS.map((text, i) => ({
      start: i * WORD_DUR,
      end: (i + 1) * WORD_DUR,
      text,
    }));
    const segment: Segment = {
      id: 's1',
      start: 0,
      end: WORDS.length * WORD_DUR,
      text: WORDS.join(' '),
      words,
    };
    const track: AssTrack = {
      segments: [segment],
      style,
      fontFamily: 'Noto Naskh Arabic',
      rtl: true,
    };
    const video = { width: W, height: H };

    // Real production code path: this is the exact function `ass.ts` uses to
    // build the ASS file that gets burned into the actual exported video.
    const ass = generateAssTracks([track], video);
    const events = ass.split('\n').filter((l) => l.startsWith('Dialogue:'));
    expect(events).toHaveLength(WORDS.length); // one karaoke event per word

    const dir = mkdtempSync(join(tmpdir(), 'rtl-render-'));
    const assPath = join(dir, 'c.ass');
    writeFileSync(assPath, ass);

    const fontsDir = join(__dirname, '..', '..', 'fonts');
    const rawPath = join(dir, 'c.raw');
    execFileSync('ffmpeg', [
      '-y', '-hide_banner', '-v', 'error',
      '-f', 'lavfi', '-i', `color=c=black:s=${W}x${H}:r=${FPS}:d=${WORDS.length * WORD_DUR}`,
      '-vf', `ass=${assPath}:fontsdir=${fontsDir}`,
      '-frames:v', String(WORDS.length),
      '-f', 'rawvideo', '-pix_fmt', 'rgb24',
      rawPath,
    ]);

    const buf = readFileSync(rawPath);
    const frameBytes = W * H * 3;
    expect(buf.length).toBe(frameBytes * WORDS.length);

    // highlight.color = '#FF0000' -> renders as (approximately) pure red
    const isHighlight = (r: number, g: number, b: number) => r > 100 && g < 80 && b < 80;

    const centres: number[] = [];
    for (let i = 0; i < WORDS.length; i++) {
      const frame = buf.subarray(i * frameBytes, (i + 1) * frameBytes);
      let sum = 0;
      let n = 0;
      for (let p = 0; p < W * H; p++) {
        const r = frame[p * 3];
        const g = frame[p * 3 + 1];
        const b = frame[p * 3 + 2];
        if (isHighlight(r, g, b)) {
          sum += p % W;
          n++;
        }
      }
      expect(n).toBeGreaterThan(0); // highlight colour must actually appear in event i
      centres.push(sum / n);
    }

    // For a pure-RTL line, visual order is the reverse of logical order, so
    // the highlighted word (logical word i) must sit further left as i grows.
    for (let i = 0; i < centres.length - 1; i++) {
      expect(centres[i]).toBeGreaterThan(centres[i + 1]);
    }

    // eslint-disable-next-line no-console
    console.log('x-centres:', centres.map((c) => c.toFixed(1)).join(' '));
  }, 60000);
});
