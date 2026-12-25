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
[`dawn-android-spike/evidence/emulator/`](../dawn-android-spike/evidence/emulator/): `triangle.png` is the screen,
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

## Milestone 2: the benchmark's steady frame on Dawn Vulkan

Status: the commands run on the emulator with SwiftShader Vulkan and on the Galaxy S24+ with its
Vulkan driver, with no validation error. The picture read back is solid black on both, so this
milestone does not show what the commands draw. The iPad comparison is in the phone section; the
iPad's own final readback is still
zero. The APK is about 37.3 MB; a debug APK hash changes between builds, so the input hashes
above are the stable record.

### What was added

- `H2HandleTable.h/.cpp` is a C++ port of the iOS table. It maps the trace's numeric ids to live
  Dawn resources, releases them on replacement and at shutdown, and counts native and stand-in
  handles.
- `H2PackedDecoder.h/.cpp` is a C++ port of the iOS ABI v5 decoder. The field reader, the op
  decoders, the resource and pipeline paths, the command record path and the readback path are
  the iOS logic. The port replaces `NSData` and `NSString` file access with `fopen`, replaces
  `NSError` with a string, and replaces `NSJSONSerialization` with a small JSON reader for the
  shader file.
- `scripts/prepare-assets.sh` generates the trace and the real engine shaders with the iOS
  spike's `tools/capture-trace.cjs` and `tools/extract-shaders.cjs`, and copies them into the
  app's assets. The trace is pinned by SHA-256; a changed capture fails the build.
- The app copies the trace and shader assets to its files directory, then, after 20 triangle
  frames, loads the trace, replays the setup prefix, measures 30 decoded frames, records 10
  frames, and calls `globalThis.__h2AfterDecode()` from JavaScript.
- `__h2ReadBuffer` is a JavaScriptCore C callback. It maps the recorded frame's readback buffer,
  counts non-zero bytes, computes the FNV-1a checksum, returns an object to JavaScript and logs
  the same values.
- `RunDecode` logs the trace, setup, resources, decode, record, upload, readback and summary
  records under `H2DECODE_`. The run script waits for both the triangle and the frame summary,
  and fails on a missing proof or a crash.

### The recorded frame

Trace: `h2-steady-frame.trace`, 1,132,636 bytes, SHA-256
`1349657ec866cb3a96c8ec981478439e65ef750ed1d01bade129726dea890f4f`. It is ABI v5 from the iOS
spike. The setup prefix is 7,403 calls: the 117-call setup list and five warm-up frames (7,286
calls). The measured frame is 1,455 calls.

| Item | Per frame |
| --- | ---: |
| Calls | 1,455 |
| Fields | 9,623 |
| Packed payload bytes | 54,636 |
| Record bytes, including handle and aux words | 247,972 |
| Upload data bytes | 171,940 |
| Upload writes | 15 |
| Draws | 614 (1 `draw`, 605 `drawIndexed`, 8 `drawIndexedIndirect`) |
| Render passes | 5 |
| Compute passes | 2 |
| Dispatches | 4 |
| Render `setPipeline` / `setBindGroup` | 7 / 162 |
| Compute `setPipeline` / `setBindGroup` | 2 / 2 |
| `setVertexBuffer` / `setIndexBuffer` | 604 / 6 |
| Validation errors | 0 |

