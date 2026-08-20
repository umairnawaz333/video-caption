import { JobsService } from '../jobs/jobs.service';
import { TranslationController } from './translation.controller';
import { CaptionTrack, Segment } from '../jobs/types';

const seg = (id: string, text: string): Segment => ({ id, start: 0, end: 1, text });

describe('TranslationController', () => {
  let jobs: JobsService;
  let translation: { listLanguages: jest.Mock; translate: jest.Mock };
  let controller: TranslationController;

  beforeEach(() => {
    jobs = new JobsService();
    translation = {
      listLanguages: jest.fn(async () => [{ code: 'es', name: 'Spanish', installed: true }]),
      translate: jest.fn(async (texts: string[], to: string) =>
        texts.map((t) => `${to}:${t}`),
      ),
    };
    controller = new TranslationController(jobs, translation as never);
  });
  afterEach(() => jobs.all().forEach((j) => jobs.remove(j.id)));

  /** Native-first job, as pipeline.service now builds them for non-English audio. */
  function nativeFirstJob(tracks: CaptionTrack[]) {
    const job = jobs.create();
    jobs.update(job.id, { status: 'ready', tracks });
    return job;
  }

  const urFirst = (): CaptionTrack[] => [
    { language: 'ur', source: 'whisper', segments: [seg('u1', 'سلام دنیا')] },
    { language: 'en', source: 'whisper', segments: [seg('e1', 'hello world')] },
  ];

  it('translates from the English track even when tracks[0] is native', async () => {
    const job = nativeFirstJob(urFirst());
    await controller.translate(job.id, { language: 'es' });
    // runTranslation is fire-and-forget; let the microtask queue drain
    await new Promise((r) => setTimeout(r, 0));

    expect(translation.translate).toHaveBeenCalledWith(['hello world'], 'es');
    const es = jobs.get(job.id)!.tracks.find((t) => t.language === 'es');
    expect(es!.segments[0].text).toBe('es:hello world');
    expect(jobs.get(job.id)!.translating).toBeNull();
  });

  it('rejects adding a language when the job has no English track', async () => {
    const job = nativeFirstJob([
      { language: 'ur', source: 'whisper', segments: [seg('u1', 'سلام دنیا')] },
    ]);
    await expect(controller.translate(job.id, { language: 'es' })).rejects.toThrow(/English/i);
    expect(translation.translate).not.toHaveBeenCalled();
    expect(jobs.get(job.id)!.translating).toBeUndefined();
  });
});
