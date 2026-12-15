# Dawn iOS spike

A minimal UIKit app that links the pinned prebuilt Dawn with the Metal backend,
creates a `CAMetalLayer` surface, and draws a triangle when a JavaScriptCore C
callback is called from JavaScript. It is the first spike step in
[the binding options note](../notes/h2-native-binding-options.md) (section 5).

The app has no Xcode project. A shell script fetches and verifies the Dawn
archive, compiles five Objective-C++ files and assembles the `.app`. The
simulator bundle is signed ad hoc; the device bundle is signed with the
development team and a provisioning profile. A simulator script boots a
simulator, installs the app, takes a screenshot, pulls the in-app readback and
the decoder result, and exits non-zero if a proof fails. A prepared device
script does the same on a connected iPad or iPhone.

## Requirements

- macOS with Xcode 27.1 or later and an iOS 27 simulator runtime.
- Apple Silicon or Intel; the pinned archive contains both simulator slices.
- For a device build: the device Dawn archive (5.2 MB, fetched on demand), an
  Apple Development identity, a development provisioning profile for the app's
  bundle ID, and the existing team `7YJQA645M2`. The profile must include the
  iPad or iPhone.
- `curl`, `unzip`, `shasum`, `swift` and `node` (all system tools or repository
  tooling).
- The replay bundle at `bench/native-h2/replay/replay-bench.js` to recapture the
  steady-frame trace. The build script recaptures it when the bundle is present
  and reuses an existing trace otherwise. Build the bundle with
  `bun bench/native-h2/tools/build-replay.ts` when it is missing.
- The engine's generated WGSL. The build reads
  `packages/engine/src/generated/shaders-wgsl.js`, which git ignores. Run
  `bun run shaders` first when that file is missing; the build stops with that
  message.
- No CMake, Ninja or Dawn build is needed.

## Build

```bash
bash bench/native-h2/dawn-spike/scripts/build.sh
```

The build captures the steady-frame trace first:

```bash
node bench/native-h2/dawn-spike/tools/capture-trace.cjs
```

This runs the benchmark bundle twice: packed mode for the field words and
object mode for the resource identities. It records the 117-call setup list,
five warm-up frames and one steady frame of 1,455 calls, pairs every resource
slot with a canonical numeric handle, checks that the frame and its handle
lists repeat, and writes an ABI v5 trace to
`build/trace/h2-steady-frame.trace` with a JSON manifest. Version 5 adds a
per-call data block after the aux list; it carries the real `writeBuffer` and
`writeTexture` bytes. The steady frame uploads 171,940 bytes. The trace is
1,133,980 bytes with SHA-256
`1349657ec866cb3a96c8ec981478439e65ef750ed1d01bade129726dea890f4f`. The capture
raises three buffer creation sizes from 4,096 to 4,368 bytes (ids 87, 94 and
95) so the traced resource matches the engine's 4,368-byte write. Version 4
added a resolve-target id after each render pass colour view id; the field
layout is unchanged. Delete `build/trace/` to capture it again.

The build then extracts the real `lit`, `final` and `mipmap` programs from the
generated WGSL:

```bash
node bench/native-h2/dawn-spike/tools/extract-shaders.cjs
```

It writes `build/trace/h2-shaders.json` and copies it into the app.

The first run downloads about 10.5 MB of verified archives into
`~/Library/Caches/h2-dawn/binaries-158.1.0` and builds the app in about 4.2
seconds. Later builds reuse the cache and take about 2.2 seconds, including the
trace capture. Override the cache with `H2_DAWN_CACHE`, or the download base
with `H2_DAWN_BASE_URL`.

The output is `build/H2DawnSpike.app`.

### Device build

```bash
H2_PROVISIONING_PROFILE=/path/to/profile.mobileprovision \
H2_SIGN_IDENTITY="Apple Development: Ramesh Nair (MDCZ7ZF3V5)" \
bash bench/native-h2/dawn-spike/scripts/build.sh --device
```

`fetch-dawn.sh device` verifies and caches the device archive; the build
compiles arm64 for iOS 16 and signs the app with the existing team
`7YJQA645M2`. Override the team with `H2_DEVELOPMENT_TEAM`, the bundle ID with
`H2_BUNDLE_ID` (default `com.hiddentao.h2dawnspike`) and the identity with
`H2_SIGN_IDENTITY`. Set `H2_SKIP_SIGN=1` to compile and ad-hoc sign for a link
check. The output is `build/H2DawnSpike-device.app`. The app declares both
iPhone and iPad device families.

