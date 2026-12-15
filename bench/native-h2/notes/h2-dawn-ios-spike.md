# H2 Dawn iOS simulator spike

The H2 native spike records and submits a steady frame in the iOS simulator
with zero validation errors. The packed ABI carries handle ids and the real
upload bytes; every resource reference resolves by id; the setup creates the
real layouts and the seven render pipelines from the engine's generated WGSL;
a JavaScriptCore callback maps and reads the recorded frame's scene target. That
target reads back solid black, and the final texture all zeros, so the spike
shows that the commands run and not what they draw. The triangle path still
passes. This is the first spike step in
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
| Cold build, empty cache | 4.20 s including 10.5 MB of downloads |
| Warm build | 2.20 s |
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
/usr/bin/time -p bash scripts/build.sh   # real 4.20 s
/usr/bin/time -p bash scripts/build.sh   # real 2.20 s
```

The build target is `arm64-apple-ios16.0-simulator` on Apple Silicon and
`x86_64-apple-ios16.0-simulator` on Intel, using the Xcode 27.1 iPhoneSimulator
SDK. The compile uses `-std=c++20 -fobjc-arc -O2 -gline-tables-only` and
`-Wl,-dead_strip`. The app binary is 7,433,168 bytes. The link prints one
warning, `ignoring duplicate libraries: '-lc++'`, because the archive carries
its own `-lc++` autolink directive; it is harmless.

The first build's download took most of the 4.2 seconds. The archive
extraction, the trace capture and the link finish in about two seconds when the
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
H2DECODE_SUMMARY: ok=1 coldMs=0.031 warmMedianMs=0.029 warmCallNs=23.3 \
  setupCalls=7403 frameCalls=1455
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


## Milestone 2, second slice: handle ids and real bind groups

The trace now carries a handle list for every call. The decoder resolves every
resource slot by id, creates the real bind group layouts, pipeline layouts, the
compute pipeline and the bind groups, and keeps the 1,455-call steady frame.

### ABI v3

The v2 packed field layout is unchanged. A handle list and an auxiliary list
follow each packed view:

| Record | Contents |
| --- | --- |
| Header | `H2PT`, version 3, setup calls, frame calls, total calls, packed fields per frame (9,647), packed bytes per frame (54,876), handle words |
| Call | packed view (`op`, payload word count, payload), handle count, handles, aux count, aux |
| Create buffer/texture/sampler/shader module | result id |
| Create bind group | result id, layout id, one resource id per entry |
| Create bind group layout | result id; aux has one kind per entry: 0 buffer, 1 texture, 2 sampler, 3 storage texture, 4 unknown |
| Create pipeline layout | result id, one bind group layout id per layout |
| Create render pipeline | result id, layout id, vertex module id, fragment module id (0 if absent) |
| Create compute pipeline | result id, layout id, module id |
| Write, copy, set and draw-indirect ops | one resource id per slot, in payload order |
| Begin render pass | one view id per color attachment, depth view id, timestamp query id (0), occlusion query id (0) |
| Begin compute pass | timestamp query id (0) |
| Submit, execute bundles | one id per command buffer or bundle |

Ids are canonical and allocated in create order. The resource prefix is 7,403
calls: the 117-call setup list plus five warm-up frames (7,286 calls). The warm
frames are in the prefix because the steady frame reuses buffers they create;
without them 271 buffer references had no create id. The measured frame stays
at 1,455 calls.

Trace: version 3, 460,096 bytes, SHA-256
`a88a171ecd7ce31800cfff5950c78d0fc123b6562f9dac3abfa2288dadef0607`. The handle
assignment matched 90 objects to their create by descriptor fields, made one
synthetic id (a command buffer), and left 79 creates unbound: the mock returns
one shared object for every bind group layout and pipeline layout, and four
async render pipelines are created but never used.

### Cost beside the first slice

iPhone 17 simulator, iOS 27.0, host JIT. Three runs; medians with ranges. The
first slice's warm decode used descriptor matching; this one uses id lookup and
also creates six real bind groups per frame.

| Figure | First slice | ABI v3 |
| --- | ---: | ---: |
| Warm frame median | 0.13 ms (0.116–0.141) | 0.030 ms (0.026–0.037) |
| Warm per call | 92 ns (82–100) | 22 ns (18–26) |
| Warm p95 | 0.15 ms | 0.04 ms |
| Cold frame | 0.30 ms (0.18–0.41) | 0.063 ms (0.031–0.094) |
| Cold per call | 203 ns | 43 ns (21–65) |
| Setup decode | 0.25 ms for 117 calls | 6.1 ms for 7,403 prefix calls |
| Setup creation | 1.87 ms for 37 native resources | 9.6 ms for the prefix |
| Frame calls | 1,455 | 1,455 |
| Fields per frame | 9,647 | 9,647 |
| Packed bytes per frame | 54,876 | 54,876 |
| Record bytes per frame | - | 70,432 |

The record bytes per frame are the packed payload, 3,916 bytes of handle words
and 11,640 bytes of per-call headers: 28% more than the v2 payload. Simulator
load moves the warm median between 0.026 and 0.037 ms across runs. The "cold"
frame follows the five warm-up frames in the prefix, so it is the first measured
frame, not a cold decode.

The frame decode is about four times faster because each resource id is one
hash lookup, not a scan over descriptors. The frame figure includes the six
native bind group creations. The setup figures are not comparable: the v3
prefix includes five warm-up frames and creates 33 bind groups, 59 layouts,
nine pipeline layouts and a compute pipeline.

### Resolved resources

Per frame, every reference carries an id except two texture references.

| Kind | References | Unique | Wrong kind | No handle |
| --- | ---: | ---: | ---: | ---: |
| Buffer | 695 | 695 | 0 | 0 |
| Texture | 64 | 62 | 0 | 2 |
| Sampler | 18 | 18 | 0 | 0 |
| Pipeline | 9 | 9 | 0 | 0 |
| Bind group | 164 | 164 | 0 | 0 |
| Layout | 6 | 6 | 0 | 0 |

The two texture gaps are the only unresolved references. The next slice should
log the op for each and either carry the missing id or mark the slot optional.

### Created resources

| Created in the prefix | Count | Native |
| --- | ---: | --- |
| Bind group layouts | 59 | 59 |
| Pipeline layouts | 9 | 9 |
| Compute pipeline | 1 | 1 |
| Bind groups | 33 | 33 |
| Render pipelines | 7 | 0 |
| Comparison sampler | 1 | 1 |

The prefix creates 33 bind groups: three from the setup list and 30 from the
warm-up frames. The frame creates six bind groups per frame; all six are
native, none needs a generated layout, and none fails. The handle table holds
61 bind group layouts: the 59 created from the setup and two generated for
prefix bind groups whose entry shape did not match. The frame's six all match a
real layout.

The comparison sampler is real. The app chains a `WGPUDawnTogglesDescriptor`
on the instance and the device to disable Dawn's `metal_disable_sampler_compare`
workaround. The simulator's Metal device creates comparison samplers.
`compareSkips` is 0. A pre-A9 device should keep that toggle on.

The seven render pipelines are stand-ins. The replay bundle's shader module is
`@compute @workgroup_size(1) fn main() {}`; the render pipelines' `vs` and `fs`
entry points do not exist in it, so Dawn cannot create them. The next slice
needs the engine's real shader modules, or a generated shader with compatible
entry points, before the render pipeline path can be measured.

### Remaining blocker

The replay mock returns one shared object for every bind group layout and
pipeline layout. The object-mode identity therefore cannot tell two layouts
apart, and the trace's layout id is the first layout for many bind groups. The
decoder matches layouts by binding, kind and resource type, and generates a
layout when nothing matches. The frame's six bind groups all match a real
layout; two prefix bind groups use a generated layout. For exact identity
everywhere, the mock must return distinct layout objects or the packed schema
must carry a layout id from the create. That and the real render shader set are
the next blockers.

## Milestone 2, third slice: real shaders, render pipelines and frame submission

### Real shader programs

The replay bundle stubs its shader module with `@compute @workgroup_size(1) fn
main() {}`. `tools/extract-shaders.cjs` imports the engine's generated WGSL
(`packages/engine/src/generated/shaders-wgsl.js`) and writes
`build/trace/h2-shaders.json` with three programs: `lit`, `final` and
`mipmap`. The build copies the file into the app. The app creates three real
`WGPUShaderModule` objects at setup and picks the program and entry points by
the pipeline label:

| Pipeline label | Program | Vertex entry | Fragment entry | Pipelines |
| --- | --- | --- | --- | ---: |
| mesh lit | lit | vs | fs | 2 |
| final | final | vs | fs | 1 |
| mipmaps | mipmap | vs_main | fs_main | 2 |
| mip scale | mipmap | vs_scale | fs_scale | 2 |

The build stops with `run first: bun run shaders` when the generated WGSL is
missing, because git ignores the generated file. The seven render pipelines are
real: `renderPipelines=7`, `renderStandIns=0`, `renderFailures=0`. The compute
pipeline stays as the bundle's compute stub.

### ABI v4

The begin render pass handle list carries a resolve-target id after each colour
view id. The field layout does not change. The trace version is 4. It is
460,120 bytes with SHA-256
`36092725ed9ee2eb0e2a6c865ab8cded8898c73a897e9b7561bccfd6c0f44aa0`. The setup
has 7,403 calls (117 setup and 7,286 warm-up) and the frame has 1,455 calls,
9,647 fields, 54,876 packed bytes and 6,405 handle words.

### Render pass handles and the two texture gaps

The packed run and the object run describe render passes differently. The
packed run can record a depth-only pass where the object run records a colour
pass; the object run can omit the depth attachment. The capture now builds the
render pass handle list from the packed fields and matches each texture by
width, height, format and sample count. All 66 texture references per frame
resolve (`textureNone=0`), including the two slots that were missing in the
second slice. The manifest still lists two texture creates that no object
binds, but the decoder finds their creates by descriptor.

### Shared layout identity

The replay mock returns one shared object for every bind group layout and
pipeline layout, so the trace cannot name the layout of a bind group. The
frame's bind groups are real (six native, zero generated, zero failures), but a
pipeline cannot use a bind group whose layout is a different object, even when
the bindings match. The record path now creates a bind group layout per bind
group from its resources: `Vertex|Fragment` visibility with read-only storage
buffers for render groups, and `Compute` visibility for compute groups. It
recreates the render pipeline with a pipeline layout built from that bind group
layout, then sets the pipeline and the group on the pass. The bind group and
the pipeline use the same layout object. This removes the mismatch. The setup
still creates the engine's 59 layouts and nine pipeline layouts for the decode
and the resource counts; the record adds eight stage layouts, so the handle
table holds 69 layouts.

### Synthetic render targets

The packed run's render pass descriptors do not match the real pipelines'
attachment state. A mesh lit pass can report no colour attachment, and another
reports a depth attachment with sample count 1 while the pipeline uses 4. No
single packet carries a complete pass. The record path therefore ignores the
packed attachments and creates render targets that match the pipeline: the
fragment target format and sample count, and the depth format and sample count.
It clears and stores. The draws, pipelines, bind groups, vertex buffers and
index buffers are the trace's. The scene content is synthetic; the target only
proves the command path.

### Command recording and submission

The record path replays the frame calls with the trace's handle ids:

| Recorded per frame | Count |
| --- | ---: |
| Calls | 1,455 |
| Create command encoder | 1 |
| Begin render pass | 5 |
| Begin compute pass | 2 |
| Set render pipeline | 7 |
| Set bind group | 162 |
| Set vertex buffer | 604 |
| Set index buffer | 6 |
| Set viewport | 2 |
| Set scissor | 2 |
| Draw | 614 (1 draw, 605 indexed, 8 indirect) |
| Dispatch workgroups | 4 |
| End pass | 7 |
| Finish and submit | 1 each |

Dawn reports no validation errors. The 13 `writeBuffer` and two `writeTexture`
calls are skipped because the packed ABI samples 64 bytes of each upload and
does not carry the data. The vertex and index buffers therefore hold no data,
and the eight indirect draws read an uninitialized indirect buffer, so their
GPU draw counts are undefined even though the CPU records the calls. The
frame's own `copyTextureToBuffer` writes a zero buffer, so the readback uses a
separate 4 x 4 clear pass, recorded after the frame's passes and copied to a
1,024-byte buffer. The readback has 64 non-zero bytes.

### Costs

Measured on the iPhone 17 simulator with two warm-up and 20 recorded frames:

| Figure | Value |
| --- | ---: |
| Warm decode, median | 0.028 ms (20.8 ns/call) |
| Record frame CPU, median | 0.543 ms |
| Record frame CPU, p95 | 0.595 ms |
| Record frame CPU, mean | 0.550 ms |
| Record and submit only | 0.514 ms |
| Queue submit | 0.242 ms |
| GPU wait, median | 2.798 ms |
| Setup decode | 3.870 ms |
| Setup create | 759.527 ms |
| Setup total | 763.396 ms |

The record figure includes the six frame bind group creations, the 1,455 calls
and the submit. The GPU wait and the setup create vary by run; the table shows
one run. The setup create figure is one-time: it compiles the three real shader
programs and creates the seven render pipelines. It rose from 11.7 ms in the
second slice.

### Next blocker

The packed ABI does not carry the upload data (`writeBuffer`, `writeTexture`)
and does not carry a consistent render pass descriptor. The next step is to
carry the upload bytes, or a content hash and a separate buffer store, and the
full pass attachment state, so the recorded frame renders the trace's real
geometry and the indirect draw counts match. The shared layout object still
prevents exact layout identity; the generated stage layouts are a record-time
workaround. After that the async readback bridge and a phone run remain.

## Milestone 2, fourth slice: uploads, target sizes and the final screen

### Trace v5 and the upload payloads

The trace carries a per-call data block after the aux list. The header is nine
words and the version is 5. The block holds the real bytes for `writeBuffer`
and `writeTexture`; every other call carries an empty block. The steady frame
uploads 171,940 bytes. The trace is 1,132,636 bytes with SHA-256
`1349657ec866cb3a96c8ec981478439e65ef750ed1d01bade129726dea890f4f`, up
673,860 bytes from the 460,120-byte version 4 trace. The settings repair sets
the final shader's render size in the 4,368-byte settings buffer, and the
texture usage repairs add `CopySrc` to the final texture and
`TextureBinding` to the scene texture. The record size per frame
is 248,196 bytes, up 177,760 from 70,436.

The engine writes 4,368 bytes into three buffers that both capture modes report
as created at 4,096 bytes. The capture raises those three creation sizes to
4,368 in the trace (buffer ids 87, 94 and 95) so the traced resource matches
the write. The setup now writes 72 calls (466,484 bytes) and the frame writes
15 calls (171,940 bytes per frame); no upload is skipped. The decode cost is
0.028 ms per frame (19.4 ns per call), unchanged; the field reader skips the
data block. Setup decode is 3.547 ms because it also applies the prefix writes.

The capture takes the bytes from the object run's command memory. The
`writeTexture` layout comes from the packed destination fields, not the object
run's layout: the packed destination is `rgba32float` with 256 bytes per row,
while the object run reported 64 bytes per row. The first texture upload needs
4,096 bytes; the packed layout supplies them, and the total matches the
engine's 171,940 count.

The eight indirect draws read defined arguments. The trace's source buffer
holds a 200-byte block with 36 in every word. The eight copies move 20 bytes
each into eight copy buffers. The counts are 36 for index count, instance
count, first index, base vertex and first instance. The capture verifies eight
indirect draws with no zero count; the run script repeats the check against the
trace manifest. The copy and the draw use one buffer with the trace's usage.

### Final pass and screen target

The traced final texture is `rgba8unorm`, and the final pipeline target is also
`rgba8unorm`. In this Dawn, `rgba8unorm` is format 22; the earlier note's
`rgb10a2unorm` label was a misreading of that number, so there is no format
mismatch to repair. The capture adds `CopySrc` to the final texture (id 107,
usage 20 to 21) and `TextureBinding` to the scene texture (id 111, usage 17 to
21).

The engine's final bind group layout is id 16: binding 0 uniform, binding 1
scene texture, binding 9 LUT 3-D texture, binding 10 sampler, binding 11
outline texture, binding 12 exposure texture and binding 13 grade 3-D texture.
The final group now uses real resources: the 4,368-byte settings buffer 95, the
scene texture 111, the LUT 106, the sampler 113, the outline and scene texture
111, the exposure texture 110 and the grade LUT 106. The final pipeline is
recreated with that layout, and the final pass targets the real texture 107.

The final draw still writes no colour. The real final texture reads all zero:
3,686,400 bytes, 0 non-zero, checksum `11929556525502169987`. The extra clear is
removed; it did not mask the draw. The final shader's `display` path uses the
scene texel's alpha as coverage, so an alpha of zero in the lit scene target
would give this result. The lit resolve read back below has full alpha in every
pixel, so that cause is not shown.

The capture now takes each render pass's colour, resolve, depth and load/store
fields from the object run. The lit passes report one colour attachment, but
that attachment resolves to the final texture 107 with one sample, while the
lit pipelines expect four samples. The decoder therefore still falls back to a
synthetic four-sample target. The lit resolve is the real texture 111, and the
final group binds it as a 256 x 256 scene, but the fallback target, not the lit
result, supplies the final shader's coverage, so the final readback stays zero.

The capture now maps a mesh lit pass colour attachment to a four-sample texture
with the same width, height and format. The mapping selects the wrong texture:
the lit and final colour views resolve to texture 99, the four-sample depth
texture, rather than the four-sample colour texture 98. The final texture 107
also loses its `CopySrc` repair because the final pass colour handle follows
the same wrong identity. The readback stays zero. The next fix is the object
view to texture identity: the lit colour must resolve to 98, the final colour
to 107, and the resolve target 111 must stay attached to the lit pass.

The trace now carries 9,623 fields and 54,636 payload bytes per frame because
the object pass fields replace the packed pass fields.

### JavaScript readback bridge

A JavaScriptCore callback, `__h2ReadBuffer`, maps the recorded frame buffer with
`wgpuBufferMapAsync`, pumps the instance events, reads the mapped range with
`wgpuBufferGetConstMappedRange`, counts non-zero bytes, computes a checksum and
unmaps. `triangle.js` calls it from `__h2AfterDecode`, which the app runs after
the record pass. The map reads 3,686,400 bytes, and the checksum matches the
native readback. That proves the bridge, not the picture.

### Costs

One run on the iPhone 17 simulator, two warm-up and 20 recorded frames:

| Figure | Value |
| --- | ---: |
| Warm decode, median | 0.028 ms (19.4 ns/call) |
| Record frame CPU, median | 1.253 ms |
| Record frame CPU, p95 | 1.550 ms |
| Record frame CPU, mean | 1.276 ms |
| Record and submit only | 1.224 ms |
| Queue submit | 0.306 ms |
| GPU wait, median | 3.398 ms |
| Setup decode | 3.547 ms |
| Setup create | 767.969 ms |
| Setup total | 771.517 ms |
| Lit resolve readback | 3,686,400 bytes, 921,600 non-zero (checksum 45748149181973379), which is solid opaque black |
| Frame upload writes | 15 calls, 171,940 bytes |
| Frame uploads skipped | 0 |
| Setup upload writes | 72 calls, 466,484 bytes |
| Setup uploads skipped | 0 |

The record figure includes the 15 upload writes, the six frame bind group
creations, the 1,455 calls and the submit. The uploaded data adds about
0.09 ms to the record frame. The GPU wait and the setup create vary by run. The
GPU wait times the submitted commands, whose picture is solid black, so it is not
the cost of a drawn frame.

### What is still synthetic

- The lit passes use the real four-sample target 98 and a matching 1,280 x 720
  resolve. That resolve is opaque black in every pixel, so it does not show any
  geometry.
- The final group's read of that resolve is unresolved; the final draw still
  writes zero.
- The settings buffer's fields other than the render size are the trace's zero
  upload bytes.
- The eight indirect arguments are the trace's own 36-filled block.
- The final target 107 and the final group resources are real; no upload is
  skipped.

### Next blocker

The lit pass colour and resolve targets from the object run must be carried in
the packed trace. Then the final group's scene binding can be the real lit
resolve, and the real final texture 107 can be read. A picture with content, and
equal to a browser's, is the proof that is still missing. After that the phone
run remains.

## Phone build and device run

The device build uses the device Dawn archive `dawn-apple-iphoneos.zip` (SHA-256
`02447594afe473f138e8af0bca7797da5065cb47fd386e9b865e8979b8f56323`, 5,165,717
bytes). `scripts/fetch-dawn.sh device` puts it in the same cache as the
simulator archive. `scripts/build.sh --device` compiles arm64 for iOS 16 and
signs with the existing team `7YJQA645M2` and the Apple Development identity
(`Apple Development: Ramesh Nair (MDCZ7ZF3V5)` by default). The provisioning
profile and bundle ID come from `H2_PROVISIONING_PROFILE` and `H2_BUNDLE_ID`;
the app declares both iPhone and iPad device families. `H2_SKIP_SIGN=1`
compiles and ad-hoc signs for a link check; the arm64 device binary links.

The iPad Pro 11-inch (UDID `00008027-000639021E07002E`) is paired in
`devicectl`. The device app is built and signed with the team wildcard
provisioning profile (team `7YJQA645M2`, embedded in the bundle) and the
`Apple Development: Ramesh Nair (MDCZ7ZF3V5)` certificate. It waits for the go
so it does not overlap the benchmark's device tests; nothing is installed or
launched yet.

`scripts/run-device.sh` installs, launches, waits and copies the evidence. The
device run executed the same record path with zero Dawn validation errors:
1,455 calls, 614 draws, four dispatches, 15 uploads (171,940 bytes per frame),
six frame bind groups, the queue submit and the
`wgpuQueueOnSubmittedWorkDone` wait. The 3,686,400-byte readback completed but
its content is zero, the same unresolved final-display read as in the
simulator; checksum `11929556525502169987`. The GPU wait below therefore times
the submitted commands, not a drawn frame. The script's check
reported three failures, all from that zero readback; the terminator also needs
a process id, so the app may have stayed open.

| Device figure | iPad Pro 11-inch, interpreted JavaScriptCore |
| --- | ---: |
| Warm decode, median | 0.068 ms (47.6 ns/call) |
| Warm decode, p95 | 0.072 ms |
| Record frame CPU, median | 1.920 ms |
| Record frame CPU, p95 | 2.258 ms |
| Record and submit only | 1.852 ms |
| Queue submit | 0.551 ms |
| GPU wait | 4.525 ms |
| Frame uploads | 15 calls, 171,940 bytes |
| Readback | 3,686,400 bytes, 0 non-zero |

The iPhone 17 row was attempted through BrowserStack App Automate. The app
uploaded as `bs://c07dac88054ad429cae96403ebd6b785844aec75`, and the session
`f919281c8d636e7f989d12d16a6607e4218603f2` ran on iPhone 17 with iOS 26. The
app was not running after 300 s, and the screen read reported "possibly
crashed"; the session record is in
`dawn-spike/evidence/iphone17-browserstack.json`.

