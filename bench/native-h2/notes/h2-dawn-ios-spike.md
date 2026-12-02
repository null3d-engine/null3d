# H2 Dawn iOS simulator spike

Status: milestone 1 of the first spike in
[h2-native-binding-options](h2-native-binding-options.md) (section 5). Date:
2026-12-02. The triangle presents and the readback proves it. The repeatable
build is in `../dawn-spike/`. No benchmark app or result was changed.

## Result

| Item | Result |
| --- | --- |
| Dawn initialises in the iOS simulator | Yes, Metal adapter |
| Adapter backend | Metal (enum value 5), not Vulkan |
| Surface | `CAMetalLayer`, BGRA8Unorm, 1206 × 2622 |
| Draw | `draw(3)` inside a JavaScriptCore C callback, 120 frames |
| Validation errors | 0 |
| Readback | Orange 44,474 px, cyan 30,574 px; PPM written |
| Screenshot | Orange 44,469 px, cyan 30,575 px; same 1206 × 2622 frame |
| JavaScript result | `lastResult=3`, 120 calls, 120 drawn frames |
| Cold build, empty cache | 3.97 s including 10.5 MB of downloads |
| Warm build | 1.10 s |
| Run and evidence collection | 7.62 s |

The readback and the screenshot count the same triangle to within five pixels
per colour. That is the proof that the frame copied from the surface is the
frame presented to the screen.

## Dawn source and pin

The spike does not build Dawn. It uses the prebuilt simulator archive that
`react-native-webgpu` publishes for its own iOS app, pinned by that package's
`binaries.json`.

| Item | Value |
| --- | --- |
| Package | `react-native-webgpu@0.27.0` |
| Release tag | `binaries-158.1.0` |
| Dawn revision | `1716e88cc9e58398fab5d4473f7f2e858667b677` |
| Dawn repository | `https://dawn.googlesource.com/dawn.git` |
| Dawn version in headers | 1.2026101200 (`DAWN_MAJOR_VERSION` 1, `DAWN_MINOR_VERSION` 2026101200) |
| Library asset | `dawn-apple-iphonesimulator.zip`, 10,355,986 bytes |
| Library SHA-256 | `6dbd06127709c7bc2f291f624943386642c86507a10c51f978ccacbacd8b2073` |
| Headers asset | `dawn-headers.zip`, 150,497 bytes |
| Headers SHA-256 | `52306f91ada60f507924ae2b377423b4630ba2610f6921771026831d1dcd7ee6` |
| Archive member | `libwebgpu_dawn.a`, 44,280,104 bytes |
| Architectures | `arm64` and `x86_64` simulator slices |
| Minimum deployment target | iOS 15.1 |
| Download base | `https://github.com/wcandillon/react-native-skia/releases/download/binaries-158.1.0` |

The release lives under the `react-native-skia` repository because the two
projects share one binary cache and release. The package's preparation script
uses that base URL and the same hashes.

The archive contains the Metal and null backends only. A thinned `arm64`
archive has `MetalBackend.mm.o` and `NullBackend.cpp.o` and no Vulkan, D3D or
OpenGL backend objects. The runtime log confirms `backend=5` (Metal).

This is not vanilla upstream Dawn. The pin applies three patches from the
manifest: `metal-platforms.patch`, `metal-suspend-submissions-in-background.patch`
and `vulkan-fifo-three-images-android.patch`. The first two affect the Metal
archive. Reproducing against upstream Dawn must either apply those patches or
accept the behavioural difference.

The cache lives at `~/Library/Caches/h2-dawn/binaries-158.1.0`. It is not
vendored in git. `scripts/fetch-dawn.sh` verifies both ZIP files before
extracting and writes a marker after extraction.

## Build

The app has no Xcode project. The script compiles three Objective-C++ files,
links the static archive and every framework the app uses, assembles the
bundle, and signs it ad hoc:

```bash
cd bench/native-h2/dawn-spike
bash scripts/build.sh
```

The command under test, from an empty cache:

```bash
rm -rf ~/Library/Caches/h2-dawn/binaries-158.1.0
/usr/bin/time -p bash scripts/build.sh   # real 3.97 s
/usr/bin/time -p bash scripts/build.sh   # real 1.10 s
```

