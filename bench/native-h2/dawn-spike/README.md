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
lists repeat, and writes an ABI v3 trace to
`build/trace/h2-steady-frame.trace` with a JSON manifest. The tool does not
change the bundle. Delete `build/trace/` to capture it again.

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
consumed the steady frame exactly, every handle list was consumed, the
comparison sampler was created, and every frame bind group was created.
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
bundle and replays the benchmark's packed calls with an ABI v3 handle list:

- The resource prefix is 7,403 calls: the 117-call setup list and five warm-up
  frames, which create the buffers the steady frame reuses. The decoder creates
  31 buffers, 14 textures, three samplers, 59 bind group layouts, nine pipeline
  layouts, one shader module, one compute pipeline and 33 bind groups natively.
  The comparison sampler is real; the app disables Dawn's
  `metal_disable_sampler_compare` workaround on this simulator.
- Seven render pipelines remain stand-ins: the replay bundle's shader module is
  a compute stub, so its `vs` and `fs` entry points do not exist. Two prefix
  bind groups use a layout generated from their entry shape because the replay
  mock returns one shared layout object; all six steady-frame bind groups use a
  real layout.
- The frame is 1,455 calls. The app decodes one cold frame, then 30 warm-up and
  300 measured frames, three times. It checks that every call's word 0 names
  its op, that the fields consume exactly the declared payload, and that every
  handle slot is consumed.
- Every resource slot names a numeric id. The native handle table maps the id
  to a live resource; the decoder reports unique, wrong-kind and missing
  references. A JavaScript call to `__h2HandleProbe(id)` resolves an id after
  setup.
- Six bind groups are created natively on every measured frame.

The results are in `h2-decode.json` and in the spike note. The decode cost is
not the full binding: it excludes JavaScript and WebGPU command recording.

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
- `scripts/fetch-dawn.sh` — pinned download, SHA-256 verification and extraction.
- `scripts/build.sh` — capture the trace, compile, assemble and sign the app.
- `scripts/run-simulator.sh` — boot, install, launch, collect and check evidence.
- `scripts/check-screenshot.swift` — counts triangle pixels in the screenshot.
- `build/` — ignored build products, trace and evidence.

The Dawn version, hashes, measured durations and the detailed findings are in
[the spike note](../notes/h2-dawn-ios-spike.md).

## Limits

This is a functional spike, not the benchmark. It draws one triangle, creates
no compute pass, does not use indirect draws, surfaces or external images, and
runs only in the simulator. The simulator uses the host JIT for JavaScriptCore,
so its timings are not phone figures.

The decoder replays captured packed calls, resolves every resource by handle
id, and creates the real layouts and bind groups. It does not record or submit
WebGPU commands for the frame. Seven render pipelines are stand-ins because the
replay bundle carries a compute shader stub. Some prefix bind groups use a
layout generated from their entry shape because the replay mock returns one
shared layout object; the steady frame's six bind groups use real layouts. Two
of 64 texture references carry no id. The comparison sampler works on the
simulator because the app disables Dawn's pre-A9 workaround; a pre-A9 device
should keep it on.
