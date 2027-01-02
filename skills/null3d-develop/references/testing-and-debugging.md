# Testing and debugging null3D projects

Engine docs: `guides/testing`, `guides/debugging`, `errors/index`, `cli/null3d`.

## Check every rendering mode

Before you call a scene done, check frame rate, memory and looks on `?gpu=webgpu&direct=off`, `?gpu=webgpu&direct=on`, `?gpu=compat` and `?gpu=webgl2`, at each `?preset=`. Measure the whole camera path, never a part. Repeat each run, since one run misleads. Record a live camera and look at the frames, since a held frame shows no popping, flicker or lag. Ask the user to test on real phones and tablets of different form factors, and on large and small screens. Read the average and the slowest second, and check the overlay's render scale, since the governor lowers it to keep the time. `docs/guides/testing.md` gives the detail.

## Check the console and the network

Open every page or demo you add or change and read its console and its network log. Treat each warning and each error as a defect: find its cause and fix it before you call the work done. The page is clean when the console holds no warning and no error, and the network log shows no failed request.

Examples of what to look for:

- The dev server warns when a page draws a shader permutation word that the project's list lacks. Record the list again, add the word, or fix the material (`guides/shader-builds`).
- A browser warns that audio needs a user gesture. Call the sound add-on's `start()` in a click, tap or key handler, not in the setup (`api/sound`).
- W1443 warns that a mesh's light map reads texture coordinates that the mesh lacks. Give the mesh the set, or, when the bake used the first set, load the map with `uvSet: 0` (`api/assets`).
- A GPU validation message that names a rejected command, buffer, texture or shader is E1305, or E1304 when memory ran out. The engine reports it once per device and keeps drawing without the failed objects. Correct the call it names, or report an engine bug with the message. A descriptor that the browser's validation refuses, a refused pass of the frame's own, or an engine thread trap ends the frames with E1404. Report the bug and restart the run (`errors/E1304`, `errors/E1305`, `errors/E1404`, `guides/debugging`).

The only exception is a notice that the browser or driver raises and the page cannot avoid, such as a browser-policy or device-loss notice. Record why it stays beside the code, and list it as allowed in the browser suite's console check.

Check every page the change touches, and the demos that share its code. A warning in another page can come from the same engine path, so one clean page proves nothing.

Read the console and the network in one of these ways:

- In Orca's embedded browser, create a blank headless tab with `orca tab create --headless`, and start capture with `orca capture start`. Open the page with `orca goto --url <url>`; capture is not retroactive. Read the logs with `orca console --page <id>` and `orca network --page <id>`; a failed request shows its status or error. The console names the cause, such as CORS, a 404, or a missing worker or shader file; fix the host, the address or the plugin (`getting-started/hosting`).
- In a Playwright suite, collect console errors and warnings, page errors and failed requests. Fail each test that holds one unless the message is on the test's list of allowed notices (`references/e2e-testing.md` section 8).
- On the command line, `bunx @null3d/cli shot` writes the page's console `errors` and `warnings` to `shot.json`, and `bunx @null3d/cli lighting-report` fails on W1443, W1446 and W1447 from the scene's own report (`cli/null3d`). Neither reads the network; use Orca or the Playwright handler for a failed request.

## Contents

1. Commands
2. Image tests in hold mode
3. Behavior tests
4. Testing on real devices
5. Debugging tools
6. The in-page inspector and the MCP server
7. Error codes
8. Troubleshooting table
9. Before you ship

## 1. Commands

| Command | What it does |
| --- | --- |
| `bunx vite` | Dev server; the null3D Vite plugin adds the cross-origin isolation headers and compiles WGSL. Editing only WGSL updates the running page without a reload |
| `bunx @null3d/cli shot --out shot.png [--time 2.0] [--size 1280x720] [--gpu webgl2] [--page /other.html]` | Draws one held frame of the page headless and saves it, plus `shot.json` with the frame's time, number and GPU tier and the page's errors and warnings. When no frame is drawn, it says why and exits with 1 |
| `bunx @null3d/cli shot --script drive.script --out tour.png` | Drives the page through the timed script's states, and draws each `shot` step: `tour-start.png`, `tour-<state>.png`, and a JSON file beside each. Key, pointer and property steps land at their sketch times. A failing step fails the command |
| `bunx @null3d/cli shot --replay bug.n3dr --out bug.png` | Replays a recording, which a page makes with `?record`, and draws its last frame. The recording holds each frame's step and the input that the sketch read, from the session's first frame, so the frames are the ones the session drew. Give `--page` when the recording came from another page: the replay runs the sketch that recorded it, or the start fails with E1435 (`errors/E1435`). `--time` and `--script` cannot be given with it |
| `bunx @null3d/cli test` | Type checks with the project's TypeScript, runs its `lint` script, and draws each image test in `null3d.json` headless on each of its tiers, against its reference. Prints one line per result with the image files, and exits with 1 when one fails |
| `bunx @null3d/cli test --gpu webgpu,webgl2` | Draws the image tests on these GPU tiers only |
| `bunx @null3d/cli test --update-references` | Keeps each new or changed image as its reference; check the images before committing them |
| `bunx @null3d/cli bench frames [--gpu webgpu,webgl2] [--page /other.html]` | Builds the project for production and measures the page headless: 5 fresh runs of 30 seconds, each after 5 seconds of warm-up. Prints the median and the spread of CPU time per frame by thread, GPU time and frame rates, and saves every run's figures in `bench.json` |
| `bunx @null3d/cli bench frames --runs 3 --seconds 10 --warmup 5 --size 390x844` | Measures with fewer or shorter runs, or in another window size in CSS pixels. Compare only runs made with the same options on the same computer |
| `bunx @null3d/cli bench start [--profile phone-20,desktop] [--budget budget.json] [--page /other.html]` | Builds the project for production and times 3 cold starts under each profile, each in a new browser: a phone at 20 or 10 Mbit/s with its page thread 4 or 6 times slower, `slow-4g`, or `desktop`. Reads the engine's readiness marks from the canvas and prints the median of each over the runs after the first, the first run apart, the first frame's pipelines on the canvas and in the stored list, and the requests' bytes, protocols and compression. A `FAULT` line marks counts that differ. Saves every run in `bench-start.json`. With `--budget`, exits with 1 when a start limit fails. The CPU slowdown reaches the page's thread alone, not the engine's workers |
| `bunx @null3d/cli check-addon [folder] [--page /demo.html] [--skip-browser]` | Runs the engine's gates on one add-on package: its public imports, its plugin interface range, a build of its shaders for both GPU paths, the size of its first-use files (a file over budget warns, and does not fail), and, with a page, its start from another origin under the strict policy, its cost per quality preset, and the bytes per frame that its own code allocates. Prints one line per gate and exits with 1 when one fails |
| `bunx @null3d/cli upgrade [--to 0.2.0] [--dry-run]` | Moves every `@null3d` package in `package.json` to one version: the installed engine's, or the one `--to` names. Writes the manifest only, and edits no code; run `bun install` after it |

The `test` command type checks and lints the project, and draws its image tests, but runs no behavior tests. Read the docs in `node_modules/@null3d/engine/docs/` (SKILL.md section 1).

Every command prints short text results (pass or fail, reasons, file paths), so you can read them directly. Open the image files it names when a visual check fails.

## 2. Image tests in hold mode

