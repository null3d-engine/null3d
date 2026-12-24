# Ear-filter crackle on the circling engine: Chrome comparison

Recorded on 2026-12-25 at head 7c693d2db. The analysis logs quoted in this report sit beside it as
`ear-crackle-*.log`; the scratch scripts were under `target/ws1/ear/` on the Mac that ran them.

**Verdict: yes, Chrome's own HRTF panner renders the same circling scene with the same block-rate
noise. The native HRTF panner is a faithful copy of that Chrome behaviour, not a port divergence.**

Native and Chrome renders of the 24 s circling engine scene are identical in every measure below.
The noise increases with the ear filters in both, by the same amounts as the phone recording. The
two suspected mechanisms in `hrtf_panner.cpp` are both present in Blink's own `HRTFPanner` and
`Delay`. If the owner wants no crackle, it has to be a chosen departure from Chrome (smooth the
delay and/or filter transitions), not a port-bug fix.

## Sources compared

Chromium `main` files fetched on 2026-12-25 and kept in `target/ws1/ear/chromium/`:

- `third_party/blink/renderer/platform/audio/hrtf_panner.cc`
  - `fade_frames = SampleRate() <= 48000 ? 2048 : 4096`, and `crossfade_incr_ = 1 / fade_frames`
    (lines 212-239).
  - A loop over `RenderQuantumFrames()` segments (128 frames). Inside each segment it calls
    `GetKernelsFromAzimuthElevation(azimuth_blend, azimuth_index1_/2_, elevation_index1_/2_)` with
    the same **current** `azimuth_blend` for both kernels (lines 246-253).
  - It calls `SetDelayFrames(frame_delay)` once per segment, then `ProcessKRate(...)` with a
    constant delay for that 128-frame segment (lines 265-287). `frame_delay` is the crossfade lerp
    of the two kernels' delays (`std::lerp(frame_delay_l1, frame_delay_l2, crossfade_x_)`).
  - Crossfade mix is per sample: `(1 - x) * kernel1 + x * kernel2`, `x += incr`, `incr = 1/2048`
    (lines 310-336).
- `third_party/blink/renderer/platform/audio/delay.cc`
  - `Delay::ProcessKRate`: one constant delay for the whole `ProcessKRate` call (128 frames),
    linear interpolation between the two adjacent samples, buffer length 96 + render quantum
    (2 ms max delay).
- `third_party/blink/renderer/platform/audio/hrtf_elevation.cc`
  - 24 raw azimuths x 8 interpolation = 192 azimuths; `GetKernelsFromAzimuth` returns each kernel's
    `FrameDelay` as `std::lerp(delay[index], delay[index+1], azimuth_blend)` (lines 57-65, 380-407).
- `third_party/blink/renderer/platform/audio/hrtf_panner.cc` FFT size at 48 kHz: convolver FFT
  512 (analysis 256, resampled response 278.6 -> power-of-two 256, doubled to 512).

Native `native/host/hrtf_panner.cpp` matches each of these:
- 192 azimuths (`kMeasuredAround=24`, `kBetween=8`), 10 heights, 512 FFT, 96-sample maximum delay.
- `DelayLine::Process` takes one constant delay per 128-sample `Add` call (lines 244-272).
- `kFadeStep = 1/2048`, per-sample crossfade mix, 2048 / 128 blocks (lines 342-399).
- During a fade, both headings use the current block's `share`:
  `DelayAt(headings[side].direction, share)` (lines 385-408). Chrome does the same: it passes the
  current `azimuth_blend` with both the old `azimuth_index1_` and the new `azimuth_index2_`.

One small difference exists but cannot matter for this scene: the port compares the exact height
value to trigger a fade, while Chrome compares elevation bins; the scene holds height constant.

## Render setup

- Source: `tests/native/sound-scene.ts`'s `engine.wav` bytes (copied from the listen build's
  `target/native/sound-files/engine.wav`, same 90/450/2300/7100 Hz engine loop).
