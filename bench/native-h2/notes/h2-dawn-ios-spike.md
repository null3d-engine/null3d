# H2 Dawn iOS simulator spike

Status: milestone 1 passed. Milestone 2 first slice measured: the packed
decoder consumes the steady frame exactly, and the handle table maps numeric
ids to native resources. The triangle path still passes. Date: 2026-12-02.
The repeatable build is in `../dawn-spike/`. No benchmark app or result was
changed. This is the first spike step in
[h2-native-binding-options](h2-native-binding-options.md), section 5.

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
| Cold build, empty cache | 3.54 s including 10.5 MB of downloads |
| Warm build | 1.84 s |
| Run and evidence collection | 8.67 s |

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
/usr/bin/time -p bash scripts/build.sh   # real 3.54 s
/usr/bin/time -p bash scripts/build.sh   # real 1.84 s
```

The build target is `arm64-apple-ios16.0-simulator` on Apple Silicon and
`x86_64-apple-ios16.0-simulator` on Intel, using the Xcode 27.1 iPhoneSimulator
SDK. The compile uses `-std=c++20 -fobjc-arc -O2 -gline-tables-only` and
`-Wl,-dead_strip`. The app binary is 7,409,184 bytes. The link prints one
warning, `ignoring duplicate libraries: '-lc++'`, because the archive carries
its own `-lc++` autolink directive; it is harmless.

The first build's download took most of the 3.5 seconds. The archive
extraction, the trace capture and the link finish in under two seconds when the
cache is warm. No CMake or Ninja build is needed.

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
   the milestone 1 runs. The uncaptured-error callback and the device-lost
   callback are installed, so a validation failure would be logged and would
   fail the run script. The milestone 2 section records the one device loss the
   comparison sampler caused.

There was no build blocker. The prebuilt archive removed the 20-minute Dawn
build and the CMake iOS toolchain work from the critical path.

## Repeat the evidence

```bash
cd bench/native-h2/dawn-spike
node tools/capture-trace.cjs
bash scripts/build.sh
bash scripts/run-simulator.sh
```

The build script captures the trace itself when the replay bundle is present.
The run script boots the first available simulator named `iPhone 17`, installs,
launches, waits six seconds, writes `build/evidence/` and exits non-zero when a
check fails. The checks are: setup succeeded, no error line, the readback found
both triangle colours, `validationErrors=0`, `lastResult=3`, all 120 frames
drew, the summary says `readback=ok`, the screenshot contains both colours, the
decoder setup and frame checks pass, the per-frame field and byte counts match
the bundle, and the JavaScript handle probe resolves one id and rejects an
invalid one. Overrides: `H2_SIM_DEVICE`, `H2_SIM_UDID`, `H2_DAWN_CACHE`,
`H2_DAWN_BASE_URL`.

The last recorded run is in `build/evidence/` (ignored by git):

```
H2SPIKE_SUMMARY: frames=120 jsCalls=120 lastResult=3 validationErrors=0 readback=ok
H2SPIKE_READBACK: width=1206 height=2622 orange=44474 cyan=30574 nonClear=495194 \
  checksum=6451936497190936020 ppm=written ok=1
screenshot width=1206 height=2622 orange=44469 cyan=30575 nonBackground=501758
H2DECODE_SUMMARY: ok=1 coldMs=0.307 warmMedianMs=0.132 warmCallNs=98.9 \
  setupCalls=117 frameCalls=1455
