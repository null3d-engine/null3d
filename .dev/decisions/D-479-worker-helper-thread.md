# D-479: Keep the helper thread for the web build's workers

Status: decided for A1 and accepted by jsc-reviewer. Accepted: helper-thread placement and the
TypeScript recording bottleneck finding. Built: the native host's helper-thread worker, the
test-only inline mode with frame delivery, the load probe and the steady probe. Pending: a phone
run of the load and steady frame tests. The helper thread remains the default, and the inline
switch stays off unless a test sets it.

Summary: On the host-GPU emulator, inline Creek loading had 113 frame stalls of at least 50 ms
against 41 with the helper thread, took 65.9 s to settle against 43.8 s, and had a longest callback
interval of 3.21 s against 2.73 s. In both modes the load's slow frames spent almost all their
busy time in the replay phase. The steady profile, recorded for the helper mode only
(`inlineWorkers: false`), shows this is TypeScript draw-list recording through the native WebGPU
bridge, not queue submit or emulator guest CPU. Keep the helper thread for the web build's
workers.

## Question

How should the native host run the web build's worker work, such as the glTF worker that loads
Creek's garden and plants: on a helper thread or inline on the sketch thread?

## Rule

Keep the helper thread as the default. An inline fallback is acceptable only if it does not add
stalls and does not lengthen Creek's load, under the same emulator conditions. The decision uses
both the callback interval probe and the engine's own frame measure during the load, because the
host-GPU emulator's draw-list replay takes much of each slow frame. The load's figures are in the
[Creek note](../../bench/native-h2/notes/h2-creek-frame.md).

## Data

| Measure | Helper thread (default) | Inline fallback | Device and method |
| --- | ---: | ---: | --- |
| Startup to first callback | 11.168 ms | 22.805 ms | 960 x 540, density 160, Low, single build |
| Longest frame callback interval | 2727.916 ms at 10,346 ms | 3214.384 ms at 38,104 ms | Same probe, intervals only |
| Mean / p50 / p95 / p99 callback interval | 297.849 / 16.699 / 1512.585 / 2111.509 ms | 246.854 / 11.908 / 914.891 / 1342.721 ms | Same probe |
| Stalls >= 50 / 100 / 250 ms | 41 / 41 / 35 | 113 / 112 / 101 | Same probe |
| Frame intervals and load duration | 143 intervals, 43.776 s | 263 intervals, 65.906 s | Same probe |
| First frame | 4339.072 ms | 5631.356 ms | Same probe |
| Ready | 43,774.634 ms | 65,905.704 ms | Same probe |
| Engine slow frames in load (> 50 ms) | 22 | 64 | `engine.measure(100, { slowMs: 50 })` |
| Longest engine presented frame interval in load | 4032.860 ms | 2733.427 ms | Same measure |
| Longest main-thread CPU busy frame in load | 1967.005 ms | 1088.483 ms | Same measure |
| Main-thread CPU busy time median / p95 / max over 100 s | 1097.215 / 1518.205 / 1967.005 ms | 548.021 / 1086.115 / 1423.288 ms | Same measure |
| GPU time median / max over 100 s | 15.204 / 18.285 ms | 10.093 / 17.760 ms | Same measure |

The slow frames' main-thread busy time in both modes was mostly replay: the highest busy frames
had 1965.992 ms of replay of 1967.005 ms busy in helper and 1087.358 ms of replay of 1088.483 ms
busy in inline. That cost made every presented frame slow, but the callback probe measured only
intervals between callbacks, separate from startup. The helper thread had the shorter longest
interval, fewer stalls and shorter load; inline added 72 stalls at or above 50 ms and 22.1 s to
the load.

The engine's replay phase includes encoder finish and queue submit as well as command recording.
The steady profile (helper mode, `inlineWorkers: false`) separates them and shows TypeScript
command recording through the native WebGPU bridge accounts for almost all replay time, not queue
submit, surface present or Android guest CPU. In measurements requested at 10 s at source commit
`4b6f1c413b660f3a76e5f0549c61bb4b66ebe5a8`, the emulator ran 8 frames in a measured 11.087 s
(0.642 fps) with replay median 1621.014 ms, JS recording median 1618.554 ms, queue-submit call
median 1.802 ms, encoder finish median 0.014 ms, native queue submit 1.670 ms per call and surface
present 0.356 ms per call.