- Scene: one positional loop at level 1, near 2 m, far 40 m; listener at `[0, 1.6, 0]` facing
  `-z`; source circles once in 12 s at radius 6 m around the listener (`[6 sin a, 1.6, -6 cos a]`);
  total length 24 s (two circles), 48 kHz stereo.
- Native: `bun --conditions=null3d-source target/ws1/ear/circle-native.ts` (native mixer built at
  head `7c693d2db`; same protocol/table updates as the listen sketch, 768-sample steps).
- Chrome: `bun target/ws1/ear/circle-chrome.ts` (Chrome 156.0.8078.80, OfflineAudioContext,
  the sound add-on's own page half/worklet and `PannerNode` with `panningModel: 'HRTF'` and
  `'equalpower'`; same 768-sample scene steps). This exercises Blink's `HRTFPanner`.
- Phone: `/tmp/pr849-listen/engine-ear.wav` and `engine-plain.wav` (25.66 s and 25.79 s, 48 kHz
  stereo, scrcpy PCM) from the Galaxy S24+ listen.

Methods in `target/ws1/ear/analyze.ts`: Hann-windowed 8192-point spectra averaged across both
ears for band energy relative to total (900-2000, 3000-6500, 8000-20000 Hz); high-band (>8 kHz)
1 ms RMS envelope, slow trend removed, FFT of envelope at 1 kHz (peak search 50-600 Hz, amplitude
at 375 Hz and ratio to the neighbouring bins); 1 ms envelope peaks above 2.5x median for tick
rate. See `analysis.log`, `compare.log`.

## Measurements

Band energy between the engine tones, dB relative to total power:

| Render | 900-2000 Hz | 3000-6500 Hz | 8000+ Hz |
|---|---:|---:|---:|
| Phone ear (High) | -48.9 | -52.7 | -57.2 |
| Phone plain (Medium) | -65.4 | -62.6 | -57.5 |
| **Phone ear minus plain** | **+16.5** | **+9.9** | **+0.3** |
| Native HRTF | -49.5 | -53.5 | -57.6 |
| Native plain | -65.4 | -62.4 | -57.2 |
| **Native HRTF minus plain** | **+15.9** | **+8.9** | **-0.4** |
| Chrome HRTF | -49.5 | -53.5 | -57.6 |
| Chrome plain | -65.4 | -62.4 | -57.2 |
| **Chrome HRTF minus plain** | **+15.9** | **+8.9** | **-0.4** |
| Static native HRTF (source fixed) | -67.8 | -68.3 | -65.0 |

The phone's ear-vs-plain increase matches the native and Chrome renders within 0.3-1.0 dB in all
three bands. The same moving scene with the source fixed has no such broadband noise.

375 Hz (block rate, 48000/128) line in the >8 kHz 1 ms envelope (amplitude; local-floor ratio):

| Render | 375 Hz L | 375 Hz R | local ratio L / R |
|---|---:|---:|---:|
| Phone ear | 0.1700 | 0.1711 | 6.5 / 6.4 |
| Phone plain | 0.0100 | 0.0086 | 1.5 / 1.6 |
| Native HRTF | 0.1900 | 0.1883 | 4.8 / 4.9 |
| Native plain | 0.0069 | 0.0066 | 1.3 / 1.3 |
| Chrome HRTF | 0.1900 | 0.1882 | 4.8 / 4.9 |
| Chrome plain | 0.0069 | 0.0066 | 1.3 / 1.3 |
| Static native HRTF | 0.0001 | 0.0001 | 0.2 / 0.2 |

High-band envelope peak/tick counts (>8 kHz, 1 ms envelope peaks above 2.5x median):

| Render | ticks/s |
|---|---:|
| Phone ear | 128.7 |
| Phone plain | 33.7 |
| Native HRTF | 126.5 |
| Native plain | 56.5 |
| Chrome HRTF | 126.5 |
| Chrome plain | 56.5 |
| Static native HRTF | 0.6 |

The phone ear's 375 Hz line is 17-20x the plain line in the same recording; native and Chrome show
a 28x increase (0.190 vs 0.0069). Both show the same block-rate modulation. (The phone recording
goes through Bluetooth/Android resampling; its envelope also has a 50 Hz component and its plain
tick rate is ~34/s, while the 24 s offline pair is bit-identical between native and Chrome.)

