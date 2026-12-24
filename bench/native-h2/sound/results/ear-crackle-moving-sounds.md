# Ear-filter crackle on the circling engine: Chrome comparison

Recorded on 2026-12-25 at head 7c693d2db. The analysis logs quoted in this report sit beside it as
`ear-crackle-*.log`; the scratch scripts were under `target/ws1/ear/` on this computer.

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

## Variant D: idle filter rests, warms before a fade

Prototype D (`variant/hrtf_panner_D.cpp`, `variant/sound-D.dylib`) builds on B. The idle convolver
rests once a sound has stayed on one heading for four blocks (512 samples, one FFT length). When a
cold sound moves again, both convolvers run for four warm blocks (512 samples, about 10.7 ms) with
the idle filter's target heading kept current, and the next 2048-sample fade starts from that warm
state. During fades it runs both filters as B does. Four blocks needed no tuning; the still-then-
moving and circling results below already match or beat B.

**Circling scene, 24 s** (same measures as the table above):

| Variant | 900-2000 | 3000-6500 | 8000+ | 375 Hz L / R | ticks/s |
|---|---:|---:|---:|---:|---:|
| Baseline | -49.5 | -53.5 | -57.6 | 0.1900 / 0.1883 | 126.5 |
| B both + ramp | -67.9 | -64.8 | -63.1 | 0.0292 / 0.0274 | 61.7 |
| **D rest + warm** | **-68.9** | **-65.6** | **-64.3** | **0.0036 / 0.0048** | **67.5** |
| Static HRTF (no motion) | -67.8 | -68.3 | -65.0 | 0.0001 / 0.0001 | 0.6 |

D is 0.6-1.2 dB below B in all three noise bands and its 375 Hz line is 6-8x lower than B's;
ticks/s is slightly above B at 67.5/s (B 61.7/s, plain 56.5/s), still far below baseline's 126.5/s.

**Still then moving** (10 s still at one place, then 12 s circling; `CIRCLE_STILL_SECONDS=10`):

| Window | Variant | 900-2000 | 3000-6500 | 8000+ |
|---|---|---:|---:|---:|
| still [9, 10] s | Base / B / D | -89.5 | -108.1 | -136.4 |
| first 0.5 s [10, 10.5] s | Baseline | -50.0 | -52.8 | -53.7 |
| | B | -60.8 | -61.2 | -56.1 |
| | **D** | **-60.9** | **-61.3** | **-57.1** |
| movement [10, 22] s | Baseline | -49.7 | -53.6 | -57.7 |
| | B | -67.5 | -65.1 | -63.4 |
| | **D** | **-68.5** | **-65.9** | **-64.4** |

B vs D waveform difference on that scene: still [0, 10] s is bit-identical (`rmsDiff=0`,
`maxDiff=0`); the first 0.5 s of movement has `rmsDiff=1.263e-3`, `maxDiff=5.727e-3` against
`rmsB=0.121275` (`rmsD=0.121299`), SNR 39.6 dB; movement [10, 22] s has `rmsDiff=9.493e-4`,
`maxDiff=1.124e-2`, SNR 41.7 dB; all [0, 24] s SNR 44.0 dB. The difference is the 512-sample
fade-timing shift, not an added transient: the first 0.5 s of movement is within 0.1-0.2 dB of B
in 900-2000 and 3000-6500 Hz and 1.0 dB below B above 8 kHz.

**CPU on this computer, 16 ear voices** (`ear-cpu.ts`): 16 positional engine loops at radius 5 m around
the listener, so all 16 ear filters are active; 24 s at 768-sample steps; modes **still** (all 16
fixed), **moving** (all 16 circle the listener once in 12 s at fixed height), and **mixed** (8 move,
8 stay fixed). Cost is mixer CPU around `mixer.render` only. Five interleaved rounds alternated
variant order forward/reverse each round; the computer was busy during the run (load 17-40), so absolute
CPU ms varied by about 2x between rounds. Instruction counts from `proc_pid_rusage` are stable
within 0.5% and give the reliable relative work.

| Scene | Variant | CPU ms per audio s, median [range] | Minstr/s | Instructions vs baseline |
|---|---|---:|---:|---:|
| Still | Baseline | 30.01 [12.17-30.88] | 186.2 | 1.00 |
| | B | 44.03 [28.63-45.03] | 329.2 | 1.77 |
| | D | **28.89** [21.89-35.46] | 231.2 | 1.24 |
| Moving | Baseline | 36.94 [18.64-37.61] | 254.7 | 1.00 |
| | B | 43.25 [28.26-45.42] | 331.5 | 1.30 |
| | D | **35.33** [28.41-43.51] | 316.0 | 1.24 |
| Mixed (8 of 16 move) | Baseline | 33.82 [24.76-34.21] | 220.2 | 1.00 |
| | B | 45.38 [28.73-46.16] | 330.9 | 1.50 |
| | D | **32.74** [24.45-39.44] | 273.7 | 1.24 |

