# Native transcription + RTL word highlighting — design

**Date:** 2026-08-20
**Status:** approved for planning
**Supersedes behaviour introduced in:** `7ee6110` (single-pass translate-to-English)

## Problem

Captions are accurate for English-language videos and wrong for Urdu/English
code-switched videos — the dominant format for the target audience.

Three distinct defects, one shared root cause.

### Root cause

`transcriber/transcribe.py` hardcodes `task="translate"`:

```python
segments, info = model.transcribe(
    args.audio, task="translate", vad_filter=True, word_timestamps=True
)
```

Every video is force-translated to English. There is no `language` argument and
no way to request native transcription. Non-English caption tracks are then
produced by Argos translating *that English* into the target language, so the
user sees a translation of a translation and the original words are discarded.

### Evidence

Measured on a real 187.9s Urdu/English video ("4 Dials of Earning Power"),
`WHISPER_MODEL=small`, on an Apple M5. Whisper detected the source language as
`ur` correctly.

**1. Systematic mistranslation of the video's core term.** The English track
renders *career* as **"carrier" 8 times** versus "career" once. Argos then
translates "carrier" into Urdu as a transport carrier. The most important word
in the video is reliably wrong, and the second translation locks the error in.

**2. Content loss.** The English track covers 166.0s of speech; the native Urdu
pass covers 177.3s (479 vs 564 words). The loss is not evenly spread — it
swallows whole ideas:

| Span | English track | Native Urdu track |
|---|---|---|
| 17.2–30.1 | "They don't understand how to move on from here" *(one 12.9s segment)* | `[17.3–21.5]` …کیسے آگے موو آن<br>`[21.5–25.4]` …جو گائیڈلائنز دیں<br>`[25.4–28.4]` **…جو چار پلرز** |

The "four pillars" setup — the premise of the video — is absent from the English
track entirely.

**3. Unusable caption boundaries.** That same 12.9s segment is a single caption
event. `chunk.ts` only subdivides segments that carry word timings, so a long
segment with sparse timings passes through as one frozen on-screen line.

**4. No word timings on translated tracks.** Argos returns sentences;
`translation.controller.ts:57` rebuilds segments without a `words` array.
Verified on a live job: `en has words: True (4)`, `ar has words: False (0)`.
The highlight control is not hidden by choice on secondary languages — there is
no data behind it.

**5. Register loss.** Argos renders spoken English loanwords as formal literary
Urdu: `feature` → `خصوصیت` (native pass: `فیچر`), `interesting` → `دلچسپ`
(native: `انتریسٹنگ`). It also changed meaning outright: `کل` *(yesterday)* →
`آج کل` *(nowadays)*, and mangled `YouTube` → `اپوب`.

The native pass preserves code-switching as spoken —
*"the first one is value کہ جو بھی آپ کام کریں"* — and yields **564 words with
timings**, which is what makes highlighting possible at all.

It is not error-free: `کوبندہ` should be `کوئی بندہ`, `ڈائپیسٹ` → `ٹائپسٹ`,
`موغوان` → `موو آن`, `پیلٹس` → `پلرز`. These are all one class of error —
**English words transliterated into Urdu slightly wrong** — which is the
specific target for the Phase 2 correction pass.

## libass RTL findings

The existing guard (`langfonts.ts` `RTL_LANGS`, `ass.ts:154`,
`CaptionOverlay.tsx:29`) disables word highlighting for RTL languages. Its
stated rationale is correct, and the mechanism is now measured precisely.

Method: render one line of five Urdu words, each wrapped in a distinct
`\1c` colour, then locate each word by colour mask and compare x-centroids.

**Finding 1 — inline tags lay out left-to-right in logical order.**

| word | w0 آج | w1 ہم | w2 اس | w3 نئی | w4 فیچر |
|---|---|---|---|---|---|
| x-centre | 568.0 | 592.4 | 623.6 | 660.1 | 701.0 |

Ascending left-to-right in *logical* order. For RTL, `w0` must be rightmost.
Confirmed scrambled.

**Finding 2 — `\k` karaoke does not help.** Sampling a `\k` line mid-sweep, the
sung words sit at x-centre 591.2 and the unsung at 686.1 — sung on the *left*.
ASS native karaoke is subject to the same run ordering. It also applies
cumulative fill (every word up to the cursor), not the single-word tint this
app uses, so it is a behaviour change as well as a broken one.

**Finding 3 — emitting runs in visual order fixes it.** Emitting the same five
words in reversed order:

| word | w0 آج | w1 ہم | w2 اس | w3 نئی | w4 فیچر |
|---|---|---|---|---|---|
| x-centre | 711.8 | 685.2 | 657.3 | 621.6 | 580.5 |

Read right-to-left this is `w0, w1, w2, w3, w4` — correct.

> **Rule:** libass places tag-separated runs left-to-right in the order the file
> supplies them. Compute the visual order ourselves and RTL highlighting works.

**Caveat.** Naive reversal is only correct when embedded LTR runs are single
tokens. Real content has multi-word English runs (*"the first one is value"*),
which reversal would render backwards. The correct transform is Unicode Bidi
Algorithm rule L2 at token granularity: reverse the token sequence, then
un-reverse each maximal run of LTR tokens.

