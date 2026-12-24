# D-521: A native app smooths the ear filters for a sound that moves

Status: decided and built for Android. The owner chose it after the first headphone listen, and the
second listen on the fixed build heard no crackle on the moving engine or birds (verdict: pass with
notes).

Summary: The first person's listen of the native sound failed on a subtle crackle in a moving sound with the ear filters on. Chrome's own HRTF panner has the same crackle, with the per-block delay update and the idle filter that the port copied. The owner chose to depart from Chrome: the native panner moves the ear's wait across each block instead of stepping it at the block's edge, and runs the idle filter only while it is needed, rebuilding it from the kept recent input when the sound moves again. The between-tone noise of a circling engine falls from -49.5 to -67.9 dB of the total in 900-2000 Hz, at or below plain panning (-65.4 dB), and the block-rate line of its high-band envelope falls from 0.190 to 0.029.

## Question

Does a native app keep Chrome's ear-filter behaviour on a moving sound, which crackles, or smooth it and so differ from Chrome?

## Rule

A sound that moves must carry no more noise between its tones than the same kind of sound held still with the ear filters, or than with plain panning: each band within 1 dB of a slowly moving reference and at or below plain panning. The extra mixer time must stay a small share of the audio time, and the still-sound panner and ear-filter checks against Chrome must stay as they are.

## Data

The scene is one positional loop of the sound check's engine file (90, 450, 2300 and 7100 Hz), level 1, near 2 m, far 40 m, circling a listener at [0, 1.6, 0] once in 12 s at 6 m, 24 s long at 48 kHz. It was rendered by the native mixer and by Chrome 156.0.8078.80 in an offline audio context with the sound add-on's page half, on this computer. The bands are Hann-windowed 8192-point spectra relative to the total; the 375 Hz line and the ticks a second come from the 1 ms envelope of the sound above 8 kHz. The report is `bench/native-h2/sound/results/ear-crackle-moving-sounds.md`, with its logs beside it.

| Measure | Port at 7c693d2db, same as Chrome | With this record | Plain panning | Still source, ear filters |
| --- | ---: | ---: | ---: | ---: |
| Between tones, 900-2000 Hz, dB of total | -49.5 | -67.9 | -65.4 | -67.8 |
| Between tones, 3000-6500 Hz | -53.5 | -64.8 | -62.4 | -68.3 |
| Between tones, 8000 Hz and up | -57.6 | -63.1 | -57.2 | -65.0 |
| 375 Hz line of the high-band envelope, left / right | 0.190 / 0.188 | 0.029 / 0.027 | 0.007 / 0.007 | 0.0001 / 0.0001 |
| High-band ticks a second | 126.5 | 61.7 | 56.5 | 0.6 |
| Error in the three bands against a 10x slower render, dB | +19.1 / +12.4 / +6.5 | +0.7 / +1.1 / +1.0 | | |
| Mixer processor time, ms per rendered second | 2.93-3.00 | 3.05-3.60 | | |

- The native render at 7c693d2db and Chrome's render of the same scene agree to 78.4 dB signal-to-residual in the ear filters (max difference 1.67e-4) and 143.6 dB with plain panning: the noise is Chrome's.
- The owner's phone recording (Galaxy S24+, Android 17, scrcpy capture, ear - plain) shows +16.5 dB in 900-2000 Hz, +9.9 dB in 3000-6500 Hz and +0.3 dB above 8 kHz, a 375 Hz line of 0.170 / 0.171 and 128.7 ticks a second: the recorded phone matches the baseline within 0.3-1.0 dB. The owner heard "subtle crackling constantly" with the ear filters and said it went away with plain panning; still knocks and blasts did not crackle.
- Blink's `HRTFPanner` sets the ear delay once per 128-frame render quantum (`hrtf_panner.cc` 246-287) and `Delay::ProcessKRate` holds one read position for the whole call (`delay.cc`); when no crossfade runs, only the selected convolver runs (`hrtf_panner.cc` 289-321). The port did all three as Chrome does.
- Testing the causes one at a time: feeding both filters alone gives -60.1 / -58.1 / -60.7 dB and 145 ticks a second; priming the idle filter by a copy at the fade start gives -51.5 / -54.7 dB; the per-block wait alone gives -49.8 / -54.8 / -58.3 dB. Both together, this record, gives the column above. Keeping the old heading's own wait during a fade adds only 0.2-0.3 dB and 0.0277 against 0.0292 and is not used.
- The unit and mixer checks of `bun run test:native-sound` pass with the change: the 598 still places and the 70 ear-filter directions reach each ear as in Chrome unchanged; the mixed sound with the ear filters agrees with Chrome in every 20 ms block within 0.560 dB (mean 0.015 dB, 1,083 blocks), against 0.49 dB before.

## Look

The owner listened on headphones through a Galaxy S24+ with Android 17: the ear filters crackled on the circling engine and very faintly on the circling birds, and did not crackle on still knocks or blasts. With plain panning there was no crackle. The smoothed render's between-tone bands match a still sound and plain panning; the baseline's are 16 dB above them in 900-2000 Hz. The owner heard the smoothed build on the same phone and earbuds: no crackle on the moving engine or the birds, and the plain-panning "vibrate" the owner had noticed was attributed by the owner to their own hearing. In the owner's phone recording the between-tone noise in 900-2000 Hz fell from -49 to -68 dB of the total (plain panning -65 dB, and 3000-6500 Hz from -53 to -65 dB against -62.5 dB), and the 375 Hz block-rate repeat was no longer among the strongest. The verdict is pass with notes, with the notes that the engine's front and back were not asked again, that the app now differs from Chrome for moving sounds on purpose, and that the cost of the fix on a phone was still to be measured when the verdict was given (measured afterwards; see Consequences).