- **Still:** D's median CPU is about baseline (0.96x) and 0.66x B; B is 1.47x baseline. In
  instructions D is 1.24x baseline but 0.70x B (B is 1.77x baseline). Debug counters confirm D's
  still path runs one filter per ear (288,000 single-filter ear-blocks, 0 double): the extra
  instructions are compiler codegen for the same single-filter path, not extra convolutions.
- **Moving:** D does about B's work in instructions (0.95x B; 1.24x baseline) and its median CPU is
  0.82x B and 0.96x baseline, within the noise. D's warm run plus fades keeps both filters active
  through the same fast circling that dominates B's cost.
- **Mixed:** D's work is 0.83x B and its median CPU 0.72x B (0.97x baseline).

**Prototype verdict:** D looked worth landing from audio and CPU alone, but the branch's own
mixed-sound check rejected it: applied to `native/host/hrtf_panner.cpp`, 16 of 1083 20 ms blocks
were more than 1 dB from Chrome, the worst by 4.008 dB at 1.56 s left (B passes at 0.560 dB),
because D's 4-block warm run defers the fade by 512 samples relative to Chrome. D cannot land as
is; see Variant E below for a non-deferring version that keeps B's output bit for bit.
**Audio/CPU summary:** D keeps B's audio cleanup and improves it
(0.6-1.2 dB lower circling bands; 375 Hz line 6-8x lower; still segment bit-identical to B; no
warm-up burst at movement onset; circling bands match or beat B), while removing most of B's
still-sound cost: about 0.66x B in still CPU on this computer and about baseline time, and it matches
B's moving work (0.95x instructions, 0.82x CPU). Two caveats for landing: the still path does
retire about 24% more instructions than baseline from codegen, so check the generated code (and
phone cost, since B doubled the still cost on the Galaxy Tab A9+ from 0.1250 to 0.2426 ms mean CPU)
before shipping; D itself was not measured on the phone here. State added is three per-sound
counters plus one bool. No tracked files were changed.

Variant D artifacts: `variant/hrtf_panner_D.cpp`, `variant/sound-{base,B,D}.dylib`;
`out/circle-var-{base,B,D}-hrtf.wav`, `out/circle-stillmove-{base,B,D}-hrtf.wav`;
`analysis-D.log`, `render-var-*.log`, `render-stillmove-*.log`, `compare-stillmove.ts/.log`,
`analyze-stillmove.ts/.log`, `ear-cpu.ts`, `ear-cpu.log`, `ear-cpu-r1.log`.

## Variant E: replay the resting filter's history on wake

Variant E (`variant/hrtf_panner_E.cpp`, `variant/sound-E.dylib`) keeps D's rest but removes the
deferred fade that failed parity. It stops the idle convolver after four settled blocks
(`kFilterBlocks = kFftSize / kAudioBlock = 4`) and keeps only the active filter running. A heading
change while resting does not wait: the idle convolver is rebuilt, then the 2048-sample fade starts
on the same block as B (and Chrome).

**Replay state and phase.** Per ear, E keeps a ring of the last five blocks of the delayed input
`held` (`kHistoryBlocks = 2 * (kFftHalf / kAudioBlock) + 1 = 5`, 640 samples; ring copy adds about
0.8 Minstr/s). On wake, the idle convolver is reset (`in_`, `out_`, `tail_`, `at_` zeroed) and the
stored blocks are fed through it with the **idle side's existing heading spectrum** (the spectrum B
had been running it with through the settled stretch) and the output discarded; then the new
heading is stored and the current block runs both filters exactly as B. The replay count is four
blocks when the active convolver's `at_` is 0 (even block) and five blocks when it is 128 (odd
block), so the restored convolver has the same `at_` as the active one. Two blocks, as first
suggested, is not enough: the convolver's state at wake includes the previous transform's tail
(the two blocks before the last two), and a zero-phase replay needs four blocks to match; five
covers the odd-phase alignment too. A direct simulation of the convolver gave state error 0.0 and
sample output error 0.0 for 4 blocks at even phase and 5 blocks at odd phase; 2 blocks had output
error about 3.1 (arbitrary input scale). Memory is 2 ears x 5 x 128 floats = 1,280 floats (5 KB) per
panner, 80 KB for 16 ear voices.

