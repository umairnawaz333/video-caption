import { JobsService } from '../jobs/jobs.service';
import { CaptionStyle } from '../jobs/types';
import { RenderingController } from './rendering.controller';

const style: CaptionStyle = {
  fontFamily: 'Arial', fontSizePct: 5, textColor: '#FFFFFF',
  uppercase: false, bold: false, singleWord: false,
  background: { enabled: true, color: '#000000', opacity: 0.6, rounded: true },
  outline: { enabled: false, color: '#000000' },
  highlight: { enabled: false, color: '#FDE047', mode: 'color' },
  wordLagSec: 0,
  position: 'bottom', verticalOffsetPct: 5,
};

describe('RenderingController export validation', () => {
  let jobs: JobsService;
  let rendering: { export: jest.Mock };
  let controller: RenderingController;

  beforeEach(() => {
    jobs = new JobsService();
    rendering = { export: jest.fn(async () => undefined) };
    controller = new RenderingController(jobs, rendering as never);
  });
  afterEach(() => jobs.all().forEach((j) => jobs.remove(j.id)));

  function twoTrackJob() {
    const job = jobs.create();
    jobs.update(job.id, {
      status: 'ready',
      video: { filename: 'input.mp4', duration: 2, width: 640, height: 360 },
      tracks: [
        { language: 'ur', source: 'whisper', segments: [{ id: '1', start: 0, end: 1, text: 'سلام' }] },
        { language: 'en', source: 'whisper', segments: [{ id: '2', start: 0, end: 1, text: 'hi' }] },
      ],
    });
    return job;
  }

  it('accepts a styles map that is missing one requested language', () => {
    const job = twoTrackJob();
    expect(
      controller.export(job.id, { styles: { ur: style }, languages: ['ur', 'en'] }),
    ).toEqual({ ok: true });
    expect(rendering.export).toHaveBeenCalledWith(job.id, { ur: style }, ['ur', 'en']);
  });

  it('still rejects a styles map with no usable style at all', () => {
    const job = twoTrackJob();
    expect(() =>
      controller.export(job.id, { styles: { fr: style }, languages: ['ur', 'en'] }),
    ).toThrow(/invalid caption style/);
  });

  it('still rejects a present but invalid per-language style', () => {
    const job = twoTrackJob();
    expect(() =>
      controller.export(job.id, {
        styles: { ur: style, en: { ...style, position: 'left' } },
        languages: ['ur', 'en'],
      }),
    ).toThrow(/invalid caption style/);
  });
});