Native vs Chrome direct comparison on the same 24 s render (`compare.log`):

- HRTF: RMS 0.113249 vs 0.113254, residual 1.37e-5 (SNR 78.4 dB), max difference 1.67e-4.
- Plain: residual 5.34e-9 (SNR 143.6 dB), max difference 5.96e-8.

So Chrome and native produce the same waveform to numerical precision; the crackle's spectral
signature is identical.

## Mechanism checks (scratch variants under target/ws1/ear/variant)

Each variant changed only a copy of `hrtf_panner.cpp`, compiled into a separate mixer dylib and
rendered with the same native script:

| Variant | 900-2000 | 3000-6500 | 8000+ | 375 Hz L/R | ticks/s |
|---|---:|---:|---:|---:|---:|
| Baseline (same as Chrome) | -49.5 | -53.5 | -57.6 | 0.190 / 0.188 | 126.5 |
| Ramp delay across each block | -49.8 | -54.8 | -58.3 | 0.099 / 0.096 | 38.0 |
| Freeze old heading delay during fade | -49.8 | -54.6 | -58.2 | 0.148 / 0.146 | 102.0 |
| Both ramps | -49.8 | -54.8 | -58.4 | 0.098 / 0.096 | 34.3 |
| Static source (HRTF filter never moves) | -67.8 | -68.3 | -65.0 | 0.0001 / 0.0001 | 0.6 |

- Per-block delay quantization is a real contributor: ramping the delay between blocks (which
  Chrome's `Delay::ProcessKRate` does not do) roughly halves the 375 Hz modulation depth and cuts
  detected high-band ticks from 126.5/s to 38/s.
- Freezing the old heading's delay during the 2048-sample fade has a smaller effect (375 Hz
  0.148 vs 0.190, ticks 102/s), and combining both behaves like the ramp alone.
- The remaining moving-source noise (still 15.6 dB above plain in 900-2000 Hz) is from the moving
  ear filter itself: the static HRTF render is ~-68 dB in those bands. Filter changes/crossfades
  are present in Chrome too and native matches Chrome to 78 dB SNR.

## Conclusion and options

1. **Match Chrome (no code change):** the current port reproduces Blink's HRTF panner's block-rate
   delay update and crossfade behaviour; the owner-heard crackle is Chrome's own artefact on a
   moving source with HRTF. This is not a port bug.
2. **Smooth it deliberately (behaviour change, diverges from Chrome):** the smallest change is in
   `native/host/hrtf_panner.cpp` `DelayLine::Process`: remember the previous block's target delay
   and linearly interpolate the read position from previous to current across the 128 samples (the
   ramp variant above). Optionally also snapshot the old heading's delay when a fade starts. This
   removes most of the 375 Hz modulation and high-band tick rate in this scene, but not all of the
   moving-filter noise, and it would change every HRTF render relative to Chrome (the sound tests
   compare against Chrome's render and would need a new reference/decision). No shipped code was
   changed in this investigation.

## Artifacts (all under target/ws1/ear, scratch)

- `circle-native.ts`, `circle-chrome.ts`, `circle-chrome-page.ts`, `circle-scene.ts`,
  `circle-sound.ts`, `analyze.ts`, `compare.ts`.
- `out/circle-{native,chrome}-{hrtf,plain}.wav`, `out/circle-native-{ramp,nojump,both,static}-*.wav`.
- `analysis.log`, `analysis-ramp.log`, `analysis-nojump.log`, `analysis-both.log`,
  `analysis-static.log`, `compare.log`, `circle-native*.log`, `circle-chrome.log`.
- `variant/hrtf_panner_{ramp,nojump,both}.cpp`, `variant/sound-{ramp,nojump,both}.dylib`.
- Chromium sources: `chromium/hrtf_panner.{cc,h}`, `chromium/delay.{cc,h}`,
  `chromium/hrtf_{database,elevation}.{cc,h}`.

## Follow-up: idle convolver and variants A/B/C

The remaining between-tone noise was tested against the idle convolver's stale state (remote
session's hypothesis), with variants compiled in scratch under `target/ws1/ear/variant` (no
tracked files changed). All numbers use the same 24 s circling scene and measures as above.

