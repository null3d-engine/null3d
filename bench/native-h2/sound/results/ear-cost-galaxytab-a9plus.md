# Ear-cost on a phone: still and moving 16 ear voices, before and after 6d5e41687

Recorded on 2026-12-25. The two result JSON files quoted in the evidence list sit beside this report
as `ear-cost-galaxytab-a9plus-before.json` and `ear-cost-galaxytab-a9plus-after.json`; the raw logs,
the APKs and the probe scripts stayed under `target/ws1/ear-cost/` on this computer.

Device: Samsung Galaxy Tab A9+ (TestMu model SM-X210, Android 15, SDK 35), region ap, one TestMu
session per run. The remote asked for the Tab A9+ if available; it was available and both runs
used it.

| Run | Commit | APK sha256 | TestMu session | Open - close (local) |
|---|---|---|---|---|
| before | 7c693d2db | `f477c9488476697ba5fd84bdf131bad2562f957627a7401b3b83e5da006e6d62` | 9021ddfe-1234-48a2-ac06-42e588da3b8a | 04:36:07 - 04:39:09 |
| after | 6d5e41687 | `39d938435b09711882158bab66f95a17140ebb2053da5151f41497e38f510878` | 681e1a9e-9d66-4f6a-bbe0-944fb841e9ec | 04:41:58 - 04:44:59 |

Probe: the D-499 High-preset probe (`target/ws15/probe.patch`) applied to scratch copies of each
commit, with its plan changed to five parts of 30 s counted after a 4 s settling window:
1 control plain panning (0 ear voices) moving;
2 16 ear voices, still;
3 16 ear voices, moving;
4 16 ear voices, still;
5 16 ear voices, moving.
32 panned looped sounds in every part; the first 16 are the loud ones and hold the 16 ear voices
their level constant. Positioning of the sounds follows the actual C++ timing part exposed as
`timingPart` in the audio stats, so still parts are still throughout their counted blocks and moving
parts move throughout (verified from per-second records: motionPart follows parts 1..5; still parts
show only `still`, moving parts only `moving`). High is chosen through the public quality API.
Both runs: 5 whole parts, 11,250 counted blocks each (except the control also 11,250), 32 panned
sounds, 0 ear voices in control and 16 in every model part, 0 lost calls, 0 gaps/underruns, High
preset throughout; 2-4 drawn frames per second on the Tab A9+ (400 spheres and shadows), the same
in both runs. Battery/temperature were not readable through the adb bridge.

## Per-part measurements (ms per 128-frame block, 2.667 ms block)

| Run | Part | Ears | Motion | Blocks | Panning wall mean / median / p99 | Panning CPU mean / median / p99 | Whole-mixer wall p99 |
|---|---:|---:|---|---:|---|---|---:|
| before | 1 | 0 | moving (control) | 11250 | 0.0499 / 0.0498 / 0.1019 | 0.0464 / 0.0478 / 0.0750 | 0.4358 |
| before | 2 | 16 | still | 11250 | 0.2032 / 0.1270 / 0.4348 | 0.1927 / 0.1122 / 0.3745 | 0.7298 |
| before | 3 | 16 | moving | 11250 | 0.2308 / 0.2614 / 0.6095 | 0.2172 / 0.2531 / 0.5793 | 0.8631 |
| before | 4 | 16 | still | 11250 | 0.2078 / 0.1231 / 0.4596 | 0.1953 / 0.1094 / 0.3792 | 0.7457 |
| before | 5 | 16 | moving | 11250 | 0.2335 / 0.2758 / 0.6171 | 0.2190 / 0.2620 / 0.5811 | 0.8891 |
| after | 1 | 0 | moving (control) | 11250 | 0.0530 / 0.0499 / 0.1280 | 0.0477 / 0.0479 / 0.0867 | 0.4453 |
| after | 2 | 16 | still | 11250 | 0.3698 / 0.2218 / 0.8057 | 0.3507 / 0.2091 / 0.7021 | 1.0896 |
| after | 3 | 16 | moving | 11250 | 0.3923 / 0.2295 / 0.8282 | 0.3691 / 0.2160 / 0.7072 | 1.0944 |
| after | 4 | 16 | still | 11250 | 0.3876 / 0.2634 / 0.7858 | 0.3677 / 0.2171 / 0.6991 | 1.0679 |
| after | 5 | 16 | moving | 11250 | 0.3995 / 0.2286 / 0.8264 | 0.3702 / 0.2142 / 0.7077 | 1.0899 |

## Averages of the two still parts and the two moving parts

| Metric | Before still | Before moving | After still | After moving |
|---|---:|---:|---:|---:|
| Panning wall median (ms) | 0.1250 | 0.2686 | 0.2426 | 0.2291 |
| Panning CPU mean (ms) | 0.1940 | 0.2181 | 0.3592 | 0.3696 |
| Panning wall p99 (ms) | 0.4472 | 0.6133 | 0.7957 | 0.8273 |
| Whole-mixer wall p99 (ms) | 0.7378 | 0.8761 | 1.0787 | 1.0922 |
| Control median wall / mean CPU (ms) | 0.0498 / 0.0464 | same | 0.0499 / 0.0477 | same |