Hold mode draws one frame at a set sketch time, the same frame on every run (`guides/testing`).

```ts
// page.ts
const engine = await createEngine({
  canvas,
  sketch: new URL('./sketch.ts', import.meta.url),
  hold: 1.5, // seconds of sketch time; ?hold=1.5 in the page address does the same
});
const { width, height, pixels } = await engine.captureFrame(); // the held frame, RGBA8, top row first
```

- The engine seeds `math.random` in the sketch's thread, makes `Math.random` draw from it, and runs the setup. It steps the sketch from time 0 to the held time in fixed steps of 1/60 second, with no frame loop. Then it draws that one frame and reads it back through the engine.
- `createEngine` resolves once the frame is read back. `engine.mode.hold` holds the time, or `null` in a live engine. A bare `?hold` holds at the `hold` option's time, or at 0.
- The engine publishes the result as `window.__null3dHold`: `{ ok: true, time, frame, tier, directDraws, clusterPatches, width, height, pixels, stats }`, or `{ ok: false, code, error }` at the first failure. The `stats` field holds the held frame's figures in the form that `engine.measure()` returns. GPU time is null there: the engine times the GPU only while `engine.measure` runs. The `directDraws` field tells whether the direct-draw path drew the frame. A timed script's results come in `script`, and a replay's in `replay`. A test runner waits for it, so a page that failed never costs a timeout.
- The first error stops the hold: E1407 for a bad time, and E1408 for an error in `onUpdate` or the core. E1408 gives the sketch time of the error. A live engine would log that error and carry on.
- Work named with `ctx.engine.settleAfter` that rejects stops the hold with E1408 too. The steps run with no wait, so the hold hears of it at the held frame. With the motion debug view, it hears at the step before that frame. Work that failed in the setup stops it before the first step, and E1408 gives the time where the hold stopped.
- Keep one reference image per GPU tier, and force the tier with `?gpu=`. Draw one tier unless the scene has WGSL of its own (`references/scene-testing.md`, section 4). Tiers, and software and real GPUs, can differ slightly at edges, so compare with a small tolerance. The `bunx @null3d/cli test` command fails an image when more than 0.1% of its pixels differ.
- Pixels come back through the engine, never through a canvas screenshot, because some browsers alter canvas reads for privacy.
- When a comparison fails, open the actual image and the diff before deciding whether the code or the reference is wrong.
- Hold mode has no frame-budget governor. The held frame draws at the highest render scale, with the quality settings as set. So the image does not depend on how fast the computer is.

Keep held frames the same on every run:

- Move things with `time.now` and `dt` (also `time.dt`), or in `onFixedUpdate`, never `Date.now()` or `performance.now()`. Every hold runs the same fixed steps.
- Draw random numbers from `math.random` or `Math.random`, which hold mode seeds; `crypto.getRandomValues` is not seeded.
- Await every asset in the setup, because the hold starts when the setup resolves.
- A compute pass may pay for the time that passed, as a solver whose runs follow sketch time does. Set its runs with `render.setPassSteps` only where `time.drawn` is true. The passes of the hold's other steps never run. So the first frame that draws carries the whole hold, and a second one only the time since (`api/time`).
- Pass test settings in the sketch module's address, such as `new URL('./sketch.ts?view=harbor', import.meta.url)`, and read them from `import.meta.url` in the sketch. Page messages reach the sketch only after the hold. A module that the sketch loads later must not import from the sketch's file: in a build, that can take the settings away. Share the code through a third file.

List the image tests that `bunx @null3d/cli test` runs in `null3d.json` in the project's folder (engine docs `cli/null3d`):

```json
{
  "tests": [
    { "name": "start", "sketch": "sketch.ts", "hold": 1.5 },
    { "name": "harbor", "sketch": "sketch.ts?view=harbor", "hold": 4, "size": "640x360", "tiers": ["webgpu", "webgl2"] }
  ]
}
```

- A test gives a `sketch` module, or a `page` to open when the page's `createEngine` options change the image. The size is 320 x 180 pixels, and the tiers are all three, unless the test gives others.
- References live in `tests/references/<environment>/<tier>/<name>.png`. Commit them. Each run saves its images, and a diff for each failure, in `test-results/null3d/`.
- A new test fails until it has a reference. Open its image, and keep it with `--update-references` only when it shows what you meant to draw.

## 3. Behavior tests

Test logic in three ways:

- Drive the sketch with a timed script: `bunx @null3d/cli shot --script` and a `test` entry that gives `script` put keys, pointer events and property writes at exact sketch times, and each `shot` step draws that state (`cli/null3d`, "Timed scripts"). This is the way to draw a state that input causes.
- Keep game rules in plain modules that take numbers and arrays and import nothing from the engine, and test them with `bun test`. The sketch calls them from `onUpdate` or `onFixedUpdate`.
- Put a scene into a state for an image test through the sketch module's address, such as `sketch.ts?score=90`, and check the held frame. A hold without a script gives the sketch no input.
- Test a whole app or game in a browser suite that starts the real page, waits for a hook and asserts its state: `references/e2e-testing.md`.

Before you believe a picture that judges a change, prove the page read the change:

- A sketch reads its address with `new URL(import.meta.url).searchParams`. Settings that a page puts on the sketch's address are silently lost if the query does not reach the module, and the sketch then draws its own defaults, so every variant is one picture. Have the sketch post back the values it built and print them beside the frame.
- A dev server answers a sketch address whose query carries a `v=` value with `Cache-Control: max-age=31536000, immutable`, while any other address, with or without a query, answers `no-cache`. The plugin's own immutable rule covers only hashed files under `/assets/`, and only on `vite preview`. A browser may therefore keep the first module it fetched for a `v=` address. When a value changes between runs, open the page twice with two markers, have the sketch report the one it read, and compare before trusting any difference.
- When two variants look identical, suspect the pipeline first: the sketch not being re-read, the wrong module, or a stale server. The material is the last explanation, not the first.

## 4. Testing on real devices

URL switches for the dev server and other development builds, such as the CDN build's `lib-dev/index.js` (engine docs `guides/testing`). A production build ignores them, unless the Vite plugin's `urlSwitches: true` is set, as for builds of test and benchmark pages. Such a build names the switches it ignored in one console warning at start. The production build that `bunx @null3d/cli bench frames` makes sets it:

