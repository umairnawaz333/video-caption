#!/usr/bin/env python3
"""Transcribe audio with faster-whisper (local, free).

Runs up to two passes over one loaded model:
  1. task=translate  -> English track (always)
  2. task=transcribe -> native-language track, when the detected language
     is not English and --native is not 'off'

Prints JSON to stdout:
{"detected": str,
 "tracks": [{"language": str, "task": str,
             "segments": [{"start","end","text","words":[...]}]}]}

Both passes share one WhisperModel instance: the backend spawns a fresh
process per job, so loading the model twice would double an already
significant fixed cost.
"""
import argparse
import json
import sys


def collect(segments, info, lo, hi):
    """Drain the segment generator, emitting PROGRESS lines on stderr.

    stdout stays reserved for the final JSON; the backend parses these stderr
    lines to drive the UI progress bar. Each pass reports within [lo, hi] so
    the bar stays monotonic across two passes.
    """
    total = getattr(info, "duration", 0) or 0
    segs = []
    for s in segments:
        segs.append(s)
        if total > 0:
            frac = min(1.0, s.end / total)
            print("PROGRESS %d" % min(hi, int(lo + frac * (hi - lo))),
                  file=sys.stderr, flush=True)
    return segs


def serialize(segs):
    out = []
    for s in segs:
        text = s.text.strip()
        if not text:
            continue
        words = [
            {"start": round(w.start, 3), "end": round(w.end, 3), "text": w.word.strip()}
            for w in (s.words or [])
            if w.word.strip()
        ]
        out.append(
            {"start": round(s.start, 3), "end": round(s.end, 3), "text": text, "words": words}
        )
    return out


def run_pass(model, audio, task, language, lo, hi):
    segments, info = model.transcribe(
        audio, task=task, language=language, vad_filter=True, word_timestamps=True
    )
    return collect(segments, info, lo, hi), info


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--audio", required=True)
    parser.add_argument("--model", default="base")
    parser.add_argument(
        "--native", default="auto",
        help="'auto' (use detected language), 'off' (English only), or a language code",
    )
    args = parser.parse_args()

    try:
        from faster_whisper import WhisperModel
    except ImportError:
        print("faster-whisper not installed; run: pip install -r requirements.txt", file=sys.stderr)
        return 2

    model = WhisperModel(args.model, device="cpu", compute_type="int8")

    # pass 1: English, always. Also gives us language detection.
    en_segs, info = run_pass(model, args.audio, "translate", None, 0, 50)
    detected = info.language
    tracks = [{"language": "en", "task": "translate", "segments": serialize(en_segs)}]

    native = detected if args.native == "auto" else args.native
    if args.native != "off" and native and native != "en":
        # pass 2 is best-effort: a failure here must not lose the English track
        try:
            nat_segs, _ = run_pass(model, args.audio, "transcribe", native, 50, 100)
            tracks.append(
                {"language": native, "task": "transcribe", "segments": serialize(nat_segs)}
            )
        except Exception as e:  # noqa: BLE001 - degrade, don't fail the job
            print("WARN native pass (%s) failed: %s" % (native, e), file=sys.stderr, flush=True)

    print("PROGRESS 100", file=sys.stderr, flush=True)
    json.dump({"detected": detected, "tracks": tracks}, sys.stdout)
    return 0


if __name__ == "__main__":
    sys.exit(main())
