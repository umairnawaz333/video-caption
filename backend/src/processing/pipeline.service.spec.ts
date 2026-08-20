import * as fs from 'fs';
import * as path from 'path';
import { JobsService } from '../jobs/jobs.service';
import { PipelineService } from './pipeline.service';

const track = (language: string, text: string) => ({
  language,
  task: language === 'en' ? 'translate' : 'transcribe',
  segments: [{ start: 0, end: 1, text, words: [{ start: 0, end: 1, text }] }],
});

describe('PipelineService track building', () => {
  let jobs: JobsService;
  let ffmpeg: { probe: jest.Mock; extractAudio: jest.Mock };
  let transcription: { transcribe: jest.Mock };
  let pipeline: PipelineService;

  beforeEach(() => {
    jobs = new JobsService();
    ffmpeg = {
      probe: jest.fn(async () => ({ duration: 2, width: 640, height: 360 })),
      extractAudio: jest.fn(async (_i: string, out: string) => fs.writeFileSync(out, 'wav')),
    };
    transcription = { transcribe: jest.fn() };
    pipeline = new PipelineService(jobs, ffmpeg as never, transcription as never);
  });
  afterEach(() => jobs.all().forEach((j) => jobs.remove(j.id)));

  async function run(tracks: ReturnType<typeof track>[], detected: string) {
    const job = jobs.create();
    const input = path.join(job.dir, 'input.mp4');
    fs.writeFileSync(input, 'x');
    transcription.transcribe.mockResolvedValue({ detected, tracks });
    await pipeline.process(job.id, input);
    return jobs.get(job.id)!;
  }

  it('puts the native track first and marks both as transcribed', async () => {
    const job = await run([track('en', 'hello'), track('ur', 'سلام')], 'ur');
    expect(job.status).toBe('ready');
    expect(job.tracks.map((t) => t.language)).toEqual(['ur', 'en']);
    expect(job.tracks.every((t) => t.source === 'whisper')).toBe(true);
  });

  it('drops a native track whose script no shipped font can render', async () => {
    const warn = jest
      .spyOn((pipeline as unknown as { logger: { warn: (m: string) => void } }).logger, 'warn')
      .mockImplementation(() => undefined);
    const job = await run([track('en', 'hello'), track('he', 'שלום')], 'he');
    expect(job.status).toBe('ready');
    expect(job.tracks.map((t) => t.language)).toEqual(['en']);
    expect(job.tracks[0].segments[0].text).toBe('hello');
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("dropping 'he'"));
  });

  it.each(['zh', 'ja', 'ko', 'th', 'el', 'bn', 'ta', 'ru'])(
    'drops an auto-detected %s native track, keeping English only',
    async (lang) => {
      const job = await run([track('en', 'hello'), track(lang, 'xxx')], lang);
      expect(job.tracks.map((t) => t.language)).toEqual(['en']);
    },
  );

  it('keeps a native track in a script the fonts do cover', async () => {
    const job = await run([track('en', 'hello'), track('fr', 'bonjour')], 'fr');
    expect(job.tracks.map((t) => t.language)).toEqual(['fr', 'en']);
  });
});