## Answer

**Yes: under commit 6d5e41687, 16 still ear-filtered sounds cost clearly more than before.**

- Still median wall: 0.1250 -> 0.2426 ms (+0.1176 ms, 1.94x).
- Still mean CPU: 0.1940 -> 0.3592 ms (+0.1652 ms, 1.85x).
- Still panning p99 wall: 0.4472 -> 0.7957 ms (+0.3485 ms, 1.78x).
- Still whole-mixer p99 wall: 0.7378 -> 1.0787 ms (+0.3410 ms, 1.46x).

After the change, still ear sounds cost essentially the same as moving ear sounds: median wall
0.2426 vs 0.2291 ms, mean CPU 0.3592 vs 0.3696 ms, p99 wall 0.7957 vs 0.8273 ms. The previous
"still is cheaper" gap (median 0.125 vs 0.269 ms; mean CPU 0.194 vs 0.218 ms) is gone because
both filters now run for every ear every block whether the sound moves or not.

Moving sounds also cost more on mean CPU after the change: 0.2181 -> 0.3696 ms (+0.1515 ms,
1.69x); moving p99 wall 0.6133 -> 0.8273 ms. The moving median wall was lower after (0.2686 ->
0.2291 ms) while its mean rose, reflecting the changed distribution when both filters run every
block with the delay ramp.

The control part matches between the two runs (median wall 0.0498 vs 0.0499 ms; mean CPU 0.0464
vs 0.0477 ms), so the device load was comparable. For reference, after the change, 16 ear voices
sit above the old 0.267 ms D-499 panning mean-CPU/median-wall limit on this Tab A9+ in both still
and moving parts, while the whole-mixer p99 (1.07-1.09 ms) stays under 1.333 ms; before, the
moving parts were over 0.267 ms median wall (0.269 ms) but still mean CPU was below it (0.194
ms).

## Runs and evidence

- First before attempt (session 9b26ef54-0301-42f9-8a96-475ca0e20e1a, APK from the first build)
  was discarded before any after run: the sketch-driven motion schedule drifted against the C++
  timing parts on this tablet (startup ~1 s + frame time), so some counted blocks had the wrong
  motion label. The timing part is now read from audio stats; both APKs were rebuilt and both
  valid runs are the ones tabled above. No device fault occurred; no TestMu session was left open.
- Evidence: the two results are tracked beside this report as `ear-cost-galaxytab-a9plus-before.json`
  and `ear-cost-galaxytab-a9plus-after.json`, formatted copies of `results/before.json` with the
  raw-log path made repository-relative (sha256
  `f7fc07ae200441178746efe895483c7f38dd8200bb07612ff0bd17ea189413a2`) and `results/after.json`
  (sha256 `72c64bdcb8703b37cd4b3e5ae6960674ed82414de1a2231b5561cacd7f5732b2`). Raw logs:
  `results/before-raw.log` (`6b967b5beed9de4c24bd2cf95c9dbef34600f1851a32dc40642bca5893bbfa0d`),
  `results/after-raw.log` (`d193c980fbb6a3bee428ee756210f33558278e320a13e6d70870cd97a804fb30`),
  APKs `apks/before.apk` and `apks/after.apk`, discarded run `results/misaligned-before.*`.
- The two commits differ only in `native/host/hrtf_panner.cpp` (plus docs/notes); the after APK
  reused the unchanged native Rust/decoder/replay/Dawn libraries from the before scratch build and
  rebuilt the host C++ from each commit's source. The packaged `libnative_host.so` differs between
  the synced APKs, and both carry the `timingPart` probe stat.

## E after the rest (402e84bb8)

| Run | Commit | APK sha256 | TestMu session | Open - close (local) |
|---|---|---|---|---|
| E after the rest | 402e84bb8 | `5f89511743a05fa53c30493688b825f7d631f8ac87a0b89f712616bbca84d7e0` | 035e31b0-893d-4fa0-855e-4ab6312cff99 | 05:54:40 - 05:57:44 |

The E APK is a full arm64-v8a build of a scratch copy at commit 402e84bb8 (which holds Variant E in
`native/host/hrtf_panner.cpp`) with the same D-499 `target/ws15/probe.patch` and the same five-part
plan as the before and B runs: 1 control plain moving, 2 16 ear voices still, 3 16 ear voices
moving, 4 16 ear voices still, 5 16 ear voices moving, 32 panned sounds in every part. Device was
the same Galaxy Tab A9+ (SM-X210, Android 15, SDK 35, region ap). The run passed: 5 whole parts,
11,250 counted blocks each, 32 panned sounds, 0 ear voices in the control and 16 in every model
part, 0 lost calls, 0 gaps/underruns, High preset in every started second, and 0 motion
mismatches. Motion alignment from per-second records: timingPart 0 moving 26 s, 1 still 33 s, 2
moving 33 s, 3 still 33 s, 4 moving 33 s, plus 2 trailing seconds after the fifth part labelled
moving; drawn frames 1-4 per second (median 4). Battery/temperature were not readable through the
adb bridge.

