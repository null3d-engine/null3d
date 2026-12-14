# Native port plan: one project for the web and native apps

Status: Android is the first platform. The trial that shows one correct Creek frame comes before the
production code. Two records settle the main choices. [D-429](decisions/D-429-h2-native-port.md)
sets the route: the Rust core and the WebGPU calls are native, and the TypeScript scene API and
draw-list replay stay. [D-475](decisions/D-475-android-first-shared-host.md) sets the order, Android
first, and puts the native code in a host that later platforms share. This plan covers the build,
the platform integration and the work items. It does not re-open those choices.

## 1. What the port is

A developer writes one null3D project. It runs in a browser as it does now, and the same scene code
builds into an Android app. iOS and desktop hosts can follow on the same base.

The engine keeps its TypeScript scene API, sketch layer and draw-list replay. The Rust core and
every WebGPU call become native. Native services replace those of the browser:

| Service | Web | Android | iOS, later |
| --- | --- | --- | --- |
| JavaScript runtime | The browser's engine | JavaScriptCore from `jsc-android`, with its JIT | The system's JavaScriptCore, no JIT |
| Core | WebAssembly, threaded or single | Rust shared library | Rust static library |
| WebGPU | The browser's | Dawn on Vulkan | Dawn on Metal |
| Memory | `WebAssembly.Memory` | ArrayBuffer over native memory, no copy | The same |
| Surface | Canvas | `ANativeWindow` and a swapchain | `CAMetalLayer` and a drawable |
| Frame clock | `requestAnimationFrame` | `Choreographer` | `CADisplayLink` |
| Assets | HTTP | APK assets and streaming | App bundle and streaming |
| Audio | Web Audio | The sound add-on's mixer on `AAudio` | The same mixer on `AVAudioEngine` |

A Mac host would pair the iOS column's Metal and JavaScriptCore with a desktop window and input. It
has no place in the order yet.

## 2. One project, every platform

The sketch is already free of the web page. It runs in a worker, where `window` and `document` do
not exist, and it talks to the page through messages. That split is what makes one project possible:

| Part of a project | On the web | On Android |
| --- | --- | --- |
| `src/sketch.ts` and what it imports | The sketch worker | The same source, unchanged |
| Models, textures, sounds and custom shaders | The Vite build's output | The same files, from the app's assets |
| `src/page.ts` and `index.html` | The page | Not used: the Android app takes the page's part |
| `android/` | Not used | The developer's app: its name, icon, permissions and native UI |

### 2.1 What the developer runs

The names are proposals until the first version is built.

| Command | What it does |
| --- | --- |
| `bunx @null3d/cli add android` | Writes the `android/` folder once. The developer owns it from then on |
| `bunx @null3d/cli run android` | Builds the project, installs it on the emulator or an attached phone, and shows its log |
| `bunx @null3d/cli build android` | Writes an APK for tests or an AAB for the store |

The web commands stay as they are. The `android/` folder holds only the app's own settings and a
dependency on the null3D Android library, so an engine update changes one version number.

### 2.2 What the build does

The Vite plugin stays the one build for scene code, and it gains a native target. That target:

- starts from the sketch, not from `index.html`;
- bundles to one script, because the JavaScriptCore C API loads no ES modules, and turns dynamic
  imports and worker modules into parts of that script;
- ships the WebGPU shaders alone, as `gpuPaths: ['webgpu']` does now;
- resolves `new URL('./file', import.meta.url)` to a file in the app's assets;
- picks each package's native module in place of its WebAssembly file;
- stops with the name of the package or the browser API when the project uses something that the
  platform lacks.

### 2.3 What does not carry over by itself

- **WebAssembly.** `jsc-android` has no `WebAssembly` global. The engine's own modules have Rust or C
  sources, so they build as native code: terrain, wind, splats, sound, and the Basis, Draco and
  meshopt decoders. A developer's package has no such source in the project. Rapier, which the
  physics guide shows, is one. The options are a native build of each popular package, or a tool
  that turns any WebAssembly file into C that the Android build compiles. The second would keep the
  promise for every package, so A3 tries it first.
- **HTML UI.** An Android app has no page. Messages between the page and the sketch keep their names
  and shapes, so native UI can answer them. A clear WebView over the scene could also run the
  project's own HTML UI. A2 measures what the WebView costs per frame, and a decision record picks
  the default.