## Run

```bash
bash bench/native-h2/dawn-spike/scripts/run-simulator.sh
```

The script builds the app when it is missing, boots the first available
simulator named `iPhone 17`, installs and launches the app, waits six seconds,
and writes these files to `build/evidence/`:

- `triangle.png` — the simulator screenshot.
- `readback.ppm` — the surface texture copied to a buffer and mapped by the app.
- `h2-decode.json` — the decoder's timings, field counts and resource coverage.
- `app-log.txt` — the app's evidence log.
- `system-log.txt` — the matching system log lines.
- `result.txt` — the checks and their outcome.

It prints `PASS` when the readback and the screenshot both show the orange and
cyan triangle corners, Dawn reported no validation errors, the decoder
consumed the steady frame's fields and data exactly, every handle list was
consumed, the comparison sampler was created, every frame bind group was
created, the seven render pipelines were created for real, the recorded frame
reports 614 draws and four dispatches, the final pass readback bridge reads the
real final texture, and the trace manifest lists eight indirect draws with
defined counts. The final readback currently fails the non-zero check because
the final draw writes no colour.
Override the device with `H2_SIM_DEVICE` or `H2_SIM_UDID`.

### Device run

When the iPad is connected, unlocked and trusted:

```bash
H2_DEVICE=<udid-from-devicectl-list-devices> \
bash bench/native-h2/dawn-spike/scripts/run-device.sh
```

The script installs and launches the signed app, waits 30 seconds, terminates
it, and copies the app log, `h2-decode.json` and the triangle readback to
`build/device-evidence/`. It repeats the simulator checks and writes
`result.txt`. It does not run a build; build the device app first.

The iPad is paired and the device app is signed with the team wildcard profile
and the certificate that the profile authorizes. The run installed and
launched the app on the iPad Pro 11-inch. It executed 1,455 calls, 614 draws,
four dispatches, 15 uploads (171,940 bytes per frame), six frame bind groups,
the queue submit and the `wgpuQueueOnSubmittedWorkDone` wait with zero Dawn
validation errors. The 3,686,400-byte readback completed but its content is
zero, the same unresolved final-display read as in the simulator.

| Device figure | iPad Pro 11-inch, interpreted JavaScriptCore |
| --- | ---: |
| Warm decode, median | 0.068 ms (47.6 ns/call) |
| Record frame CPU, median | 1.920 ms |
| Record frame CPU, p95 | 2.258 ms |
| Record and submit only | 1.852 ms |
| Queue submit | 0.551 ms |
| GPU wait | 4.525 ms |
| Frame uploads | 15 calls, 171,940 bytes |
| Readback | 3,686,400 bytes, 0 non-zero |

The iPhone 17 real-binding row was attempted once through BrowserStack App
Automate. The app uploaded as `bs://c07dac88054ad429cae96403ebd6b785844aec75`
and the session ran on iPhone 17 with iOS 26, but the app was not running after
300 s and the screen read reported "possibly crashed"; the session record is in
`evidence/iphone17-browserstack.json`. BrowserStack re-signs every uploaded iOS
app automatically and its REST API has no separate resign endpoint, so the
iPad profile's device list is not the cause. The second session was not spent.
The iPhone row remains missing. The iPad run and the simulator run stand as proof
that the commands run, not as proof of a picture.

The app requests the `timestamp-query` feature and, when the adapter offers it,
writes two GPU timestamps around the recorded frame and logs
`H2DECODE_RECORD_GPU`. It disables Dawn's default timestamp quantization. The
iPad reports a GPU median of 2.820 ms (p95 3.025, twenty samples) against a
2.174 ms CPU record. The simulator's adapter does not
offer the feature, so it logs `timestampQuery=0` and reports no GPU figure. The
figures are for the commands of the synthetic steady frame. The iPad's readback
is all zeros, so they are not the cost of a drawn frame. The method and the limits are in
[the native GPU note](../notes/h2-fps-native-gpu.md).

The phase breakdown, with per-call timing enabled on both runs:

