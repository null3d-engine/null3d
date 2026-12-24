# Native port plan: one engine for web, iOS and Android

Status: planned. The next engine release comes first; the port starts after it. The route is
settled by [D-429](decisions/D-429-h2-native-port.md): the Rust core and the WebGPU calls are
native, and the TypeScript scene API and draw-list replay stay. This plan covers the build, the
platform integration and the work items. It does not re-open the route.

## 1. What the port is

The engine keeps its TypeScript scene API, sketch layer and draw-list replay. The Rust core and
every WebGPU call become native. The browser's three services are replaced by native ones:

| Service | Web | iOS | Android |
| --- | --- | --- | --- |
| JavaScript runtime | browser JS engine, JIT | JavaScriptCore framework, no JIT | `jsc-android`, JIT on |
| Core | WebAssembly (threaded or single) | Rust static library (arm64, simulator slices) | Rust shared libraries (arm64-v8a, armeabi-v7a, x86_64) |
| WebGPU | browser's WebGPU | Dawn on Metal | Dawn on Vulkan |
| Memory | `WebAssembly.Memory` | zero-copy ArrayBuffer over native memory | zero-copy ArrayBuffer over native memory |
| Surface | canvas | `CAMetalLayer` + drawable | `ANativeWindow` + swapchain |
| Frame clock | `requestAnimationFrame` | `CADisplayLink` | `Choreographer` |
| Assets | HTTP / bundle | app bundle + streaming | APK assets + streaming |
| Audio | Web Audio | `AVAudioEngine` or the sound add-on's mixer | `AAudio` or the sound add-on's mixer |

The one measured asymmetry: a third-party iOS app has no JIT. The H2 CPU model puts the iPhone's
JavaScript at 4.3 to 7.8 ms for Creek, below the GPU time, so it fits. The all-Rust route stays in
reserve for when GPU-cost work brings a preset near that CPU time.

## 2. The seam: one ABI, two bindings

`crates/null3d-wasm/src/lib.rs` exports 305 functions to TypeScript (`initEngine`, scene calls,
handles, addresses, error codes). The engine's page layer calls them as `glue.*`. The native port
should not write a second API by hand.

- Extract the export surface into one declarative source: names, arguments, returns, error
  semantics. Generate from it the wasm-bindgen exports and a C header (`null3d.h`).
- Build a new crate `crates/null3d-native` that provides the same 305 functions as
  `extern "C"` symbols over the core, with the same handles, addresses and error codes.
- On iOS and Android, a small glue layer exposes those symbols to JavaScriptCore as JS functions
  with the same names. A parity test calls every function through both paths and compares results,
  error codes and addresses.

The wasm path stays as it is; the C ABI is additive. The TS layer needs only a runtime switch for
where `glue` comes from.

## 3. Memory bridge

The core owns its memory. JavaScript sees it through zero-copy ArrayBuffers:

- Reserve a large address range at start; commit pages as the core grows (`mmap`/`mprotect`).
- Wrap the range with `JSObjectMakeArrayBufferWithBytesNoCopy`; on growth, wrap a longer length over
  the same address inside the native call, and update `memory.buffer` before returning.
- Keep the moved counter where `CoreMemory` reads it; never free the old block; never pass raw
  pointers through JavaScript (Android tags them).
- iOS has no `SharedArrayBuffer`: the core is single-threaded on the JS side, with native threads
  inside the core for the job system. Android may use the JavaScript-allocated `SharedArrayBuffer`
  direction where shared memory is needed.

The web path keeps `WebAssembly.Memory`; the page layer's memory pool stays web-only.

## 4. Build layout

```
crates/null3d-native/        C ABI over the core; staticlib + cdylib
platforms/ios/               Xcode project, Swift/ObjC host, SPM package
platforms/android/           Gradle library module, JNI, app template
tools/native/                build orchestration, Dawn fetch, XCFramework/AAR assembly
```

Both platforms consume a pinned Dawn build: `react-native-webgpu` binaries 158.1.0 (revision
`1716e88c`), already exercised by `bench/native-h2/dawn-spike` and `dawn-android-spike`. The build
pins the SHA-256 of every archive and extracts it under a shared cache.

### 4.1 Web