- **Browser calls in a sketch.** A worker offers `fetch`, `URL`, timers and `OffscreenCanvas`, and
  JavaScriptCore offers none of them. The host supplies `fetch`, `URL`, text encoding, timers and
  `performance`. `OffscreenCanvas` drawing needs a decision: one example sketch uses it.

### 2.4 How we know that it holds

One set of sketches runs on every platform from the same source. The image tests draw each one on
the web and on the native host, and compare the pictures. A pull request that breaks a platform then
fails on that platform's row. The three starter templates are in the set, so a new project starts
from code that every platform runs.

## 3. Repository layout

```
crates/null3d-native/        The core's C ABI, for every native platform
packages/engine/src/host/    The host interface, with its web and native sides
native/host/                 Shared C++: JavaScriptCore glue, memory bridge, Dawn binding, decoder
platforms/android/lib/       The Android library (AAR): JNI, surface, frame clock, input, assets
platforms/android/app/       The reference app, which runs the shared sketches
tools/native/                Build scripts: pinned downloads, Rust and C++ builds, packaging
```

Three rules keep the base ready for the next platform:

1. `native/host/` and `crates/null3d-native/` hold no Android or Apple call. A platform gives them a
   surface, a clock, files, input and an audio callback through one small C++ interface.
2. Engine code reaches the browser only through `packages/engine/src/host/`. A check in CI refuses a
   new use of a browser global outside it.
3. A platform folder holds only what that platform alone needs. Code that a second platform would
   copy moves to `native/host/`.

The spikes in `bench/native-h2/` stay as they are, as the evidence for the route. Production code
takes the parts that proved right, and does not import from the spikes.

## 4. The seam: one ABI, two bindings

`crates/null3d-wasm/src/lib.rs` exports about 320 functions to TypeScript, such as scene calls,
handles and addresses. The engine calls them as `glue.*`. Nobody writes the native copy by hand:

- One declarative source holds the names, arguments, returns and errors. A generator writes the
  wasm-bindgen exports, the C header `null3d.h` and the JavaScriptCore functions from it.
- `crates/null3d-native` gives the same functions as `extern "C"` symbols over the core, with the
  same handles, addresses and error codes.
- A parity test calls every function through both paths, and compares results and errors.

The WebAssembly path stays as it is. The TypeScript layer only needs to choose where `glue` comes
from.

## 5. Memory bridge and threads

The core owns its memory. JavaScript sees it through ArrayBuffers that copy nothing:

- Reserve a large address range at start, and commit pages as the core grows.
- Wrap the range with `JSObjectMakeArrayBufferWithBytesNoCopy`. On growth, wrap a longer length over
  the same address inside the native call, and update `memory.buffer` before it returns.
- Keep the moved counter where `CoreMemory` reads it, and never free the old block.
- Never pass a raw pointer through JavaScript, because Android tags the high bits.

The sketch and the replay run on one JavaScript thread first, as the single-threaded web build does.
The core's job system uses native threads. Android can share a JavaScript-made `SharedArrayBuffer`
and iOS has none, so the first build must not need one. A separate render thread is a later step,
if the measured frame needs it.

## 6. Build

Every native platform uses a pinned Dawn build: the `binaries-158.1.0` release of
`react-native-skia` (revision `1716e88c`), which the spikes use. It has builds for Android, iOS,
the iOS simulator and macOS. The build checks the SHA-256 of every archive, and keeps the archives
in a shared cache.

```sh
rustup target add aarch64-linux-android armv7-linux-androideabi x86_64-linux-android
cargo ndk -t arm64-v8a -t armeabi-v7a -t x86_64 \
  -o platforms/android/lib/src/main/jniLibs build --release -p null3d-native
```

- The Android library holds `libnull3d_core.so`, `libwebgpu_dawn.so`, `libjsc.so` from `jsc-android`
  294992, and the shared host with its JNI layer.
- The oldest system is Android 8.0 (API 26) with Vulkan 1.1, until the device runs show a reason to
  move it.
- The web build does not change, and a web project downloads none of the native files.

A later iOS host builds `crates/null3d-native` as a static library, and packs it with the shared host
as an XCFramework in a Swift Package. Its oldest system is iOS 16.

## 7. Host services

Each service is one part of the host interface:

- **Surface.** Choose the format and the alpha mode from what the surface offers. Configure it again
  when Android replaces it, after a rotation or a return to the app.