A methodological note, recorded so it is not repeated: an earlier comparison
that wrapped words in tags of an *identical* colour showed zero pixel
difference. That was an artifact — libass collapses no-op colour changes into a
single run, so no split occurred. Any test of run splitting must use genuinely
different colours.

## Goals

- Urdu (and any Whisper-supported language) transcribed directly from audio,
  never via English.
- Word-level highlighting works on RTL and code-switched lines.
- Caption boundaries usable regardless of word-timing density.
- No regression for English-only videos, which work well today.

## Non-goals

- Replacing Argos. It remains the only path for the ~47 languages Whisper
  cannot transcribe natively at useful quality.
- Speaker diarisation, translation memory, or caption position automation.
- Changing the free/local/no-account property of the product.

## Architecture

### Phase 1 — no model downloads required

Works with the already-present `small` model. Addresses defects 1–5 and the
RTL highlighting gap.

#### 1. Transcriber contract becomes multi-track

`transcribe.py` gains `--task` and `--language`, and returns tracks rather than
one segment list:

```json
{"detected": "ur",
 "tracks": [{"language": "en", "task": "translate",  "segments": [...]},
            {"language": "ur", "task": "transcribe", "segments": [...]}]}
```

Both passes run in **one process invocation**, reusing a single loaded
`WhisperModel`. This is load-bearing: `transcription.service.ts` spawns a fresh
Python per job and loads the model from scratch, so two spawns would pay the
load cost twice for no benefit. Measured load cost is 1.6s at `small` and is
projected to reach 15–30s at `large-v3`.

Progress reporting must account for two passes; the existing
`PROGRESS <0-100>` stderr protocol is kept, with each pass contributing half
the range so the UI bar stays monotonic.

#### 2. Pipeline builds tracks from the sidecar

`pipeline.service.ts` currently hardcodes `tracks: [{ language: 'en', ... }]`.
It maps the returned tracks instead, running each through `chunkSegments`.
Track order determines display order, and the **native track goes first**:
`ass.ts` picks the first word-bearing track as its karaoke driver, and the
native track is the one whose words match the audio. English-only videos are
unaffected, since they have a single track. Argos translation does not follow
this order — it only has `en -> X` models, so it always pivots from the track
whose language is `en`, looked up by language rather than by position.

`TranscriptResult` in `transcription.service.ts` changes shape accordingly.
`Job.tracks`' comment (`v1: exactly one, language 'en'`) is now wrong and is
updated.

#### 3. Source language selection

The second pass needs a target. Default to Whisper's detected language from
pass one — which returned `ur` correctly on the test video — and expose a
picker so it can be forced when detection is wrong on mixed audio. When
detection returns `en`, only one pass runs and behaviour is unchanged.

#### 4. Caption boundary fixes in `chunk.ts`

- Add `MAX_DURATION_S = 3.5` enforced for **all** segments, including those
  without word timings. Currently `MAX_WORDS`/`MAX_CHARS`/`MAX_GAP_S` only
  apply on the word-timing path, which is how a 12.9s caption reached output.
  Segments without timings are split proportionally by text length.
- Make `MAX_CHARS` per-language. Urdu renders in Nastaliq at `scale: 1.3`
  (`langfonts.ts`), so 28 characters overflows a 720p frame well before the
  Latin equivalent does.

Word joining stays in **logical** order (`join(' ')`) — correct for RTL, since
visual reordering is the renderer's job.

#### 5. Visual-order emission in `ass.ts`

Add a token-level bidi reorder applied when building a highlighted line:

1. Tokenise the line into the existing word list.
2. Classify each token RTL or LTR by script.
3. If the paragraph direction is RTL, reverse the token sequence, then
   un-reverse each maximal run of LTR tokens (UBA rule L2).
4. Emit runs in that visual order, tagging the active word as today.

With this in place the RTL karaoke guard is removed: `canSplitWords` and the
per-segment `hasRtlText(s.text)` bail-out at `ass.ts:154` both go, so
code-switched lines highlight correctly instead of losing highlight for the
whole line because of one Urdu character.

`RTL_LANGS` is retained — it is still needed for paragraph direction, and
`hasRtlText` is still needed to detect direction for mislabelled tracks.

Box mode (`\bord`) was measured as position-safe: ink extents stay within a few
pixels of the untagged reference, varying only at the highlighted word's own
edge.

#### 6. Preview parity in `CaptionOverlay.tsx`

Remove the `!rtl && !hasRtlText(...)` condition at line 29. Browsers implement
bidi natively, so word `<span>`s under `direction: rtl` already lay out
correctly — this restriction only ever existed to match the burn-time
limitation.

#### 7. Argos scope

`translation.controller.ts` continues to serve on-demand languages, but the
native language is no longer produced this way. Translated tracks still carry
no word timings and so still cannot drive highlighting; the driver-selection
logic in `ass.ts:102-105` already prefers a track that has words and continues
to do the right thing.

### Phase 2 — gated on network capacity

