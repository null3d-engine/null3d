# D-484: A native app is built from a set of shaders without WebGL2

Status: decided. Built: the set without WebGL2 (`shader-build --webgpu-only`), the cache's two halves, the scene build that uses them, and CI's artifact for the Android job.

Summary: A native app draws with WebGPU alone, so its build compiles no WebGL2 shader. The app's set of shader modules has a folder and a record of its own, `target/app-shaders`, beside the web's `packages/engine/src/generated`. The per-entry cache keeps the WebGPU builds of an entry apart from its WebGL2 builds, so an app build and a web build each reuse what the other compiled. The shader files of the app stay the same, byte for byte.

## Question

The engine's shader manifest makes WGSL for WebGPU and GLSL for WebGL2. An app has no WebGL2, and the Vite plugin leaves every GLSL file out of it. Yet the app's build compiled the whole set first. GLSL is 71% of the builds and 92% of the shader text. How can an app's build skip that work, and never leave a web page or a test with a set that lacks WebGL2?

## Rule

- The commands that build an app choose the small set by themselves. A developer has no option to remember.
- Everything else keeps both paths: the web build, the website, the browser tests, the published package and the release's shader archive.
- The small set keeps every WGSL file that the whole set has, the builds for WebGPU's compatibility mode among them, because an app can run in that mode (see below).

## Data

The manifest's 106 entries compile 93,021 builds for both GPU paths, and 26,644 builds for WebGPU alone. GLSL is the other 66,377 builds, 71% of the total. A cold build for WebGPU alone takes 235 s against 1,091 s for the whole set. It writes 1,954 files, 363,124,891 bytes, against 7,902 files, 4,399,517,690 bytes.

| Measure, cold cache | Whole set | App set |
| --- | --- | --- |
| Builds compiled | 93,021 | 26,644 |
| Entries compiled | 106 | 106 |
| Shader build time | 1,091 s | 235 s |
| Files written | 7,902 | 1,954 |
| Bytes written | 4,399,517,690 | 363,124,891 |

The cache shares the WebGPU half between the sets. A whole build after an app build compiles 66,377 builds, exactly the GLSL builds, in 742 s, and reuses 20 entries whole. An app build after a whole build compiles 0 entries and reuses 106, in 32 s. Each set then passes its freshness check with no build.

The app set holds 941 files with `half` in the name, 179,292,539 bytes in all. An app that reads no address switches leaves those files out of its bundle, and keeps one stub module for them.

Of the 1,954 app files, 1,948 equal the whole set's files of the same names, byte for byte. Six differ by design: `shader-permutations.ts` names the set's GPU paths and the words that only WebGL2 builds; `shaders.ts` holds no GLSL table; and the four GLSL modules for `environment`, `probe` and the two sky volumes are empty modules, because the engine imports each by name. No file in the app set holds GLSL text.

How the data was produced: `bun run build`, `bun tools/shaders.ts --app` and `bun tools/shaders.ts` at this record's commit on an Apple M3 Max with 8 build jobs. The whole-set figures come from the build, which reused 0 entries. The other runs used an empty cache folder named by `NULL3D_BUILD_CACHE`. Builds, entries and times are the figures that the shader build prints.

## Decision

