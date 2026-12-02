# H2 Dawn Android spike: a Vulkan triangle through JavaScriptCore

Status: milestone 1 of the Android real-binding spike. Date: 2026-12-02. Scope: prove that
Dawn's Vulkan backend can present to an `ANativeWindow` from a `SurfaceView`, draw a WGSL
triangle, and run the draw from a JavaScriptCore C callback. The benchmark apps, the scene
harness and the iOS spike are unchanged. The app is in
[`bench/native-h2/dawn-android-spike/`](../dawn-android-spike/README.md).

## Result

The triangle presented and was read back on the emulator. The Galaxy S24+ (SM-S926B, serial
`R3CX50GPLMR`) was not attached to adb at run time; `adb devices` listed only `emulator-5554`.

| Item | Value |
| --- | --- |
| Device | `emulator-5554`, `sdk_gphone64_arm64` |
| Android | 16 (API 36), arm64-v8a |
| Vulkan | 1.2.0, `cpuVulkanInUse=1` (SwiftShader, software Vulkan) |
| Adapter | backend Vulkan (enum 6), type 3, vendor google, device SwiftShader Device (LLVM 10.0.0) |
| Surface | 1080 x 2400, `RGBA8Unorm` (format 22), `CompositeAlphaMode_Inherit` (4), `PresentMode_Fifo` (1) |
| Surface usages | `0x1f`, includes `CopySrc` |
| Readback frame | 10 |
| Orange pixels | 36,449 |
| Cyan pixels | 25,061 |
| Non-clear pixels | 405,869 |
| Readback checksum | `13942007143905205188` |
| Frames before the script ended the activity | 112 (the count follows the run's wall-clock length) |
| Present failures / validation errors | 0 / 0 |

Two runs on the same emulator produced the same readback checksum. The screenshot and the
readback image are in
[`dawn-android-spike/evidence/`](../dawn-android-spike/evidence/): `triangle.png` is the screen,
`readback.png` is the surface texture copied back by the app, and `logcat.txt` carries the full
setup and readback record. The triangle appears in both, with the same shape and colours at the
same tilt.

The emulator uses SwiftShader, so this proves Dawn's Vulkan code path on Android but not a phone
GPU driver. A phone run is part of milestone 2.

## Dawn source and pin

The spike does not build Dawn. It uses the Android prebuilt that
`react-native-webgpu` publishes for its own app, pinned by the same release manifest as the iOS
spike.

| Item | Value |
| --- | --- |
| Release | `react-native-skia`, tag `binaries-158.1.0` |
| Dawn commit | `1716e88cc9e58398fab5d4473f7f2e858667b677` |
| Dawn version in headers | 1.2026101200 (`DAWN_MAJOR_VERSION` 1, `DAWN_MINOR_VERSION` 2026101200) |
| Library asset | `dawn-android-arm64-v8a.zip`, 5,308,117 bytes |
| Library SHA-256 | `9d6ba71daeb9b10b0209d542a0579bbb55dcf9be88af1792aaa5681b92860b94` |
| Headers asset | `dawn-headers.zip`, 150,497 bytes |
| Headers SHA-256 | `52306f91ada60f507924ae2b377423b4630ba2610f6921771026831d1dcd7ee6` |
| Archive member | `arm64-v8a/libwebgpu_dawn.so`, 15,818,592 bytes, stripped |
| Shared library SHA-256 | `261d75c1b1844d2650c8d97419da3a2da88fff7c9cfe59c0bd5bf2738b827e4a` |
| ELF dependencies | `liblog`, `libandroid`, `libdl`, `libm`, `libc++_shared`, `libc` |
| Vulkan symbols | 1,216 dynamic symbols match `vulkan` |

The manifest lists the same three patches as the Apple archive:
`metal-platforms.patch`, `metal-suspend-submissions-in-background.patch` and
`vulkan-fifo-three-images-android.patch`. The last one applies to this Android build. Reproducing
against upstream Dawn must apply it or accept the behavioural difference.

The archives are cached at `~/Library/Caches/h2-dawn/binaries-158.1.0`. They are not in git.
[`scripts/fetch-deps.sh`](../dawn-android-spike/scripts/fetch-deps.sh) verifies both ZIP files
before extraction.

JavaScriptCore is reused from the benchmark: `jsc-android` 294992.0.0, arm64-v8a,
`libjsc.so` SHA-256
`1dacd0e27510e744900ed3613d2145f5c6044eed3aa63319cd65b9d0c3f1ee59`. The spike's fetch script
calls the benchmark's `scripts/fetch-jsc.sh` and copies the library and headers into the spike's
ignored include and `jniLibs` folders. No second engine is fetched.

## Build

Toolchain: Android SDK platform 36, build-tools 36, NDK 28.2.13676358, CMake 3.22.1, JDK 17,
Gradle 8.14.3 from the benchmark wrapper.

From a clean checkout:

```sh
cd bench/native-h2/dawn-android-spike
bash scripts/build.sh
```

The script fetches and verifies the two archives, copies the arm64 library and headers,
fetches or reuses JavaScriptCore, writes `local.properties` when it is absent, and runs
`:app:assembleDebug`.

| Step | Duration |
| --- | --- |
| Dependency fetch and copy, archives cached | 2.1 s |
| Clean APK build, Gradle cache warm | 3.6 s |
| Install, launch, screenshot, pull, finish | about 4 s |

The first dependency fetch downloads 5.4 MB for Dawn and the `jsc-android` package (30 MB
unpacked) for JavaScriptCore. The APK is 37,144,387 bytes, SHA-256
`a51ea8c6d948dcdcfa480d36d9e933264268b0f8e680a4c6816de501873a2447`. It contains four arm64
libraries: `libwebgpu_dawn.so` (15.8 MB), `libjsc.so` (19.9 MB), `libc++_shared.so` (1.3 MB)
and the app's `libh2dawn.so` (62 KB).

## App, surface and callback path

```
MainActivity (SurfaceView, holder format RGBA_8888)
  surfaceChanged(width, height)
    nativeStart -> worker thread
      ANativeWindow_fromSurface
      wgpuCreateInstance
      wgpuInstanceCreateSurface(WGPUSurfaceSourceAndroidNativeWindow)
      wgpuInstanceRequestAdapter(featureLevel Core, backend Vulkan,
                                 powerPreference HighPerformance,
                                 compatibleSurface)
      wgpuAdapterRequestDevice
      wgpuSurfaceGetCapabilities
      choose format and alpha mode from the capabilities
      wgpuSurfaceConfigure(RenderAttachment | CopySrc, Fifo)
      create WGSL pipeline, vertex buffer, uniform buffer, bind group
      JavaScriptCore context
      define __h2Draw as a C callback
      evaluate assets/triangle.js
      every 16 ms: evaluate globalThis.__h2RunFrame()
```

`triangle.js` calls `__h2Draw(angle, frameIndex)` once per frame. The callback:

1. gets the current surface texture with `wgpuSurfaceGetCurrentTexture`;
2. writes the angle from JavaScript into a 16-byte uniform buffer;
3. records one render pass that clears to a dark blue and draws three vertices;
4. submits and presents;
5. at frame 10, copies the surface texture to a readback buffer, maps it, counts orange and
   cyan pixels, and writes a PPM.

The uniform is the proof that a JavaScript number reaches the GPU: the triangle rotates while
the angle changes and settles after 30 frames. The WGSL is compiled at runtime by Tint inside
Dawn, so the pipeline also proves the shader front end works on Android.

Each frame is synchronous inside the callback. This spike proves correctness, not binding
throughput; it does not run the benchmark's setup list or its steady frame.

## Surface facts and the alpha-mode workaround

`wgpuSurfaceGetCapabilities` on this emulator reports:

- 4 formats; `BGRA8Unorm` was not among them, `RGBA8Unorm` was, so the app uses
  `RGBA8Unorm` and swaps colour channels for the PPM;
- 2 present modes: `Mailbox` (4) and `Fifo` (1); the app uses `Fifo`;
- 1 alpha mode: `Inherit` (4);
- usages `0x1f`, which includes `CopySrc`, so the surface can be copied to a buffer.

The first run configured `CompositeAlphaMode_Opaque` (1), as the iOS spike does. Dawn rejected
it:

```
Alpha mode (CompositeAlphaMode::Opaque) is not supported by the adapter
([Adapter "SwiftShader Device (LLVM 10.0.0)"]) for this surface.
 - While calling [Surface].Configure().
```

`wgpuSurfaceConfigure` does not return an error, so setup continued with an unconfigured
surface. The next `wgpuSurfaceGetCurrentTexture` reported status 6, raised
`[Surface] is not configured`, and lost the device. Every later frame failed the same way.

The fix is to read the supported list and configure with a mode the surface advertises: use
`Opaque` when present, otherwise the first advertised mode. This emulator offers only `Inherit`.
The app also logs the alpha and present lists so a new driver can be diagnosed from one run.

## Other errors and workarounds

- **Java import.** `PixelFormat` is in `android.graphics`, not `android.view`. Build-only.
- **Surface format.** `SurfaceView` sets `RGBA_8888` before the callback so the window format
  is definite. Android reports holder format 1, which matches.
- **JavaScriptCore location.** The benchmark's fetch script writes into its own tree. The spike's
  script copies `libjsc.so` and the headers into the spike's ignored paths so the Gradle build
  has one place to look.
- **Shared C++ runtime.** Dawn and JavaScriptCore both need `libc++_shared.so`; the CMake
  arguments request it and the APK carries the NDK copy.
- **Software Vulkan.** The emulator's adapter is SwiftShader. That is a property of the
  emulator, not a workaround; it is why the phone run remains.
- **Device-lost line at shutdown.** Releasing the device logs
  `H2DAWN_DEVICE_LOST: reason=2 message=Device was destroyed.`. Reason 2 is `Destroyed`, which
  is the expected end of the app's own device, not a failure. The summary line above it reports
  zero validation errors.

## What the triangle proves

- Dawn's Android prebuilt loads and selects the Vulkan backend on a surface taken from a
  `SurfaceView`.
- Instance, adapter, device, queue and swapchain creation succeed with the pinned archive.
- Tint compiles runtime WGSL, and Dawn creates a render pipeline, buffers and a bind group.
- A JavaScriptCore C callback drives the draw; a JavaScript number reaches a uniform and
  changes the image.
- The frame is presented (screenshot) and its pixels can be copied back and mapped (readback).
  Both show the same triangle.

It does not prove a phone GPU driver, the benchmark's 117-call setup list, the 1,455-call steady
frame, descriptor conversion, async mapping and pipeline callbacks, texture upload, or frame
timing.

## Next milestone

Milestone 2 is the benchmark's real setup list and one steady frame on Android:

1. Port `H2HandleTable` and the packed decoder from the iOS spike. The decode core is C++; the
   file loading uses `NSData` and `NSString`, so replace those with standard C++ file reads.
2. Package the iOS trace (`h2-steady-frame.trace`, 1,133,980 bytes,
   SHA-256 `1349657ec866cb3a96c8ec981478439e65ef750ed1d01bade129726dea890f4f`), its manifest
   and `h2-shaders.json` as assets.
3. Run the 117-call setup list, then five warm-up frames and one steady frame: 1,455 calls,
   614 draws, 5 render passes and 2 compute passes. Compare the handle lists, field counts and
   upload bytes with the iOS decoder.
4. Reconfigure the surface on `Outdated` or `Lost` current-texture status, and handle activity
   pause and resume.
5. Run on the Galaxy S24+ and a Pixel. Record setup time, steady-frame time and adapter details.
   Compare with the iOS figures and the 8 ms Android budget.

Estimate: 3 to 5 working days. The decoder and handle table are portable logic. The new work is
the asset and file IO, the Android event and lifecycle path, and the two-device measurement.
The options note's wider Android estimate of 3 to 4 weeks after iOS still applies to the full
port, not to this milestone.