Unchanged: `bun run build` produces the two WebAssembly builds; the Vite plugin and CDN layout
stay as they are. The only addition is the runtime switch that picks the wasm glue.

### 4.2 iOS

```sh
rustup target add aarch64-apple-ios aarch64-apple-ios-sim x86_64-apple-ios
cargo build --release -p null3d-native --target aarch64-apple-ios
cargo build --release -p null3d-native --target aarch64-apple-ios-sim
cargo build --release -p null3d-native --target x86_64-apple-ios
xcodebuild -create-xcframework ...
```

- Artifacts: `Null3DCore.xcframework` (device + simulator slices), `Dawn` static library,
  `Null3DBridge` (Objective-C++: JSC glue, Metal surface, frame clock).
- The app links `JavaScriptCore.framework`, `Metal`, `QuartzCore`, `AVFoundation`, `UIKit`.
- Minimum iOS 16 for the first build; the Dawn pin and the JSC APIs used support it.
- Packaging: a Swift Package that vendors the XCFramework, plus a reference app in
  `platforms/ios/App`.
- Signing: development signing in CI for the reference app; the library itself is unsigned.

### 4.3 Android

```sh
rustup target add aarch64-linux-android armv7-linux-androideabi x86_64-linux-android
cargo ndk -t arm64-v8a -t armeabi-v7a -t x86_64 \
  -o platforms/android/lib/src/main/jniLibs build --release -p null3d-native
```

- Artifacts: `libnull3d_core.so` per ABI, `libwebgpu_dawn.so`, `libnull3d_bridge.so` (JNI: JSC
  glue, Vulkan surface, Choreographer).
- Package `jsc-android` r294992 as a dependency; it supplies the JS engine.
- Packaging: an AAR with the native libraries and the TypeScript assets, plus a reference app in
  `platforms/android/App`.
- Minimum Android 8.0 (API 26) and Vulkan 1.1; check the device matrix from `.dev/devices.md`.

### 4.4 CI

- A macOS job builds and tests the iOS simulator app and signs the reference app.
- A Linux job builds the Android AAR for the three ABIs and runs the emulator.
- A device job (BrowserStack App Automate) runs the reference app on an iPhone 17 and an S24+.
- The web jobs stay as they are.

## 5. Host services

Each service is a small platform interface the TypeScript side calls through the same glue object:

- **Surface and presentation.** iOS: `CAMetalLayer`, one drawable per frame, present on the
  display link. Android: `ANativeWindow`, a swapchain matching the surface, present with the
  choreographer's vsync.
- **Frame clock.** The update runs at the display rate; the render thread waits on the drawable.
  A frame limiter matches the governor's target. Thermal state is read where the platform exposes
  it, so the governor can react.
- **Input.** Touch and pointer events become the existing input state; keyboard and gamepad on
  Android where present.
- **Audio.** The sound add-on's mixer runs on the platform audio callback. The worklet code
  already has a native-friendly shape; the first build can use a minimal mixer if needed.
- **Assets.** The bundle/APK asset layout mirrors the web asset paths; range requests for streamed
  content; KTX2/glTF decode runs in the core as today.
- **Image decode.** Platform codecs for user images, on a worker.
- **Lifecycle.** Background/resume stops the frame clock and drops the drawable; the core keeps its
  memory.
- **Text and platform features.** Out of scope for the first build.

## 6. Milestones

| Milestone | Deliverable | Acceptance |
| --- | --- | --- |
| P0 | C ABI crate, JSC glue, triangle on iOS simulator and Android emulator | All 305 exported calls pass a parity test against the wasm build; the triangle draws |
| P1 | Memory bridge and scene creation | Creek's scene builds from TypeScript through the native core; no copy; growth keeps the pointer |
| P2 | Native binding, full frame | The real draw list records, submits and reads back with zero validation errors; the image checksum matches the web build |
| P3 | Host services | An interactive Creek demo on both devices: input, assets, audio, lifecycle, frame pacing |
| P4 | Performance | An integrated frame on an iPhone 17 and an S24+ at the web build's rate; the GPU-cost track reports the preset it can hold |
| P5 | Packaging and CI | A Swift Package and an AAR, reference apps, signed builds in CI, docs and templates |