| Switch | Effect |
| --- | --- |
| `?gpu=webgpu`, `?gpu=compat`, `?gpu=webgl2` | Force a GPU tier, if the device supports it |
| `?threads=off` | Single-threaded build |
| `?render=main` | Render on the main thread |
| `?display-check=off` | Where the main thread draws, stop the two frame callbacks that draw nothing now and then to measure the display's refresh rate while the frames run slower than it, to measure their cost (`guides/testing`) |
| `?sketch-thread=main` | Run the sketch on the main thread, over the `sketchThread` option |
| `?uploads=copy` | On WebGL2, copy each upload out of shared memory first, as browsers that refuse shared memory need |
| `?compile=wait` | On WebGL2, compile shader programs one at a time between frames, the drawn ones first, as on browsers without `KHR_parallel_shader_compile` |
| `?shaders=fresh` | Make the browser compile every shader again, as on a first visit, to time a cold warm-up |
| `?check=fresh` | Measure the quality preset again, as on a first visit, instead of taking the calibration's stored result (`concepts/quality-presets`) |
| `?builds=fresh` | Start each pipeline build when the first frame asks for it, as on a first visit, instead of building the stored list of an earlier start's first frame ahead (`guides/loading-screens`) |
| `?compression=bc`, `?compression=astc,etc2`, `?compression=none` | Keep KTX2 textures to the compressed formats that the list names, as on a device with only those. `none` uploads them uncompressed (`api/textures`) |
| `?derived-cache=off` | Turn the engine's cache of derived data off, so every load makes its data again, as on a first visit: KTX2 files transcode, and `assets.cache` keeps nothing (`api/assets`) |
| `?wake=message` | Make the worker threads wake each other with messages, as browsers without `Atomics.waitAsync` do, such as Firefox before 145 |
| `?hdr-display=on` | Draw for an HDR screen on any screen, or `off` for none (`concepts/color-management`) |
| `?hdr=off` | Take the 8-bit color path, where the scene shaders tone map themselves, as devices without float color targets do (`concepts/backends`) |
| `?scene-format=rg11b10`, `?scene-format=rgba16f` | Draw the HDR scene color in the packed small float format (4 bytes a pixel) or in 16-bit floats (8 bytes), where the device can; to compare memory and speed, as the scene shaders dither the small format's steps (`concepts/backends`) |
| `?depth=reversed-gl` | On WebGL2, force a depth mode: `reversed`, `reversed-gl` (as in browsers without `EXT_clip_control`, such as Firefox) or `standard` (`concepts/backends`) |
| `?latency=pipelined`, `?latency=low` | Latency mode |
| `?prepass=on`, `?prepass=off` | Turn the depth prepass on or off over the `depthPrepass` option, to compare GPU time (`concepts/quality-presets`) |
| `?moments=on`, `?moments=off` | Turn moment transparency on or off over the `momentTransparency` option, to compare blended surfaces and GPU time |
| `?occlusion=on`, `?occlusion=off` | Turn GPU occlusion culling on or off over the `gpuOcclusion` option, to compare GPU time (WebGPU only; `concepts/culling`) |
| `?occlusion-check=off` | On WebGPU, keep GPU occlusion culling's passes on in every frame, without the check that turns them off where they do not pay, so a test that compares the image with culling and without it compares frames that culled (`concepts/culling`) |
| `?occlusion-buffer=384x216` | On WebGL2, give software occlusion culling's buffer about that many pixels instead of 256 x 144, to compare the CPU time it costs and the objects it hides (`concepts/culling`) |
| `?direct=on`, `?direct=off` | Force the direct-draw path or the indirect one on WebGPU on any device, over the start-up probe's choice, to compare GPU time. The probe runs only on Apple GPUs in WebKit. `engine.capabilities.directDraws` says which path the engine took, and `engine.capabilities.drawPath` says why (`guides/performance`) |
| `?cells=off` | Cull every object, with no grid cell out of view skipped first, to measure what skipping cells saves (`concepts/culling`) |
| `?unseen=off` | Keep the earlier WebGPU draw lists: every bucket in each view's bundles, and the direct path's level-only skip of count 0, to measure what leaving the unseen buckets out saves (`guides/testing`) |
| `?skinning=compute` | On WebGPU, skin every skinned mesh once per frame in the skinning pass, a compute pass, instead of in the vertex shader of each pass, to compare GPU time (`api/animation`) |
| `?skinning=full`, `skip`, `narrow` | On WebGPU, skin in the skinning pass with fewer of its savings: `full` skins every drawn character every frame with 32-bit normals, `skip` keeps only the skip of unchanged poses, `narrow` keeps only the 8-bit normals (`guides/testing`) |
| `?preset=low`, `?preset=medium`, `?preset=high`, `?preset=ultra` | Fix the quality preset, within the GPU path's highest (`concepts/quality-presets`). It starts outside the lowest tier, so add `&tier=lowest` to see what a tablet with 4 GB of memory or less starts with |
| `?target-fps=display`, `?target-fps=90` | Set the minimum frame rate that the calibration and the governor defend, over the `targetFps` option of `createEngine`; it does not limit the rate (`concepts/quality-presets`) |
| `?aa=msaa`, `?aa=fxaa`, `?aa=none` | Sets the anti-aliasing mode in place of the `antialias` option |
| `?min-ratio=1`, `?min-ratio=0` | Sets the `minPixelRatio` floor, or takes it away (`concepts/quality-presets`) |
| `?tier=off`, `?tier=lowest` | `off` keeps the governor out of its lowest quality tier, so a test measures the presets alone; `lowest` starts the page in that tier (`concepts/quality-presets`) |
| `?jobs=4` | Start at most this many job workers, from 1 to 255, instead of the logical cores minus 2. They start as the work grows |
| `?memory=2048` | Set the maximum of the memory that worker threads share, in MiB, up to 4096, over the `memory` option of `createEngine`; the default is 1024 |
| `?fps=30` | Hold drawing at this many frames per second, at most the display's rate, to compare runs on displays of different refresh rates |
| `?gpu-samples=every` | Time every drawn frame on the GPU, not one in eleven, to find the parts of a single long frame. It costs the timing's own GPU time |
| `?still-camera=off` | Draw every frame of a view that holds still, as `createEngine({ still: false })` does |
| `?stats=collapsed`, `?stats=open`, `?stats=off` | Show the stats overlay collapsed to its header or open, or hide it whatever the `stats` option says |
| `?stats=top-right`, `?stats=bottom-right` | Show the stats overlay in that corner of the canvas. A comma joins a start state and a corner: `?stats=collapsed,bottom-right` |
| `?queue=3` | Let this many frames wait unfinished on the GPU instead of 2; `?queue=off` sets no limit, as browsers do on their own (`guides/performance`) |
| `?hold=1.5` | Hold mode: step the sketch to 1.5 seconds, draw that one frame and publish it as `window.__null3dHold`; a bare `?hold` holds at the `hold` option's time, or at 0 |
| `?bench` | Publish the running engine as `window.__null3dEngine`, where a benchmark tool calls `measure`; `bunx @null3d/cli bench frames` adds it |

Reaching the dev server:

