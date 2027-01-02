# Native port plan: one project for the web and native apps

Status: Android is the first platform. A trial that replays one recorded Creek frame comes before the
production code. Two records settle the main choices. [D-429](decisions/D-429-h2-native-port.md)
sets the route: the Rust core and the WebGPU calls are native, and the TypeScript scene API stays.
The web build keeps its TypeScript draw-list replay; native hosts replay draw lists in Rust, as
[D-02](decisions/D-02-replay-language.md) now records.
[D-475](decisions/D-475-android-first-shared-host.md) sets the order, Android first, and puts the
native code in a host that later platforms share. This plan covers the build, the platform
integration and the work items. It does not re-open those choices.

## 1. What the port is

A developer writes one null3D project. It runs in a browser as it does now, and the same scene code
builds into an Android app. iOS and desktop hosts can follow on the same base.

The engine keeps its TypeScript scene API and sketch layer. The web build keeps its TypeScript
draw-list replay. On native hosts, the per-frame WebGPU draw-list replay runs in Rust over the
shared Dawn bridge ([D-02](decisions/D-02-replay-language.md)). The Rust core and every WebGPU call
become native. Native services replace those of the browser:

| Service | Web | Android | iOS, later |
| --- | --- | --- | --- |
| JavaScript runtime | The browser's engine | JavaScriptCore with its JIT, from the WebKitGTK 2.54.5 build that D-477 chose and section 6 describes | The system's JavaScriptCore, no JIT |
| Core | WebAssembly, threaded or single | Rust shared library | Rust static library |
| WebGPU | The browser's | Dawn on Vulkan | Dawn on Metal |
| Memory | `WebAssembly.Memory` | ArrayBuffer over native memory, no copy | The same |
| Surface | Canvas | `ANativeWindow` and a swapchain | `CAMetalLayer` and a drawable |
| Frame clock | `requestAnimationFrame` | `Choreographer` | `CADisplayLink` |
| Assets | HTTP | APK assets and streaming | App bundle and streaming |
| Audio | Web Audio | The sound add-on's Rust code and a native mixer, on `AAudio` | The same on `AVAudioEngine` |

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

The names are final from A4.

| Command | What it does |
| --- | --- |
| `bunx @null3d/cli add android` | Writes the `android/` folder once. The developer owns it from then on |
| `bunx @null3d/cli run android` | Builds the project, installs it on the emulator or an attached phone, and shows its log |
| `bunx @null3d/cli build android` | Writes an APK for tests or an AAB for the store |

The web commands stay as they are. The `android/` folder holds only the app's own settings and a
dependency on the null3D Android library, so an engine update changes one version number.

`add android` writes the folder once. From then on the developer owns its app files:
`app/build.gradle`, `app/src/main/AndroidManifest.xml`,
`app/src/main/java/dev/null3d/app/MainActivity.java` and `app/src/main/res/`. The build commands
write only generated files under `android/.null3d/` and `android/app/src/main/assets/`, and Gradle's
build folders. `android/app/src/main/assets/` is generated and overwritten on every build; the
developer keeps their own files outside it. The app template carries a recorded `shader-permutations.txt` so a native build ships
only the shader builds that the scene draws with. Until A5 publishes the Android library, `build
android` takes an AAR from `NULL3D_ANDROID_AAR`, or from the null3D checkout above the project, and
writes it into the app's local Maven repository under the version in `app/build.gradle`. A5 replaces
that local copy with the published library. A debug app accepts a `null3d_capture` intent extra that
names a file in its files folder: after the sketch is ready, it renders at a pixel ratio of 1.5 so
the held frame fills the scene surface, copies the scene surface alone with PixelCopy to a PNG and
logs `NULL3D_APP_CAPTURE`. A release app ignores the extra (`DebugAssets.captureFile`).

### 2.2 What the build does

The Vite plugin stays the one build for scene code, and it gains a native target. That target:

- starts from the sketch, not from `index.html`;
- bundles the sketch to one script, because the JavaScriptCore C API loads no ES modules, and turns
  dynamic imports into parts of that script;
- bundles the worker modules to a second script, which a helper thread runs (section 2.4);
- ships the WebGPU shaders alone, as `gpuPaths: ['webgpu']` does now;
- resolves `new URL('./file', import.meta.url)` to a file in the app's assets;
- gives `import.meta.url` a query as well, which the app fills with its start options. Creek and 13
  other example sketches read their options from `new URL(import.meta.url).searchParams`;
- merges the app's start options into the native page's search text. A debug app passes its
  `null3d_options` intent extra as the engine's URL switches (`?preset=low&hold=3`), and the native
  URL host service adds them to the page address's own search, so a held frame on the device uses
  the same switches as a browser page. The page address's own value stays first, so `URLSearchParams`
  reads it ahead of a repeated start option;
- picks each package's native module in place of its WebAssembly file;
- stops with the name of the package or the browser API when the project uses something that the
  platform lacks.

`bunx @null3d/cli build android` and `bunx @null3d/cli run android` invoke the installed
`@null3d/vite-plugin` with the
project's sketch and assets. Custom plugins or resolve aliases in a project's `vite.config.ts` are
not carried into the Android sketch build; the three starter templates need none.

The three starter templates' held frames pass section 8's picture limits on the emulator with
`-gpu host` against Chrome for Testing on this computer, and on a Pixel 9 Android 17.0 against
Chrome on the same phone. Both draw WebGPU at preset Low and hold 1 s: the debug app's
`null3d_capture` extra renders at pixel ratio 1.5 and copies the scene surface alone with PixelCopy
(CSS 720 x 1616, 1080 x 2424 pixels on the Pixel 9), and Chrome on the Pixel 9 draws the same CSS
canvas with its 2.625 DPR capped to 1.5. Empty and product match byte for byte; the game differs on
0.002% of pixels by at most two levels; every tile passes. On the emulator both draw 1080 x 1920 at
pixel ratio 1.5 and pass the same limits. A separate reviewer looked at the Pixel 9 pairs, and the
builder looked at the emulator pairs. The game's interactive run
on the Pixel 9 shows `Gems: 0` and then `Gems: 1` after one swipe. Under the merged start options
the Creek live app's hold capture and steady probe pass on the emulator, and `run android` reloads a
changed sketch through its versioned folder and symlink without a new install. The evidence and the
full test facts are in `bench/native-h2/a4/README.md`.

### 2.3 What does not carry over by itself

- **WebAssembly.** The `jsc-android` 294992 build has no `WebAssembly` global. The build that
  [D-477](decisions/D-477-android-javascriptcore-build.md) chose, WebKitGTK 2.54.5, enables
  `WebAssembly` and the JIT. Its probe runs a small module, grows memory and makes shared memory
  when the host sets `JSC_useSharedArrayBuffer=true`, which is off by default. `Atomics.waitAsync`
  is absent, and the engine has a message-based fallback in `packages/engine/src/shared/wake.ts`.

  This build settles the promises of `WebAssembly.compile`, `compileStreaming`, `instantiate` and
  `instantiateStreaming` on JavaScriptCore's own run loop. The public C API does not drive that
  loop, so on the native host those promises never settle, even for an empty module, while
  `new WebAssembly.Module` and `new WebAssembly.Instance` work. The native page bootstrap
  (`packages/engine/src/host/page.ts`) therefore replaces the four calls in every context with
  synchronous compiles and instances that answer in a promise, with the standard results. A compile
  holds its thread until it ends; the engine's large modules are native code on the phone, so the
  ones that compile there are small. The terrain add-on's module runs this way on the emulator, and
  its demo draws.

  The wind and splats add-ons' modules and the Draco decoder run this way too.

  The host does not set `JSC_useSharedArrayBuffer`, so `SharedArrayBuffer` is absent, yet
  `new WebAssembly.Memory({ shared: true })` still makes a shared buffer. The host's contexts share
  no memory, so `structuredClone`, `postMessage` and worker messages refuse shared buffers, views
  of them and WebAssembly objects with a `DataCloneError`, as a browser does on a page without
  cross-origin isolation, rather than handing over an empty object. A package that needs threads
  of WebAssembly therefore fails at its first message, with the reason. A compiled module goes to a
  worker as its bytes (section 2.4). The engine's own modules have Rust, C or C++ sources, so
  they can also build as native code: terrain, wind, splats, sound, and the decoders of section 6.
  A developer's package has no such source in the project. Rapier, which the physics guide shows,
  is one.

  If the chosen engine cannot run the engine's modules, or a developer package needs another path,
  the options are a native build of each popular package, or a tool that turns WebAssembly
  into C that the Android build compiles. The second would keep the promise for every package, so
  A3 tries it first. The tool must also find WebAssembly that a package keeps inside its
  JavaScript, as Rapier's `-compat` package does. The app must answer the package's calls to the
  `WebAssembly` API.
- **HTML UI and native UI.** An Android app has no page. The starter templates and docs lead with
  plain native Android UI, and later iOS UI, over a plain scene view connected by a typed message
  channel. Messages between the page and the sketch keep their names and shapes, so native UI can
  answer them. Native labels bind each frame to the UI layer, and the UI layer owns touches inside
  its bounds when it covers the scene. UI drawn inside the game stays available. In-game text has no
  native Android or iOS equivalent of HTML labels, and an MSDF text add-on is out of scope
  ([gaps](gaps.md)). The game template needs native UI for its score from `src/page.ts`.

  Whether a clear WebView over the scene also runs the project's own HTML UI stays undecided. A2
  measures what the WebView costs per frame.
- **Browser calls.** JavaScriptCore runs the language alone. It has no `fetch`, no timers and no
  `URL`. The table below lists every browser call in the source, and says who supplies it.

`bun tools/browser-calls.ts` finds the calls in `packages/*/src`, `packages/cli/templates/*/src`
and `examples/`, and prints the files that use each group. It leaves out tests, generated files, and
the command-line tool's own source and the Vite plugin, which run on the developer's computer. The
sound add-on's page file and worklet, the templates' `src/page.ts` entries, the early core
script and the example page, harness and Bun-only tool files are the named web-only files; each exact path and reason is in
`tools/lib/browser-call-scope.ts`, and the check fails when such an entry is stale. Shared template
and example sketches follow the same baseline as the packages. `bun run check` runs it, and fails
when a new global, or a new member of `navigator`, has no group or a group has no row here. It cannot
see a new method of an object that a group already holds, so the first run on a phone can still find
a missing one.

| Browser call | Who uses it | Who supplies it on a native platform | Milestone |
| --- | --- | --- | --- |
| WebGPU objects: `navigator.gpu` and what it gives | The engine's renderer and device checks | The shared host, over Dawn | A1 |
| WebAssembly: `WebAssembly` | The core, the decoders, and the sound, splats, terrain and wind add-ons | The chosen JavaScriptCore build, with shared memory when the host sets `JSC_useSharedArrayBuffer=true`. The engine's modules and threads are untested there. Native code replaces a module where that test needs it | A1 tests the core's modules; A3 decides the rest |
| Frame clock: `requestAnimationFrame` | The draw loops, page code and sound | The platform's frame clock | A1 |
| Timers: `setTimeout`, `setInterval`, `queueMicrotask` | All parts | The shared host | A1 |
| Log and clock: `console`, `performance` | All parts | The shared host, with the platform's log and clock | A1 |
| Downloads: `fetch`, `Response`, `Headers`, `AbortController` | The loaders, sound, splats and Island | The shared host, over the platform's files and network | A1 for the app's files, A2 for range reads and the network |
| Addresses: `URL`, `URLSearchParams`, `import.meta.url` | The loaders and most sketches | The shared host and the build | A1 |
| Text and copies: `TextEncoder`, `TextDecoder`, `atob`, `btoa`, `structuredClone` | glTF, the caches, baked light and splats | The shared host | A1 |
| Blobs: `Blob` | glTF, downloads, panoramas and splats | The shared host | A1 |
| Images: `createImageBitmap`, `ImageData` | Textures, glTF, Creek's clouds and Wet street | The platform's image decoder. The host wraps raw pixels | A1 |
| Workers and messages: `Worker`, `MessageChannel`, `postMessage`, `BroadcastChannel` | glTF, panoramas, tasks and sound | The shared host's helper thread (section 2.4) | A1 |
| Device facts: `navigator.userAgent`, `hardwareConcurrency`, `screen`, `matchMedia`, `devicePixelRatio`, `location`, `crossOriginIsolated` | The capability checks, presets and page code | The platform, as facts about the device | A1 |
| Streams: `DecompressionStream`, `CompressionStream`, `WritableStream` | Area lights, OpenEXR panoramas, SPZ splats and the module loader | The shared host | A3 |
| Storage: `crypto.subtle`, `indexedDB`, `caches`, `navigator.storage` | The caches of converted models and textures | Nobody at first: the caches stay off. A5 decides if start time needs one | A5 |
| Saved games: `openStore` of `@null3d/engine/store`, which uses `indexedDB` in a browser | A game that keeps its progress | The shared host, with one file for each value (section 7) | A3 |
| 2D canvas: `OffscreenCanvas` | Eight demos, frame captures and the device checks | Open: section 10 | A3 |
| Page and input: `document`, `window`, HTML elements, input events, `navigator.getGamepads` | The engine's page code and the demo pages | The Android app takes the page's part | A2 |
| Video: the `<video>` element, for video textures | The engine's page code | The platform's video player | A3 |
| Web Audio: `AudioContext`, its nodes and `AudioWorklet`, `navigator.audioSession` | The sound add-on | A native mixer on the platform's audio callback, with the add-on's Rust code (section 7) | A3 |
| Web tools: `PerformanceObserver`, `CSSStyleSheet`, `localStorage`, `navigator.serviceWorker` | The statistics panel, the inspector and page checks | Nobody: they are web tools | None |

The eight demos that draw with `OffscreenCanvas` are `baked-light`, `canvas-screen`,
`coat-and-sheen`, `picking`, `shared-textures`, `showroom`, `skyway` and `wet-street`. Most use the
example add-on in `examples/addons/screens/`. Their native builds stop with the plugin's named API
error, as section 2.2 requires. A4 built the three starter templates for both targets and also built
the shared example `examples/objects` for Android; the full shared-sketch sweep belongs to A5.

### 2.4 Work that runs in a worker

The single-threaded web build draws and runs the sketch on one thread. It still starts workers for
glTF files, panoramas and tasks. `runTask` is public, so a task can also be the
developer's own JavaScript. JavaScriptCore has no `Worker`, so the host must give this work a thread.

- **First choice: a helper thread.** A second JavaScript context, in a JavaScriptCore group of its
  own, runs the worker script. Messages copy their data between the two contexts. The frame goes on
  while a model loads, and `runTask` keeps its meaning.
- **Fallback: inline.** The sketch's thread does the work between frames. It is simpler, and a large
  model stops the picture while it loads.

A1 builds the helper thread, because Creek loads its models through the glTF worker. It measures the
longest frame while Creek loads, in both ways, and a decision record keeps the result. The native
decoders run on the core's job threads in either case. On the host-GPU emulator, inline Creek
loading had 102 stalls of at least 50 ms against 40 with the helper thread and took 16.2 s longer
to settle; the helper thread stays the choice
([D-479](decisions/D-479-worker-helper-thread.md)). No phone has run this measurement.

### 2.5 Debug and reload

- **Find a fault.** The browser stays the first place to debug a sketch, because the same source runs
  there with the browser's tools. On Android, `console` writes to the system log, and an error names
  the file and line of the source through the build's source map. A1 gives both.
- **See a change.** `run android` watches the project files outside `android/`. A change builds the
  script again, copies the built files into a versioned folder under the debug app's private
  `files/` folder, and switches the `files/null3d` symlink to it with one rename. It then sends the
  app a reload. The Android library reads a file through that pointer before the app's packaged
  assets, so the app starts the sketch again without a new install. A failed copy keeps the old
  pointer. Edits inside `android/` need another `run android`. The scene's state is lost. A4 gives
  this.
- **Step through code.** No debugger has been tried with either JavaScriptCore build for Android. A4
  tries one, and the docs then state what works.

### 2.6 How we know that it holds

One set of sketches runs on every platform from the same source. The image tests draw each one on
the web and on the native host, and compare the pictures by the rules of section 8. A pull request
that breaks a platform then fails on that platform's row. The three starter templates are in the set,
so a new project starts from code that every platform runs.

A1 adds the first such job to CI: the emulator starts the library and draws one small sketch. Later
milestones add the sketches that a software GPU draws in time (section 8).

## 3. Repository layout

```
crates/null3d-native/        The core's C ABI, for every native platform
packages/engine/src/host/    The host interface, with its web and native sides
native/host/                 Shared C++: JavaScriptCore glue, memory bridge, Dawn binding, decoder
platforms/macos/             The headless macOS host that CI builds and runs with no window
platforms/android/lib/       The Android library (AAR): JNI, surface, frame clock, input, assets
platforms/android/app/       The reference app, which runs the shared sketches
tools/native/                Build scripts: pinned downloads, Rust and C++ builds, packaging
packages/cli/android-template/ The Android app template that `add android` writes once
```

Three rules keep the base ready for the next platform, and each has its own check:

1. `native/host/` and `crates/null3d-native/` hold no Android or Apple call. A platform gives them a
   surface, a clock, files, input and an audio callback through one small C++ interface.

   From A1, CI builds both for macOS and draws one frame there with no window. A stray Android call
   stops that build, and a stray Apple call stops the Android build. The pinned Dawn release has a
   macOS build, so this needs no Mac app.
2. Engine and add-on code reaches the browser only through `packages/engine/src/host/`. A check in CI
   refuses a new use of a browser global outside it, in the add-ons, the template shared sources and
   the shared example sources as well. The sound add-on's page file and its `AudioWorklet` script,
   the templates' `src/page.ts` entries, the early core script and the example page, harness and
   Bun-only tool files are its web side, and the check lists them by name, reporting their calls apart from the migration
   baseline. Until the call sites move, `tools/browser-calls-baseline.json` lists the direct uses
   that remain in packages, templates and examples, and the check fails when a file adds a use
   beyond its entry.
3. A platform folder holds only what that platform alone needs. Code that a second platform would
   copy moves to `native/host/`. No tool can judge this, so the reviewer of each change to
   `platforms/` does.