The build target is `arm64-apple-ios16.0-simulator` on Apple Silicon and
`x86_64-apple-ios16.0-simulator` on Intel, using the Xcode 27.1 iPhoneSimulator
SDK. The compile uses `-std=c++20 -fobjc-arc -O2 -gline-tables-only` and
`-Wl,-dead_strip`. The app binary is 7,329,584 bytes. The link prints one
warning, `ignoring duplicate libraries: '-lc++'`, because the archive carries
its own `-lc++` autolink directive; it is harmless.

The first build's download took most of the four seconds on this network. The
archive extraction and the link finish in about one second when the cache is
warm. No CMake or Ninja build is needed.

## App and surface path

```
UIApplicationMain
  AppDelegate
    SceneDelegate
      TriangleViewController
        MetalView (+layerClass = CAMetalLayer, drawableSize 1206 x 2622)
          H2DawnRenderer
```

`H2DawnRenderer -startWithLayer:error:` performs this sequence:

1. `wgpuCreateInstance` with an empty instance descriptor.
2. `wgpuInstanceCreateSurface` with `WGPUSurfaceSourceMetalLayer`; the chain
   `sType` is `WGPUSType_SurfaceSourceMetalLayer` and `layer` is the
   `CAMetalLayer`.
3. `wgpuInstanceRequestAdapter` with `featureLevel = Core`,
   `backendType = Metal` and `compatibleSurface = surface`.
4. `wgpuAdapterRequestDevice`, with an uncaptured-error callback and a
   device-lost callback.
5. `wgpuSurfaceGetCapabilities`; the simulator reports usages `0x17`
   (copy source, copy destination, texture binding, render attachment), three
   formats and three present modes.
6. `wgpuSurfaceConfigure` with BGRA8Unorm, `RenderAttachment | CopySrc`,
   1206 × 2622, `Fifo` and `Opaque`.
7. Create the WGSL shader module, bind group layout, pipeline layout and render
   pipeline. The shader has a 16-byte uniform with the rotation angle, and a
   vertex layout of position `float32x2` plus colour `float32x3`.
8. Create the vertex buffer, uniform buffer and bind group, then upload the
   three vertices.

Each display-link tick evaluates `globalThis.__h2RunFrame()`. The JavaScript
calls `__h2Draw(angle, frameIndex)`. The callback then:

1. `wgpuSurfaceGetCurrentTexture`.
2. `wgpuQueueWriteBuffer` writes the JavaScript angle into the uniform buffer.
3. Begin a render pass with a dark clear, set the pipeline, bind group and
   vertex buffer, and call `wgpuRenderPassEncoderDraw(3, 1, 0, 0)`.
4. On frame 10, copy the surface texture to a readback buffer with
   `wgpuCommandEncoderCopyTextureToBuffer`.
5. `wgpuQueueSubmit`, `wgpuSurfacePresent`, release the view and texture, and
   `wgpuInstanceProcessEvents`.
6. On frame 10, `wgpuBufferMapAsync`, pump events, count the triangle colours,
   write `readback.ppm`, unmap and release.

The JavaScript context is a plain in-process `JSContext` on the main thread.
The simulator uses the host JIT; this spike makes no timing claim.

## JavaScriptCore callback shape

The host installs one C function with the C API, not a block:

```objc
JSStringRef name = JSStringCreateWithUTF8CString("__h2Draw");
JSObjectRef function = JSObjectMakeFunctionWithCallback(context, name, DrawCallback);
JSObjectSetProperty(context, JSContextGetGlobalObject(context), name,
                    function, kJSPropertyAttributeNone, nullptr);
```

The callback has the C signature:

```c
JSValueRef DrawCallback(JSContextRef context, JSObjectRef function,
                        JSObjectRef thisObject, size_t argumentCount,
                        const JSValueRef arguments[], JSValueRef *exception);
```

It reads two numbers with `JSValueToNumber`: the rotation angle in radians and
the frame index. It returns `3` when the frame presented and `-1` on a frame
error. The app evaluates this script once:

```js
globalThis.__h2RunFrame = function () {
  var angle = 0.35 + Math.min(frameIndex, 30) * 0.01;
  return __h2Draw(angle, frameIndex);
};
```

The measured log shows `call=1 result=3 drawn=1` and `call=120 result=3
drawn=120`.

## What the triangle proves

- Dawn's Metal backend builds for the simulator and runs without Vulkan.
- A `CAMetalLayer` surface can be created and configured from the WebGPU C API.
- Tint accepts the WGSL source and Dawn creates the pipeline.
- The bind group, uniform buffer and vertex buffer paths work.
- JavaScript numbers cross into the uniform buffer: the triangle's tilt is
  computed from the angle that JavaScript passes.
