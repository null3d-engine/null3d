# H2 native WebGPU binding: implementation options

Status: research note for the next H2 step. Date: 2026-12-02. Scope: choose and build a real
WebGPU implementation for the H2 native host on iOS and Android. No code changed. Sources are
linked at the end. Points that I could not verify are marked.

## Bottom line

- Use **Dawn** as the primary path: Metal on iOS, Vulkan on Android, through the WebGPU C API
  (`webgpu.h`). It is the reference implementation and includes Tint, the reference WGSL
  compiler.
- Keep **wgpu-native**, or the wgpu Rust crate, as the fallback. The binding shape is the same,
  the build is smaller, but its C API and shader front end lag the reference.
- The measured object and packed proxies bound the JavaScript field read and the crossing. They
  do not bound a real binding. A real binding also validates, records commands, creates
  resources (including six bind groups a frame), copies uploads, submits, presents and drives
  asynchronous callbacks.
- First spike: Dawn Metal in the iOS simulator, a `CAMetalLayer` surface, a triangle through the
  JavaScriptCore hook, then the benchmark's real setup list and one steady frame on an iPhone.
  Run the same frame on Android with Dawn Vulkan before committing to a production build.

## 1. What the binding has to do

H2 keeps the TypeScript scene API and the draw-list replay in JavaScript. It makes the Rust core
native and replaces the browser's WebGPU with a native implementation. On iOS a third-party app
gets JavaScriptCore without a JIT and cannot run WebAssembly, because that needs executable
memory ([h2-next-design-review](h2-next-design-review.md), section 1). The Rust core and the
WebGPU binding must therefore be native code.

The replay issues the WebGPU calls from the engine's real `WebGPUBackend.replay`
(`packages/engine/src/gpu/webgpu/backend.ts`). The measured steady frame:

| Item | Value |
| --- | ---: |
| Hooked calls | 1,455 |
| Draws | 614 (605 `drawIndexed`, 1 `draw`, 8 `drawIndexedIndirect`) |
| `setVertexBuffer` / `setBindGroup` / `setPipeline` | 604 / 164 / 9 |
| `createBindGroup` | 6, with 114 entries (19 per group) |
| Render passes / compute passes | 5 / 2 |
| `writeBuffer` / `writeTexture` | 13 / 2 |
| `copyBufferToBuffer` / `copyTextureToBuffer` | 10 / 1 |
| `createCommandEncoder` / `finish` / `submit` | 1 / 1 / 1 |
| Upload bytes | 171,940 |
| Read maps | 2 per frame, not hooked |
| Pipeline creations | 0 in the steady frame |

Pipelines are built in setup or on first use. That moves WGSL translation and pipeline
compilation out of the steady frame and into load and first use. It does not remove them from
the product.

One browser cost does not carry over. WebKit charges a fixed validation cost for each indexed
indirect draw in a pass: about 2.5 microseconds on an iPhone 17 and 8.5 on a Mac's Safari. That
cost is why the engine has a direct-draw path on Apple's WebKit
([D-174](../../../.dev/decisions/D-174-apple-gpu-direct-draws.md)). Dawn and wgpu do not run
WebKit's validation pass, so a native binding does not pay that cost and does not need that
workaround. They have their own validation, which section 4 covers. This is a real difference
between the browser path and the native path; it is not in the proxy.

The budgets are 4 ms per frame on iPhone and 8 ms on Android. The measured replay, with the JIT
off on the phones:

| Device | Replay alone | With the v1 four-number hook | Added per frame |
| --- | ---: | ---: | ---: |
| iPhone 17 | 0.498 ms | 1.001 ms | 0.503 ms (346 ns per call) |
| Galaxy S24 | 1.147 ms | 2.217 ms | 1.070 ms (735 ns) |
| Pixel 9 | 1.177 ms | 2.362 ms | 1.185 ms (814 ns) |

The v2 descriptor modes are measured on the iOS simulator and the Android emulator, not on a
phone:

| Host | `nativeObjects` | `nativePacked` | v1 hook |
| --- | ---: | ---: | ---: |
| iOS simulator, JIT | 0.461 ms | 0.294 ms | 0.438 ms |
| Android emulator, JIT | 2.022 ms | 2.354 ms | 0.539 ms |
| Android emulator, no JIT | 2.994 ms | 6.755 ms | 1.102 ms |

The v2 frame adds 9,647 field reads and 40,898 bytes in object mode or 54,876 bytes in packed
mode. The corpus adds 15,834 fields and 94,218 or 136,184 bytes per 256 calls. These figures
include the bundle's proxy wrapper and its JavaScript reader or packer. They do not include a
native host's conversion.

The v2 adversarial review finds that the packed mode does not yet prove a packed field reader:
the bundle never writes the op to word 0, and the iOS packed host sums words without decoding
fields ([h2-binding-v2-review](h2-binding-v2-review.md), P0 and P1). Treat the packed figures as
a transfer measurement. Do not base the native ABI on the packed schema until that contract is
fixed.

D-01 rejected wgpu for the web build on size. That decision does not decide this question. D-01
compared the engine's own WebGPU replay with a wgpu build inside WebAssembly. The native
binding has no browser WebGPU to call. The choice is between WebGPU implementations. A
hand-written Metal plus Vulkan layer would be later and larger in engineering time than either
implementation below.

## 2. The options

