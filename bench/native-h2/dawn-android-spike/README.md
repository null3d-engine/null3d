# Dawn Android spike

A minimal Android app that links the pinned prebuilt Dawn with the Vulkan
backend, creates an `ANativeWindow` surface from a `SurfaceView`, draws a WGSL
triangle, and drives the draw from a JavaScriptCore C callback. After the
triangle it replays the benchmark's 1,455-call steady frame through a port of
the iOS packed decoder: 614 draws over five render passes, two compute passes
and four dispatches, with the frame's 171,940 upload bytes. It then reads the
recorded frame back through the same JavaScriptCore callback.

It is the Android first-spike step in
[the binding options note](../notes/h2-native-binding-options.md) (section 5)
and the counterpart of [the iOS spike](../dawn-spike/README.md).

The app has no checked-in Gradle wrapper of its own. It reuses the benchmark's
wrapper in `../android` and fetches two pinned libraries:

- Dawn for Android arm64 with Vulkan, from the `binaries-158.1.0` release that
  `react-native-webgpu` publishes.
- JavaScriptCore r294992, from the benchmark's `scripts/fetch-jsc.sh`. The
  script reuses the engine already used by the H2 Android benchmark instead of
  fetching a second build.

Both libraries and the Dawn headers land in ignored paths under
`app/src/main/`. The downloaded archives stay in
`~/Library/Caches/h2-dawn/binaries-158.1.0`, outside git.

## Requirements

- Android SDK with platform 36, build-tools 36, NDK 28.2.13676358, CMake 3.22.1
  and JDK 17.
- An arm64 device or emulator with Vulkan. The emulator used here reports
  Vulkan 1.2 through SwiftShader (`cpuVulkanInUse=1`).
- `adb` on the path.
- Node, for the trace capture and shader extraction that produce the replay
  assets. The generated engine WGSL must exist first; run `bun run shaders` at
  the repository root when it is missing.

## Build

From a clean checkout:

```sh
cd bench/native-h2/dawn-android-spike
bash scripts/build.sh
```

`scripts/fetch-deps.sh` downloads and verifies the Dawn archive and headers,
copies the arm64 shared library and headers into the app, then fetches or reuses
JavaScriptCore. `scripts/prepare-assets.sh` generates the steady-frame trace
and the real engine shaders with the iOS spike's tools and verifies the trace
hash. `scripts/build.sh` also writes `local.properties` when it is missing and
builds the debug APK with the benchmark's Gradle wrapper.

Output: `app/build/outputs/apk/debug/app-debug.apk`, about 37.3 MB. A debug
APK hash changes between builds, so the input hashes are the stable record.

A clean build with warm Dawn and Gradle caches took about 4.5 s, including the
trace capture and shader extraction. The first download is 5.4 MB for Dawn plus the
`jsc-android` package (30 MB unpacked) for JavaScriptCore.

## Run

```sh
bash scripts/run-device.sh
```

The script picks the S24+ serial `R3CX50GPLMR` when adb lists it, otherwise the
first attached device. Set `SERIAL` to force a target. It installs and launches
the app, waits for the triangle readback and the recorded frame summary, saves
a screenshot, pulls the app evidence and the readback pixels, finishes the
activity so the renderer writes its summary, and exits non-zero when either
proof fails or the app crashes.

With an emulator only:

```sh
SERIAL=emulator-5554 bash scripts/run-device.sh
```

## Measurement modes

The default run is the committed evidence path. Three intent extras enable the optimization
measurements; all are off by default:

```sh
OPTIMIZE=1 SERIAL=R3CX50GPLMR bash scripts/run-device.sh
BUNDLES=1 SERIAL=R3CX50GPLMR bash scripts/run-device.sh
ANALYSIS=1 SERIAL=R3CX50GPLMR bash scripts/run-device.sh
```

`OPTIMIZE=1` caches the render pass attachment views and pass descriptors across frames, so the
lazy pass begin does not rebuild them. `BUNDLES=1` also records each render pass into a render
bundle on the first frame and executes the bundle on later frames; the two compute passes stay
direct. `ANALYSIS=1` adds the per-phase breakdown and three interleaved baseline/optimized
rounds (`H2DECODE_PHASES_*`, `H2DECODE_ANALYSIS`). Every mode keeps the same calls, counts,
uploads and readback checksum, which is the checksum of solid black.

On the S24+ the pass-cache record median is 2.57-3.23 ms against 5.88-9.16 ms for the baseline.
With render bundles the main frame is 0.65 ms (1.57-1.78 ms in the hot analysis sequence) and
`setBindGroup` falls from 1.04-1.55 ms to 0.015-0.037 ms. On the emulator the bundle record is
0.67-1.16 ms and `setBindGroup` falls to 0.019-0.026 ms. A bind-group dedupe variant and a
command-buffer pre-recording variant were tested and rejected: the dedupe skips only 6 of the
162 calls a frame, and a command buffer cannot be submitted twice. The detailed figures are in
the note.

## What it does