The change that creates `native/` and `platforms/` also adds their rows to the table in
[AGENTS.md](../AGENTS.md#where-things-are).

The spikes in `bench/native-h2/` stay as they are, as the evidence for the route. Production code
takes the parts that proved right, and does not import from the spikes.

## 4. The seam: one ABI, two bindings

The engine's 322 calls are the public functions of `crates/null3d-engine/src/lib.rs`: scene calls,
handles, addresses and frame steps. TypeScript calls them as `glue.*`. Nobody writes a binding by
hand:

- The Rust signatures are the one source. `crates/null3d-bindings` reads them, and the build script
  of each binding writes its functions from them.
  [D-476](decisions/D-476-one-source-for-the-cores-calls.md) gives the reasons.
- `crates/null3d-wasm` holds the WebAssembly exports, and nothing else.
- `crates/null3d-native` holds the same calls as `extern "C"` functions, with the same handles,
  addresses and error codes, and the header `null3d.h`. The header lists every name in a macro, so
  the JavaScriptCore binding makes its table from the header and the C++ compiler.
- The clock, the request for job workers and the messages come from the program that runs the core.
  The header has one structure of callbacks for them.
- A build stops at a call that a binding cannot carry, and at a public call outside the engine's
  source file or through a re-export. A Rust test fails when the header is old.
- `bun run test:native` records what the WebAssembly core does, and repeats it on the native one. It
  compares results, errors, draw lists and memory. With `--android <serial>` it also runs on a device
  or an emulator.
- `bun run build:native --android` builds the library for `arm64-v8a`, and checks its functions and
  its 16 KB page alignment. `--abi x86_64` builds it for `x86_64` with the same checks.
- `bun run test:native` builds its native library with `web-math`, the web build's mathematics, so
  that it compares exact bits. Shipped libraries use the system's mathematics. On macOS and arm64
  Android, a shipped library differs from the web core in some uploaded float bytes, where a result
  ends in another last digit. The comparison does not measure a shipped library.

The WebAssembly path keeps its speed and its size. The TypeScript layer chooses where `glue` comes
from, and stops the job workers through the host (section 5).

## 5. Memory bridge and threads

The core owns its memory. JavaScript sees it through ArrayBuffers that copy nothing:

- The native heap reserves one range of 4 GiB at its first use, and makes pages usable as it grows.
  The base never moves.
- The range starts at a multiple of 4 GiB. Each address that the core gives is a 32-bit place in the
  range, as in a WebAssembly memory. A JavaScript buffer over the base therefore needs no
  conversion.
- State that TypeScript reads in place lies inside the range, such as the count of moved arrays. The
  library's static data lies outside it, so the native build puts that state on the heap.
- The declared maximum, the reserve and E1109 work as on the web.
- Wrap the range with `JSObjectMakeArrayBufferWithBytesNoCopy`. `null3d_memory_size` gives the usable
  bytes. On growth, wrap a longer length over the same address inside the native call, and update
  `memory.buffer` before it returns.
- Never read past that length, because the pages there are not usable. `memoryEpoch` does not count
  growths.
- Never free the old block, and keep the moved counter where `CoreMemory` reads it.
- Never pass a raw pointer through JavaScript, because Android tags the high bits.
- A 32-bit process cannot hold the range, so `armeabi-v7a` cannot run the core. Ship `arm64-v8a` and
  `x86_64` alone.

The sketch and the replay run on one JavaScript thread first, as the single-threaded web build does.
The core's job system uses native threads, which the host starts. Each runs `null3d_jobWorkerLoop`.

In a browser the page ends the job workers through words in shared memory and `Atomics.notify`
(`packages/engine/src/host/services/job-workers.ts`), which wakes no native thread. The native side
of that service calls the host instead (`job-workers.native.ts`). The host must call
`null3d_stop_job_workers` before it destroys the engine, and `null3d_wake_job_workers` after it
changes the yield word. An engine that starts after a stop can have another number of workers.

Android can share a JavaScript-made `SharedArrayBuffer` and iOS has none, so the first build must not
need one. A separate render thread is a later step, if the measured frame needs it.

## 6. Build

Every native platform uses a pinned Dawn build: the `binaries-158.1.0` release of
`react-native-skia` (revision `1716e88cc9e58398fab5d4473f7f2e858667b677`), which the spikes use. It
has builds for Android, iOS, the iOS simulator and macOS. `tools/lib/native-dawn.ts` records the
Dawn source revision, repository and three release patches, checks the SHA-256 of the headers
archive, each platform archive and the committed BSD-3-Clause licence text in
`native/third_party/dawn/LICENSE`, keeps the archives in a shared cache, and extracts them under
`target/native-dawn`. The macOS host links the static `libwebgpu_dawn.a` with Metal and its
supporting frameworks; the Android host links the shared `libwebgpu_dawn.so`. The Android package
build writes `DAWN-NOTICES.txt` and `dawn-build-manifest.json` from that provenance and packages
both as app assets beside the library. `SOUND-NOTICES.txt` goes with them. It holds the licences
of the Chromium code that the sound mixer follows and of the ear measurements in it
(`native/third_party/chromium-audio`). `OKHTTP-NOTICES.txt` goes only with an app that packages
OkHttp: the live app carries it, while the AAR, the smoke app and the CLI template stay offline and
carry neither OkHttp nor its notice. It holds the Apache License 2.0 notices of OkHttp 4.12.0, Okio
3.6.0, the Kotlin standard library 1.9.10 and JetBrains annotations 13.0, and the notice and
Mozilla Public License 2.0 text for the Public Suffix List data inside OkHttp
(`native/third_party/okhttp`). The CLI ships that notice and copies it into an app's generated
assets only when the app's `build.gradle` names OkHttp.

```sh
rustup target add aarch64-linux-android
bun run build:native --android
```

- The core builds for 64-bit targets only (section 5). The `build:native` command builds
  `libnull3d_native.so` for `arm64-v8a` with NDK 28.2.13676358, and checks its functions and its
  16 KB page alignment. `--abi x86_64` builds it for `x86_64-linux-android` with the same checks.
  The decoders, Dawn, Gradle library and apps take the same ABI through `--abi` or `null3dAbi`.
- The Android library holds `libnull3d_native.so`, `libjsc.so`, `libwebgpu_dawn.so`,
  `libc++_shared.so`, and `libnative_host.so`, the shared host with its JNI layer and the linked
  decoder archive. The NDK shared C++ runtime serves both the host and Dawn.
- The oldest system is Android 10 (API 29). From that version, every 64-bit device
  [supports Vulkan 1.1](https://developer.android.com/games/develop/vulkan/overview). An app can still
  reach a device without it, for example when somebody installs it from a file. So `Null3dSceneView`
  asks Android for the feature `android.hardware.vulkan.version` before each start, the same one that
  the store filters by. Below 1.1 it starts nothing and shows the player a text that names Vulkan.
  It does not ask the driver, because from Android 12 on the system can answer Dawn in place of a
  driver with Vulkan 1.0, and such a driver can then end the app. Every other start that fails after
  the script runs shows a text that does not speak of Vulkan, with the engine's code when the error
  has one. The log holds `NULL3D_START_FAILED` with the device's model and the error, and the start
  callback gets the error. A start that the view refuses before the script runs, such as one while
  another is pending or one the host does not accept, gives the error to the start callback alone
  and shows no text. The texts are the string resources `null3d_no_vulkan` and `null3d_start_failed`:
  a game translates them, or leaves them empty to show its own. A game that calls
  `NativeHost.startSketch` itself, without the view, gets neither the question nor the text.
- The feature is a line in a file of the device's maker and comes from no question to the driver.
  Android's compatibility test suite compares it with the version that the driver itself gives
  ([`testVulkanHardwareFeatures`](https://android.googlesource.com/platform/cts/+/refs/heads/main/tests/tests/graphics/src/android/graphics/cts/VulkanFeaturesTest.java),
  the same since Android 10). A device with Google Play has passed that suite. A device without it,
  or with a system that its owner built, can declare too little and still draw. It then gets the
  text, and the log names its model, so a run on such a device shows the mistake.
- A game can be too heavy for a phone that has Vulkan 1.1. The game then calls
  `Null3dSceneView.showTooHeavy()`. The view stops the scene and tells the player in one sentence that
  the device is not powerful enough for this game. The game decides from what the engine measured, not
  from the phone's name, so a later, lighter version runs there with no change. The text is the string
  resource `null3d_too_heavy`, and the log holds `NULL3D_SCENE_TOO_HEAVY` with the model alone.
- An engine failure can end the frames while the game runs, such as E1302 when the GPU does not come
  back. Where the engine names the cause `too-heavy` (`error.gpu.cause`), the view shows the too-heavy
  text. For every other cause, and without one, it shows `null3d_stopped`, with the engine's code
  when the error has one. That text blames nothing, because a driver fault proves nothing about the
  game. The log holds `NULL3D_SCENE_STOPPED` with the model and the whole failure, or
  `NULL3D_SCENE_TOO_HEAVY` with both when the cause is `too-heavy`.
- A stop that reports no failure logs nothing and shows no text.
- Each of the four texts has a Close button below it that closes the app when the view sits in an
  activity's window. Its word is the string resource `null3d_close`. A view whose context and parents
  hold no activity shows the text without the button.
- The library's manifest asks for Vulkan 1.1 as a required feature, so Google Play offers a game only
  to devices that have it. Each game inherits the line. The manifest also says that a touch screen
  is optional, because the host reads a mouse, keys and gamepads too.
  [By default, all apps require](https://developer.android.com/guide/topics/manifest/uses-feature-element#touchscreen-hw-features)
  a touch screen. A game that cannot do without touch sets `android.hardware.touchscreen` to
  required in its own manifest, and that wins over the library's line.
- The manifest names no OpenGL ES version. Google Play then takes the app to need version 1.0, which
  every Android device has. Nor does it fix an orientation: an activity that sets
  `android:screenOrientation` to portrait or landscape asks for a screen that can turn that way, and
  a permission such as `CAMERA` asks for its hardware. A required system library, a named texture
  format and a list of screen sizes hide an app too. `build-android-lib.ts` reads the manifests of
  our two test apps, the smoke app and the live app, and stops when one of them asks for more or for
  less. Nothing checks a game's own build yet.
- The web build does not change, and a web project downloads none of the native files.

### The JavaScript engine build

[D-477](decisions/D-477-android-javascriptcore-build.md) decides that apps ship `libjsc.so` built
from WebKitGTK 2.54.5 by `bench/native-h2/jsc-choice/scripts/build-webkit.sh`. Its 4 KB speed
comparison meets the record's rule. No phone has run the library, and the engine's own WebAssembly
modules and threads are untested. The spikes used `jsc-android` 294992, which fails Google Play's
rule for 16 KB memory pages and crashes on such a device.

[D-477](decisions/D-477-android-javascriptcore-build.md) compares four builds: `jsc-android`
294992, the Maven package `io.github.react-native-community:jsc-android:2026004.0.1`, the WebKit
fork that Bun 1.3.14 ships, and null3D's own WebKitGTK 2.54.5 build. Only WebKitGTK 2.54.5 passes
all 14 memory bridge checks on a 16 KB emulator and exports only the public C API. Its arm64
library is 37.1 MB, 13.2 MB after gzip, with English-only ICU locale data and the JIT tiers.

The build script pins every download's SHA-256, maps builder paths out of the library, writes a
build manifest, the notices and the source offer, and checks the export list and 16 KB alignment.
CI must build the library once and publish it with its SHA-256. Its licences put duties on every app
that ships it, which D-477 records.

A check refuses an app that holds an unaligned library. The Gradle settings build the test apps for
arm64 only. The x86_64 library is built and checked for alignment, but no device has run it.

### The Android platform layer

`platforms/android/` holds a Gradle project with three modules: `:lib` builds the AAR, `:app`
builds the smoke app, and `:live` runs the built Creek script on the window surface. The `:lib`
CMake build compiles the shared host from `native/host/`,
including its WebGPU binding, with the Android platform in `platforms/android/lib/src/main/cpp/`
and its JNI layer. It links `libnull3d_native.so`, `libjsc.so`, `libwebgpu_dawn.so` and
`libnull3d_decoders.a`, and packages the NDK's `libc++_shared.so`.

`bun tools/native/build-android-lib.ts` builds the core library and the native decoder library,
and prepares the pinned Dawn library, headers and notices. It checks that `libjsc.so` matches the
SHA-256 of the WebKitGTK 2.54.5 build, that `libwebgpu_dawn.so` matches the pinned Dawn release, and
that the NDK shared C++ runtime matches its hash before Gradle strips it. It runs Gradle with those
checked library paths. It checks every native library in both the AAR and the APK: Google Play's
full 16 KB memory page rule, no local build-machine path in the bytes, the packaged `libjsc.so` and
`libwebgpu_dawn.so` hashes, that the AAR and APK hold the same libraries, and that both packages
carry the generated Dawn notice and manifest. Dawn's prebuilt library keeps upstream builder paths
in its strings; the manifest records that they come from the upstream release. It also checks the
APK's 16 KB library offsets. Last, it searches the AAR and each APK for private data of the computer
that built them, as "Private data in an app" tells. The Android core build remaps the Rust toolchain paths out of the
library and fails when a machine folder remains. It needs the JavaScriptCore library from
`bench/native-h2/jsc-choice/scripts/build-webkit.sh`. The Gradle properties `null3dNativeLib`,
`null3dJscDir`, `null3dDecodersLib`, `null3dDawnLib`, `null3dDawnInclude`, `null3dDawnNoticesDir`
and `null3dCxxSharedLib` override the library, notices and include paths. The library module finds
the NDK host toolchain for the default `libc++_shared.so` path. The decoder build uses the shared
decoder tool, with its Basis definitions and arm64 floating-point contraction setting.

`bun tools/native/smoke-android.ts --serial <device>` installs and starts the smoke app and waits
for `NULL3D_ANDROID_SMOKE_OK` in logcat. `--evidence <path>` writes a JSON record with the source
commit, APK SHA-256 and size, device facts and filtered logcat. It requires Android 10 or later and,
by default, a 16 KB page device; `--allow-other-page-sizes` permits another page size. The app
starts an engine through the JNI layer and the Android platform. It checks text with BMP,
supplementary and zero code units in both source and errors. It reads assets as whole files and byte
ranges, rejects parent paths and negative ranges, configures transparent and opaque surfaces, and
releases the surface. It also checks the Java input event, the paused frame clock, and that the
window stays through a pause. It compares the screen size and the memory that the engine gets with a
second source on the device. At a density of 160 a hardware pixel is a CSS pixel, so a wrong screen
size passes there: give an emulator a phone's density first, with `adb shell wm density 420`. The
start script requests a WebGPU adapter and device through the platform's native window surface,
writes a buffer and reads it back, clears a canvas frame and presents it, and reads back an
offscreen render target. While paused, a second script draws and reads back the canvas offscreen
texture without a surface present. After resume, the app releases the window and attaches it again.
Two devices then present one canvas frame each to it, which Android refuses while an older surface
is alive. The test also checks the frame clock, helper thread, input queue and stubs, then destroys
the engine. The smoke activity uses `SceneSurfaceView`, which binds to one `NativeHost`, reports
view metrics, forwards activity and window-focus lifecycle events, routes scene-owned touch, hover,
wheel and key events through `SceneInput`, tracks gamepads from `InputDeviceListener` and their
motion and key events, and settles pointer capture requests on the UI thread. It forwards pressed
key releases and pointer releases on pause and focus loss, and refuses unadjusted movement. The
smoke start waits until the view holds window and view focus before it runs the hooks. A
pointer-lock request without window focus fails at once with a clear error, and the smoke wait
reports that refusal in place of `pending`. The smoke checks drive the view's touches, pointer lock
and exit, late capture release, wheel and captured relative motion, view metrics with a device pixel
ratio override, view pause and resume, gamepad keys, axes, focus release and device removal, and
layout rotation metrics, while direct `SceneInput` records cover multi-pointer splits, historical
samples, cancel, hover, scroll, key repeat and release, and captured movement. The view refreshes
density and insets on configuration and inset changes, the smoke test restarts the script context
through JNI and rejects the old scene token, and host pause and resume keep the hidden state in
step. The result of the 16 KB emulator run is recorded in
`bench/native-h2/android/results/native-host-smoke.json`. Wheel and captured relative-axis
calibration is checked by JVM fixtures and emulator synthetic events; calibration against a
connected mouse and Chrome on hardware remains an explicit limit. JVM tests in `:lib` cover key,
modifier, button and wheel conversions, and `tools/native/android-key-codes.test.ts` checks the
Android key map against the shared key codes except the F13 to F24 keys that Android does not have.

`platforms/android/live/` builds a second app that runs the live engine's sketch on the window
surface. The native sketch entry imports the shared TypeScript native page bootstrap
(`packages/engine/src/host/page.ts`) first, which installs the page globals, host canvas and host
worker over the host hooks before the sketch runs. The app passes the surface size in
`__null3dSurface`, loads `sketch.js` to register the built sketch, and runs `boot.js` to create the
canvas, start `createEngine`, await the first frame and then `engine.settled` for the garden and
plant loads. `CreekActivity` and `CiActivity` host their scene in `Null3dSceneView`: the view
starts the built sketch asynchronously with its boot asset as the start script, owns the label and
overlay layers above the surface, forwards surface changes and pause and resume to the native host,
remembers a pause or destroy that arrives before the host starts, refuses to restore a cleared
surface, shows the view again when a surface returns after a resume without one, logs surface
configuration failures, stops the sketch before closing the host off the UI thread on destroy, and
reports start and stop results through the host bridge. The smoke app keeps
`SceneSurfaceView` for its platform self-check. The generated
sketch files in `platforms/android/live/src/main/assets/` are ignored by git: run
`bun tools/native/build-sketch.ts`, then
`bun tools/native/stage-android-sketch.ts --source target/native/creek`, then
`bun tools/native/build-android-lib.ts --live`. The scene build writes `null3d-scene.json` beside
the scene's files. It holds one hash over the scene's sources, the hash of the native core library
and one hash over all the scene's files, which names the scene. An app build never packs an old
scene. `build-android-lib.ts --live` compares the staged scene with the checkout, builds and stages
an old one again with its own options, and then checks that the APK packs each of its files
unchanged. A current scene costs only the hashing. A scene with no record, or with files that the
build did not write, stops the build with the commands to run. Gradle's `:live:assembleDebug` makes
the same check and stops for an old scene too. Gradle starts that check with Bun, so `bun` must be
on the PATH of the program that starts Gradle, such as Android Studio. The app holds one build of
the engine's core: the check compares the library that goes into `lib/` with the scene's copy and
its record.

The record names no commit, because a checkout with edits has none. To prove the commit of a scene,
compute the hash of its sources in a clean, built checkout of that commit with `sceneInputHash` from
`tools/lib/native-scene.ts`, and compare it with the record. After a change to the Rust code, an app
build stops until `bun run build` has made the engine's WebAssembly core again.

The evidence records of the device runners name the scene's hash in `scene`. The live app logs
`NULL3D_CREEK_FRAME_OK` with the surface size after the first frame, `NULL3D_CREEK_SCENE_OK` once
the scene has settled, or `NULL3D_CREEK_FAIL` with the error. The app is the A1 integration
harness. `bun tools/native/sketch-android.ts` starts `CiActivity` and waits for the 320 x 180
WebGPU frame; `--lifecycle-probe` instead starts it without a surface, binds a host to its view,
then runs the pause and resume handlers and requires the lifecycle to stay hidden with no shown
event. `--evidence <path>` writes the run record with commit, APK hash, device facts, logcat and
the draw-time limit (`maxDrawMs`) and, for a non-default limit, its reason (`maxDrawReason`). The
16 KB emulator runs SwiftShader in software: the CI sketch's first-frame time ranged from about
44 s to 70 s under load, and a default 60,000 ms run measured 60,948 ms, so the recorded emulator
evidence uses an explicit 120,000 ms limit with that reason. The CI job keeps its one-minute
limit. The 16 KB emulator records are
`bench/native-h2/android/results/native-host-ci-frame.json` and
`bench/native-h2/android/results/native-host-lifecycle.json`.
`bun tools/native/creek-android.ts --serial <device>` starts `CreekActivity` and waits for
`NULL3D_CREEK_FRAME_OK`; `--evidence <path>` writes the same record, stored in
`bench/native-h2/android/results/native-host-creek-frame.json`. The app draws on after an error in the
sketch or on the GPU, so a tool must ask `failureIn` in `bench/native-h2/runner/lib/app-log.mjs`
before it accepts a result. It refuses every line at error level and every engine error code. Native
code writes a real fault with `Platform::LogFault`, which gives the line that level, and it writes a
step of normal use, such as a window that goes away at a turn, with `Platform::Log`. The GPU
reports its errors late, so a tool that reads the log with adb looks once more after the result.

On a Galaxy S20 (`SM-G981B`, Android 10, Mali-G77), `CiActivity` starts and draws the CI sketch on
the WebGPU tier in 3851 ms. Its picture passes against the Pixel 9's under limits written before the
run (section 8): no pixel past the color threshold, largest difference 7 levels. An agent that did
not build the change looked at both pictures and recorded the same scene, drawn right. On the CI
job's SwiftShader emulator the first frame took 9982 ms, inside the 60 s limit. So A1's Galaxy S20
part is passed. The test and the figures are in `bench/native-h2/notes/h2-creek-frame.md`. `web/ci-live-app.mjs` in
`bench/native-h2/creek-frame/` runs the sketch on a cloud phone: the cloud opens only launcher
activities, so the tool starts `CiActivity` itself.

The Galaxy S24+ (`SM-S926B`, API 37, 4096-byte pages) records and screenshots have the
`-s24plus.json` and `-s24plus.png` suffixes under `bench/native-h2/android/results/`. They cover
the production Creek frame, interaction, network, smoke, label probe and CI frame. The phone is
not one of the A2 section 8 targets.

A normal live `CreekActivity` enables host input and adds a native control overlay for the sketch's
`hud` message. `CreekHud` parses the groups, buttons, extras and sliders in that message, and
`CreekControlsView` draws them in a tabbed panel beside the scene. A control sends the group's or
button's existing message name and JSON value back through `Null3dSceneView`, so the sketch keeps
the state and returns it in the next `hud` message. The overlay covers the camera modes, the route
and hour sliders, mood, effect toggles and quality preset. Capture, hold, load-probe, steady-probe
and TypeScript-replay runs keep input and the overlay off. The overlay and label layers route each
pointer to the view that owns it: `Null3dSceneView` sends each target a subset of the pointer
events, so a finger on a control, a label or the scene acts independently of the others. A pointer
whose control or label becomes hidden, disabled or removed is cancelled and never reassigned to the
scene. JVM tests cover the HUD parser and action mapping and the per-pointer ownership map; the
label probe checks two touchable labels receiving separate pointers and a label hidden mid-gesture
receiving cancel.

`bun tools/native/creek-interaction-android.ts --serial <device>` starts `CreekActivity` with the
`interaction_probe` extra and checks the overlay controls, scene touch orbit and pinch, wheel,
keyboard, gamepad, a multi-touch split between control and scene, portrait and landscape rotation,
Home and resume, and focus loss with synthetic events. It starts from either orientation and
rotates to the other and back. Each captured frame must match the canvas drawing buffer, whose CSS
size follows the scene view and whose pixel size follows the preset's pixel-ratio cap. The probe
reads the live camera position through a probe-only hook on the sketch: each input check requires
the camera to move and the frames to advance, and each still check waits for the camera to settle.
The probe's pinch and multi-touch split gestures wait a frame callback after each step and before
lifting, so a slow device samples each spread. A held control touch must cancel on pause and on
focus loss without changing the hovered control's action. It waits for
`NULL3D_CREEK_INTERACTION_OK` in logcat tag `Null3DCreekProbe`;
`--evidence <path>` writes the run record. The API 36 host-GPU emulator run is stored in
`bench/native-h2/android/results/native-host-creek-interaction.json`.

`bun tools/native/label-probe-android.ts --serial <device>` starts `LabelProbeActivity` in the live
app and waits for `NULL3D_LABEL_PROBE_OK` in logcat tag `Null3DLabelProbe`; `--evidence <path>`
writes the same commit, APK, device and logcat record. The API 36 and API 29 emulator results are
`bench/native-h2/android/results/native-host-label-probe.json` and
`bench/native-h2/android/results/native-host-label-probe-api29.json`. Build the probe variant with
`bun tools/native/build-sketch.ts --label-probe`, stage it, and build the live APK; normal sketch
builds define `__NULL3D_LABEL_PROBE__` false and tree-shake the seam out of `sketch.js`, while the
probe variant keeps it. The label probe records use that probe APK; the CI frame, Creek frame,
lifecycle and smoke records use the normal build. The probe starts the built sketch bundle with its
own start script, which exposes the production `NativeLabelPresenter` through that seam, and
drives the presenter over a synthetic control buffer. It
binds labels before a script observer registers and checks the host early binding queue over JNI,
tests the two-argument message overload against the active view token, coalesces two presenter
frames in one turn through the host hook and JNI, filters and counts a stale presenter frame,
checks crossing hiding, depth draw and touch order, touchable screen and 3D labels, and clears
labels through the presenter. A `PixelCopy` capture checks the perspective `setAnimationMatrix`
draw, scene-box clipping, depth draw order and homography hit point; the probe also rejects a bind
past the 1024-binding capacity and checks its counter, tests strict JNI surrogate errors across
message, start, asset and script entry points, triggers the internal stop hook through the host
hook and JNI and checks that it clears all 1024 capacity bindings and views, rejects a start on the
stopped context, exercises the asynchronous start/stop state machine, and checks that
`bindHost(null)` drops late callbacks.

The API 29 label sink gate passed on an Android 10 emulator (API 29, 4096-byte page): the same
probe checks the perspective `setAnimationMatrix` draw, clipping, `setTranslationZ` draw and touch
order, transformed hit testing, the 1024-binding capacity and the start/stop state machine. The
API 36 run checked the same paths on the 16 KB emulator. BrowserStack App Automate time is
exhausted, so no physical Android 10 phone run was made.

`bun tools/native/network-probe-android.ts --serial <device>` starts local HTTP and HTTPS probe
servers and a raw keep-alive server, forwards their ports with `adb reverse`, and starts
`NetworkProbeActivity` in the live app. The activity loads the built sketch bundle so its calls run
through the native page fetch path, then checks GET, HEAD and range reads with 206 and 416 replies;
bodies for POST, PUT, PATCH, DELETE, OPTIONS and custom methods with exact bytes, default and
script content types, forbidden-header dropping, Origin and Accept-Encoding forwarding, and the
64 MiB request and 64 KiB keepalive caps; the redirect matrix (301 and 302 POST to GET with body
headers dropped, 303 non-GET/HEAD to GET, HEAD and GET kept, 307 and 308 kept, a self 303, 20 hops
passing, the 21st failing, no loop check, a missing Location as an ordinary response,
Authorization stripped on a port or host change, a bad scheme failing, and `redirect: 'error'`
making one request); one request for 408, 503 with `Retry-After: 0` (header hidden) and a broken
kept connection with a body; cancellation before and during headers, body, a redirect hop and an
upload; declared and streamed 64 MiB response limits; TLS failure, cleartext refusal, DNS failure,
OkHttp defaults and transparent gzip; a delayed body upload; and concurrent requests. It waits for
`NULL3D_NETWORK_PROBE_OK` in logcat tag `null3d`; `--evidence <path>` writes the commit, APK,
device and logcat record, and the runner logs the server request counters. Close hold and
close-cut behaviour for a body or keepalive request is exercised by the native host tests.

On the honest live APK at `78cf37ad8` (SHA-256
`2f2c0eefe305492c73c141098a31f3f40e00dad70ed5ececd5767ee486b4b9fc`), the API 36 16 KB emulator passed
all 16 checks. The phone probes ran through cloud tunnels from the same APK. BrowserStack Pixel 9
Android 17 passed 15 of 16; only `dns` failed because the tunnel intercepted the `.invalid` name
and closed the TLS connection (`SSLHandshakeException`). TestMu Pixel 9 Android 15 passed 13 of
16; the tunnel removed the empty DELETE Content-Length, terminated the kept keep-alive connection
so the broken-connection case did not reject, and answered the DNS check with a proxy CONNECT
502. Those three are tunnel or proxy behavior; the emulator proof and the host, Java and TypeScript
tests cover them. The BrowserStack counters were chain 42, loop 21, redirectError 1, status408 1,
status503 1, slowHeaders 2/2 against the emulator's 3/3, slowBody 2/2, slowUpload 1, HEAD 303
HEAD and keepalive 2 connections / 4 requests / brokenBefore 1 / brokenAfter 1. All cancellation
checks passed; the third slow-header request was likely the 120 ms hook-cancel request arriving
after the cancel through the tunnel. No further phone session ran.

`bun tools/native/label-bench-android.ts --serial <device> --evidence <path>` starts
`LabelBenchmarkActivity` in the probe-seam live APK and writes
`bench/native-h2/android/results/native-host-label-bench.json`. The activity loads the built sketch
bundle with `label-probe-entry.js`, which reports start without starting the engine or WebGPU, and
drives the production `NativeLabelPresenter` over a synthetic control buffer through the host UI
bridge. It measures presenter read/encode, snapshot validation, host copy and header validation,
JNI copy, Android parse and apply, binding and worst-case rebinding, host and Java coalescing,
unchanged frames and a 1,024-label 3D depth-order sequence. The API 36 16 KB emulator record
(`sdk_gphone16k_arm64`, pixel ratio 2.625, 342.9 x 304.8 CSS scene from a 900 x 800 px view) gives
these timings in microseconds (medians; spread and sample counts are in the evidence record; loop
phases reuse the previous completion timestamp so each sample makes one `host.now()` call, while
single-frame changed and depth steps bracket one update with two calls; `view.clockCallUs` logs
the measured cost of one call; allocation counts are Java objects per frame). Build the live APK
for this benchmark with `--label-timing`; normal builds compile the JNI timing code out:

| Bindings | Presenter update p50 | Changed frame JS p50 | JNI copy mean | Android parse p50 | Android apply p50 | Parse alloc | Apply alloc |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 0 | 0.08 | n/a | 2.88 | 0.79 | 0.50 | 0 | 0 |
| 1 | 0.29 | 34.5 | 2.50 | 2.63 | 1.46 | 0 | 0 |
| 100 | 17.3 | 77.9 | 2.76 | 27.4 | 131.9 | 0 | 0 |
| 256 | 49.7 | 107.6 | 8.26 | 60.5 | 183.3 | 0 | 0 |
| 1,024 | 193.2 | 320.3 | 12.3 | 243.2 | 818.9 | 0 | 0 |
| 1,024 3D depth | n/a | 452.0 | 16.0 | 381.3 | 933.0 | 0 | 0 |

The 0-binding row uses a crafted 32-byte empty snapshot for the host, JNI and Android stages
because the presenter sends no frame when it holds no bindings. At 1,024 bindings, snapshot
validation measures 28.5 us p50 (p95 33.2 us; 500 calls) and the host copy/header check 2.88 us
p50 (p95 7.17 us; 500 calls); the timing passes run with allocation counting stopped. Binding
1,024 views takes 6.0 ms in the Java loop and 6.6 ms end to end, and worst-case rebinding takes
9.5 ms and 9.6 ms; the presenter's own apply time totals 0.37 ms and 0.55 ms. Sending 32 changed
frames in one JS turn drops 31 in the host pending queue and delivers 1 through JNI, and 8 direct
Java `onLabelFrame` calls drop 7 and apply the last frame. Unchanged frames send nothing: 20,000
updates at 1,024 bindings make zero JNI deliveries and zero UI-thread Java allocations in a
separate allocation pass; PSS from `Debug.getPss` moves 128,409 to 128,441 kB, RSS from
`/proc/self/status` stays 211,728 kB, native heap grows 2,864 bytes and the GC count delta is
zero. Lower-count unchanged runs show process memory movement while UI-thread allocations stay
zero (for example 100 bindings: PSS 115,994 to 120,906 kB; RSS 198,032 to 202,128 kB), so stable
process memory is only claimed for the 1,024-binding run. At 0 bindings the allocation pass counts
one transient allocation across 3,000 updates (0.0003 per frame). The depth sequence keeps all
1,024 labels visible, changes `translationZ` ranks across the frames and causes zero global layout
passes.

The 20-frame single-turn changed and depth service samples have p50 320.3 and 452.0 us (min
292.7 and 426.3 us; p95 417.3 and 608.2 us). The 500-update presenter tight loop has p50 193.2
and p95 232.4 us. Parse (300 passes) has p50 243.2, p95 262.5 and max 378.4 us; apply (200
passes) has p50 818.9, p95 922.8 and max 1,202.6 us. The 1,024 depth parse and apply medians are
381.3 and 933.0 us (p95 412.3 and 1,094.1 us). The allocation counter is calibrated at startup
and turned on only around the separate allocation passes, never during timing.

Android snapshots decode into a reusable reader with fixed primitive arrays, and the applier
uses a primitive handle table, a reusable binding list and visibility array, preallocated
per-binding matrices and transform buffers, and a heap sort with no per-frame allocations. The
benchmark calls that production applier through a direct package bridge with no reflection or
method handles. Parsing and applying allocate zero Java objects per changed or depth frame on
the UI thread. The remaining Java allocation per changed frame is the single `byte[]` created by
the JNI label frame copy in `PostLabelFrameOnJava`; it is the on-change snapshot copy and is
absent on unchanged frames. Reusing one buffer would need cross-thread ownership or a
direct-buffer bridge change, so it stays a documented section 7 limit. The JNI timing
instrumentation is compiled only into builds that set `--label-timing`, so normal builds have no
timing atomic load on the frame path. JSC does not expose a JS heap allocation counter through
the host API; the unchanged path is checked by zero hook sends, zero JNI deliveries, zero Java
allocations, stable timing, PSS, RSS and native heap rather than by a JS allocation count. These
limits and the stage definitions are recorded in the evidence file.

Started with the `capture` boolean extra, the live app also takes one held-frame picture. It lays
out a 960 x 540 SurfaceView, sets the page's canvas to the same size, starts the host with a device
pixel ratio override of 1 for the capture, and creates the engine in hold mode at 1 second through
`__null3dCapture`. Normal live starts keep the display's density. Once the held frame is drawn and
the surface has presented it, the app
copies the SurfaceView's latest queued canvas buffer into a 960 x 540 bitmap with PixelCopy. It
writes `creek-live.png` to the app's external and internal files folders and logs
`NULL3D_CREEK_CAPTURE_PICTURE` with the RGBA and PNG SHA-256 values and color count. The copy reads
the canvas surface buffer itself, which the engine configured at 960 x 540, so it contains no
window chrome and is not scaled from the screen. Before capture, the page checks the hold time, tier, draw path, canvas size and pixel ratio. It
also refuses a blank held picture and requires a new frame and a successful surface present after
the engine started. The capture forces alpha opaque and refuses a blank or solid-color copy again
on the Java side. It hashes those RGBA bytes and encodes the same buffer as an RGB PNG. JVM unit
tests cover the normalization, hash, color count, blank-picture refusal and PNG encoding; PixelCopy
and the surface present need a device.

A held frame in hold mode presents only after the canvas device's submitted work completes. On the
software Vulkan emulator a held Creek frame takes seconds to render, and the deferred present runs
milliseconds after the submit. The software display path then presents a buffer before the image
is rendered. The SurfaceView stays black although the engine drew the correct picture.

The hold path therefore asks the host to wait for the device queue's submitted work before
presenting. It calls `setPresentAfterWork` from the drawing setup when hold mode starts. A live
loop keeps its deferred present with no per-frame wait, so frame pacing and the A2 frame-time
comparison stay unchanged. The A1 picture is still the SurfaceView's queued buffer copied with
PixelCopy after a successful present.

The scheduled present runs as a task after the frame callback returns. A frame callback can request
the next frame before it draws, as the sound mixer does. The event loop holds every frame request
made during a frame delivery, and issues one platform request after all callbacks return. The next
frame task therefore comes after the present task that the draw submit queued.

A frame that begins while the previous frame's present is still pending presents that frame first,
before its replay executes. Each drawn frame gets its own canvas texture and one present. A submit
with no pending canvas is a timer or proof submit and presents nothing. The gate and the flush are
in `native/host/frame_request_gate.h` and `ReplaySession::BeginFrame`; D-490 records the diagnostics.

The causes and evidence are recorded in `bench/native-h2/notes/h2-creek-frame.md`.

On the Google Pixel 9, the live engine app's held Creek picture passes the one-machine limits
against Chrome on the same phone: 0.001% of pixels past the threshold against 0.1%, mean 0.431
against 1, max 62, and no tile past its limits. The controls record passes too: the reference and
the picture pass, the wrong pictures are refused, and an invalid GPU call is detected with one
validation error while the picture stays unchanged. The pre-stated missing-draw control named the
bloom draw from the A0 pinned record, which was missing at the start of the run. The requirement
owner amended the control to the smallest visible draw that the check refuses on the regenerated
pinned record, by the rule of the add-on demos. That is line 4649, the `drawIndexedIndirect` of pass
181: 224 pixels changed, 120 past the 16-level threshold, max 93, and 2 tiles refused, the worst at
576,96 with a mean of 1.48. Of the 286 visible draws, 42 smaller ones pass, and so do 58 that change
more pixels but faintly, so the proof is for that fault and not for every draw of its size. The GPU
draws one record in several slightly different ways, so the control takes a replayed picture only
when at least 4 of 7 replays agree byte for byte. The old A0 bloom refusal very likely came from
such a difference and not from the bloom draw. By the owner's decision, a separate reviewer agent
that did not build the change makes the look at the reference, the live picture and the difference
picture, and it has not yet recorded one. The Pixel 9 live proof therefore stays open until that
look is recorded. The review page is `bench/native-h2/creek-frame/results/pixel9-look.html`; the
evidence and controls are in that folder and in `bench/native-h2/notes/h2-creek-frame.md`.

With `capture` and the `invalid_call` boolean extra, the app runs the same picture capture and then
makes one deliberately invalid WebGPU texture call inside a validation error scope. It logs
`NULL3D_CREEK_CONTROL` with the validation error count and requires a count above zero; the activity
then logs `NULL3D_CREEK_CONTROL_OK` or fails the run. The control tests the harness error detection
without changing the passed picture or limits.

With the `load_probe` boolean extra, the app records the interval between animation frame callbacks
from before `createEngine` until the scene settles and logs `NULL3D_CREEK_LOAD_FRAMES`, with the
longest interval, percentiles and intervals of at least 50 ms. It also starts a 100 s
`engine.measure` with `slowMs: 50` and logs `NULL3D_CREEK_LOAD_MEASURE` and
`NULL3D_CREEK_LOAD_MEASURE_SLOW` with the load slow frames and their main-thread phases. With the
`inline_workers` boolean extra, it sets the test-only `__null3dTestInlineWorkers` global so helper
workers run on the main event loop's thread. With the `steady_probe` boolean extra, once the scene
has settled it runs `engine.measure` for 10 s, or for the `steady_seconds` integer extra, at the
quality preset named by the `preset` string extra (`low` when absent, or `medium`, `high` or
`ultra`), and logs `NULL3D_CREEK_STEADY` with the inline worker and input probe flags, frame time,
frame counts, presented intervals, fps, CPU and GPU time, main-thread phases, slow frames, the
canvas and view metrics, document visibility changes, an input probe error when the probe could
not start, and observed input latency when the `input_probe` boolean extra is on. It also logs
`NULL3D_CREEK_REPLAY_PROFILE` with recording, queue-submit, finish and work-done times from the
page and native submit, present and event-processing timings from
test-only host hooks, and `NULL3D_CREEK_PROBE_MEMORY` with PSS, RSS, native heap, GC count and
time, and Java allocation and free deltas across the window. The memory snapshots bracket only
`engine.measure`, and the input probe drains events still pending when the measurement ends.
The probe fails if the page does not confirm a memory snapshot within 30 s, instead of measuring
outside the snapshots. When the engine chooses the preset, the app also logs
`NULL3D_CREEK_LOAD_MEMORY` each second from its start until the measurement begins, with the same
memory fields. `CreekActivity` logs `NULL3D_CREEK_STEADY_PROBE_OK` when the probe
finishes. The extras default off; shipped behavior, the web build and its sizes do not change.
`bun tools/native/build-host.ts` builds the host test binary, and
`target/native-host/null3d-host --live platforms/android/live/src/main/assets` runs the built live
sketch and boot scripts headlessly on the macOS headless Dawn Metal platform.

The Android platform provides:

- log to logcat tag `null3d`, a monotonic clock, and surface offers, configuration and release over
  `ANativeWindow` with RGBA8. `NativeSurfaceHandle` gives the native window, and `CreateDawnSurface`
  makes the Dawn surface from it with Android's native window surface source.
- a Choreographer frame clock on its own looper thread, woken by an eventfd, with the display
  interval from frame times and the thermal state from the API 30 thermal service when present.
- assets from the APK asset manager as whole files and byte ranges, with web-style path
  normalization and rejection of parent segments. Range reads need uncompressed assets; the smoke
  app marks its scripts `noCompress`.
- an input queue, helper threads through `std::thread`, and pause and resume: pause releases the
  surface, stops frame callbacks and discards a posted frame callback while the core memory stays.
- optional network through OkHttp 4.12.0 on four worker threads: the library compiles against
  OkHttp as `compileOnly`, declares no `android.permission.INTERNET` permission and packages no
  OkHttp classes or notices. `NativeHost` opens `NativeNetwork` reflectively, stores the bridge as
  an `Object`, registers it with the native host only when OkHttp is present and closes it only when
  present, so an offline app starts without OkHttp; without a bridge `AndroidPlatform::Fetch`
  returns `network is not supported`. The live app adds OkHttp and the permission; the smoke app
  and the CLI template stay offline. With OkHttp present: GET, HEAD, POST, PUT, PATCH, DELETE,
  OPTIONS and other valid token methods with bodies up to 64 MiB; a custom redirect loop of up to
  20 hops following Chrome's method and body-header rules, with no visited-URL check, Authorization
  stripped when scheme, host or port changes, an ordinary response when Location is missing,
  HTTP/HTTPS checked each hop and `redirect: 'error'` returning the first redirect response;
  forbidden script headers dropped, script Origin and Accept-Encoding forwarded; 30 s connect,
  60 s read and 60 s write timeouts; `retryOnConnectionFailure(false)` and a network interceptor
  that removes `Retry-After: 0` on a 503 so no request repeats; OkHttp defaults `Host`,
  `Connection: Keep-Alive`, `Accept-Encoding: gzip` and `User-Agent: okhttp/4.12.0` (script values
  win), transparent gzip decode unless the script names Accept-Encoding, and no default
  Content-Type; TLS through the platform trust store and Android's cleartext policy through
  OkHttp's Android platform; a 64 MiB buffered response limit checked against declared length and
  received bytes, with large bodies spilling to a cache temporary file. `Call.cancel()` stops a
  request; completion callbacks run outside the request lock; the host's close hold covers a body
  or keepalive request and closing cancels active calls without waiting for a worker thread. An app
  that packages OkHttp declares `android.permission.INTERNET` in its own manifest. Cleartext stays
  disabled by default; the debug live build's network security config allows it only to loopback
  hosts and the local probe tunnel hostnames used by cloud device runs.
- device facts from the app's display size, density, core count and Android version.

These parts are stubs or open in this slice:

- the TypeScript host layer does not use the host's frame clock or input queue yet.
- the WebGPU binding supplies the frame path's objects and methods; the rest of the engine's
  WebGPU calls are open, as "The WebGPU binding" in section 7 lists.
- the native target replaces the five mapped decoder WebAssembly files (meshopt decode, Basis
  transcode, simplifier, encoder and clusterizer) with the native decoder hooks. Draco's decoder and
  the add-ons' own WebAssembly files stay WebAssembly work for A3.
- a process holds one open `NativeHost` at a time. Section 7 gives the rules for the next one.
- the `native-android` CI job builds the x86_64 library and live app, then draws the 320 x 180 CI
  sketch on a SwiftShader emulator. The `native-jsc` job builds and caches the x86_64
  JavaScriptCore library, keyed by its pinned inputs. Both ABIs build; no phone has run the x86_64
  library.

### Private data in an app

Everybody who gets an app can unpack it, so an app must not tell whose computer built it.
`tools/lib/private-data.ts` searches an app for the path of the home folder, the user name, the
computer's name and each mail address in the git settings. It takes these values from the computer
at run time. From git it reads only `user.email`, because other settings can hold a token.

`build-android-lib.ts` searches the AAR and each APK, and the test tools search each app that they
pack. Every upload to BrowserStack or TestMu searches the app again.

The build stops for the path of a home folder, and only warns of a name or a mail address, because a
game can name its maker on purpose. Our own test tools and the uploads stop for all of them. Each
message names the file inside the app and the kind of value, and never the value.

The search opens zip archives inside the app, `.gz` and `.br` files, and gzip and zlib streams
anywhere in a file. It reads 8-bit and 16-bit text, the spellings of a path in URLs and JSON, and a
home folder as the name of one folder, such as `-home-name-project`.

A name must not stop a build by chance. The path of the home folder always counts, and so does the
user name right after `/Users/` or `/home/`.

On its own, a name counts only as a whole word, with at least 8 characters, and when it is not one
that many computers share, such as `developer` or `MacBook-Pro`. A shorter computer name counts in
an address, such as `user@name` or `name.local`. The log tells which names the search left out.

The search cannot see everything. The head of the file lists what it misses, such as Zstandard data,
Brotli data without the `.br` ending, text that the program joins from pieces, and the private data
of other people or computers.

The build does not search the Dawn library, which must match its pinned hash, because that file
names the folders of its own build. The log says so. An upload does search it. On a computer whose
home folder is `/home/runner`, as on GitHub's build service, an upload of an app with Dawn therefore
stops. Upload from another computer, and do not weaken the search.

### The decoders

`packages/engine/vendor/` holds the decoders as WebAssembly files alone, with no C or C++ source. The
native build downloads the source of the same version, checks its SHA-256, and compiles it.
`tools/build-basis-transcoder.ts` already does this for the web build of Basis Universal.

| Module | Version | What needs it | Milestone |
| --- | --- | --- | --- |
| meshoptimizer's decoder | 1.3.0 | Compressed glTF meshes, such as Creek's | A1 |
| Basis Universal's transcoder | 2.50 | KTX2 textures, such as Creek's | A1 |
| Draco's glTF decoder | 1.5.7 | Draco glTF meshes | A3 |
| meshoptimizer's simplifier, encoder and clusterizer | 1.3.0 | Levels of detail that the engine makes at load, which Creek's A1 frame needs for its code-built land mesh | A1 |

The native wrappers check meshoptimizer's input preconditions and the engine's KTX2 header and size
limits before they call the libraries. Native builds compile upstream assertions out, so a malformed
input must fail cleanly rather than reach an unchecked call.

Native builds compile the decoders with `-ffp-contract=off`. WebAssembly leaves multiply-add pairs
unfused, and arm64 contracts them, which changes Basis's BC7 output. Keep the flag on every decoder
object for host and Android builds.

A test sends the same files through the WebAssembly module and the native one, and the two outputs
must be equal byte for byte. A second test sends malformed and oversized inputs to the native
wrappers and requires a clean failure.

### Later platforms

A later iOS host builds `crates/null3d-native` as a static library, and packs it with the shared host
as an XCFramework in a Swift Package. Its oldest system is iOS 16.

## 7. Host services

Each service is one part of the host interface:

- **Surface.** Choose the format and the alpha mode from what the surface offers. Configure it again
  when Android replaces it, after a rotation or a return to the app.
- **Frame clock.** Draw at the display's rate, and let the governor read the thermal state.
- **Input.** Touch, pointer, keyboard and gamepad events fill the existing input state.
- **Assets.** Read the paths that the web build uses, with range reads for streamed content.
- **Image decode.** The platform's decoder runs in a small bounded worker pool away from the
  JavaScript thread. The pool bounds the combined bytes of queued inputs and active decode buffers:
  an active decode reserves eight bytes per pixel for the larger of the source and resized target,
  covering its platform bitmap and native pixel buffers, so overlapping large decodes reject as
  busy instead of exceeding the budget. It accepts at most
  64 MiB of input bytes, checked on both the JavaScript thread and the platform, and images of at
  most 65535 pixels a side and 32 M pixels. Both platforms preflight the header dimensions before
  decoding pixels and reject oversized headers with a distinct error. Android reads
  `BitmapFactory` bounds first, requires the sRGB color space for the default conversion and fails
  if that setup is unavailable, reads `ExifInterface` orientation first, decodes through JNI,
  releases the input byte array before reading pixels, reads bitmap rows in bounded bands without a
  full Java `int[]` copy and recycles the bitmap before applying orientation and resize. The headless
  macOS host reads ImageIO
  properties first, then copies common raw layouts or draws through CoreGraphics.
  Both pass straight RGBA8 pixels and the EXIF orientation to the shared options code, which
  applies orientation for `from-image`, flips vertically for `flipY`, premultiplies alpha when
  asked and resamples with nearest for `low` and bilinear for `medium` and `high`. It returns
  `rgba8-srgb` for color space conversion Default and `rgba8` for None. The macOS host converts
  non-sRGB profiles to sRGB for Default and keeps source profile values for None. Android decodes
  wide-gamut profiles to sRGB for both settings, so None reports `rgba8` while carrying sRGB
  values there. The two Android routes can round one level apart (seen on Android 10); the smoke
  test allows one level per channel between None and Default, while a wrong colour space differs by
  15 levels or more. Omitted `premultiplyAlpha` means None, and `imageOrientation: 'none'` is rejected.
- **Helper thread.** A second JavaScript context for the work of the web build's workers.
- **Page storage.** The native host keeps the engine's local notes in one file, `web-storage.local`,
  in the app's no-backup folder (`Context.getNoBackupFilesDir()`, passed at host creation). It writes
  a temporary file, flushes it and renames it over the old one, so an interrupted write leaves the
  previous file whole. Session notes stay in memory for one host process; a new host starts empty.
  A missing or damaged file reads as empty; a write that fails throws, which the engine counts as a
  start without stored notes. `storageGetItem`, `storageSetItem`, `storageRemoveItem`,
  `storageClear` and `storageKeys` are the hooks; `tests/native/web-storage.cpp` and
  `tests/native/host.js` check them. The calibration, start-marker, check, path and pipeline stores
  use local notes, and the play note uses session notes.
- **Compression.** The `zlibInflate` and `zlibDeflate` hooks read and write gzip, deflate and
  deflate-raw with the platform's zlib, in every context. The native streams service answers the
  engine's whole-array `decompress` and `compress` with them. A decompress with a limit asks for one
  byte past it, and a limit read from the first plain bytes decompresses those first, so the results
  equal the web helpers'. The native host offers no `zstd` and no stream objects. The splats demo
  loads its gzip SPZ chunks this way on the emulator.
- **Object addresses.** `URL.createObjectURL` copies an in-memory blob's bytes into one table in
  the process, under `blob:<origin>/<number>`, through the `blobUrlCreate` hook. `fetch` of such an
  address reads the table through `blobUrlRead` in any context, so a worker reads an address that
  the page made, as on the web. `revokeObjectURL` removes it. A blob with a part that reads later
  has no address. The Draco page test's sketch passes on the emulator with it: both Draco models
  load, a broken file is refused with E1416, and a fresh decoder reads the file again.
- **Audio.** The sound add-on's Rust code gives each voice its gain, place, pitch and filter cutoff,
  and the platform's audio callback runs it unchanged, from the engine's native library. On the web,
  the browser's audio nodes do the rest. `native/host/audio_nodes.cpp` does their work with
  Chromium's arithmetic: it resamples and filters each voice, pans it in the plain way, and limits
  the sum. `audio_mixer.cpp` joins those parts for the voices of one app. The JavaScript thread
  leaves its changes under one lock, which the audio thread only tries, so a callback never waits.
  `audio_decode.cpp` reads WAV files and brings every file to the output's rate, as Chrome's decoder
  does. The phone's own decoders read every other format, on a thread of the host.

  An MP3 decoder gives its first samples 529 samples late. The header that most encoders write lets a
  browser cut that delay. A file without the header keeps it in Chrome, but a phone's decoder cuts it
  from every file. So the host gives the phone's decoder one silent frame before such a file. The cut
  then takes silence alone, and each sample stays where Chrome has it.

  `bun --conditions=null3d-source tests/native/sound-android.ts --serial <device>` compares a device's
  decode of the sample sounds, all MP3, with Chrome's, with their headers and without. The difference may
  hold at most -90 dB of full scale, and the lengths may differ by one sample. Samples of 16 bits alone
  give about -101 dB. A decode that is one sample late, 0.1 dB too loud, kept to 12 bits or with its
  channels swapped must fail.

  `packages/sound/src/native-player.ts` takes the place of the add-on's page file. It loads each
  file once and drives the mixer through `__null3dHost.audio` (`sound_hooks.cpp`). `app_sound.cpp`
  owns the mixer and the output. The output stops when the sketch's frames stop, and opens again when
  they move or when the phone takes it away, as it does when the user unplugs headphones. A native
  app mutes the sound through `NativeHost.setSoundMuted`, for its own button or when another app
  takes the audio focus.

  The High and Ultra presets place each sound around the head with Chrome's ear model
  ([D-499](decisions/D-499-chromes-ear-model-in-native-apps.md)). `hrtf_panner.cpp` holds it:
  Chrome's ear measurements, its delays and its way of fading from one direction to the next. The
  host makes the filters on a thread of its own at the app's first sound with a place, which takes
  about a tenth of a second on a Mac. Until then, sounds pan by equal power. A sound that plays at
  the change has one gap of 5.3 ms, because the filters need that long to give their first samples.
  Chrome has the same gap. The filters take 8.0 MB of memory and the panners 0.3 MB. An app on a
  lighter preset, or with no sound from a place, never makes them. Once made, they stay when the app
  changes to a lighter preset, so a change back needs no new filters.

  The model goes to the 16 loudest of the sounds from places. All 32 voices at once would take 18%
  of a core on a Galaxy Tab A9 Plus, and the limit is 10%. The others pan by equal power, so a game
  with more than 16 such sounds differs from the web for its quietest ones. The mixer ranks the
  voices in each block by their volume after distance, not by what the file holds, so a quiet file
  counts as its volume says. A voice takes the place of another only when it is 3 dB louder, so two
  sounds that are about as loud do not take turns. It waits until the filters give their first
  samples, and then changes over in 8 ms. In that time noise dips by about 1 dB and a high tone by
  up to 2.4 dB. The two ways also differ in level and colour: wind alone by up to 4.8 dB, a tone of
  8 kHz by 12 dB. While the model is in use, every voice that pans by equal power sounds as late as
  the filters do, about 6 ms, so the two ways line up.

  Phones start on Low and tablets on Medium. A first-run calibration
  ([D-489](decisions/D-489-calibration-at-first-run.md)) can raise a strong device to High, and the
  player or the game can choose High or Ultra; a weaker device stays at its lighter preset, so it
  never makes the filters.

  A voice at rest keeps the place of its last sound, and its next sound fades from there. Chrome
  decides by a filter's computed tail when a voice rests, so `audio_nodes.h` computes the same tail.
- **Lifecycle.** A pause stops the clock. A canvas used during a pause draws into an offscreen
  texture so a running frame finishes, and reconfigures the window surface when the app resumes. The
  core keeps its memory. The window and its graphics surface stay through a pause, because Android
  often keeps the window, for example under a system dialog. An app therefore calls
  `NativeHost.releaseSurface` from `surfaceDestroyed`.

The add-on demos' held frames at 960 x 540 on the host-GPU emulator, against Chrome on the same Mac
(`reference.mjs --demo <name>`), are in `bench/native-h2/creek-frame/results/addon-*`, with Creek's
beside them. All four pass: terrain, vegetation-wind and splats differ in under 0.1% of their
pixels, with means of 0.001 levels or less, and Creek in 0.86%, with a mean of 0.009.

These pictures and the phones' below are from before main's 0.3.2 came in. The vegetation-wind ones show
the demo's old ground. [The Creek frame note](../bench/native-h2/notes/h2-creek-frame.md#what-the-merge-of-main-at-032-changed)
says what main changed.

They first came out up to half a step darker, blue most, because the native host runs no probe
worker and so never measured how the device writes the packed small float scene color. On a device
that truncates, as an Apple GPU does and so the emulator on a Mac, the scene shaders then added
no half step back. The native page thread now runs that probe on a short-lived device
(`host/services/gpu-probe.native.ts`), and reports `toward-zero` on the emulator as Chrome does on
macOS. The same probe measures the worker's other device answer, memoryless attachments. The
WebGPU binding offers `GPUTextureUsage.TRANSIENT_ATTACHMENT`, which Dawn takes on every device
without a feature, and the emulator and the Galaxy S24 accept it. Without it, a phone that asks for
MSAA drew with FXAA, where Chrome on Android keeps MSAA.

On the Galaxy S24, whose Exynos GPU also reports `toward-zero`, four fresh live held frames
(`s24-native-<demo>.png`) were captured through App Automate from the same four APKs, each with a
normal session and an invalid-call session. The emulator pictures (`addon-<demo>-emulator.png`) and
the Pixel 9 pictures (`pixel9-native-<demo>.png`) first passed their own references, then
`web/limits.mjs` wrote one limits file per frame before the S24 runs
(`limits-galaxy-s24-addon-<demo>.json`). Terrain and splats pass those limits (means 0.052 and
0.185 levels, no tile past its limits). Vegetation-wind is refused (28 tiles past their limits, the
worst at 448,224 with 1.563% of pixels and a mean of 2.59) and Creek is refused (0.393% of pixels
past the threshold against 0.144%, mean 1.02 against 1.00, 132 tiles, the worst at 768,96 with
8.008% of pixels and a mean of 8.50 against limits of 3.516% and 3.92). The four controls files
(`s24-native-<demo>-controls.json`) refuse every wrong picture and detect the invalid GPU call. The
non-builder look is open for all four frames, so none is yet a reference for the S24. The old
`-s24` pictures match the fresh ones within one level. The Draco page test's sketch passes on the
S24 as on the emulator.

The live engine's Creek held frame on the S24, `s24-native-creek.png`, is also the A1 live picture
for that phone. It is refused by the same rule and figures as A0's refused S24 recorded picture, so
A1's S24 requirement stays open until the frame is judged again. Both pictures are from before two
repairs. `c6fc3dc09` removes the dark dots and the darker rock in the mist
([the note](../bench/native-h2/notes/h2-creek-frame.md)). With it alone the frame is still refused, for
the leaves: 113 tiles, where it had 132. For the leaves, the owner's choice is that the engine
makes the blend between texture levels in its shaders. The A0 limits file
`limits-galaxy-s24.json` and the two refused S24 records are unchanged.

Chrome references for the four demos on a Google Pixel 9 and a Samsung Galaxy S25 are in
`bench/native-h2/creek-frame/results/`, at hold 1 and at the later frame hold 1.0166667, with a
`.json` record, log and load and read-back pictures beside each. They are named
`reference-chrome-pixel9-<demo>.png`, `reference-chrome-pixel9-<demo>-later.png`,
`reference-chrome-galaxys25-<demo>.png` and `reference-chrome-galaxys25-<demo>-later.png`; Creek's
hold 1 Pixel 9 pictures are `reference-chrome-pixel9-live.png` and
`reference-chrome-pixel9-live-later.png`. `pixel9-reference.mjs` captures them with `--demo <name>`
and `--device <name>`. Every reference has core SHA-256
`0ebc8cd5c8cd4f9f8a85863146133aa17a3fa42c2562b4a250d6237bb3b66e3a`.

Native held frames from all four demo sketches on both phones pass the same limits against their
same-phone references. Terrain, vegetation-wind and splats differ with a mean of 0.0000 levels and
a largest difference of one level or none, and Creek differs with a mean of 0.0014 levels and a
largest difference of 32 levels on both phones. The pictures are `pixel9-native-<demo>.png` and
`galaxys25-native-<demo>.png` in the same results folder, each with `-run.json`, `-log.txt`,
`-invalid-call.png`, `-invalid-call.json`, `-invalid-call-log.txt`, `-compare.txt`,
`-vs-reference-diff.png` and `-controls.json` beside it. The live APKs were built from source commit
`025a479bd743561cf9fc65c66e0ba88563d258d8` with core SHA-256
`0ebc8cd5c8cd4f9f8a85863146133aa17a3fa42c2562b4a250d6237bb3b66e3a` for the four demo sketches and
have SHA-256 `06bac52e4ebc4b26da998d7a347bf84888a4d4fd4a6d7e72976c7388c0165ec1` (terrain),
`b3068b9642cf5f57ef9cbe6c3a026edef53dd1e6de3fd320c2319ff8e08a8d16` (vegetation-wind),
`d0a08af06aaaab2ec24a2d4ab2ead576ee730d51e7f6b10a9cce9526f1add8d2` (splats) and
`b28250b52f24d8135e96df34912c665275b319b5917d9a9045572e2f8f0f10ce` (Creek). Each phone ran the
APK uploaded from that build. `web/pixel9-live-app.mjs` takes `--device <name>` and `--demo <name>`,
keeps the Pixel 9 Creek defaults, and records the normal picture and the invalid GPU call.

All controls pass for each of the eight pictures under the one-machine limits: the reference
itself and the named picture pass; a black picture, black against black, red and blue swapped, a
one-pixel shift, the frame one step later, the frame without its smallest visible draw from the
demo's pinned native replay record, and one invalid GPU call are refused or detected. The draw
tables are `bench/native-h2/creek-frame/results/<demo>-pinned-draws.json`; the smallest visible
refused draw changes 352 pixels for terrain (line 2055), 134 for vegetation-wind (line 1527), 209
for splats (line 486) and 243 for Creek (line 4649). The invalid GPU call reports one validation
error each time in `-invalid-call.json` and `-invalid-call-log.txt`. `web/reference-controls.mjs`
runs these controls, and the details, smaller accepted draws and hashes are in
`bench/native-h2/notes/h2-creek-frame.md`.

The Android platform layer in `platforms/android/lib/` provides the surface, frame clock, input
queue, assets, helper thread, device facts, image decode, sound and lifecycle services. Section 6
gives its build and smoke test.

### Saved games

A game saves with `openStore`, the same call as in the browser ([D-486](decisions/D-486-saved-games.md)).
The checks of names and values, the limits and the order of the calls are the same code. Only the
place of the values differs: `store/indexed-db.native.ts` takes the place of the browser's database.

- Each value is one file in the app's private folder `files/null3d-store`. The file's name is the
  value's name in hexadecimal digits, so no name can mean another path. The file starts with a
  16-byte head: `N3DS`, version 1, a byte that says text or bytes, two unused bytes, a 32-bit length
  and a CRC32 over the kind byte and the value bytes, with both numbers in the phone's byte order.
  A file shorter than its head, with a wrong mark, version or kind, a length past 4 MB or not equal
  to the file size, a wrong checksum, or text bytes that are not UTF-8 gives `E1603`, and never
  "no value". The reader checks the head before it allocates the bytes of the value.
- `openStore(name)` checks the store by calling `names(store)`. The first host call from
  `openStore`, `get`, `set`, `delete` or `names` opens the folders, counts the value files and
  removes dead part files from the scratch folder. A folder that cannot be read rejects with
  `E1602`, never as an empty store. Each of those four calls owns a hold for the close.
- One writer serves the whole process on its own thread (`SaveFiles`). The calls of every scene and
  worker run one after another, so a scene that opens reads what the scene before it saved. The writer
  does not belong to a host, and a close never cuts a write. The close waits for an open save by
  the one clock of [D-490](decisions/D-490-one-clock-for-a-close.md): for a second from the moment that the
  script hears, and never past 4.25 s after the leave. The writer has no limit of its own. A write that
  takes longer goes on by itself, as long as the process lives. A hook's answer returns through a
  weak reference to its script loop: if the loop has stopped, the answer settles no promise and
  releases its hold when the writer finishes, never touching the closed script context.
- A write fills a second file, waits until the disk holds it, and puts it in the place of the old
  one in one step. Then it waits for the folder too. Only then does `set` resolve. The rename is the
  commit point: before it the old value stays; a failure to flush the folder after it, or after a
  delete's unlink, rejects with `E1602` although the new value may already be in place
  or the old value gone. The second file lies in Android's folder for files without a backup, on the same disk.
  Each process of an app has one of its own. The next use deletes a part whose process number is
  gone, while a reused number keeps it until later; part files never count toward the 20 MB, and
  damaged value files do. The total of 20 MB holds for the stores of one process: each process
  counts the sizes at its first save, and then only its own writes.
- A process can end with no close at all, as after a swipe in the list of open apps. A save
  whose promise has not resolved can then be lost, and the value before it stays. So a game saves when
  something changes, and not only when the player leaves.
- All stores of an app keep at most 20 MB together, as counted by the one process that runs it.
  Android's backup takes at most 25 MB for an app and stops whole above that.
- The app decides what Android backs up, because a library that set this would change the backup of
  an app that already exists. The app manifests of `platforms/android/app`, `platforms/android/live`
  and the app template `packages/cli/android-template/app` name the library's two rule files:
  `null3d_backup_rules` for Android 10 and 11, and `null3d_data_extraction_rules` for later ones.
  Android then backs up the saved games
  and nothing else of the app, and it copies them to a new phone. An app that already has rules of
  its own adds `<include domain="file" path="null3d-store" />` to them. Without any rules Android
  backs up all files of the app, the saved games among them, and nothing at all once they pass
  25 MB together.
- `android:allowBackup="false"` stops the copy to the cloud. From Android 12 on, some makers'
  phones still copy the files when the player moves to a new phone. Rules that exclude the folder
  in both `<cloud-backup>` and `<device-transfer>` ask Android to leave it out of both.
- `NativeHost` names the folders from its app context before it creates the host, so every host
  that opens gets the same folders.

`bun run test:native-saves` holds the writer to known answers on this computer, and kills it at many
moments of a write. With `--hard-cut <avd>` it ends a whole emulator, in the middle of the writes and
at once after a single one. Only that can show a write that the system still held in its memory.
`tests/native/saves-android.ts` runs the browser's cases in the app, kills the app, and leaves it in
each way a player can. `tools/native/android-saves.test.ts` checks the backup rules and the app
manifests that name them.

### One graphics surface for each window

Android lets one graphics surface connect to a window at a time. Dawn keeps a released surface
connected until later GPU work ends, so a new surface that is made too early fails with
`VK_ERROR_NATIVE_WINDOW_IN_USE_KHR`. These rules prevent that:

- Attaching the window that is already attached changes nothing. Its surface stays.
- `WindowSurface` (`native/host/webgpu/window_surface.h`) owns the surface. A new window, another
  device, a released window or a script restart ends the old surface. The next one is made only
  after Dawn has destroyed the old one. To prove that, the release submits empty work and marks its
  end, and the wait then ticks the device until the GPU reaches the mark: in that tick, Dawn destroys
  first and reports afterwards. A submission does the same. An end that `wgpuInstanceProcessEvents`
  sees first proves nothing, so it needs a new mark. Only the JavaScript thread waits, for at most two
  seconds at each try. The next try goes on with the same mark, so the frames that a slow GPU draws
  off screen meanwhile do not lengthen the wait. A script's wait ends at once when the player leaves,
  so the game can still save. The close then waits for the window itself.
- A new canvas size replaces the window's images, at a turn of the phone, in split screen or after a
  change of quality. Android 11 and older free the old images at once, even while the GPU still draws
  to them, and the Mali GPU of the Galaxy M32 is then lost
  (`OrphanSwapchain` in Android's `vulkan/libvulkan/swapchain.cpp`). There the JavaScript thread
  first waits until the GPU has ended its frames. A frame with a new size tries twice, at the new size
  and when it asks for its texture, so it can hold the script for four seconds. When both tries run
  out, the frame draws off screen. This wait ends when the player leaves too. Android 12 and later keep
  an image until its frame ends, so they need no wait. A configuration that changes nothing keeps the
  images. During the wait the window shows its last frame, which Android stretches to the new shape.
- A frame whose window is missing, changing or refused, or whose wait ran out, draws off screen, and
  the log gives the reason. The next frame tries the window again. When a window that is there
  refuses every frame for five seconds, the canvas reports the error to the engine, and the app
  learns that its scene failed. A pause or a new window starts these five seconds again.
- `WindowGate` (`native/host/window_gate.h`) guards each call that touches the window: the
  configuration, the acquire and the present. `releaseSurface` turns away later calls at once and
  never waits: a call that already runs keeps its reference to the window, and the platform's
  reference to the old window goes when that last call leaves the gate, or at once when no call
  runs. Scripts, shader compiles and GPU work run outside the gate.

`bun tools/native/window-stress-android.ts --serial <device>` changes the window of the live Creek
app again and again, while the scene loads and afterwards. It opens a system dialog, goes home and
returns, turns and resizes the screen, starts the app from outside the launcher, opens the
notification shade, and locks the phone. A launch fails when its process ends, when the app opens a
second screen, when the log names a refused window or an app that does not respond, or
when the picture stands still. `tests/native/window.cpp` checks the rules without a device, as part
of `bun tools/native/build-host.ts`.

### Compiled shaders between two starts

A phone's driver needs most of a first start to compile the scene's shaders. `ShaderStore`
(`native/host/webgpu/shader_store.h`) keeps what it compiled, so the next start reads it.
[D-501](decisions/D-501-keep-compiled-shaders.md) holds the figures and the reasons.

Dawn asks for a piece by key and hands over each new one. Its key holds the shader, the state, Dawn's
version, the driver's name and version, and the driver's own cache number. It puts a check sum in front
of each piece, and it compiles again when the sum does not fit. The store adds what Dawn leaves open:

- **The file.** One file in the app's cache folder, at most 32 MB. Its head holds the hash of our Dawn
  library, the system's build and a check sum of the table. Another library or system drops the file.
  Each piece stands behind the hash of its key. The store never changes the file in place: it writes a
  new one beside it, and renames it.
- **One process.** All GPU devices of a process share the store. A second process of the app gets none.
- **The mark.** A driver that fails on its own old code could stop the app at every start. So a small
  guard file gets a mark before the driver sees the first old piece. The mark goes when the scene is
  at rest: for ten seconds the driver had no pipeline to build and nobody asked for a piece, and the GPU
  has finished a picture that came after that. It stays while a dialog covers the app, because the
  driver works on. It goes when the app is out of sight, and then no old piece goes to the driver.
- **After a bad end.** The next start finds the mark and asks Android how the process ended. A crash in
  native code, a hang, an end without a known reason or without a record drops the file. A kill for
  memory, the player, the system or a Java error keeps it. Android 10 keeps no records, so there the
  mark alone drops it. Two starts one after the other that the player left before any picture drop it
  too, because a driver that hangs looks like that.
- **A lost GPU or a refused pipeline.** When the device had read old pieces, the store is off for the
  rest of the process, and the next device compiles everything. If that one is lost too, the file stays.
  If it comes to rest, the old pieces were the cause, and the file goes. A rest counts only after the
  same work: the device must have asked for as many pieces as the lost one had read, and its largest
  picture must have at least nine tenths of the pixels. A smaller picture could live for that reason
  alone. After a refused pipeline only that pipeline gives the answer, when the driver builds it or
  refuses it again. The host ends the device itself there, so that the engine's restart makes the next
  one. An app that closes before the answer leaves the question to its next start, which reads nothing
  meanwhile. After three such starts that showed a picture but gave no answer, the file goes. A
  build without an error counts only when a later picture is finished on the same device, because Dawn
  ends the open builds of a lost GPU without an error too.
- **A pipeline that is always refused.** Some drivers refuse a pipeline from its source too. The guard
  file remembers each one by a hash of its shaders and its whole state, so it costs one restart at most.
  The label is not in the hash: the pipelines of one material share it, and it changes with the order in
  which a game makes its materials. The engine tries a refused pipeline twice, so the file also holds how
  often a device without old pieces met the refusal, and only a further one is doubted. Two mean always, so
  a game may make the same material again and again. A build that ends
  because the GPU was lost or the memory ran out is not a refusal.
- **No loop.** The second drop switches the store off until the library or the system is new. Ten starts
  in a row that read old pieces and came to rest set the count to zero.
  A lost GPU counts here although the old pieces may have had no part in it. On a phone that loses its
  GPU by chance in more than about one start of a hundred, the store may therefore end switched off after
  some time, and gives little there.
- **Calibration.** A lost GPU reports whether its device had read old pieces. If it had, the quality
  calibration ends without a result and leaves a note to measure without the store; a start after a
  crash that the guard saw with old pieces carries the same fact in its start options. A start that
  finds the note asks the store to read nothing and write nothing: the file stays whole, the pieces it
  makes are gone at its end, and an open suspicion is still answered and may drop the file. A later
  menu calibration on a settled result leaves the same note when it loses its GPU on old pieces; a
  loss during play at the stored result leaves it alone.
- **Writes.** One thread writes, at the lowest priority for processor and disk. While the scene loads, it
  writes at most every 20 seconds, and only when the new pieces are worth it. It writes once when the
  scene comes to rest. After that it writes only when the app leaves the screen, and then at normal
  priority, because Android stops the process soon.

`ShaderStore.use(ShaderStore.OFF)` in Java switches it off before the first scene view. `EMPTY` deletes
the kept pieces once. The measured starts and the test pictures of the live app run without it. They
take the start option `--es shader_store on` to use it. The log names the state at each start, and each
write with its time, thread and size.

`tests/native/shader-store.cpp` checks every rule without a GPU, and `tests/native/shader-store-dawn.cpp`
checks the store with Dawn on a Mac. Both run in `bun tools/native/build-host.ts`.

### Events and scripts

The UI thread never waits for a script. `HostHandle` keeps the rule with two locks:

- An event (a touch, a key, a pause, a resize, a focus change, a message, the sound button) holds the
  event lock only while the native host queues it. The UI thread may send events at any time.
- A script call (`runScript`, `restartScriptContext`, an asset read, a platform check) holds the script
  lock until the JavaScript thread has done its work, which can take as long as a scene load. It
  belongs on a worker thread. `close()` takes this lock last.
- The UI thread never waits for the graphics calls that use the window: a window change turns later
  calls away at once and releases the old window when the calls that already run have left the gate.

The host delivers touches, keys, lifecycle changes and view changes in the order in which they came
(`Host::PostInOrder`). Events that come during a long script wait for its end. The input queue then
joins moves of one pointer and holds 1024 events. When it is full, it drops moves first, and a
release last.

`HostHandleTest`, the host test and the Android smoke test check these rules.

### Events after the end

Android still sends events to a view whose scene has failed or stopped. `HostHandle` guards the
address of the native host: after `NativeHost.close()` an event does nothing, and a script call
returns an error text. `close()` lets go of the window before it ends the sketch. The app learns of
a failed scene from the `onError` callback of its start, not from a later event.

### Opening a game again

A player can leave a game with the back key and open it again while Android keeps the process. Android
decides whether the key closes the game:

- **Android 12 and 13 keep it.** The key puts a screen that the launcher starts into the background,
  however the player opened it. Measured on a Galaxy S22: the same process still ran after 86 seconds.
- **Android 14 and later keep it only when the home screen opened it.** This is how we read Android's
  source (`ActivityClientController`). After a start from a notification, a link or another app, the key
  closes the game. By the same rule it does so after the store's Open button, which we have not measured.
  Measured on a Pixel 9 with Android 17: a game that a command started closed each time.

So a game must save when its page is hidden, in `visibilitychange`, and not only at a close. Android can
end the process of a hidden game without a word.

Each opening gets its own `NativeHost`, with a new script context and a new engine:

- The core keeps one set of callbacks for the life of the process. They look up the host that is open
  at the time of the call, so one set serves every host.
- Android can create the new activity before it destroys the old one, and two hosts never run at the
  same time. So the constructor of `NativeHost` waits while the old host closes, without a limit
  (`HostPlace`). The player who returns then waits longer, and the game does not fail. Create the host
  on a worker thread. On the UI thread, which must be free to close the old host, the constructor throws
  at once when a host is still open.
- When another host is open and nothing closes it, the constructor waits 15 seconds and then throws.
  Interrupt the thread that waits when its own screen goes away. Then the wait ends, and no host opens
  for a screen that is gone.
- An activity must close its host on each path, also after a failed start. A host that stays open
  blocks every later one. Call `Null3dSceneView.closeHost` in `onPause` when `isFinishing()` is true,
  and make sure of it in `onDestroy`. Android can send `onDestroy` ten seconds after the back key, and
  the player would wait for it on a black screen.

One clock rules a close. It starts when the player leaves (`NativeHost.leave`), and every limit and
every time in the log counts from there:

| Time | What ends |
| --- | --- |
| 0 | The engine's level plans, and its textures and model files that have not begun |
| 4.0 s | The wait until the script hears that the player left |
| 4.25 s | The save, or earlier: a save has one second from the moment that the script hears |
| 5.0 s | The whole close |

The whole close takes two seconds at most when the script is free to hear and no worker or task of the
game computes. [D-490](decisions/D-490-one-clock-for-a-close.md) gives the measurements behind these
times.

- **Shaders.** The GPU library translates a shader on the thread that asks, and one frame can need
  many of them. Once the player has left, the engine puts off each pipeline that the frame has yet
  to build, until the script has heard. The objects of such a pipeline are missing from that frame,
  which nobody sees. A capture for a save waits for these pipelines, so it can fail for lack of
  time, but it gives no incomplete picture. A pipeline that a save asks for also stands behind those
  that already wait, so during a load such a picture can come too late. Such a wait can also take the
  time of every other save. So take the picture while the game runs, for example at each checkpoint,
  and store it in the save. If the save itself must capture, save the state of the game before the
  picture, and do not wait for the picture first. GPU calls in the code of a game stay as they are.
- **The engine's own work.** The level planner asks at each of its parts whether the player leaves, and
  stops. Work that has not begun is dropped. A texture or a model file that a worker already reads runs
  to its end. Stopped work gives no answer, so the game sees no error. A save must
  therefore not wait for a load.
- **How the script hears.** It hears `visibilitychange` and `pagehide`, as a web page does when the
  player leaves it. A script in a long step hears after that step, and before any timer, message or
  frame that became due in the meantime. No frame callback runs after the player has left. The
  moment is the start of the first listener, so a listener that saves before it returns has its
  second too.
- **How a save holds the close.** A listener that needs time returns a promise, as an `async`
  function does. The close goes on as soon as each of these promises has settled, and at once when
  there is none. A save that is already under way when the player leaves needs this too: the
  listener must return its promise, or the close can cut it off. A listener can also send data to a
  worker that the game itself started. The close then waits until that worker has handled the
  messages that it has, and the main script the answers to them. A worker that needs longer, for a
  timer or any other wait, sends an answer, and the listener returns a promise that settles at that
  answer.
- **Tasks of the game.** Each task that the game runs with `runTask` holds the close until the game's
  own code for its answer has run, also a task that began before the player left. It needs no promise.
  So a game whose task is no save can make a close up to one second longer.
- **What can be lost.** A listener that fails writes an error into the log. Other work that no promise
  covers can be cut off. Keep a save in one message: a message arrives whole or not at all. A script
  whose step runs past the four seconds is broken off in the middle of that step. It never saves after
  that, because its game state can be half changed. The host starts none of its listeners, timers
  or message handlers any more.
- **Services of the host.** `Host::HoldForSave` holds the close in the same way. It is not for games:
  each service that writes or sends data for a game takes a hold when it gets the data, and lets go when
  its work has ended. Any thread may do this, so a save from a worker counts too.
- **The end of the scripts.** After the save the close breaks off a script that still runs. Each later
  call of that script into the host, the core or the GPU throws, so the script ends at its next step
  (`Host::EndScripts`). The log gets one line about it, also when the script catches the error. Neither
  the page nor the app hears of an error. The close still waits for the script's one native call that
  runs, such as a shader translation on the script thread. It does not wait for GPU work that is under
  way: a background host thread does. A restart of the script context follows the same steps.
- **What can still take longer.** Only a script can hold a close longer: one long step. The host
  cannot end a script that computes without a call into the host. That can be a main script in one long step, a worker of the game, or a task of the game. Such a
  step holds the close until it ends, and a save is lost when the script does not hear in time. We saw a
  step of 5.5 seconds in Creek's own code, on a slow core of a Pixel 9. That is longer than the whole
  close may take. The step is shorter now, but other games and slower phones can have such steps too. The
  game holds its memory for that time, and a new opening waits. The player who left does not see it. A
  single pipeline build on the phone's shader compiler does not hold the close: the reaper thread waits
  for it after the close (see the next points).
- **The GPU library gets two pipelines at a time.** When a device ends, the library waits until its
  threads have compiled each pipeline that they were given. A close ends its device, and the engine
  ends a device that the phone took away. With no limit, that wait took 23.75 seconds on an Oppo A96
  (Adreno 610), whose compiler is slow. So `BuildQueue` hands over as many pipelines as the library has
  threads and keeps the rest. From the leave until the script has heard, it hands over none. Then they
  go on, because a save can need a picture. The close drops those that still wait when the scripts have
  ended. The limit costs no measurable start time: in 24 rounds on a Pixel 9 the median pair ratio of
  2 at once against no limit was 1.012 for the first picture and 1.009 for the scene ready. A single
  build can take longer than 1.0 s: the longest that we measured were 6227 ms on a
  Pixel 9, 7815 ms on a Galaxy S21 and 6867 ms on an Oppo A96 in earlier runs, and 7118 ms, 11152 ms
  and 7056 ms in the leaf and load runs of the final measuring app. Of the counted builds, 29 of 289, 78
  of 276 and 160 of 462 took over 1.0 s in the earlier runs, and 32 of 287, 78 of 283 and 160 of 462
  in the new ones. No script, UI or close thread waits for such a build. That time remains a property of
  the phone's shader compiler; shorter builds need engine work on the heavy shaders or the shader
  store.
- **A close gives each GPU device to one background thread.** A read-back, a pipeline build or a
  question for the end of the GPU's work holds its device until the library has answered. Nobody asks
  the library for answers after the close, so `Bridge::Stop` hands every device, and the library
  instance, to a single process-wide host thread named `null3d-reaper`. That thread waits inside the
  device destroy for the builds that the device has begun, ends the device, releases the instance, lets
  go of the objects that the bridge kept for its callbacks, and gives freed memory back to Android. It
  touches no platform object and no window after the hand-off. It is the one thread that waits for a
  build. Without it, each close leaves two threads of the library and the memory of the device until
  the process ends.
- **A device that ends with builds in work becomes lost at once.** `Device::Destroy` marks such a device
  lost and tells the engine, so the script does not wait for the builds in work. Its waiting builds go
  to the lost device and get the answer that the library gives on a lost device: success with an
  invalid pipeline. The device destroy runs after the last answer was delivered. A device with no build
  in work ends at once, as before. A device that the close hands to the reaper becomes quiet first: its
  waiting builds are dropped and its callbacks no longer reach the script.
- **The log.** It gives the wait for the save in a line of its own, and then each step of the close with
  its time, its processor time and the time on the clock. It names a step that takes more than two
  seconds while the step still runs. At five seconds it writes an error with the step that holds the
  close (`CloseLog`), and a new opening that waits writes one too.
- The activity of a game needs `android:launchMode="singleTask"`. A process runs one game, but with
  the normal mode Android opens a second screen when a notification, a link or another app starts the
  game. The open game keeps its place, so that second screen would stay empty. With `singleTask`,
  the open game comes to the front. It gets the new start in `onNewIntent`, and `getIntent` still
  gives the first one. The running game does not get options of the new start, such as a level in a
  link, and the live Creek app writes a line to the log when it drops some.
- The object addresses of a host end when it closes. One thread for the process
  receives the frame times (`FrameClock`), because Android keeps the event loop and the sockets of
  such a thread after the thread ends.

`HostPlaceTest`, `SaveWaitTest`, the host test and the Android smoke test check these rules. `bun
tools/native/window-stress-android.ts --serial <device> --openings 10` opens Creek ten times in one
process and compares the memory, threads and open files of the openings.

### The native host API

The shared host runs every JavaScript context on its own thread with an event loop. Scripts,
timers, frame callbacks, image decode completions and worker messages run on that context's
thread. JavaScriptCore drains microtasks when each script or callback returns, so Promise
continuations advance before the next callback. Each turn of the loop runs one due timer, looks for
finished GPU work when that is due, and runs one posted task. So timers that are always due cannot
hold back a finished frame or a worker message, and a worker that shares the thread gets its turn
too. Hold mode ran into that: its timers stayed due and the level-of-detail answers never reached the
page. As in a browser, a timer that five others led to waits at least 4 ms. Microtasks may still hold
back the rest, also as in a browser.

The host installs its services on `globalThis.__null3dHost` beside the job controls:

- Clock, timers and log: `now`, `requestFrame`, `cancelFrame`, `setTimeout`, `clearTimeout`,
  `setInterval`, `clearInterval`, `queueMicrotask` and `log`. `log` writes its level in brackets
  before the message to the platform log.
- View and lifecycle: `view` reports the scene canvas token's metrics through `info`, `viewToken`
  and `observe`. `lifecycle` reports visibility through `hidden` and `observe`. The native page
  bootstrap exposes these as document and canvas sizes, visibility and `devicePixelRatio`, and
  `ResizeObserver` entries with CSS and device-pixel boxes. Each observation receives an initial
  callback asynchronously. Host pause and resume send a `shown` event before the first resumed
  frame, and the first resumed frame counts no elapsed time.
- App files: `readAsset` and `readAssetRange`. A path whose first segment is a URL scheme, such as
  `https:`, `data:`, `file:` or `javascript:`, throws an `Error` that names the URL before the
  platform is asked. A path with parent segments is rejected by the platform. Range reads need
  assets stored uncompressed.
- Network: `fetch` supports GET, HEAD, POST, PUT, DELETE, OPTIONS and other valid HTTP token
  methods (TRACE, CONNECT and TRACK refused); bodies may be text, bytes/view exact bytes, HostBlob
  synchronous bytes, URLSearchParams, or absent, capped at 64 MiB (64 KiB encoded bytes for
  keepalive), copied at the call. Default content types match the browser; a script Content-Type
  wins. Forbidden script headers are dropped and control characters rejected. `redirect`
  follow/error, `credentials` omit/same-origin, `mode` cors, `cache` default/no-store, `priority`
  auto and boolean `keepalive` are obeyed; unsupported option values throw TypeError. A request
  with a body or keepalive holds the close like a save and is cut at the end of the save window
  without waiting for a thread. Asset and blob URLs keep their GET/HEAD (blob GET) rules and refuse
  bodies. `network.networkFetch(request)` returns the buffered response (`status`, `statusText`,
  `finalUrl`, `redirected`, `headers`, `ArrayBuffer` `body` or cancelled); `network.networkCancel`
  cancels a request; the host maps context ids to platform ids. A response over 64 MiB is rejected
  before crossing JNI. See [D-487](decisions/D-487-fetch-request-bodies.md) and the allowed
  differences from Chrome listed there.
- Text: `utf8Encode` and `utf8Decode`. Invalid bytes become U+FFFD unless the fatal flag throws a
  `TypeError`. `utf8Decode` strips one leading UTF-8 BOM, as `TextDecoder` does by default.
- Device facts: `deviceFacts` returns the user agent, core count, optional memory, pixel ratio, screen
  size, app base address, cross-origin flag and optional media facts (`pointerCoarse`,
  `prefersReducedMotion` and `colorScheme` of `light` or `dark`) from the platform. Headless tests
  configure those values; Android reads its touch-screen and night-mode configuration. The screen size is
  the whole display in CSS pixels, rounded up as Chrome does, and never in hardware pixels: the engine
  tells a phone from a tablet by the shorter edge, and starts them at different presets. That choice runs
  only when the app names no preset, so the Android scene view names none unless its author does. The
  memory is the nearest power of two from 1 to 8 GB, as Chrome gives it on Android. A tablet starts at
  Medium. The scene must therefore give back the memory of its source files before such a start: without
  that, Android closed Creek on a Galaxy Tab A9+ with 4 GB of memory 128 seconds after the start. Memory
  is not that tablet's only problem: at Low and full size, Creek lost its GPU 15 times in 484 seconds. The
  size of the drawn picture comes from the scene view alone. An iOS host must do the same: it gives the
  size of `UIScreen.main.bounds` in points, as `screen` does in Safari, and leaves the memory out, as
  Safari does.
- Images: `decodeImage` passes the bytes and the premultiply, colour space, orientation and resize
  options to the platform decoder, then resolves a Promise with the width, height, format and
  pixel `ArrayBuffer`. The platform decoder runs on its own thread. It returns straight RGBA8
  pixels and the image's EXIF orientation; the shared code applies orientation for `from-image`
  or a vertical flip for `flipY`, premultiplies alpha when asked, and resamples with nearest
  sampling for `low` and bilinear for `medium` and `high`. Tests decode PNG, WebP and JPEG
  fixtures, including an EXIF-rotated JPEG, 8-bit grayscale, 16-bit RGB, a Display P3 profile, a
  tiny huge-dimension PNG and concurrent decodes through the hook; the Android smoke app decodes
  the same kinds on an emulator.
- Workers: `startWorker`, `postToWorker` and `terminateWorker` in the main context, and
  `postToMain` and `setWorkerMessageHandler` in a worker context. A worker loads `worker.js` in a
  JavaScriptCore group of its own with its worker name and start options. The worker hooks take a
  plain value and an optional `ArrayBuffer` transfer list; the TypeScript worker shim maps the
  browser `postMessage(message, { transfer })` and `postMessage(message, transferArray)` forms
  onto them. Messages copy structured-clone values and move transferred `ArrayBuffer`s. The copied
  values include cycles, arrays and their extra enumerable properties, plain objects, dates,
  regular expressions, maps, sets, errors with their name, message, stack and cause, boxed Number,
  String, Boolean and BigInt objects, `ArrayBuffer`s, typed arrays and `DataView`s. Symbol values,
  boxed Symbols, functions, Promises and weak collections throw an `Error`. As in structured
  clone, other own properties of an Error are not copied. A picture outside the transfer list is
  copied too, and keeps its class: `setMessageClasses` tells the copy code of each context which
  classes to keep. A message with a port outside the list is refused, and a refused message moves
  nothing. Send a large set of numbers as a typed array: a copied list costs one text string for
  each element, because the copy must also find the list's extra properties. The host's helpers
  keep copies of the built-in constructors and methods they use, so a script that replaces a
  global such as `Object.keys` or `Promise.resolve` does not break them.
- Broadcast channels: `broadcastOpen(name, onMessage)` returns a channel id, `broadcastPost(id,
  data)` sends a structured clone, and `broadcastClose(id)` closes a channel. The hooks work in
  the main and worker contexts. The host serializes once, then deserializes a fresh copy on each
  receiving context's event loop and skips the sending channel. Closing a channel or stopping its
  context removes the callback.
- Decoders: `meshoptDecode(source, count, stride, mode, filter?)` returns the decoded bytes as an
  `ArrayBuffer`; `filter` defaults to `NONE`. `meshoptSimplify(indices, positions,
  positionsStride, attributes, attributesStride, weights, lock, targetIndexCount, targetError,
  options)` returns `{indices, error}`, with the indices as an `ArrayBuffer` and the error as a
  number; strides are in floats and the option bits are meshoptimizer's simplifier flags.
  `meshoptCacheOrder(indices)` returns the cache-ordered indices as an `ArrayBuffer`.
  `meshoptBuildMeshlets(indices, positions, positionsStride, maxVertices, minTriangles,
  maxTriangles, coneWeight, splitFactor)` returns `{meshlets, vertices, triangles}`, each an
  `ArrayBuffer`, holding the raw optimized meshlet records, vertices and triangle corners.
  `ktx2Transcode(file, options)` takes `{format, levels?, layers?, maxSize?}`, where `format` is
  the transcoder's name such as `cTFBC7_RGBA`, and returns the transcoded texels as an
  `ArrayBuffer`; zero levels or layers select all that the file holds, and the other limits are
  256 layers and 256 MiB. `heapBytes()` returns 0 because native decoder calls keep no heap
  between calls. Every decoder hook takes an `ArrayBuffer` or any view, copies its inputs so they
  stay detachable, and throws an `Error` for malformed data or a `TypeError` for a wrong argument
  type; numeric arguments must be JavaScript numbers. The hooks run on the calling context's
  thread and are installed in the main and worker contexts.

The headless host uses ImageIO and CoreGraphics by default, and a test may install its own decoder
through the headless options. Section 6 lists the Android services. The host calls every `Platform` method from its own
threads, so platform implementations must make them safe for concurrent calls; `platform.h` gives
the contract.

### The WebGPU binding

The shared host supplies WebGPU objects over Dawn. `native/host/webgpu/webgpu_bridge.{h,cpp}`
holds the Dawn instance, the platform surface and reference-counted wrappers for adapters, devices,
buffers, textures, texture views, shader modules, bind group layouts, pipeline layouts, samplers,
bind groups, render pipelines, compute pipelines, command encoders, command buffers and render and
compute pass encoders. It holds no JavaScriptCore call. `native/host/webgpu/webgpu_js.{h,cpp}`
maps those wrappers to JavaScriptCore classes, parses descriptors, creates deferred promises and
posts asynchronous completions back to the host event loop. `Platform::CreateDawnSurface` is the
surface seam: `AndroidPlatform` builds a Dawn surface from its `ANativeWindow`, and the headless
macOS platform returns null, so the host requests an offscreen Metal adapter and device with no
window. The host event loop polls `wgpuInstanceProcessEvents` every 4 ms. WebGPU asynchronous
callbacks request `WGPUCallbackMode_AllowProcessEvents`, so their Dawn calls and bridge state
changes run on the JavaScript thread, and no separate pump thread runs. Main cleanup releases the
Dawn surface and instance on the event-loop thread.

The host sets three Dawn settings by name. Dawn ignores a name that it does not know, so the Android
build stops when the pinned library lacks one of them.

- `vulkan_relax_max_inter_stage_shader_variables` is on, and it is set when the instance is made. The
  Vulkan driver of some PowerVR GPUs, such as the BXM-8-256 in the Moto G73 5G, offers 64 components
  between the vertex and the pixel shader. WebGPU's default needs 72, so Dawn refuses the phone. With
  the setting, Dawn asks PowerVR for 64, which gives room for 14 values. The GPU device still reports
  WebGPU's default there, so a shader that passes more gives no error. The shader compiler counts the
  values instead ([places.rs](../crates/null3d-shaders/src/places.rs)). An engine shader that needs
  more than 14 fails the build. A game's material stops the app's build with an error, and gives a web
  build a warning. An add-on package ships its shaders compiled, and its module carries the compiler's
  finding. The app's build reads it there and stops too. A package that an older release
  compiled carries no finding, so nothing counts it. The pinned Dawn source reads the setting in one
  place, behind a test for PowerVR, so it changes nothing on any other GPU. **Only the small sketch has
  run on a phone with this PowerVR driver.** Its picture passed on a Moto G54 5G of TestMu AI.
- `use_spirv_reconvergence_mode` is off, and it is set for each device. [The Creek
  note](../bench/native-h2/notes/h2-creek-frame.md#why-the-native-frame-was-slower-on-the-pixel-9)
  gives the cause and the proof.
- `vulkan_use_dynamic_rendering` is off on Arm's own Vulkan drivers before r52p0, and it is set when
  the host asks for an adapter. Those drivers can draw a render pass with the settings of an earlier
  one. The rule is Dawn's own, from a newer Dawn than the pinned one, and it is a precaution: no
  picture of ours has shown the fault. [Driver bugs](driver-bugs.md#arm-drivers-before-r52p0-a-render-pass-can-draw-with-the-settings-of-an-earlier-one)
  says when this code can go.

The engine's WebGPU calls are:

- `navigator.gpu`: `requestAdapter` (feature level and power preference) and
  `getPreferredCanvasFormat`; the probe also reads `wgslLanguageFeatures`.
- An adapter: `info`, `features` as a set, `limits`, and `requestDevice` with `requiredFeatures`
  and `requiredLimits`.
- A device: `features`, `limits`, `queue`, `lost`, `onuncapturederror`; `createBuffer`,
  `createTexture`, `createShaderModule`, `createBindGroupLayout`, `createPipelineLayout`,
  `createBindGroup`, `createSampler`, `createRenderPipeline`, `createRenderPipelineAsync`,
  `createComputePipeline`, `createComputePipelineAsync`, `createCommandEncoder`, `createQuerySet`,
  `pushErrorScope`, `popErrorScope` and `destroy`.
- The queue: `submit`, `writeBuffer`, `writeTexture`, `copyExternalImageToTexture` and
  `onSubmittedWorkDone`.
- Buffers, textures and views: mapping, mapped ranges, views and destroy.
- Shaders and pipelines: WGSL modules, render and compute pipelines, async builds and their
  rejection as `GPUPipelineError` with `validation` or `internal` reason, and
  `getBindGroupLayout`.
- Command encoding: render and compute passes, copy and clear commands, timestamp writes and query
  resolution, draws and dispatches with their state, and command buffer submission.
- A canvas: `getContext('webgpu')`, `configure`, `unconfigure` and `getCurrentTexture`.
- Constants: `GPUBufferUsage`, `GPUTextureUsage`, `GPUShaderStage` and `GPUMapMode`.

The A0 recorded trace uses a subset of that surface: create buffers, textures, samplers, shader
modules, bind group layouts, pipeline layouts, bind groups, render and compute pipelines, query
sets and command encoders; write and copy buffers and textures; record render and compute passes
with pipelines, bind groups, vertex and index buffers, draws, dispatches and indirect draws; resolve
and write timestamps; submit; wait for queue work; and map readback.

The binding installs `globalThis.__null3dHost.gpu` and sets `navigator.gpu` on an existing
navigator object, or creates a minimal navigator with `gpu` when none exists. It implements:

- `requestAdapter` and `getPreferredCanvasFormat` (which returns `rgba8unorm` for the platform's
  RGBA8 surface).
- Adapter `features`, `limits`, `info` and `requestDevice`; device `features`, `limits`, `queue`,
  `lost`, `onuncapturederror`, `createBuffer`, `createTexture`, `createShaderModule`,
  `createBindGroupLayout`, `createPipelineLayout`, `createSampler`, `createBindGroup`,
  `createRenderPipeline`, `createRenderPipelineAsync`, `createComputePipeline`,
  `createComputePipelineAsync`, `createCommandEncoder`, `pushErrorScope`, `popErrorScope` and
  `destroy`.
- `queue.writeBuffer`, `queue.writeTexture`, `queue.copyExternalImageToTexture`,
  `queue.onSubmittedWorkDone` and `queue.submit`; buffer `mapAsync`, `getMappedRange`, `unmap` and
  `destroy`; texture `createView` and `destroy`; query sets through `device.createQuerySet` and
  `querySet.destroy`. `copyExternalImageToTexture` reads decoded bitmap objects with RGBA or BGRA
  bytes, source and destination origins, mip level, copy size and optional vertical flip, and
  converts channel order for RGBA8 and BGRA8 destination textures. It reads a typed-array view with
  its byte offset and reads the source bytes only after all source and destination fields, so a
  getter cannot leave a stale pointer. It reads only the requested source rows and copies decoded
  bytes unchanged: destination `premultipliedAlpha` and `colorSpace` conversions are not applied,
  so callers prepare premultiplied or converted pixels first.
  `onSubmittedWorkDone` resolves through the event loop after the queue work completes and rejects
  when the queue work is cancelled or the device is destroyed before it completes.
- Bind group layouts with buffer, sampler, texture and storage texture entries, whose omitted
  fields take the WebGPU defaults and explicit null enum values are rejected; pipeline layouts from
  layout objects; samplers; bind groups with buffer ranges, samplers, texture views and dynamic
  offsets, given as an array, typed array or array-like, including the start and length form of
  `setBindGroup`. Dynamic offset lengths and ranges are bounded before allocation.
- Query sets accept timestamp and occlusion types, reject timestamp queries without the
  `timestamp-query` feature, and destroyed query sets reject later timestamp writes and resolves.
  Timestamp writes need a beginning or ending index, and query resolves accept timestamp and
  occlusion query sets and check range, destination usage, alignment, bounds and device.
- Render pipelines with automatic or object layout, pipeline constants, vertex buffer layouts and
  attributes, blend state per target, depth stencil state, primitive topology, strip index format,
  unclipped depth, front face, cull mode, depth bias, stencil faces and masks, and multisample
  count, mask and alpha-to-coverage. Compute pipelines with automatic or object layout, entry point
  and constants. `getBindGroupLayout` on render and compute pipelines.
- Command encoders with render passes (color and depth stencil attachments, load and store
  operations, clear values, resolve targets, depth slices and timestamp writes) and compute passes
  with timestamp writes. Render passes set pipelines, bind groups, vertex and index buffers,
  viewport, scissor, blend constant and stencil reference, and record draws, indexed draws and
  indirect draws. Compute passes set pipelines and bind groups and record dispatches, including
  indirect dispatches. Encoders copy buffers and textures, clear buffers, resolve query sets into
  buffers and finish command buffers for queue submission.
- Error scopes for validation, out-of-memory and internal errors. `popErrorScope` resolves with
  null when the scope is clean and with the matching GPU error object otherwise. The
  `GPUValidationError`, `GPUOutOfMemoryError`, `GPUInternalError`, `GPUPipelineError`,
  `GPUDeviceLostInfo` and `GPUUncapturedErrorEvent` constructors are installed and their objects
  pass `instanceof`.
- Device features report the requested features plus the defaults for the adapter's feature level
  and feature dependencies, not every adapter feature. Requests default to the core feature level;
  an unknown feature level resolves with no adapter, and a known feature the adapter lacks rejects
  with a `TypeError`. The adapter and device limits include the four compatibility per-stage
  storage limits, and `requiredLimits` parses them.
- Asynchronous adapter, device, mapping, pipeline and error-scope results as promises on the host
  event loop; `device.lost` and `uncaptured error` events.
- `__null3dHost.createCanvasContext()` returns one canvas context object per platform surface;
  repeated calls return the same object. It exposes `resize(width, height)`, `configure`,
  `unconfigure`, `getCurrentTexture`, `getConfiguration` and `size`. The context starts at
  300 x 150. The TypeScript canvas wrapper calls `resize` when its width or height changes. It
  reads `size` so its width, height and client metrics follow a resize from the native replay
  session. The wrapper exposes the `canvas` property itself and calls `configure` with `format`,
  `alphaMode`, `usage` and `viewFormats`.
  C++ does not install global canvas classes. Configure and resize validate before changing state
  and keep the previous valid configuration on failure; a successful configure installs the
  supported `viewFormats`, accepts `colorSpace: 'srgb'` and rejects unsupported colour spaces and
  `toneMapping`. It uses the platform surface's inherited alpha mode when that is the only mode
  Dawn offers and rejects other alpha mode mismatches. The context returns the same `GPUTexture` object until presentation, configure,
  resize or unconfigure expires it. Configure accepts any non-empty texture usage, including
  usages without `RENDER_ATTACHMENT`. On Android it configures the Dawn surface over the native
  window; on the windowless macOS host, and while the platform is paused, it owns an offscreen
  texture of the configured size and format. Queue submission presents an acquired surface texture
  through `wgpuSurfacePresent`; the windowless host and a paused canvas have no surface to present
  and expire the offscreen current texture. The platform surface generation changes on release
  and window replacement, and section 7 gives the rules for the surface that follows.

The rest of the list above is open: there are no WGSL language feature entries, `queue.writeTimestamp`,
`occlusionQuerySet`, render bundles, external textures, or worker-context WebGPU. `queue.writeBuffer` copies typed-array and buffer data
into the host before writing; it applies the WebGPU element units for typed-array offsets, but later
work should avoid the copy on the upload path. Mapped ranges check alignment, bounds and overlaps;
`unmap` and `destroy` detach their `ArrayBuffer` views, transferring a mapped range view throws a
`TypeError`, and a pending map that is unmapped or destroyed rejects with an `AbortError`. A mapped
write range points at Dawn's memory while it is mapped, so the detached views are the only
protection after unmap. A read mapping copies its range once when the map completes and its views
alias that copy, so writes are discarded on unmap as the specification requires. The adapter reports one device
only, as Dawn consumes an adapter after device creation, so a second `requestDevice` calls
`requestAdapter` again. The event loop poller calls `wgpuInstanceProcessEvents` every 4 ms; a future
slice can use Dawn futures to wait instead, and the JavaScript binding installs WebGPU in the main
context only.

Tests in `tests/native/host.js` cover the adapter and the default feature level, requested device
features and feature dependencies, compatibility limits, buffer readback, typed-array offsets,
partial mapped ranges, mapped write and read ranges with detach and abort checks, mapped-at-creation
staging, texture and view creation, bind group layouts, pipeline layouts, samplers, bind groups,
render and compute pipelines with constants and full pipeline state, pipeline rejection, command
encoding for render and compute passes, draws and dispatches, bind group layout defaults and invalid enum values, typed-array,
array-like and ranged dynamic offsets with bounded lengths, external image copies at mip levels
with flipY, BGRA and sRGB destinations, a subarray byte offset, a detaching getter and
overflow-sized dimensions, queue completion after submitted work, timestamp and occlusion query
sets with timestamp write and resolve validation and destruction, texture upload copies, canvas
configuration, paused offscreen canvas drawing and readback, transaction and texture identity,
canvas submission and clear readback, error scopes
and constructors, uncaptured errors, device loss, broadcast channels across main and worker
contexts, and the optional device facts. The Android smoke test covers adapter and device creation
over the Vulkan surface, a buffer readback, a configured canvas texture presented through queue
submission, an offscreen render pass read back with a texture copy, a paused canvas draw and
readback without a surface present, and a canvas frame after pause, resume and surface
replacement. Running the host tests needs a Mac with a Metal adapter;
the Android smoke test needs a Vulkan device or emulator.

### Draw-list replay

The draw-list format does not change. The web build keeps its TypeScript WebGPU and WebGL2 replay,
as [D-02](decisions/D-02-replay-language.md) records. Native hosts move the per-frame WebGPU replay
and resource ownership into Rust:

- `crates/null3d-replay` is a native-only crate with the op decoder and operand validator, pass
  state machine, bundle slices, skip flags, counters, bind-group texture epochs and engine-memory
  checks. It holds no Dawn or JavaScriptCore calls and calls a `ReplayBridge` trait for each GPU
  operation.
- A C++ `ReplaySession` beside the Dawn bridge implements that trait through a thin C ABI. It keeps
  the draw-list id tables of WebGPU objects and the open encoder or pass, and shares objects with the
  existing JavaScript wrappers through their C++ owners.
- Pipeline construction and custom and joined shaders stay in TypeScript behind synchronous
  callbacks. The environment, probe and texture generator bodies run in the C++ WebGPU bridge of
  the native host; the host registers their pipelines and first-use resources once. Sky-map
  commands that name a layer or a light capture, and custom or unknown generators, stay on the
  TypeScript callback path. The TypeScript adapter loads only when
  the native host advertises the replay hook, and a switch keeps the TypeScript backend for parity
  runs and rollback.
- Web replay code, browser workarounds and the web start and glTF-worker size budgets stay
  unchanged.

The first work item covers the Rust crate and its tests against recorded draw lists. Later items
add the C++ session and C ABI, the host hook and lazy TypeScript adapter, then timers, readbacks,
capture and counters. A measurement of replay CPU and frame time on a phone decides whether
pipeline construction needs to move as well.


## 8. Tests and devices

| Where | What it judges | What it cannot judge |
| --- | --- | --- |
| Emulator with the computer's GPU (`-gpu host`) | Each change: pictures against the web build, input, rotation, pause and resume | Phone speed and phone drivers |
| Emulator with SwiftShader | Small sketches in CI, where no GPU exists, from A1 | Creek at its full size, and speed of any kind |
| macOS in CI | From A1: the shared host and the core build and draw with no Android code | The Android layer |
| TestMu AI | Real phones: drivers, frame rate, start time and long runs | Figures that need a known heat state |

Real-device runs use TestMu AI, through Appium. `bench/native-h2/runner/` uploads an app, runs it and reads
the device log, and it reads one result format from every app.

| Device | Graphics chip | When |
| --- | --- | --- |
| Galaxy S24 with Android 14 | Xclipse 940 | Every milestone. With Android 16, TestMu AI gives one with an Adreno 750 |
| Pixel 9 | Mali | Every milestone |
| Galaxy S25 | Adreno | Every milestone from A2 |
| Galaxy S20 with Android 10 | Mali or Adreno, by region | A1 for the start only. It is too old for a release by the [age rule](decisions/D-482-native-release-devices.md#phones-that-are-too-old) |
| Oppo A96 with Android 11 | Adreno 610 | A5, as the oldest real phone. Android 10 is checked on the emulator only |
| Pixel 10 | PowerVR | A5, as a wider check |
| Galaxy Tab A9 Plus | Adreno 619, 4 GB of memory | A5, as the low end |

These phones judge each milestone. A release also needs the wider set in
[Phones for a release](#phones-for-a-release).

A cloud phone can be warm or shared. A speed figure counts only when the checks in
[Native H2 benchmarks](native-h2-bench.md#result-checks) pass, and a milestone needs the same result
from two sessions. The plan gives one phone at a time, and an app run and a browser run on a phone share it.
So run one at a time, and keep each short. The runner counts both kinds before it asks for a phone.

### Phones for a release

A game that a developer puts in an app store must work on the phones that people have. So a release
needs a pass on classes of phone that together hold over 90% of the supported Android devices in use
([D-482](decisions/D-482-native-release-devices.md)). A phone first sold more than 5 years before the
release is not supported. The app does not refuse it, but nobody tests it. The one exception is the
Huawei P50 Pro, because TestMu AI offers no younger Huawei phone. Xiaomi and
Huawei phones are in that set, as long as they run Android. Huawei's phones with HarmonyOS 5 or later run
no Android app, so they are out.

No list of models reaches 90%, because thousands of models share the market. The set counts classes.
A class is a GPU family with its driver age, an Android version, a memory size and a brand. Each
class has one phone or more, and cheap phones with little memory count as much as fast ones.

The work has this order:

1. The table of classes names the share, its source and the phones. It is in the decision record, and
   `bench/native-h2/phones/classes.json` holds the same table for the tools.
2. One runner takes a phone through the pass list, and one tool writes the table over all phones.
3. The round runs on TestMu AI when the Android features are complete. TestMu AI gives 19 of its 21 phones
   now. Their brands hold 71.97% of Android devices, so it does not reach the goal alone.
4. Google's device labs come after it, for Infinix, Tecno and more cheap phones. The table marks those
   phones as later, and names them as not run. With them the brands hold 80.90%, which is under the goal.

TestMu AI does not give the HONOR and the realme phone of the list now. With both, the brands would hold
91.01%.

The 90% counts only phones that we support. Two figures decide a release: the brands' share of all
Android devices, and the versions' share of the devices with Android 10 or later. Each must be over 90%
with phones that passed. The versions of the set hold 93.9% of those devices, and 82.7% without the Oppo
A96 with Android 11. Both figures still count old phones, because no public source counts only supported
ones.

A share of brands is not a count of phones that were proved to work, and it also holds the old phones of
a brand. The decision record gives the conditions of the figures.

#### One device service

All runs use TestMu AI, as the owner decided. Its plan gives one phone at a time, for the app and for web
pages together. So a round for a release takes about 16 hours on one phone, or two nights
([the parts](decisions/D-482-native-release-devices.md#cost-of-one-round)).

Of 40 app sessions in a row, 39 gave the right model and a whole log within the time that the runner
waits. One log came later. The Pixel 9's three pictures of the pass list were equal to the byte on
TestMu AI and on BrowserStack.

The two services give the same speed. In the last minute of two long runs on a Pixel 9, the mean frame time
was 22.5 ms on TestMu AI and 22.6 ms on BrowserStack. The two runs on TestMu AI were 7.5% apart, so one
run there does not show a change of a few percent.

An app for iOS starts on an iPhone 17 of TestMu AI with no signing team, because the service signs the
upload. The phone's log does not hold the lines of the app, so the runner reads the result from the screen.

#### The pass list

Every phone must pass each line. The numbers were set before the first run, and a result never moves
one. `bench/native-h2/phones/rules.mjs` holds them. Every line is read from the device log, because some
services give only Appium and that log. Only pictures come off the phone as files.

| Line | The phone passes when |
| --- | --- |
| Starts | The small CI sketch draws its first picture within 10 seconds. No crash shows in the log, and the phone names the Android version of the run |
| Right picture | The picture of that sketch passes [the limits for a phone with no reference](#a-phone-with-no-reference) against the Pixel 9's, on the GPU path of its class. Black, red and blue swapped, and a shift of one pixel are each refused, and one wrong GPU call gives an error. A person or a separate agent then looks at it |
| Right game picture | Creek holds its frame at 1 second, again at 1 second and at 3 seconds, each in a new start. The first picture passes against this phone's own Chrome, by [the limits for one GPU](#when-a-picture-counts). The first two pictures are equal to the byte. In the third, at least 1% of the pixels have another color, so the game does not stand still. Where Chrome's picture at 3 seconds exists, the third must pass against it too. The row says when it does not exist |
| Touch | In Creek, a drag, a pinch, a split of two fingers and a drag on the panel each do their work. One more drag comes through the phone's own input system |
| Rotation | Creek turns to landscape and to portrait, keeps its view and its settings, and a drag works in both |
| Pause and resume | Creek leaves the screen on Home and comes back still drawing. A finger held down does not stay down, and a lost focus does no harm |
| Sound | [The sound scene](#when-sound-counts) plays for 60 seconds, with no underrun after the first second and no silent second |
| Long run | Creek runs for 600 seconds on the whole screen, at the preset that the engine picks, and its camera follows the route. The app does not crash, freeze or leave the screen, the GPU device is never lost, no update fails, and the sketch logs no error |
| Memory | Over the middle 480 seconds of that run, memory grows by 32 MiB at most: the median of the last quarter less that of the first. At no time is it over Google Play's limit |
| Frame rate | In the first minute and in the last minute of that run, the mean is at least 90% of the target. The target is the class's 30 or 60 frames a second, also on a slower display. At most a quarter of the frames take longer than 50 ms. Two sessions must pass, because a cloud phone can be warm |

Chrome on some phones cannot draw Creek on the app's GPU path. It has no WebGPU on Android 10 and 11 and
on phones with Xclipse, and only the compatibility mode on an Adreno 610. There the Pixel 9's picture
is the reference, under limits that were fixed before any run (`limits-release-creek.json`), and the
row says so. The runner does not assume this on Android 12 or later: the phone's Chrome must be asked,
and its answer is kept. Where the service offers no Chrome on a phone, the phone's Chrome cannot be
asked: the Pixel 9's picture is the reference under `limits-release-creek.json`, and the row says so.

Two checks hold for every game picture and for the two pictures of the screen in each long run. One color
may cover at most half of the picture, so a black game area fails, also under a panel. And a pixel must
differ from its neighbor by at most half as much as from a far pixel, so noise of single pixels fails. Coarser noise and
wrong colors pass this check, and the look finds them. In Creek the
figures are 7% and 0.06, and in pure noise the second one is 1.

Only the pictures at Low and 960 x 540 are compared with a reference. The pictures of the long run show
the preset that the engine picks for the player, in a scene that moves, so no reference exists. **A
person or a separate agent must look at them, by name, and the row does not pass before that.**

The limits in `limits-release-creek.json` come from the Pixel 9's picture against two others of the same
frame: the emulator's (`addon-creek-emulator.png`) and the Galaxy S25's (`galaxys25-native-creek.png`).
`limits.mjs` made them before any run.

The whole log of each run counts, also what comes after the last check. A crash, a line that the app
does not respond, a kill by the system, an error of the sketch or a lost GPU fails every line of that
run. A log without the end of the run is not judged: the service cut it short, and a crash could be in
the missing part.

Memory means the anonymous memory of the process and its swapped memory, added together. Google Play
sets [a limit on it for games](https://developer.android.com/games/optimize/vitals) from 15 February
2027, on Android 13 and later. Play judges a high percentile over a day, and here one run must stay below the
limit all the time, on every version:
<!-- outside date -->

| Total memory of the phone | Limit |
| --- | ---: |
| 3,200 to 4,800 MiB | 2.25 GiB |
| 4,800 to 6,800 MiB | 2.75 GiB |
| 6,800 to 9,216 MiB | 3.50 GiB |
| 9,216 to 14,336 MiB | 4.00 GiB |
| 14,336 to 18,432 MiB | 5.00 GiB |

Play sets no limit below 3,200 MiB, and there the app must only live to the end. The 90% is the engine's own
rule for a preset that [holds its target](../docs/concepts/quality-preset-tables.md). The rule on slow
frames is Play's for a [slow session](https://developer.android.com/topic/performance/vitals/slow-session).
Creek is a heavy scene, so a phone that fails this line may still run a lighter game well.

The long run must come before every release, because no shorter run shows the whole of Creek. Its
camera route takes 97 seconds, and the view under the water comes only after the first minute. The
picture runs and the speed runs hold the camera at the start, so a fault further along stays hidden from
them. One did: an effect that only that view draws stopped the sketch
([the test on a Pixel 9](../bench/native-h2/notes/h2-creek-frame.md)).

The list has two gaps. GPU memory is in no figure, because an app cannot read it on every phone. And no
microphone hears the sound, so a person listens on one phone.

#### The runner

`bench/native-h2/phones/phone.mjs` takes one phone through the list:

```sh
bun bench/native-h2/phones/phone.mjs --phone huawei-p50-pro --apps <folder>/apps.json --dry-run
bun bench/native-h2/phones/phone.mjs --phone huawei-p50-pro --apps <folder>/apps.json --runs picture,play
bun bench/native-h2/phones/table.mjs look --phone huawei-p50-pro
bun bench/native-h2/phones/table.mjs look --phone huawei-p50-pro --by "an agent" --verdict same \
  --saw picture,scene,scene-later,long-screen-1,long-screen-2,long-again-screen-1,long-again-screen-2 \
  --text "<what they show>"
bun bench/native-h2/phones/table.mjs
```

It needs three live apps from one clean commit, each with its build record beside it: Creek, the CI
sketch and the sound scene. `apps.json` names them as `creek`, `picture` and `sound`. The runner makes
six runs, and each has a session of its own:

| Run | What it proves |
| --- | --- |
| `picture` | The start and the small picture |
| `scene` | The game picture |
| `play` | Touch, rotation, and pause and resume |
| `sound` | The sound |
| `long`, `long-again` | The long run, the memory and the frame rate, twice. Each also takes two pictures of the screen, which must differ |

The runner judges a run from the whole device log, which TestMu gives after the session ends. The live
log only tells it when to act, because TestMu keeps the 10,000 newest lines between two readings, and a
phone with a broken part can write 5,000 lines a second. TestMu ignores a log filter in the session
options. So a saved picture also ends a wait, and a phone that floods its log is read again at once. When
a line on which the runner acts is lost all the same, the try does not count against the app.

The picture from the phone's own Chrome comes first, from the same commit:

```sh
node bench/native-h2/creek-frame/web/pixel9-reference.mjs --demo creek --base <address> \
  --device "Samsung Galaxy S25" --os-version 15 --tunnel "$TUNNEL_NAME" \
  --out bench/native-h2/phones/results/galaxy-s25/chrome-creek.png
```

The phone reaches the page through TestMu's own tunnel program, on a Mac:

1. Download the program from TestMu's address over HTTPS, and keep it as `LT` in a folder of its own.
   Nothing is installed, and nothing starts at login. Write down its version, and check its signature with
   `codesign -dv`. Put its SHA-256 beside it with `shasum -a 256 LT > LT.sha256`.
2. Put the account into `~/.testmu-user` and `~/.testmu`, which only their owner may read.
3. Start the page server first, on this computer alone (`127.0.0.1`).
4. Run the pair through `bench/native-h2/runner/testmu-tunnel.sh <folder> <page port> <command>`. It
   compares the hash, opens the tunnel, runs the command with the tunnel's name in `TUNNEL_NAME`, and
   closes the tunnel, also when the run breaks off.
5. Give the script above the address `https://localhost.lambdatest.com:<port>`, a name that leads to the
   phone's own side of the tunnel, and the tunnel's name with `--tunnel`.

The script gives the program the user, the key and the settings through a pipe that only its owner may read. A
key in the command would show in `ps` and in logs. Two locks hold the program:

- The sandbox of macOS (`sandbox-exec`) lets it reach three ports of this computer and nothing else: the page
  server, the program's own small server, and our proxy. It may listen on its own port alone. Without that
  port the program closes the tunnel after some minutes. It cannot read the home folder, the temporary
  folders or other disks, and it writes into one folder of its own.
- The proxy (`testmu-gate.mjs`) is its only way to the internet. It answers CONNECT to port 443 alone, and
  only for names under `lambdatest.com`. It looks up each name itself, refuses the name when one of its
  addresses is private, local or a link address, and connects to the address that it has checked. It logs
  each request.

The sandbox alone is not enough, because its rules cannot tell the home router from the internet. The program
uses the proxy through its own settings (`--proxy-host`). A harmless program in the same two locks reached
the page server and an address of TestMu. Refused were other public sites, the home router, this computer's
network address, a public name that leads to a private address, another local port, a file of the home folder,
a file in `/tmp` and a second listening port. The tunnel then stood open for five minutes without a phone, and
for 75 seconds with a Pixel 7, which loaded a page through it. In both runs every connection of the program to
the internet went through the proxy, to three names of TestMu.

A guard in the script looks once a second with `lsof`. It ends the program when it listens on more than
`127.0.0.1`, or when it is connected to the local network. It can miss a connection that is shorter than a
second, so it stands behind the two locks and does not replace them.

These risks stay:

- Other programs on this computer can reach the program's port and the proxy while the tunnel is open.
- The sandbox cannot tell `127.0.0.1` from the computer's other addresses on the program's own port. Only the
  guard would see that the program listens there.
- TestMu's phones reach the page server through the tunnel, and TestMu can read what it serves.
- A phone that asks for another host may reach this side. The Pixel 7 opened a private address, and the
  answer was a time-out. Neither the proxy nor the page server saw the request, so it ended on TestMu's side.
  One address on one phone was tried. The two locks stand before such a request on this side.

Chrome there warns about the development certificate, and the script goes on to the page. The tunnel can
lose one of the page's hundreds of files, so the script opens the page up to three times. Its Creek
picture from a Pixel 9 there agrees with the one from BrowserStack's Pixel 9. Eight of the 518,400
pixels differ by more than 16 of 255 levels. On a Vivo Y22 the page opened, but the scene did not
load: after 420 seconds its bar for the textures still stood at 0%. So a slow phone still needs a full run
through the tunnel.

The account is in `~/.testmu-user` and `~/.testmu`, which only their owner may read. TestMu's list leaves
out busy phones and some phones that open all the same, so the runner asks for a phone even when the
list lacks it. `testmu.test.ts` runs this service against a fake one.
TestMu cuts a request that waits about a minute for a phone. The runner then asks again, five times at
most, and it never asks again after a refusal. The runner takes the first data center whose list names the
phone. `--region ap`, `eu` or `us` names another one.

The service may give the log of a session before it is whole. The runner asks again, for up to three minutes,
until the log holds the end of the run. A session that does not close after three tries stays in the row and
on the screen as a warning, because the plan allows one session at a time.

The web firewall in front of TestMu refuses the upload of most of our apps, the Creek app among them. It
answers before TestMu does, and the size is not the cause, because TestMu takes files of up to 1 GB. So
TestMu fetches each new app itself from a link, which its upload service offers for this:

1. The script searches the app for private data of this computer before it opens the link, and stops when it
   finds any ("Private data in an app"). Search the app yourself for other mail addresses, keys, and the folders and
   names of other computers. Unpack it first and look into each file, also the `.wasm` and `.so` files: an
   add-on's `.wasm` once held a path of the computer that built it. Read the names in the signing certificate
   too. These hits are known and harmless: the authors in the notices of other projects, a user name inside a
   longer word of JavaScriptCore such as `CallFrameShuffler`, and Dawn's names of Vulkan's checks that hold
   `sk-`. Every other hit stops the upload.
2. Run `node bench/native-h2/runner/testmu-link.mjs <app> <name> <custom id> <log file>`. It serves this one
   file from a server on this computer alone, at a long random address through a quick tunnel of Cloudflare
   (`cloudflared`). Every other address gives nothing. Cloudflare can read the file on its way, so send only
   an app that may become public.
3. The script waits until the new name is known and gives TestMu the link. It closes the tunnel and the
   server as soon as TestMu answers with its own address for the app, after ten minutes at the latest.
4. It then opens the link again to see that it is dead. Its log holds the times and who fetched the file.

Never change the app, its file name or the request only to get past the firewall.

These rules keep a row honest:

- The phone must be the one that the row names. The runner checks the model, the Android version and the
  GPU, and that every run of a row had the same model.
- Every try counts. A new result replaces the old one, which the row keeps under `earlier`. A failed try
  of the same commit still fails the row. A fault of the service does not count. Nor does a try that
  `table.mjs set-aside` sets aside with a name and a reason.
- An excused try shows in the table, with its reason and with what the try itself said. After two excused
  tries of one run, the row cannot pass with that commit. A try that found no
  free phone, or whose app file the service refused, is in the list too, but it does not count to the
  two. Every other start that failed counts.
- A log that the service cut short gives "not judged", and never a pass.
- Each run keeps one hash over the files with the rules, the references and the limits. The table refuses a
  pass that another version of them gave. So take the whole round from one commit, and change no rule before
  its last phone.
- A look belongs to the pictures that it saw, and it names each one. When a picture changes, the look is
  open again. The first command above lists the pictures with the Pixel 9's beside them. Chrome and the
  app share the phone's driver, so only this look finds a fault that both show.
- A stand-in takes the place of a phone that the service did not have free in three tries, each an hour
  or more after the one before. It counts for nothing before that.
- Every phone of the round stays in the count, also one that never opened. An app that the service
  refuses leaves its phone open. An app that does not install or start fails it.
- A command stops after a run that finds no free phone, so one command is one such try.
- A row passes only when all its lines pass, its apps come from one commit, and someone looked.

The last command writes the table over all phones. It lists each class with its phones. A brand counts
only when all its phones in the round pass, and the table gives no share before every phone passes. A
phone that is marked as later is named as not run. A phone that the service does not give now is named
too, and its brand counts for nothing. `phone-service.mjs` in the runner's `lib/`
holds what the service does: the sign-in, the upload, and how a session opens and closes. `phones.test.ts` gives each line a broken
run, which it must refuse.

iOS follows when Android is complete, with the same rule and the same pass list. The runner
already opens iPhones and iPads. Android and iOS are the only platforms in this work.

### Phones that are too weak for a game

The app shows "This device is not powerful enough for this game." when a game names itself too heavy
for the device. The game calls `Null3dSceneView.showTooHeavy()` when its lightest form still fails
the engine's measurement. The owner ruled that Creek need not run on phones with an Adreno 610, 619
or 642L GPU ([D-482](decisions/D-482-native-release-devices.md)). null3D supports those phones with
lighter scenes.

On 21 December the live app ran the small CI sketch on six of those phones on the WebGPU path, one
start each. The app was built from `ce6b5ce05` (`light2.apk`, SHA-256 `b045359e9f91...`). The app
drew a picture on all six, and the start passed on five. An earlier run on 20 December used the
build of `d9e44d9e5`.

The Huawei Nova 11 SE failed the start line again. Its first picture took 10,356 ms against the
10,000 ms limit; the earlier build of `d9e44d9e5` took 10,546 ms. Its picture passed. The limit
stays, and the gap is recorded for the owner.

| Phone | Android | GPU | Where | First picture | Picture | Start line |
| --- | --- | --- | --- | ---: | --- | --- |
| Oppo A96 | 11 | Adreno 610 | TestMu AI | 8,757 ms | passed, 0.003% of pixels, mean 0.288 | passed |
| Vivo T1 5G | 12 | Adreno 619 | TestMu AI | 6,651 ms | passed, 0.002%, mean 0.036 | passed |
| HONOR X9a 5G | 13 | Adreno 619 | TestMu AI | 7,185 ms | passed, 0.002%, mean 0.036 | passed |
| OnePlus Nord CE 3 | 14 | Adreno 642L | TestMu AI | 4,116 ms | passed, 0.002%, mean 0.036 | passed |
| Galaxy Tab A9+ | 14 | Adreno 619 | BrowserStack | 8,691 ms | passed, 0.002%, mean 0.036 | passed |
| Huawei Nova 11 SE | 12 | Adreno 610 | BrowserStack | 10,356 ms | passed, 0.003%, mean 0.288 | failed |

The table holds one run for each phone on build `light2.apk` `b045359e9f91` at commit `ce6b5ce05`.
Its SHA-256 is `b045359e9f91505a3a7e6bdbafc7e1f3c6ef88a85d53560dfe9957c3e01a473f`. The picture
limits are those of [a phone with no reference](#a-phone-with-no-reference), against the Pixel 9's
picture. One start for each phone gives no repeat, and these rows say nothing about a game.

Creek at Low ran on the same GPU families in the live app on 20 December. Almost every figure rests
on one start. The table here holds 16:9 pictures from the app `creek-r11.apk`, SHA-256
`4b469fa95df5650ef74668f9c5f51178c670a30b929cb7d5200016da22f3822a`:

| Phone | Drawn pixels | Expected | Seen | GPU time of a picture |
| --- | --- | --- | --- | --- |
| Oppo A96 (610) | 320 x 180 | kept | kept, 167 s | 2,183 ms, 2,013 to 2,272 of 3 readings |
| Oppo A96 (610) | 384 x 216 | no statement | lost 6 times in 340 s | none |
| Vivo T1 5G (619) | 528 x 297 | kept, about 1,885 ms | lost 2 times in 144 s, first after 30 pictures | none |
| Vivo T1 5G (619) | 595 x 335 | lost, about 2,285 ms | lost 8 times in 334 s | none |
| HONOR X9a 5G (619) | 528 x 297 | kept, about 1,885 ms | lost 5 times in 333 s | none |
| HONOR X9a 5G (619) | 595 x 335 | lost, about 2,285 ms | lost 8 times in 339 s | none |
| OnePlus Nord CE 3 (642L) | 768 x 432 | kept, about 1,430 ms | kept, 145 s | 1,334 ms, 1,288 to 1,374 of 4 readings |

The largest size that held at Low was 320 x 180 on the Oppo A96. On the Vivo T1 5G and the HONOR
X9a 5G it was 480 x 270. On the OnePlus Nord CE 3 it was 768 x 432. One start ran for each size.

Creek whole and in pieces ran from 20:10 to 20:57 on 20 December. The owner ended the series at
20:51. So the Vivo T1 5G has no whole run here, and no row has the repeats that a verdict needs.

These runs drew the phone's own upright screen with the app `creek-drawn.apk`, SHA-256
`fa7b45d9b2e1952299fa0ebfd42eaf8740e5c1f3ced3873bb3b612cc4c06b1a6`. Their pixel counts must
not stand beside the 16:9 table above. A start can lose the GPU several times, because the app
starts again after a loss.

| Phone | Drawn pixels | Form | Starts | Seconds | GPU lost | Longest piece |
| --- | --- | --- | --- | --- | --- | --- |
| Galaxy Tab A9+ (619) | 420 x 635 | whole | 1 | 420 | 0 | |
| Galaxy Tab A9+ (619) | 420 x 635 | 8 strips | 2 | 420 and about 160 | 0 | 1,229 and 1,266 ms |
| Galaxy Tab A9+ (619) | 744 x 1123 | whole | 2 | 180 each | 4 and 4 | |
| Galaxy Tab A9+ (619) | 744 x 1123 | each pass alone | 1 | 80 | 2, then the app ended | 2,030 ms |
| Galaxy Tab A9+ (619) | 744 x 1123 | 8 strips | 1 | 80 | 2, then the app ended | one of 3,292 ms lived |
| Galaxy Tab A9+ (619) | 1200 x 1812 | 8 strips | 1 | 75 | 2, then the app ended | 2,024 ms |
| Oppo A96 (610) | 216 x 433 | whole | 2 | 190 each | 0 | |
| Oppo A96 (610) | 216 x 433 | 8 strips | 1 | 190 | 0 | no plants on screen yet |
| Oppo A96 (610) | 243 x 487 | whole | 1 | 300 | 0 | |
| Oppo A96 (610) | 270 x 541 | whole | 2 | 300 and 420 | 5 and 1 | |
| Oppo A96 (610) | 540 x 1081 | 8 strips | 1 | 180 | 4 | |

Strips keep each piece short, but 8 strips do not save a picture of 744 x 1123 on an Adreno 619.
One strip holds most of the plants there. No size ran both ways with a different result.

[Tested devices](../docs/concepts/tested-devices.md) lists the phones and tablets that passed the
app's small check, under the native app, including the wide-round runs and the Galaxy S20 run. Its app
rows hold only that check of the engine. They do not say that a game such as Creek runs on those
phones.

### What CI draws

CI has no GPU, so its emulator draws with SwiftShader, on the processor. One trial frame of Creek at
Low and 960 x 540 waited about 174 seconds for SwiftShader on a development computer. That figure is
one run, and it is far too slow for a job on every pull request. The work is therefore split:

- **On each pull request**, the job draws a small sketch of its own at 320 x 180. The sketch has one
  compressed glTF model with KTX2 textures, a light with a shadow and one effect. So it passes
  through the loader, both A1 decoders, the helper thread and several render passes. The whole job
  may take 10 minutes, and the drawing one of them. When it takes longer, make the sketch smaller.
- **Before a change to the host or the core merges**, its author draws full Creek on the emulator
  with `-gpu host`, and gives the result in the pull request.
- **At each milestone**, full Creek draws on the phones of the table above.

Each shared sketch joins the CI job only when SwiftShader draws it within one minute. The others keep
the second and third kind of run.

### When a picture counts

State the test before the run: one commit, one address, the preset, the hold time, the picture size,
the draw path and the limits, with the governor off. The reference is a picture from a browser that
runs no recorder. Two GPUs round fine detail in different ways, so a native picture is compared only
with a reference from the same GPU:

| Native picture | Reference |
| --- | --- |
| Emulator with `-gpu host` | Chrome on the same computer |
| Emulator with SwiftShader | Chrome with SwiftShader, at the same preset |
| Pixel 9, Galaxy S25, Pixel 10, Galaxy Tab A9 Plus | Chrome on the same phone model, on WebGPU |
| Galaxy S24, Galaxy S20 with Android 10 | None from a browser, so the rule below applies |

The limits are those of the repository's image tests on one machine: at most 0.1% of pixels differ,
at a color threshold of 0.1, and the mean difference is at most one level of 255. Creek shows why
other GPUs need their own references. Linux Firefox on a software GPU differs from a Mac in 0.566% of
its pixels, past even the 0.5% limit for other devices.

### A phone with no reference

Chrome offers [no WebGPU adapter](tested-devices.md) on the Galaxy S24, and it has only
[WebGL2 on Android 10](devices.md#what-each-gpu-path-needs). A picture from WebGL2 is another GPU
path, so it is no reference. These phones are judged by how far two other GPUs already differ:

1. Draw the same frame on the emulator with `-gpu host` and on the Pixel 9. Each must first pass
   against its own reference.
2. Cut both pictures into tiles of 32 x 32 pixels. In each tile, measure the share of pixels that
   differ and the mean difference. Measure both for the whole picture as well.
3. Each tile's limits are 1.5 times that tile's own figures, because a third GPU can lie further from
   the Pixel 9 than the emulator does. The whole picture's limits follow the same rule. A tile's
   limit is never below 1% of pixels and one level, and the picture's never below the one-machine
   limits. Keep the limits in a file before the phone runs.
4. Check that the limits still refuse every wrong picture in the list below. If one passes, choose a
   frame where the two GPUs agree better.
5. Compare the phone's picture with the Pixel 9's under those limits. Someone who did not build the
   change then looks at both pictures. The owner allows a separate reviewer agent to do it. The record
   says whether a person or an agent looked.

A picture that passes all five becomes the phone's reference for that frame. Every new demo and every
intended change of the picture starts again from step 1.

Each tile needs its own limits because foliage and water differ most between GPUs. One limit for all
tiles comes from the noisiest one, and then a calm tile can lose an object. A test on three Creek
pictures from two renderers shows it. They were 320 pixels wide, and square patches were erased where
the change was clear:

| Erased patch | One limit for all tiles passes | A limit for each tile passes |
| --- | ---: | ---: |
| 8 x 8 | 88 of 89 | 23 of 89 |
| 16 x 16 | 49 of 111 | 4 of 111 |
| 24 x 24 | 14 of 130 | 0 of 130 |

The rule still misses some faults. About one in four missing objects of 8 x 8 pixels passes, and most
smaller ones do. So does a larger object in a tile where the two GPUs already differ much, and a
brightness error of one level. The look in step 5 is the only check for these. The test used no
phone, so repeat it on the first Pixel 9 picture.

The Galaxy S24 refuses two frames by this rule, Creek and vegetation-wind. On Creek's leaves it
differs from the emulator, the Pixel 9 and the Galaxy S25, which agree with each other far better. The
cause on Creek is a fault of the phone's driver. Its linear mip filter blends two levels over only a
twelfth of the way between them. Every texture format that was tested has the fault, and no sampler
setting turns it off. Chrome on the same phone shows it too. [Driver bug reports](driver-bugs.md#xclipse-940-a-linear-mip-filter-blends-two-levels-over-a-twelfth-of-the-way-between-them)
describes it. [The probe's note](../bench/native-h2/notes/h2-mip-blend-probe.md) holds the tests, the
pictures and the test of what a correction costs.

With the blend made in the shader, Creek still failed 19 tiles in the mist and at a waterfall. That was a
second fault, in the demo's cloud shader, and `c6fc3dc09` repairs it. In the live app on the Galaxy S24 all
19 tiles are now within their limits
([the note](../bench/native-h2/notes/h2-creek-frame.md)). No run has had both repairs yet. On
vegetation-wind the share of the mip blend is not clear. The order of the work keeps a new frame from
hiding a fault:

1. Repair the leaves. The owner's choice is that the engine makes the blend in its shaders.
2. Judge the two old frames again with both repairs, under their old limits.
3. Record a new reference frame only for a frame that is still refused. Choose it before any run on the
   Galaxy S24, and keep leaves in it.

### Prove that the check can fail

A comparison counts only when it can fail. With each result, show that the same script refuses:

- a solid black picture, and black compared with black;
- the frame without its smallest visible draw;
- red and blue swapped, and a shift of one pixel;
- the frame one step later.

To find that draw, replay the frame without each draw in turn, and take the smallest change that a
person can see. Name the draw in the result, with the number of pixels that it changes. The check is
proved for a fault of that size, and not for a smaller one. A GPU can draw the same calls in several
slightly different ways, so take each picture from several replays, one after another, and count it
only when most of them are byte-identical. `web/missing-draw.mjs` of the Creek frame holds the rule.

Add one invalid GPU call as well: the count of validation errors must then be above zero. The spikes
show the need. Their picture check passed on three devices, and the picture was solid black.

### When a frame rate counts

The governor, a lower preset or a smaller picture can each raise a frame rate. Pin all of them, the
draw path (`?direct=off`) and the camera's time, and record them beside each figure. Choose a preset
that draws below the display's rate, because the display's rate hides every difference above it.

Frame time here is the measured time divided by the frames drawn. The median interval will not do,
because it moves in whole steps of the display's refresh. Compare the builds this way:

1. Run the web and native builds in turns on the same phone model, for seven pairs of 60 seconds.
   Swap the order in each pair, so that the warmer phone does not always meet the same build.
2. Divide the native frame time by the web's in each pair, and take the median of the seven.
3. The native build passes when that median is 1.05 or less.

The margin comes from two runs of one web build on the Galaxy S25 at Low. Their frame rates differ by
4.7%, over 5 seconds each ([runs](../bench/native-h2/fps/gpu/README.md)). When the ratios of the
pairs have a standard deviation of 5%, two equal builds pass about 98 times in 100. A build that is
10% slower then fails about 98 times in 100. A smaller slowdown can pass, so report the median as
well as the verdict.

Two runs are little evidence for that 5%. So each phone first runs seven pairs of the web build
against itself. At a standard deviation of 10%, both rates fall to 86 in 100, and it takes about 21
pairs to bring them back to 97. So a phone whose own figure is above 5% needs more pairs or longer
runs, and the margin stays.

The Galaxy S24 has only WebGL2 in Chrome, so its web figure is another GPU path. Report it,
and do not use it to pass A2.

#### Emulator development runs

An emulator run shows how close the native and web frame loops stay during a change. It is not a
phone pass. Use an emulator with `-gpu host` and Chrome on the same computer. Pin the same preset,
draw path, camera time, CSS canvas size and pixel ratio.

Lock the emulator rotation and density to match the web viewport. For 960 x 540 at pixel ratio 1,
use `wm user-rotation lock 0` and `wm density 160`. Start the dev server on port 5194, then run:

    bun tools/native/creek-frame-time.ts --serial <device> --pairs 7 --seconds 60 --preset low --out <file>

The script installs the live APK unless `--no-install` is given. It runs the native and Chrome
steady probes in alternating order. The `--preset` flag chooses `low`, `medium`, `high` or
`ultra` for both the native steady probe and the default Chrome query; `--web-query` replaces the
Chrome query. Each pair records the commit, APK hash, device, probe fields, memory deltas and
replay profile.

The run fails when the two canvases have different pixel or CSS sizes or their size fields are
missing. The report gives the median
and mean native-to-web frame-time ratios and their standard deviation. It applies the 1.05 median
rule as a development check only.

A clean run from commit `90ab9e7be` over two 10 s pairs at 960 x 540 recorded a median
native-to-web ratio of 1.0067. An error in the engine's clock can have made it too high: until commit
`9e403fbe5`, `engine.measure()` gave Chrome too few seconds for its frames. The record
does not show by how much. The record holds the APK hash, device facts, probe fields and
memory deltas in `bench/native-h2/creek-frame/results/emulator-paired-frame-time.json`. This is a
development check, not a phone pass.

The emulator display rate can cap both runs near 60 Hz. A ratio near 1 at the cap proves parity
only. Use the CPU, replay, slow-frame and memory figures to judge headroom. Choose a workload below
the display rate when one is available.

The section 8 phone verdict still needs seven 60 s pairs of native and Chrome on the same Pixel 9
and Galaxy S25. Each phone first needs a web-against-web run.

Two cloud BrowserStack Automate phones ran that web-against-web baseline from a frozen export of
commit `da3dd650f`. The tool is `bench/native-h2/creek-frame/web/phone-steady.mjs`. Each phone ran
seven 60 s pairs of the same Creek page at Low, 960 x 540, pixel ratio 1 and indirect draws. The
page used the whole adapter and a fresh load for every run.

The Google Pixel 9 gave a median ratio of 1.016, with ratios from 0.754 to 1.234. Its sample
standard deviation was 0.159, or 15.4% of the mean.

The Samsung Galaxy S25 gave a median of 1.001, with ratios from 0.806 to 1.254. Its sample
standard deviation was 0.154, or 15.4% of the mean. Both phones exceed the 5% target, so the phone
pass needs more pairs or longer runs.

These figures hold the clock error that commit `9e403fbe5` ended. It made each frame time too short, by
0.59 to 0.70% on the Pixel 9 and by 0.13 to 0.68% on the Galaxy S25. Both sides of a pair are Chrome,
so it moves a ratio by at most 0.005, up or down.

The records are `bench/native-h2/creek-frame/results/frame-time-web-web-pixel9.json` and
`bench/native-h2/creek-frame/results/frame-time-web-web-galaxys25.json`. The clean run had no
failed attempts, and the export server log had no reload, import or page error events during the
runs.

### When sound counts

Sound has no picture, so it has three checks of its own:

- **The Rust code.** A test sends one scripted scene through the WebAssembly module and the native
  one. Every gain, place, pitch and cutoff must be equal bit for bit, because both builds run the
  same arithmetic. `bun run test:native-sound` does this, and `bun run test:native` runs it too.
- **The mixed sound.** Chrome renders a scene to a file through an offline audio context, with the
  add-on's own page code and worklet, and the native mixer renders it with no device. In each block
  of 20 ms, the level of each channel must agree within 1 dB wherever either sound is above -60 dB.
  One decibel is about the smallest change that a listener hears. The scene drives the limiter, and
  it leaves a replaced shot and a loop that ends alone, so no louder voice hides a fault there. Each
  voice missing in turn, swapped channels and a sound 100 ms late must each fail, and so must the
  other way of panning. `bun run test:native-sound` checks both ways. With plain panning, no block of
  1,068 is over 0.02 dB from Chrome 156. With the ear filters, no block of 1,083 is over 0.56 dB, and
  the mean is 0.015 dB. The largest differences come where a sound moves, which the app smooths
  ([D-521](decisions/D-521-smooth-ear-filters-for-a-moving-sound.md)), and where one shot replaces
  another, for a reason that is not known. `tests/native/sound-reference.json` keeps Chrome's levels.
  The same command holds the panner to Chrome's from 299 places, with one channel and with two.
  They go around the listener, straight above and below, a hair beside both, and through the top.
  Chrome plays a sound almost straight above or below in the middle, so a rounding error in its
  place must not send it to one ear. On a Mac, the native panner must give Chrome's values bit for
  bit.
  The ear filters are held to Chrome's from 70 directions: each of 7 octaves in each ear must
  agree within 0.5 dB, and the worst differs by 0.02 dB. Swapped ears and filters of a neighbouring
  direction must fail.
  A sound that moves with the ear filters is smoothed, unlike Chrome. The wait of each ear moves
  from the previous block's to this block's across the 128 samples. Both of an ear's filters run
  while a sound moves or fades; once its heading has not changed for four blocks the idle filter
  rests, and it is rebuilt from the last four or five blocks of its input when the sound moves
  again ([D-521](decisions/D-521-smooth-ear-filters-for-a-moving-sound.md)). Chrome steps the wait
  once per block and runs only the sounding filter, which gives a moving sound a crackle at the
  block rate that the owner heard in the first listen. In the circling engine scene the noise between
  the tones in 900-2000 Hz is -67.9 dB of the total against -65.4 dB for plain panning and -49.5 dB
  for Chrome's way, and the 375 Hz line of the high-band envelope is 0.029 against 0.190. The
  mixer costs 0.1 to 0.6 ms more processor time per rendered audio second.
  The scripted scene and the mixed scene also run on the library that a phone gets.
  `tests/native/sound-android.ts` records every call of both on the computer, and a program on the
  device replays them. Both replays passed on an Android 16 emulator: 6,000 blocks are equal bit
  for bit, plain panning is within 0.018 dB in 1,068 blocks and the ear filters within 0.484 dB in
  1,083 blocks (at 3cfaa516, before the moving-sound smoothing of
  [D-521](decisions/D-521-smooth-ear-filters-for-a-moving-sound.md)), the 13 MP3 files decode as
  in Chrome, and the output opened and closed 20 times.
  The log is `bench/native-h2/sound/results/sound-android-emulator-3cfaa516.log`. The panner's
  299 places and the ear filters' 70 directions run on the computer alone.
- **The phone.** The app plays the scene for 60 seconds. The audio callback must take samples that
  are not silent, with no underrun after the first second. A person listens to it on one phone.
  `SoundActivity` of the live app plays the mixed sound's scene again and again, over rain from an MP3
  file that the phone decodes, and logs once a second what the callback took. The test sketch gives
  the sound the ear filters, whatever preset the phone draws at. The ear filters must be in use
  after the first 5 seconds.
  `tests/native/sound-phone.ts` runs it on a connected device or a cloud phone. It passes when the
  output runs in all 60 readings and takes 60 seconds of samples within 1%. At most a tenth of a
  second's samples may be under -60 dB, and no underrun may come after the first reading. The sound
  add-on may log no warning, or the rain could hide a file that did not load. `--silent` plays only
  the non-positional rain loop at level zero, which the check must refuse for silence alone. One
  added underrun, a missing second, a stopped output, a silent second, an equal-power reading after
  the first 5 seconds and a file that did not load must each fail too.

The app of commit 3354959d5 passes on a Pixel 9 with Android 17 and on a Galaxy S20 with Android 10.
Each played 60 seconds with no underrun, and at most 1.7% of a second was silent. The silent run on the
Pixel 9 is refused for silence alone. The records are in `bench/native-h2/sound/results/`.

The app of commit 3cfaa516 passes the same check on a Pixel 9 with Android 17. Its normal run held 60
readings with no underrun and at most 1.7% of a second silent. Its silent run was refused for silence
alone. The records are `bench/native-h2/sound/results/sound-phone-pixel9-3cfaa516.json` and
`sound-phone-pixel9-silent-3cfaa516.json`.

The owner listened on headphones through a Galaxy S24+ with Android 17: still knocks came from the
right place, front and back, and still knocks and blasts did not crackle. A moving sound with the
ear filters crackled; Chrome's panner has the same crackle, and the owner chose to smooth the ear
filters for a moving sound ([D-521](decisions/D-521-smooth-ear-filters-for-a-moving-sound.md)). On
the fixed build the owner heard no crackle on the moving engine or birds and gave the verdict pass
with notes. The listen's scenes are not committed: a test sketch under `tests/pages/sketches` was
built for the listen and removed after it.

A High-preset timing run of the live app on a Pixel 9 with Android 17 measured panning in the real
sound callback. It compared plain panning in the same run. The control's middle part passed limit 1
(median wall 0.1783 ms) and limit 2 (mean CPU 0.1743 ms). It also passed limit 3, whole-mixer wall
slowest 1% 1.0494 ms.

All three 16-voice ear-model parts failed limits 1-3. They had median wall 0.6401 to 0.6973 ms and
mean CPU 0.6059 to 0.6716 ms. Whole-mixer wall slowest 1% was 1.5657 to 1.6802 ms.

Gaps passed, 0 against 0, and the planted-stop part counted 277 gaps. The run was not broken.

The ear model adds about 0.46 ms per block over plain panning, about 0.03 ms per ear voice. The
sketch chose High through `ctx.quality.setPreset('high')`. High makes the ear panners, so audio stats
`hrtf` reads true in 442 of 443 started seconds. Control blocks are proven equal-power by `earVoices`
0.

The control passes, so shared probe overhead cannot explain the fail. Even subtracting about
0.14 ms of shared probe overhead leaves the model median near 0.50 ms, over 0.267 ms, and
whole-mixer p99 over 1.333 ms.

The ear model stays for the 16 loudest placed sounds on High and Ultra with this measured cost. The
record is `bench/native-h2/sound/results/d499-high-pixel9.json`. The raw log, judge and trial note
are `d499-high-pixel9-raw.log`, `d499-high-pixel9-judge.txt` and
`d499-high-pixel9-trial-2.txt`. This is Pixel 9 only; other High-capable phones remain unmeasured.

An emulator on a busy computer fails this check. Three runs of the same app failed on an Android 16
emulator while the computer's load was 43 to 55: they took 45.4, 30.0 and 13.7 seconds of samples, with 2
to 4 underruns after the first second. A plain AAudio program with none of the project's code fails
there in the same way. It took 14.8 seconds of samples in 40 with no app running, with about 600
underruns. The emulator is therefore the cause, not the mixer. No emulator run of this app has passed
yet. Run the plain program first: an emulator that cannot play it cannot judge the app.

A sample may be over full scale, 1.0, when it leaves the limiter: the limiter's attack lets the start
of a loud sound through. Chrome's render of the scene does the same. In both, the same 54 of its
1,344,000 samples are over full scale, with a peak of 1.215. They come in runs of one or two samples,
at most 0.04 ms each. What the cut takes away lies at least 35 dB under the sound of the same 20 ms.
Chrome cuts each sample to ±1.0 before it gives it to the device
(`Float32SampleTypeTraits` in `media/base/audio_sample_types.h`), and `AppSound` does the same. So a
phone gets the samples that Chrome would give it, and no phone has to limit them in its own way. The
peak in a phone's readings is the one before the cut.

To build that app, write the sound files, build the sketch and stage it, and then build the live app:

```sh
bun tests/native/sound-phone.ts files target/native/sound-files
bun tools/native/build-sketch.ts --sketch tests/pages/sketches/native-sound-sketch.ts \
  --shader-list tests/native/ci-shader-permutations.txt --out target/native/sound \
  --copy-dir target/native/sound-files:sounds \
  --library target/aarch64-linux-android/release/libnull3d_native.so
bun tools/native/stage-android-sketch.ts --source target/native/sound
bun tools/native/build-android-lib.ts --live
bun tests/native/sound-phone.ts run --serial <device> \
  --app platforms/android/live/build/outputs/apk/debug/live-debug.apk
```

For the listen, install the app, put on headphones, turn the volume up and start it with
`adb shell am start -S -n dev.null3d.nativehost.live/.SoundActivity`. The screen looks down on
the listener, a blue ball that faces the top. The scene starts again every 14 seconds. An orange ball
shows where the engine's sound is in the first 6 of them. The person hears:

1. the rain in both ears, steady, with no click where its file starts again;
2. the engine on the side where the orange ball is, louder when it is near;
3. the birds, the knocks and the loud blasts, with no crackle and no gap;
4. silence at once when the app leaves the screen, and the sound again when it comes back.

## 9. Milestones

| Milestone | Deliverable | Done when |
| --- | --- | --- |
| A0 | The recorded replay: an Android app draws one Creek frame that a browser recorded | Each phone meets the recording's list of needs. The picture passes section 8 on the emulator, the Pixel 9 and the Galaxy S24. Every recorded call runs, none is skipped or repaired, and no validation error appears |
| A1 | The base, then the live engine's frame: the seam, `null3d-native`, the host interface, the shared C++ host, the memory bridge, the native build of one sketch, and the parts that load Creek | The parity test of section 4 passes. The live engine draws A0's frame in an Android app, and it passes section 8 on the same devices. On the Galaxy S20 with Android 10, the app starts and draws the CI job's small sketch, which passes section 8. The web build's pictures and speed hold. CI runs the emulator job and the macOS job |
| A2 | An interactive Creek | Touch, assets, rotation, pause and resume work. On the Pixel 9 and the Galaxy S25, the median ratio of native to web frame time is 1.05 or less, by the rules of section 8 |
| A3 | Sound, and the other parts that were WebAssembly | Terrain, wind, splats, Draco and the mesh level modules run on the phones, and their demos' pictures pass section 8. Sound passes its three checks there. The choice for other packages is recorded, and the physics guide's example runs |
| A4 | One project, two builds, with the finished commands | The three templates and the shared sketches build for the web and Android from one source, with the commands above. Each runs on a phone, its picture passes section 8, and the game template shows its score |
| A5 | Release | The library is published, the docs and skills cover it, CI runs each shared sketch that fits its time limit, the others pass on the emulator with a GPU, and the device table and the [phones for a release](#phones-for-a-release) pass |
| iOS | The same base on iOS | Android is complete first. Then the live engine, touch, sound and one project with two builds pass on iPhones and iPads, and the classes of iOS device that hold over 90% of those in use pass |

A0 and A1 answer two questions. A0 asks whether Dawn and a phone's driver draw a real Creek frame
from a list of calls. It uses no live engine, no native core and no loader, so a pass says nothing
about them. The live frame at the end of A1 does.

A0's recording comes from Chrome on a Mac, and the engine chose its GPU features and formats for that
computer. A phone that lacks one cannot run the recording. So the recording carries a list of what it
needs:

- the features that the page asked its GPU for, such as `shader-f16` and `rg11b10ufloat-renderable`;
- the limits that it asked for, and the largest buffer, binding and texture that the frame uses;
- the texture formats of the frame, such as ASTC, ETC2 or BC;
- the draw path, which is the indirect one. Chrome always takes it, and `?direct=off` pins it.

The replay app first prints what each phone's GPU offers and compares it with the list. When a phone
lacks something, make one new recording that every device can run, with its choices pinned, and use
the same choices in the reference page. The app never changes a call to suit a phone.

A1's work has this order, because each step needs the one before:

1. Pick the JavaScript engine build, and repeat the spikes' JIT, memory and speed runs on it.
2. Build the seam and the memory bridge of sections 4 and 5.
3. Build the host interface, with the browser calls that the table in section 2.3 marks A1.
4. Build the Vite plugin's native target of section 2.2, as far as Creek needs it: one script for the
   sketch, one for the helper thread, the asset paths, the start options and the native modules. A
   script in the repository runs it. The commands for developers stay in A4.
5. List the WebAssembly files that the Creek page loads, and build each one that the frame needs. The
   meshopt and Basis decoders are two of them, because Creek's models use both. Add image decoding
   and the helper thread for the glTF worker's work.
6. Draw the live engine's frame.

No spike has drawn a correct frame. They ran the recorded commands with no validation error, and the
picture that they read back is solid black or empty. Their workload was also not a full Creek frame.

Later platforms start from A1. iOS adds its surface, clock, files, input, audio and packaging. Its
host must not report Safari's user agent, or the engine times the two draw paths and may change path.
A desktop host adds a window, a mouse and a keyboard.

## 10. Decisions to make

| Decision | Needed by |
| --- | --- |
| Which JavaScriptCore build the app ships | A1, before any other step |
| How the ABI's declarative source looks, and what generates from it | A1 |
| A helper thread or inline work for the web build's workers | A1 |
| Native UI components and the HTML UI path: messages, label binding and touch ownership | A2 |
| How a developer's WebAssembly packages run | A3 |
| `OffscreenCanvas` drawing in a sketch | A3 |
| The final names of the commands, and who owns which file in `android/` | Resolved in A4: the three command names above; the developer owns the app files under `android/`, while generated assets and local build files stay out of the app source |
| The download size that an app may add, and which Dawn parts to drop | A5 |

## 11. Risks

- **A correct full frame.** No spike has shown one: the only picture they agree on is solid black. A0
  comes first for that reason.
- **The JavaScript engine.** The build that the spikes measured fails Google Play's page size rule,
  and the aligned build is not measured yet.
- **The seam drifts.** The engine's exports change often. Generation and the parity test hold both
  sides together.
- **Memory.** Growth, moved arrays and old buffers are the hardest part. The rules in section 5 are
  the contract.
- **The web build gets slower or larger.** The host interface adds a layer under hot code. The
  benchmarks and the size check judge every change to it.
- **GPU cost.** The native build should do the same GPU work, and so hold the web frame rate without
  raising it. No native run has shown that yet, and A2 measures it. Work on that cost is separate.
- **Drivers.** The faults in [Driver bug reports](driver-bugs.md) can reach native code too. Keep
  their workarounds until a device run shows that one is not needed.
- **App size.** Dawn is about 16 MB and JavaScriptCore 10 or 20 MB by its build, for each
  processor type and before compression. A0 records the size of the app.
- **Licences.** Dawn, JavaScriptCore, the sound mixer and the bundled shaders need their notices in every app. OkHttp, Okio, the Kotlin standard library and annotations need their notices only in an app that packages OkHttp; an offline app carries none of them.