| Phase | Simulator, 0.924 ms record | iPad, 2.348 ms record |
| --- | ---: | ---: |
| Pass begin | 0.001 ms (0.1%) | 0.003 ms (0.1%) |
| Bind groups | 0.270 ms (29.2%) | 0.824 ms (35.1%) |
| Uploads | 0.021 ms (2.3%) | 0.063 ms (2.7%) |
| Copies | 0.002 ms (0.2%) | 0.006 ms (0.3%) |
| Draws | 0.020 ms (2.2%) | 0.114 ms (4.9%) |
| Dispatch | 0.000 ms (0%) | 0.000 ms (0%) |
| Other | 0.610 ms (66.0%) | 1.338 ms (57.0%) |

The device record is 2.348 ms with the per-call timing; the earlier untimed run
was 1.920 ms. A render-bundle experiment was started and stopped: the pass begin
is negligible, the bundle redirection did not land, and the half-wired
scaffolding was removed. No optimized result is claimed.

The simulator uses the host JIT; the iPad runs JavaScriptCore interpreted, so
the figures are not comparable. The app may have stayed open because the device
script's terminator needs a process id.

## What runs

`TriangleViewController` owns a `MetalView` whose backing layer is a
`CAMetalLayer`. On first appearance, `H2DawnRenderer` creates the Dawn instance,
the Metal-layer surface, a Metal adapter, a device, the WGSL pipeline and the
buffers, then evaluates `triangle.js`.

A display link asks JavaScript for each frame:

```js
globalThis.__h2RunFrame = function () {
  return __h2Draw(0.35 + Math.min(frameIndex, 30) * 0.01, frameIndex);
};
```

`__h2Draw` is a C callback installed with `JSObjectMakeFunctionWithCallback`.
The callback reads the angle, writes it to a uniform buffer, records the render
pass and `draw(3)`, submits, and presents. On the tenth frame it also copies the
surface texture to a readback buffer, maps it, counts the triangle colours, and
writes a PPM. The app stops after 120 frames.

## Steady-frame decoder

After the triangle summary, the app loads `h2-steady-frame.trace` from the
bundle and replays the benchmark's packed calls with an ABI v5 handle list and
per-call data block:

- The resource prefix is 7,403 calls: the 117-call setup list and five warm-up
  frames, which create the buffers the steady frame reuses. The decoder creates
  31 buffers, 14 textures, three samplers, 59 bind group layouts, nine pipeline
  layouts, three shader modules, seven render pipelines, one compute pipeline
  and 33 bind groups natively. The comparison sampler is real; the app
  disables Dawn's `metal_disable_sampler_compare` workaround on this simulator.
- The seven render pipelines use the engine's real generated WGSL: three
  programs cover `mesh lit`, `final`, `mipmaps` and `mip scale`. The compute
  pipeline stays as the replay bundle's compute stub.
- The render pass handle list is built from the packed fields, and each pass
  texture is matched by width, height, format and sample count. All 66 texture
  references per frame resolve. The packed and object runs describe a pass
  differently, so the capture cannot use the object run's view object for the
  pass attachments.
- The record path creates a bind group layout per bind group from its resources
  (vertex and fragment visibility, read-only storage buffers; compute
  visibility for compute groups) and recreates the pipeline with a pipeline
  layout from the same object. The replay mock returns one shared layout
  object, so the trace's layout cannot identify the real one.
- The record path uses the trace's real colour and depth textures when their
  format, sample count and render-attachment usage match the pipeline, and a
  synthetic target otherwise. It creates a unique scene readback target for the
  first mesh lit pass that needs the fallback.
- The record path applies every upload: 15 `writeBuffer`/`writeTexture` calls
  and 171,940 bytes per frame, and 72 setup calls and 466,484 bytes. No write
  is skipped; the capture raised the three target buffer sizes to 4,368 bytes.
- The frame is 1,455 calls. The app decodes one cold frame, then 30 warm-up and
  300 measured frames, three times. It checks that every call's word 0 names
  its op, that the fields consume exactly the declared payload, and that every
  handle slot is consumed.
- Every resource slot names a numeric id. The native handle table maps the id
  to a live resource; the decoder reports unique, wrong-kind and missing
  references. A JavaScript call to `__h2HandleProbe(id)` resolves an id after
  setup.
- Six bind groups are created natively on every measured frame.
- The record pass creates a real command encoder, begins five render passes and
  two compute passes, sets the seven pipelines, 162 bind groups, 604 vertex
  buffers, six index buffers, the viewport and scissor, records 614 draws and
  four dispatches, ends the passes, finishes the command buffer and submits it.
  The eight indirect draws read the trace's own 200-byte argument block; the
  counts are 36 in every field. The copy and the draw use one buffer with the
  trace's usage.
