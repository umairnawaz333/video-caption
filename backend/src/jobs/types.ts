export type JobStatus =
  | 'uploading' | 'extracting' | 'transcribing' | 'ready'
  | 'rendering' | 'done' | 'error';

export interface Word { start: number; end: number; text: string }
export interface Segment {
  id: string;
  start: number;
  end: number;
  text: string;
  words?: Word[];               // word-level timings; absent after manual text edits
}
/**
 * Where a caption track came from. 'whisper' tracks are produced by the
 * transcription pass and cannot be regenerated (there is no re-transcribe
 * endpoint), so they are not deletable; 'translation' tracks are Argos
 * output derived from the English track and can be re-added at any time.
 */
export type TrackSource = 'whisper' | 'translation';
export interface CaptionTrack {
  language: string;
  segments: Segment[];
  source: TrackSource;
}
export interface VideoMeta { filename: string; duration: number; width: number; height: number }

export interface CaptionStyle {
  preset?: string;
  fontFamily: string;
  fontSizePct: number;          // % of video height
  textColor: string;            // '#RRGGBB'
  uppercase: boolean;           // render text in ALL CAPS
  bold: boolean;                // heavier text weight
  singleWord: boolean;          // show one word at a time (needs word timings)
  background: { enabled: boolean; color: string; opacity: number; rounded: boolean };
  outline: { enabled: boolean; color: string };
  // karaoke: 'color' tints the spoken word, 'box' draws a pill behind it
  highlight: { enabled: boolean; color: string; mode: 'color' | 'box' };
  // shifts word highlight/single-word timing (seconds); + = later, - = earlier.
  // Whisper marks word starts slightly early, so a small positive lag syncs better.
  wordLagSec: number;
  position: 'top' | 'middle' | 'bottom';
  verticalOffsetPct: number;    // % of video height from the edge
}

export interface Job {
  id: string;
  status: JobStatus;
  error?: string;
  progress?: number;            // 0-100 within the current long-running step
  translating?: string | null;  // language code currently being translated
  translateError?: string;      // last translation failure, cleared on retry
  video?: VideoMeta;
  tracks: CaptionTrack[];       // native language first when detected, then 'en'
  createdAt: number;
  dir: string;                  // tmp/<id> — never sent to the client
}
