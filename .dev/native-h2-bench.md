# Native H2 benchmarks

`bench/native-h2/` measures the H2 route to a native null3D build: the Rust core is native, the
WebGPU calls are native, and the TypeScript scene API and draw-list replay stay in JavaScriptCore.
The folder answers two questions. What does the JavaScript cost on a phone without a JIT? Does the
route hold the frame rate of the web build? It also holds the spikes that connect the route to real
Metal and Vulkan.

These benchmarks are separate from the web benchmarks in `bench/`. They run the engine's own code
inside the benchmark apps, not a page in a browser, and they keep their own evidence.

## Layout

| Path | Contents |
| --- | --- |
| `replay/` | The engine's real `WebGPUBackend.replay` over a synthesized draw list against a mock GPU, and the two descriptor-binding shapes: `nativeObjects` reads JavaScript objects, `nativePacked` packs a `Uint32Array` |
| `scene/` | The real `SketchRunner.step` and `Scene` API with a JavaScript core stub, in three modes, and a Creek-shaped workload (67 objects, 41 batches, 5,990 instance rows) |
| `ios/` | The Swift app with in-process JavaScriptCore and the result writer; `scripts/build-ipa.sh` and `scripts/run-device.sh` build and run it |
| `android/` | The Android app with `jsc-android`; `scripts/fetch-jsc.sh` and `scripts/run-device.sh` build and run it |
| `runner/` | The upload and run scripts for the phones of TestMu AI, the device records and the result checks |
| `dawn-spike/` | Dawn on Metal for iOS: a triangle from a JavaScriptCore callback, then the steady frame recorded and submitted from a packed trace, with GPU timestamp queries |
| `dawn-android-spike/` | The same on Vulkan for Android, on the emulator and on a BrowserStack phone |
| `zero-copy-spike/` | The core memory bridge: native memory wrapped as an ArrayBuffer with no copy, with host, simulator and device evidence |
| `jsc-choice/` | The same benchmark and memory bridge on four builds of JavaScriptCore for Android, on emulators with 4 KB and 16 KB pages, and a check for Google Play's page size rule ([D-477](decisions/D-477-android-javascriptcore-build.md)) |
| `integrated-frame/` | One loop of scene update, replay, pack, bridge, native decode, record and submit, on the iOS simulator and an iPad |
| `creek-capture/` | A recorder for one real Creek frame in a browser, and the captured command lists |
| `creek-frame/` | A recorder for one whole Creek frame with its shaders and uploads, and a Dawn app that replays it on a Mac and on Android and compares the pictures |
| `fps/gpu/` | The real Creek page timed on phones and an iPad, with the raw runs sorted into passed, partial, suspect and excluded folders |
| `notes/` | The interface, evidence and review notes; `h2-fps-answer.md` is the frame-rate answer |

The bundles and the generated workload are build products and are not committed. Each note names
the bundle hash and the run that produced its figures.

## Running the benchmarks

The Node benchmarks build a replay bundle and a scene bundle:

```sh
bun bench/native-h2/tools/build-replay.ts
bun bench/native-h2/tools/build-scene.ts
bun bench/native-h2/replay/run-node-v2.ts
bun bench/native-h2/scene/run-node.ts
```

The iOS app is built and run by:

```sh
bash bench/native-h2/ios/scripts/build-ipa.sh
H2_DEVICE_UDID=<ipad-udid> bash bench/native-h2/ios/scripts/run-device.sh binding
```

The Android app is built by its Gradle wrapper and run by `android/scripts/run-device.sh`. The
runner uploads an app and runs the device matrix:

```sh
node bench/native-h2/runner/run.mjs --app <ipa-or-apk> --platform ios --dry-run
node bench/native-h2/runner/run.mjs --app <ipa-or-apk> --platform ios --only iphone17
```

The account comes from `~/.testmu-user` and `~/.testmu`, which only their owner may read. The scripts never
print or save it. TestMu AI gives one phone at a time, so the devices run one after the other.

## Result checks

Every result carries counters that must agree across Node, iOS and Android: 1,455 calls, 1,425
commands, 614 draws, zero skipped draws, and the same field and byte totals. The replay bundle
reproduces byte for byte from its source, and the scene bundle does too.

A frame rate counts when the display held its measured rate with no thermal warning, the engine's
triangle counter is nonzero, and the draws are near the captured Creek frame's count. A GPU split
counts only when, in addition, the GPU time agrees with the frame time. A row can therefore give a
valid frame rate with an unusable GPU timer, and the note says which figures it uses. A cloud row
counts with its device state unverified; a row that fails a check is excluded, and the reason is
kept.

The overlay's triangle readback returns zero on WebKit even when the scene drew, so the engine's
own counter is the triangle source there. Cloud devices can be throttled or shared; a run that
fails any check is kept, labelled and not counted. The raw runs under `fps/gpu/` are sorted into
`runs/`, `runs-partial/` and `runs-excluded/`.

## What the results hold

The web build is GPU-bound or frame-bound at every row that survives the checks: the GPU or frame
time is much larger than the busiest thread's CPU time. A native port submits the same GPU work, so
it holds the web frame rate; it does not raise it. The strongest High row is the Pixel 9 at 60 Hz:
119.34 ms of GPU time from four samples, 7.16 times the 60 fps budget. The iPhone 17's High row is
a Safari WebGPU span of 165.34 ms, not native Metal. At Low the iPad Pro 2018 measures 120.18 ms of
GPU time (7.14 frames a second, all checks pass), the Pixel 10 83.02 ms a frame (11.36 frames a
second, GPU timer unusable), and the iPhone 17 is borderline at 15.48 ms median and 17.27 ms p95.
The Galaxy S25's GPU times stand but its display timing is unreliable. No High timing exists on the
iPad or Pixel 10: both failed to build the grown High pipelines, so High is bounded by their own
Low rows.

The CPU side is a model built from measured pieces: the scene harness, the replay and binding
benchmarks scaled to the captured call counts, the native Dawn record and submit, and a native Rust
core benchmark. At Creek's counts the H2 CPU is 4.3 to 7.8 ms indirect on the iPhone 17, 10.2 to
13.3 ms on the S24+ with its JIT, and 13.1 to 14.1 ms on the iPad; the all-Rust path is 1.9 to 5.1
ms on the same devices. The GPU time is larger than either everywhere measured.

The native Dawn spikes add processor times and no more. Their GPU times, 2.820 ms on the iPad and
1.394 ms on the Galaxy S24, belong to a synthetic frame whose read-back picture is solid black or
empty. They show that the timer works, not what a drawn frame costs.

Reaching 60 fps at these presets is a rendering-cost question, not a port question: by frame time
the main rows are 4.98 to 10.98 times over the 16.67 ms budget, and the iPhone Low is borderline at
1.37 times by its median. Lower resolution, fewer passes, fewer triangles and level of detail are
the levers, with either port.

## Evidence and reviews

The notes carry the interfaces, the ABI, the device evidence, the reviews and the frame-rate
answer. `h2-fps-answer.md` states the frame-rate result and its limits. The adversarial reviews of
the CPU model and the GPU evidence record what each check found and what remains a bound or an
estimate.

The notes, the raw runs and the answer live together under `bench/native-h2/`; this branch carries
all of them.
