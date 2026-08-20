import { JobsController } from './jobs.controller';
import { JobsService } from './jobs.service';
import { CaptionTrack } from './types';

const seg = (id: string, text: string) => ({ id, start: 0, end: 1, text });

describe('JobsController track deletion', () => {
  let jobs: JobsService;
  let controller: JobsController;

  beforeEach(() => {
    jobs = new JobsService();
    controller = new JobsController(jobs);
  });
  afterEach(() => jobs.all().forEach((j) => jobs.remove(j.id)));

  function jobWith(tracks: CaptionTrack[]) {
    const job = jobs.create();
    jobs.update(job.id, { status: 'ready', tracks });
    return job;
  }

  /** Native-first, as pipeline.service builds a non-English video. */
  const whisperPair = (): CaptionTrack[] => [
    { language: 'ur', source: 'whisper', segments: [seg('u1', 'سلام')] },
    { language: 'en', source: 'whisper', segments: [seg('e1', 'hello')] },
  ];

  it('refuses to delete the English whisper track even when it is not first', () => {
    const job = jobWith(whisperPair());
    expect(() => controller.deleteTrack(job.id, 'en')).toThrow(/cannot be removed/);
    expect(jobs.get(job.id)!.tracks).toHaveLength(2);
  });

  it('refuses to delete the native whisper track', () => {
    const job = jobWith(whisperPair());
    expect(() => controller.deleteTrack(job.id, 'ur')).toThrow(/cannot be removed/);
  });

  it('deletes a translated track wherever it sits', () => {
    const job = jobWith([
      ...whisperPair(),
      { language: 'es', source: 'translation', segments: [seg('s1', 'hola')] },
    ]);
    const after = controller.deleteTrack(job.id, 'es');
    expect(after.tracks.map((t) => t.language)).toEqual(['ur', 'en']);
  });

  it('404s on a language with no track', () => {
    const job = jobWith(whisperPair());
    expect(() => controller.deleteTrack(job.id, 'fr')).toThrow(/no such caption track/);
  });

  it('refuses to delete a translation that is still running', () => {
    const job = jobWith(whisperPair());
    jobs.update(job.id, { translating: 'es' });
    expect(() => controller.deleteTrack(job.id, 'es')).toThrow(/still running/);
  });
});