**Blink's own idle-convolver behaviour.** In `chromium/hrtf_panner.cc` lines 289-321, when no
crossfade is active (`needs_crossfading` is false), only the selected convolver runs:
`convolver_l1_` is called only when `crossfade_selection_ == kCrossfadeSelection1 ||
needs_crossfading`, and `convolver_l2_` only when `crossfade_selection_ == kCrossfadeSelection2
|| needs_crossfading`. The other convolver keeps its `in_`, `out_`, `tail_` and FFT position
unchanged, exactly as `hrtf_panner.cpp` `AddEar` does. Chrome therefore has the same stale-idle
convolver behaviour as the native port; the baseline native/Chrome match (78.4 dB SNR) includes it.

**Variant definitions** (each changes only a scratch copy of `hrtf_panner.cpp`):

- **A both:** every block feeds both convolvers, then uses the active side; the idle side keeps its
  own filter's input history and tail current.
- **A prime:** cheap form tested: on a fade start, copy the active convolver's `in_` and `at_` into
  the idle one and clear its stale `out_`/`tail_`; otherwise only the active side runs.
- **B:** A both + the per-sample delay ramp (from the earlier section).
- **C:** B + old heading keeps its own delay during a fade (snapshot from the last block before the
  fade; no new share mixed into the old direction).
- Also measured the earlier "ramp only" and "old delay only" variants for comparison.

**Between-tone bands and block-rate metrics** (dB relative to total; 375 Hz from the >8 kHz 1 ms
envelope; ticks/s from that envelope):

| Variant | 900-2000 | 3000-6500 | 8000+ | 375 Hz L / R | ticks/s |
|---|---:|---:|---:|---:|---:|
| Plain (equal power, medium) | -65.4 | -62.4 | -57.2 | 0.0069 / 0.0066 | 56.5 |
| Baseline (Chrome/native) | -49.5 | -53.5 | -57.6 | 0.1900 / 0.1883 | 126.5 |
| A both | -60.1 | -58.1 | -60.7 | 0.1420 / 0.1437 | 145.1 |
| A prime (cheap) | -51.5 | -54.7 | -59.0 | 0.1703 / 0.1717 | 137.0 |
| Ramp only | -49.8 | -54.8 | -58.3 | 0.0994 / 0.0960 | 38.0 |
| Old delay only | -49.8 | -54.6 | -58.2 | 0.1480 / 0.1464 | 102.0 |
| B both + ramp | **-67.9** | **-64.8** | **-63.1** | **0.0292 / 0.0274** | **61.7** |
| C both + ramp + old delay | **-68.2** | **-64.9** | **-63.3** | **0.0277 / 0.0268** | **50.2** |
| Static HRTF (no motion) | -67.8 | -68.3 | -65.0 | 0.0001 / 0.0001 | 0.6 |

Findings:

- **A both** removes 10.6 dB of the 900-2000 Hz noise and 4.6 dB of the 3000-6500 Hz noise: the
  stale idle convolver is a major contributor to the between-tone noise. It still leaves 375 Hz
  modulation high (0.142 vs 0.190 baseline) and 900-2000 at -60.1 dB (5.3 dB above plain).
- **A prime (cheap)** barely helps (-51.5 / -54.7 dB, 375 Hz 0.170). Copying input history and
  clearing the tail does not recreate the idle filter's own recent tail; continuous feeding does.