## Decision

The native ear-filter panner smooths a moving sound. For each block, the wait of an ear's delay line moves from the previous block's wait to this block's across the 128 samples. Both filters of an ear run while a sound moves or fades. When a sound's heading has not changed for four blocks, one filter length, the idle filter stops and only the one in use runs. When the heading changes, the idle filter is first rebuilt to the state it would hold had it run through the resting blocks: its state is cleared, and the ear's last four or five blocks of delayed input (five kept in a ring, 5 KB per panner) are run through it again with the filter that it held, enough blocks to end at the other filter's place in the transform. The fade then starts on that same block, as it does when both filters always run, so the samples are the same.

Rejected:

- **Keep Chrome's behaviour.** It keeps the crackle the owner heard: the measured noise of the moving sound is 16 dB over plain panning in 900-2000 Hz, against the rule.
- **The per-block wait alone.** It halves the block-rate line and cuts the ticks, but leaves the bands at -49.8 dB, not near plain.
- **Priming the idle filter by a copy at the fade start.** It leaves the bands at -51.5 dB; a filter's state needs its recent input run through it.
- **Running both filters every block.** This first form was built and listened to: it passes the checks (the mixed sound stays within 0.560 dB of Chrome in every 20 ms block). On a Galaxy Tab A9+ with 16 ear-filtered sounds it raised still-sound panning cost 1.85 to 1.94 times (median wall 0.1250 to 0.2426 ms, mean CPU 0.1940 to 0.3592 ms). Resting the idle filter gives the same samples and keeps the still saving.
- **Deferring the fade until a short warm run of the idle filter ends.** This scratch form, not built, gave a little less noise on the circling scene (-68.9 against -67.9 dB in 900-2000 Hz) and about baseline cost for still sounds, but the 512-sample delay of the fade moved the output away from Chrome: 16 of 1,083 blocks of the mixed sound were over 1 dB from Chrome, the worst by 4.008 dB.
- **Keeping the old heading's own wait during a fade.** It adds 0.2-0.3 dB over the chosen change and costs extra state.

## Consequences

- On a moving sound the ear filters no longer give Chrome's output. A still sound and plain panning are unchanged, and the checks against Chrome still pass. The Android replay log `bench/native-h2/sound/results/sound-android-emulator-3cfaa516.log` was recorded before this change.
- The chosen version gives the same samples as the always-running form on the circling, still-then-moving and wake-phase renders (0 differing samples), and the same 20 ms block levels in the mixed-sound check, so the second listen's result holds. With 16 ear voices on this computer it retired 232.9 million instructions a second for still sounds against 329.2 for the always-running form and 185.9 for the plain Chrome-matching panner (1.25 against 1.77 and 1.00 times baseline), 332.9 against 331.1 moving, and 283.4 against 329.9 mixed (8 of 16 moving). Measured host CPU times were noisy on the loaded computer: median 29.15 against 38.28 ms per audio second still, 37.19 against 33.42 moving, 33.42 against 33.05 mixed.
- The phone cost of the always-running form on a Galaxy Tab A9+ with Android 15 (SM-X210, TestMu cloud, the D-499 High probe with five 30 s parts and 32 panned sounds, 16 holding the ear voices), per 128-frame block, before and after 6d5e41687: 16 ear voices still, median wall 0.1250 and 0.2426 ms, mean CPU 0.1940 and 0.3592 ms, p99 wall 0.4472 and 0.7957 ms; moving, median wall 0.2686 and 0.2291 ms, mean CPU 0.2181 and 0.3696 ms, p99 wall 0.6133 and 0.8273 ms; whole-mixer wall p99 0.8761 and 1.0922 ms moving, under the 1.333 ms limit; control matched (median wall 0.0498 and 0.0499 ms). Record: `bench/native-h2/sound/results/ear-cost-galaxytab-a9plus.md`, with the two JSON results beside it. The chosen version's phone cost was then measured in the same way (same tablet, probe and parts; APK 5f895117..., session 035e31b0...): 16 ear voices still, median wall 0.1865 ms, mean CPU 0.2450 ms, p99 wall 0.5277 ms, whole-mixer p99 0.8041 ms; moving, median wall 0.2175 ms, mean CPU 0.2767 ms, p99 wall 0.7494 ms, whole-mixer p99 1.0358 ms; control matched (median wall 0.0499 ms, mean CPU 0.0465 ms). So the resting filter keeps 23 to 34% of the always-running form's still overhead off, leaving still at 1.18 to 1.49 times the plain panner and moving at about the always-running form, all under the 1.333 ms whole-mixer limit. The remaining gap to the plain panner is the single-filter path's instruction count and the five-block history copy.
- Each panner keeps five blocks of delayed input per ear for the rebuild, 5 KB, or 80 KB for 16 ear voices.
- [native-port.md](../native-port.md) and the sound API guide state the smoothing and the new figures of the mixed-sound check.
- [D-499](D-499-chromes-ear-model-in-native-apps.md) records the owner's listen and points here for the moving sound.
