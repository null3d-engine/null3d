# Dawn Android spike

A minimal Android app that links the pinned prebuilt Dawn with the Vulkan
backend, creates an `ANativeWindow` surface from a `SurfaceView`, draws a WGSL
triangle, and drives the draw from a JavaScriptCore C callback. It is the
Android first-spike step in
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

## Build

From a clean checkout:

```sh
cd bench/native-h2/dawn-android-spike
bash scripts/build.sh
```

`scripts/fetch-deps.sh` downloads and verifies the Dawn archive and headers,
copies the arm64 shared library and headers into the app, then fetches or reuses
JavaScriptCore. `scripts/build.sh` also writes `local.properties` when it is
missing and builds the debug APK with the benchmark's Gradle wrapper.

Output: `app/build/outputs/apk/debug/app-debug.apk` (37,144,387 bytes, SHA-256
`a51ea8c6d948dcdcfa480d36d9e933264268b0f8e680a4c6816de501873a2447`).

The build took 3.6 s with warm Dawn and Gradle caches. The first download is
5.4 MB for Dawn plus the `jsc-android` package (30 MB unpacked) for
JavaScriptCore.

## Run

```sh
bash scripts/run-device.sh
```

The script picks the S24+ serial `R3CX50GPLMR` when adb lists it, otherwise the
first attached device. Set `SERIAL` to force a target. It installs and launches
the app, waits for the readback, saves a screenshot, pulls the app evidence and
the readback pixels, finishes the activity so the renderer writes its summary,
and exits non-zero when the triangle is not proven.

With an emulator only:

```sh
SERIAL=emulator-5554 bash scripts/run-device.sh
```

## What it does

```
MainActivity: SurfaceView (RGBA_8888)
  surfaceChanged(width, height)
    nativeStart(surface, width, height, triangle.js, evidenceDirectory)
      ANativeWindow_fromSurface
      wgpuCreateInstance
      wgpuInstanceCreateSurface(WGPUSurfaceSourceAndroidNativeWindow)
      wgpuInstanceRequestAdapter(backend=Vulkan, compatibleSurface)
      wgpuAdapterRequestDevice
      wgpuSurfaceGetCapabilities -> format, alpha modes, usages
      wgpuSurfaceConfigure
      render pipeline, vertex buffer, uniform buffer, bind group
      render thread: JavaScriptCore context, __h2Draw callback, triangle.js
  every 16 ms
    JavaScript __h2RunFrame()
      __h2Draw(angle, frame) -> native draw
        write uniform, render pass, draw 3 vertices, submit, present
        frame 10: copy the surface texture to a buffer, map it, count colours
```

The app writes `h2-dawn-android.txt` and `readback.ppm` to its external files
directory. `run-device.sh` copies them to `build/evidence/`.

## Evidence

The checked-in `evidence/` folder holds one emulator run:

- `triangle.png` - the screen after the triangle presented.
- `readback.png` - the surface texture copied back and mapped by the app.
- `app-log.txt` and `logcat.txt` - the setup, adapter, readback and summary
  lines.

The run reports adapter backend Vulkan, format 22 (`RGBA8Unorm`), 36,449 orange
pixels, 25,061 cyan pixels, 405,869 non-clear pixels, 110 frames, no present
failures and no validation errors. Two runs produced the same readback
checksum.

The emulator's Vulkan driver is SwiftShader, not a phone GPU. A phone run is
milestone 2.

## Files

- `app/src/main/java/dev/null3d/h2dawnspike/MainActivity.java` - the activity
  and surface callback.
- `app/src/main/cpp/h2dawn.cpp` - Dawn setup, the draw, the readback and the
  JavaScriptCore hook.
- `app/src/main/assets/triangle.js` - the per-frame JavaScript entry.
- `scripts/fetch-deps.sh`, `scripts/build.sh`, `scripts/run-device.sh`.

The detailed record, including the Dawn pin and hashes, is
[the Android spike note](../notes/h2-dawn-android-spike.md).