| Path | iOS | Android | Maturity | Licence | Reported size | Build cost | WGSL | Main risk |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Dawn | Metal | Vulkan | Chrome's implementation; production on Android | BSD-3-Clause | Darwin monolithic 7.6 MB (2024); Android arm64 `.so` 9.4–9.6 MB stripped (Nov 2026) | High: CMake, Xcode, NDK, Tint, SPIRV-Tools; first build about 20 min | Tint, the reference | iOS upstream status "best effort"; build and size; C API pinning |
| wgpu / wgpu-native | Metal | Vulkan, GLES | Firefox and Servo; wgpu 30.0.1 | MIT or Apache-2.0 | About 11 MB macOS arm64 with wrapper (2026) | Medium: Rust, cargo, rustup targets, cargo-ndk, bindgen | naga | `webgpu.h` support lags; naga coverage; mobile packaging |
| Hand-written Metal + Vulkan | Metal | Vulkan | New code | Own code plus naga or Tint | Smallest; estimate not measured | High in duration: Xcode and NDK, but no third-party runtime | naga or Tint, or precompiled shaders | Six to twelve months; correctness and driver coverage |
| MoltenVK plus one Vulkan backend | MoltenVK | Vulkan | Mature translation layer | Apache-2.0 | Adds a layer | Medium | naga or Tint to SPIR-V | Still needs WebGPU semantics and shader translation |

### 2.1 Dawn