- The final texture is `rgba8unorm` and the final pipeline target is the same
  format; in this Dawn both are format 22. The capture adds `CopySrc` to the
  final texture (id 107) and `TextureBinding` to the scene texture (id 111),
  and repairs the final shader's render size in the settings buffer. The final
  group uses the engine's final layout (id 16) with the real settings buffer
  95, scene texture 111, LUT 106, sampler 113, outline texture 111, exposure
  texture 110 and grade LUT 106. The final pipeline is recreated with that
  layout, and the final pass targets the real texture 107.
- The capture now takes every render pass's colour, resolve, depth and
  load/store fields from the object run. The lit attachment resolves to the
  one-sample final texture 107 while the lit pipelines expect four samples, so
  the decoder still uses a synthetic four-sample lit target. The final group
  binds the real 256 x 256 resolve 111, and the final draw writes no colour.
- The real final texture reads 3,686,400 bytes, 0 non-zero, checksum
  `11929556525502169987`. The lit resolve, in the one run that read it, is opaque
  black in every pixel (`45748149181973379`). The extra clear was removed. A JavaScriptCore
  callback, `__h2ReadBuffer`, maps the buffer with `wgpuBufferMapAsync`, pumps
  the instance events, reads the mapped range, counts the bytes and unmaps;
  `__h2AfterDecode` in `triangle.js` calls it.

The results are in `h2-decode.json` and in the spike note. The warm decode is
0.029 ms per frame (20.2 ns per call) and the record frame costs 1.253 ms
median, plus a 3.398 ms GPU wait, which is the time of the commands and not of a
drawn picture. The record figure includes the lit readback. The decode cost excludes JavaScript; the
record cost includes the frame's uploads, native bind group creation, command
calls and submit.

## Layout

- `src/H2DawnRenderer.mm` — Dawn setup, the JavaScriptCore callbacks, the draw,
  the readback, the decoder run and the evidence log.
- `src/H2HandleTable.h/.mm` — numeric ids to native resources and their fields.
- `src/H2PackedDecoder.h/.mm` — the packed field reader, op decoders, resource
  coverage and timing.
- `src/AppDelegate.mm` — scene, view controller and `CAMetalLayer` view.
- `src/triangle.js` — the JavaScript entry point.
- `src/main.mm`, `src/AppDelegate.h`.
- `Info.plist`.
- `tools/capture-trace.cjs` — captures the steady frame from the replay bundle.
- `tools/extract-shaders.cjs` — extracts the real WGSL from the generated
  engine shaders.
- `scripts/fetch-dawn.sh` — pinned download, SHA-256 verification and extraction.
- `scripts/build.sh` — capture the trace, compile, assemble and sign the app;
  `--device` builds and signs the device bundle.
- `scripts/run-simulator.sh` — boot, install, launch, collect and check evidence.
- `scripts/run-device.sh` — install, launch, collect and check evidence on a
  connected iPad or iPhone.
- `scripts/check-screenshot.swift` — counts triangle pixels in the screenshot.
- `build/` — ignored build products, trace and evidence.

The Dawn version, hashes, measured durations and the detailed findings are in
[the spike note](../notes/h2-dawn-ios-spike.md).

## Limits

This is a functional spike, not the benchmark. It draws one triangle and
submits the steady frame's command calls. The simulator uses the host JIT for
JavaScriptCore, so its timings are not phone figures; the device bundle is
built, but no device run has been done.

The decoder replays captured packed calls, resolves every resource by handle
id, creates the real layouts, bind groups and render pipelines, applies every
upload byte and records and submits the steady frame. The final texture and
pipeline formats match, and the final group uses real resources; the final
draw writes no colour. The cause is open: an alpha of zero in the lit target
would give this result, but the lit resolve that was read has full alpha. The
lit target stays synthetic
because the packed lit pass carries no colour target. The indirect arguments
are the trace's own 36-filled block. The eight indirect arguments are the
trace's own 36-filled block; their counts are defined but come from that block.
The replay mock returns one shared layout object, so the record path generates
a layout per bind group and pipeline from its resources. The comparison sampler
works on the simulator because the app disables Dawn's pre-A9 workaround; a
pre-A9 device should keep it on.