P0 to P2 reuse the spikes in `bench/native-h2/`: `dawn-spike`, `dawn-android-spike`,
`zero-copy-spike` and `integrated-frame` already prove the pieces on their own.

## 7. Work items in order

1. **ABI inventory and generation.** Collect the 305 exports; define the declarative surface;
   generate the C header; write the parity test.
2. **`crates/null3d-native`.** Wrap the core; build for the three targets; no JS yet.
3. **JSC glue.** iOS first (the attached iPad and simulator make it testable); a C callback table
   with the same names; the memory bridge.
4. **Android glue.** JNI and `jsc-android`; the same callback table.
5. **Dawn integration.** Reuse the spikes' handle table and decoder; replace the packed trace with
   the live replay; surface and presentation.
6. **Host services.** Frame clock, input, assets; audio after the first interactive demo.
7. **Packaging.** XCFramework, Swift Package, AAR, reference apps, CI.
8. **Performance gate.** Run `bench/native-h2`'s integrated frame on the devices; compare with the
   web build; publish the preset each holds.

## 8. Decisions to make before P0

- **Platform order.** iOS first: the iPad and simulator are available, and JavaScriptCore is the
  system framework there. Android needs the JSC packaging and Vulkan on the emulator.
- **Threading.** Single-threaded sketch and render first; a render thread is the next step if the
  integrated frame shows headroom. iOS cannot use `SharedArrayBuffer`, so the split must be by
  message passing, not shared typed arrays.
- **JSC vs Hermes on Android.** The spikes use JSC; Hermes would change the binding and the JIT
  behaviour. Keep JSC for parity with the measurements.
- **Distribution.** A library for app developers (Swift Package + AAR) with reference apps, not a
  shipped game. This decides the asset layout and the app templates.
- **App size budget.** Dawn and the JSC library are large; decide the acceptable download size and
  whether to strip backends per platform (Metal only on iOS, Vulkan only on Android).
- **Minimum OS versions.** iOS 16 and Android 8 for the first build.

## 9. Techniques that only a native build can run

The web build draws every technique that a browser allows. The port can add the rest: HDR output
on every screen, the display's own frame clock, learned upscaling, ray queries and more.
[What a native build could add later](aaa-rendering.md#what-a-native-build-could-add-later) lists
each one, with what blocks it in a browser, what Metal and Vulkan offer, which phones have it and
the order to try them in.

- **When:** after the port draws the full engine. Another session takes this work up, so no
  milestone above holds it.
- **The seam:** Dawn exposes none of ray tracing, mesh shaders, shading rate or sparse textures.
  Decide first whether to extend Dawn or to add a Metal and Vulkan pass that shares textures with
  it.
- **The rule:** a scene looks right without them. The quality presets turn one off when the
  measured frame rate requires it, as on the web.

## 10. Risks

- **ABI breadth.** 305 functions with error codes and addresses; hand-writing the native path
  would drift. Generation plus the parity test is the mitigation.
- **Memory correctness.** Growth, moved arrays, old buffers and collection timing are the hardest
  part; the zero-copy note's rules are the contract.
- **No JIT on iOS.** The measured CPU fits, but a scene with far more per-frame JavaScript would
  not. The all-Rust route is the fallback.
- **GPU cost.** The port does not make Creek High 60 fps; the GPU-cost track is a separate product
  decision. The port's success measure is matching the web rate.
- **Dawn size and licensing.** Review the pinned binaries' licences and notices before shipping.
- **Driver faults.** The WebKit wedge and Adreno/Mali quirks in `.dev/driver-bugs.md` apply to the
  native paths too; keep the workarounds.
- **Startup and app size.** Dawn static linking and JSC dominate; measure first-frame time and
  binary size in P0.

## 11. What else is needed

- New decision records: C ABI generation, threading model, packaging and distribution, minimum OS
  versions, JSC vs Hermes.
- A `platforms/` guide in `.dev/` once the layout is built, and updates to the API and engine docs
  for the native host.
- CI runners: macOS for iOS, Android SDK and emulator, and the BrowserStack device matrix.
- A licence and notices pass for Dawn, JSC and the bundled shaders.
- The GPU-cost track: resolution scale, pass count, triangle/LOD budget, and a 60 fps target per
  device if the product wants one.