- Android phone: connect by USB and run `adb reverse tcp:5173 tcp:5173`; the phone opens `http://localhost:5173`, which counts as a secure context. Plain `http` on a network address does not, and Chrome 154 asks before loading it.
- In a test that asserts state, let the engine pick its GPU path. Playwright's default headless Chromium offers no WebGPU adapter without `--enable-unsafe-webgpu`, and a machine with no GPU needs the software GPU's flags (`references/scene-testing.md`, section 6). HTTPS alone does not give a test suite WebGPU. Serve over HTTPS, or open the page as `localhost` (`guides/testing`, "The browser and the GPU path"; `getting-started/hosting`, "During development").
- iPhone or iPad: serve HTTPS with a local certificate through the Vite plugin's `https` option (`getting-started/hosting`). Install the root certificate on the device, and trust it in Settings > General > About > Certificate Trust Settings. Debug from Safari on a Mac through the Develop menu.
- Over the network, the plugin's dev server compresses what a phone or tablet downloads with Brotli, and `vite preview` does so for every visitor (`getting-started/hosting`). Over USB, the phone reaches `localhost`, which needs no compression and gets none. Chrome keeps no file in its cache from a site whose certificate it accepted after a warning. Each reload then downloads every file again, so install and trust the root certificate instead.
- A dev page asks for hundreds of files, and HTTPS goes over HTTP/1.1, six requests at a time. The plugin's `http2: true` option serves HTTP/2, which sends them all at once. Leave it off for Safari on an iPad, which can stall on HTTP/2 while a worker loads its modules.
- Record the device, browser version, GPU tier and preset with every result: `engine.capabilities.tier` and `engine.mode.preset` give the last two. Record the engine version, the canvas size in CSS pixels, the pixel ratio, any CPU throttle and where the camera stood too. Without them, two numbers cannot be compared.
- Measure one page at a time. A second tab or a preview that draws a scene shares the GPU, and lowers what each one measures.
- Test on a real weak GPU, not only on emulation. BrowserStack's Galaxy S24 has the Exynos 2400 and its Xclipse 940 GPU, as many S24s sold outside the US do. Chrome draws there with WebGL2. Its screen runs at 30 Hz, so a frame takes at least 33 ms.
- Android's screen recording counts a page that does not change as frozen. Its freeze counts mean nothing while a page shows a still picture.
- Device-cloud sessions vary a lot: the same page built its scene in 30 s in one run and in 23 s in the next. Compare a change with the live page under the same conditions, two runs each at least.
- After a core rebuild or a merge that changes the shaders, delete `node_modules/.vite` and `node_modules/.cache/null3d-shaders`, then start the server with `--force`. The second folder holds the compiled custom materials, and `--force` does not clear it. An entry compiled against an older frame group keeps its old binding declarations, and the page dies with E1404 at a binding, which reads like an engine fault. The page now stops at the start with E1438, which names both versions, when a worker or the page's core comes from another build.

## 5. Debugging tools

Engine docs: `api/debug`, `api/stats`, `guides/debugging`.

| Tool | Shows | Builds |
| --- | --- | --- |
| `debug.stats(true)` in the sketch; `createEngine({ stats: true })`, `engine.stats(true)` or `?stats` on the page | An overlay over the canvas with the GPU path, the preset, the render scale, the frame rates and the CPU time per thread and phase. A header with the frame rate, and a card of four tabs, 360 pixels wide, whose height follows the tab it shows. Frame holds the work bars against the target frame rate and the triangles and objects drawn, Memory the parts of memory, Steps the add-ons and the GPU's timed passes, and Systems the memory register that a development build reports, with each engine table's and allocator's bytes used, reserved and peak | Every build |
| `debug.frameStats()` | The overlay's figures for the sketch, as means over about half a second. It allocates nothing, so read it every frame if you need to | Every build |
| `await engine.measure(5)` on the page | Every figure of section 3 of `references/performance.md`: CPU, GPU, frame rates, uploads, rebuilds, pipelines, memory, and texture memory against its budget. A test asserts `expect(m.textures?.residentBytes).toBeLessThan(budget)`; `textures` is null when no frame ran | Every build |
| `debug.view('normals')`, `'depth'`, `'wireframe'`, `'overdraw'`, `'shadows'`, `'shadows-local'`, `'motion'`, `'levels'`, `'lightmap'`, `'lightmap-direction'`, `'lightmap-zero'`, `'lightmap-weight'`, `'environment-share'`; `'lit'` to go back. `?view=<name>` on any page does the same | The whole scene with one debug shading in place of every material. The shading views ignore maps, alpha and custom shaders. The light-map views and the two channels read the light map, the normal map and the displacement map of a material with parallax. The channels draw the subset of the standard material's shading that their builds carry, so an alpha test does not cut them. A feature the builds leave out, such as an area light, a coat and sheen, a vertex colour, light through the surface, weighted blending, row values, an alpha test or a light probe grid, changes the frame without changing the channel. `'levels'` colors each draw by its level of detail, dithers the two colors of a fading band, and marks a source that the size rule or a draw range hid. `'shadows'` shows the main directional light's shadow factor, and `'shadows-local'` the least factor of the spot and point lights that reach the surface and light the side it shows; self-shadow rings on a surface that nothing else shadows show a light too close for its bias. `'lightmap'` shows the light map's light times its intensity, `'lightmap-direction'` its direction as 0.5 + 0.5 × d (mid-gray for zero), and `'lightmap-zero'` its zero texels in magenta and its texels below the black threshold in red, a material without a light map in dark blue, and a mesh that lacks the light map's second set in orange. `'lightmap-weight'` draws the direction's weight against the shading normal, after the normal map and the guard, as weight / 2, so mid-gray is 1. `'environment-share'` draws the share of the channel's light from the environment and the reflection probes, 0 to 1, before exposure and tone mapping; the total is the light that the channel's own build drew, and the numerator leaves out the bounce light, the grid's light and screen-space or planar reflections. An add-on adds a view of its own through the `debugViews` field of its feature description | Development only |
| `const probe = await debug.probePixel(x, y)` | What the frame gives at a CSS pixel: the object, triangle and point under it, the light map's stored radiance, the material's least radiance and the radiance after that floor, the stored direction, the mesh's and the shading normals, the guarded direction and the weight, the environment's share and irradiance, the material's maps by slot, the frame's pixel, and a `verdict` that names the first cause of a dark surface: near-black radiance after the floor, a direction against the normal, a metal with no environment, a mesh without the light map's UV set, or no light regime. The answer's `limits` names the features it checks that the channel leaves out, so the share is then of the channel's light, not the frame's; iridescence, anisotropy and an instance batch's row colours are also left out and are not named | Development only; the build keeps each light map's radiance payload in memory for it |
| `debug.lightMaps(false)`, `debug.lightMapDirections(false)`, `debug.metalEnvironment('off' \| 'on')`; `true` or `'material'` to go back. `?lightmaps=off`, `?lightmap-direction=off` and `?metal-env=off\|on` do the same, and `createEngine({ debug: { view, lightMaps, lightMapDirections, metalEnvironment } })` starts with them under the address's switches | Every material without its light map, every light map without its direction, or every metal (metalness above 0) without the environment's light or with at least its full light. They never change the materials' own values, and reach materials made later | Development only |
| `debug.line`, `box`, `sphere`, `arrow`, `axes`, `grid`, `frustum`, `light` | Lines for one frame, so call them in `onUpdate` in every frame that needs them | Development only |
| `debug.cullingSpheres(true)` | The bounding sphere that culling tests for each object whose mesh has levels, for the first 128 objects, until `false`. Use it beside `debug.view('levels')`. `debug.cullingSpheresDrawn()` gives the count that the last frame drew: 0 while the switch is off, so a test can tell the switch drew them rather than nothing | Development only |
| `debug.skeleton` | The bones of a skinned mesh | Development only |
| `debug.shadowCamera(camera)` | Places the main directional light's shadow cascades from another camera, so the active camera watches shadow edges shimmer or crawl as that camera moves. No argument goes back | Development only |
| `?record` on the page, then `?replay=<file>` or `shot --replay <file>` | A bug report from a phone. `?record` records each frame's step and the input that the sketch read, and shows a save button; the file replays here to the same frames. A sketch that reads the quality preset can differ, because the replay picks this computer's preset (`guides/testing`) | Development builds, or a production build with the plugin's `urlSwitches` option |
| `?inspect` on the page | The in-page inspector: a panel at the left edge lists the scene as a tree, selects and outlines an object, and edits its transform, visibility and material values. It shows the frame figures at its foot. The page also publishes `window.__null3dInspector`, and `engine.inspect` runs the same calls from your code | Development only |

