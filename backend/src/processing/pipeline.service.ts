import { Injectable, Logger } from '@nestjs/common';
import * as path from 'path';
import { JobsService } from '../jobs/jobs.service';
import { CaptionTrack } from '../jobs/types';
import { chunkSegments } from './chunk';
import { FfmpegService } from './ffmpeg.service';
import { TranscriptionService } from './transcription.service';

@Injectable()
export class PipelineService {
  private logger = new Logger(PipelineService.name);

  constructor(
    private jobs: JobsService,
    private ffmpeg: FfmpegService,
    private transcription: TranscriptionService,
  ) {}

  async process(jobId: string, inputPath: string): Promise<void> {
    const job = this.jobs.get(jobId);
    if (!job) return;
    try {
      this.jobs.update(jobId, { status: 'extracting' });
      const meta = await this.ffmpeg.probe(inputPath);
      this.jobs.update(jobId, {
        video: { filename: path.basename(inputPath), ...meta },
      });

      const wav = path.join(job.dir, 'audio.wav');
      await this.ffmpeg.extractAudio(inputPath, wav);

      this.jobs.update(jobId, { status: 'transcribing', progress: 0 });
      const result = await this.transcription.transcribe(wav, (pct) =>
        this.jobs.update(jobId, { progress: pct }),
      );

      const built: CaptionTrack[] = result.tracks.map((t) => ({
        language: t.language,
        segments: chunkSegments(t.segments, t.language),
        source: 'whisper',
      }));
      // The native-language track leads: it is the video's primary language,
      // and tracks[0] anchors the stacked block's style at burn time.
      // English-only videos are unaffected (single track).
      const ordered = [
        ...built.filter((t) => t.language !== 'en'),
        ...built.filter((t) => t.language === 'en'),
      ];

      this.jobs.update(jobId, {
        status: 'ready',
        progress: 100,
        tracks: ordered,
      });
    } catch (e) {
      this.logger.error(`job ${jobId} failed`, e as Error);
      this.jobs.update(jobId, { status: 'error', error: (e as Error).message });
    }
  }
}