- Dawn reports no validation errors over 120 frames.
- The surface texture can be copied and mapped, and the copy matches the
  screenshot. This is the readback proof required by the spike.

What it does not prove: the benchmark's setup list, the steady frame, compute
passes, indirect draws, six bind groups, the async promise bridge, external
images, device loss handling, phone behaviour, or App Store signing.

## Errors and workarounds

1. **The draw callback ran but did nothing.** The first run logged
   `jsCalls=120`, `frames=0`, `lastResult=nan` and no readback. The callback's
   only silent early return is a null-state guard, and the device was set, so
   the state lookup with `JSObjectGetPrivate` had returned null. JavaScriptCore
   does not keep host private data on a function created by
   `JSObjectMakeFunctionWithCallback`. Workaround: a file-scope
   `RendererState *` for the app's single renderer. A production binding should
   use an explicit handle table or a per-context state, not a global.
2. **The surface rendered at 1×.** The first run read
   `contentScaleFactor` as 1.0, configured 402 × 874 and was upscaled by the
   display; the screenshot was 1206 × 2622. The fix reads the scale from
   `UIScreen.mainScreen.scale` in `layoutSubviews` and sets
   `contentScaleFactor`; the surface is now 1206 × 2622 and the screenshot and
   readback share one size.
3. **Duplicate `-lc++` warning.** The pinned archive carries an autolink
   directive for the C++ runtime and the build script also passes `-lc++`. The
   linker ignores the duplicate. No action needed.
4. **No Dawn validation, device-lost or surface-status errors** appeared in
   any run. The uncaptured-error callback and the device-lost callback are
   installed, so a validation failure would be logged and would fail the run
   script.

There was no build blocker. The prebuilt archive removed the 20-minute Dawn
build and the CMake iOS toolchain work from the critical path.

## Repeat the evidence

```bash
cd bench/native-h2/dawn-spike
bash scripts/build.sh
bash scripts/run-simulator.sh
```

The run script boots the first available simulator named `iPhone 17`,
installs, launches, waits five seconds, writes `build/evidence/` and exits
non-zero when a check fails. The checks are: setup succeeded, no error line,
the readback found both triangle colours, `validationErrors=0`,
`lastResult=3`, all 120 frames drew, the summary says `readback=ok`, and the
screenshot contains both colours. Overrides: `H2_SIM_DEVICE`, `H2_SIM_UDID`,
`H2_DAWN_CACHE`, `H2_DAWN_BASE_URL`.

The last recorded run is in `build/evidence/` (ignored by git):

```
H2SPIKE_SUMMARY: frames=120 jsCalls=120 lastResult=3 validationErrors=0 readback=ok
H2SPIKE_READBACK: width=1206 height=2622 orange=44474 cyan=30574 nonClear=495194 \
  checksum=6451936497190936020 ppm=written ok=1
screenshot width=1206 height=2622 orange=44469 cyan=30575 nonBackground=501758
```

## Time to milestone 2

Milestone 2 is the existing benchmark's setup list and one steady frame on the
Dawn device instead of the mock, on an iPhone. The spike roughly halves the
first estimate's platform risk: Dawn is built, the surface and swapchain work,
the event pump and readback work, and the JavaScriptCore C callback shape is
proven. What remains is the binding's breadth, not its platform.

The options note's 3–5 weeks for this step still holds. A practical breakdown
for one engineer:

| Week | Work |
| --- | --- |
| 1 | Handle table and JavaScript object wrappers; descriptor decoding for the 41 descriptor-bearing calls per frame; device and queue plumbing |
| 2 | Buffers, textures, samplers, shader modules, pipelines; the six bind groups with 114 entries; the five render passes and two compute passes |
| 3 | The benchmark's setup list; Tint translation of the full shader set; uploads, copies and the two read maps per frame; the async and promise bridge |
| 4 | Run the steady frame, measure the 1,455 calls and the 614 draws, fix validation and performance issues |
| Next | Repeat on an iPhone, then Android with Dawn Vulkan (3–4 weeks) |

The largest risks are the descriptor and bind-group surface and the async
promise bridge, not the GPU platform. The pinned prebuilt also settles the
binary-size question for the simulator at 7.0 MiB of app binary; a device slice
and a release strip are still unmeasured.