```
MainActivity: SurfaceView (RGBA_8888)
  surfaceChanged(width, height)
    nativeStart(surface, width, height, triangle.js, trace, shaders, evidenceDirectory)
      ANativeWindow_fromSurface
      wgpuCreateInstance
      wgpuInstanceCreateSurface(WGPUSurfaceSourceAndroidNativeWindow)
      wgpuInstanceRequestAdapter(backend=Vulkan, compatibleSurface)
      wgpuAdapterRequestDevice
      wgpuSurfaceGetCapabilities -> format, alpha modes, usages
      wgpuSurfaceConfigure
      render pipeline, vertex buffer, uniform buffer, bind group
      render thread: JavaScriptCore context, __h2Draw and __h2ReadBuffer callbacks
  every 16 ms
    JavaScript __h2RunFrame()
      __h2Draw(angle, frame) -> native draw
        write uniform, render pass, draw 3 vertices, submit, present
        frame 10: copy the surface texture to a buffer, map it, count colours
  after 20 frames
    render thread -> RunDecode
      load the trace and the real engine shaders
      replay the 7,403-call setup prefix
      decode 30 frames, record and submit 10 frames
        1,455 calls, 614 draws, 5 render passes, 2 compute passes, 4 dispatches
        15 upload writes and 171,940 upload bytes per frame
        copy the lit resolve target to a readback buffer
      JavaScript __h2AfterDecode()
        __h2ReadBuffer -> map, count non-zero bytes, checksum, return to JavaScript
```

The app writes `h2-dawn-android.txt` and `readback.ppm` to its external files
directory. `run-device.sh` copies them to `build/evidence/`.

## Evidence

The checked-in evidence holds one emulator run and one Galaxy S24+ run:

- `evidence/emulator/` - `emulator-5554`, Android 16, SwiftShader Vulkan 1.2.
- `evidence/s24plus/` - SM-S926B, Android 17, Samsung Xclipse 940 Vulkan
  (platform Vulkan 1.2.0, real GPU).
- `evidence/emulator-optimized/` and `evidence/s24plus-optimized/` - the same
  runs with the opt-in pass cache.
- `evidence/s24plus-optimized-run3/` - the third pass-cache phone run.
- `evidence/emulator-bundles/` and `evidence/s24plus-bundles/` - the same
  runs with the opt-in render bundles.
- `evidence/s24-browserstack/` - an SM-S926B-class S24 run through BrowserStack
  App Automate. It holds the device log and the screenshot.

Each folder has the same four files:

- `triangle.png` - the screen after the triangle presented.
- `readback.png` - the surface texture copied back and mapped by the app.
- `app-log.txt` and `logcat.txt` - the setup, adapter, decode, readback and
  summary lines.

The triangle run reports adapter backend Vulkan, format 22 (`RGBA8Unorm`), no
present failures and no validation errors. The emulator shows 36,449 orange and
25,061 cyan pixels; the phone shows 35,567 and 24,455 at its 1080 x 2340 size.

Both devices report 1,455 calls and 9,623 fields, 614 draws, five render passes,
two compute passes, four dispatches and six frame bind groups, with zero
validation errors. Both readbacks are 3,686,400 bytes with checksum
`45748149181973379`, and the native and JavaScriptCore readbacks match. That is
the checksum of 1,280 x 720 pixels of opaque black, and the 921,600 non-zero
bytes are the alpha. The iOS simulator's lit resolve is the same black. The
devices ran the commands, and no picture shows what the commands drew.

The emulator's recorded frame takes 1.54-1.66 ms of CPU and the phone takes
5.79-11.03 ms (the first phone run is cold); the phone's queue wait is
3.21-4.32 ms against the emulator's 22.1-23.6 ms. The processor times stand. The
queue waits time commands whose picture is solid black, so they are not the cost
of a drawn frame.

The spike requests the `timestamp-query` feature and writes two GPU timestamps
around the recorded frame and disables Dawn's default timestamp quantization.
The app logs them as `H2DECODE_RECORD_GPU`. The SwiftShader emulator reports
20.616 ms median (p95 22.083, ten samples); the Galaxy S24's Xclipse 940
reports 1.394 ms (p95 1.408, ten samples). The frame's CPU record is 1.641 ms
and 3.964 ms. The GPU figures
are for the commands of the synthetic 1,455-call frame, not for a Creek frame,
and not for a drawn one, since the picture is solid black. The method and the
limits are in [the native GPU note](../notes/h2-fps-native-gpu.md).

With the opt-in pass cache the record falls to 0.91-0.92 ms on the emulator and
1.25-1.58 ms (main frame) or 2.70-3.23 ms (analysis median) on the phone. The
optimized readback is the same solid black (`45748149181973379`), so it does not
check the optimized picture. With render bundles the record is 0.67-1.16 ms on the
emulator and 0.65-1.78 ms on the phone, with the same readback. The full
breakdown and the failed bind-group variants are in the note.

## Files

- `app/src/main/java/dev/null3d/h2dawnspike/MainActivity.java` - the activity
  and surface callback.
- `app/src/main/cpp/h2dawn.cpp` - Dawn setup, the triangle, the decode run, the
  readback and the JavaScriptCore hooks.
- `app/src/main/cpp/H2PackedDecoder.cpp`, `H2HandleTable.cpp` - the Android
  port of the iOS packed decoder and handle table.
- `app/src/main/assets/triangle.js` - the per-frame and after-decode
  JavaScript entries.
- `scripts/fetch-deps.sh`, `scripts/prepare-assets.sh`, `scripts/build.sh`,
  `scripts/run-device.sh`.

The detailed record, including the Dawn pin, hashes, timings and the synthetic
parts, is [the Android spike note](../notes/h2-dawn-android-spike.md).