The macOS headless native host on Dawn Metal at the same commit, also in helper mode
(`inlineWorkers: false`), was slower: 3 frames in a measured 11.443 s (0.265 fps), replay median
3630.954 ms, JS recording median 3547.843 ms, queue-submit call median 1.666 ms, encoder finish
median 0.017 ms, and no surface present on its offscreen canvas. Chrome on this computer measured
59.004 fps with CPU median 0.680 ms and interval median 16.665 ms in a 10.002 s window at the same
preset, size and indirect path. Recording sample counts are not one per presented frame: 9 samples
for 8 emulator frames and 4 for 3 macOS frames. They include extra encoders beyond the presented
frames, consistent with the GPU timer resolve encoder that `engine.measure` adds.
`onSubmittedWorkDone` is promise latency including main-thread busy time, not only queue wait.

All three runs use core SHA-256
`0ebc8cd5c8cd4f9f8a85863146133aa17a3fa42c2562b4a250d6237bb3b66e3a`; the native pages load the Rust
core library built from the same core sources. The emulator reports phone device hints, so it
keeps texture copies under D-164 (`keepTextureCopies: true`); the macOS host and Chrome on the
whole adapter report desktop hints and free them. The macOS host, with copies freed like Chrome,
still spent 3547.843 ms recording, so that difference does not explain the replay cost. The
TypeScript replay over the native bridge is therefore the bottleneck, which native Rust replay
addresses under D-02; emulator numbers are not phone speeds.

How the data was produced: the arm64 live app at source commit
`ed3093847a9235a25714ce2f4fd5b300a2f2be33` (APK SHA-256
`dd6db58193556cf9a0f763c5cff2747824b5a02f8fa1ddcfc88429a221c016b8`) ran on the `h2-jsc-16k`
16 KiB Android 16 emulator with `-gpu host -memory 6144 -no-window -no-audio -no-boot-anim
-no-snapshot -read-only -port 5582`, `wm size 960x540` and `wm density 160`. The helper run used
`adb -s emulator-5582 shell am start -W -n dev.null3d.nativehost.live/.CreekActivity --ez load_probe
true`; the inline run added `--ez inline_workers true`. The probe measured animation frame callback
intervals from before `createEngine` until `engine.settled` and the 500 ms settle wait; the startup
to the first callback is logged separately. The engine measure started after `createEngine`
resolved and ran for 100 s with `slowMs: 50`; the load slow frames are those that ended before the
settle time. The logs and parsed figures are `live-load-helper-log.txt`,
`live-load-inline-log.txt` and `live-load-frames.json` in `bench/native-h2/creek-frame/results/`. The
inline worker registers with the frame hub, so its `requestFrame` callbacks are delivered and the
timed frames exercise that path. The steady profile used source commit
`4b6f1c413b660f3a76e5f0549c61bb4b66ebe5a8` and APK SHA-256
`a2b38e033a2da2d87fff5b783e0909ecf3a2f08e7a960d29ae2ee29d44705f2d`; its logs are
`live-steady-native-log.txt`, `live-steady-mac-log.txt` and `live-steady-frames.json`, with the
Chrome record `chrome-steady.json`. The steady results record the shared core SHA-256, the macOS
host binary SHA-256 and why the emulator keeps texture copies. No phone has run these tests.

## Look

Both modes draw the same Creek scene with the same picture. There is no look difference.

## Decision

Keep the helper thread as the way the native host runs the web build's workers. Inline fallback is
rejected because it does not meet the rule: it had more stalls, a longer longest callback interval
and a 22.1 s longer load. The inline mode stays test-only, behind a native global and the live
app's `inline_workers` extra.

## Consequences

The native host keeps its helper-thread worker and default behavior. `native/host/worker.cpp` and
`native/host/event_loop.cpp` hold the test-only inline path with frame delivery, and the live app
keeps the `load_probe`, `inline_workers` and `steady_probe` extras for the measurements, and the
native host has test-only replay-profile hooks and a `--live` headless macOS runner. No automated
test covers the profile hooks or the `--live` path; the recorded steady logs are their evidence.
The Creek note records the test statements, results and evidence. Shipped defaults, the web build
and its sizes do not change. A phone run of the same tests remains open.

## Amendment: native Rust replay

Native hosts now replay draw lists in Rust through the session in `crates/null3d-replay`, chosen by
the native WebGPU adapter under the D-02 amendment. The TypeScript replay path stays available as a
parity and rollback switch. On the same host-GPU emulator and macOS headless host, under the same
Low preset at 960 x 540 with indirect draws, the native replay removes the TypeScript replay cost
that the steady profile above found:

