# Dawn iOS simulator spike

A minimal UIKit app that links the pinned prebuilt Dawn with the Metal backend,
creates a `CAMetalLayer` surface, and draws a triangle when a JavaScriptCore C
callback is called from JavaScript. It is the first spike step in
[the binding options note](../notes/h2-native-binding-options.md) (section 5).

The app has no Xcode project. A shell script fetches and verifies the Dawn
archive, compiles five Objective-C++ files, assembles the `.app`, and signs it
ad hoc. Another script boots a simulator, installs the app, takes a screenshot,
pulls the in-app readback and the decoder result, and exits non-zero if a proof
fails.

## Requirements

- macOS with Xcode 27.1 or later and an iOS 27 simulator runtime.
- Apple Silicon or Intel; the pinned archive contains both simulator slices.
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
1,133,980 bytes. Version 4 added a resolve-target id after each render pass
colour view id; the field layout is unchanged. Delete `build/trace/` to capture
it again.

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
reports 614 draws and four dispatches, the JavaScript readback bridge reads
3,686,400 non-zero bytes, and the trace manifest lists eight indirect draws
with defined counts.
Override the device with `H2_SIM_DEVICE` or
`H2_SIM_UDID`.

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
- The record path applies the upload bytes: 12 `writeBuffer`/`writeTexture`
  calls and 158,836 bytes per frame. Three frame writes (13,104 bytes) are
  skipped because the traced buffer is 4,096 bytes and the write is 4,368
  bytes. The setup prefix writes 57 calls and 400,964 bytes.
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
- The recorded frame's scene target is copied to a 3,686,400-byte readback
  buffer. All bytes are non-zero. A JavaScriptCore callback, `__h2ReadBuffer`,
  maps the buffer with `wgpuBufferMapAsync`, pumps the instance events, reads
  the mapped range, counts the bytes and unmaps; `__h2AfterDecode` in
  `triangle.js` calls it. The JavaScript checksum matches the native one.

The results are in `h2-decode.json` and in the spike note. The warm decode is
0.028 ms per frame and the record frame costs 0.657 ms median, plus a 3.390 ms
GPU wait. The decode cost excludes JavaScript; the record cost includes the
frame's uploads, native bind group creation, command calls and submit.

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
- `scripts/build.sh` — capture the trace, compile, assemble and sign the app.
- `scripts/run-simulator.sh` — boot, install, launch, collect and check evidence.
- `scripts/check-screenshot.swift` — counts triangle pixels in the screenshot.
- `build/` — ignored build products, trace and evidence.

The Dawn version, hashes, measured durations and the detailed findings are in
[the spike note](../notes/h2-dawn-ios-spike.md).

## Limits

This is a functional spike, not the benchmark. It draws one triangle, submits
the steady frame's command calls, and runs only in the simulator. The simulator
uses the host JIT for JavaScriptCore, so its timings are not phone figures.

The decoder replays captured packed calls, resolves every resource by handle
id, creates the real layouts, bind groups and render pipelines, applies the
upload bytes and records and submits the steady frame. Three frame uploads and
15 prefix uploads are skipped because the traced buffer is smaller than the
write. The lit scene readback target is synthetic because the packed pass
carries no colour target for those passes. The final screen target is real but
has no `COPY_SRC` usage and no bind group in the trace, so the readback is the
lit scene target, not the final screen. The eight indirect arguments are the
trace's own 36-filled block; their counts are defined but come from that block.
The replay mock returns one shared layout object, so the record path generates
a layout per bind group and pipeline from its resources. The comparison sampler
works on the simulator because the app disables Dawn's pre-A9 workaround; a
pre-A9 device should keep it on.
