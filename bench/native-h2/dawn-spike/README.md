# Dawn iOS simulator spike

A minimal UIKit app that links the pinned prebuilt Dawn with the Metal backend,
creates a `CAMetalLayer` surface, and draws a triangle when a JavaScriptCore C
callback is called from JavaScript. It is the first spike step in
[the binding options note](../notes/h2-native-binding-options.md) (section 5).

The app has no Xcode project. A shell script fetches and verifies the Dawn
archive, compiles three Objective-C++ files, assembles the `.app`, and signs it
ad hoc. Another script boots a simulator, installs the app, takes a screenshot,
pulls the in-app readback and exits non-zero if the proof fails.

## Requirements

- macOS with Xcode 27.1 or later and an iOS 27 simulator runtime.
- Apple Silicon or Intel; the pinned archive contains both simulator slices.
- `curl`, `unzip`, `shasum`, `swift` (all system tools).
- No CMake, Ninja or Dawn build is needed.

## Build

```bash
bash bench/native-h2/dawn-spike/scripts/build.sh
```

The first run downloads about 10.5 MB of verified archives into
`~/Library/Caches/h2-dawn/binaries-158.1.0` and builds the app in about four
seconds. Later builds reuse the cache and take about one second. Override the
cache with `H2_DAWN_CACHE`, or the download base with `H2_DAWN_BASE_URL`.

The output is `build/H2DawnSpike.app`.

## Run

```bash
bash bench/native-h2/dawn-spike/scripts/run-simulator.sh
```

The script builds the app when it is missing, boots the first available
simulator named `iPhone 17`, installs and launches the app, waits five seconds,
and writes these files to `build/evidence/`:

- `triangle.png` — the simulator screenshot.
- `readback.ppm` — the surface texture copied to a buffer and mapped by the app.
- `app-log.txt` — the app's evidence log.
- `system-log.txt` — the matching system log lines.
- `result.txt` — the checks and their outcome.

It prints `PASS` when the readback and the screenshot both show the orange and
cyan triangle corners and Dawn reported no validation errors. Override the
device with `H2_SIM_DEVICE` or `H2_SIM_UDID`.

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

## Layout

- `src/H2DawnRenderer.mm` — Dawn setup, the JavaScriptCore callback, the draw,
  the readback and the evidence log.
- `src/AppDelegate.mm` — scene, view controller and `CAMetalLayer` view.
- `src/triangle.js` — the JavaScript entry point.
- `src/main.mm`, `src/AppDelegate.h`.
- `Info.plist`.
- `scripts/fetch-dawn.sh` — pinned download, SHA-256 verification and extraction.
- `scripts/build.sh` — compile, assemble and sign the app.
- `scripts/run-simulator.sh` — boot, install, launch, collect and check evidence.
- `scripts/check-screenshot.swift` — counts triangle pixels in the screenshot.
- `build/` — ignored build products and evidence.

The Dawn version, hashes, measured durations and the detailed findings are in
[the spike note](../notes/h2-dawn-ios-spike.md).

## Limits

This is a functional spike, not the benchmark. It draws one triangle, creates
no compute pass, does not use indirect draws, surfaces or external images, and
runs only in the simulator. The simulator uses the host JIT for JavaScriptCore,
so its timings are not phone figures.
