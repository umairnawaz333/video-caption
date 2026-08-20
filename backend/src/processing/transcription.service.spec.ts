import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { TranscriptionService } from './transcription.service';

describe('TranscriptionService', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trsvc-'));

  function makeService(script: string): TranscriptionService {
    const svc = new TranscriptionService();
    (svc as any).script = script; // test seam; real value comes from config
    return svc;
  }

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

  it('rejects with stderr on sidecar failure', async () => {
    const fake = path.join(dir, 'bad.py');
    fs.writeFileSync(fake, `import sys
print("model exploded", file=sys.stderr); sys.exit(3)`);
    await expect(makeService(fake).transcribe('/any/audio.wav')).rejects.toThrow(/model exploded/);
  });

  it('rejects on invalid JSON', async () => {
    const fake = path.join(dir, 'garbage.py');
    fs.writeFileSync(fake, `print("not json")`);
    await expect(makeService(fake).transcribe('/any/audio.wav')).rejects.toThrow(/invalid JSON/i);
  });

  it('reports PROGRESS stderr lines through the callback', async () => {
    const fake = path.join(dir, 'progress.py');
    fs.writeFileSync(fake, `import json,sys
print("PROGRESS 25", file=sys.stderr, flush=True)
print("PROGRESS 80", file=sys.stderr, flush=True)
print("some other log line", file=sys.stderr, flush=True)
json.dump({"detected":"ur","tracks":[{"language":"ur","task":"transcribe","segments":[]}]}, sys.stdout)`);
    const seen: number[] = [];
    const result = await makeService(fake).transcribe('/any/audio.wav', (pct) => seen.push(pct));
    expect(result.detected).toBe('ur');
    expect(seen).toEqual([25, 80]);
  });
});