**1. Mixed-sound check against Chrome** (`mixed-sound-E.ts`, same `nativeRender` and
`compareLevels` as `tests/native/sound.ts`):

| Dylib | Panning | Blocks over 1 dB | Worst | Mean |
|---|---|---:|---:|---:|
| B | hrtf | 0 of 1083 | 0.560 dB at 4.42 s right | 0.0149 dB |
| **E** | **hrtf** | **0 of 1083** | **0.560 dB at 4.42 s right** | **0.0149 dB** |
| B / E | plain | 0 of 1068 | 0.018 dB at 8.92 s left | 0.0003 dB |

Static panner faults are 0 for both B and E. E's levels match B's to every printed digit and pass
the 1 dB rule; D's 16 of 1083 over the limit and 4.008 dB worst are gone.

**2. Circling scene noise:** E's rendered waveform is bit-identical to B's (0 differing float
values over 2,304,000 samples; max diff 0). Its measured values equal B exactly: bands
`-67.9 / -64.8 / -63.1` dB, 375 Hz L/R `0.0292 / 0.0274`, ticks `61.7/s` (`analysis-E.log`).

**3. Still 10 s then circle:** E is bit-identical to B over all 24 s (0 differing float values,
max diff 0); the still segment and movement transition both have zero difference (`render-
stillmove-E.log`). To exercise both convolver phases, `phase-check.ts` moves a sound every 128-
sample block after a still stretch ending at wake blocks 100, 101, 102 and 103 (even and odd):
all four runs are bit-identical to B (0 differing values of 102,400 samples, max diff 0).

**4. CPU on this computer, 16 ear voices** (same `ear-cpu.ts` scenes; ten interleaved rounds over two
invocations, variant order alternating; machine load 17-40, so ms varied about 2x, while retired
instructions are stable):

| Scene | Variant | CPU ms per audio s, median [range] | Minstr/s | Instructions vs baseline |
|---|---|---:|---:|---:|
| Still | Baseline | 22.14 [12.21-31.77] | 185.9 | 1.00 |
| | B | 38.28 [20.09-44.45] | 329.2 | 1.77 |
| | E | **29.15** [14.87-35.55] | 232.9 | 1.25 |
| Moving | Baseline | 27.79 [14.95-38.82] | 254.4 | 1.00 |
| | B | 33.42 [19.48-47.18] | 331.1 | 1.30 |
| | E | **37.19** [18.21-46.37] | 332.9 | 1.31 |
| Mixed (8 of 16 move) | Baseline | 26.38 [14.18-35.39] | 219.8 | 1.00 |
| | B | 33.05 [17.33-47.44] | 329.9 | 1.50 |
| | E | **33.42** [18.17-42.34] | 283.4 | 1.29 |

- **Still:** E is 0.76x B in median CPU, 0.71x B in instructions, 0.80x B in cycles; it is not equal
  to baseline (1.32x ms, 1.25x instructions, 1.19x cycles), because its single-filter path has the
  same compiler codegen overhead D showed (more retired instructions for the same single-filter
  path), plus the ring copy (about 0.8 Minstr/s, negligible).
- **Moving:** E is about B (1.01x B instructions, 1.04x B cycles, 1.11x median ms within noise): the
  warm/rest state never settles while the circling keeps changing headings, so both filters run as
  in B.
- **Mixed:** E is 0.86x B instructions, 0.92x B cycles and 1.01x B median ms; between baseline and B
  as expected when half the voices rest.

**Landing verdict:** E is landable in place of B and D. It keeps B's output bit for bit in the
circling, still-then-moving, odd/even wake-phase and mixed-sound checks (worst 0.560 dB, identical
to B), while a resting sound runs a single filter per ear and costs 0.71x B in instructions, 0.80x
B in cycles and 0.76x B in measured CPU on this computer. Caveats: the history ring is five blocks per
ear, not two (see phase/tail above); the still path still retires about 1.25x baseline
instructions/1.19x cycles from codegen (compared with B's 1.77x/1.49x), so check phone cost before
shipping; this prototype was not put on the phone. No tracked files were changed.

Variant E artifacts: `variant/hrtf_panner_E.cpp`, `variant/sound-E.dylib`;
`out/circle-var-E-hrtf.wav`, `out/circle-stillmove-E-hrtf.wav`; `analysis-E.log`,
`render-var-E.log`, `render-stillmove-E.log`, `mixed-sound-E.ts`, `mixed-E.log`, `check-E.sh`,
`phase-check.ts`, `phase-check.log`, `ear-cpu-E.log`, `ear-cpu-E2.log`.