BrowserStack re-signs every uploaded iOS app automatically with its own
provisioning profile. The App Automate REST API has no separate resign
endpoint, so the iPad development profile's device list is not the cause. The
second and final session was not spent. The iPhone real-Dawn binding row
remains missing. The iPad run and the simulator run stand as proof that the
commands run, not as proof of a picture.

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
was 1.920 ms, so the instrumentation itself adds about 0.4 ms. The pass begin
is negligible on iOS in both runs. Bind groups are the largest named phase at
about 29% simulator and 35% device; the remaining "other" is pipeline sets,
vertex and index setup and command-buffer finish.

A render-bundle experiment was started and stopped. The pass begin is
negligible, so a pass cache is not the right target. The bundle redirection did
not land, and the half-wired scaffolding was removed rather than left as dead
code. No optimized result is claimed.

The budget: the iPhone replay is about 0.5 ms and the Creek-sized scene about
0.12-0.14 ms; the 2.35 ms device record gives roughly 3.0 ms before GPU time,
inside the 4 ms iPhone budget with limited headroom. The simulator and device
figures are not comparable because the simulator uses the host JIT and the
device runs JavaScriptCore interpreted.: the device warm decode is about 2.4 times the
simulator's, the record about 1.5 times, the submit about 1.8 times and the GPU
wait about 1.3 times.

## Time to milestone 2

The handle ABI, id lookup, native layouts and bind groups, the real shader
programs, the seven render pipelines, frame recording and submission, the
upload payloads, the indirect draw counts, the JavaScript readback bridge and
the device build path are complete. The remaining estimate is 1–2 weeks for one
engineer: match the traced final texture view format to the final pipeline
target, complete the final group's real resources, and run the prepared device
path on the iPad. Android remains 3–4 weeks after that.

The largest remaining risks are the final texture and pipeline format
mismatch, the final group's missing resources, the shared layout identity in
the replay mock, and the phone's comparison sampler behavior. The last is
already known: a pre-A9 device must keep Dawn's compare workaround on.