| Run | Frames in window | Presented fps | CPU median | Replay phase median |
| --- | ---: | ---: | ---: | ---: |
| Emulator, TypeScript baseline (`live-steady-frames.json`) | 8 in 11.087 s | 0.642 | 1622.496 ms | 1621.014 ms |
| Emulator, TypeScript replay on the final build | 6 in 10.909 s | 0.575 | 1986.585 ms | 1984.756 ms |
| Emulator, native Rust replay on the final build | 591 in 10.001 s | 59.102 | 2.547 ms | 2.002 ms |
| macOS host, TypeScript baseline (`live-steady-frames.json`) | 3 in 11.443 s | 0.265 | 3634.494 ms | 3630.954 ms |
| macOS host, native Rust replay on the final build | 226 in 10.001 s | 22.458 | 2.074 ms | 1.392 ms |

The final measurements used source commit `d76c7a736d1aeb3af1065a84d146e2ed37691740`, APK
SHA-256 `92e27f487968b6b5d044f692d80702ab81092fada6f1ca24bc83a36453033d9b` and macOS host binary
SHA-256 `53bcff99c038cbf74bcee0b3a32a23dd4d553bd4de3dba7ff4a9a22c52c6e2d0`. The host ran under
varying machine load, so frame rates differ between runs more than CPU medians do. Steady draw-call
and triangle medians differ by under one percent between the native and TypeScript runs because the
windows sample different animation frames: 774 draws and 504,736 triangles for native against 778
draws and 506,297 triangles for TypeScript on the emulator.

For picture parity on the emulator at hold 1 s, frame 61, the native Rust replay picture is
byte-identical to the TypeScript replay picture and to the accepted emulator picture
`live-emulator-low.png`: PNG SHA-256
`99170865bc7e45111e5d3a0172dc7125e31a597b6e604a5f63ca6e3aeffe289d` and RGBA SHA-256
`5f5c4819047717658c8881be863caddc23ad78a7849104dc496b36df8151e64c`. Both pass the judge against
`reference-chrome-live.png` with 0.001% of pixels past the threshold, mean 0.441, max 62 and no tile
past its limits; native against TypeScript differs in 0.000% of pixels. The capture and steady logs
hold no application or validation errors. The pictures, comparison output, structured results and
logs are in `bench/native-h2/creek-frame/results/live-native-replay.json`,
`live-native-replay-compare.txt`, `live-native-replay-low.png`, `live-native-replay-steady-log.txt`,
`live-ts-replay-steady-log.txt` and `live-native-replay-mac-steady-log.txt`.

With the native GPU timer wired, a follow-up at commit
`d0fee72d8902171711d711fe9f45c5834e3c5ed2` (APK SHA-256
`b05233f67bdefc3fb8ee14bab90d2aa3321489f598d5812373c11a9b7557f8fb`, macOS host SHA-256
`e055a01c81d9a9179d87a1c88944be00e39018dd97ec02d53bb9a5fd7cb250e1`) recorded the GPU times from
the session's timestamp queries. The emulator steady run measured 591 frames in 10.004 s (59.100
fps), GPU median 6.423 ms over 54 samples, CPU median 2.722 ms and replay median 2.074 ms. The
macOS headless host measured 515 frames in 10.001 s (51.502 fps), GPU median 5.112 ms over 47
samples, CPU median 1.261 ms and replay median 0.857 ms. The capture at the same commit passed the
judge against the Chrome reference with 0.001% of pixels past the threshold, mean 0.441, max 62 and
no tile past its limits. Its PNG hash `d00daf1f…` differs from the earlier accepted `99170865…`
because 100 pixels differ slightly (max 11 levels, mean 0.000156 of 255; RGBA hash
`3c587d2d…`), not because of capture metadata. The picture and diff are
`live-native-replay-timer-low.png`, `live-native-replay-timer-vs-reference-diff.png` and
`live-native-replay-timer-vs-accepted-diff.png`. The steady logs and structured results are
`bench/native-h2/creek-frame/results/live-native-replay-timer.json`,
`live-native-replay-timer-emulator-steady-log.txt`, `live-native-replay-timer-mac-steady-log.txt`
and `live-native-replay-timer-capture-log.txt`.


A fixed-frame parity rerun at the same hold 1 s and frame 61 checked native replay against the
TypeScript replay on the host-GPU emulator. One native capture matched the TypeScript capture byte
for byte (PNG `99170865…`, RGBA `5f5c4819…`). Another native capture differed on 2,708 pixels
(0.522%, mean 0.0048 of 255, max 20) while passing the judge with 0.000% past the threshold and no
failing tiles. Both logs record frame 61 at time 1, so the difference is not a capture time or
frame change: it is the recorded normal replay variance below the calls, where the GPU culling
order picks between equal-depth surfaces. The comparison and logs are
`live-native-replay-timer-fixed-frame-compare.txt` and
`live-native-replay-timer-fixed-frame-{native,ts,native-variant}-log.txt`.