Measured downlink at time of writing was ~29 KB/s to HuggingFace, with PyPI
timing out. At that rate these downloads are multi-hour to multi-day, so they
are deliberately separated from Phase 1. None of Phase 1 depends on them.

#### 8. Stronger model

`WHISPER_MODEL` already selects the model, so this is configuration once the
weights are local. Measured at `small` on 187.9s of audio:

| Pass | Time | Realtime factor |
|---|---|---|
| `task=translate` → English | 52.4s | 0.28× |
| `task=transcribe ur` → Urdu | 90.2s | 0.48× |
| Both (Phase 1) | ~142s | 0.76× |

`large-v3-turbo` (~1.6GB) is preferred over `large-v3` (~3GB): Urdu is
low-resource in Whisper's training so model size matters more than it does for
English, but `large-v3` at an estimated 4–5× the above would put this 3-minute
video near 10 minutes plus a 15–30s per-job model load.

**Consequence:** at large-model sizes the per-job reload becomes the dominant
cost and a persistent transcriber worker is likely required. That is a larger
change than a config flip and should be planned separately rather than
discovered during Phase 2.

#### 9. Local LLM correction (Ollama)

A correction pass targeting the transliteration error class identified above,
run after transcription and — for pivot languages — before Argos. Ollama is not
currently installed; this adds a system-level prerequisite plus a ~5GB model,
which changes the project's clone-and-run story and must be reflected in the
README.

Placement matters: correcting the English track before Argos addresses the
compounding problem for the ~47 pivot languages, where English quality gates
every downstream translation.

#### 10. Forced re-alignment

An LLM rewrite invalidates word timings, which would break the highlighting
Phase 1 delivers. Corrected text is re-aligned against the audio with a CTC
forced aligner to regenerate true timings.

**Unvalidated risk:** Urdu alignment quality is unverified. `torch` 2.13 is
already present (Argos pulls it in) so the dependency is incremental, but
`torchaudio` is absent and could not be downloaded to test. This must be
validated on the real test video before step 10 is built; if Urdu support is
poor, fall back to restricting correction to tracks that do not drive
highlighting.

## Data flow

```
upload → ffmpeg extract (16kHz mono wav)
       → transcribe.py  [one process, one model load]
           ├─ pass 1: task=translate            → en track  (words)
           └─ pass 2: task=transcribe lang=<ur> → ur track  (words)   [if detected != en]
       → chunkSegments per track (duration + per-language width caps)
       → tracks[]  → ready
                   ├─ user edits / styles per track
                   ├─ on demand: Argos en→X for other languages (no words)
                   └─ export: ass.ts  → visual-order bidi reorder → libass burn
```

## Error handling

- Pass 2 failure must not fail the job. If the native pass errors, keep the
  English track, surface a non-fatal warning, and leave the job `ready`.
- Unsupported `--language` for the detected code: skip pass 2, log, continue.
- Detected language `en`: skip pass 2 entirely — no cost, no behaviour change.
- The sidecar timeout in `transcription.service.ts` (`1_800_000`, 30 min) now
  covers two passes; raise it to `3_600_000` so per-pass headroom is unchanged.

## Testing

Backend unit:
- `chunk.spec.ts` — a long segment without word timings is split to
  `MAX_DURATION_S`; per-language `MAX_CHARS` applied; logical word order
  preserved for RTL input.
- `ass.spec.ts` — bidi token reorder: pure-RTL line reverses; a multi-token LTR
  run inside an RTL line keeps its internal order; pure-LTR line is unchanged.
  Highlight tags are emitted for RTL input (the old guard would have dropped
  them).
- `transcription.service.spec.ts` — multi-track sidecar JSON parsed; pass-2
  failure degrades gracefully to the English track.

Rendering regression (the class of bug the guard was hiding): burn a known
Urdu line, mask each word by colour, assert x-centroids are strictly
descending for RTL. This is the check that would have caught the original
scrambling, and it must use distinct colours per word for the reason recorded
above.

End-to-end: the real test video is the fixture. Assert the native track has
word timings, covers more speech than the English track, and contains no
caption longer than `MAX_DURATION_S`.

Frontend: `CaptionOverlay` highlights a word in an RTL segment; a
code-switched segment highlights rather than falling back to plain text.

## Risks

| Risk | Mitigation |
|---|---|
| Token-level bidi is an approximation of UBA | Word-granularity is sufficient because highlighting is word-granular; cover mixed runs in tests. Numbers and trailing punctuation are the known weak spots. |
| Two passes double transcription time | Skip pass 2 when detected language is `en`; revisit with a persistent worker at Phase 2 model sizes. |
| Whisper mis-detects language on code-switched audio | Detection returned `ur` correctly on the test video; the language picker is the escape hatch. |
| Urdu CTC alignment quality unknown | Validate before building step 10; fall back to correcting only non-driver tracks. |
| Phase 2 adds ~10GB of models | Keep Phase 1 free of downloads; document the Phase 2 requirement explicitly. |

## Open questions

- Should the native track or the English track be first in `tracks[]`, given
  the first track is the default export driver?
- Should the language picker offer re-running pass 2 on an existing job, or
  require re-upload?