```

## Milestone 2, first slice: handle table and packed decoder

The app now replays the real steady frame through a native packed decoder after
the triangle. The decoder reads every field, checks word 0 and the payload
length, counts fields and bytes, and resolves resource references against a
handle table. The triangle path is unchanged and still passes.

### What was added

- `src/H2HandleTable.h/.mm`: numeric ids map to live `WGPUBuffer`,
  `WGPUTexture`, `WGPUSampler`, `WGPUBindGroupLayout` and
  `WGPUShaderModule` objects, or to stand-in records with the same readable
  fields. The table owns and releases the native resources.
- `src/H2PackedDecoder.h/.mm`: decoders for every op in the schema, including
  nested bind group entries, render pipeline arrays, pass attachments, optional
  presence words, strings, f64 pairs and data samples. Each call checks
  `words[0] == op` and `at == 2 + words[1]`.
- `tools/capture-trace.cjs`: captures the setup list and one steady frame from
  `bench/native-h2/replay/replay-bench.js` without changing the bundle. The
  tool runs the bundle twice and rejects a frame that does not repeat.
- The app loads `h2-steady-frame.trace`, replays the setup once, replays one
  cold frame, then 30 warm-up and 300 measured frames, three times.

The trace is 89,168 bytes, SHA-256
`cb76cfccc0a8207881c9d2555a238a7cbe81016f9737941eab98b887dd222326`. It holds
117 setup calls and 1,455 frame calls. The cold first frame makes 1,464 calls
because it lazily creates nine buffers; the capture takes its setup from the
cold run and its frame from a run after five warm-ups, where the frame is
1,455 calls and 54,876 bytes.

`workload.json` lists 1,425 replay commands, not 1,455 GPU calls. A replay
command can issue more than one hooked GPU call, and the per-method counts in
the result are the 1,455 mix. The trace uses the measured mix, and the decoder's
per-op counts match it exactly:

```
4=6 12=1 20=1 21=13 22=2 30=5 31=2 32=10 33=1 36=1 37=1 40=7 41=162
42=604 43=6 44=2 45=2 46=1 47=605 48=8 50=5 60=2 61=2 62=4 63=2
```

### Decode cost

iPhone 17 simulator, iOS 27.0, host JIT. Six runs; medians of the six, with
the range in brackets. Each warm figure is 900 measured frames (3 × 300) after
30 warm-ups per repeat.

| Figure | Value |
| --- | ---: |
| Setup decode, 117 calls | 0.25 ms (0.20–0.41) |
| Setup resource creation, 37 native resources | 1.87 ms (1.67–2.56) |
| Cold frame, first frame | 0.30 ms (0.18–0.41) |
| Cold per call | 203 ns (122–279) |
| Warm frame median | 0.13 ms (0.116–0.141) |
| Warm frame p95 | 0.15 ms |
| Warm per call | 92 ns (82–100) |
| Calls per frame | 1,455 |
| Fields per frame | 9,647 |
| Packed bytes per frame | 54,876 |
| Word 0, payload, overflow, unknown-op errors | 0 |

The setup decode excludes the GPU create calls, which are timed separately.
The setup creation includes 20 buffers, 14 textures, two samplers and one
shader module.

### Beside the existing proxies

| Mode | ms/frame | What it includes |
| --- | ---: | --- |
| `nativeObjects`, existing simulator result | 0.463 | JS replay, proxy, and JS object field reads |
| `nativePacked`, existing simulator result | 0.456 | JS replay, proxy, JS pack and JS field reads |
| This decoder, cold | 0.29 | Native decode only, first frame |
| This decoder, warm | 0.13 | Native decode only, descriptor-keyed handle lookup |

These are not like-for-like. The existing proxies include the JavaScript replay
and the pack or read; this decoder includes neither, and it does not record
WebGPU commands. It is the native decode component that a real binding adds to
the replay, not the whole binding. The full JS pack plus replay plus native
decode is not measured in this slice.

### Resource coverage

The setup creates 117 handles: 37 native and 80 stand-ins.

| Created in setup | Count | Native |
| --- | ---: | --- |
| Buffers | 20 | 20 |
| Textures | 14 | 14 |
| Samplers | 3 | 2 |
| Shader module | 1 | 1 |
| Bind group layouts | 59 | 0 |
| Pipeline layouts | 9 | 0 |
| Render pipelines | 7 | 0 |
| Compute pipeline | 1 | 0 |
| Bind groups | 3 | 0 |

The layouts, pipeline layouts, pipelines and bind groups are stand-ins. The
packed descriptor carries no layout handle, no shader module handle and no
resource handle, and its bind group layout entries have no kind word, so the
entry kinds cannot be rebuilt reliably. The one sampler without a native
counterpart is the comparison sampler, below.

The handle table itself works. A JavaScript call to
`__h2HandleProbe(78)` returned the size of the native buffer with that id
(98,304 bytes), and an invalid id returned `-1`. The probe is a synthetic
check; no benchmark path carries an id yet.

Per frame, the decoder resolves resource references only by the descriptor
fields in the payload:

| Reference kind | Per frame | Unique | Ambiguous | None |
| --- | ---: | ---: | ---: | ---: |
| Buffer | 695 | 46 | 633 | 16 |
| Texture | 64 | 34 | 30 | 0 |
| Sampler | 18 | 0 | 18 | 0 |
| Pipeline | 9 | 3 | 6 | 0 |
| Bind group | 164 | 0 | 164 | 0 |

The frame also creates 14 objects per frame (six bind groups, one command
encoder, five render passes, two compute passes); they are counted and not
added to the table because the payload has no ids.

This is the main finding of the slice. The packed schema carries descriptor
fields, not handles. A pack of size, usage, label, width and format cannot
identify one of several identical resources. A real binding needs one handle
word per resource slot, and a create-result id from each create op. Without
them, the decoder can validate and measure the field read but cannot drive
WebGPU calls.

### Errors and workarounds

1. **The first setup run lost the device on the comparison sampler.** The log
   showed `H2SPIKE_DEVICE_LOST: reason=1 message=Sampler compare function
   (CompareFunction::GreaterEqual) not supported. Compare functions are
   disabled with the Metal backend.` Dawn enables its
   `metal_disable_sampler_compare` toggle because the simulator's Metal device
   reports a GPU family before A9. Workaround: the decoder keeps a stand-in for
   a sampler with a compare function and leaves the device alive. A phone with
   an A9 or later GPU should create it; this slice could not test that.
2. **The first frame is not the steady frame.** It made 1,464 calls and 55,032
   packed bytes because it lazily created nine buffers. Using it would
   overstate the steady frame. The capture now takes the setup from the cold run
   and the frame after five warm-ups, and rejects a capture whose frame does
   not repeat.
3. **The trace header was written with the op and payload count twice.** The
   decoder rejected the second copy as a truncated payload. The trace now
   stores only the packed view per call; the file is smaller and the decoder
   reads word 0 and word 1 as the bundle does.

### What the next slice must do

1. Add a create-result id to every create op and one handle word to every
   resource slot in the packed ABI. Re-capture the trace with ids, replace the
   descriptor matching with an id lookup, and check that every reference
   resolves to exactly one live handle.
2. Add the bind group layout entry kind (or enough defaulted fields) so the 59
   layouts can be created natively, then create pipeline layouts, pipelines and
   bind groups from their ids.
3. Record the steady frame's real WebGPU commands and submit them. The decode
   cost is now known; the next measurement is the resource and command path
   that this slice omits.
4. Test the comparison sampler on a phone. The simulator cannot create it.

The remaining estimate is 2.5–4 weeks for one engineer, covering the handle ABI
and real resource path (about two weeks) and command recording and measurement
(about one to two weeks). Android remains 3–4 weeks after that.


## Time to milestone 2

The first slice is complete. The remaining estimate is 2.5–4 weeks for one
engineer: about two weeks for handle ids in the packed ABI, native layouts,
pipelines and bind groups, and the resource path, then one to two weeks for
recording the steady frame's real WebGPU commands, submitting it and measuring
the full binding. Android remains 3–4 weeks after that.

The largest risks are the missing handle words, which are a schema change
rather than GPU work, the bind group and pipeline construction that the payload
does not yet identify, and the async readback bridge. The pinned prebuilt
settles the simulator platform and binary-size risk; a device slice and a
release strip are still unmeasured.