### E per-part measurements (ms per 128-frame block, 2.667 ms block)

| Part | Ears | Motion | Blocks | Panning wall mean / median / p99 | Panning CPU mean / median / p99 | Whole-mixer wall p99 |
|---|---:|---:|---:|---|---|---:|
| 1 | 0 | moving (control) | 11250 | 0.0499 / 0.0499 / 0.0888 | 0.0465 / 0.0479 / 0.0755 | 0.3968 |
| 2 | 16 | still | 11250 | 0.2549 / 0.1784 / 0.5205 | 0.2411 / 0.1656 / 0.4386 | 0.8006 |
| 3 | 16 | moving | 11250 | 0.2904 / 0.2181 / 0.7465 | 0.2772 / 0.1869 / 0.7064 | 1.0318 |
| 4 | 16 | still | 11250 | 0.2631 / 0.1947 / 0.5349 | 0.2490 / 0.1746 / 0.4464 | 0.8077 |
| 5 | 16 | moving | 11250 | 0.2906 / 0.2170 / 0.7523 | 0.2762 / 0.1841 / 0.7036 | 1.0398 |

### Averages of the two still parts and the two moving parts

| Metric | Before still | Before moving | B still | B moving | E still | E moving |
|---|---:|---:|---:|---:|---:|---:|
| Panning wall mean (ms) | 0.2055 | 0.2322 | 0.3787 | 0.3959 | **0.2590** | **0.2905** |
| Panning wall median (ms) | 0.1250 | 0.2686 | 0.2426 | 0.2291 | **0.1865** | **0.2175** |
| Panning wall p99 (ms) | 0.4472 | 0.6133 | 0.7957 | 0.8273 | **0.5277** | **0.7494** |
| Panning mean CPU (ms) | 0.1940 | 0.2181 | 0.3592 | 0.3696 | **0.2450** | **0.2767** |
| Whole-mixer wall p99 (ms) | 0.7378 | 0.8761 | 1.0787 | 1.0922 | **0.8041** | **1.0358** |
| Control median wall / mean CPU (ms) | 0.0498 / 0.0464 | same | 0.0499 / 0.0477 | same | 0.0499 / 0.0465 | same |

### Answer

**E brings still cost most of the way back, but not all the way to the before run; moving stays
at or slightly below B.**

- **Still (E vs B):** median wall 0.2426 -> 0.1865 ms (0.77x B), mean wall 0.3787 -> 0.2590
  (0.68x), p99 wall 0.7957 -> 0.5277 (0.66x), mean CPU 0.3592 -> 0.2450 (0.68x), whole-mixer p99
  1.0787 -> 0.8041 (0.75x). E removes about a quarter to a third of B's still overhead.
- **Still (E vs before):** median wall is still 1.49x before (0.1865 vs 0.1250 ms), mean wall 1.26x,
  p99 wall 1.18x, mean CPU 1.26x, whole-mixer p99 1.09x. B was 1.84-1.94x before on those wall and
  CPU measures; E roughly halves that penalty but is not equal to before.
- **Moving (E vs B):** median wall 0.2291 -> 0.2175 ms (0.95x B), mean wall 0.3959 -> 0.2905
  (0.73x), p99 wall 0.8273 -> 0.7494 (0.91x), mean CPU 0.3696 -> 0.2767 (0.75x), whole-mixer p99
  1.0922 -> 1.0358 (0.95x). Moving is about B or slightly better (brief rests between heading
  changes), and still 1.18-1.27x before on mean wall/CPU and p99.
- **Control:** median wall / mean CPU 0.0499 / 0.0465 ms matches before (0.0498 / 0.0464) and B
  (0.0499 / 0.0477), so device load was comparable.
- **Limits:** E's still median wall (0.1865) and mean CPU (0.2450) are both under the old 0.267 ms
  D-499 reference; moving median wall (0.2175) is under it and moving mean CPU (0.2767) is just
  over; whole-mixer p99 is 0.80-1.04 ms, under the 1.333 ms block limit.

E therefore restores the still saving without changing B's output, while moving cost remains close
to B. The remaining gap to the before run is the codegen overhead seen in this computer's measurements plus
the five-block history copy, not the idle filter running.

### E evidence

- `results/e.json` (sha256 `1c79800a037848a892d1c113f5679721c3eb31c8a56d80266ba17bab9f8fb907`), tracked
  beside this report as `ear-cost-galaxytab-a9plus-e.json` (formatted, raw-log path made
  repository-relative),
  `results/e-raw.log` (sha256 `f5a8ad7fd2a9b466f555ba2af11cbd72524ce9e68893dabd349a4c9c6ff98300`),
  `run-e.log`, `apks/e.apk`, `build-e.log`, `e/` scratch tree; `results/summary-e.txt` has the
  `summarize.py` dump for all three runs.
- Packaged `libnative_host.so` sha256: before `678df395...`, B `7b8d2e2f...`, E `6a7a0daf...`; all
  three APKs carry the `TimingPart` probe stat and `NULL3D_TIMING` log marker.