The op mix is the trace's: `4=6 12=1 20=1 21=13 22=2 30=5 31=2 32=10 33=1 36=1 37=1 40=7
41=162 42=604 43=6 44=2 45=2 46=1 47=605 48=8 50=5 60=2 61=2 62=4 63=2`. Op 30 is
`beginRenderPass` (5), op 31 is `beginComputePass` (2), op 62 is `dispatchWorkgroups` (4), and
op 63 is `endComputePass` (2).

The v5 trace header carries zero in its field-total word. The decoder counts 9,623 fields from
the frame. The earlier 9,647 figure belongs to the v2 trace, before the object run's pass fields
replaced the packed pass fields (the iOS note's last slice records the same 9,623).

The setup prefix decodes 54,581 fields and 307,528 payload bytes, and carries 72 upload writes
of 466,484 bytes. No upload is skipped. It creates 59 bind group layouts, nine pipeline layouts,
one compute pipeline, seven real render pipelines and 33 bind groups; the render pipelines have
no stand-ins and no failures. The handle table holds 200 handles at the end of setup: 160
native and 40 stand-ins. Three real shader modules are loaded from the engine's WGSL; the
handle table's single shader module is the trace's stub module.

### Readback

The recorded frame copies its lit resolve target to a 3,686,400-byte buffer (1,280 x 720,
`rgba8unorm`, 256-byte rows). The native readback and the JavaScriptCore readback report the
same values:

| Item | Value |
| --- | ---: |
| Bytes | 3,686,400 |
| Non-zero bytes | 921,600 |
| Checksum | `45748149181973379` |
| Native map and count | 3.59-3.83 ms |
| JavaScript callback | 3.48-3.72 ms |

This picture is solid black. The checksum is exactly that of 1,280 x 720 pixels of opaque black, and
the non-zero bytes are one alpha byte for each pixel. The iOS simulator's lit resolve has the same
checksum in the iOS note's costs table. Two black pictures match whatever the draws did, so the match
says nothing about the decoded descriptors, shaders or draws. What stands is that both backends
accepted and ran the same commands with no validation error. The iOS spike's own latest evidence
reads the final target and reports `ok=0` with `11929556525502169987`, the checksum of all zeros.

The readback uses the lit resolve, not the final texture. The decoder's readback target order is
changed on Android to prefer the lit resolve, because the final texture is empty on iOS. The cause of
that empty texture is open. The spike's code blames a lit target whose alpha is zero, but the alpha
of the lit resolve read back here is full in every pixel.

### Costs on the emulator

Three runs on `emulator-5554`, Android 16 (API 36), arm64-v8a, SwiftShader Vulkan 1.2.0. Each
run's figure is a median over 10 recorded frames; the table gives the range of the runs.

| Figure | Value |
| --- | ---: |
| Setup decode, 7,403 calls | 2.0-2.4 ms |
| Setup create, native resources | 105-121 ms |
| Setup total | 107-124 ms |
| Decode, 30 frames, median | 0.081-0.086 ms (56-59 ns/call) |
| Decode, p95 | 0.23-0.26 ms |
| Record CPU, median (decode, record and submit) | 1.54-1.66 ms |
| Record only (record CPU minus decode) | 1.46-1.58 ms |
| Queue submit | 0.28-0.29 ms |
| Queue wait | 22.1-23.6 ms |
| Readback, map and count | 3.59-3.83 ms |

The queue wait is the software Vulkan GPU's time for the submitted commands, whose picture is solid
black. It is not the cost of a drawn frame or a phone figure, and it does not compare with the iOS
simulator's Metal time. The Android budget is 8 ms per frame, so
the CPU record path is inside it and the GPU wait on SwiftShader is far outside it; only the
phone run can judge the GPU side.

### What is still synthetic

- The lit passes render to a synthetic four-sample colour target because the packed pass
  descriptors do not match the real pipeline attachment state. The lit resolve is a real
  texture, but it reads back solid black, so nothing shows that the recorded draws reached it.
- The final target and its bind group are real, but the final draw writes zero. The readback
  therefore uses the lit resolve, not the final screen.
- The eight indirect draws read the trace's 36-filled argument block. Their GPU draw counts are
  defined by that block, not by the replay's original indirect buffer.
- The settings buffer holds the trace's upload bytes; its fields other than the render size are
  the recorded zeros.
- The trace's layout ids come from the replay mock, which returns one shared object for every
  bind group layout and pipeline layout. The record path generates two stage layouts for prefix
  bind groups that do not match a real layout; all six frame bind groups match a real layout.
- The emulator's Vulkan driver is SwiftShader on the host CPU. The JavaScriptCore build uses its
  default JIT on Android, unlike the iOS device path.

### Errors and workarounds

1. **The decoder aborted in its destructor.** Scudo reported `invalid chunk state when
   deallocating` immediately after the summary, in `~H2PackedDecoder`. The synthetic buffers
   were stored under three aliases: the synthetic-buffer map, the per-id override map and the
   fallback list. The destructor released every alias, so each buffer was released more than
   once. The fix makes the synthetic-buffer map the only owner: the destructor no longer
   releases the override map or the fallback list, and the fallback path does not record an
   alias. iOS did not detect this because its allocator does not check the chunk state; Dawn's
   refcount still dropped too far. The run script now fails on `Fatal signal` or `Scudo ERROR`
   as well as on a missing proof.
2. **The emulator screen slept before the run.** `am start` launched the activity behind the
   launcher, so the screenshot showed the launcher even though the frame readback passed. The
   run script now sends `KEYCODE_WAKEUP` and dismisses the keyguard before the launch.
3. **The final texture readback was zero.** The decoder's order preferred the final target, where
   the final draw writes zero. The Android copy prefers the lit resolve target. That made the check
   for a non-zero byte pass, on a solid black picture. The fault itself remains.
4. **The trace header has no field total.** ABI v5 stores zero in the field word; the decoder
   counts 9,623 fields itself. The 9,647 figure is the v2 count.
5. **The shader file is JSON.** Android has no `NSJSONSerialization`, so the port has a small
   reader for the object and string shapes the shader file uses. A malformed file fails setup
   with a message.
6. **The assets are generated.** The trace and shaders are not in git. `scripts/build.sh` runs
   `scripts/prepare-assets.sh`, which captures the trace and extracts the WGSL. A clean checkout
   needs the replay bundle (tracked) and the generated engine WGSL (`bun run shaders`).
7. **The run needs time.** SwiftShader compiles the seven render pipelines in about 0.1 s, but
   the first frame's GPU wait is large. The run script waits up to 180 s for the frame summary
   instead of the earlier 30 s.

### Phone run: Galaxy S24+

The Galaxy S24+ (SM-S926B, Android 17, API 37, serial `R3CX50GPLMR`) ran the committed APK over
USB with:

```sh
cd bench/native-h2/dawn-android-spike
SERIAL=R3CX50GPLMR bash scripts/run-device.sh
```

The same commands ran three times with no validation error. The checked-in evidence is in
[`dawn-android-spike/evidence/s24plus/`](../dawn-android-spike/evidence/s24plus/).

| Item | Value |
| --- | --- |
| Device | SM-S926B, Android 17 (API 37) |
| GPU | Vulkan backend (6), platform Vulkan 1.2.0, `cpuVulkanInUse=0`, integrated, vendor Samsung `0x144d`, device `0x2600200`, Samsung Xclipse 940, architecture `rdna-3` |
| Driver | Samsung Proprietary driver: SPAL Driver version 25.3.3, git hash `9d9e5e5dc2` |
| Runtime | JavaScriptCore r294992, default JIT; the app sets no JSC options |
| Surface | 1080 x 2340, `RGBA8Unorm`, `Inherit`, `Fifo`, `CopySrc` |
| Frame | 1,455 calls, 9,623 fields, 614 draws, five render passes, two compute passes, four dispatches, six frame bind groups, 15 uploads of 171,940 bytes |
| Validation errors | 0 |
| Readback | 3,686,400 bytes, 921,600 non-zero, checksum `45748149181973379`, solid black; native and JavaScriptCore match |
| Setup decode / create / total | 2.23-2.39 / 260-281 / 263-283 ms |
| Warm decode | 0.084 ms median, 0.106-0.109 p95, 58 ns/call |
| Record CPU | 5.79-11.03 ms median; p95 6.69-15.06 |
| Record only | 5.71-10.94 ms |
| Queue submit | 0.26-0.34 ms |
| `wgpuQueueOnSubmittedWorkDone` wait | 3.21-4.32 ms |
| Readback map and count | 3.96-4.03 ms |

The first run after the install has a record CPU of 11.03 ms; the next two runs are 6.11 and
5.79 ms. Two runs cannot separate a first-run shader-cache cost from scheduling or heat. The
8 ms Android budget is for the whole frame, so the warm record path is inside it and the first
run is not. The record path excludes the JavaScript replay and the binding's JavaScript-side
work.

### Phone against the emulator and the iPad

| Figure | Emulator, SwiftShader Vulkan | S24+, Xclipse 940 Vulkan | iPad Pro 11-inch, Metal |
| --- | ---: | ---: | ---: |
| Warm decode, median | 0.081-0.086 ms | 0.084 ms | 0.068 ms |
| Record CPU, median | 1.54-1.66 ms | 5.79-11.03 ms | 1.920 ms |
| Queue submit | 0.28-0.29 ms | 0.26-0.34 ms | 0.551 ms |
| Queue wait | 22.1-23.6 ms | 3.21-4.32 ms | 4.525 ms |
| Readback non-zero bytes | 921,600 | 921,600 | 0 |
| Readback checksum | `45748149181973379` | `45748149181973379` | `11929556525502169987` |

The native decode is the same on the emulator and the phone: 0.081-0.086 ms and 0.084 ms for
1,455 calls. The phone's record CPU is 3.0-5.7 times the iPad's and 3.5-7.2 times the emulator's,
with the first run after the install at the high end. The submit is lower than the iPad's, and
the queue wait is in the iPad's range and five to seven times lower than SwiftShader's. The iPad
runs JavaScriptCore interpreted and the phone runs its default JIT, but the decode and record
figures come from native code, so that runtime difference does not explain the record gap. The
gap is in the native command path: the phone's CPU and Vulkan driver against the host CPU and
the iPad's Metal path.

The lit resolve checksum is identical on the emulator, the phone and the iOS simulator, and it is
the checksum of solid black. The iPad read only the final texture, which is all zeros
(`11929556525502169987`). No device has read back a picture with content from this frame. The
queue waits above therefore time the submitted commands, not a drawn frame. The decode, record and
submit figures are processor times, and they stand.

### Record cost breakdown, one instrumented pass

A temporary instrumented build timed each recorded call by op group, cached the six frame bind
groups after the first frame, skipped the frame uploads, and set Dawn's `skip_validation` toggle.
The frame counts, readback and checksum did not change, so the committed evidence remains the
uninstrumented run. The phone was not under thermal control: the record median moved between
3.1 and 14.0 ms across launches. The phase shares below come from one stable run; the variants
are medians of three interleaved rounds.

Stable run on the S24+, per frame:

| Phase | ms | Share |
| --- | ---: | ---: |
| `EnsureRenderPass` inside `setPipeline` (lazy pass begin and attachments) | 2.71 | 47% |
| `setPipeline` outside that call | 0.01 | <1% |
| `setBindGroup` | 1.42 | 25% |
| buffer and texture copies | 0.55 | 10% |
| uploads | 0.38 | 7% |
| `createBindGroup` (six per frame) | 0.16 | 3% |
| pass begin and end outside `EnsureRenderPass` | 0.16 | 3% |
| draws | 0.17 | 3% |
| `setVertexBuffer` | 0.13 | 2% |
| dispatches | 0.02 | <1% |
| other | 0.01 | <1% |
| Total | 5.72 | |

The `setPipeline` op carries the lazy render-pass begin, so the pass cost appears under it. The
five render passes therefore cost about 0.54 ms each on this Vulkan driver. The pipeline bind
itself is negligible.

Variant medians over three interleaved rounds (same run):

| Variant | Record CPU, median |
| --- | ---: |
| Normal frame | 7.40 ms |
| Six frame bind groups created once and reused | 7.56 ms |
| Frame uploads skipped | 6.01 ms |

The bind-group cache does not help: the six creates cost 0.16 ms a frame, inside the run noise,
so per-frame bind group creation on Vulkan is not the gap. The no-upload variant saves 0-1.4 ms
across runs (1.4 ms here, 0 ms in a cooler run); the queue writes and their staging cost a
little, but they are secondary.

Dawn validation is on in this build: the first run's `CompositeAlphaMode_Opaque` rejection was a
Dawn validation error. The archive contains the `skip_validation` toggle, and the app ran with it
on the device (`skipValidation=1`). The record was 3.40 ms against 3.13-3.30 ms in the normal
runs, and the phase total was higher, not lower; validation is not the gap. Keep it on.

The 11.03 ms first run is a warm-up outlier. The instrumented first run after install was
14.0 ms; later runs were 6.11 and 5.79 ms (committed), and 3.1-4.0 ms (instrumented, cooler).
Setup create stayed at 252-281 ms in every run, so the first-run record spike is not shader
compilation; it is device, driver or CPU warm-up. The later runs decide.

Recommendation:

1. The largest record cost is beginning five render passes on the phone's Vulkan driver (2.71 ms
   a frame). A production binding should keep the pass count low, cache attachment views, and
   instrument `beginRenderPass` separately from `setPipeline`. It is not a bind group problem.
2. `setBindGroup` is the second cost (1.42 ms for 164 calls). Group sets, use dynamic offsets, or
   bind fewer distinct groups where the API allows.
3. Caching the six frame bind groups is not worth changing: their creation is 0.16 ms a frame.
4. Batch uploads into fewer writes or a staging ring if the budget is tight; they are worth
   0-1.4 ms, not the main gap.
5. Keep Dawn validation on; the toggle does not pay for itself.
6. Control the phone's thermal and DVFS state for future phone figures. The same APK moved
   between 3.1 and 14.0 ms.

### Pass-cache and bind-group test

An opt-in `optimize` mode caches the render pass attachment views and the whole pass descriptor,
so the lazy `EnsureRenderPass` no longer rebuilds them each frame. The default mode is unchanged.
`OPTIMIZE=1` runs the optimized frame; `ANALYSIS=1` runs the phase breakdown and three
interleaved baseline/optimized rounds.

Two runs per device; the S24+ battery stayed at 29.8-30.3 C with thermal status 0. There is no
root and `cmd power set-fixed-performance-mode-enabled` had no effect, so the same sequence ran
twice and the spread is reported.

| Figure | Emulator, SwiftShader | S24+, Xclipse 940 |
| --- | ---: | ---: |
| Default record CPU, committed runs | 1.54-1.66 ms | 5.79-11.03 ms |
| Optimized record CPU, main frame | 0.91-0.92 ms | 1.19-1.58 ms |
| Analysis baseline median | 1.63-1.79 ms | 5.88-9.16 ms |
| Analysis optimized median | 0.99 ms | 2.57-3.23 ms |
| Pass-begin phase, before | 0.65-1.11 ms | 1.51-1.71 ms |
| Pass-begin phase, after | 0.02 ms | 0.035-0.042 ms |
| `setBindGroup` phase, before | 0.34 ms | 1.09-1.15 ms |
| `setBindGroup` phase, after | 0.34 ms | 1.26-1.47 ms |
| Record reduction | 44-45% | 45-57% |

The pass cache removes the whole pass-begin cost. The optimized medians are stable (phone
2.54-3.27 ms) while the baseline medians vary with heat (4.52-7.52 ms). The readback is the same
solid black (`45748149181973379`), so it cannot show that the cache keeps the picture.

The setBindGroup slice tested the three candidates. Grouping and dedupe skipped only 6 of the
162 render `setBindGroup` calls a frame (3.7%): consecutive calls rarely repeat the same group
with the same offsets, and the phase did not fall. Dynamic offsets cannot reduce the count,
because a changing offset set still needs one `setBindGroup` per draw. A pre-recorded command
buffer is one-shot in WebGPU: Dawn rejected the second submit with
`[CommandBuffer] cannot be submitted more than once` and 11 validation errors, so that variant
was reverted.

Render bundles are the reusable form and they work. The render-pass commands are recorded into
one bundle per pass on the first frame; later frames begin the pass and execute the bundle. The
bundles cover `setPipeline`, `setBindGroup`, `setVertexBuffer`, `setIndexBuffer` and the draws;
the two compute passes stay direct. The frame's six bind group creates are skipped once the
bundles hold them.

| Figure | Emulator, SwiftShader | S24+, Xclipse 940 |
| --- | ---: | ---: |
| Bundle record, main frame | 0.67-0.72 ms | 0.65 ms |
| Bundle record, analysis run | 1.14-1.16 ms | 1.57-1.78 ms |
| `setBindGroup` phase, pass cache | 0.33-0.39 ms | 1.04-1.55 ms |
| `setBindGroup` phase, bundles | 0.019-0.026 ms | 0.015-0.037 ms |
| `createBindGroup` phase, bundles | 0.001 ms | 0.001 ms |
| Recorded draws | 614 | 614 |
| Readback checksum | `45748149181973379` | `45748149181973379` |

The `setBindGroup` share falls from 25-29% of the baseline record and 48-52% of the pass-cache
record to about 2% with bundles. The bundle record is 0.65-0.72 ms in the main frame and
1.14-1.78 ms in the hotter analysis sequence. The readback is the same solid black, so the
bundles' picture is not checked.

Against the 8 ms budget: the bundle record 0.65-1.78 ms plus the S24+ JIT replay 0.515 ms and
the Creek-sized scene 0.119-0.173 ms is about 1.3-2.5 ms. With the no-JIT replay 1.146 ms and
the Creek-sized no-JIT scene 0.866-1.25 ms it is about 2.7-4.2 ms. The conservative device scene
stress 2.205-2.639 ms gives 3.4-5.0 ms. All are inside 8 ms. The Creek scene figure is an
extrapolated estimate, not a device measurement.

Evidence: the optimized folders listed above, plus
`dawn-android-spike/evidence/emulator-bundles/`,
`dawn-android-spike/evidence/s24plus-bundles/` and
`dawn-android-spike/evidence/s24plus-bundles-run2/`. The default evidence folders are unchanged.
The second S24+ bundle run at 29.6 C recorded 0.70 ms main and 1.74 ms in the analysis, with
the `setBindGroup` phase at 0.030 ms; the first recorded 0.65 ms main and 1.57-1.78 ms.

Recommendation:

1. Adopt the pass-view and pass-descriptor cache in the binding path. It makes the phone record
   stable and removes the pass-begin cost.
2. Adopt render bundles for a steady frame, as `BUNDLES=1` does. They remove the per-frame
   `setBindGroup`, pipeline and draw encoding. A frame whose draw list or bind groups change must
   re-record its bundles or fall back to the direct path; compute passes stay direct.
3. Do not add the bind-group dedupe or command-buffer pre-recording; both failed to help or are
   invalid.
4. Keep the modes opt-in; the default run and its evidence stay as they are.

### Next

1. Find why the lit result is black and the final texture is empty, then read back the final target,
   the frame that the engine would present. Compare it with a browser's picture of the same frame,
   because a check for non-zero bytes passes on solid black.
2. Carry the real pass attachment state from the object run in the packed trace, so no synthetic
   colour target is needed.
3. Then connect this decoder to the real binding path: JavaScriptCore objects that carry the
   trace's handle ids, validation, and the asynchronous map and pipeline callbacks.