- **An own folder and record.** `tools/lib/shader-modules.ts` describes the two sets, `WEB_SHADERS` and `APP_SHADERS`. Each has its folder, its record, its key in the shared cache of module sets, and its lock. A command that needs the web's set reads the web's folder and record alone. So a checkout that holds only the app's set builds the whole one. `shader-build --webgpu-only <folder>` refuses the web's folder.
- **The scene build reads the small set.** `tools/native/build-sketch.ts` makes it and gives Vite an alias, so the engine's imports of `generated/shader*` read `target/app-shaders`. The native helper script's build takes the same alias.
- **Two halves of each entry.** The cache keeps `<shader>.webgpu` and `<shader>.webgl2`, each under its own key. The first holds every variant that WebGPU draws, with the few that serve both paths. An app build reads and stores the first half alone. A whole build takes that half as it is and compiles the second. CI's shards store parts of each half, and a build of either kind joins the parts that it needs.
- **The words of a shader list.** A project's list may name a word that only WebGL2 builds, because a page recorded it there. The plugin fails a build for a word that no shader has. So the small set names those words in `WEBGL2_PERMUTATIONS`, and the plugin counts them as known.
- **A build that ships WebGL2 refuses the small set.** The set says that it holds WebGPU alone in `SHIPPED_GPU_PATHS`. The plugin stops a web build that is pointed at it, and names the folder.
- **The scene's record.** The record hashes the shader sources and not the modules. A changed shader therefore still makes a scene old, and a second build of the same modules does not.
- **CI.** The `build` job writes the small set from the entries that it has just read, and hands it on as `app-shaders`. The `native-android` job takes it. Every other job takes the whole set.
- **No half precision builds in an app that reads no switches.** The half precision builds of the app set serve only a page whose address asks for them ([D-09](D-09-half-precision.md)). A build that reads the address's switches keeps those files. An app that reads none leaves them out, and one stub module stops a start that asks for them. The tone map builds stay, as the section below says.

## Phones with the compatibility mode alone

The app does not refuse a phone that offers only WebGPU's compatibility mode. The engine asks for an adapter at the feature level `compatibility`, and the host passes that level to Dawn. Dawn's Vulkan backend gives an adapter whenever the phone has Vulkan 1.1. It leaves out the feature `core-features-and-limits` when the phone misses a core feature or limit. The engine then draws in its `webgpu-compat` tier. That tier reads no storage buffer in a vertex shader, so it needs the builds without the draw index. An app must keep those builds. This comes from the code of the engine, the host and Dawn. No app has run on such a phone yet; the class of the PowerVR GE8320 in [D-482](D-482-native-release-devices.md) is the first that should.

The builds that map tones in the scene shaders stay too. A game loads them when it turns HDR color off with `hdr: false`, and in the compatibility mode with MSAA, which the presets above Low use.

## What was not done

- The web build with `gpuPaths: ['webgpu']` still reads the whole set. It shares the plugin's code that drops GLSL. A project takes its set from the release's archive, which holds both paths, so it compiles nothing either way.

## Verification

- Rust tests: `cargo test -p null3d-shaders --lib --test cache --test cli` passes, with 104, 20 and 15 tests, and `cargo test -p null3d-shaders-wasm --lib` passes, with 3 tests. `cargo fmt --check` is clean.
- TypeScript tests: `bun test` on the shader-module, CI-workflow, native-scene, shader-set and vite-plugin test files that this change touches passes, 218 tests. The whole `packages/vite-plugin/src` folder passes, 313 tests with 47 skipped. `bun run typecheck` passes 42 projects.
- Repository checks: biome on the changed files, each script of `bun run check`, `bun run docs:check` and `bun run docs:style` pass. `bun run limits` holds every row except the commit gates row, which names the older native branch commit ba4574b0 outside this change. `bun tools/hooks/check-trailers.ts ce2d49c18..HEAD` and commitlint pass.
- Sets: a cold app set compiles 26,644 of the 93,021 builds in 235 s. A whole set on the app set's cache compiles only the 66,377 WebGL2 builds, in 742 s. An app set on the whole set's cache compiles no entry, in 32 s. All 1,947 WGSL files equal the whole set's files, byte for byte. No file of the app set holds GLSL text.
- Native scene: `bun tools/native/build-sketch.ts` builds Creek with the app set in 114 s, from a native library already built in the repository's target folder. The output has 227 files, 168 of them shader files with 18.2 MB, 3 workers, 1 task and 2 native modules. Its assets hold no GLSL text, and the half precision files give way to one stub module.
- Not run here: the Android library, APK and emulator run of the `native-android` CI job, which takes the `app-shaders` artifact.