In a production build, the debug drawing calls and `debug.view` do nothing, but the code that computes their arguments still runs. Wrap work that only feeds them in `if (import.meta.env.DEV)`. A debug view's first frame builds its pipelines, so objects can be missing for a few frames after a change.

## 6. The in-page inspector and the MCP server

`?inspect` opens the inspector panel, and `bunx @null3d/cli mcp` starts a Model Context Protocol server over stdio. Both need a development build: a production build leaves the inspection channel out. A held page (hold mode) or a replay publishes no inspector bridge and opens no panel.

The page publishes `window.__null3dInspector`, and `engine.inspect(call, args)` runs the same calls from your own code. An object is named by its name, `#<slot>` or `#camera`:

| Call | Use |
| --- | --- |
| `objects` | Every live object: slot, handle, name, kind, static or dynamic, layers, parent |
| `object` | One object's transform, flags and material values |
| `setObject` | Change a position, rotation, scale, visibility, the static or dynamic flag, or layers |
| `setMaterial` | Change a mesh's material values |
| `stats` | The figures that `debug.frameStats` returns |
| `errors` | The errors that the sketch and the engine's frame calls reported |
| `graph` | The compiled render graph as DOT text |
| `setQuality` | Switch the preset or change quality settings |
| `highlight` | Outline an object, or clear the outline |
| `info` | The GPU path, the preset and the render scale |
| `capture` | A PNG of the next frame as `{ png, bytes }`: base64 text and its size. The page answers it itself |

The MCP server starts the project's dev server and a headless browser by default. Its options pick the page to open (`--page`), the GPU path (`--gpu`) and the window (`--size`, `1280x720`). The `--timeout` option gives the seconds the page may take to publish the inspector (60). With `--url https://localhost:5174` it uses a dev server that already runs. With `--connect http://127.0.0.1:9222` it drives the tab of a Chrome that already runs with a debugging port. Register it with `claude mcp add null3d -- bunx @null3d/cli mcp`. Its tool names are stable within a version:

| Tool | Use |
| --- | --- |
| `list_objects` | List the scene's objects, with a filter |
| `get_object` / `set_transform` / `set_material` | Read and adjust objects live |
| `capture` | A PNG of the current frame |
| `stats` | Frame phases, uploads, memory, tier, preset |
| `errors` | Recent engine errors and console output |
| `render_graph` | The compiled render graph as DOT text |
| `set_quality` / `set_gpu` | Switch the preset or the GPU path (a path change reloads the page) |

Live changes through the inspector or the MCP server are for exploring; put the final values into code and tests.

## 7. Error codes

Every engine error is an `EngineError` with a code, the object's name, what failed, and the fix:

```
E1203: setPosition() got NaN for x on "Player" (slot 12). Check the value computed before this call.
```

Each code has a docs page, such as `errors/E1203`, with the full explanation. Release builds remove most checks, so reproduce problems in a development build. Use the dev server, or the CDN build's `lib-dev/index.js` for a page with no bundler.

## 8. Troubleshooting table

For a blank canvas after deploy, check the isolation headers: COOP `same-origin` and COEP `require-corp`.
Where the page embeds frames from another site that you cannot change, send `Document-Isolation-Policy: isolate-and-credentialless` in place of both. Chrome for desktop 137+ and Chrome for Android 146+ isolate the page; Firefox and Safari ignore it and run single-threaded.
Check CORS or CORP for assets from another origin.
Safari has no COEP `credentialless`, so use `require-corp` where it must run threaded.
The host guide is `getting-started/hosting`.
The rows below give each cause and fix.