**What it is.** Google's C++ implementation of WebGPU. It provides `webgpu.h`, a C++ wrapper,
native backends for Metal, Vulkan, D3D12 and OpenGL, and Tint, the WGSL compiler
([Dawn README](https://dawn.googlesource.com/dawn/+/refs/heads/main/README.md)).

**Platform support.** Dawn's support document lists Metal on macOS 13+ and iOS 14+ "best
effort", and Vulkan on Android as "work in progress" ([support.md](https://github.com/google/dawn/blob/main/docs/support.md)).
That document is more conservative than the shipping record:

- Chrome has shipped WebGPU on Android since Chrome 121, on Android 12+ with Qualcomm and ARM
  GPUs, and its backend is Dawn Vulkan ([Chrome 121](https://developer.chrome.com/blog/new-in-webgpu-121),
  [Khronos deck](https://www.khronos.org/assets/uploads/developers/presentations/WebGPU_Meetup_-_WebGPU_on_Android.pdf)).
- `react-native-webgpu` ships Dawn on iOS 15.1+ and Android API 26+, with prebuilt binaries
  ([installation](https://github.com/wcandillon/react-native-webgpu/blob/main/apps/docs/content/docs/getting-started/installation.mdx)).
- MapLibre Native ships Dawn on iOS and Android ([iOS](https://maplibre.org/maplibre-native/docs/book/platforms/ios/ios-webgpu.html),
  [Android](https://maplibre.org/maplibre-native/docs/book/platforms/android/android-webgpu.html)).

Treat the support document as a statement of upstream test coverage, not of what works. The
spike should still verify the exact iOS and Android versions the product needs.

**Maturity and maintenance.** Dawn is the implementation behind Chrome, with daily upstream
activity. It is not an officially supported Google product. The C API is not ABI-stable across
revisions: the core `webgpu.h` is described as stable except for bug fixes, but no guarantee is
made, and Dawn-specific and C++ headers change. Pin the header and the library to the same
revision ([Emdawnwebgpu README](https://github.com/google/dawn/blob/main/src/emdawnwebgpu/pkg/README.md),
[VTK's pinned headers](https://github.com/kitware/vtk/blob/master/ThirdParty/webgpuheaders/vtkwebgpuheaders/README.kitware.md)).
Dawn and wgpu-native are not ABI-compatible, even where their headers look alike
([webgpu-headers](https://github.com/webgpu-native/webgpu-headers), [VTK discussion](https://gitlab.kitware.com/vtk/vtk/-/work_items/19317)).

**Licence.** BSD-3-Clause. Its main dependencies are Apache-2.0 or BSD: abseil, SPIRV-Tools and
Tint.

**Binary size.** Reported figures vary with configuration:

- A monolithic macOS shared library was 7.6 MB in June 2024. The same report described the iOS
  size as comparable, but gave no exact slice
  ([dawn-graphics](https://groups.google.com/g/dawn-graphics/c/0GRaBU4u8Ak)).
- Dawn's Android release AAR reported a stripped arm64 `.so` of 9.4 MB before ThinLTO and 9.6 MB
  after, in November 2026 ([Dawn commit e989c654](https://dawn.googlesource.com/dawn/+/e989c654daded160a5611a8fe7b4297e06f9b056)).
- An earlier Android report of more than 150 MB came from a monolithic prebuilt and was
  suspected to be a build configuration or NDK mismatch. Do not use it as a release estimate.

Build flags decide the size. Build only the target backend, disable samples, benchmarks, tests
and command-line tools, use a release build, and strip. The device and simulator slices must be
built separately for Apple platforms.

**Build and toolchain cost.** Dawn builds with CMake or GN. For a standalone host, CMake is the
documented route. MapLibre uses `FetchContent` for Dawn, abseil, SPIRV-Tools and Tint, and reports
a first build of about 20 minutes. Xcode or the Android NDK supplies the platform toolchain. A
device build needs `iphoneos`; a simulator build needs `iphonesimulator`; the two artifacts do
not link into each other. Android needs CMake and the NDK, and one ABI slice per target.

**iOS app-store and JIT constraints.** The JavaScriptCore context in a third-party app has no
JIT and no WebAssembly. That affects the JavaScript and the Rust core, not Dawn. Metal shader
compilation from source at run time is a public API (`newLibraryWithSource`, since iOS 8.0) and
is used by shipping apps. I found no App Store rule that prohibits it, but Apple recommends
precompiling for performance and source hiding
([Apple docs](https://developer.apple.com/documentation/metal/mtldevice/makelibrary(source:options:completionhandler:)?language=objc)).
Dawn and wgpu use public Metal APIs. The simulator uses the host JIT for JavaScriptCore, so its
timings are not device figures.

**Android NDK and Vulkan requirements.** Vulkan is available from Android 7 (API 24), and all
64-bit devices on Android 10 (API 29) and later support Vulkan 1.1. About 85% of active devices
support Vulkan ([Android Vulkan](https://developer.android.com/games/develop/vulkan/overview)).
A native host creates a Vulkan instance and device, takes an `ANativeWindow` from the app's
surface, and presents through `VK_KHR_android_surface`. Dawn's Vulkan backend is in production
in Chrome and carries workarounds for Mali and Adreno drivers. A device below API 29, or one with
a Vulkan 1.0 driver, may not meet WebGPU's requirements. Decide whether the product needs a GLES
fallback; a WebGPU implementation alone does not provide one.

**Driving it from a C/C++/Rust host with JavaScriptCore.** Dawn exposes C functions and opaque
handles. The host installs a JavaScriptCore C callback with `JSObjectMakeFunctionWithCallback`
(the iOS app already does this for the v2 hooks). The callback reads the op and arguments, maps
JavaScript handles to `WGPUBuffer`, `WGPUTexture` and similar, fills the Dawn descriptor structs,
and calls Dawn. Surface creation uses `WGPUSurfaceSourceMetalLayer` with a `CAMetalLayer` on iOS,
or `WGPUSurfaceSourceAndroidNativeWindow` with an `ANativeWindow` on Android. The host must call
`wgpuInstanceProcessEvents` each frame so that `mapAsync`, async pipeline creation and
`onSubmittedWorkDone` callbacks run
([Dawn callbacks](https://github.com/infosia/webgpu-native-cts/blob/main/docs/03-webgpu-c-abstraction.md)).
A Swift or Kotlin host can call the C API through a small Objective-C++ or JNI layer. A Rust host
can bind `webgpu.h` with bindgen or link a C shim.

### 2.2 wgpu and wgpu-native

**What it is.** wgpu is the Rust WebGPU implementation used by Firefox and Servo. Its layers are
`wgpu-core`, `wgpu-hal`, and `naga` for shader translation. `wgpu-native` exposes a C API that
follows the shared `webgpu.h` and adds wgpu-specific calls in `wgpu.h`
([wgpu-native](https://github.com/gfx-rs/wgpu-native)).

**Platform support.** Metal is first class on iOS and macOS. Vulkan is first class on Linux and
Android. GLES is downlevel. The wgpu feature documentation lists `metal` as the default iOS
backend and `vulkan` plus `gles` as the default Android backends
([wgpu platforms](https://wgpu.rs/doc/wgpu/documentation/features/)). wgpu 30.0.1 is the version
D-01 measured and the version this note assumes.

**Maturity and maintenance.** wgpu is mature and actively released. Firefox uses it. MapLibre
Native supports wgpu-native on iOS and Android, with the Android flavor limited to `arm64-v8a`
and a forced Vulkan backend ([MapLibre Android](https://maplibre.org/maplibre-native/docs/book/platforms/android/android-webgpu.html)).
The C API is the weak point: the `webgpu-headers` project states that wgpu-native does not yet
implement the stable header, and Khronos described the interface as out of date in March 2025
([webgpu-headers](https://github.com/webgpu-native/webgpu-headers),
[Khronos update](https://www.khronos.org/assets/uploads/developers/presentations/WebGL___WebGPU_Updates_2025-03-19.pdf)).
Dawn and wgpu-native are not ABI-compatible.

**Licence.** MIT or Apache-2.0. naga uses the same dual licence.

**Binary size.** The `flutter3d_wgpu` package reports about 11 MB for its wgpu-native-linked
library on macOS arm64, dated 2026-10-13 ([pub.dev](https://pub.dev/documentation/flutter3d_wgpu/latest/)).
That figure includes the wrapper and one desktop slice. Trimming unused backends with Cargo
features is the main lever. I found no published iOS or Android static-library figure that I
could verify.

**Build and toolchain cost.** wgpu-native needs Rust 1.87 or later, cargo, the platform Rust
targets, and a C toolchain. iOS cross-compilation needs `aarch64-apple-ios` and
`aarch64-apple-ios-sim`; Android needs `aarch64-linux-android` and cargo-ndk. MapLibre documents
the iOS and Android builds, including `BINDGEN_EXTRA_CLANG_ARGS` so bindgen finds the platform
headers. Official prebuilt binaries cover desktop platforms only. A Rust host can use the wgpu
crate directly and skip the C API. That removes the `webgpu.h` compatibility risk and the FFI
layer, but keeps wgpu-core validation and tracking.

**iOS app-store and JIT constraints.** The same constraints apply: no JIT or WebAssembly for the
JavaScriptCore host, and runtime Metal shader compilation is allowed. wgpu's Metal backend
translates WGSL to MSL with naga and compiles it with `newLibraryWithSource`
([wgpu-hal metal device](https://github.com/gfx-rs/wgpu/blob/trunk/wgpu-hal/src/metal/device.rs)).
Occlusion queries and timestamp queries are supported on Metal, with Apple GPU workarounds
([wgpu changelog](https://github.com/gfx-rs/wgpu/blob/trunk/CHANGELOG.md)).

**Android NDK and Vulkan requirements.** Same as Dawn: Vulkan 1.1 on API 29+ for 64-bit devices,
an `ANativeWindow` surface, and NDK. MapLibre forces Vulkan on Android; without it, an emulator
may choose GL and fail to present to the native window.

**Driving it from a C/C++/Rust host with JavaScriptCore.** The C API path matches Dawn: a
JavaScriptCore C callback, a handle table, descriptor structs, a `CAMetalLayer` or
`ANativeWindow` surface, and a per-frame `wgpuInstanceProcessEvents`. The Rust path puts the
callback and the GPU code in the same static library and avoids FFI for the GPU. The event and
promise bridge is still needed because JavaScriptCore owns the promises.

### 2.3 Hand-written Metal plus Vulkan

**What it is.** Implement the WebGPU surface the replay uses, directly on Metal and Vulkan. Use
naga or Tint for WGSL translation, or precompile the engine's built-in shaders and keep a
translator only for custom materials.

**Platform support.** Full control on both platforms. No third-party runtime and no upstream
schedule.

**Maturity and maintenance.** None. This is new code, and every driver difference and WebGPU
edge case belongs to the team. The engine's replay is already tested against WebGPU semantics;
a hand-written layer must reproduce the parts the engine relies on: bind group layout
compatibility, usage validation, pass load and store rules, indirect draws, compute, copies,
readback, timestamps, occlusion, render bundles and surface formats.

**Licence.** Own code, plus naga (MIT or Apache-2.0) or Tint (BSD-3-Clause).

**Binary size.** The smallest option. The estimate depends on the translator. naga is smaller
than Tint in published comparisons; I did not measure either in this configuration.

**Build and toolchain cost.** Xcode and the Metal compiler on iOS, the NDK and Vulkan on
Android. The build itself is simpler than Dawn's. The engineering time is the cost.

**iOS app-store and JIT constraints.** Same as above. Metal runtime compilation is allowed. A
precompiled `.metallib` avoids the first-use compile for built-in shaders.

**Android NDK and Vulkan requirements.** Same as above, and the team owns the driver
workarounds.

**Driving it from a C/C++/Rust host with JavaScriptCore.** This option can define its own ABI.
The JavaScript side can write a packed command format of its own, and the native side can read it
without building `webgpu.h` structs. Handles can be flat array indexes rather than opaque
pointers. Strings can be interned to enum ids at setup. That is the cheapest argument path of the
three options. It still needs Metal or Vulkan resource objects, descriptor sets or argument
buffers, command buffers, copies, submission and presentation.

**Work estimate.** Six to twelve months for one experienced graphics engineer to reach
production quality on both platforms, including shader translation, resource lifetime, device
loss, surface changes and a test suite. That estimate is a judgement, not a measurement.

### 2.4 Other options

**WebKit's own WebGPU implementation.** WebKit has a Metal WebGPU implementation in
`Source/WebGPU` ([WebKit](https://github.com/WebKit/WebKit/tree/main/Source/WebGPU)). It is part
of WebKit, not a standalone library with a supported embedding API. It proves that WebGPU on
Metal works on iOS; it is not a practical dependency for H2.

**MoltenVK plus one Vulkan backend.** Write the WebGPU layer once against Vulkan, and use
MoltenVK on iOS. This halves the backend work but adds a translation layer, keeps the WGSL to
SPIR-V step, and puts Metal-specific behaviour behind MoltenVK. Dawn's Metal backend and wgpu's
Metal backend are more direct routes.

**ANGLE or WebGL2.** A WebGL2 replay is a different backend, not a WebGPU implementation. It
could serve devices without Vulkan, but it does not answer the current question and would need
its own native binding and replay changes.

**A browser or web view.** Using WKWebView or a Chrome-based view gives a WebGPU implementation,
but it gives up the in-process JavaScriptCore host and the native Rust core. That is a different
architecture.

## 3. How each option consumes the arguments the replay passes

### 3.1 Descriptor objects and nested arrays

Dawn and wgpu-native take C structs. The wgpu Rust crate takes Rust structs of the same shape. The
host must read the JavaScript descriptor fields (or decode packed words) and fill those structs.
Nested arrays need contiguous native storage: bind group entries, vertex buffer layouts, vertex
attributes, fragment targets, color attachments and pipeline constants. The host can allocate
per call or use a reusable arena. The fields are small; the array traffic is the cost.

The replay creates six bind groups a frame, each with 19 entries. It begins five render passes
with color and depth attachments, and two compute passes. Pipeline descriptors appear in setup
and first use, not in the steady frame.

A hand-written layer can take the packed words directly and skip the `webgpu.h` structs. That
does not remove the native resource structures: Metal argument buffers and Vulkan descriptor
sets still have to be built.

**Cost relative to the proxies.** The object proxy is the best available estimate of the
JavaScript field read if the native host reads the same field set. It includes the bundle's
proxy wrapper, which a real binding does not have, and it excludes native struct filling, which
a real binding does have. The two roughly cancel, but neither is measured. The packed proxy is
not a proven field reader (see section 1), and a Dawn or wgpu binding would decode the packed
words into structs anyway, so the JavaScript packing cost would be added work rather than saved
work.

### 3.2 Bind group entries

This is the largest descriptor cost in the frame. Each of the 114 entries names a buffer,
texture view or sampler, plus an offset and size where the call has them. The host must:

1. Resolve the JavaScript handle to a native resource.
2. Check the entry against the layout: binding index, visibility, buffer type, texture sample
   type and dimension, sampler type, storage texture format and access.
3. Build the backend binding.

On Vulkan, step 3 means allocating and updating descriptor sets. On Metal, it means filling an
argument buffer or a bind group table. The proxy reads the entry count and fields and stops
before step 3. This is the main reason the proxy is not a binding measurement.

The replay rebuilds the six groups every frame from words that it copies out of the draw list.
A native binding could cache a group when the words and the resource epoch are unchanged. The
engine already tracks a texture epoch in JavaScript. A cache would remove most of the per-frame
bind group cost, but it needs a correct invalidation rule and a test. Do not assume it before
the spike measures the uncached cost.

### 3.3 Render pass and pipeline descriptors

A render pass descriptor carries one or more color attachments, an optional depth-stencil
attachment, resolve targets, load and store ops, clear values, timestamp writes and an optional
occlusion query set. The host fills the struct and the implementation builds a backend render
pass: a Metal render pass descriptor and encoder, or a Vulkan render pass and framebuffer (or
dynamic rendering). The frame has five render passes and two compute passes. MSAA resolves and
tile-memory load and store behaviour matter on phones.

A pipeline descriptor carries the vertex state (entry point, buffers, attributes), the fragment
state (entry point, targets, blend), primitive state, depth-stencil state and multisample state.
The host fills a large struct. The implementation then translates the WGSL and builds a Metal
pipeline state object or a Vulkan pipeline. The frame creates no pipelines, but setup and first
use do. Shader translation and pipeline creation can take tens to hundreds of milliseconds per
pipeline on a phone; published estimates for naga translation and Metal compilation are in that
range, but I have not measured the engine's set. The engine already builds pipelines
asynchronously in several paths, so the binding must support `createRenderPipelineAsync` and
`createComputePipelineAsync`.

### 3.4 Typed arrays and data views

The replay uploads through `queue.writeBuffer` and `queue.writeTexture`, and copies through the
command encoder. The frame moves 171,940 bytes. The v2 object proxy reads a 64-byte sample per
data view; the packed proxy stores a 64-byte sample. Neither copies the payload.

A native binding reads the backing bytes from JavaScriptCore for the whole range and hands them
to the implementation. Dawn and wgpu copy into staging memory, then record a GPU copy, or use a
small-write path. The engine also runs its own staging ring: the frame records ten
`copyBufferToBuffer` commands and maps and unmaps staging buffers that the hook count does not
include. On Apple's unified memory a hand-written layer could avoid one copy for some resources;
Dawn and wgpu manage this internally and their behaviour should be measured, not assumed.

### 3.5 Strings and shader code

Short strings dominate the frame: formats, load and store ops, index formats, entry points and
labels. Pipeline setup carries the WGSL source, which can be large. A native host must convert
JavaScript's UTF-16 to UTF-8 for `webgpu.h`, or intern short strings to enum ids in its own ABI.

Labels are optional and mostly absent. Formats and ops are a small fixed set; interning them
once at startup removes per-call conversion. Entry points are also a small set. WGSL source is
the large string, and it appears at shader module creation, not in the steady frame. A Dawn or
wgpu binding hands the WGSL to Tint or naga; a hand-written layer does the same or precompiles.

The v2 corpus has no `createShaderModule` call and its largest string is a 64-character label
([h2-binding-v2-review](h2-binding-v2-review.md), P2). It therefore does not measure the shader
string case. The setup path and the spike must cover it.

### 3.6 Handles and the handle table

The replay holds WebGPU objects: buffers, textures, texture views, samplers, bind groups, bind
group layouts, pipeline layouts, shader modules, render pipelines, compute pipelines, command
encoders, render passes, compute passes and query sets. It reads a few properties from them:
`texture.format`, `texture.sampleCount`, `texture.usage`, `texture.mipLevelCount` and
`buffer.size` appear in the backend. A native binding must return JavaScript objects that carry
those properties and a native handle.

The cheapest handle is an opaque pointer stored as private data on a JavaScriptCore object, or a
small integer indexing a flat native array. A property bag set once at creation covers the
fields the replay reads. Dawn and wgpu take opaque handles; the host still needs the JavaScript
wrapper and the lookup. A hand-written layer can use a flat array and avoid hashing.

### 3.7 Surfaces, canvas and external images

The host owns the swapchain. On iOS it creates a `CAMetalLayer`, attaches it to the view, and
gets the current texture each frame. On Android it takes the `ANativeWindow` from the surface and
gets the current image. The canvas format and color space must match what the engine expects;
Metal and Vulkan differ on BGRA versus RGBA and on sRGB handling. The engine's
`getPreferredCanvasFormat` equivalent is a host decision.

`copyExternalImageToTexture` is a browser-oriented call. Native `webgpu.h` implementations
expose it through an extension with extra destination usage rules, and wgpu-native differs from
Dawn. The frame does not call it, but the engine uses it for image, canvas and video uploads. A
native host needs its own path: decode the image to bytes and call `writeTexture`, or import a
platform texture (CVPixelBuffer on iOS, AHardwareBuffer on Android). Dawn exposes shared
texture memory for these; wgpu has external-frame crates and a proposed external texture API.
Neither is a drop-in replacement for the browser call. This is a product gap to schedule.

### 3.8 Asynchronous work

The replay uses `mapAsync`, `createRenderPipelineAsync`, `createComputePipelineAsync` and
`onSubmittedWorkDone`. The read path maps two buffers a frame, then reads and unmaps them after
the synchronous replay returns. The mock's promises do not run during the measured loop, so the
proxy does not measure this work.

Dawn and wgpu use futures and callbacks. The host must pump `wgpuInstanceProcessEvents` each
frame, bridge the completion to a JavaScriptCore promise resolver, and run JavaScriptCore's
microtask checkpoint. The resolver and the future must stay alive until completion. This is
per-frame work that the proxies omit. The wgpu-native CTS notes that `wgpuInstanceWaitAny` is
unimplemented in some builds and that its shim polls `wgpuInstanceProcessEvents`; verify the
behaviour of the pinned version before relying on it
([webgpu-native-cts](https://github.com/infosia/webgpu-native-cts/blob/main/docs/03-webgpu-c-abstraction.md)).

### 3.9 What the object and packed proxies tell us

The object mode is a real interface proof for a native property reader. The iOS host walks the
published field table with JavaScriptCore calls and returns the expected byte ledger. The mode
bounds the JavaScript field read and the callback crossing for that field set. It includes the
bundle's proxy wrapper and excludes native struct filling and all implementation work.

The packed mode is a transfer measurement, not yet a packed field reader. The op word is not
written and the iOS host does not decode fields. Even after a fix, a Dawn or wgpu binding would
decode the words into structs, so the packing would be extra JavaScript work unless the native
ABI consumes the packed format directly.

The v1 review's estimate still stands: 41 descriptor-bearing calls a frame. If descriptor
conversion costs 10 to 100 times a numeric call, the omitted cost is about 0.12 to 1.19 ms per
frame ([h2-binding-review](h2-binding-review.md), S4). The real bind group and descriptor set
work is inside that range or above it.

## 4. Is the measured proxy a fair lower bound?

No, for any option. The proxy is a lower bound on one JavaScript-side callback per hooked
method. A real binding adds the work below.

| Work | Dawn | wgpu / wgpu-native | Hand-written |
| --- | --- | --- | --- |
| Descriptor validation | Full WebGPU validation | Full wgpu-core validation | Optional; can be skipped in release |
| Command recording | Own command buffer into Metal or Vulkan | Own command buffer into Metal or Vulkan | Direct Metal encoder or Vulkan command buffer |
| Resource creation | Buffers, textures, views, samplers, bind groups, pipelines | Same | Same |
| Per-frame bind groups | Six groups, 114 entries; Vulkan descriptor sets or Metal bindings | Same | Same, unless cached |
| Upload copies | 171,940 bytes a frame, plus staging | Same | Same, with a possible zero-copy path on unified memory |
| Readback | Two maps, get-range, unmap, callback | Same | Same |
| Submission and present | One submit, surface acquire and present | Same | Same |
| Event processing | `wgpuInstanceProcessEvents` each frame | Same | Own loop |
| Shader translation | Tint at shader module or pipeline creation | naga at shader module or pipeline creation | naga or Tint, or precompiled shaders |
| Driver calls | Metal or Vulkan calls for every command | Same | Same |

Dawn adds full validation, resource tracking, Tint, command encoding and submission. wgpu adds
the same categories through wgpu-core, with naga instead of Tint and the C API FFI on top when
wgpu-native is used. Neither is measurably lighter for this workload without a benchmark. The
proxy is a lower bound only on the JavaScript read for both. A hand-written layer can skip
validation and struct filling for commands, so the proxy is closest to a true lower bound there.
It still omits the driver calls, the descriptor sets or argument buffers, the copies, the
submission and the presentation.

The frame's largest omitted items, in the order I expect them to matter:

1. Six bind groups with 114 entries a frame. On Vulkan this is descriptor set allocation and
   update; on Metal it is binding table or argument buffer work.
2. Ten buffer-to-buffer copies, thirteen buffer writes and two texture writes, 171,940 bytes.
   The copies include the staging ring and the indirect-argument copies. The proxy samples 64
   bytes and copies nothing.
3. Five render pass begins and two compute pass begins, with attachments, load and store ops,
   resolves and timestamps. The proxy reads fields and creates no backend pass.
4. One submit and one present, plus surface acquisition. The proxy does neither.
5. Two read maps, get-range, unmap and the promise callbacks. The proxy does not hook them.
6. Pipeline creation at setup and first use. The proxy has no steady-frame pipeline creation, so
   it says nothing about Tint or naga cost, Metal pipeline compilation or Vulkan pipeline
   caching.
7. Driver call cost for 614 draws, 604 vertex binds, 164 bind group binds and 9 pipeline binds.
   The proxy's 0.29 microsecond per call is a callback estimate, not a Metal or Vulkan call
   estimate.

The v2 phone figures do not exist. The only phone numbers are the v1 hook and the replay alone.
The v2 object and packed costs on an interpreted iPhone are unknown. The simulator and emulator
are not the phone; the Android emulator is about 2.5 to 2.8 times cheaper per call than the two
Android phones on the v1 hook. Do not extrapolate the v2 medians to a phone.

## 5. Recommendation

**Primary path: Dawn.**

Dawn is the reference implementation and the reference WGSL compiler. The engine's replay is
already tested against WebGPU in browsers, and Dawn gives the same semantics, so a failure is
more likely to be an engine or binding bug than a difference between implementations. Dawn is
also proven on both targets from native hosts: Chrome Android uses Dawn Vulkan in production,
and react-native-webgpu and MapLibre Native ship Dawn on iOS and Android.

The cost side is real. Dawn has the largest build, a large binary and full validation. That is
an advantage for the first measurement: the result is an upper bound for a full implementation.
If the frame budget holds with Dawn, a reduced binding has room. If it fails, the gap is known
before spending months on a lighter implementation that may still fail.

The `webgpu.h` C API gives one binding layer to write first, and a shape that ports to the other
implementation. Dawn is the closest to the standard header, so it is the right target for that
layer.

**Fallback path: wgpu-native, or the wgpu Rust crate.**

Use wgpu when the host is Rust and one toolchain matters, when Dawn's build and binary size are
the larger risk, or when the C++ dependency does not fit the product build. The binding layer
keeps the same shape: JavaScriptCore callback, handle table, descriptor filling, surface, event
pump. Port the descriptor layer and adjust for the API differences. Validate naga against the
engine's full shader set before committing; the reference-compiler argument that favours Dawn is
the main reason not to start with wgpu.

Do not make the hand-written layer the first path. It is the right later optimisation if the
measured binding cost or binary size makes Dawn and wgpu unacceptable. It is not the shortest
credible path to a real frame.

**Work estimate.**

| Step | Estimate |
| --- | --- |
| Build Dawn for the iOS simulator and device, create a `CAMetalLayer` surface, draw a triangle through the JavaScriptCore hook | 1–2 weeks |
| Implement the binding for the real setup list and one steady frame on iOS, including handles, descriptors, buffers, textures, bind groups and passes | 3–5 weeks |
| Repeat on Android with Dawn Vulkan, including `ANativeWindow`, lifecycle and phone testing | 3–4 weeks |
| Production hardening: resource lifetime, device loss, resize, promise and callback bridge, readback, external images, tests | 2–3 months |
| Total, one engineer, both platforms, production quality | 3–5 months |

The wgpu fallback has a similar binding effort and less build work, with naga coverage as the
added risk. The hand-written layer is 6–12 months.

**First spike.**

1. iOS simulator. Link Dawn with only the Metal backend. Create a `CAMetalLayer`, an instance,
   an adapter, a device and a surface. Draw a triangle with a WGSL shader, called through a
   JavaScriptCore C callback. Pass: the triangle presents and validation reports no errors.
2. iPhone. Point the existing benchmark's setup list and one steady frame at the Dawn device,
   not the mock. Read back one frame to prove the draw. Record per-op CPU time, the 1,455 call
   count, the six bind groups, the upload copy, the two read maps and the submit. Pass: the frame
   draws the expected readback, every op the setup needs is implemented or listed, and the
   per-frame CPU figure is recorded with the interpreter.
3. Android. Repeat on a phone with Dawn Vulkan, an `ANativeWindow` surface and no emulator
   fallback to GL. Compare the same frame and the same counters.

Do not start with a full scene. The benchmark's frame is the right first workload because it
exercises the descriptor, bind group, pass, upload and readback paths that the proxy leaves out.

**Risks that would change the choice.**

- **The real binding cost exceeds the proxy by more than the budget allows.** The likely causes
  are Vulkan descriptor set work, upload copies and validation. If Dawn fails, wgpu may save some
  validation cost, but it may not save enough. The next step would be a batched command buffer
  plus a thin hand-written backend for the used surface, not a third full WebGPU implementation.
- **Dawn's iOS support is "best effort" and its Android build or size is unacceptable.** If the
  spike finds platform bugs that upstream will not fix, or the binary does not fit, wgpu becomes
  the primary.
- **naga does not cover the engine's shaders.** If the engine's generated shaders or custom
  material WGSL fail naga, stay on Dawn's Tint.
- **Android devices below API 29 or with Vulkan 1.0 must be supported.** Neither WebGPU
  implementation solves that. The product needs a GLES or WebGL2 path, which is separate work.
- **External images, video or canvas textures are required early.** Dawn's shared texture memory
  is ahead of wgpu's external texture support. If that path is on the critical path, it favours
  Dawn.
- **The async and promise bridge is more expensive than expected.** Readbacks and async pipeline
  creation can stall the frame if the host pumps events poorly. This is binding work, not
  implementation choice, but it can dominate the saving.

## 6. Shipped proof points

| Project | Platform | Implementation | What it proves | Link |
| --- | --- | --- | --- | --- |
| Chrome on Android | Android 12+, Qualcomm and ARM GPUs | Dawn Vulkan | Dawn Vulkan runs in production at browser scale | [Chrome 121](https://developer.chrome.com/blog/new-in-webgpu-121), [Khronos deck](https://www.khronos.org/assets/uploads/developers/presentations/WebGPU_Meetup_-_WebGPU_on_Android.pdf) |
| react-native-webgpu | iOS 15.1+, Android API 26+ | Dawn Metal and Vulkan | A native app with a JavaScript engine and prebuilt Dawn on both platforms | [repository](https://github.com/wcandillon/react-native-webgpu), [installation](https://github.com/wcandillon/react-native-webgpu/blob/main/apps/docs/content/docs/getting-started/installation.mdx) |
| MapLibre Native, iOS | iOS | Dawn and wgpu-native, both Metal | Both implementations build and run on iOS | [iOS WebGPU](https://maplibre.org/maplibre-native/docs/book/platforms/ios/ios-webgpu.html) |
| MapLibre Native, Android | Android | Dawn and wgpu-native, both Vulkan | Both implementations build and run on Android; wgpu is arm64 only | [Android WebGPU](https://maplibre.org/maplibre-native/docs/book/platforms/android/android-webgpu.html) |
| ONNX Runtime WebGPU EP | Desktop native | Dawn | Dawn used as a native library outside a browser | [ONNX Runtime](https://onnxruntime.ai/docs/execution-providers/WebGPU-ExecutionProvider.html) |
| WebKit and Safari 26 | iOS and iPadOS | WebKit's Metal backend | WebGPU on Metal works on iOS; not a reusable library | [WebKit Source/WebGPU](https://github.com/WebKit/WebKit/tree/main/Source/WebGPU), [WWDC25](https://webkit.org/blog/16993/news-from-wwdc25-web-technology-coming-this-fall-in-safari-26-beta/) |
| wgpu-in-app | iOS and Android | wgpu-native | A sample of surface integration on both mobile platforms | [repository](https://github.com/jinleili/wgpu-in-app) |

The proof points are native apps and browser engines. I found no published JavaScriptCore plus
WebGPU measurement. React Native can run JavaScriptCore, and its WebGPU module is independent of
the JavaScript engine, so the bridge shape is proven; the H2-specific combination is not.

## 7. Unknowns and unverified points

- The v2 object and packed costs on an interpreted iPhone and on Android phones. Only the v1
  phone figures exist.
- The per-frame cost of six bind groups and 114 entries on Vulkan and Metal.
- The cost of Metal pipeline creation and Tint translation for the engine's shader set on the
  target phones.
- The cost of naga translation and wgpu pipeline creation for the same set.
- The release binary size for each implementation on the exact iOS and Android slices, with the
  engine's limits and features.
- Dawn's iOS behaviour on the product's minimum iOS version beyond "best effort".
- wgpu-native's `webgpu.h` coverage at the pinned revision, especially callbacks and
  `wgpuInstanceWaitAny`.
- The native equivalent of `copyExternalImageToTexture` for images, canvas and video on each
  platform.
- Whether the engine needs WebGPU compatibility-mode limits on any target Android device.
- The App Store outcome for a specific app that compiles Metal shaders at run time. The API is
  public and used in shipping apps; this is not a formal guarantee.

## Sources

Repository:

- `bench/native-h2/notes/h2-binding-schema.md`
- `bench/native-h2/notes/h2-binding-v2.md`
- `bench/native-h2/notes/h2-binding-review.md`
- `bench/native-h2/notes/h2-binding-v2-review.md`
- `bench/native-h2/notes/h2-android-v2.md`
- `bench/native-h2/notes/h2-ios-v2.md`
- `bench/native-h2/notes/h2-next-design-review.md`
- `bench/native-h2/README.md`
- `docs/concepts/backends.md`
- `.dev/decisions/D-01-gpu-layer.md`
- `.dev/decisions/D-174-apple-gpu-direct-draws.md`
- `packages/engine/src/gpu/webgpu/backend.ts`

External, accessed 2026-12-02:

- Dawn README: https://dawn.googlesource.com/dawn/+/refs/heads/main/README.md
- Dawn platform support: https://github.com/google/dawn/blob/main/docs/support.md
- Dawn binary size discussion: https://groups.google.com/g/dawn-graphics/c/0GRaBU4u8Ak
- Dawn Android ThinLTO size: https://dawn.googlesource.com/dawn/+/e989c654daded160a5611a8fe7b4297e06f9b056
- Dawn callbacks and events: https://github.com/infosia/webgpu-native-cts/blob/main/docs/03-webgpu-c-abstraction.md
- webgpu-headers: https://github.com/webgpu-native/webgpu-headers
- Khronos WebGPU update, March 2025: https://www.khronos.org/assets/uploads/developers/presentations/WebGL___WebGPU_Updates_2025-03-19.pdf
- wgpu platform features: https://wgpu.rs/doc/wgpu/documentation/features/
- wgpu-native: https://github.com/gfx-rs/wgpu-native
- wgpu Metal backend: https://github.com/gfx-rs/wgpu/blob/trunk/wgpu-hal/src/metal/device.rs
- MapLibre iOS WebGPU: https://maplibre.org/maplibre-native/docs/book/platforms/ios/ios-webgpu.html
- MapLibre Android WebGPU: https://maplibre.org/maplibre-native/docs/book/platforms/android/android-webgpu.html
- react-native-webgpu installation: https://github.com/wcandillon/react-native-webgpu/blob/main/apps/docs/content/docs/getting-started/installation.mdx
- Chrome 121 WebGPU on Android: https://developer.chrome.com/blog/new-in-webgpu-121
- Khronos WebGPU on Android: https://www.khronos.org/assets/uploads/developers/presentations/WebGPU_Meetup_-_WebGPU_on_Android.pdf
- Android Vulkan: https://developer.android.com/games/develop/vulkan/overview
- Apple Metal runtime library: https://developer.apple.com/documentation/metal/mtldevice/makelibrary(source:options:completionhandler:)?language=objc
- WebKit Source/WebGPU: https://github.com/WebKit/WebKit/tree/main/Source/WebGPU
- WebKit Safari 26: https://webkit.org/blog/16993/news-from-wwdc25-web-technology-coming-this-fall-in-safari-26-beta/
- ONNX Runtime WebGPU EP: https://onnxruntime.ai/docs/execution-providers/WebGPU-ExecutionProvider.html
- wgpu-in-app: https://github.com/jinleili/wgpu-in-app
- flutter3d_wgpu size: https://pub.dev/documentation/flutter3d_wgpu/latest/