- **Frame clock.** Draw at the display's rate, and let the governor read the thermal state.
- **Input.** Touch, pointer, keyboard and gamepad events fill the existing input state.
- **Assets.** Read the paths that the web build uses, with range reads for streamed content.
- **Image decode.** The platform's decoder, away from the JavaScript thread.
- **Audio.** The sound add-on's Rust mixer on the platform's audio callback.
- **Lifecycle.** A pause stops the clock and releases the surface. The core keeps its memory.

## 8. Tests and devices

| Where | What it judges | What it cannot judge |
| --- | --- | --- |
| Emulator with the computer's GPU (`-gpu host`) | Each change: pictures against the web build, input, rotation, pause and resume | Phone speed and phone drivers |
| Emulator with SwiftShader | The same in CI, where no GPU exists | Speed of any kind |
| BrowserStack App Automate | Real phones: drivers, frame rate, start time and long runs | Figures that need a known heat state |

Real-device runs use BrowserStack. Automate, its browser product, runs no native app, so the runs go
through App Automate. `bench/native-h2/runner/` already uploads an app, runs it and reads the device
log. The production runner starts from it, and reads one result format from every app.

| Device | Graphics chip | When |
| --- | --- | --- |
| Galaxy S24 | Xclipse 940 | Every milestone |
| Pixel 9 | Mali | Every milestone |
| Galaxy S25 | Adreno | Every milestone from A2 |
| Pixel 10 | PowerVR | A5, as a wider check |
| Galaxy Tab A9 Plus | Adreno 619, 4 GB of memory | A5, as the low end |

A cloud phone can be warm or shared. A speed figure counts only when the checks in
[Native H2 benchmarks](native-h2-bench.md#result-checks) pass, and a milestone needs the same result
from two sessions. Run one session at a time, and keep each short.

## 9. Milestones

| Milestone | Deliverable | Done when |
| --- | --- | --- |
| A0 | The trial: the live engine draws one Creek frame in an Android app | The picture matches the web build on the emulator, and on the Galaxy S24 and Pixel 9. No validation error |
| A1 | The base: ABI generator, `null3d-native`, host interface, shared C++ host, memory bridge | Every exported function passes the parity test, and the web build's pictures and speed hold |
| A2 | An interactive Creek | Touch, assets, rotation, pause and resume work. The frame rate is no lower than the same phone's web build |
| A3 | Sound, and the parts that were WebAssembly | Terrain, wind, splats, sound and the compressed formats pass their tests. The choice for other packages is recorded |
| A4 | One project, two builds | The three templates and the shared sketches build for the web and Android from one source, with the commands above |
| A5 | Release | The library is published, the docs and skills cover it, CI runs the emulator, and the device table passes |

A0 settles the largest unknown. The spikes drew a recorded frame with the right command counts, but
their final screen pass wrote no colour, and their workload was not a full Creek frame.

Later platforms start from A1. iOS adds its surface, clock, files, input, audio and packaging. A
desktop host adds a window, a mouse and a keyboard.

## 10. Decisions to make

| Decision | Needed by |
| --- | --- |
| How the ABI's declarative source looks, and what generates from it | A1 |
| Native UI, a WebView over the scene, or both | A2 |
| How a developer's WebAssembly packages run | A3 |
| `OffscreenCanvas` drawing in a sketch | A3 |
| The final names of the commands, and who owns which file in `android/` | A4 |
| The download size that an app may add, and which Dawn parts to drop | A5 |

## 11. Risks

- **A correct full frame.** No spike has shown one. A0 comes first for that reason.
- **The seam drifts.** The engine's exports change often. Generation and the parity test hold both
  sides together.
- **Memory.** Growth, moved arrays and old buffers are the hardest part. The rules in section 5 are
  the contract.
- **The web build gets slower or larger.** The host interface adds a layer under hot code. The
  benchmarks and the size check judge every change to it.
- **GPU cost.** The native build does the same GPU work, so it holds the web frame rate and does not
  raise it. Work on that cost is separate.
- **Drivers.** The faults in [Driver bug reports](driver-bugs.md) can reach native code too. Keep
  their workarounds until a device run shows that one is not needed.
- **App size.** Dawn is about 16 MB and JavaScriptCore about 20 MB for each processor type, before
  compression. A0 records the size of the app.
- **Licences.** Dawn, JavaScriptCore and the bundled shaders need their notices in every app.