| Symptom | Likely cause | Fix | Docs |
| --- | --- | --- | --- |
| Blank canvas; console mentions `SharedArrayBuffer` or `crossOriginIsolated` | No isolation headers | The null3D Vite plugin, or set COOP `same-origin` and COEP `require-corp` on the host. Where the page embeds frames from another site that you cannot change, send `Document-Isolation-Policy: isolate-and-credentialless` in place of the two; Chrome desktop 137+ and Android 146+ isolate the page, while Firefox and Safari ignore it. Safari does not support COEP `credentialless`, so use `require-corp` where Safari must run threaded | `getting-started/hosting` |
| The production build's worker files are tens of MB each, or Vite warns that workers do not build as ES modules | The build runs without the null3D Vite plugin, or another setting replaced its worker format | Add the plugin to `vite.config.ts`, and leave `worker.format` unset | `getting-started/install` |
| In an Electron app, the window stays blank, `engine.capabilities.threaded` is `false`, or `createEngine` rejects with E1405 or E1406 | The app opens the page from `file://`, which cannot be isolated, or its custom scheme lacks a privilege. A Chromium switch that turns on `SharedArrayBuffer` leaves `crossOriginIsolated` `false` | Serve the build from a custom scheme with `protocol.handle`, privileged as `standard`, `secure` and `supportFetchAPI`, and send COOP `same-origin` and COEP `require-corp` on each response | `guides/electron` |
| Offline, the engine runs single-threaded, or a development build warns that a service worker controls a page that is not isolated | The service worker answers the page without its COOP and COEP headers | Cache the page's own response with `cache.addAll`, which keeps the headers, or copy them into the response the worker makes | `guides/offline-play` |
| Offline, the start or a feature's first use fails to download a file | The service worker caches no copy of that feature's files | Cache the `start` group and each feature that the game uses from `null3d-files.json` | `guides/offline-play` |
| A repeat visit transcodes its KTX2 files again, or `assets.cache` misses what the last visit stored | A private window, a page outside a secure context, `?derived-cache=off`, a new `version` in `assets.cache`, a page that cleared the origin's storage, or Safari's deletion after seven days without a visit | Expect misses: make the data on every miss. A game that must keep its data can ask for `navigator.storage.persist()` | `api/assets` |
| Blank canvas; console shows CORS errors for models or textures | Assets from another origin without CORS or CORP headers | Serve them with `Access-Control-Allow-Origin` or `Cross-Origin-Resource-Policy` | `getting-started/hosting` |
| In Chrome, a repeat visit's `load.coreMs` from `engine.measure()` stays as long as a first visit's, though the core comes from the HTTP cache | The host sends the `.wasm` files with another `Content-Type`, with a parameter after `application/wasm`, or with `no-store`, so Chrome keeps no compiled code for them. Chrome also writes the code only after a visit has run a few seconds, and Chrome 156 and earlier rarely write it | Send `Content-Type: application/wasm` with nothing after it, and headers that let the browser keep the file. Test the repeat visit after a first visit that ran the scene for several seconds, in Chrome 157 or later | `getting-started/hosting` |
| E1422 or E1423 at the start, with the build's files on a CDN | The policy lacks `blob:` or the CDN in `worker-src`, or the CDN in `connect-src`, or the CDN sends no CORS header | Add the policy items and `Access-Control-Allow-Origin` on every build file; `Cross-Origin-Resource-Policy` alone does not serve | `getting-started/hosting` |
| Canvas works, nothing visible | No active camera, camera inside an object, or objects outside near and far | `scene.setActiveCamera`; check positions with `debug.axes`; widen near and far | `api/cameras` |
| Objects draw black | No light reaches them: standard materials need a directional or ambient light | `scene.createDirectionalLight` and `scene.createAmbientLight`; check that the lights share a layer with the camera | `api/lights` |
| A mesh draws black on a light-mapped page, or the console shows W1446 | No light path reaches it. A metal takes nothing from a light map, a material with `envIntensity: 0` takes nothing from the environment, and a dielectric with `environmentDiffuse: false` takes nothing from the environment or the probe grid | Read `await scene.lightingReport()`: its `meshes` list each mesh's paths. Give a metal an environment or a reflection probe, or the mesh a scene light or an emissive or unlit material. In tests, set `lightingCheck: 'error'` | `api/scene` |
| A light map lands in the wrong place on one mesh, or the console shows W1443 | The map reads the second set of texture coordinates, and the mesh has only one set, so it reads its first set there | Export the mesh with its light map coordinates, or load the map with `uvSet: 0` when the bake used the first set | `api/scene` |
| A curved or double-sided surface shows rings or speckles of shadow near a spot or point light, or the console shows W1447 | The light stands within 1 world unit of a large surface that receives shadows, measured to the mesh's world bounds, so its tile's texels are too coarse there for the bias, and the surface shadows itself. A light inside those bounds is not named | Check with `?view=shadows-local`, which shows the local lights' shadow coverage alone. Raise the light's `bias` and `normalBias`, or move the light further from the surface | `concepts/shadows`, `api/debug` |
| Parts of a custom material draw black | The shader computes NaN there, such as from `normalize` of a zero vector or `pow` of a negative number | Guard the math; the engine draws NaN as black, so it cannot spread through bloom | `guides/debugging` |
| A baked light map draws hard black rectangles, and changing the scene lights does nothing | The radiance holds zero texels there, or the light map coordinates sample the unlit space. A stale or downward direction no longer draws black: it lights the relief from the wrong side | Check with `?view=lightmap-zero` and `?lightmaps=off`; inspect the payload with the light map inspector (`tests/pages/lightmap-inspector.html`), and re-bake or re-pack the light map coordinates | `guides/baked-light-data`, `api/debug` |
| A light-mapped surface has patches a few sRGB steps dark that draw black at the venue's light | The radiance is near-black there, below about 0.0023 linear, or at the byte-8 floor, about 0.0024, which a dim exposure still draws black: a legitimate dark bake, not a zero fault | Check `?view=lightmap`, the near-black and byte-8 shares in `assets lightmap-report`, and `debug.probePixel`'s `flooredRadiance`; lift the texels with `lightMapMinRadiance` in the same units, or re-bake the darkest charts. Give the report `--min-radiance` the venue's calibrated line | `guides/baked-light-data` |
| A lit surface is much darker than its neighbours under baked light | Shading is painted into the base color map, so the map and the bake darken the surface twice | `assets texture-audit` prints the dark island share; a share above 0.2 adds a note, and `--fail-dark-share` gates it | `cli/null3d` |
| A light-mapped metal draws black indoors | A light map lights only the diffuse color, and a metal has none; with `envIntensity: 0` it also loses every reflection | Check with `?metal-env=on`, which lifts every metal to the environment's full light: if the metal lights up, this is the cause. Keep the metal at `envIntensity: 1`, put a reflection probe over the room, and give the light-mapped surfaces `environmentDiffuse: false` | `guides/baked-light-data#indoor-metals` |
| An object does not move, or a development build logs E1110 | A static object's values changed without a setter | The setter, or `dynamic: true` | `concepts/static-dynamic` |
| A row of an instance, sprite or point batch does not move, or a development build logs E1110 naming a row | A static batch's row written without `markDirty` | `markDirty(start, count)`, or `dynamic: true` on the batch | `concepts/static-dynamic` |
| Error: stale handle | The object was destroyed earlier | Drop your reference when you destroy; check the frame number in the message | `concepts/handles` |
| Colors too dark or washed out | Texture color space | `'srgb'` for color maps, `'linear'` for data maps | `concepts/color-management` |
| A video surface shows its material's color and no picture | The video never played, an element that `display: none` hides gives no frame in some browsers, the two names differ, or the video's origin sent no CORS headers | Play it muted or from a click; keep the element in the layout out of sight; give `engine.registerVideo` and `textures.fromVideo` the same name; set `crossOrigin = 'anonymous'` and send CORS headers | `guides/video-textures` |
| Lighting much brighter or darker than expected | Light units (candela and lux) or exposure | Retune intensities; check `post.set({ exposure })` | `concepts/lighting` |
| The background differs from the page's CSS color | Exposure and tone mapping change the background too | `post.set({ toneMapping: 'none' })`, or `createEngine({ transparent: true })` over a CSS background. A see-through canvas makes the browser blend it over the page in every frame, and a still view keeps drawing | `concepts/color-management` |
| Shadows missing | A light or object not casting, a receiver not receiving, or out of range; a caster on a layer that the light lacks; a spot or point light without a tile, past the preset's `shadowTiles`; point lights on a preset without `pointLightShadows` | `castShadows` on light and caster, `receiveShadows` on the receiver, the caster's layer in the light's `layers`, `shadowTiles`, `pointLightShadows` | `concepts/shadows`, `concepts/render-layers` |
| A light shines through a wall or a floor, or a wall vanishes when the camera goes behind it | The wall is a flat plane whose material draws one side. Its back is culled, and shadow maps hold only the faces that point away from the light, so it casts nothing while it faces the light | A thin box in place of the plane, with `castShadows` on the wall and the light; `doubleSided: true` on the plane works too, but can show faint lines of its own shadow. Limit the orbit controls with `minAzimuthAngle`, `maxAzimuthAngle`, `minPolarAngle` and `maxPolarAngle` | `concepts/shadows`, `api/controls` |
| The whole scene goes dark in one frame and bright again in one frame while a shadowed light moves through an object | The light passes inside a closed mesh that casts shadows. Its shadow views then meet the mesh's inner faces in every direction, and a `diffuseTransmission` material still casts its whole shape | Keep the light out of every closed caster (close outside a one-sided caster is safe); give a lantern's shell or its lamp no `castShadows` | `concepts/shadows` |
| Shadows vanish as the camera zooms out, and come back as it zooms in | A fixed shadow `distance` that the whole subject leaves at once | `distance: 'auto'`, or set the distance each frame from the camera's distance to the subject, on steps that hold | `concepts/shadows` |
| The sun's shadows and the light shafts in the fog stand still, then jump, every few frames as the time of day moves | The sketch rounds the hour, or calls `timeOfDay` and sets the sun only when the hour has moved on a few minutes | Move the hour in every frame and fill one object: `const day = emptyTimeOfDay()` once, then `timeOfDay(hour, options, day)` and set the sun from `day` each frame | `concepts/environment` |
| The clouds jump across the sky when the sketch changes their speed | The sky moves the clouds by `time` times `cloudSpeed`, so a new `cloudSpeed` moves them by the change times all the time so far | Keep `cloudSpeed` fixed, and give `time` a clock of the sketch's own: each frame adds `dt` times the speed factor | `api/environment` |
| A wall in full sun is dark or striped | Two sheets lie back to back in one plane, and the one that faces away from the sun shades the other | Build one sheet with `doubleSided: true` and `shadowSide: 'both'`, or give the wall a real thickness | `concepts/shadows` |
| Shadow acne or peter-panning | Bias | Adjust `shadow.bias` and `normalBias` in small steps | `concepts/shadows` |
| Flicker between overlapping surfaces | Z-fighting: two faces look the same way in one plane, one ending flush on the other | Separate faces that show. Overlap a frame a centimeter into its opening, or a stone into the wall, so no visible face shares a plane. Raise the near plane for far surfaces | `api/cameras` |
| A plain band of background shows below the horizon, past the land's edge | The background takes no fog at its default share, so fog cannot hide where the land ends | Set the fog's `background` to 1 to fog the sky and the background; or a ring of hills whose lowest crest stands above the highest camera position, limits on the camera, and haze sheets where a valley runs out | `concepts/environment` |
| A water surface vanishes from below, or a strip along the waterline lacks the underwater effect | The material is not double-sided; the effect tests the camera's height | `doubleSided: true` with a `frontFacing` branch; test each pixel where its line of sight leaves the near plane | `shaders/surface-functions`, `guides/custom-passes` |
| Blended objects in the wrong order | Sorting by the center of each object's bounds; surfaces that cross have no right order | `setRenderOrder`; split large blended meshes; `depthWrite: false` on surfaces that cross | `concepts/materials` |
| Works on WebGPU, broken on WebGL2 | A feature without a fallback | Check capabilities; test with `?gpu=webgl2` | `concepts/backends` |
| Shader works in Chrome, fails in Safari or Firefox | A WGSL feature or limit they lack | Follow the portable WGSL rules | `shaders/wgsl-rules` |
| A `/* wgsl */` literal fails to build, or a function it calls is not found | `${...}` in the literal, a backquote in a WGSL comment, which ends the literal, or a function from another literal | Write values in the WGSL; no backquotes in WGSL comments; copy a shared function into each literal, with a test that the copies match | `guides/custom-shaders` |
| A console warning that the browser took the GPU away, then the scene draws again | A driver reset or a GPU crash; the engine started a new device and drew the whole scene again | Nothing, unless it repeats. `gpuLosses` in `engine.measure()` counts them. Tell the player with `onGpuChange`, on the page or in the sketch. Test your page's handling with `engine.simulateGpuLoss()` | `api/engine` |
| `engine.onFailure` reports E1302 and the canvas stops changing | The GPU did not come back, or it was lost again and again, also at the lowest quality level. `error.gpu.cause` is `'too-heavy'` when one frame kept the GPU busy for a second or longer there, and `error.gpu.milliseconds` says how long | At `'too-heavy'`, give weak devices a lighter scene. Otherwise destroy the engine, put a new canvas in place of the old one and start again; lower the preset; report reproducible cases | `errors/E1302` |
| Stutter every few seconds | Garbage collection | Remove per-frame allocations | `guides/performance` |
| A frame-by-frame recording of a live page shows a one-frame jump in brightness that seems tied to the hour, the camera or another scene event | The frame-budget governor stepped the render scale: a captured frame waits for its screenshot, so frames run long in real time even on a stepped clock | Phones and tablets run it by default: turn the governor off for the capture with `quality.set({ governor: false })`, or log `quality.renderScale` beside each frame | `guides/testing`, `api/quality` |
| A first visit on a phone waits long after the downloads, and a repeat visit does not | Too many different shader programs, which the phone compiles once | Count them with `load.firstFramePipelines`, then share WGSL and option sets. Keep the techniques (`references/performance.md` section 13) | `guides/start-time#fewer-shader-programs-a-faster-start` |
| Something appears late, or a hitch when it appears | Its pipeline was building | Create it hidden, `await scene.warmUp()`, then show it | `guides/loading-screens` |
| Broken stripes on stairs, roof edges, railings or wires on a phone | The render scale left less than 1 device pixel per CSS pixel, or FXAA missed lines thinner than a pixel | `minPixelRatio: 1`, then `antialias: 'msaa'` on `createEngine`, since every preset below Ultra draws FXAA; read `engine.quality` | `concepts/quality-presets` |
| Tab reloads or crashes on a phone | Memory limit | Fewer and smaller assets, and textures destroyed when unused. The next start runs one preset lower (`engine.mode.crashedStarts`) | `guides/phones` |
| A replaying engine's scan refuses a game's simulation that imports null3D's math: `Math.sin`, `Math.cos`, `Math.acos`, `Math.exp`, `Math.random`, `**`, `Atomics`, `document`, `navigator`, `requestAnimationFrame` or `FinalizationRegistry`, or `Could not resolve` for a shader module | The simulation imports `@null3d/engine`, whose bundle holds the engine's page code and the helpers that use the browser's `Math` | Import the exact helpers from `@null3d/engine/math/vec3`, `/quat`, `/mat4` and `/math`, and build the angle helpers with `createMath` on an exact math library. Draw random numbers from the simulation's own generator | `guides/deterministic-simulation` |
| A development build warns `null3D: ctx.input was read, but the page started the engine with input: false`, or names an object's pointer event handler or `@null3d/controls` | The page turned the engine's input off, so the sketch hears no key, pointer or pad, and controls and object events never fire | Read the input in the code that records it, and send the sketch the state it draws. Or leave out `input: false` | `api/input#input-off` |
| `InvalidStateError` from `setPointerCapture` on a page that locks the pointer itself | The page captured a pointer while the canvas held the lock, often from a flag that `pointerlockchange` had not set yet | Read `document.pointerLockElement` at each press, and take no capture while it is the canvas | `guides/deterministic-simulation` |
| `engine.requestPointerLock()` fails with E1426 | The engine was started with `input: false`, so it reads no pointer movement | Lock the canvas with `canvas.requestPointerLock()` in the code that records the input, which reads the movement. Stopping the engine leaves that lock | `api/input#input-off` |
| `document is not defined` or `window is not defined` | DOM code in `sketch.ts` | Move it to `page.ts`; send data with messages. A DOM-heavy app can run the sketch on the main thread with `sketchThread: 'main'` | `api/page`, `concepts/architecture` |
| `assets.loadGltf` rejects with E1416, or `loadTexture` with E1412, on a file that users upload | The file is broken, or passes a limit on what one file may decode to. Loaders check each file's limits before they allocate | Catch the error and tell the user; check the file in the Khronos glTF Validator; split a model that is too large | `concepts/assets` |
| Drawing stops with E1424 after a custom material, effect or tone curve appears | A file of the shader's builds (`material-*.js`, `effect-*.js` or `curve-*.js`, which `vite build` writes) did not download, or comes from another build. The engine imports such a file once more, after half a second and a console warning, before it reports E1424 | Deploy every file that `vite build` writes, from one build; let `script-src` allow them | `guides/custom-shaders` |
| `createEngine` rejects with E1410 | The sketch module did not load, at the first import or at the second, which the engine makes after a console warning: a wrong address, or an error that its top-level code threw | Pass `sketch: new URL('./sketch.ts', import.meta.url)`; fix the error that the message quotes | `errors/E1410` |
| Pointer position off by a factor | Mixing CSS pixels and render pixels | `input.pointer.x` and `y` are CSS pixels, as `ctx.engine.viewport` gives the canvas size | `api/input` |
| E1432 at the start of a sketch that imports an add-on | The add-on and the engine are at different versions, and each add-on pins the engine version it was built for | `bunx @null3d/cli upgrade`, then `bun install`, so every null3D package takes one version | `errors/E1432`, `cli/null3d` |
| E1433 at the start of a sketch that imports an add-on from another developer | The add-on declares a plugin interface range that this engine's interface is outside | Install the add-on release that matches the engine's plugin interface, or run the engine version that the add-on declares | `errors/E1433`, `api/engine` |
| E1438 at the start, or a page that dies with E1404 at a bound texture | Two engine builds met: a dependency cache served an older `@null3d` package, or a worker runs another build | Install every `@null3d` package at one version, delete `node_modules/.vite` and `node_modules/.cache/null3d-shaders`, and restart. A deployed build needs a rebuild and a host cache purge. Retry a failed start once after E1404 only | `errors/E1438`, `errors/E1404`, `guides/debugging` |