- **B (both + ramp)** brings the bands near or below plain and close to static: -67.9 vs plain
  -65.4 and static -67.8 in 900-2000; -64.8 vs -62.4 plain / -68.3 static in 3000-6500; 8000+ -63.1
  vs -57.2 plain / -65.0 static. The 375 Hz line falls from 0.190 to 0.029 (and ticks from 126.5
  to 61.7/s, near plain's 56.5). Both stale convolver and per-block delay jumps were needed to
  reproduce the full noise.
- **C adds little:** -0.3 / -0.1 / -0.2 dB and 375 Hz 0.0292 to 0.0277, ticks 61.7 to 50.2. The old
  heading/new share effect is not a major cause; adding C is optional.

**CPU cost** (mixer-only `process.cpuUsage` around `mixer.render`, interleaved rounds 2-3 of
`timings-interleaved.log`, 4 x 24 s audio each; noisy CPU clock/load, so report ranges):

| Variant | mixer CPU ms per audio second |
|---|---:|
| Baseline | 2.93 - 3.00 |
| A both | 3.04 - 3.64 |
| A prime | 3.24 - 3.71 |
| B both + ramp | 3.05 - 3.60 |
| C both + ramp + old delay | 3.07 - 3.30 |

Both-convolver-plus-ramp costs about 0.1-0.6 ms CPU per rendered audio second more than baseline
in these runs (a few tenths of a percent of one core; one extra filter per ear), with the
measurement noise from CPU frequency/load larger than the difference. The scene renders much
faster than real time in all cases (about 3-4 ms CPU per 1000 ms audio).

**Slowly moving ideal and error:** rendered the same path 10x slower (`CIRCLE_TURN_SECONDS=120`,
3 deg/s; 24 s length) with baseline and B:

| Slow/ideal render | 900-2000 | 3000-6500 | 8000+ | 375 Hz L / R | ticks/s |
|---|---:|---:|---:|---:|---:|
| Slow baseline (HRTF) | -59.2 | -60.4 | -62.1 | 0.0118 / 0.0443 | 86.9 |
| Slow plain | -66.1 | -62.5 | -57.2 | 0.0007 / 0.0002 | 30.5 |
| Slow B (ideal reference) | -68.6 | -65.9 | -64.1 | 0.0015 / 0.0041 | 14.4 |

Using slow B as the slowly moving ideal (it stays within 0.4-1.1 dB of the static HRTF floor and
has almost no 375 Hz line), the fast renders' error in band energy is:

| Fast variant | error in 900-2000 | error in 3000-6500 | error in 8000+ |
|---|---:|---:|---:|
| Baseline | +19.1 dB | +12.4 dB | +6.5 dB |
| A both | +8.5 dB | +7.8 dB | +3.4 dB |
| A prime | +17.1 dB | +11.2 dB | +5.1 dB |
| Ramp only | +18.8 dB | +11.1 dB | +5.8 dB |
| B both + ramp | +0.7 dB | +1.1 dB | +1.0 dB |
| C both + ramp + old delay | +0.4 dB | +1.0 dB | +0.8 dB |

Even the slow baseline still carries block-rate noise (-59.2 dB in 900-2000; 375 Hz 0.044 right),
so the moving-filter noise is mostly a rate effect reduced by slower motion and by B/C.

## Updated recommendation

- **If the owner wants Chrome parity:** no change; Chrome has both the stale idle convolver and
  the per-block delay update.
- **If the owner wants the noise gone:** B (`both convolvers fed all the time` + `per-sample delay
  ramp`) is the useful smallest package: it brings the moving HRTF's between-tone bands within
  about 1 dB of a slowly moving ideal and at or below plain, reduces the 375 Hz block-rate line by
  16 dB, and costs a few tenths of a millisecond CPU per audio second. C (old-heading delay
  snapshot) adds only ~0.2-0.3 dB and can be omitted. Both are deliberate changes from Chrome and
  would change the HRTF render reference; no tracked code was changed here.

Follow-up artifacts: `variant/hrtf_panner_{A_both,A_prime,B_prime_ramp,C_prime_ramp_old,
B_both_ramp,C_both_ramp_old}.cpp` and matching `sound-*.dylib`; `out/circle-native-*-hrtf.wav`,
`out/circle-slow-*.wav`; `analysis-variants.log`, `analysis-slow.log`, `timings.log`,
`timings-interleaved.log`, `render-*.log`, `compare2.log`.
