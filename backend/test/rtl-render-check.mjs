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