## 9. Before you ship

Work through this list before a release, on the production build (`bunx vite build`, then `bunx vite preview`), not the dev server. A production build ignores URL switches. For the items that use `?gpu=` or `?preset=`, build once with the Vite plugin's `urlSwitches: true`, or pass the `gpu` and `preset` options to `createEngine`.

Rendering:

- The page renders with `?gpu=webgpu` and with `?gpu=webgl2`, and the console and network are clean ([Check the console and the network](#check-the-console-and-the-network)).
- The image stays right after a window resize, at phone width, and at a pixel ratio of 3. Where the scene follows the page's color theme, it stays right after a change of theme too.
- On a real phone, a ten-minute run holds its frame rate as the phone warms up (`guides/phones`).
- Run the scene where it misses its frame rate, such as at a heavier `?preset=` than the device starts at. Then `quality.renderScale` and `quality.governor.steps` fall to their lowest and climb back. No frame stays black or stuck, and your `quality.onChange` handlers run both ways.
- A scene with more than 1,048,576 objects and instance rows ran on the smallest devices your users have, on both GPU paths. On WebGPU every device draws 2,097,152. On WebGL2 a device whose textures reach only 2,048 pixels draws 1,048,576. The limit of each device is in `engine.capabilities.maxInstances`.

Devices (`guides/choose-devices`):

- The game ran for ten minutes on each device that the claim rests on, with no switch in the address and with the site's data cleared before the first run. For a store, the runs are of the app itself, not of the web page. One of them is the phone with the least memory that the game supports.
- Each run is written down: the model code, the memory, the system, the browser, the GPU path, the level, the frame rates of the first and the last minute, the versions, and how the run ended.
- "Works" means that a person can play it: the last minute holds the lowest frame rate that the game accepts. A game that only stays open does not work there.
- A short run, a lost connection and a device that nobody tested are "not known". Never write them as "works" or "fails", and never invent a run. Ask the user for the runs that you cannot make.
- A rule for a lowest memory needs a device that the system closed for memory, and one with more memory that worked, both at the same level and the same versions. Write such a rule only when the small phone also closes at the Low level. `adb shell dumpsys activity exit-info <package>` gives the reasons of the last ends; take the one with the time of the run. `LOW_MEMORY` proves it. On Android 17, `MEMORY_LIMITER`, or `OTHER` with `MemoryLimiter:AnonSwap` in its description, means that the game went over the share that the phone gives one app: make the game smaller first. Signal 9 is a "perhaps". An engine error is a report to null3D, not a reason to exclude.
- On Google Play, set such a rule at a limit between Google's memory classes. Do not exclude a whole chip. In the App Store, a needed capability must be in the first release, because an update can only relax it.
- A settings menu lets the player change the level (`cookbook/index`, "A quality menu for the player").
- The page shows its own message for E1301, E1303 and E1306.

Startup:

- The Vite plugin's `shaders.list` names a list of the shader permutation words that the pages draw with. `bunx @null3d/cli shaders record` wrote it after the last change of the scenes. The browser tests pass against the production build with it. Without one, the build copies the engine's whole shader set and warns with its size. An app that gets its content while it runs, such as user uploads, ships without a list. No recording sees its words (`guides/shader-builds`, "When to ship the full set").
- A live recording follows every residency group that its page names. It waits for the group to be resident and for no pipeline to build, so a model that streams in after the first frame is in the list. A held page draws one frame, and the recorder warns about the groups that frame could not make resident (`cli/null3d`, `shaders record`).
- A build can ship one GPU path, through the plugin's `shaders.gpuPaths`. Its browser tests pass on that path, and a page on a device without it fails with E1308 by design. The dev server warns when a page draws the path that a build drops (`guides/shader-builds`, "Ship a subset of the GPU paths").
- The host sends the isolation headers, sends each `.wasm` file as `Content-Type: application/wasm`, and lets browsers keep the hashed files under `assets/` (`getting-started/hosting`).
- An Electron app serves the build from a custom scheme with the two isolation headers, not from `file://`, and `engine.capabilities.threaded` is `true` in the packaged app (`guides/electron`).
- A page that Vite does not build, such as one of Gatsby, Next.js or a CMS, needs the tags of the build's `head` list. The list is in `null3d-files.json`, and the tags go in the page's HTML. In the network panel, the core's request then starts before the entry runs (`guides/existing-websites`).
- With the build's files on a CDN, the CDN sends `Access-Control-Allow-Origin` on every file, and the page's policy allows `blob:` workers and the CDN (`getting-started/hosting`). The engine needs no `'unsafe-eval'`.
- A game that plays offline caches the files of `null3d-files.json` in its own service worker: the `start` group and each feature that it uses or lists in `preload`. A preset can draw a feature that the sketch never asks for: High and Ultra draw screen-space bounce light, whose steps read `'ao'`'s and `'color_copy'`'s shaders from the first frame. WebGPU's High and Ultra also read `'occlusion'`'s for GPU occlusion culling, so cache those on those presets. A game that calls `post.addEffect` caches `'effect_groups'` too. A reload with the network off starts with `crossOriginIsolated` true (`guides/offline-play`).
- A cold load on Chrome's Slow 4G profile, with the cache off, reaches `engine.firstFrame` in a time you accept, and so does `bunx @null3d/cli bench start --profile phone-20`. The loading screen stays up until then. A content page shows its text and stills instead (`references/content-pages.md`).
- `engine.measure(5)` reports no long tasks on the page's thread (`mainThread`) while the engine starts. A page control that you click then answers within a few milliseconds.
- A first visit and a repeat visit are both timed, as `references/performance.md` section 11 says.

Lifetime:

- In a single-page app, leaving the view and coming back uses `engine.detach()` and `engine.attach()`. After `attach`, `measure` reports `rebuilds` and `pipelines` at zero.
- Leaving the page during the start cancels it through the `signal` option, with no error in the console.
- After `destroy`, a new engine starts cleanly, and the page's memory falls back.
- After a deploy, the cache of generated data holds no entries of the old build (`references/performance.md`, section 12).
- Back from another site, the page either comes back from the back/forward cache and draws, or loads again cleanly, with no error in the console.

Failures:

- The page says something useful with JavaScript off, and when the start fails. Point `sketch` at a missing file to force a failure.
- The page handles `engine.onFailure`. Try it with `engine.simulateGpuLoss()`: the scene comes back on a new device. A texture whose texels the engine freed draws with its color alone, so check your maps too. Give a texture from `textures.fromData` a `remake` function that returns its data again. `keepTextureCopies` keeps a copy on any device, and phones and tablets keep one by default.
- A batch too large for engine memory fails with E1109 in development, not on the user's phone. Size batches for the rows they use.

Accessibility:

- The canvas's markup matches its purpose, keyboard users can do what pointer users can, and decorative motion stops under reduced motion (`guides/accessibility`).
- A scene that moves on its own for longer than five seconds has a pause control.

For a product or marketing page, also work through the checks in `references/content-pages.md`.
