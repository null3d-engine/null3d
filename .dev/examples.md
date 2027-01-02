# Examples

The demos in `examples/` serve two readers. A developer who clones this repository runs them against the packages of the clone. The null3D website shows them on its demo pages, built against the packages from npm. This guide says how one folder serves both, and which files a demo may load. It also holds the owner's decisions on the examples.

## Layout

| Path | Contents |
| --- | --- |
| `examples/demos.ts` | The list of demos and their groups, in `DEMO_GROUPS` order. Each entry names its group and its sketch, with a literal `new URL('./<name>/sketch.ts', import.meta.url)`, and says why the demo loads files, when it does |
| `examples/lib/run.ts` | `startDemo`, which starts a demo on a canvas that the page gives it, shows its labels in a layer that the page gives it, puts a page backdrop under a demo that asks for one, and shows the stats overlay |
| `examples/lib/source.ts` | `sourceUrl`, the GitHub address of a demo's code, for a "View code" link ([below](#the-link-to-a-demos-code)) |
| `examples/index.html`, `examples/index.ts` | The examples page of a clone: a sidebar of the demos by group, and a panel that runs the demo that `?demo=<name>` names ([below](#the-examples-page-of-a-clone)) |
| `examples/<name>/sketch.ts` | One demo, under 150 lines. The sketch shows the feature |
| `examples/<name>/<scenery>.ts` | A demo's scenery, when the look bar needs more code than the sketch's 150 lines leave. The sketch imports it from the same folder, such as the particles demo's `glade.ts` ([D-142](decisions/D-142-more-techniques-before-1-0.md#other-rulings)). The sketch keeps the feature's own calls, and the sibling holds the scenery they are placed on. The decals demo's sketch places its road paint and puddles, and `marks.ts` wears its house fronts |
| `examples/lib/decal-textures.ts` | The decal images made in code that the decals demo and the image test's decals sketch both draw. Both read the one copy, so a change of a pattern shows in each. A change of the demo's look then does not read as an engine fault |
| `examples/showcase/<name>/` | One showcase scene: its `sketch.ts` and the modules that it imports, with no line limit ([Showcase scenes](#showcase-scenes)) |
| `examples/lib/stage.ts`, `examples/lib/procedural.ts` | The showcase scenes' moods, and their generators of detail: seeded noise, texture sets from numbers, terrain and rocks |
| `examples/lib/interact.ts` | `interact`, which gives a demo's camera orbit controls and lets the pointer steer the demo ([Always-on interaction](#always-on-interaction)) |
| `examples/lib/trees.ts` | Trees made in code at four levels of detail: firs from one surface formula, and the bark and needle texture. The atmosphere and contact shadows demos draw them |
| `examples/lib/land.ts` | Land made in code as rings that widen with distance, fine under the camera and coarse at the horizon. A demo gives each point's height and color. The sound demo stands on it |
| `examples/lib/pinewood.ts` | The pine wood that the levels of detail and the impostors demos share: umbrella pines, holm oaks and cypresses with their far cards, the hills, the track, the forest floor and the camera's flight |
| `examples/lib/soft-ground.ts`, `fire.ts` | Fresh snow and dry sand that take the marks of the ground marks add-on; and a wood fire with its flames, embers and light |
| `examples/lib/map-frame.wgsl` | The WGSL that a demo's own shader reads a normal map with on a mesh without tangents: the directions in which the texture coordinates grow, true on every GPU path and for a mirrored texture |
| `examples/lib/sway.ts` | The plants' material that the demos share, whose vertices bend in the wind add-on's field. It reads the field at each copy's root and fades out by the sway distance. Each vertex's weight comes from its height or from its second texture coordinates |
| `examples/vegetation-wind/planting.ts` | The wind demo's scenery: the land, a grove of oaks, birches and beeches with its undergrowth, the far wooded hills, which stand still, and the meadow of the grass add-on |
| `examples/rooftop/town.ts`, `build.ts` | The cloth demo's scenery: the terrace, its walls, door, pots and clothes posts, the town on the hill across the valley, and the mesh builder and the textures of plaster, floor tiles and roof tiles that they share |
| `examples/impostors/forest.ts` | The impostors demo's boulders: one shape made in code, its merged cells for the middle distance and its two pictures for the far cards. The bands overlap, and each fades through the other's edge, so the rings never meet on a line |
| `examples/replay/` | The deterministic simulation demo ([below](#the-deterministic-simulation-demo)): `sim.ts`, the simulation; `session.ts`, the play without the page: the run, its log, the replay and the clock; `page.ts`, its page part, which takes the input and runs the session, and which `startDemo` loads by the demo's `pagePart`; `view.ts`, the numbers that the page sends the sketch; `court.ts`, the scenery; and `sketch.ts` |
| `examples/lib/` | Code that several demos share, such as `sampleUrl` |
| `examples/vite.build.config.ts` | The production build of the page against this checkout's packages |
| `examples/compare/comparisons.ts` | The list of comparisons with three.js ([below](#comparisons-with-threejs)) |
| `examples/compare/listing.ts` | Each comparison's name and title, which a page lists without loading the comparisons' scenes |
| `examples/compare/<name>/` | One comparison: `scene.ts`, the description that both engines draw, `sketch.ts`, the null3D half, and `three.ts`, the three.js half |
| `examples/lib/compare.ts`, `ramp.ts` | `startComparison`, `rampComparison` and the ramp's logic, which any page lays out its own way |
| `examples/lib/walkthrough.ts` | The guided walkthrough's state machine and its summary, with no engine imports, and the session's copy of each ramp ([The guided walkthrough](#the-guided-walkthrough)) |
| `examples/lib/compare-scene.ts` | What the comparison scenes share, with no engine imports: the fixed-step clock, meshes, textures made in code and the grading table |
| `examples/lib/three-worker.ts`, `stats-three.ts` | The three.js half's worker, and its stats meter in the engine's panel |
| `examples/compare-page.ts` | The comparison panel of the clone's examples page |

The image tests, the device plans and the page tests read `examples/demos.ts`, and find each demo's sketch with `sketchPath` from it ([Image tests](image-tests.md)). A folder under `examples/` or `examples/showcase/` that holds a `sketch.ts` must be a demo in the list.

## Two builds from one folder

The examples page links only by relative addresses, and each demo's entry names its sketch with a literal address. The null3D Vite plugin ships a sketch when it finds `new URL('./x.ts', import.meta.url)` in a module, so a production build of the page holds every sketch, under any address prefix. A sketch address that code builds at run time, such as one from `location.origin`, does not ship. A page may put its own switches on a sketch's address. A query that ends in a dotted word, such as `render-scale=0.333`, would otherwise make Vite read that word as the module's extension and parse a TypeScript sketch as JavaScript; the null3D Vite plugin's middleware adds `null3d-query=1` after such a query on the dev and preview servers, so the file's own extension decides and the sketch reads its switches unchanged.

### From a clone

- `bun run dev` serves the page at `/examples/` with the other test and benchmark pages, over HTTPS on port 5174 by default. A secure origin is what makes WebGPU, and so the High and Ultra presets, available. A demo served over plain HTTP on a network address silently falls back to WebGL2 at Medium. Open `https://localhost:5174/examples/`. On a second machine, open `https://<mac>.local:5174/examples/` and accept the local certificate warning. `bun run dev-cert` makes the certificate; without one the server stops and names that command. `NULL3D_HTTPS=0 bun run dev` serves plain HTTP on port 5173 for a loopback-only run.
- `bun run examples:build` builds the page and every demo into `target/examples/`, against this checkout's packages, with the engine's address switches on. The page registers no service worker, so the demos keep no offline cache. A worker that caches every file of the build's list sends about 1,570 requests and 820 MB over the same connections as a demo's start. The build carries `examples/public/sw.js` for browsers that still hold a registered worker at that address. A browser keeps such a worker until a new script at the address replaces it, and it fetches the script again when a visit starts. This script deletes the caches named `null3d-demos-*` and unregisters itself. The command `bun run examples:preview` serves that build over HTTPS on port 5173, with the isolation headers and the sample files. The same rule, reason and opt-out apply. It reads the certificate that `bun run dev-cert` writes at the repository's root. Run `bun run build` first, for the WebAssembly files.
- The demos that load files need `bun run samples:fetch` once on a new machine ([Sample content](sample-content.md)).
- After a merge that changes the shaders, a merge and a core rebuild, clear `node_modules/.vite` and `node_modules/.cache/null3d-shaders` and restart the server with `--force`. Vite's `--force` does not clear the plugin's cache of compiled custom materials. An entry compiled against an older frame group keeps its old binding declarations, and a material then fails to build its pipeline with E1404 even though its source is right. The plugin stops a start whose own version and the installed engine's differ, and its message names both folders to delete.

### On the website

The website's repository holds this repository as a git submodule, pinned to the release tag that matches the `@null3d/engine` version it installs. Its build:

1. Installs `@null3d/engine`, `@null3d/controls` and `@null3d/vite-plugin` from npm. It installs `three`, for the comparisons, and `@clockwork2/engine`, the deterministic simulation demo's exact math library, at the versions that `examples/package.json` pins. It never lists the submodule as a workspace, whose `workspace:*` versions would break.
2. Shows the demos in its own layout. Its pages import `examples/demos.ts`, the list of demos with their groups, titles, scenes, summaries, controls and sketches, and `startDemo` from `examples/lib/run.ts`. A page shows each demo's `scene` after its title, as in "Instancing · 100,000 columns". It marks a demo with an `assets` field as one that loads files. It links each demo to its code with `sourceUrl` from `examples/lib/source.ts`, at the release tag that it builds from. It shows the comparisons from `examples/compare/comparisons.ts` with `startComparison` from `examples/lib/compare.ts`. The website owns the canvas, the text and the styles; the examples page of this repository is not part of it. Code that every layout needs, such as how a demo starts, its labels and its stats overlay, belongs in `examples/lib/`, not in `examples/index.ts`.
3. Builds its pages with `null3d()` from the plugin, `base: './'`, and `resolve.dedupe` for `@null3d/engine` and `@null3d/controls`. The dedupe matters when the submodule has its own `node_modules`: its workspace links point at packages whose built files are missing. It passes `shaders: { modules: [...] }` with the WGSL files the demos share, relative to the Vite root: `examples/lib/map-frame.wgsl` and `examples/showcase/creek/ripple-light.wgsl` in the submodule. Each entry of the list names its sketch with a literal address, so the build ships every sketch that the website imports.
4. Sets the environment variable `VITE_NULL3D_SAMPLES_BASE` to the folder of the sample files, such as `./samples/`, and copies them there with `copyNamedSamples` from `tools/lib/samples.ts`, which copies every file that the demos name.
5. Sends the isolation headers, for example with a Cloudflare Pages `_headers` file, as [hosting](../docs/getting-started/hosting.md) says.

The website's gallery plays a four-second clip of each demo on its card, which that repository's `clips` script records. A demo that this repository adds or changes records its clip again in the same change. The website's `bun run check` fails while a listed demo has no clip, and CI cannot record one because it has no GPU, so the recording is a manual local step.

A live comparison (`runComparison` in `examples/compare-page.ts`) moves between its own addresses, for an engine switch or a walkthrough step, with `location.replace`. So one run is one history entry, and the browser's Back leaves the run in one step. The website's close button depends on it. It returns to the comparison's page with one Back, and the next Back reaches the gallery. `examples/compare/history.test.ts` fails when the page adds a history entry.

Until the first npm release, the website builds the engine from the submodule instead: `bun install` and `bun run build` in the submodule, then the same config with the repository's `sourceResolve`.

`bun run test:packages` checks this path in CI. Once its fresh project has passed the `test` command and built for production, it copies `examples/` into the project, where a submodule would sit. Beside it, it writes a page of its own layout that imports only the list and `startDemo`, and builds that page against the packed tarballs, with `VITE_NULL3D_SAMPLES_BASE` set. That build runs while the production build's start checks do, or in a job of its own in CI. Then the instances and security camera demos must start from the build, and so must Factory in each engine. Those make their content in code, so the check needs no sample files.

## The examples page of a clone

The examples page is the clone's own layout of the demos. The website has a layout of its own and does not use this page.

- In a wide window, a sidebar at the left lists the demos by group. The groups come in the order of `DEMO_GROUPS` in `examples/demos.ts`, and a group with no demos does not show. Each link gives the demo's title and its scene, and a small "loads files" tag marks a demo with an `assets` field. The panel at the right runs the demo that `?demo=<name>` names. Its canvas fills the panel. A compact chip at the top left gives the demo's title, and pressing it opens the demo's about sheet (the title, its scene, its summary, its code link and its credits). The sheet is a centered dialog on a mouse and a bottom sheet on a finger; it scrolls inside, closes by its button, Escape or a press beside it, and keeps the focus inside while it is open. The scene under it never moves.
- In a window narrower than 768 CSS pixels, the sidebar is a drawer. A menu button in a bar at the top opens it. The drawer slides in below the bar, so the same button closes it. Escape, a tap beside the drawer and a pick close it too. The chip stays small there, to leave the canvas clear.
- Without `?demo=`, the panel shows a short welcome and starts no engine. A page that ran a demo at once would start an engine on every visit, before the reader picks one.
- The about sheet's "View code" opens the demo's code on the main branch in a new tab.
- The sidebar is a `nav` landmark, and the running demo's link has `aria-current="page"`. The menu button reports the drawer's state with `aria-expanded`. Opening the drawer moves the focus to the running demo's link and makes the panel inert. Closing it with Escape or a tap beside it returns the focus to the button.

### The link to a demo's code

`sourceUrl(demo, ref)` gives the GitHub address of a demo's code at a branch or a tag, and `ref` is `main` when a page names none. The clone's page names none. The website names the release tag that it builds from, so its link shows the code that it runs.

- A demo of one file links to that file: `blob/<ref>/examples/<name>/sketch.ts`. Most feature demos are one sketch, so the reader lands on the code at once.
- A demo of several files links to its folder: `tree/<ref>/examples/<path>/`. One file would show only part of the demo, and the folder lists every part. Such a demo sets its `code` field to its folder, with a slash at the end, such as `showcase/creek/`. A feature demo with its scenery in a file of its own does the same, such as `shader-inputs/`. A demo of one file outside `<name>/sketch.ts` sets `code` to that file.

The address comes from the demo's entry, not from its `sketch` field. A build gives each sketch a hashed address of its own. `REPOSITORY_URL` in the same module holds the repository's address. A unit test checks it against the `repository` field of the root `package.json`.

### Each pick is a new page

Each link loads `?demo=<name>` as a new page. The page does not swap engines in place. A new page drops the last engine with its workers and its shared memory. Safari reserves address space for the whole maximum of each engine's shared memory, and an iPad page holds about 6 engines ([D-04](decisions/D-04-memory-maximum.md)). Safari also frees a dropped memory late ([D-98](decisions/D-98-memory-pool.md)). So a page that started a new engine for each pick could fail after a few picks on an iPad. A new page also clears whatever a demo left on the page, such as its labels and its listeners.

### Engine settings of the demos

`startDemo` names no quality preset, and leaves the frame-budget governor to the engine, which runs it on phones and tablets. The engine then picks the preset for each device. It starts from the device's kind: High on a desktop, Medium on a tablet and Low on a phone. A tablet with 4 GB of memory or less starts at Low. The engine caps the preset at Medium in WebGPU's compatibility mode. Then the calibration of a first run moves the preset to the heaviest one that holds the frame rate, High at most, and keeps the result for the next visit.

A page that names a preset skips that check. A phone would then start at High, and stutter and heat until the governor stepped down. The check already gives High on desktops with a strong GPU, where the richer look matters. The `?preset=` switch still fixes a preset, to try another one.

`startDemo` shows the engine's stats overlay through the engine's `stats` option, so the examples page and the website both show it. It sits over the canvas's top-right corner, the engine's default, collapsed to its frame rate. The demo's chip sits at the top left, so the two stay apart. The examples page keeps the chip's width clear of the collapsed overlay, and hides the overlay while the phone's drawer is open. A page passes `stats: false` to leave it off. A visitor adds `?stats=off` to the address to hide it, or `?stats=open` to open the card. A click on the frame rate opens the card: each thread's CPU time and the GPU time against the target, memory, and the counts. Collapsed, the overlay costs nothing more than a page without it. While the card is open, the engine times one frame in eleven on the GPU. It also reads back the counts of the objects that the GPU culls. That costs a little GPU time and a few small objects on those frames ([D-116](decisions/D-116-stats-overlay-figures.md)). A held frame never shows the overlay, so the held frames match the image tests.

A visitor adds `?ui=off` to show the scene alone, for a screen recording on any device, a phone or a tablet included. The page passes `ui: false` to `startDemo`, which sets `data-ui="off"` on the demo's stage element, the canvas's parent. The examples page's styles hide the controls under it: the title chip with its key help, the choices, the controls HUD and its handle, the drive pad, the sound button and the toasts. The website takes those styles through its sync, and hides its own close button the same way. `startDemo` still makes every part, so the keys, the camera, the preset and the animation run as they do with the controls. The stats overlay follows `stats` alone: `?ui=off&stats=on` keeps the frame rate, and `?ui=off&stats=off` hides it. The examples page also hides its bar and its sidebar, and its stage fills the window.

A demo with an Auto camera route also reads `?at=<seconds>`: its camera starts that many seconds into the route and plays on from there, looping as usual. `routeStart` in `examples/lib/cinematic.ts` reads it, and each sketch passes it to `createCinematic` as `start`, or adds it to the time that it gives `routePosition`. Island, Creek, Skyway, the showroom and the water demo take it. A time past the loop's end wraps, and a missing or unreadable one starts at 0. The scene's own clock, such as its hour and its traffic, still starts at 0. With `?ui=off`, it records one stretch of a long route: `?demo=island&ui=off&at=124`.

In Auto, the Camera group of the controls shows a slider of the route's time, from 0:00 to the loop's end. It follows the camera about seven times a second, and a drag moves the camera to that time at once, from where the route plays on. Manual hides it. `createCinematic` adds it to the camera group itself, so every demo with a route gets it.

In hold mode the engine runs no check, and the preset follows the device's kind. The image tests do not use `startDemo`. The manifest draws each demo's sketch through the test pages, so the examples page does not change their images.

## The showcases and the presets' limits

Low, Medium and High give each scene a fixed limit on texture memory, geometry memory, shadow map memory and the canvas's pixels ([Quality presets](../docs/concepts/quality-presets.md#fixed-limits)). No showcase page draws in CI, so `tools/showcase-limits.json` keeps what each showcase takes at each of these presets, and `tools/showcase-limits.test.ts` judges the record without a drawing. The test fails when:

- a showcase takes more than a limit, or the engine cut something of it that the test does not list
- a showcase or a preset has no figures
- a file of the showcase changed since its figures, apart from its tests
- a preset's limit changed since the figures

One command measures again, on a computer with a GPU:

```sh
bun run examples:build
bun run examples:preview
bun tools/showcase-limits.ts --demo island
```

The record holds what each showcase took (`used`) and what it asked for without the limit (`asked`). `used` also counts the room that the buffers of the meshes keep to grow and the free layers of texture arrays, so set a limit from `asked`. For a model with stages, `asked` counts the next stage that waits for room, and not those after it. The tool reads the page once a second after the scene settled, so it misses a peak while the scene loads.

Only a run of the whole camera route writes the record, so `--seconds` goes with `--survey` alone. An error in the page's console ends a run without a figure, because a part of the scene can then be missing.

The test cannot see a change of the engine, of the code under `examples/lib/` or of the sample files that a showcase loads, that makes the same showcase take more. Measure the showcases again after a change of how the engine stores meshes, textures or shadow maps.

## The examples' shader list

The repository records the list of its examples with its own script, which runs the same recorder over every demo and over the null3D half of every comparison with three.js. The website ships both from this one list, so a page that the recording skips asks for words that the list lacks. A material whose shading word the list lacks draws nothing, while its shadows, which draw with another word, stay. A material that places its own vertices draws its depth prepass with its shading word too, so the engine's warning may name the prepass build. The comparisons run live at each preset on each GPU path, because a preset changes the bits that a material asks for, such as the shadows that it receives. A demo also runs live at each preset, because a visitor can switch to any preset while the page runs, and a state that is reachable only at another preset would otherwise stay out of the list. The live recorder presses every HUD button, the Lighting tab's Shadows among them: with the sun's shadows off, a material stops receiving them and asks for a word without that bit, which a held frame never draws. `tools/example-record-targets.ts` lists the pages, and its test checks that every demo and every comparison is there.

```sh
NULL3D_SHADER_PERMUTATIONS= bun run examples:build
bun run examples:preview
bun tools/shader-permutations.ts --pages demos
```

The script also writes `examples/pipeline-lists.json`: the pipelines that the first frame of each showcase builds, by the showcase, the GPU path, the device's fixed shader bits and the preset. The examples build ships that file when it is there, so a first visit builds a showcase's pipelines during the load. Without it, a first visit builds each pipeline when its command comes. A run of named `--page` or `--live` pages writes a pipeline list only to the file that `--pipelines` names, and joins the lists to the ones that the file holds; without `--pipelines` the examples' file stays as it is. The recording needs the sample content and a computer with a GPU of its own: a page whose models are missing never draws its first frame. Every page of the build downloads the whole file, so the script leaves out the small demos and the comparisons (`LISTED_SKETCHES` in `tools/example-record-targets.ts`). A custom material's entry holds the hash of its WGSL and of the shared modules that it reaches. After a change to those, its entries match nothing until the next recording ([D-551](decisions/D-551-webgl2-hidden-draws.md)).

The empty variable builds the full set, so the recording sees every word. The preview serves HTTPS on the port that `NULL3D_PORT` names, or on 5173, because a secure origin makes WebGPU, and so the High and Ultra presets, available. The script writes `examples/shader-permutations.txt`. Its `--page-root` names the address that the pages sit under: `/` for a preview of the built site, or `/examples/` for the repository's own dev server. The island's pages record with its highest walker count, a state that its controls cannot reach.

The held run of a page loads it at Low, High and Ultra on each GPU path. Low and High draw with FXAA and Ultra with MSAA ([D-556](decisions/D-556-fxaa-below-ultra.md)), so the list holds the words of both modes. Record the list again whenever the mode of a preset changes: a desktop at High otherwise asks for words that only another preset had recorded.

A recording shows the words that it has found so far on `__null3dPermutationsHeard`. It puts the answer on `__null3dPermutations` only when the drawing thread answers, and the recorder waits for the answer. Both once shared one global, so the recorder took a held frame's first streamed word for the whole answer.

Each held demo page then recorded one word, and the list kept only what the live pages reached. The island's far tree cards cast their shadow with the word `0x03000010`, which its held frames ask for at every preset. The list lacked it, so the website's island drew those cards without their shadow, and warned about the missing word.

Each demo's image test now records the words that its held frame asks for. It fails on a word that the examples' list lacks, and on a page that recorded no words at all. So a demo that gains a word fails its test until the list is recorded again.

The recorder also runs WebGPU's compatibility mode, which a device without full WebGPU draws with. That mode lacks some of WebGPU's features, so its builds ask for words of their own. The impostors demo at High, held and live, asks for `0x01080010` there and on neither other path. A recording of 210 compatibility pages on an M5 Max found that word alone. The demo tests found it first, on CI's software GPU.

`shaders verify` tests the path that it is about to check. A compatibility adapter answers only a request that names its level, so the check asks for one at that level. A device whose only adapter is a compatibility one therefore checks its compatibility words instead of skipping the path.

The shader build of a checkout takes a list too, and then compiles only those words:

```sh
NULL3D_SHADER_PERMUTATIONS=examples/shader-permutations.txt bun run build
```

Without the variable, or with it empty, `bun run build` compiles every permutation. `bun run examples:build` reads the examples' list this way. With it, the build's cache keys and its input hash include the list, so a changed list builds again.

## Procedural first

A demo makes its meshes, textures, environments and grading tables in code. It loads files for one of three reasons: loading them is what it shows, a comparison shows both engines handling the same files, or the demo shows a place. The demo's entry gives the reason in its `assets` field. `tests/lib/images.test.ts` fails when a sketch loads a file and its entry gives no reason. It also fails when an entry gives a reason and the sketch loads nothing. A sketch loads a file when it calls `sampleUrl`, an `assets.load` function, `assets.preload` or a loader of [the shared scenery](#the-shared-scenery).

The reasons are:

- Content made in code shows what the engine draws, at any scale, with no download. It keeps each demo self-contained, and the website ships no large files for it.
- Loading still needs demos of its own: developers load glTF models, HDR environments, KTX2 textures and grading tables, and a comparison with three.js must show both engines loading the same files.
- A demo of a place needs the matter of that place. Water, haze or low sun shows nothing on a bare green slope ([D-580](decisions/D-580-shared-scenery-in-place-demos.md)). Such a demo takes the scans and the models that the showcase scenes load, so the website ships no more files for it.

### The shared scenery

| File | What it gives |
| --- | --- |
| `examples/lib/scans.ts` | `loadTownScans` and `loadGardenScans` load the scanned surfaces of the Island and the Creek. `scanSurface` makes a material of one scan, laid along the world's axes, so a mesh needs no texture coordinates that fit. A moving object swims under it, so give such an object maps of its own |
| `examples/lib/flora.ts` | `loadFlora` loads the trees, shrubs and ground plants that a demo names, with materials that sway in the demo's wind |
| `examples/lib/wild.ts` | The scanned ground as a terrain's layers, mossy rocks, reeds, roots and fallen trunks made in code, and `scatter`, which places things by a seed |
| `examples/lib/objects.ts` | The Island's scanned furniture, pots and lamps |
| `examples/lib/builder.ts` | `Builder`, for walls, arches, roofs and poles |

A demo that never uses a kind of light names it in its entry's `leaveOut`. The light grid demo leaves out the four kinds it never draws, and it draws at Low on the software GPU ([D-592](decisions/D-592-small-demos-on-swiftshader.md)).

The post effects demo sets its warm and cool grades from lift, gamma and gain in code, through the grading controls. A job worker bakes each grade into a table. Tables loaded from files belong in the planned demo of asset loading.

Demos load sample files through `sampleUrl('<path>')` from `examples/lib/samples.ts`, with a string literal, so the sample check and `copyNamedSamples` find each file.

A mesh made in code gets the same levels of detail and culling as a mesh from a file ([AGENTS.md](../AGENTS.md#parity-with-threejs-and-add-on-modules), rule 15). A demo's meshes plan their levels on their own at their first draw, with the asset tool's planner, when a mesh holds 4,096 triangles or more or its copies hold 65,536 together ([D-310](decisions/D-310-runtime-levels.md)). A demo that sets levels by hand with `mesh.setLevels`, or opts a mesh out with `levels: false`, says why in a comment. A comparison scene opts its meshes out, because its three.js twin draws every mesh whole. A mesh that bends, moves its vertices in each frame, or draws lines or points keeps its full mesh. Content made in code is no reason to draw every triangle at every distance. In a desert benchmark, null3D drew 13.5 million triangles a frame where three.js's meshlet pipeline drew 1.8 million. Far copies that drew levels that were too fine caused most of the difference.

## The start's ten seconds

Every demo reaches its first frame within ten seconds of the page opening. A developer's computer
with a GPU of its own is the reference, and the engine's download and the first draw sit inside
that time (hard rule 43).
Work that the first frame does not need arrives after it, behind the loading card. The card stays
until the scene has settled, when `engine.settled` resolves: every texture holds its full chain, no
load runs, no pipeline builds, and the work that the sketch names with `ctx.engine.settleAfter` has
ended. The card stands on solid ground that hides the canvas, so the viewer never sees the scene
fill in. The card's bar counts that work after the first frame, and the stage takes
`data-scene-ready` as the card closes, for the tools that wait for a finished scene
([D-449](decisions/D-449-loading-card-waits-for-settled-scene.md)). A scene that has not settled 30
s after its first frame stays covered, with a warning in the console. A texture that stalls for
engine memory, or named work that fails, shows the drawn scene at once, with no `data-scene-ready`.
A failure after the first frame brings the card back with its error.

Measure a start with a cold browser profile at `localhost` on this machine. Record the load average
with the figure. The module cache, the assets cache and the shader cache each change the result, so a
start measured after an earlier visit says so. The loading overlay names each phase in its lane. A
counted phase moves with the work. A start whose slow step is uncounted is instrumented until the
step has a name.

No gate times a start. The same unit suite on the same tree read 176 seconds and then 221 in runs one
after the other. This machine's neighbour load alone moves a figure by a quarter. A change that adds a
demo or moves one carries its measured figure in the commit body instead. The figure names the load
average beside it, and a reader checks it.

A start has five stages: the engine's download, the engine's create, the workers, the scene's
growth, then the first frame. A measured start gives the time of each stage.

## A page backdrop under a demo

A demo whose entry sets `backdrop: true` draws over a page. `startDemo` starts the engine on a see-through canvas. It puts a light page-like surface inside the canvas's parent. It moves the labels' layer there too, so the order is the backdrop, the labels, then the canvas. The sketch sets no background, so the page shows where no object draws. A page that lays out its own demos must keep the canvas's parent positioned.

A label of such a demo can be a page of its own. Its message gives `kind: 'page'` with a `text` and a `detail`, and `startDemo` builds a small page card with a title bar and a heading. The card is styled through the DOM, so any layout shows it the same way. The card's width and height in CSS pixels are the size of its plane in the scene.

The depth-only demo shows the use. Its page is a `'world'` label, and a plane of the same size and place has `colorWrite: false`. That plane writes the page's depth and no color. The scene behind the page then never draws over it, while the glass in front shows the page through it. An opaque plane there would hide the page.

## Always-on interaction

Every demo runs by itself, and takes the user's input at any moment. There is no switch between a tour and free control. `interact(ctx, camera, options)` from `examples/lib/interact.ts` holds the shared code. It gives the demo's camera orbit controls, and it gives a demo with something to lead a point that the pointer steers. Each demo's `controls` list in `examples/demos.ts` names the keys that it reads and what each one does. It also names the pointer's part where the pointer does more than turn the camera. The demos page draws the list as key caps under the title chip on a mouse, with a small close icon floating at its top right for the visit, and as a gesture legend in the title sheet's Controls tab on a touch screen ([D-277](decisions/D-277-skyway-driving-and-traffic.md)). A demo with neither has no `controls` list. The page reads the input from the pointer's capability, `(pointer: coarse)` or `(hover: none)`, never from the window's shape or the browser's name, and it follows a device that gains or loses a pointer.

The rules:

- Every demo's camera has the orbit controls of `@null3d/controls`. The demo's own camera motion runs until the user's first camera gesture. That is a drag with any button or with one finger, the wheel, a trackpad pinch, or two fingers. A drag counts once it moves past the engine's click limit: 2 CSS pixels for a mouse, 10 for a finger. From then on, the user owns the camera for the rest of the visit, and the scene goes on moving. A demo may also give the camera the keys: `keyboard: true` gives W, A, S and D the pan, or a turn while Shift, Control or Meta is down, and R and F raise and lower the camera, at `riseSpeed` meters a second.
- The hand-over does not jump. Until the hand-over, the controls' target follows the point that the scripted camera looks at. At the hand-over frame, the controls read the camera where the script left it, and orbit that point. The scripted camera must stay inside the controls' polar and distance limits, or the first update moves it onto them. So the security camera demo places its camera inside the limit that keeps it above its target. The controls then do not lift it as they start.
- A demo with something to lead names a plane: `groundY` for a level plane, or `planeZ` for an upright plane that faces the camera. The `bounds` option keeps the point in a box. The `surfaces` option points at the scene's surfaces through a raycast first. A mouse steers by hovering with no button held, since a drag turns the camera. A finger steers by a tap, since a one-finger drag turns the camera. A click steers too.
- `steer(value)` moves the demo's scripted value toward the point, by a weight that eases from 0 to 1. The engine has no signal for a pointer that leaves the canvas. So after 3 seconds with no pointer movement, the weight eases back to 0, and the object goes back to its scripted path.
- A demo that compares two looks hangs the comparison on a key, never on the pointer or the camera. The pointer already steers and the camera already turns. Either would change the look with no intent, and a reader would take the change for a fault. The demo names the look on show in a label over the scene. Its controls HUD carries the key and the choice.
- Hold mode draws the same frame. No input reaches a held frame, and the helper then moves nothing. The controls turn the camera toward their target as they start, so the helper puts the camera back where the sketch had it. The controls' update runs only after the hand-over, or while they turn the camera by themselves. A weight of 0 gives the scripted value bit for bit. `examples/lib/interact.test.ts` checks these points, and the demos' image tests check the held frames.
- The user can look at a demo from any side. So a flat or open surface that the camera can get behind or below draws both faces, with `doubleSided: true`. These are the flat generator shapes and the island of the mesh arrays demo. They are also the grounds of the character, security camera, objects, render layers, hold mode, input and far-from-origin demos. A pan can take the camera under a ground even when the orbit limits keep it above the target.
- No two faces that point the same way share a plane, or they flicker as the view moves. A wall stands on its floor, not beside its edge, and a back wall fits between its side walls.
- A demo imports the engine, `@null3d/controls`, the add-on that it shows (`@null3d/particles`, `@null3d/terrain` and the like), the shared helpers in `../lib` (`interact`, `samples`, `procedural`, `trees`, `sway`, `progress`) and files in its own folder, and nothing else. A demo with a tour may also take the route of `cinematic`. A helper belongs in `../lib` when more than one demo uses it. Scripted motion reads `time.now`, as [Image tests](image-tests.md#the-feature-demos) asks. A camera that follows a moving object moves in `onLateUpdate`.

What the pointer steers in each demo:

| Demo | The pointer steers |
| --- | --- |
| math | The lamp that the flock circles, on the plane at the lamp's mean height, over the pad |
| character | The Knight, which walks to the pointed point. Its speed, and so its blend of clips, comes from the distance left |
| sprites-lines | The fountain. Each spark keeps the place it was born at, so the fountain does not slide |
| instances | The center of the wave |
| mesh-arrays | The crystal, which hovers over the point of the hills that a raycast finds |
| post-effects | The pink lamp, so the bloom and the shading move |
| hold-mode | A paddle that shows only while the pointer steers it, and kicks the balls on it up |
| security-camera | The security camera, which aims at the pointed point of the yard |
| generators | The shapes, which turn toward the point on a plane in front of them |
| extra-shapes | The shapes, as in the generators demo |
| vertex-updates | The glowing float, which leaves its rings where it goes |
| camera-lens | The focus, on the point of a piece or the board that a raycast finds |
| morph-flowers | The tulips near the pointed point, which open |
| input | Nothing: the keys, a gamepad and the camera gestures drive it. The right stick turns the camera before and after the hand-over |
| walk-and-fly | Nothing: the keys, the drag and the locked mouse drive first-person and fly controls |
| shader-inputs | Nothing: the camera only. A hover or a tap on a stone lights it, through the stone's `shaderId` in a uniform |
| The others | Nothing: the camera only. Picking keeps its hover and its click, and the engine gives no click after a drag of more than 2 CSS pixels |

Four demos need more than the shared rules:

- In terrain, the camera takes the keys too: W, A, S and D move it over the land and turn it with Shift, and R and F raise and lower it. The camera stays with the user after the first gesture, as in the other demos ([D-593](decisions/D-593-terrain-controls-and-lighter-shore.md)).
- In far-from-origin, orbit controls work in the camera's parent space, and assume a parent that does not turn, as `lookAt` does. So the camera rides no turning rig: the script turns the camera itself. The controls' target is the point on the tray where the camera's view meets it.
- In walk-and-fly, first-person and fly controls take the place of orbit controls, since the demo shows them. Until the first key, button, drag or touch, a scripted walk moves the camera. At the hand-over, the first-person controls take the direction that the walk looked in, so the view does not jump. Its entry sets `pointerLock`, so `startDemo` asks the browser for the pointer lock on a click. A page can ask for it only right after the user acts, and a sketch cannot ask at all. Fly controls steer by the pointer's place, which the lock holds still. So while the pointer is locked in fly mode, the sketch turns the camera by the mouse's movement.
- In large-world, the user's camera orbits a point 12 m ahead of the car. The point is on the car's line of sight, so the hand-over keeps the view. That point drives on, and the helper's `shift` moves the camera with it. The target is a plain array, which keeps 64-bit precision 6,378 km from the origin.

Why it works this way:

- The owner asked for demos that run by themselves and answer the user at once, with no switch. A switch hides the controls from a visitor who never finds it. A tour that the user cannot stop feels broken.
- The hand-over at the first gesture serves both visitors. A visitor who only watches sees the tour. A visitor who reaches for the camera gets it at once. The tour does not come back, since a camera that moves while the user looks at something is worse than one that stays.
- The controls start with the demo, not at the first gesture. Controls ignore a button that is already down when they start, so controls made at the first press would ignore the whole first drag.
- Hover steers, not a drag, because a drag already turns the camera. On a touch screen, a tap is the only gesture that a drag does not take.
- The weight eases back after an idle time because the sketch cannot see a pointer leave the canvas. Without it, the last pointed point would hold the object for the rest of the visit.

## The look of the feature demos

The owner wants feature demos that look rich, while each stays one short sketch that is easy to copy. The engine makes each part of the look cost a line or so. The parts are the generated sky with clouds and a low sun, cascade shadows and the built-in room environment. Height fog with sun glow, ambient occlusion, bloom from bright emissive surfaces, the tone curve and a vignette complete it. A small texture from `textures.fromData` adds detail where it helps. This section covers the math, instances and generators demos (M2-EX9).

| Demo | What it shows |
| --- | --- |
| math | A flock of 300 drones circles a lamp over a landing pad at dusk. Each drone has a body, two arms, four spinning rotors, a cyan tail light that blooms and a small point light of its own. The lamp is a point light that casts the crates' shadows. The floor's texture is concrete grain with painted lines |
| instances | 100,489 columns (317 on each side) in one batch at golden hour, and 10,201 on the Low preset of phones, with 30,000 to 100,000 hover cars streaming along the sky lanes above them, from the traffic-lanes add-on. The sky lights the columns through `assets.skyEnvironment()`. A lamp, which blooms, hovers over the center of the wave and lights the columns around it |
| generators | The nine shapes in polished, gold and brushed metal, plastic, a tile texture that shows each shape's texture coordinates, and a ring that blooms, over a tiled terrace at golden hour |

The rules that these demos follow, and why:

- The instances demo's columns cast and receive no shadows and carry no row colors. It gets its depth from the low sun, the sky's light, the lamp, ambient occlusion and fog.
- They leave the count of shadow cascades to the preset: 2 on Low, 3 on Medium and High, and 4 on Ultra. They set only the shadow distance. A light that names 4 cascades draws 4 on a phone too.
- Point lights cast shadows only on the presets with `pointLightShadows`, High and Ultra. WebGPU's compatibility mode runs at most Medium. There, and on Low and Medium, the math demo's lamp lights the pad, but casts no shadows.
- Strong ambient and environment light fill in the lamp's shadows. So the math demo keeps its fill light low and its lamp and floor bright, and the crates' shadows show.
- The owner asked for drones that fly at varying speeds, so that the chase moves as a lively whole. Each drone follows the lamp's path at a lag of its own, up to 1.6 s. It circles that point on a ring of its own, 1.8 to 4.2 m out. Its orbit speed differs from its neighbors' and wobbles a little. So the flock stretches into a stream after each turn of the lamp: the drones with short lags cut in, and the long ones trail. The rings keep the drones apart, and the slots spread over them by the golden angle. One shared lag would crowd the drones together on each turn of the path. Fixed slots in one turning ring keep the spacing, but move the flock as one block. Each drone is four instance batches' rows: a body, two crossed arms, four rotors and a tail light.
- The lamp stays in view. No drone comes within 1.6 m of the lamp: one that would is pushed out to that distance. The rings fly lower than the lamp, so the default camera looks over the flock at it. On the lamp's near side, a drone comes no closer than 1.3 m to the line from the lamp to the camera. One whose slot falls there steps sideways out of it. The camera's place is an input, so this holds while the user orbits, and a held frame stays exact.
- Each drone carries a point light of 2 m range. The engine lists at most 128 lights in a cluster. With a range of 3.5 m, the clusters under the flock would hold more than that. They would drop lights, and the pad would show square patches of light. A flock that flies low and lights of 2 m keep each cluster to an estimated 30 to 70 lights. The held frames show no patches. With the 300 lights, a Mac draws at 120 fps on both GPU paths.
- The fog does not cover the sky. A ground 40 m across ends well below the horizon, and a band of the sky's dark lower part shows between them. So each ground reaches 5 km from the camera, as does the camera's far plane, and ends a pixel or two under the horizon. Each fog color matches the sky just above the horizon in the held frame, so the far ground fades into the sky. The colors come from samples of the held frames: the generators' sky there is pinkish gray, and the math demo's sky almost black.
- Motion comes from `time.now` ([Image tests](image-tests.md#the-feature-demos)). A drone that moves a share of the way to its goal in each frame adds up the frame steps. So each drone's scripted place is a function of the time. It is the lamp's path at the drone's lag, plus its slot on its ring. Its places 100 ms before and after give its heading, its forward lean with its own speed and its bank into the turn.
- While the pointer steers, each drone eases toward the pointed point at a rate of its own. The rate falls from 6 to 1.2 a second as its lag grows. So a sudden move of the lamp sends a ripple through the flock. Each drone keeps its steering weight and its point in arrays, the only state of the demo. With no input both stay exactly 0, so the scripted path and the held frames do not change.
- The instances demo writes each row's place across the field once, in the setup, since only the heights change. In each frame it works out the part of the height that depends only on the column once per column, not once per row.
- The instances demo must not read too dark. It takes golden hour from `timeOfDay`, and the sky's own light from `assets.skyEnvironment()`, with the helper's ambient light and a third more exposure. Its columns are less metallic, so the sky and the sun light them. The helper's fog color is the horizon toward the sun. Across the view, the sky's rim is a dim rose, so the demo's fog takes an amber between the two. The clouds stay still. The engine makes the sky's light again after each change of the sky, one step a frame. So drifting clouds would cost a step in every frame.
- The instances demo takes its count of columns from a table by preset. `quality.onChange` sets the batch's active count again when the preset changes. The setup places the rows ring by ring from the middle out. So the first rows of any count fill a square in the middle of the field. Low draws 10,201 rows, and the other presets draw all 100,489. A Mac holds the full field at 120 fps on both GPU paths. The cloud iPad Pro 13 in Safari and the Galaxy S25 in Chrome draw its held frame on all three paths. Neither run timed the frame rate.
- The demos' interaction test (`tests/image/demo-interaction.spec.ts`) opens the math and instances demos on the Low preset. It checks the camera and the steering, not the look. On SwiftShader on a Mac, the full look takes the instances test 25 to 30 s and the math test 17 s. CI takes about four times as long as a Mac, and the test's limit is 60 s. On Low, the two tests take 7 to 10 s and 12 s on a Mac. With a quarter of the field on Low, the instances test takes 14 s. That is too close to the limit in CI.
- The three demos make the room environment, which takes time on a software GPU. On SwiftShader on a Mac their held frames took 6 to 15 s, four tests at once. So their image tests take 60 s, as the other demos with the room environment do, since CI's machines are slower.
- The instances demo's hover cars come from the traffic-lanes add-on (M3-B6,
  [D-172](decisions/D-172-neon-harbour-follow-ups.md)). `traffic.ts` beside the sketch builds them,
  so the sketch stays under 150 lines. The demo draws 30,000 cars at Low and 100,000 at Ultra. The
  add-on moves them in the vertex shader. It gives each heading's batch a lane-length bound, so a
  frame's work does not follow the count. The lanes surround the field at 16 to 34 m over 2,600 m.
  So the cars stay a layer above the horizon, and no car passes near the lens. The fog hides most
  of them. At a Mac load of 28, the demo held these rates, from Low to Ultra:

  | Path | Frame rate | GPU time |
  | --- | --- | --- |
  | WebGPU | 120, 119, 119, 119 fps | 3.7, 4.5, 4.6, 5.1 ms |
  | WebGL2 | 120, 119, 119, 120 fps | 4.5, 5.2, 5.0, 5.0 ms |

  The traffic adds at most 0.6 ms to the GPU time and no error to the scene's updates.
- The real lights go to the cars nearest the camera (M3-B6). A fixed share of the rows would often
  leave the nearest car with no light. That share is one row in 7 at 30,000 cars and one in 24 at
  100,000. The search reads every row of the lanes near the camera. It skips a lane whose line
  across the way runs farther from the eye than the light's range. The search therefore follows the
  lanes near the eye, not the count. It runs four times a second. A car that holds a light keeps it
  20% past the range. A camera that drifts across the edge therefore cannot blink it on and off. The
  search compares squared distances and takes one square root per light at the end, which makes it
  2.5 to 3 times cheaper. At a Mac load near 55, one search took about 0.3 ms at 30,000 rows and 1.1
  ms at 100,000 rows. The medians were 0.6 and 2.5 ms. The instances demo pays the 100,000-row
  figure at Ultra, because all of its lanes are in range. Skyway's camera sees one or two of its ten
  streets, and its lanes hold at most 16,000 rows, so it pays less. A search lands whole in one frame, so the cost is a
  spike every quarter second. The row count sets it, not the light count.
  `examples/addons/traffic-lanes/lights.test.ts` compares the search with a full search at 30,000
  and 100,000 rows. It checks that the nearest car has a light. It also checks the cadence, the
  kept-range margin and the ordinary range on one car. `real-lights.test.ts` drives the add-on
  through the option with a recorded scene. It checks that the nearest cars are the lit ones. It
  also checks that the option off builds no light and lights nobody.

### Frame rates on a Mac

The figures come from Chrome 155 on a Mac with an Apple M5 Max. Each demo ran at the preset that the engine chose, with the governor on. The instances figures leave out the traffic, whose rates are above. The display runs at 120 Hz. Each figure is the stats overlay's reading, 15 seconds after the start, over 5 seconds.

| Demo | WebGPU, High | WebGL2, Medium |
| --- | --- | --- |
| math | 120 fps, GPU 5.1 to 5.6 ms, sketch 0.4 to 0.5 ms, 300 drone lights | 120 fps, GPU 5.6 to 6.6 ms, sketch 0.5 to 0.6 ms |
| instances | 119 to 120 fps, GPU 3.7 to 5.1 ms | 119 to 120 fps, GPU 4.5 to 5.2 ms |
| generators | 120 fps, GPU 3.9 to 4.7 ms | 120 fps, GPU 4.1 to 5.2 ms |

On a phone, a loop over all 100,489 rows should take about four times as long as on a Mac. No phone or tablet check has timed the three demos.

## The look of six more feature demos

Six more feature demos take the richer look of the math, instances and generators demos (M2-EX9). The owner wants every demo to look as good as the generators demo. Each demo is one sketch of under 150 lines. Each `scene` field names its scene, as [Groups and titles](#groups-and-titles) says.

| Demo and scene | What it shows |
| --- | --- |
| mesh-arrays: Crystal island | An island under an afternoon sky. Each vertex has a color from its height and its slope: sand at the shore, then grass, and rock. A reflection pass mirrors the island and the sky in rippled water. The crystal glows violet and casts a shadow |
| objects: Turntable stage | A studio stage: a dark turntable with a ring of light that blooms. Six crates share one panel texture in six materials: wood, brushed steel, copper, gold, red paint and blue lacquer. A warm spot light casts their shadows, and a cool light shines from behind |
| layers: Cottage street | Five brick cottages with pitched tile roofs in the low sun of late afternoon, with trees, a cobbled street and lamps that bloom. The roofs and the pins are on layers of their own |
| hold-mode: Bouncing balls | 400 balls in five finishes: chrome, gold, and glossy red, blue and pearl. Each ball casts a shadow. The pen has stone walls and corner posts, on a paved yard |
| input: Walking robot | A small robot of generator shapes. Its legs and arms hang from joints that swing as it walks. It turns toward where it walks, and raises its arms in a jump |
| far-from-origin: Keys and brass wheel | A walnut desk, a dark metal tray, pale and dark keys, a brass wheel on a steel axle, and a green light that blooms. A label over the wheel gives the camera's distance from the origin to the millimeter |

The rules that these demos follow, and why:

- The outdoor demos light their scenes with `timeOfDay` and `assets.skyEnvironment()`. The sky, the sun, the fog and the reflections then come from one sky model, so they match. The objects and far-from-origin demos are indoor scenes. They take their reflections from the built-in room, and a dark background with fog hides the edge of the floor.
- A demo that uses `timeOfDay` sets an exposure: the time of day's, or its own. At the default exposure a night scene is 3.5 times too dark, and a street at night shows mostly black. A unit test in `tests/lib/images.test.ts` checks every demo. Creek sets its own through its look's exposure scale.
- A rectangle light that shows a picture gives out its intensity times the picture's average color. The area lights demo's neon sign is one such light, with thin tubes on black. By itself it lights almost nothing around it. So its picture and its board have a faint pink glow, a tenth of the tubes' brightness.
- The objects demo's fog uses the `exp2` curve. Exponential fog that hides the edge of the stage 100 m away also dims the crates 9 m away by a third. With `exp2`, the crates take 7% of the fog's color and the edge almost all of it.
- The mesh arrays demo's light comes from the sun and the sky only, and the crystal's glow comes from bloom, not from a lamp.
- The island's colors are its texture made in code: each vertex takes its color from the height and the slope there, with some noise. A tiled noise texture as well would take the sketch over 150 lines, and would show little from the demo's camera.
- The hold mode demo draws 400 meshes, each with its own shadow. Its physics runs in `onFixedUpdate`, at 120 steps a second. At the default 60, a 120 Hz display would show the balls stand still in every other frame. Hold mode runs the same steps on every run, so the held frame stays the same.
- In the objects demo, each turn of the table and the crates comes from the sketch time, not from adding up the frame steps. A crate on the stage spins at its own speed plus the table's, so its spin goes on with no jump when it steps off.
- The input robot's walk comes from the distance it walks, which the input sets. Its sway while it stands comes from the sketch time. Its camera moves in `onLateUpdate`.
- Each ground draws both faces and sits 1 cm under the objects that stand on it. So no face that points down shares a plane with the ground's lower face.
- The far-from-origin label changes 4 times a second, so the sketch makes a few strings a second, not one in every frame. The sketch adds the camera's place under the site to the site's place in JavaScript's 64-bit numbers.
- All six demos make an environment, which takes time on a software GPU. On SwiftShader on a Mac their held frames took 8 to 17 s each, four tests at once. They took up to 38 s while other runs loaded the computer. So their image tests take 60 s, as the demos that make the room do.

### Frame rates of the six demos on a Mac

The figures come from Chrome on a Mac with an Apple M5 Max, with a display at 120 Hz. Each demo ran at the preset that the engine chose, with the governor on. Each figure is the stats overlay's reading, 15 seconds after the start, over 5 seconds.

| Demo | WebGPU, High | WebGL2, Medium |
| --- | --- | --- |
| mesh arrays | 120 fps, GPU 4.0 to 5.5 ms | 120 fps, GPU 2.9 to 5.8 ms |
| objects | 120 fps, GPU 5.3 to 5.5 ms | 120 fps, GPU 3.8 to 4.8 ms |
| render layers | 120 fps, GPU 4.1 to 5.3 ms | 120 fps, GPU 5.3 to 5.9 ms |
| hold mode | 119 to 120 fps, GPU 4.0 to 4.9 ms, 560,000 triangles | 120 fps, GPU 4.0 to 5.6 ms |
| input | 120 fps, GPU 2.7 to 5.0 ms | 120 fps, GPU 4.8 to 6.7 ms |
| far from the origin | 120 fps, GPU 4.5 to 5.3 ms | 120 fps, GPU 4.5 to 6.3 ms |

No phone or tablet has run these six demos. The hold mode demo's 400 shadowed balls are the likeliest cost on a phone.

## Comparisons with three.js

A comparison draws one scene in null3D and in three.js, one engine at a time. It finds the largest count at which each engine's scene updates at 20 fps or more on the viewer's device. There are three: Factory, Battle and Night effects ([D-121](decisions/D-121-comparison-tier.md)).

### The parts

- `scene.ts` holds everything that both engines draw: the seed, the layout, the fixed-step simulation, the meshes as arrays, the surfaces, the lights and the camera path. It also holds the ramp of each device class and the held frame. It imports no engine, so both halves run the same code.
- `sketch.ts` is the null3D half. It reads its settings from its own address: `capacity`, the most cells of the run, `count`, the cells that move, and `effects`. The page's `count` message changes the count during play.
- `three.ts` is the three.js half. It builds the scene with three.js 0.187.0 and hands it to `runThreeWorker`, which runs it in one worker with an OffscreenCanvas. The worker draws with WebGPURenderer on the backend of the page's GPU path, and on WebGPU through the comparison's drawing pipeline (`threePipeline` in `comparisons.ts`). The page's `?pipeline=standard`, `meshlets` or `visibility` changes that pipeline for one run.
- `startComparison({ canvas, comparison, engine })` starts one engine on a canvas. It returns the run: `setCount`, `measure`, `collapseStats` and `destroy`. `rampComparison(run)` runs the ramp. The website lays out its own controls over these calls, as the clone's page does.
- The clone's page lists the comparisons from `examples/compare/listing.ts`, which holds each one's name and title. It imports `comparisons.ts` and the comparison panel only when its address names a comparison, so a demo's page downloads no comparison's scene. Its start holds 6 files and 68 KB after Brotli, where a page that imports them at once holds 12 files and 125 KB. A unit test checks that the listing and the full entries name the same comparisons.
- The clone's page runs a comparison at `?compare=<name>&engine=null3d` or `&engine=threejs`, on the scene graph route: the usual tree of one object per part. The device tests' comparison page runs the same route. Its caption holds the comparison's title, a details button beside it, an engine switch, a count slider and "Run the ramp". The details button opens a sheet over the blurred canvas: the scene's summary, the route that the page measures, a table of how each engine draws each part of the scene, the rules that both engines share, and the comparison's longer notes. The address's `count` shows in the slider at once, before the engine loads. A loading overlay covers the canvas from the moment an engine starts until its whole scene draws, which shows while three.js builds its scene and its programs. Each engine runs on a page of its own, so the switch and the ramp load the page again. The ramp keeps each engine's result in session storage, and shows "null3D held N, three.js held M" once both have run. A comparison's effect switches are address settings only; the panel does not show them.

### The guided walkthrough

A visitor to a comparison gets a guided walkthrough, and `?walkthrough=off` gives a developer the manual page at once. The walkthrough has four steps (`WalkthroughFlow` in `examples/lib/walkthrough.ts`):

1. **Intro.** The page draws nothing yet. A card shows the comparison's title and summary, what will happen, and a note that both engines draw the same scene. "Start the comparison" begins, and "Use the controls" leaves for the manual page.
2. **null3D's ramp.** The page starts null3D and runs the device class's ramp. The card's heading is the engine's name, over "Ramp 1 of 2", and its line gives the count alone: the rate changes as the ramp moves, and the card is not a result. It offers "Skip" and "Stop". The caption shows only the title and the details button while the walkthrough runs, since the card carries the controls.
3. **three.js's ramp.** Each engine draws on a page of its own, so the page keeps the result in session storage and loads again with three.js, on the same GPU path. Its ramp runs on the same counts, under "Ramp 2 of 2".
4. **Summary.** A table gives each count's frames a second for each engine and their ratio, and marks each figure at the display cap. It says which engine drew more frames a second where the display did not set the pace, and where each ramp stopped. The display's rate comes from the first page, before any engine draws.

A skip moves on as a finished ramp does; the summary marks the ramp as partial. A stop destroys the engine and clears the kept results, and the card then offers a new start or the manual controls. The walkthrough state machine and its summary have unit tests. The summary joins the ramps by count, so a count that only one engine measured has a figure for that engine alone.

### The scene graph route

Each comparison builds its scene one way, and both engines build it the same way ([D-121](decisions/D-121-comparison-tier.md#how-both-engines-build-the-scene)): one object per part, in a tree of parents and children, as each engine's own examples build jointed models. The code writes each joint that moved, and each engine works out the world transforms of the trees and draws them its own way. This is how most apps build such a scene.

Each engine holds only the objects of the cells that show. null3D makes cells as the count rises and destroys them as it falls, 250 a frame, within its queue of scene changes. Its joints that turn in most frames are dynamic objects. The fingers and the crates are static ones, which the engine recomputes only in a frame that moves them. three.js turns off `matrixAutoUpdate` on every node and calls `updateMatrix` after a write, as its docs advise.

### The ramp

The ramp raises the count step by step. Each step sets the count, waits half a second for it to settle, and measures the scene's update rate for a second. A step holds the ramp's floor of 20 fps or more. The ramp stops after two steps in a row below the floor, at the plan's maximum, or at once when the scene's update fails. It reports the largest count held. Both engines measure their own updates: null3D with `engine.measure`, whose `updatedFps` counts frames whose scene update ran to its end, and three.js in its worker from its animation frames. The ramp runs with each engine's stats panel collapsed.

A three.js frame that draws nothing is not a frame. While WebGPURenderer cannot draw a scene, its render calls return at once with no draw, and its frames then come at the display's rate. On three.js's WebGPU path, a ramp that counted those frames could "hold" Night town's 1,020 lights at 120 frames a second. No town would show on the screen. So the worker counts only frames with draw calls (`DrawnFrames` in `examples/lib/three-worker.ts`). A measurement starts at the first such frame, after waiting at most its own length for it. With none, it reports no frame and a frame rate of 0. A ramp step with no frame is a count that draws nothing. When the next count draws, the ramp steps past it as a fault of the browser, as Chrome 155 drew no frame of Night town on three.js 0.186.1's WebGLRenderer at 60 lights and drew at 72 ([D-121](decisions/D-121-comparison-tier.md#browser-faults-met-while-timing)). Two such counts in a row, or one at the maximum, stop the ramp. The result keeps the largest count drawn, the counts stepped past, and three.js's link error where it gave one, and the page says both in plain words (`noFrameText` in `examples/lib/ramp.ts`, with unit tests). `three-worker.test.ts` checks that every frame and every measurement goes through this rule.

A live three.js run starts at its first frame that draws, as a null3D run starts at its first frame. three.js can still build shaders after `compileAsync`: Night town's WebGPURenderer can draw its first frame more than 6 s after it starts. A warm-up and a 6 s measurement then fall inside that wait, and every fixed count gives no frame. So the worker posts `drawn` at its first frame with draws, and `startComparison` resolves only then. A three.js run that never draws never starts, and the page's time limit ends it as a failure. `three-worker.test.ts` guards this wiring too.

The driver builds each GPU program on the GPU at its first use. With the browser's shader cache cold, that held three.js's first frames for 5 to 11 s in Brave and Chrome on a Mac. The guided ramp then measured no frame at its first two counts and ended at once.

So a live three.js run draws two warm-up frames and waits for the GPU to finish them before it posts `started`. WebGPU waits on its queue and WebGL 2 on a fence, for at most 60 s. The fence's poll stops at the same limit, so a fence that never signals leaves no timer.

`rampComparison` also waits for frames to flow before its first step (`waitForFrames` in `examples/lib/ramp.ts`). It measures a second at a time, and its limit of 30 s counts elapsed time. A measurement can take twice its length, so the wait ends within about 32 s.

The first of those seconds is the last second of its 2 s warm-up, so a run whose frames flow starts no later. The wait guards only the start, and only within that limit. When it gives up, the ramp measures its first step as usual. A count that still draws nothing then stops the ramp by its usual rule.

null3D never reports a no-frame measurement, so the wait costs it one second. Both engines go through it, so a ramp never measures a GPU build as a count that drew nothing.

Time comparisons in the pinned Chrome for Testing, the Chrome version that people run. Playwright's Chromium 153 fails to build one of three.js's render-to-texture pipelines for Night town on WebGPU. Its shader compiler gives: "renderPipeline_RTT_57: An error occurred while generating Tint IR. error: swizzle view instruction still has usages after lowering". three.js then draws the town without that pass. The installed Chrome 155 builds the same pipeline with no error. Chromium 153 also takes about 90 s to the first frame of null3D's WebGL2 Night town at 300 lights or more. At 120 lights it takes 1 s. Chrome 155 takes 1 to 2 s at every count, with each effect alone and with all of them. So the timing scripts open the pinned Chrome for Testing (`chromeForTesting()` from `tests/lib/chrome-for-testing.ts`), and each record names the browser's version. Check a record's errors before using its figure.

A ramp judges the scene's update rate, by the owner's ruling ([D-158](decisions/D-158-growable-animation-table.md)). The page can measure the display rate from its own animation frames. But Chrome can slow those frames while null3D draws from its workers at the full rate. A ramp that judged the display rate would read a rate the engine did not keep. A frozen scene could still report a high figure. null3D measures completed updates: `updatedFps` counts frames whose scene update ran to its end, and `updateErrors` counts frames whose update threw. A frame whose update threw still presents, so a presented rate hides it. The owner set the floor at 20 fps. A step whose update failed stops the ramp at once with a scene error, whatever frame rate the engine presents.

The page's measurement takes the median interval of 40 of its frames, or of those that come within a second. With slower frames, it ends after two of them. On CI's SwiftShader, three.js draws Battle at one frame every 5 to 11 seconds, and the page's own frames come 2.5 to 6 seconds apart. A measurement that waited for 40 of them would give no result within the test's 200 seconds. With the short measurement, CI drew its test of Battle's three.js ramp on WebGPU in 101 seconds. The test keeps a limit of 160 seconds for the page on the software GPU, so a slower CI machine does not fail it.

The ramp tests also draw their software-GPU runs with every effect off: the effects cost that GPU the most and change no scene update. On one shard, the same Factory scene draws in 14.6 seconds with them off, and runs past the ramp test's four minutes with them on.

Factory's ramps top out at 50,000 moving parts on desktops, 30,000 on tablets and 20,000 on phones. Each row is a first guess until a device sitting measures it.

Night town's ramp counts lights, 12 to a block. It starts at 60, 48 and 36 lights and tops out at 1,020, 720 and 480 on desktops, tablets and phones. It stays under 1,024 lights, the most that both engines' clustered lighting lists at once, on both GPU paths ([D-121](decisions/D-121-comparison-tier.md#night-town)).

### Fairness rules

These rules show on the page's "about this comparison" panel, from `FAIRNESS_RULES` in `examples/lib/compare.ts`:

- The same scene description in both engines: the same seed, layout, meshes, surfaces, lights, camera path and fixed-step simulation.
- The same pixel ratio, the device class's cap, with 4x MSAA, the same effects and the high-performance GPU.
- null3D's quality governor off, a fixed preset (High), and every pixel drawn. Ambient occlusion draws at half the render size each way in both engines.
- three.js 0.187.0 on WebGPURenderer, on the backend of the GPU path, WebGPU or WebGL2, in one worker with an OffscreenCanvas. It uses its add-ons and the methods of its official examples. On WebGPU it draws through the comparison's drawing pipeline, at full detail.
- One engine at a time: each runs on a page of its own.
- One memory definition: the browser's measurement of the whole page and its workers, with null3D's shared memory counted once.
- The ramp runs with the stats panel collapsed in both engines.

### The look

A comparison must look very beautiful, as every demo and showcase scene must ([D-132](decisions/D-132-showcase-look-and-features.md), the owner's ruling). It uses shaders, effects, particles and complex geometry. A good figure does not excuse a plain scene. The bar is the generators demo and Creek. They have varied materials, small textures made in code and reflections of an environment. They have a sky, fog, sun shadows, finished ground, a tuned grade and bloom on what glows.

Each engine draws each effect with its own best technique for the same intent ([D-52](decisions/D-52-intent-parity.md)), and each effect is a switch. The owner reviews both engines' held frames before a comparison goes on the page. The image tests `compare-<name>-null3d` and `compare-<name>-threejs` hold both, each against references of its own.

### Battle

Battle is the comparison of ready-made assets ([D-121](decisions/D-121-comparison-tier.md#battle)). Two armies of animated soldiers and mechs meet on a cratered field at dusk, with tanks behind each line.

- Both engines load the same two files from the [sample content](sample-content.md): `characters/battle-soldier` and `characters/quaternius-mech`. The comparison's entry says why it loads files, and a unit test checks that each comparison that loads files says so, in both halves.
- The soldier's rifle is a mesh of its own under the right hand's joint in the file. null3D attaches a rigid mesh to a joint only from the file, since its joints are not objects. three.js's `SkeletonUtils.clone` keeps it under the bone. So the weapon follows the hand in both engines.
- Each soldier and mech is its own copy of the model, with its own skeleton and animation, in both engines. The README and the comparison's summary say so. A crowd that shares poses, or draws far characters as flat pictures, does less work for each character. Battle does not measure such a crowd. The website takes the summary's first sentence as the page's description, so that sentence stands alone.
- The count is the soldiers and mechs of both armies. The scene description (`scene.ts`) holds the seeded battle, the terrain with its craters, the scenery, the particles and the lights.
- Battle's ramps start at 200 units on every device class and rise by a fifth a step. They top out at 10,000 units on desktops, 8,000 on tablets and 4,000 on phones. The desktop top stays under the engine's animation table, which holds about a million joints: a unit takes about eighty, so the table fills just past thirteen thousand units, and the scene stops making them (E1102).
- Smoke, fire, sparks and muzzle flashes are rows of sprites that `scene.ts` fills each frame (`examples/lib/particles.ts`). Night town's rain, steam, exhaust and glows use the same rows. null3D draws each layer as a sprite batch (`particles-null3d.ts`), and three.js as an instanced quad that faces the camera (`particles-three.ts`). A scene that moves to the particles add-on changes only the null3D side.
- Grass and flags sway, and the wrecks' embers glow, through custom materials. null3D takes WGSL surface and vertex functions. three.js takes node materials (`three-shaders.ts`).

### Battle's low sun

A low sun can hide the battle. The sky model's haze gathers tightly ahead of the sun, and that light reaches far past the field's own light. Bloom that takes every value above white spreads it over the whole frame. The fog's glow toward the sun also lifts the far hills and the smoke.

Three settings of `BATTLE_LOOK` hold this back, and both halves of the comparison read them:

- The haze's forward gather, `mieDirectionalG`, is 0.70. The sky beside the sun keeps its warm light but does not outshine the field.
- The fog's sun glow, `sunGlow`, is 0.22. The far field keeps its shape against the horizon.
- Bloom's threshold is 4, above the sky's light and the fog's glow. The sun, the fires and the tracer glints bloom; the sky and the haze do not.

The scene keeps its dusk sky, the sun's light and its long shadows.

### The lens grade and other touches in Battle and Factory (M2-EX43)

Both comparisons carry the Neon Harbour study's touches ([D-172](decisions/D-172-neon-harbour-follow-ups.md)). A comparison draws one description in both engines and holds one frame for each, so every touch draws the same content in both halves. The lens grade and the scorch marks are switches, on in both halves or off in both.

Battle:

- A lens grade splays the colors at the edges, streaks the brightest light sideways and adds film grain. It runs on the linear light before bloom and tone mapping in both engines. null3D uses its custom effect. three.js uses a TSL node.
- Smoke takes the fire's light at its base, so the smoke at a blast or a burning wreck turns warm. Each tracer carries a small bright glint, which the lens grade streaks. Both engines draw these colors from one set of sprite rows.
- Scorch marks cover the craters and the burnt wrecks. null3D's decal material projects a box onto the terrain, and three.js's `DecalGeometry` projects a mesh onto the same terrain. Both take one map, made in code. The decal's angle fade keeps the mark off vertical surfaces such as legs and walls. three.js projects its marks when the worker builds the scene, which adds a moment to the page's start.
- The light shafts stay out. null3D's shafts are a volumetric pass through the sun's shadow map. three.js's worker draws no such pass, and cones would approximate a different effect. Flying traffic and rooms behind windows belong to Night town and the instances demo by D-172.

Factory:

- The hall powers up in a wave from its middle. The spot lights, lenses, cones of haze, floor lines, warning lamps and status screens follow one shared function of the simulation time. Both engines read the same function. The held frame at 6 seconds is fully on.
- Six status screens hang under the spot lights. One texture, drawn in code, shows a parts count, load bars, cell lamps and a warning strip behind the LCD's red, green and blue stripes. Both engines show it as an emissive map.
- Each spot light draws a cone of haze. One open cone mesh fades from the lens to the floor through its vertex colors. A surface function in null3D and a node material in three.js fade it where its surface turns away from the camera. Both add its light.
- Three pooled point lights flash where the arms grip and release. Both engines place them and set their intensity from one shared function.
- The screen-space reflections stay out. Battle's ground is not planar, and the worker has no screen-space path. Factory's floor could mirror the hall. The task does not name it. A second view of thousands of parts would change the draw cost that the published ramps measure.

The image tests of both comparisons have a time limit of 600 seconds, because the lens grade and the decals cost the software GPU more.

### The lens grade and other touches in Night town (M2-EX43)

Night town carries the Neon Harbour touches that D-172 gives it. As in the other comparisons, one description draws the same content in both halves at the same simulation time.

- A lens grade splays the colors at the edges, streaks the brightest light sideways and adds film grain. Its settings are softer than Battle's, because the town is dark and its lights are small. It runs on the linear light before bloom and tone mapping in both engines, and it is a switch.
- Every lit window shows a room behind its glass. The eye's ray reaches the back wall and the side walls of a box that starts at the glass. A window thus shows more of its room from the side of the street than from in front. The window boxes and the room's depth come from the scene description. null3D draws each window as a pane through the facades example add-on, on the wall that holds it. three.js draws it in the wall's node material. The rooms multiply the window's light, so an unlit window stays dark.
- Flying cars cross the sky above the streets: four lanes, two heights and four cars a lane. The scene description gives each car's place and turn from the simulation time. Both engines draw them as batches, so they add no parts to the measured scene graph. Their nose and tail strips are emissive, with a halo in each car's layer of glows. They add no lights, so the count keeps its meaning.
- The power-on wave stays out of the scene's lights. It would set the intensity of every lamp, sign and car light each frame for its first seconds. Those thousands of lights are what the comparison's ramp measures. Factory shows the wave with its five spot lights. The windows take the facades add-on's wave instead, which changes only their emissive light, so it costs the ramp nothing.
- The LCD screens stay out. Factory carries the LCD technique. Night town's shop windows already show neon and the room's depth, where a screen would replace the window that the touch before it adds.
- The reflection probes wait for M2-EX32. The page's effect list reserves the switch after the lens grade, and no half reads it yet.
- The held frame is at 3 seconds and 96 lights, and SwiftShader draws 24 lights.

### The stats panel of three.js

`examples/lib/stats-three.ts` measures three.js as the engine's overlay measures null3D, and shows the figures in the same panel, `StatsPanel` from `@null3d/engine/stats`. The worker times its frames, splits each into the scene's code and three.js's render calls, and counts draws, triangles and instances through `renderer.info`. The GPU time comes from WebGL2's timer queries or WebGPURenderer's timestamps, where the page starts with the panel open. The page adds its own heap and the whole page's memory with the overlay's calls. three.js reports no GPU bytes, so the card leaves those out and names the counts of geometries and textures in its last line.

### Before a comparison goes on the page

A device sitting runs its ramp on a Mac in Chrome and Safari, the S24+, a Pixel, the iPad and a WebGL-only iPhone. Each run goes into [tested devices](tested-devices.md). null3D must hold the higher count on every device class.

## Five demos of public features (M2-EX10)

These five demos show public features that need a demo of their own: a day that passes, a focus that racks, points, morph targets made in code, and fly and first-person controls. Planar reflections, grading tables from numbers and the stats overlay need no demo of their own. Four demos, the post effects demo and every demo show them.

| Demo and scene | What it shows |
| --- | --- |
| time-of-day: Lighthouse point | A day passes over a lighthouse on a rock in the sea in 40 seconds. `timeOfDay(hour)` gives the sky, the sun or the moon, the fog's color and glow, the sky's intensity and the exposure. The clock runs slowly through dawn and dusk. At dusk the windows and the lamp light up, and two beams sweep the sea. The Time of day panel runs the day in Auto or holds the hour that its dial sets in Manual |
| walk-and-fly: Temple ruins | A walk through ruined, mossy columns between olive trees and cypresses at golden hour, with braziers that flicker. First-person controls walk and look, a click locks the pointer, and Space switches to fly controls |
| camera-lens: Chess endgame | A low shot across a chess board at its real size. The focus racks from a near pawn to the far king with `focusPoint`, and a dolly zoom takes the lens from 35 to 85 mm, so string lights behind the board swell into wide discs |
| motion-blur: Chair swing at a fair | A chair swing turns fast at dusk. `post.set({ motionBlur })` draws arcs of light from its bulbs and streaks its riders, and the lamp post and the booth in front stay sharp. The Shutter choice runs from 1/120 s to 1/15 s. The blur starts off for a visitor who asks for less motion |
| galaxy: Spiral galaxy | 120,000 stars in one points batch, 30,000 on Low, in additive light with bloom. Each ring of stars turns by its own angle, so the arms swirl |
| morph-flowers: Tulip bed | Tulips made with `geometry.fromArrays`. One morph target opens the petals, turns their normals and changes their color from a green bud to the full color. Each tulip has a weight of its own |

The rules that these demos follow, and why:

- The time of day demo moves the hour in every frame while Auto runs, and writes each frame's settings into one object from `emptyTimeOfDay()`. Its Time of day panel switches Auto, where the hour follows the day's clock, and Manual, where the hour holds what the dial set. It once rounded the hour, to three minutes, because `timeOfDay` then made a new object on each call. The sun and its shadows stood still and then jumped by half a degree or more of sun every few frames while the hour moved. Its clouds hold still. The sky's light refreshes after each change of the sky, one step a frame, so drifting clouds would cost a step in every frame.
- The light shafts demo holds its sun at golden hour, by the owner's ruling. The pointer once picked the hour, and a cycle ran to dusk and back. The rays now keep their places while the visitor looks around. The user's camera keeps 0.5 m over the rolling floor and stops short of the floor's edges, with `keepInside` from `examples/lib/cinematic.ts`. It can stand outside the trees, looking back at them.
- The spot cookies demo keeps its camera in the hall: above the floor, under the tops of the walls, and in front of both. The walls were single planes. A camera behind the back wall saw it vanish, and the rose window jumped from the wall to the floor behind it.
- Those walls are now thin boxes, and every object in the hall casts shadows, so no light passes through a wall. Double-sided planes also stopped the light, but on WebGL2, in compatibility mode and on WebGPU at Medium they drew faint lines of their own shadow across the window.
- The lighthouse's beams are open cones with a custom material: added light that fades from the lamp outward and toward the cone's edges. The material's base color is black, so the sun lights nothing on them. Its reflection is black too, and it takes no fog. Additive blending adds everything that a surface shows. So a cone that reflects the sky or takes the fog's color shows as a faint disc. It shows when the cone points at the camera, even with the lamp off.
- The depth of field demo works at the real size of a chess board, in meters, because the blur follows a real lens. At f/1.8 and 85 mm, a few centimeters out of focus blur well. Low draws no depth of field, so the demo sets `dofSamples` to 16 there, again after each change of preset. Its aperture has six blades, so the string lights' discs show soft hexagon corners. Their blur reaches about 12 texels of the half-size image, so the gather's soft edge rounds the corners off. The largest blur is 0.03. A largest blur of 0.05 makes sharper corners, but spreads the taps so far apart that the discs and the near pieces turn grainy.
- The motion blur demo turns the ride at 2.7 radians per second. Its chairs cross the nearest part of the view at about 10 meters per second, and its bulbs at about 7.5. The booth, the mast and the lamp post stay sharp at every setting.
- The motion blur demo's Shutter choice runs from 1/120 s to 1/15 s and starts at 1/30 s. At 1/30 s a near chair streaks about 6 per cent of the image's height, and the bulbs draw short arcs. The sketch uses the shutter that a start pick names, such as an address's pick or a held frame's, and the default otherwise.
- The motion blur demo starts at 1/30 s, past the shutter of 1 that [the motion blur API page](../docs/api/post.md#motion-blur) calls smooth on High. High shows a faint dot pattern in its longest streaks. Low and Medium show a fine dot pattern also at the default shutter, and a 5× crop at 1/15 s shows faint ghosted chair edges.
- The motion blur demo takes 1/30 s over 1/60 s, which would streak about 3 per cent of the height and stay smooth. A 6 per cent streak reads at a glance, and 1/60 s is one button away.
- A points batch has no transform, so the galaxy turns by writing its positions. It splits the stars into 48 rings, works out one cosine and one sine per ring, and turns each star by its ring's pair. The rings sway ahead and back around a slow turn of the whole galaxy. A turn that differed by ring for ever would wind the arms up into rings within a minute. The batch is dynamic, so it uploads every star in every frame.
- The time of day demo's sun sets about 30 degrees right of the island. So the island is lit from the side, not only from behind. The night's exposure is brighter than the hour's own, so the moon shows the island. The lamps' light divides by the exposure, so they keep one brightness in the picture.
- The tulip bed's camera stands low enough to show the birches and the morning sky above the garden wall.
- The tulips' normals come from each petal's slopes, worked out from nearby points in both poses. The morph target holds the change of each normal, as it holds the change of each position and color.
- The walk and fly demo has no orbit controls: its controls are the feature it shows ([Always-on interaction](#always-on-interaction)).
- The demos' sketches stay under 150 lines with plain number arrays for their tables, such as each chess piece's parts. The formatter puts each array of arrays on many lines.

### Frame rates of the five demos on a Mac

The figures come from Chrome on a Mac with an Apple M5 Max. Each demo ran at the preset that the engine chose, with the governor on. The display runs at 120 Hz. Each figure is the stats overlay's reading, 15 seconds after the start, five readings a second apart.

| Demo | WebGPU, High | WebGL2, Medium |
| --- | --- | --- |
| time-of-day | 120 fps, GPU 3.7 to 5.4 ms | 120 fps, GPU 3.0 to 4.0 ms |
| walk-and-fly | 120 fps, GPU 2.3 to 4.2 ms | 120 fps, GPU 2.7 to 5.5 ms |
| camera-lens | 120 fps, GPU 4.9 to 5.2 ms | 120 fps, GPU 5.2 to 8.3 ms |
| galaxy | 120 fps, GPU 3.7 to 4.6 ms, sketch 1.6 to 1.8 ms, 120,000 stars | 120 fps, GPU 3.3 to 4.7 ms, sketch 1.1 to 1.2 ms |
| morph-flowers | 116 to 120 fps, GPU 4.4 to 5.1 ms | 118 to 120 fps, GPU 5.2 to 5.8 ms |

The galaxy's sketch time is the loop that turns every star and writes its row. It grows with the count, so Low draws 30,000 stars. No phone or tablet has run the five demos.

## The aurora demo (M3-E10)

`aurora: A frozen lake at night` shows the sky-layer hook: the aurora example add-on draws one WGSL function over the core sky, under the moon and the stars, in the camera's view, in scene passes and in reflections.

- The layer reaches both places that a sky is seen. Its WGSL is built into the shader that fills the sky's environment map. The map's own texels give the scene its diffuse light, so the ice and the snow read green from above. The demo needs no ambient light of its own for the aurora, and has none.
- The lake is a real mirror of the scene, not the environment map. A reflection pass mirrors the camera's view across the ice at ground level, at the render size. The ice's custom material lights that picture as its surface's reflection. The ridge and the pines therefore stand in the water as well as the curtains, which no map of the sky alone can show.
- The aurora drifts, so the demo asks the map to capture it twice a second with `refresh: 0.5`. The map's light follows each capture within a couple of frames, which the demo's slow clouds hide.
- The layer reads the core sky's cloud coverage and density, so the demo keeps the physical sky's thin clouds: they hide the aurora where they thicken, as they hide the stars.
- The curtains are flat in the sky and have no parallax. The camera stays at eye height over the ice, so the layer reads as a sky and not as a wall.
- The image test holds the demo at 1.5 seconds, where the aurora's swell has moved the layer by less than a step.

## The screens add-on (M3-B3)

`examples/addons/screens/` draws displays in the world on `OffscreenCanvas` objects. A screen holds
one canvas-backed texture, reads it at its own refresh rate, and uploads only the rectangles that
changed. Its LCD material draws the panel's structure by distance: red, green and blue bars in each
texel, a drifting scan band, dark gaps between the rows, dead texels and a boot glitch. A click on
the plane maps back to the canvas's own coordinates. The design and its measured cost are in
[D-253](decisions/D-253-in-world-screens.md).

- The `canvas-screen` demo draws three wall panels at 20, 12 and 8 Hz, and a console panel close to
  the camera whose texels cover several pixels, so its sub-pixels, scan band and dead texels show.
  A click turns a panel down or up, with a boot glitch on the way on. Its first picture is painted
  before the texture reads the canvas, so a held frame shows it.
- The picking demo's wall plan is a screen from the add-on. A click's point on the canvas comes
  from the add-on's mapping of the hit's texture coordinates, and the plan uploads only the two
  rectangles that a click changes: its new square and the square it drops.
- The showroom demo, `coat-and-sheen`, has a tablet beside the plinth from the add-on. A tap cycles
  its pages, and the new page uploads as one change. The panel shows its sub-pixels when the camera
  comes close.
- Skyway's hero car draws its speed and altitude panels, and a navigation panel between them, from
  the add-on, in `examples/showcase/skyway/cockpit.ts`. The reading panels on the dashboard
  refresh at 12 Hz and the map at 8 Hz, and each uploads only the rectangles of its canvas that its
  reading changed. The console below them (`console.ts`) draws the controls again only when they
  change, and takes presses through the add-on's `pointOf`.
- The security camera's monitor keeps its own small LCD look in `monitor.ts`, because its picture
  comes from a render pass rather than a canvas. Its look could move onto the add-on's material if
  the add-on took any texture, and that is a later change.

## The weather add-on (M3-B4)

`examples/addons/weather/` puts rain where it lands: water on the ground, drops on a car's glass,
and the link to the particles add-on for the splashes and steam that rain makes. Each scene keeps
its own material, its maps and its paint, and the add-on adds the water to the surface that the
scene hands it.

- **One block, copied by its readers.** A scene's material owns its surface function. The shader
  build resolves the engine's library and the modules that a project lists (D-492), and no module
  of an add-on. The add-on's water is one WGSL block in `wet.wgsl` between the markers
  `// <wet-surface>` and `// </wet-surface>`. A reader copies it into its own WGSL and ends its
  surface function with
  `return wet_surface(s, input, depth, material.wet0, material.wet1, material.wet2);`. The wind
  add-on shares its field block the same way. `examples/addons/weather/wet.test.ts` compares every
  copy with the canonical block and fails when one is edited alone; a one-word edit to a copy fails
  it.
- **The block's work.** It darkens and smooths the surface where the water is deep, bends the
  normal with ripple rings hashed from world-space cells, and puts a planar mirror's light into the
  surface's reflection. The water depth comes from the scene: a puddle map where it has one, else
  `wet_noise_depth`. Three `vec4f`s carry the look, which `createWetSurface` gives and writes each
  frame. The rain streaks are not the add-on's: they come from the core's draw from a vertex count
  (M3-A5). The splashes and steam come from `@null3d/particles` (F11).
- **The mirror.** With a planar pass, the add-on adds it at a share of the render size and a cadence
  per preset: every other frame on Low and Medium, every frame above. Without one, the block leaves
  the mirror to the engine's screen-space reflections and the add-on binds a black stand-in.
- **Skyway.** The city ground in `examples/showcase/skyway/city.ts` keeps its plan, pavements, kerbs
  and lane paint, and the block covers its road. The scene reflects from the screen, so the ground
  takes no planar pass. The hero car's canopy carries the add-on's windshield drops, and the rain's
  splashes on its roof and the vapour from its nozzles are particle systems from the add-on.
- **Night town.** The comparison's street in `examples/compare/night-town/shaders.ts` keeps its
  maps, its paint, its crossings and its own water depth, and the block covers it. The add-on owns
  the planar pass that the puddles mirror, at the same share and in every frame, as three.js's
  reflector draws; the three.js half keeps its own mirror. The particles link stays out of the
  comparison, so both halves draw the same scene.
- **The cost.** The add-on's README holds the wet surface's cost per GPU path and preset, measured
  by `tests/image/weather-cost.spec.ts` with `NULL3D_WEATHER_COST=1`. The page times a plain ground
  against the wet ground, and the wet ground against the same ground with the planar mirror, in
  turns, at 1920 by 1080 with a render scale of 1.

## The automatic exposure demo (M2-EX31)

`auto-exposure: Courtyard and hall` shows automatic exposure ([D-148](decisions/D-148-automatic-exposure.md)). The camera walks from a sunny courtyard into a dark stone hall, turns round, and walks out again, in a loop of 20 seconds. The eye opens in the hall, and closes again when the camera faces the bright door. E turns automatic exposure off and on, so a visitor can see the fixed exposure that the camera would have.

- The demo's sketch stays under 150 lines, and its scenery lives in `hall.ts` beside it, as the coordinator's ruling allows. Its entry's `code` field names the folder.
- The camera's exposure suits the courtyard. The hall keeps the sun out with walls and a roof, and its own light comes from six lamps, a spotlight and a dim room environment, about five stops below the courtyard. The eye's range, -7 to +1 stops, covers both.
- The eye adapts to the dark at 0.8 stops a second and to the light at 2.5, so the hall brightens slowly and the courtyard settles fast, as eyes do.
- The held frame, 6 seconds in, stands inside the hall. Hold mode meters its one frame and takes the result at once, so the image test shows the adapted hall.
- The walk stops at each end and turns there, with each leg eased, so the eye's change shows while the view holds still.

## The sea-of-cloud demo

`sea-of-cloud: Sunset timelapse` shows the physical sky's layered clouds through an evening and into the night ([D-468](decisions/D-468-layered-clouds.md), [D-594](decisions/D-594-sea-of-cloud-still-and-frame-rate.md)). A timelapse clock runs from late afternoon past sunset and the blue hour into the moonlit night and loops, opening at 60 times real speed, and the panel sets its speed from x1 to x300. The camera stands 2.8 km above the ground over a sea of stratocumulus and looks toward the sunset, a little below the horizon. The wind carries the sea from the view's right to its left. A drag turns the view in place.

- The scene is the sky's opt-in `clouds` option, with two layers at their real heights: a sea of stratocumulus at 1.5 km, and cumulus towers from 2.5 km that reach 7.5 km. Without the option, the sky draws the clouds of the five flat keys.
- Without a request, Low and Medium draw each layer as a plane, and so does compatibility mode, which stops at Medium. So the sketch asks for the cloud march, and for the physical sky that draws it, on every preset. It asks at its start as well as on a change of preset, because the first frame draws before any change brings a settings notice.
- The sky is the whole scene, so the sketch asks for more steps than the engine gives. Low and Medium take 48, and High and Ultra take 64, above the engine's highest.
- The steps follow the preset alone. The render scale keeps the scene within a budget of pixels for the preset: 60 thousand at Low, 90 thousand at Medium, and 100 thousand at High and Ultra. The canvas draws at one device pixel per CSS pixel, so a large display holds the frame rate instead of rising with the pixel count, and a canvas smaller than the budget draws at full scale. The scale never goes below 0.25, the engine's lowest. The held frame of the image tests, at 320 by 180, stays under every budget, so it draws at full scale.
- The clouds' clock runs while the timelapse plays and the Movement slider stands above still. At still the clouds hold the shapes they have: the wind stops and nothing reshapes them, while the hour and its light still follow the dial. Above still the towers grow and fade on the timelapse clock, gently at first, and from the gentler opening wind onward at the timelapse's full speed. The Movement tab's Pause holds the clouds in place now and then while they still grow.
- The request also overrides the image tests' `cloudSteps=0` switch, so the software set marches this demo's clouds, as it does for the tier's own tests.
- `timeOfDay` gives the sun, the moon, the stars and the exposure. The sky past sunset darkens faster than the hour's exposure rises. So the sketch opens the exposure by up to 3.5 stops from sunset into the blue hour, as a timelapse camera does. These stops close before the moon's light grows, while the grade of the day fades into the dark one of the night. So the picture only darkens from sunset until the moon lights the sea. One stop stays open at night, which keeps the sea's moonlit shapes.
- The time of day has Auto and Manual: Auto runs the hour through its loop, and Manual holds the hour where the dial sets it. The Timelapse tab holds the speed, from x1 to x300, and a play button. Play pauses the clouds' clock alone, so a held hour can keep a flowing sea, and a paused sea can let the light change over it.
- The sky's `time` is a clock of the sketch's own, which the cloud speed slider and the timelapse advance, and the clouds' `wind` stays fixed. A change of speed therefore never makes the field jump. The drift, the boil and the towers' growth all read that clock, so the towers grow as fast as the clouds move.
- The panel sets the clouds' cover, their size, their variety and their `definition`. The cover sets the sea's and the towers' `coverage`, and the size slider scales the `size` of both, so a larger value makes larger clouds. The growth slider sets `growth` and `boil`, and it thins the sea and the towers after sunset. The altitude slider sets the sky's `altitude`, and the haze slider sets its `haze`.
- A turn of the hour dial sets the hour in Manual and runs on from it in Auto. A clock set past the loop's end runs on through the night and the next day, and loops once it reaches the evening again.
- The clock follows the sketch's time from 0, so the held frame shows the hour of its own moment.
- On a Mac with an Apple M3 Max in Chrome, at 1512 by 860 and WebGPU at High, the demo holds 60 frames a second: its two 5 s readings drew 299 frames each, every frame within 18.69 ms, with the whole frame's GPU time at 11.3 and 12.5 ms median (longest 16.5 ms) and the clouds' pass at 9.9 and 11.0 ms. Both readings were clean, at machine loads 7.5 and 7.6. [D-594](decisions/D-594-sea-of-cloud-still-and-frame-rate.md) gives the other readings and their machine loads; the same Mac was shared with other work, and readings with other browsers busy fell below 60. Before this change the demo drew 5.1 frames a second on the same Mac at 3024 by 1720, with the whole frame's GPU time at 369 ms, and the branch's sweep read 2.1 frames a second at load 12.2. The scene now draws at 100 thousand pixels, 419 by 238 on that window.

## The bounce-light demo's room

`bounce-light: Red and green room` shows one bounce of screen-space light. A red wall at the left and a green wall at the right throw their color onto the gray floor and back wall ([D-284](decisions/D-284-screen-space-bounce-light.md)).

- The walls take four times the environment's light that the gray surfaces take, through each material's `envIntensity`. The walls therefore throw a strong color, and the dim gray surfaces show it instead of washing it out.
- The figures come from the image test's 320 x 180 held frame, with the camera at the room's open front. The box under the red wall is columns 13 to 30 per cent of the picture and rows 72 to 90 per cent. It reads 58.8 levels redder with the light on than with it off. The box under the green wall is columns 70 to 87 per cent and the same rows. It reads 34.9 levels greener. The back wall reads 47.4 and -26.1 levels over columns 28 to 42 and 58 to 72 per cent, rows 35 to 55 per cent. At 960 x 540 the tuned room's floor boxes read 16.3 and -11.0 levels. A room whose surfaces all take the environment's light alike changes the floor's red-minus-green by only 7.6 and -3.8 levels.
- The room itself is not a plain room in either half of the cycle. Its grays are dimmer and its walls brighter than a room whose surfaces take the environment's light alike. A picture of the plain room therefore does not match it. The walls must throw enough color for the bleed to show, and the neutral surfaces must stay dim enough for that color to read.
- The camera stands at the room's open front, low and close, so each wall runs down the frame beside a wide area of floor. The screen-space gather reads a disk with a radius of 48 texels of its half-size grid, which is 96 pixels of the picture. A wall therefore colors the surfaces within that distance of it, and a distant wall colors nothing. The close view keeps a band of floor and back wall inside the reach.
- The bleed is a soft estimate, not a sharp cast. The trace gathers that 96-pixel disk, and a 24-tap denoise smooths it within 4 texels. The edges therefore fade, and the light falls off with distance. On a 960-pixel-wide canvas, the back wall's red-minus-green is 64.3 levels at 0.1 m from the red wall's corner. It falls to 31.8 at 0.5 m, 1.5 at 1 m and 0.1 at 1.5 m. The boxes are 0.3 m wide, at rows 35 to 55 per cent of the picture. The background above the wall is unchanged with the light on and off, so the light stays on the surfaces. Eight and 16 rays change those boxes by at most 1.0 level at 960 and 2.1 at 320, so the width is the gather's, not the sampling's. The same 96 pixels reach about 1.3 m on that wall at 960 wide and about 3.9 m at 320 wide. That is 96 pixels instead of 128, a quarter narrower, which is a tighter bleed and not a sharper technique: the estimate still spreads a wall's color over distance, and at 320 by 180 the small frame still looks wide. No switch reaches the denoiser; the pass always draws the trace and the 24-tap denoise.
- `B` takes the light from the automatic cycle and switches it on or off. The cycle does not run it again, because a visitor who takes the light in hand should keep the state that they chose.
- A held frame shows the light, as the cycle's first half does. No input reaches a held frame, and the sketch reads no key there.

## The crystal spiral's scenery

The owner wants the demos "as amazing as possible". The custom shader inputs demo (`shader-inputs`) keeps its scenery in `examples/shader-inputs/pool.ts`, beside the sketch. The sketch keeps to the crystals and the stones that show the feature.

- A dusk sky with the sun low behind the stones. The sky's own environment gives the light, so the reflections on the crystals match the sky.
- A floor of polished dark slate, made in code: soft clouding, thin pale veins, and thin water in its hollows. A reflection pass draws the scene mirrored across the floor. The water shows that picture sharp; the dry stone draws it out into short streaks down the screen, as on a wet street. Rings run out across the water in step with the crystals' wave.
- A low mist: fog that thins with height and glows toward the sun. Its color is the color of the sky at the horizon, so the far floor meets the sky with no line. The floor reaches 1.5 km and the camera sees 3 km, so the floor's edge lies at the horizon.
- The clouds stand still. The sky's environment follows the sky, so moving clouds would make it again over every few frames.
- The floor mirrors the crystals on WebGL2 too. WebGL2's reflection pass leaves the floor out of its own reflection. Each call after the floor's must then use its own draw records, not those of the call before it (M2-EX38). The crystals' material comes after the floor's, so that fault would drop the crystals from the mirror. The `reflection-batches` image test guards it with a custom-material batch over a mirror.

## The campfire glade's scenery

The particles demo's scenery lives in `examples/particles/glade.ts`, beside the sketch. Two points shape its look:

- The trees are the shared birches and beeches with an autumn tint: a linear factor for each copy that turns the leaves' green to gold, orange or rust. Its red stays below four times the green's, or the firelight turns the crowns to one flat red.
- A firelight with the physical fall-off lights only the stones. So the firelight fades more slowly than real light (`decay` 1.2), reaches 16 m and is warm. The ground round the fire and the nearest birch trunks take its glow. Its flicker is soft: about a fifth up or down, from three slow waves that never fall in step.

## The stone garden's scenery

The scenery of the contact shadows demo (`contact-shadows`, Stone garden) lives in `examples/contact-shadows/garden.ts`, beside the sketch, and all of it is made in code.

- Sand raked in rings around each rock, and in straight furrows between them. A normal map from the same rake gives the low sun a light relief. A stronger relief draws dark stripes that hide the cast shadows.
- Granite rocks: polyhedra from `@null3d/geometry` with bumps, flat underneath, each with its own shape and warmth. One granite texture made from value noise covers the rocks, the stepping stones, the curb and the lantern. Moss covers the rocks' tops through their vertex colors.
- Pebbles and moss clumps in one batch, tufts of grass, a stone lantern with a warm point light, and a plaster wall with a tiled cap.
- Beyond the wall, a bamboo grove and spruces made in code from the shared firs (`examples/lib/trees.ts`). Their tiers widen to the foot and taper to a point, so the crowns read as a skyline above the wall, which hides the lower trunk. The spruces and the tufts of grass sway in the wind add-on's field. Their greens hold little red. A green with more red turns khaki in the orange light of the low sun.
- The sun keeps the hour's own height as it turns, and the sky's sun turns with it. When the sky's sun stands higher than the hour's, the sky is too bright for the low sun's light, and the long shadows hardly show. The sky's environment lights the scene, so the demo has no ambient light.
- The wall stands high behind the garden, away from the sun's side. On the left, the sun's side, it stands only 0.5 m high. A wall 1.2 m high there shades half the bed under a sun this low. The bamboo behind it fills the skyline there, and casts no shadows.
- The camera stands low and close, over a rock, its drift of pebbles and a stepping stone, and the sun stands about 10 degrees high. There, the cascades miss the pebbles' long shadows, and contact shadows draw them. On a tall screen the camera stands farther back with a wider view, and looks above the stones, so they sit low in the frame.

## Showroom to street (M3-C2)

Showroom to street is an ordinary demo in the Light, materials and effects group. A car stands in a
dark studio under softbox area lights, on a mirror floor, with a tablet beside it that changes its
paint, wheels, trim and lights.
The car then drives out through the opening into a short wet street. The scene is a template for
product pages.

- **The studio reflects the softboxes twice.** The floor takes one planar reflection across the
  ground, so the car, the softboxes and the tablet mirror in it, and the car shows from underneath
  as a real mirror shows it. A reflection probe fills the room's box, so the paint's clear coat
  reflects the softboxes and the walls wherever the camera stands. The car draws on a layer of its
  own, which the probe leaves out, so the paint never reflects itself.
- **Four rectangle lights carry the studio.** A wide softbox behind the car and a thin box above it
  draw the highlights along the roof and the flanks, and a strip down each side lights the walls.
  The Low preset shades four rectangle lights, so the scene adds no more. A warm spot from the front
  fills the paint, so the body reads deep red under the highlights.
- **The configurator is a screen in the world.** The tablet is an `OffscreenCanvas` through the
  screens add-on. Four tabs pick the part, and a tap on a value, a swatch or an arrow moves the
  choice on. The car takes the change at once: the paint and the rims keep their material and change
  their color, and the trim swaps between carbon, brushed steel and gloss black. A low glow under
  the car and the two head lamps take the light's color, so the choice shows on the wet road.
- **The street is short and lit.** The road runs 56 m from the studio's opening. A row of buildings
  with lit windows stands on each side, with four lamp posts and two neon signs. One wall closes the
  far end. The asphalt reads the same planar reflection, with rough dry stone between puddles whose
  water carries the picture. The stage writes the volumetric fog, so each lamp and the head lamps
  draw their cones through the air. Low turns the fog's slices off, so its fog keeps the sun's glow.
- **The route and the car run one loop.** The car waits in the studio and turns slowly on the spot.
  It then drives out, turns at the street's far end and drives back. The camera route takes the same
  36 s, so the loop meets itself with no jump. `route.test.ts` checks the poses at the points that
  matter, and that the car moves smoothly at every step.
- **The camera opens and settles on the configurator, as the owner asked.** The view looks at the
  tablet with the car standing to its side; the camera then turns around the car in the studio,
  follows it out through the opening, watches it turn at the far end, and backs away in front of it
  as it returns, settling on the view it opened with. The first shot holds, so the held frame is
  that view. The shots live in `shots.ts`, where `shots.test.ts` checks that the loop opens and
  closes on that view, that both the tablet and the car fall inside its frame, and that the camera
  is in the studio while the car waits and in the street when the car turns.
- **The look is the scene's own.** The sketch sets the ambient occlusion, the bloom and the sun's
  contact-shadow distance, and the stage writes the sky, the fog and the environment light. The
  levels of detail stay off. The demo shows no controls panel: the route plays by itself, and `c`
  hands the camera to the user.
- **The car body is shared with the clear coat demo.** `examples/lib/car-body.ts` builds the hull,
  the cabin, the lamps and the wheels from the materials that its caller gives. The clear coat demo
  keeps its candy red paint and carbon trim, and the showroom repaints the same body.
- **The wheels roll with the car.** The body builder returns the four wheel hubs, each with a group
  that turns inside the axle. The showroom turns each group by the distance the car drove forward
  over the wheel's radius, the left side the other way because its axle points the other way, so
  both sides roll forward. `route.test.ts` turns a point on the tyre and checks that it moves
  backward relative to the hub for both sides, so an inverted sign fails.
- **The lit floor pulsed, and the rectangle lights were the cause.** On a still camera the
  showroom's lit surfaces swung by several levels on alternate frames, and the owner saw it on the
  street's light pool. The engine's frame-budget fade for area lights stepped a light that already
  held its target one step *away* from it, and the next frame stepped it back, so every settled area
  light in every scene pulsed between full and seven-eighths strength on every frame
  (`crates/null3d-render/src/light_grid.rs`). A light at its target now keeps it. Two engine tests
  hold the fade to that, and `tests/image/showroom-steady.spec.ts` holds the demo's camera still and
  measures the floor on consecutive frames as the browser presents them: its step between frames
  must not exceed one and a half times its step across two frames, which an alternating image breaks
  and a drifting one does not; the run also requires the sketch's frame count to advance and the
  car's own part of the frame to move, so a stopped engine cannot pass it. The fade covers the
  lights that the frame lists, so a light switched off or hidden leaves the list and is not faded:
  the fade smooths a light crossing the area lights' cap, not one switched off. The fix brightens
  every area-lit picture a little, so `demo-area-lights` changed with it, in both sets.
- **The beam pulsed with the fog's offset cycle.** The volumetric fog's light step moved each
  cell's sample point through a sixteen-frame cycle. The blend with the last frame's grid left a
  residual that repeated with the cycle. The lit fog, the headlight beams included, pulsed at
  3.75 Hz. A cell now keeps a point hashed from its own place, so a still camera draws the same fog
  every frame. The reasons are in [D-133](decisions/D-133-volumetric-fog.md).
  `tests/image/beam-steady.spec.ts` draws a still headlight in the fog. It measures the beam over
  the frames that the browser presents, so the pulse cannot return unseen.
- **The lamps were not the sparkle; the paint was.** In one 60-frame-a-second capture of the car
  returning in the street on a Mac, the two lamp bars stayed at full brightness in every frame,
  while the paint on the nose sparkled. Turning the headlamp beams off or the fog off left the
  sparkle, and turning the flakes off removed most of it, so the paint's flakes were its source in
  that capture. The showroom's flakes now take a wider light and a lower glint, and its clear coat
  is a little rougher. That is a look choice, not only a fix: it moves all three pictures, and the
  owner should rule on the nose's look.
- **The paint costs what its flakes count.** On a cloud Galaxy S25, one panel of the car paint filled
  the view against the same clear-coated metal. On core WebGPU the paint raised the frame's GPU time
  by 75 per cent at Low. That is 5.18 ms over a buffer of 540 by 932 pixels. At Medium it raised it by
  nearly half, 6.08 ms over 720 by 1243 pixels. The flake count's loop, forced to eight steps a pixel,
  adds 0.88 ms. [D-255](decisions/D-255-car-paint-glints.md) gives the rows, their conditions and the
  rows that did not stand.

## Showcase scenes

The showcase tier holds a few large scenes that show the engine at its best, as the best three.js scenes that people share do. The reference is "Cozy creek", a three.js scene shared online. It has clear water over a stony bed, dense grass and plants with soft shadows, and rocks and a cave. It also has time-of-day presets and a depth-of-field switch.

- **No line limit:** a showcase scene is not a feature demo, so the 150-line limit does not apply. It lives in `examples/showcase/<name>/`, and its code link points to the folder.
- **Shared code:** the showcase scenes share a stage (`examples/lib/stage.ts`: moods and times of day) and generators of detail (`examples/lib/procedural.ts`: textures made in code, terrain and rocks).
- **Models:** terrain, stones, grass and water are made in code. Trees, plants and other organic hero models are built by script in Blender (`tools/samples/blender/`), and live in the sample-assets repository. A showcase scene's `assets` field says so.
- **Interaction:** a showcase scene takes the user's input while it runs. Its camera is the cinematic route above, and `c` hands the camera to the user, who then flies with the keys, the mouse or a touch drag, without a run from the scripted pose.
- **The look:** each scene must look very beautiful, with shaders, effects, particles and complex geometry ([D-132](decisions/D-132-showcase-look-and-features.md)).
- **Engine features first:** each scene waits for the engine features it needs. The owner put them before 1.0, in [D-117](decisions/D-117-showcase-features-before-1-0.md), [D-132](decisions/D-132-showcase-look-and-features.md) and [D-142](decisions/D-142-more-techniques-before-1-0.md). The table below lists them.
- **Choices:** a demo's entry can list `choices`, such as a time of day. The page's `startDemo` shows a row of buttons for each, in an element that the page gives it. Each pick goes to the sketch as a message. The showcase scenes carry the same picks in their controls HUD instead, so their entries list no `choices`. A held frame has no buttons, so a sketch also reads its first choices from its own address: `?mood=Night&dslr`.
- **Image tests:** a showcase scene's image test draws its full look on a Mac's GPU. On SwiftShader it draws the Low preset, through the test's SwiftShader switch `preset=low`, which takes the place of the references' preset. The full look takes the software GPU too long for CI.
- **Camera and help:** every showcase scene has an Auto and a Manual camera ([D-170](decisions/D-170-showcase-camera.md), the owner's ruling). Auto is the default and plays a route tailored to that scene. The route opens on a wide establishing view that shows the whole scene, holds it only briefly (about half a second to a second), and moves off, so the camera starts moving soon after the page loads; it then moves through the scene's interesting parts as a smooth flythrough. The camera's path is a centripetal Catmull-Rom spline through the shots, each shot taking its own turn of the route's parameter, so the camera passes every shot at speed and rounds the corners between them rather than easing to rest at each one. It never passes through a building or other geometry, and it never stands still: consecutive shots differ and the loop closes without a pause. A shot that holds is the one deliberate pause, and it is used for the opening view that the image tests hold. `c` switches to Manual, which halts the route's motion at once and takes the camera at the pose the route held that moment, with no drift, and then turns, zooms and pans around the point the shot was looking at, through the engine's orbit controls. On a wide screen a left drag turns the camera, the wheel zooms, a right drag pans, and `W`, `A`, `S` and `D` pan (`R` and `F` rise and fall). On a touch screen one finger turns, a pinch zooms, and a two-finger drag pans. Auto glides back onto the nearest point of the route, easing in and out over about 1.5 seconds. `examples/lib/cinematic.ts` holds the route player, the mode and the manual camera, and is generic: each scene gives its own shots, its manual pan speed, how far one scroll flies and how fast `R` and `F` rise, so no route is copied between scenes. The route is a function of the sketch time, so the image tests' held frame is one fixed pose and never drifts. In every scene the **Auto** route never passes through a solid object: the camera flies the route exactly, and a test of each scene proves the whole route clear (`examples/lib/route-poses.ts`). A shot may mark a deliberate pass. The **Manual** camera may pass through anything, but it stays inside the scene's bounds and above the ground (the owner's ruling; see the bullets on the edge of the world and the bounds below).
- **A setting's new value in a toast:** a demo whose key or choice changes a setting names the new value in the showcases' short toast. It posts `page.post('toast', text)`. A demo with the controls HUD shows the line through the HUD's toast, and any other demo gets one of its own (`examples/lib/toast.ts`). The forest's `Levels of detail: off` is the shape.
- **The controls HUD:** each showcase scene shows a collapsible controls HUD ([D-171](decisions/D-171-showcase-controls-hud.md), the owner's ruling). At rest the scene shows one translucent chevron at the bottom; pressing it slides the panel up, `h` toggles it, and `Escape` closes it. The same chevron and panel serve a mouse, a keyboard and a finger, so a phone shows no separate buttons and the picture keeps the screen. The panel is **tabbed**: one tab per group, and only the selected group's buttons show, so the panel stays short on any screen, a phone included. The tab bar scrolls across, the selected group scrolls inside a bounded panel, and the selected tab is remembered while the panel is open. The tablist is `role="tablist"`, each tab is `role="tab"` with `aria-selected` and `aria-controls`, each group is a `role="tabpanel"`, and the arrow keys, Home and End move between tabs. Every button carries a tooltip that describes its function alone, with no input device named; the tip shows on hover, keyboard focus and a press. A change shows a short toast at the top center, such as `camera: manual` or `Bloom: on`. The groups are Camera, Time of day, Atmosphere, Lighting, Post and Quality, and a scene shows only the groups it can support. `C` and `H` show as small key badges, since only the camera and the controls carry a shortcut. `examples/lib/hud.ts` holds the shell, `examples/lib/controls.ts` holds the model, and the sketch posts the model with the `hud` message, so it never touches the DOM. A preset above the GPU path's highest stays in its row, disabled. So does an effect that needs a heavier preset. Its tip gives the reason. The button keeps its focus ring, so a keyboard user reads the same reason that a pointer user sees on hover, and it posts nothing.
- **The time of day is a dial:** the Time of day tab shows a round dial instead of a straight slider, so the hour wraps round from night into the next dawn (the owner's ruling). The ring holds the sky's color at each hour, with midnight at the bottom and noon at the top. Its readout shows the hour as a clock time and its name: Midnight from 23:30 to 00:30, then Night, Dawn, Morning, Midday, Afternoon, Golden and Dusk. A drag round the ring, a tap on it, the arrow keys (a quarter hour) and Page Up and Page Down (an hour) set the hour. The dial is a `role="slider"` whose value text names the hour. Auto and Studio each turn on with a press and off with the next. A second press on Auto holds the hour that Auto reached. A second press on Studio gives back the hour it took the place of. Auto starts from the hour on show, so turning it on never jumps the sky. While Studio is on the dial dims, and while Auto runs the knob glows. A slider whose model carries a `dial` draws this way (`HudDial` in `examples/lib/controls.ts`). The dial and its buttons size down on a phone.
- **The sun's layers:** a light's layer mask picks the objects that cast its shadows. The showcase suns take `SUN_LAYERS`, the default and the interior layer, so an object a visitor may enter still blocks the sun (the owner's ruling). Without the interior layer, the rock of a cave or the walls of a room would let the sun through onto what they hide. What fills the air casts no shadow.
- **The stage owns the sky, fog and environment switches:** the stage writes the sky, the fog and the environment light every frame, so a scene that turns one off with its own call to the scene has it back one frame later, while the toast says it is off. So the HUD's Sky, Fog and Environment buttons call `stage.show`. The stage leaves each part that is off out of every later frame and mood, the studio included. A part that is off is written once, when it turns off. Sky off also turns off the environment light, since the scene takes that light from the sky. `examples/lib/stage.test.ts` checks it without a browser.
- **One key table:** `examples/lib/cinematic.ts` owns every key of a showcase scene: `C` for the camera, `W`, `A`, `S`, `D`, `R` and `F` for the Manual camera, and the `H` and `Escape` that the page's controls answer. A scene adds a key through `createCinematic`'s `keys`, and a key that the table already holds throws. A `D` for the depth-of-field lens would also pan the Manual camera, so one press would do both. D-171 gives a shortcut only to the camera and the controls, so the lens has none. The Post tab's Depth of field button turns it on and off. The unit test `examples/lib/cinematic-keys.test.ts` fails on a clash, and on a showcase scene that reads a key itself.
- **The effects start on:** the standard for a showcase scene is that every effect with a subject in it is on at the start ([hard rule 47](../AGENTS.md#hard-rules), [D-171](decisions/D-171-showcase-controls-hud.md#the-effects-a-scene-opens-with)). The engine's own defaults stay off, so the scene's first `post` settings turn the effects on. The Post buttons turn each one off and on, and a button's first state matches those settings. Creek and Island open with automatic exposure and the vignette off. Skyway opens with automatic exposure off.
- **The loading overlay:** `examples/lib/run.ts` draws a solid loading overlay over the canvas before the engine starts. A phase whose work is counted shows its percentage over the bar and the count under it: the engine reports the core file's bytes against the length that the server announced, and `examples/lib/progress.ts` reports a scene's file bytes the same way from `assets.onProgress`. A phase with no countable total shows no percentage and keeps the bar moving: the engine's stages, and the build phases that a scene posts (`page.post('loading', ...)`). A phase's percentage never falls while it runs, so the number always measures the work that the label names, and a counted phase that reaches its whole leaves its bar at once. Across the whole start the figure can fall: a counted phase that reaches its end returns the card to the engine's stage, and a file that starts later begins a new measure under the same label. The overlay fades out once the scene has settled, so a scene that reports its stages fades it once. It shows the error text instead when the start fails. A screen reader hears the phase and its percentage at each tenth, never a chunk.
- **Downloads start together, and a live scene fills in:** a showcase scene posts its first loading message on its setup's first line. A live page draws its first frame without its model files. Then it starts every model download at once, and each group of models stands as it lands. The bar under the demo's title counts the groups that stand, from the scene's `growing` messages. This holds on WebGL2 too: it takes the pipelines that a later frame adds. A device without parallel shader compiles pays one slow frame for each new program. A held frame, a replay (`engine.held`) and `?grown` start every download on the setup's first line with `assets.preload`, and wait for every model. They build the scene in one fixed order, so a held picture never depends on when a file lands. The device plans and the cost pages that time the Creek pass `?grown`, so they measure the finished garden. Creek's waiting path also makes the sky's and the room's maps before the scene. The sky's map that a held frame draws with depends on when the GPU makes it. A live page waits for its first frame before it downloads, because the demo servers speak HTTP/1.1, with six connections to a host. Creek's 11 model files, 18.6 MB, started with the setup, hold all six. The first frame's own code and shader files then wait behind them. On the phone network of the timing runs, Creek's live WebGL2 page then drew its first frame at 22.0 s, against 25.7 s before. With the downloads after the first frame, the live WebGPU page drew at 5.65 s, and every model stood at 25.0 s. At full speed it drew at 1.42 s, against 4.56 s, with every model in at 4.46 s. On a live page the stage takes the sky's light map as it arrives, so the scene does not await it at the start. It makes the room's map the first time the studio is picked. Its `ready()` resolves once the maps of the mood on show are in, and a held frame awaits it. Creek's bank row of boulders takes its random draws after the broken rock's, so it stands in the same places whenever its models land. Two draws of the same code can differ on the compatibility path. There, Creek's held pictures moved by up to a third of their pixels, at up to 166 of 255, between runs.
  The engine keeps that order too. While it holds frames or replays, asset calls run one at a time in call order, and a model makes its textures in file order. In compatibility mode, held Creek and Island pictures still differ by tens to a few hundred pixels between runs of the same code ([Image tests](image-tests.md)).
- **Creek's models upload last:** a live Creek loads its models in a later residency group, `'detail'`, so their textures upload after the land's and the cliff's. A second bar, "Textures", counts the textures of every group but the first view's as they reach the GPU. It reads the start's texture stages that name such a group. It holds its figure while a model that lands raises the total ([residency groups](../docs/api/engine.md#residency-groups)).
- **The later group's timing:** six cold starts of each production build ran at `localhost` on a Mac. The group moved neither the first frame (median 1,424 ms before, 1,433 ms after) nor the moment the garden stood (4,647 and 4,665 ms). The model textures were all on the GPU at 5,028 ms.
- **Feature demos that load files start them together:** the demos whose entry has an `assets` field load files. Each starts its files together, after the part of its scene that needs none of them. The character and look-at demos load their sky light and the Knight in one `Promise.all`. The model no longer waits for the sky's code and shaders. On the phone profile, cold, their first frame came at 8.2 s, against 8.55 s. The splat scan loads its room light and its index together. A live page draws once the parts nearest the camera are in, and the rest stream in after. A held frame, a replay and `?grown` wait for every part. Its first frame came at 8.8 s, against 29.1 s, and every part was in at 28.2 s, against 28.7 s. The environment, glTF model and sound demos needed no change. The device pages (`tests/pages/demo-frames.ts`, `tests/pages/demo-device.ts`) forward `grown`, and the splats plan's scan passes it. Of the 18 held pictures, 17 stayed byte-identical. The look-at demo's compatibility-mode picture varies between runs of unchanged code too.
- **The Island's start:** a live page draws its first frame first, on WebGPU and on WebGL2. Once that frame has drawn, it starts the downloads of the trees, the town's three model files and the people and vehicles. The bar under the demo's title counts them as they stand. A held frame, a replay and `?grown` start every download on the setup's first line, and wait for them all. The plan decodes its stored layout as the code loads. It makes the ground's bake, the terraces, the places of the trees and shrubs and the canopy at their first use. So the first loading message shows before that work. The room map is made only when Studio is picked. On a Mac on the phone profile, cold, the first frame came at 6.84 s on WebGPU, against 9.37 s. On WebGL2 it came at 7.97 s, against 23.56 s. At full speed it came at 2.35 s against 3.91 s on WebGPU, and at 2.31 s against 6.98 s on WebGL2.
- **No overlapping geometry:** a demo's and a showcase scene's own geometry must not show a coplanar face or an overlap (the owner's ruling). Two pieces that lie coplanar over one another z-fight and shimmer. A hidden overlap is allowed, and is how a frame avoids a coplanar face. A stone frame at an opening reaches a centimeter into the wall rather than ending on the wall's face. `examples/lib/overlap.ts` holds `findOverlaps`, which tests each pair of triangles; a shared or deliberate intersection is named in `ignore`. Its own test, `examples/lib/overlap.test.ts`, checks its rules on small shapes. No scene's test runs it ([D-170](decisions/D-170-showcase-camera.md)). A scene that builds through the engine keeps no triangle arrays a unit test can read, so a general per-demo check waits for a scene readback, as D-170 records.
- **The edge of the world:** Creek and the Island hide the plain background past the land's edge. Creek's cliff stands in a sea of cloud, whose tops hide every view's edge. The Island's sea reaches the horizon. [D-170](decisions/D-170-showcase-camera.md) asks for a ring of mountains made in code around a scene. The ring comes from `examples/lib/mountains.ts`, and the sheets of haze that close a gorge through it from `examples/lib/haze.ts`. No showcase scene imports either.
- **The Manual camera's bounds:** the Manual camera stays inside the scene's bounds and above the ground (the owner's ruling). Creek's bounds keep it round the cliff and above the cloud's tops, where the cloud hides every view's edge. A scene passes `bounds` to `createCinematic`. They hold the farthest distance from the point the camera turns around, which is the orbit controls' own `maxDistance`. They also hold a disc and a band of heights for that point, and the ground's height. A pan stops at the disc's edge, and the camera moves with the point, so the view does not turn. A camera that would go under the ground rises along its orbit and keeps its distance and bearing; the Manual camera stops at the clearance instead, so a scroll reaches the turf and the sea, and its target rides the ground while the camera holds its height. The bounds' `clearance` sets how far above the ground it keeps: 1.5 m by default, 0.15 m in Creek, whose ground under the water is the stream's bed, and 0.6 m on the Island, where the owner wants a scroll to reach the turf and skim the sea. So Creek's camera may dip under the water but never through the bed, as the owner asked. Pushing against the ground never draws the camera in. A clamp that shortened the distance would walk the camera inward a little each frame. The tests:
  - `examples/lib/mountains.test.ts` checks the crests, the reach and the join under the land.
  - `examples/lib/bounds.test.ts` checks the bounded camera.
  - `examples/lib/showcase-routes.test.ts` checks that every pose of each Auto route lies inside its bounds, so a takeover never moves the camera.
- **The Island's life:** people and cars run finite walks and drives rather than standing or looping for ever. A person walks out and back along a clear line, then fades (a scale down over half a second) and starts again elsewhere on that line; the walk clip stops while they are hidden. A car runs three stretches of a loop set, then fades and starts again on another. The life models' materials are opaque, so the fade is a scale and not an alpha blend.

- **The Island's crows:** fifty crows perch on roof ridges, the keeps' battlements, boats, lamps and walls, and fly between them on each bird's own clock; at night they roost, and the nearest three scatter when the camera comes within 6 m. A perch keeps 6 m from the plan's trees and from every other perch, and a bird claims its perch when it lands. The wings beat in bursts and glide between, with a bow through the turn. Three moving batches, one for the bodies and one for each wing, draw the whole flock in three calls, and the crows cast no shadows; `?birds=` sets the count for a cost run. A bird draws at its own size within 35 m and grows with the distance to six times that, otherwise a crow two hundred meters away reads as a speck of three pixels.

- **The Island's surfaces:** every wall, roof, step and street of the town draws with one shader (`townSurface` in `examples/showcase/island/surfaces.ts`) over three texture arrays of scanned surfaces. A new surface takes that shader with other values, and not a shader of its own, so it adds no GPU program. Stains, streaks, broken plaster, stone joints and the sea's dark band come from the shader, so they cost no download. The textures hold no painted shade: the sun, the sky and the baked bounce light make the shade.
- **The Island's close objects:** an object that a visitor passes within a few meters is a scanned model with public domain rights, or a script builds it in Blender. The live page draws its first frame without any of them. `examples/showcase/island/files.json` lists every file that the scene waits for, with its content hash. `bun tools/samples/island-files.ts` writes the list after a change to a sample file, and a held page stops with an error when a listed file is missing.
- **The Island's bounce light:** `bounce-light.json` holds a baked grid of the light that the town's walls and ground send back. Bake it again after a change to the town's shapes, colors or lamps, with the dev server running: `bun tools/bake-grid.ts "https://localhost:5174/examples/?demo=island&grown&ui=off" examples/showcase/island/bounce-light.json`. The bake stands a light at every street lamp and wall lantern of the town, and takes the windows' mean light in the evening, all at full strength. The page dims that light with the town's lamps. The grid covers the harbor front, the square and the lanes behind them. The rest of the island takes the sky's light alone.
- **Checking a bounce light bake:** `bun tools/bake-grid.ts` takes `--check`, which prints how close the grid comes to exact light on the demo's own surfaces: over all of them, where little sky shows, and on walls with another wall close in front. `--software` bakes with no GPU.
- **The Island's evening:** the street lamps and the windows come on as the sun sets. About half of the windows show a lit room until bedtime, and a few stay lit through the night. The haze drops to almost nothing at dusk. Its gray would cover the whole sky and hide the light where the sun went down.
- **The Island's dusk light:** the bright sky lights the town, warm from the horizon and violet from above. The scene's even light falls to a quarter at that hour. With more of it, the wide-open lens turned the tree crowns into flat green shapes.
- **The Island's harbor front:** `quayside.ts` builds the ground between the harbor street and the water: a gutter, a kerb, a paved walk and steps down to the quay. Loose patches of earth stay off it.
- **The Island's sea floor:** the bed falls slowly past each shelf, and sand, rock and sea grass mix along the shelf's rim. A steep fall under clear water shows the rim as a hard outline from the air.
- **The Island's palms carry the bases of their old leaves.** A near palm's trunk is a spiral of broad leaf-base stubs, the lowest worn flat and the last ones under the crown still long and dry, and the town's shared wood scan gives its bark its grain. Its fronds have twice the leaflets, narrow and folded along their middle. A far palm takes a round trunk and broad leaflets, with about a sixth of the triangles. Both draw with the town's materials, so they load no new texture and add no program.
- **The Island's dry grass stops where it is a pixel high.** Its tufts on the town's banks end 300 m from the camera, where the blades stand about a pixel high. The last tufts shrink into the ground one by one, and the tiles past that range draw nothing. The views keep their look.
- **The Island's ropes and stays are thin lines.** Mooring ropes and a yacht's steel stays draw at least about a pixel wide and grow more see-through as they thin, so a rope fades with distance and never breaks into dashes. A thin line takes the light of one face that looks at the eye, which keeps it even along its length. The ropes share the shader of the soft shade under the vehicles, so they add no program. The yacht's stays are a part of the prop file of their own, `stays`, which the sketch draws with that shader.
- **The Island's pine foot and church dome close their seams.** The pine's root flare repeats a whole number of turns round the trunk, so its bark closes on itself, and its wood takes one normal for each place round the joint. The church dome carries its tiles on round its last segment and has an underside.

- **The shadow range follows the camera:** a fixed range fails here. Shadows fade out at the range's far end, and the Manual camera can dolly out far past it. A quick zoom then carries the whole core across the fade in a fifth of a second, so the shadows appear at once. So each scene passes `shadowReach` to `createShowcaseEffects`: the range it asks for close up, and the sphere of its core. The core is Creek's cliff top and, above Low, the Island's town. The Showroom passes the same reach to its own controls, with its studio as the core. Each frame, the range is the shortest step of a ladder of 1.25 times that reaches the core's far side. It rises at once, also while the camera moves, so the core never leaves the range. A scene whose reach sets `holdWhileMoving`, as Creek's does, keeps the range while the camera moves: it falls only once the need is a whole step lower and the camera stands at rest, because a fall changes the cascade split and the size of their texels in one frame, which reads as the shadows changing as the camera travels. Close-up shadows then stay as sharp as a fixed range gives once the camera rests, and a camera that only flies holds the range it reached. The Island and the Showroom leave the option out and keep the former ladder, which may fall mid-move. The Island needs its longest range of 937.5 m only at its widest views, so holding it would keep 937.5 m for its whole loop and make every cascade 1.5625 times coarser ([D-589](decisions/D-589-shadow-range-holds-while-the-camera-moves.md)). A phone draws at Low, where the shadow maps take the largest share of the frame. The Island then passes no `shadowReach` and keeps a short fixed range. The Island asks the engine for 30 frames a second, as Creek does, and leaves the render scale and the lowest quality tier to it. The frame-budget governor runs on phones and tablets only, so a desktop keeps the full scale. Its models keep their level threshold on every device (`governorLevels: false`): at the governor's limit the church would lose its rose window from across the square, and the keep half its windows. It sets texture anisotropy to 16, for the ground and the walls seen across the island. The far hills lose their shadows, and the town keeps them from the views a phone shows ([D-326](decisions/D-326-island-phone-cost.md)). The engine's automatic distance ([D-168](decisions/D-168-auto-shadow-distance.md)) does not fit here. It follows the farthest visible receiver, which in these scenes is the ground out to the horizon. It would hold the range at 150 m or more and blur the near shadows.
- **The sky, the sun and the moon:** the outdoor moods drive the physical sky, `scene.setBackground({ atmosphere })`, from `timeOfDay` with the physical model ([D-171](decisions/D-171-showcase-controls-hud.md)). The real sun disc lights the scene by day and the moon disc at night, the main directional light is the sun by day and the moon at night, and the lit fog and the light shafts follow that light, so a scene shows sun rays by day and moon rays at night. `Auto` advances the hour continuously and loops, so the sun rises, arcs and sets and the moon does the same, while the fixed moods hold an hour. A whole day takes 80 seconds in Auto (the owner's ruling). The Island's path leans south with one heading all day, so the sun rises in the east, crosses the south and sets in the west, and the moon follows the same plane. `examples/lib/stage.ts` holds the moods and the Auto driver.
- **Night sight:** `createMoods` takes `nightEye`, from 0 to 1. Once the light has left the sky, dim pixels lose color, red first, and lean to blue, as an eye sees in the dark (`examples/lib/night-eye.ts`). Lamps and lit windows keep their color, and so does the dim edge of their light, which the table knows by its orange to yellow hue. It is a color grading table that the final pass reads, so the glow and the focus blur see the same colors as without it. The final pass runs anyway in a scene with bloom, sharpening, a lens effect, HDR colors or a render scale below 1. In a scene with none of these and with MSAA, the table turns that pass on as the dark comes, and the frame graph compiles again. The share follows the height of the sun and eases with the exposure. The studio has none. By day the pass reads no table, and the stage leaves `lut` and `lutIntensity` to the scene.
- **The look follows the light, not the nearest mood:** a scene's own look, such as Creek's fireflies, air, sky lights and caustics, blends between the moods on either side of the hour (`moodMix` in `examples/lib/stage.ts`). Through the dark hours, while the sun is more than 18 degrees under the horizon, it holds Night. Only while the sky has light does it move from each mood to the next. The dawn's look comes in through the morning twilight and is whole at Dawn's hour. A look taken from the nearest fixed mood would jump. At 02:36, halfway between Night and Dawn, Creek's warm dawn caustics would come on at once. The stream would change color in the middle of the night. The stage's own haze factor blends the same way. `examples/lib/stage.test.ts` checks that no mood's share steps between hours a minute apart.
- **The showcase scenes are Creek, Island and Skyway.** A garden on a cliff above a sea of cloud, a
  town on a hilly island in the open sea, and a rainy megacity from a hover car.

### Night town's windows (M3-B2)

Skyway and Night town draw their window panes through the facades example add-on
(`examples/addons/facades/`), in the add-on's pane form
([D-254](decisions/D-254-interior-mapped-facades.md)). The add-on's wall form draws the towers of
Skyway. Night town places a pane on each opening of each building, because its walls keep the
town's own finish, frames and shop fronts.

- **Night town places every pane on its wall.** `eachWindow` in
  `examples/compare/night-town/scene.ts` visits each window of each building's four walls: its
  place, its size, its turn and the row values that light it. The sketch writes that into two
  instance batches, one for the floors above the street and one for the shops, and the add-on's
  pane form draws each pane's room. A pane is as wide as the opening's glass and stands a
  centimeter off the wall, so the wall keeps its painted frame and sill around it.
- **The wall keeps its own surface.** `WALL_WGSL` in `examples/compare/night-town/shaders.ts`
  draws the brick, plaster, concrete or curtain wall, the frame and sill around every opening, the
  roof as wet tar and the neon tubes over the shop fronts. It draws no glass and no room, and the
  windows come from the add-on alone. Night town no longer has a facade shader of its own.
- Each pane looks into the add-on's room: a lamp's pool, a floor, a ceiling, a block of furniture,
  blinds and a curtain in some. The eye's ray meets the room's box, so the room moves in parallax
  as the camera passes, and the view from one side of a window shows more of it than the view from
  in front. three.js draws its own room, from the same window boxes and the same room depth.
- The panes keep their own row values: whether the pane is lit, how warm its light is, the phase of
  its flicker and whether a screen lights it. The scene description still hashes each window's bay,
  its floor and its building's lot, so both engines light the same windows, and a few rooms still
  go on and off every so often.
- The add-on lights the town window by window as it starts, on its power-on wave, and each pane's
  light rises on a damped spring once the wave reaches it. Night town's own shader had no such
  wave: its town was lit from the first frame. The wave changes only the panes' emissive light, so
  the lights that the ramp measures are untouched.
- **The look moved where the add-on draws more than the old shader.** A shop window now shows the
  add-on's room instead of the painted shelves, and the mullions and transoms inside each glass are
  behind the pane, so the glass is one sheet. The painted frame, the sill and the shop neon stay.
  The add-on's rooms bring their own lamp pool, furniture, blinds and curtain, so each window shows
  a room rather than a painted pane.
- The add-on's own cost is about 1.0 ms of GPU time a frame against a plain wall on both WebGPU
  paths at every preset, and 0.85 ms at Low and 0.05 to 0.49 ms at Medium, High and Ultra on
  WebGL2. That run's High and Ultra cells on compatibility mode and WebGL2 drew Medium's settings,
  so they measure Medium's work, and the spread over those three cells is the run's. The figures come from a quiet
  window on a Mac's M3 Max in Chrome 156 at 1920 by 1080
  ([run](tested-devices/macbook-pro-m3-max-chrome/20261027-093120-facades-cost.md)). The add-on's
  README gives them and the command.

### Skyway (M3-C1)

Skyway is the third showcase scene. It flies a hover car through a rainy night city. The scene
shows the engine at scale. It draws 6,000 to 16,000 hover cars on 480 sky lanes at 12 heights.
Its towers are one instanced batch, whose windows light one by one. It adds 162 street lamps on
posts at the kerbs, each with an arm over the road, three searchlights, rain,
and a hero car with two screens.

- **The lanes cost nothing per frame.** Each car is a row of one of four instance batches, one for
  each heading. Its place along the lane comes from the row's start offset, its speed and the frame
  clock. The shaders guide holds that contract ([Surface functions](../docs/shaders/surface-functions.md)).
  A preset draws fewer cars by lowering the active row count. The rows are shuffled once, so a
  thinner preset thins every lane alike. The traffic-lanes example add-on owns this
  (`examples/addons/traffic-lanes/`), and Skyway uses it.
- **The lanes keep to the right, at 12 heights.** `skyLanes()` in `layout.ts` lists every lane.
  Each heading flies on its right of the street's center line, in two lanes. The streets along z
  fly half a level above those along x, so crossing streets never share a height. Every car of a
  lane flies at the lane's speed, so the cars keep their gaps. At High a lane carries a car about
  every 96 m. Beside them, a few dozen roaming cars fly routes of their own down the streets'
  middles: they turn at junctions, change height and stop at the kerb now and then
  ([D-277](decisions/D-277-skyway-driving-and-traffic.md)).
- **A hull's vertices are what a lane pays for.** Every face of the vehicle hull carries its own
  four vertices, so a car is 72 vertices for 36 triangles, and each pass that draws the lanes pays
  for them, the reflections' depth prepass among them. `createVehicleHull` therefore takes a detail
  as its third argument. The light hull shares each vertex between the faces that meet at it, which
  draws the same triangles from 24 vertices and shades the body as one smooth shell instead of
  faceted panels. Skyway draws the light hull at Low, the preset a phone runs, and the full one at
  Medium and above. At Low, at the pixel size of a cloud phone's screen, that cuts the frame from
  3.79 to 3.06 ms of GPU time on WebGPU and from 7.09 to 5.38 ms on WebGL2, and the traffic's own
  share from 1.33 to 0.64 ms and from 2.81 to 1.11 ms
  ([D-246](decisions/D-246-skyway-vehicle-vertices.md)). Skyway now draws the add-on's flying
  car, a smooth lofted hull, at the same two details
  ([D-277](decisions/D-277-skyway-driving-and-traffic.md)).
- **A moved row needs a larger bounding sphere.** The engine culls each row by its mesh's bounding
  sphere. A vertex offset carries a car up to the lane's length from its row's origin. Each batch
  therefore gives its rows a radius that covers the lane, with `batch.setBoundingRadius(span)`
  (documented in [Instances](../docs/concepts/instances.md#culling)).
- **The windows are a world-space grid.** One window is the same size on every tower and on every
  face. It never stretches with a building's scale. A lit window shows a small room in parallax:
  a lamp's pool, a floor, a ceiling, a block of furniture, blinds that some rooms draw down and a
  curtain in some. Where a window covers less than a pixel, the face fades to its average light.
  The grid then never shimmers. The facades example add-on owns this
  (`examples/addons/facades/`), and Skyway uses it ([D-254](decisions/D-254-interior-mapped-facades.md)).
  A wall seen along its length keeps its floors as bands of light, because each axis of the grid
  fades alone.
  The wall pages and the window codes are made in code when the scene starts, so the add-on ships
  no image. Street level is a band of lit shop fronts, also from the add-on.
- **The skyline is a plan of boxes.** `skyline.ts` plans the setbacks of the tall towers, the edges
  and machines of the roofs, the neon, the blade signs, the covered bridges and the city beyond the
  streets, and `rooftops.ts` draws each kind as one batch ([D-575](decisions/D-575-skyway-skyline.md)).
  A bridge hangs between two lift towers, half way between two levels of the lanes. The plan drops
  a bridge near the camera's route. The driven car, its camera and the roaming cars ease over a
  bridge or under it on a ramp, and `skyline.test.ts` flies all three. The rain stays out from under
  the bridges ([D-574](decisions/D-574-rain-under-roofs.md)).
- **Trails, spray and sparks.** The hero car's two nozzles leave joined strips of light. Its spray
  and its vapour take the scene's light. The blade sign nearest the route is broken: it flickers,
  and throws sparks whose three point lights light the wall beside it. `effects.ts` holds the
  trails and the sparks.
- **Parts that a measurement leaves out.** `?without=` takes a list of names: `towers`, `outer`,
  `roofs`, `neon`, `bridges`, `ground`, `lamps`, `beams`, `signs`, `stains`, `masks`, `softlamps`,
  `mist`, `traffic`, `roamers`, `rain`, `lit`, `trails`, `sparks`, `shadows` and `ssr`. `neon`
  takes the blade signs and the sparks with it. `?view=cockpit` opens a held frame in the seat.
- **The wet road, walls and car, the glass and the rain's particles.** `wet.ts` holds the weather
  add-on's wetness (`examples/addons/weather/`). The city ground keeps its plan, pavements, kerbs
  and lane paint, and the add-on's block adds the water to its surface, with rings only where the
  puddles stand; it reflects from the screen and takes no planar pass. The towers, roof steel,
  bridge casings, lamp steel, hero paint and hoops take the add-on's standard wetness, so the rain
  darkens and glosses them, and the Storm button raises the rain from clear to storm and wets them
  again. Two batches of `'stain'` decals lay oil and rain water in the road along the route, and
  the lamp steel takes a surface mask made in code, with rust, dirt and wear. The hero car's canopy
  carries the add-on's windshield drops, and the splashes on its roof and the vapour from its
  nozzles are particle systems from the add-on, which wraps `@null3d/particles`. The falling
  streaks stay the core's draw from a vertex count. The Rain button hides the streaks, the
  splashes and the vapour and dries the glass.
- **Soft lamps and local mist.** Twelve street lamps, three on each street of the route, split
  their light between a point light and a shadowed spot light with an angular size of 0.08, so the
  post's shadow softens toward the road. The preset's shadow tile budget draws four, eight, sixteen
  or twenty-four tiles. Four boxes of local mist hang low over the route's streets and take the
  lamps' and the searchlights' light from the lit fog.
- **The power-on wave** lights the city from the middle out over the first second, from the frame
  clock. Each window waits for the wave to reach it and then rises on a damped spring, which
  overshoots slightly and settles. A held frame therefore always shows the same city.
- **The lights.** The city holds 162 lamp lights, twelve soft-shadow spot lights beside the lamps
  of the route's streets, and three searchlights. The traffic moves six
  point lights to the nearest cars, and the hero car adds an engine light and two nose lamps, and the broken sign's sparks three.
  Its windows, signs and the other cars' lights are emissive surfaces. The engine lists at most 1,024 lights in a frame. The plan's
  1,000 to 4,000 real lights through the fog therefore waits for the many-lights work (M3-F3). The
  volumetric fog is on, so the searchlights draw their shafts through the rain.
- **The effect layer.** The traffic, the rain, the signs and the hero car sit on `EFFECT_LAYER`
  (`examples/lib/layers.ts`). A ray for solid objects meets the towers and the ground alone. The hero car's own meshes also carry `HERO_LAYER`
  (`layout.ts`), which nothing but the road's mirror camera draws.
- **The road mirrors the car.** The screen-space reflections never show the hero car, because its
  underside never comes on screen. A scene pass draws it with a camera under the road, turned about
  the road's plane, into a texture. The ground reads that texture by the pixel's place. The pass
  names a clear color, so it draws no background, and the texture holds the car on black. The
  ground adds it over its own shade where it is wet, and strongest at the angles a driver looks
  along it. The turn that the mirror takes is held by `reflection.test.ts`.
- **The camera.** The route is a circuit of four street canyons. It climbs from the south entrance
  to the tower tops, and dives back down. It follows the street center lines of the plan, so it
  never enters a block. `route.test.ts` samples the whole loop through the player's own
  interpolation. It fails on a sample inside a building. In Auto the hero car flies ahead of the
  camera, in the middle of the frame.
- **The user drives the car in Manual.** W and S speed it up and slow it down, A and D turn it, and
  R and F climb and sink. The towers are boxes that the car slides along or lands on. The chase
  camera pulls in before a tower that would hide the car, so the car stays in view, and eases back
  out when the tower clears. A turn that would put the chase camera in a tower is refused for the
  car and for the camera: the car keeps its heading, so the camera stays behind it and stops
  against the face rather than sliding along it, and both turn again once the way is clear. The
  check measures the camera at the user's own zoom, not at the shorter distance the pull has taken
  it to, so it also refuses a turn that a pulled-in camera could make.
  `drive.test.ts` flies it frame by frame. A drag swings the camera round the car, and a touch
  screen drives with an on-screen pad. V and the View buttons put the camera behind the car or
  in its seat. The camera flies over the canopy into the seat and back out. The hero car has a
  cockpit under a tinted glass canopy, with its screens on the dashboard and a touchscreen console
  that repeats the controls. The other cars have tinted windows
  ([D-277](decisions/D-277-skyway-driving-and-traffic.md)).
- **No ring of mountains.** The opening view reaches the horizon through the rain's haze. The
  fog takes the sky's own color in each direction, the air's scattering on far objects is twice the
  real air, and the lit fog and its shafts start on. Four rings of slim towers past the streets
  carry the city on for 600 m on each side, and the ground plane reaches 2.1 km. A ring of
  mountains would stand behind them and add nothing.
- **The sun's shadows start on.** They reach 700 m in three cascades, with edges that soften with
  distance from the sun's angular size, and the towers' walls are pale by day and dark at night.
- **Light brighter than white.** On an HDR screen the lamps, the neon and the trails shine brighter
  than white (`hdrDisplay` in `examples/demos.ts`, [D-573](decisions/D-573-light-brighter-than-white.md)).
- **Post starts on.** Bloom, the vignette, ambient occlusion, motion blur and local exposure start
  on. A night city of neon and lit windows reads flat without the glow of its lights, the traffic
  smears along its lanes, and the canyon's shade and the signs above it share one picture. The
  owner has not reviewed the look yet.
- **Time of day.** The scene takes its full time of day from the shared stage, as the other
  showcases do. It offers the same hour dial, with Auto and Studio, over the whole day. The physical
  sky draws the real sun by day and the moon at night, and Auto moves them across the sky. The scene
  sets the stage's scales for a scene lit by its own lamps. The exposure is 4.5, the
  environment light 2.2 and the sky's brightness 2.6. The stars take 0.12 of their brightness,
  because a lit city in the rain hides all but the brightest. It lowers the cloud cover to 0.45. The scales
  hold through the whole day, because the physical model's own exposure already falls by day and
  rises at night. Scaling them again by the hour would make midday darker than dawn. The stage
  writes the scene's lit fog with every hour, through its `volumetric` option.
- **The city's lights follow the hour.** The stage reports the share of a town's own lights that
  the sun allows (`stage.lamps`). The scene gives it to the facades' windows and shop fronts, the
  street lamps and their heads, the searchlights and the signs. Every lamp's light and every
  searchlight fades with the share. A sign keeps nearly half its light by day, as a lit sign does.
  At Night the share is 1 exactly, so the held frame draws every light at full strength.
- **Storm is weather, not an hour.** The Atmosphere group's Storm button calls the stage's
  `setWeather`. That gives full cloud and fog 2.4 times as dense. The sky and the light fall to a
  third and to a half, and the rain is 1.8 times as heavy. The weather clears when the button turns
  off. It works at any hour, so a storm at dawn is a storm under a dawn sky. A held frame has no
  buttons, so its address takes `?storm` as well as the hour.
- **The HUD** keeps Camera, Time of day, Atmosphere (Fog, Rain, Storm), Lighting (Shadows, AO,
  Environment), Post, Traffic and Quality. The scene's own controls reach the shared router through its `own` and
  `extra` options. The lens kit owns the vignette and the scene's lens owns the depth of field. The
  Traffic group stands before Quality.
- **The image test draws Night.** At night the light share is 1 and every scale keeps its night
  value. Dawn, Midday, Golden, Dusk and Storm have been drawn and reviewed by eye. Midday reads as
  an overcast city that the fog still layers. Golden warms the towers and the sky, and Storm drives
  the rain through a city of visible lamps.
- **Figures.** A run in Chrome on a Mac measured these, with the grid plan's counts of 30,000 to
  100,000 cars. The listed plan draws a sixth of them, so the table is an upper bound for the
  traffic. The run used the shared stage, the traffic-lanes add-on and its six real lights, and the
  lens kit in the scene. A Mac has an Apple
  M5 Max and a 120 Hz display. The frame-budget governor was on, and the window was parked past the
  screen's edge. The machine carried a shared build load of about 18 at the time:

  | Preset | WebGPU | WebGL2 |
  | --- | --- | --- |
  | Low, 30,000 cars | 118 fps, GPU 5.0 ms | 120 fps, GPU 7.0 ms |
  | Medium, 50,000 cars | 119 fps, GPU 5.3 ms | 108 fps, GPU 11.9 ms |
  | High, 75,000 cars | 102 fps, GPU 5.6 ms | not measured: the run drew Medium's settings |
  | Ultra, 100,000 cars | 91 fps, GPU 5.8 ms | not measured: the run drew Medium's settings |

  The GPU time barely rises from Low to Ultra. The same pixels shade the same towers, and the count
  changes the vertices alone. The scene's updates threw no error at any preset. The run's WebGL2
  pages drew Medium's settings at High and Ultra, so those two WebGL2 cells hold no figure.

  These rows draw the full hull, which the demo keeps at Medium and above. At Low it draws the light
  hull, measured on the same Mac at a canvas of 618 x 1372 device pixels, the size that a cloud
  phone's screen gives the demo: that cuts the WebGPU frame from 3.79 to 3.06 ms and the WebGL2
  frame from 7.09 to 5.38 ms ([D-246](decisions/D-246-skyway-vehicle-vertices.md)).
- **The frame at the show's target.** The figures above predate the roamers, the traffic, the
  console and the cockpit. A run at the head that added them measured the demo again. Each page had
  the quality governor off and the render scale held at 1, so a figure is the same drawing on every
  run. Each figure is the measure window's own frame count over its seconds. It is not the
  engine's `presentedFps` ([D-236](decisions/D-236-final-pass-upscale-build.md)). The cloud iPad Pro 13 in
  Safari drew 58.6 frames a second at Low on WebGL2 and 57.6 on WebGPU, and 44.5 and 24.6 at
  Medium. The cloud Galaxy S24 in Chrome drew 26.1 at Low and 25.7 at Medium, against a display of
  30 Hz. At the preset that the engine chooses, with the governor on, it drew 29.4 of that 30. The
  runs are in [tested devices](tested-devices.md).
- **The split, from switched-off pages.** A second run left one part of the scene out per page at
  Low. It does so because the engine's per-pass GPU times do not split this frame. A tile GPU
  overlaps the passes, and the timer times seven of them alone. The passes after those share one
  figure, named `later passes`. So the named parts of one frame can add up to more than the whole
  frame. One page repeats the first page, so a device's own drift shows beside the parts.

  The iPad holds its display's rate at Low on every WebGL2 page after the first. The first drew
  58.6 frames a second and the rest drew 59.6 to 59.8, the repeated page among them. Its WebGPU
  page, drawn last on the warm device, drew 57.3. So the demo reaches about 60 at Low on WebGL2,
  and misses it by 2.7 frames on the path that the engine picks. The WebGL2 pages cannot rank the
  parts, because they all reach the ceiling.

  The WebGPU page's one measured difference is its upload: 432 KiB a frame against the WebGL2
  pages' 78 to 147 KiB. A Mac's WebGPU page draws the same scene and uploads 27 KiB, so the
  figure is not the scene's data. Both mobile devices keep CPU copies of their textures, and a
  Mac does not. The cause is not measured.

  The phone's pages fall into two bands, and the band does not follow what a page removed. In one
  session the base page and the pages without ambient occlusion, the reflections and the towers
  drew 29.1 to 29.6. The pages without the rain, the traffic and the street lamps drew 25.6 to
  26.0. The second session began at 29.5 and settled at about 25.5 after its second page, the
  repeated base page included. A page that removes work cannot be slower than the page that keeps
  it, so these bands are the device's own state. The reflections cost nothing measurable in the
  session that separates them: 29.1 with them and 29.2 without.

  The lanes' cars are almost the whole triangle count of the Low frame: 2,556,800 triangles against
  48,100 without them. They fly 2.4 km lanes, and the fog's reach is a few hundred meters. Most of
  them are therefore drawn where the fog already hides them. A cull that follows each car's own
  place would be the cheap way to that cost. It needs a per-row place that the vertex shader moves,
  which the engine does not keep.
- **The lens.** The picture's grade, its sharpening, its vignette and the camera's own marks come
  from the lens-kit example add-on (`examples/addons/lens-kit/`). The grade, the sharpening and the
  vignette are the core's own settings, which the kit sets from one look: the grade is the core's
  grading controls, which a job worker bakes into its table, so the kit keeps no table of its own.
  Its one effect draws the color fringes, the anamorphic streak, the grain and the speed blur, each
  off at 0. The streak reads level 2 of bloom's chain with `effectBloom`, so it spreads the light
  that bloom already thresholded and blurred instead of blurring the picture again. Its reads lie a
  share of the picture's shorter side apart, and `tests/image/lens-tube.spec.ts` holds that a thin
  bright tube's streak has no stripes and no hard edge from 180 rows to 2160. D-173 ruling 5
  keeps it to the core's parts: it adds no second way to do any of them. The speed blur follows the
  camera's travel, so a held frame has none. The picture tests in `tests/image/manifest.ts` draw
  each part alone, one look to a test: `lens-grade`, `lens-vignette`, `lens-sharpen`,
  `lens-aberration`, `lens-streak`, `lens-grain` and `lens-speed-blur`. The marks are custom
  effects, so their four tests keep the two HDR tiers; the core's parts draw on all three. The
  streak and the grain move a pixel by a few steps. Their two pictures use a tighter threshold,
  because the default would not see either mark. A later `set` that raises a mark builds the effect
  then. One that lowers every mark to 0 drops it again. So a kit made with every mark at 0 still
  draws a mark that a later call sets.
- **The lens's cost.** The add-on's README holds the look's cost per preset and each mark's. The
  look's work is a fraction of a millisecond, and a lit scene's own frame time moves by more than
  that between rounds, so the cost test measures it above that movement: the page clears the scene
  to its background and the bars that feed bloom, draws the marks' effect eight times in every
  frame, and divides by eight. It draws at a canvas of 3840 x 2160 CSS pixels with the pixel ratio
  held at 2, a 7680 x 4320 buffer, with a render scale of 1, and runs as
  `NULL3D_LENS_COST=1 bun run test:browser -- lens-cost.spec.ts`. Each side takes eight rounds of a
  second, in the opposite order on alternate rounds, and the test reads the effect's own passes from
  the GPU's per-pass timer where the device times them. The core's vignette and grade add nothing to
  a frame, since they run in the final pass; the sharpening value adds the first step's pass at the
  whole render scale. A look that leaves all four of the effect's values at 0 adds no effect at
  all. The quiet run on a Mac's M3 Max in Chrome 156 reads the whole look at 3.1 to 3.9 ms at
  every preset on WebGPU and in compatibility mode, and about a tenth of a millisecond for each
  megapixel of the canvas. WebGL2 keeps no whole-look figure, because its own frame moves by about
  a millisecond between rounds. Each of the effect's four marks resolves on every path, between 0.19
  and 0.70 ms at the highest preset that the run drew on its path. The grade and the vignette stay
  inside the final pass and read under what the method resolves, and the sharpening's first step reads 1.32 ms
  on WebGPU and 1.09 in compatibility mode. The add-on's README holds every cell with its range
  ([run](tested-devices/macbook-pro-m3-max-chrome/20261031-0700-lens-cost.md)).
- **On a phone**, Low draws 6,000 cars, about 900 towers, 162
  lamps, the rain and reflections at a quarter of the render size. Medium draws 9,000 cars and
  raises the reflection scale. A cloud Galaxy S24 measured two windows in a row at Low. The first 5
  s after its first frame presented 7.2 frames a second, with a 95th percentile of 408 ms and a 99th
  of 2,227 ms; the next 5 s presented 29.4, with a 95th percentile of 33.4 ms and a 99th of 66.7 ms,
  which holds the device's 30 Hz display. At the High preset, whose WebGL2 page drew Medium's settings
  and 9,000 cars, the two windows presented 20.9 and 28.0. So the stalls are the demo's first seconds, not its
  steady play: the engine built no pipeline, skipped no draw and rebuilt no table in either window,
  and both windows carry upload spikes of about 1.2 MB, so neither explains the first window. Night
  town's first window had no such stall. A cold phone's first seconds therefore need their own
  measurement before the 60 frames a second target has a device figure.

### Engine features for the showcase

Each feature gets a decision record of its own when it is built.

| Feature | What the scenes use it for | Task | Ruling |
| --- | --- | --- | --- |
| Per-row values in instance batches | Grass that sways out of step, with a tint per blade | M2-EX13 ([D-127](decisions/D-127-row-values.md)) | D-117 |
| Environment light from the sky, with time of day | Light and reflections that follow the hour | M2-EX14 ([D-118](decisions/D-118-sky-environment.md)) | D-117 |
| Planar reflections | Water that reflects its banks | M2-EX15 ([D-120](decisions/D-120-planar-reflections.md)) | D-117 |
| Transmission | Water that shows its bed | M2-EX16 ([D-122](decisions/D-122-transmission.md)) | D-117 |
| Depth of field | A focus on the subject | M2-EX17 ([D-119](decisions/D-119-depth-of-field.md)) | D-117 |
| Temporal anti-aliasing, a prototype first | Dense grass without shimmer in motion | M2-EX18, not for 1.0 ([D-129](decisions/D-129-temporal-anti-aliasing.md)) | D-117 |
| Batch shadows | Grass and plants that cast and receive shadows | M2-R6 ([D-115](decisions/D-115-batch-shadows.md)) | D-117 |
| The particles add-on | Spray, leaves and fireflies; sparks, smoke and debris; rain and steam | M2-EX20 | D-132 |
| Light shafts and lit fog | Sun through trees, and a glow around lamps and headlights | M2-EX21 | D-132 |
| Screen-space reflections | Wet streets, puddles and polished floors | M2-EX22 | D-132 |
| Contact shadows | No light gap where an object meets the ground | M2-F12 | D-132 |
| Bump and displacement maps | Detail on stones, bark and ground | M2-J4 | D-132 |
| LOD groups | Dense, complex geometry far from the camera | M2-I4 | D-132 |
| Joint overrides, with a look-at helper | Soldiers that aim and heads that turn, on top of their animation | M2-EX24 | D-142 |
| Per-object motion vectors | The base for a later temporal anti-aliasing, motion blur and better screen-space reflections | M2-EX25 | D-142 |
| Physical sky and atmosphere | Skies of every scene, with distant objects tinted by the sun's angle | M2-EX26 | D-142 |
| Projected decals | Craters and scorch marks, street paint and puddles, moss on rocks | M2-EX27 | D-142 |
| Area lights | Shop windows and neon, studio light | M2-EX28 | D-142, D-145 |
| Light probe grid | Colored bounce light in streets, light under trees | M2-EX29 | D-142 |
| Clearcoat and sheen | Car paint, wet stone, cloth and velvet leaves | M2-EX30 | D-142 |
| Automatic exposure | Changes of mood, and the step from a lit street into shadow | M2-EX31 | D-142 |
| Box-projected reflection probes | Reflections of streets and rooms | M2-EX32 ([D-149](decisions/D-149-reflection-probes.md)) | D-142 |
| Weighted blended transparency | Smoke and fire, and glass: `blending: 'weighted'` | M2-EX33 | D-142, [D-150](decisions/D-150-weighted-blended-transparency.md) |
| Impostors and merged far geometry | Forests, skylines and hills far from the camera | M2-EX34 | D-142 |
| Terrain, an add-on | The terrain and water demos, and the Island's land | M2-EX35 | D-142 |
| Subsurface and foliage translucency | Sunlit leaves and petals, and characters' ears and hands against the light: `diffuseTransmission` on standard and custom materials. Skin, wax and marble: `subsurfaceRadius` and `subsurfaceColor` on standard materials, a screen-space blur on High and Ultra | M2-EX36 ([D-153](decisions/D-153-subsurface-and-translucency.md)) | D-142 |

The particles demo and Creek use the particles add-on. The comparison scenes draw their particles with sprites behind a small interface of their own. Their look pass moves them to the add-on. Motion blur and global illumination come in M3 ([D-132](decisions/D-132-showcase-look-and-features.md)).

### The order the demos take the features

A demo takes each engine feature as it lands, not all at once. A scene is ready for its look pass when every feature it needs is on main.

- **Creek** takes lit fog and its light shafts, the physical sky, the water add-on and the particles add-on.
- **Night town** takes screen-space reflections, area lights, reflection probes, decals, automatic exposure and the weather add-on's wet street.
- **Battle** takes the particles add-on, joint overrides, weighted blended transparency, decals, terrain and the physical sky.
- **Skyway** takes the weather add-on's wet road, windshield drops and particles link, beside its facades, screens, traffic lanes and lens kit.
- **Factory**, **forest**, the **campfire glade** and the feature demos take the sky, the exposure and contact shadows where they fit. A surface that suits clearcoat takes it.

The owner reviews each scene's look before its references are remade. Every scene holds the display rate at its preset, as the other demos do.

### Creek

Creek is a garden on the flat top of a round cliff that stands in a sea of cloud. A clear creek crosses the top from rim to rim. A spring pool near the middle feeds it, and it leaves over a lip at each end. Behind the creek lies raked gravel with moss islands, and a hill rises to a terrace with a bronze Buddha. The statue, the gate, the lanterns, the boulders and the plants are models finished by script in Blender, loaded from the sample content ([D-378](decisions/D-378-vegetation-add-on-removed.md)). Code makes the rest: the land, its textures, the walls, the rocks, the steps, the water, the clouds and the air.

| Part | How it is made |
| --- | --- |
| Land (`land.ts`) | The cliff's top: the creek's bed and its pool, the gravel and its moss islands, the hill and the terrace. The hill's front and right side stand in rock shelves of different heights, which run out into the slope in places. Moss covers the rest in patches between shelves of bare rock, and it runs down the creek's banks to the water. Everything that stands on the ground asks this module for its height |
| Walls (`cliff.ts`) | Gray-green volcanic rock that hangs from the rim into the cloud, in steep pillars with deep cracks. It is one mesh, and its top row lies on the land's rim, so the two meet with no seam. The broad faces stand near upright, because a face that leans back catches the blue of the sky |
| Clouds (`clouds.ts`) | The sea of cloud, a field of heights from a map of billows made in code. One sphere round the camera follows each view ray into the field, so the billows have soft edges and the walls sink into them with no line. A far dome carries the overcast and the far sea. In the evening and at dawn it also lays a thin violet layer over the sky, and the glow of the low sun over the sun's own bearing. Both follow the sun's height, and the sky's clouds, the stars and the moon show through the layer |
| Kept clouds (`cloud-turns.ts`) | At High on WebGPU, a compute pass marches some pixels of the open sea of cloud in each frame, and carries the others along with the camera and the clouds' drift. The sea keeps the picture's full resolution. A round takes half a second at most, so a frame marches one pixel in 16 at 60 frames a second, one in 8 at 30, and one in 4 at 10 to 15. A fast camera or light takes fewer frames too, and a cut marches every pixel. Reading a moved pixel softens its edge, so the material makes the edges that it shows stronger again, which brings no lost detail back. A pixel that comes into view marches in that frame. In hold mode and in a replay, every frame marches every pixel. Where rock ends a view ray, the cloud's material marches as before. The pass keeps 16 bytes for each pixel, and leaves with the preset High. Low and Medium go without it, and Ultra marches every pixel. `cloud-turns` in the address holds the turns of a round, and 1 marches every pixel |
| Garden (`garden.ts`, `steps.ts`) | The statue on its slab, the roofed gate with its dragons, the lanterns, the boulders, from seven model files with their own lower levels. Rough rocks made in code stand in broken runs in the edges and faces of the hill's shelves. Each model sits on the lowest ground under its footprint. `steps.ts` lays the flights of stone steps from the creek to the terrace |
| Plants (`plants.ts`, `valley.ts`, `foliage.ts`) | Pines, maples, garden ground plants, ferns and sedges from four model files. `foliage.ts` draws the pictures that the shrubs, the sedges and the small conifers wear, in code: two leaves and a blade with veins and relief, and the needles. The trees stand by hand where the concept has them, and rules place the ground cover from one seed. On the cliff's wall, plants hang in groups of three or four, only where the rock beside the root carries them. Each takes less light the more rock stands out round it, and lets little of it through, or it would glow in the shade. Each kind draws as one instance batch for each part, through the shared wind material (`examples/lib/sway.ts`) |
| Stones (`stones.ts`) | Mossy rocks in and along the creek, as instance batches with shadows. The rocks in the current copy the garden's boulder models. The banks and the gravel's islands wear dark stones cut by flat faces, made in code as the cliff's edge stones are. Along the banks they stand in groups of three sizes that touch, sunk by a third or more, with half of each large one in the water. A row of them ends the gravel at the hill's foot. Pebbles lie on the bed and cast no shadow |
| Water (`@null3d/water`, `river.ts`) | One river sheet from lip to lip, which takes the creek's bed and current as functions of each point, so the water flows out of the pool both ways. `river.ts` holds the sheet's shape. `waterLip` in `lip.ts` gives the uneven line of each edge, which the sheet, the fall and the rock share, so they meet with no seam. The lip's rock keeps one level, since a simpler mesh would throw a shadow on the bed close by. `lip.test.ts` holds the rock of each lip against the mesh that the add-on builds from it. A reflection pass mirrors the sky, the bed shows through, and a foam map marks the stones that break the surface. `createWaterfall` pours a fall from each lip into the cloud, and `createUnderwater` draws the view under the surface |
| Leaves, fireflies and air (`flora.ts`, `air.ts`) | Leaves that float on the current, fireflies at dusk and at night, motes of dust that glow in the low sun, and mist over the water. Each is a particle system of `@null3d/particles` |
| Light and look (`lights.ts`, `look.ts`) | The light on the falls' spray, the moods' own sky lights at dawn, golden hour and dusk, the tone curve, and the air: height fog with the engine's lit fog and light shafts (the stage's `volumetric`) |
| Route (`route.ts`) | The Auto route opens on the whole cliff from the front and circles it over the cloud. It runs low along the creek, dips under the water for about six seconds, and climbs straight back to the opening view. It never turns to the sky or holds on the sun or the moon (the owner's ruling). `route.test.ts` keeps it clear of the ground, the walls, the plants and the cloud, and keeps its aim within 5 degrees of level or below |
| Sound (`sound.ts`) | The creek, the falls, the wind and the leaves ([Sound in the demos](#sound-in-the-demos)) |

**The water is the add-on's.** Creek draws its water, its falls and the view from under the water through `@null3d/water` ([D-257](decisions/D-257-water-addon.md)), and keeps no water code of its own.

**Creek's air is the wind add-on's.** `createWind` makes one field for the garden, whose box follows the camera. The plants, the water, the falls, the air and the sound read it. A light breeze blows between long gusts (`setSurges`). Each gust blows hard for a few seconds from a heading of its own, the trees and the ground cover lean with it and swing back past rest as it dies, and the wind's sound swells and falls with it.

The choices, and why:

- **The trees stand by hand, the ground cover by rules.** The trees keep the places of the concept picture. Each ground cover rule scores the ground. A rule scores zero past the rim, in the creek, on the gravel outside its moss islands and in the view to the statue. One seed places the same garden on every device and both GPU paths.
- **The route keeps clear of the models.** The planting leaves out each plant whose room a pose of the route passes through (`valley.ts`), so no pass crosses a crown.
- **The cliff's edge is broken rock.** The stones along the rim are balls cut by flat faces, in two shapes, each stretched and leaned its own way, with bare stretches between them. Plants hang out of the turf in uneven groups and cover part of them. Round copies in even sizes read as a string of beads from the air.
- **The banks are broken rock with gaps.** Their cut stones run from fist size to over a meter, stand half sunk by the lowest ground under each foot, and leave gaps where the moss reaches the water. An unbroken row of round stones of one size reads as eggs from the air.
- **The gravel's lines read from the opening.** The raked lines ring each island, and stand about a quarter of a meter apart so that they show from the opening view. The gravel ends before the creek's bank, so no line runs into the water. It lies level all over, and it ends at a row of stones where the hill starts to rise.
- **The river breaks at steps.** White water starts on a thin line across each step and runs down in a few short tongues, with clear water between the steps. Wide marks in even numbers fill the creek with one pattern.
- **The west fall is the longer one.** It shows from the side against pale cloud in the opening view, so it turns white soon after the lip and runs far down before it melts.
- **The look follows the light.** The caustics, the fireflies, the air and the moods' sky lights blend between the moods on either side of the hour. Dusk and night have no caustics.
- **The reflection leaves out what lies on or under the water.** The pebbles, the floating leaves and the falls sit on a layer that the reflection pass leaves out. The water's plane would cut them away in the reflection, so drawing them there would only cost triangles.
- **The ground cover's tufts blend.** The garden's small shrubs stand where their cut-out leaf cards cover a few pixels, and a masked edge flickers as the auto camera crosses it. Their tufts draw blended, which fades each pixel by the alpha that its map's mip level filters there, so the tufts change no more between frames than the shrubs' opaque bodies do. They cast no shadows of their own, since a blended caster would draw each card's whole quad; the bodies cast theirs. The bodies stay opaque, and the trees keep their masked cards and their card levels. The blend costs about 6 per cent of the frame rate at the opening view on High, and nothing measurable at the low pass.
- **Low and Medium draw the reflection every other frame.** That is the water add-on's default cadence. High and Ultra draw it in every frame.
- **The DSLR switch sets a 50 mm lens.** The lens focuses on the point that the camera orbits, so the focus follows the user's camera.

#### The haze in the low-sun moods

At the low-sun moods, haze can hide the garden under a bright veil. Two settings keep it back.

- **The fog keeps to the sky's mean light as the sun drops.** A fog color taken from the sky 3 degrees up, averaged all around, holds the sunset's glow at dusk. The rest of the sky has gone dark by then. The exposure rises to make up for the dark sky. That fog then shows about four times brighter than the sky around it, and hides every shaded surface. So the physical model's fog turns from the horizon's color to the sky's mean color over the sun's last ten degrees of height. The analytic model does the same ([D-143](decisions/D-143-physical-sky.md#fog-follows-the-mean-sky-light)). The Creek and the Island set the stage's `skyFog`, which leaves the fog's color out, so their fog takes the sky's color in each direction. The engine then holds the haze over near things to about the sky's mean light on every preset, and lets thick fog take the sky's whole color ([D-541](decisions/D-541-fog-sky-color-and-cloud-rays.md)). No picture of the two scenes has shown it at Golden, Dusk and Night yet.
- **The haze is thin.** Creek's stage takes 1.4 of its fog's density in the morning, 1.2 at golden hour and 1.5 at dusk (`haze` in `look.ts`).
- **The shade under a tree takes its leaves' light.** Creek's baked bounce light (`bounce-light.json`) counts each tree's crown and each shrub as a cloud of small balls (`crowns.ts`), as open as the drawn one is from below: 10 percent for the maples, 45 for the pines, 25 for the shrubs. Without them, shade under a crown takes the light of the whole blue sky. Only the bake makes the balls. The bake also burns the stone lanterns at their full light, and the page dims their bounce with the look. Bake again after a tree, a shrub or a lantern moves or changes its color, with the dev server running: `bun tools/bake-grid.ts "https://localhost:5174/examples/?demo=creek&grown&mood=Midday&ui=off" examples/showcase/creek/bounce-light.json`.
- **The Island's light shafts are weak.** Strong shafts light the haze in front of the whole sky, not only where a tree breaks the light. At dawn they turned the sky to one flat gray, and by night they laid a gray veil over the moonlit harbor. They also drew a bright line at the sea's far edge. So their strength is 2 by day, half of that at dawn, and a quarter at night, once the lamps are at full power.
- **The Island's dawn keeps its blue sky.** Its haze is thinner than its fog's own density. A thick haze scatters the low sun over the whole sky and turns it white.
- **The Island's plants follow the preset during play.** The batches hold the plants of the heaviest preset that the engine may try. They stand in the order that a lower share takes them away, so a change of the preset only moves each batch's row count. The switch from trees to cards follows the drawn height in steps of a quarter.

The device plans time the Creek with `?grown`, so they measure the finished garden. Their runs are in [tested devices](tested-devices.md).

## The demos of the geometry package (M2-P2)

Two demos show the geometry package and `mesh.updateVertices`, and each takes the look of the generators demo.

| Demo and scene | What it shows |
| --- | --- |
| extra-shapes: Mirror floor at dusk | A shape from each function of `@null3d/geometry`, in three rows over a polished stone floor at dusk. A reflection pass mirrors them in the floor. The shapes run from gold, chrome and copper to blue-tinted glass and glazed clay. The flat heart glows enough to bloom |
| vertex-updates: Pool at golden hour | A raised stone pool on a deck. A glowing float with a light of its own drifts over the water, and leaves a ring every 0.35 s on a slow swell. Each frame rewrites the water's heights and normals, and `updateVertices` uploads them |

- The water's normals come from the heights of each vertex's neighbors, not from closed-form slopes. Twelve rings and a swell, each with its own slopes, take more lines than the 150-line limit leaves.
- The rings start at fixed ticks of sketch time, from the float's path at each tick. So the hold-mode image is the same however many frames lead to it. While the pointer leads the float, each ring starts at the float's place instead.
- The water's update writes into arrays that the sketch keeps, so it allocates nothing in a frame, as the demo's summary says.

## Groups and titles

The demos' groups are the owner's ruling. In the sidebar's order, they are Showcase, Compare with three.js, Building scenes, Lighting, Light, materials and effects, Motion and interaction, Scale, and Testing and tools. A group shows only when it has demos. Compare with three.js lists the comparisons of `examples/compare/listing.ts`, Battle first.

| Group | Demos |
| --- | --- |
| Showcase | creek, island, skyway |
| Building scenes | generators, mesh-arrays, extra-shapes, vertex-updates, objects, layers, vegetation-wind, rooftop |
| Lighting | environment, translucency, subsurface, reflection-probes, time-of-day, atmosphere, contact-shadows, hero-shadow, bounce-light, baked-light, light-grid, real-light, auto-exposure, light-shafts, area-lights, spot-cookies |
| Light, materials and effects | showroom, aurora, canvas-screen, coat-and-sheen, iridescence-and-anisotropy, property-animation, shader-inputs, water, ocean, weighted-transparency, relief, multiple-views, decals, sea-of-cloud, camera-lens, motion-blur, wet-street, depth-only, tone-mapped, gltf-model, post-effects, sprites-lines, rain, particles, heat-shimmer, security-camera |
| Motion and interaction | character, look-at, input, walk-and-fly, morph-flowers, css3d-labels, picking, gizmos, sound, math, replay |
| Scale | terrain, splats, shared-textures, galaxy, instances, forest, impostors, far-from-origin, large-world |
| Testing and tools | hold-mode |

`examples/demos.ts` holds the list, so this table follows it.

- Each title names the feature, such as "Instancing" or "Render to texture", and the `scene` field names the scene that shows it, such as "100,000 columns". A reader looks for a feature, and the scene tells the demos apart at a glance.
- The folder names do not follow the titles, because the image tests, the code links and the device plans use them.
- The demos that load files carry a "loads files" tag, from their `assets` field. The gltf-model demo sits with light and materials, since its look is what it shows.

## Sound in the demos

The three showcase scenes play sound with `@null3d/sound` ([D-384](decisions/D-384-sound-add-on.md)). Each scene's `sound.ts` makes its sounds and sets their levels from the scene, and its sketch calls their `update` in `onLateUpdate`.

- The island plays the sea from points offshore all round it and the surf from points along the bay's beach. The mixer plays the nearest few of each. It also plays the wind and the leaves in both ears. The wind follows the air's speed at the camera, from the trees' wind field, and rises with height and over open water. The leaves follow the canopy around the camera and the wind. The cars come from the road under them, a group that the traffic writes each frame, and grow louder and higher as they run; the bus follows the same road at its own pitch and idles at its stops.
- The creek plays the creek from points along its middle, louder where its current runs quick, and each fall from the middle of its drop. Its wind and the leaves of its crowns follow the garden's wind field at the camera, so a gust raises them as it passes. The sound follows a rising wind within a quarter of a second and a falling one over about a second, so each long gust swells quickly and dies away slowly.
- Skyway plays the hero car's engine, whose pitch follows its speed, and the roamers and the lane cars as groups. The roamers' places are their batch's rows, and the lanes give the places of the cars that hold their real lights. The rain follows the rain and storm switches, a storm rolls thunder now and then, and the city hums, quieter as the car climbs. From the seat, the glass dulls and muffles the rain and the city.
- The entry's `sound` flag makes `startDemo` start the sound as the demo loads. It adds a speaker button over the canvas's bottom left corner (`examples/lib/sound-button.ts`), above a driving scene's thumb stick. A browser holds a page's audio until the user acts, so the sound starts at the visitor's first click, tap or key. A press of the button turns the sound off or on. Local storage keeps that choice under `null3d-demos-sound`, for every demo and the next visit. A held frame shows no button and plays no sound. Every demo's mix keeps its sources close to what makes them. The island's opening view, six hundred meters offshore and two hundred eighty up, is silent. The sea is heard to about 300 meters and the surf to 400. A car carries about 120 meters and a bus 200, and the square's fountain 50. Each place keeps only the sounds a listener would hear there.
- The sounds are loops and one-shots in the sample content ([Sample content](sample-content.md)). Most are made with ElevenLabs Sound Effects, and the two hover engines are cut from field recordings. They load as the demo starts, unless the visitor turned the sound off.
- A mix is checked by its own signal, not by ear alone. A page records the demo's output by branching the master gain into a `MediaStreamAudioDestinationNode` and a `MediaRecorder`, while a script drives the camera. Compare the recording's level steps, clicks and brightness motion with the source loop's own. A reading no larger than the file's is the file's texture, and any larger reading names a fault. That check showed that a group's voices already start at different points of their one file. A different rate for each member therefore buys nothing, and only changes the group's pitch as the nearest members change. Groups keep one rate, and a voice takes a member's pitch while it is silent.
- The sound demo, in Motion and interaction, shows the add-on alone: a thunderstorm on a moor. Each strike's thunder plays from where it struck, once sound could have crossed to the camera at 343 m/s, and a label counts the seconds. The rain is a loop in both ears, the brook a group of points along its course, and the thunder two shots. Its `sketch.ts` holds the sound, `storm.ts` the bolt and the flash, and `moor.ts` the land.

## The deterministic simulation demo

The demo shows how a game whose server replays its simulation uses null3D: the maths entry, `createMath` and `input: false` together. It sits in Motion and interaction, beside the input and the math demos that it builds on. Testing and tools holds the engine's own test tools, such as hold mode, and this replay is the game's, not the engine's.

- The simulation in `sim.ts` steps an orb hunt by ticks from a seed and a log. It imports only the maths entry's sub-paths and clockwork2's `dmath`, which `examples/package.json` pins, and builds `createMath` on `dmath`'s `sin`, `cos`, `acos` and `exp`. An orb counts when the view points at it from close by, so the look decides the result, and the camera is the simulation's.
- The page part in `page.ts` takes the keys, the mouse, the fingers and the pointer lock itself. It records each tick's input as whole numbers, and steps the simulation with the page's own clock. It sends the sketch two poses and how far the frame is between them. Replay steps a new run from the seed through the log at the same rate. It says whether the replay ended on the run's state, bit for bit.
- The demo's entry sets `pagePart`. Then `startDemo` starts the engine with `input: false`, and on a live page it loads and starts `examples/<name>/page.ts`. It hands the part the element that it takes as `choices`, for the part's buttons. A page of the website's own layout passes that element for this demo too.
- `startDemo` resolves once the part runs. A part that fails to load or start fails the start. The overlay comes back with the reason, also after the first frame, and the caller gets it too. The HUD hides, the choice buttons leave, and the engine is destroyed. The part stops when the page aborts the demo's signal, and when the engine stops drawing (`engine.onStop`). The engine stops drawing as the page destroys it, or at a failure that ends its frames. Its listeners and frame loop go with it.
- A demo that the page aborted while its part loaded starts no part, and the part checks its signal too. If that part then fails, the start still fails, but the page stays as it is. By then the page may show another demo in the overlay's place, the HUD and the choices.
- The held frame draws the sketch alone, with no page part. The sketch draws the run's start, which the simulation computes from the same seed, until a view arrives.
- On a live page the room environment's soft fill arrives after the first frame, so the start waits for none of its work. A held frame waits for it. A fill that the engine's stop cuts short fails with E1420, which the sketch drops. Any other failure of the fill reaches the console.
- `tests/image/demo-interaction.spec.ts` walks and turns the camera through the page's own listeners, replays the run, and holds the replayed camera to where the run left it. It holds the fill's code back until the engine stops, and sees the fill end quietly. It also moves the probe page to another demo while the part loads. The next demo's choices, HUD and overlay must stay as they were, whether the part then loads or fails.

## The owner's decisions on the examples

The owner decided these points about the examples:

- The comparison demos live in `examples/`, as a tier, not as a self-contained app. Their scenes, three.js code and rules come from the separate `null3d-engine/demos-vs-threejs` repository. Its two character models live in the sample-assets repository. Only the owner gives the go-ahead to delete that repository. Its measuring tools stay out: `bench/run.ts`, `bench/parity.ts`, `tests/real-browsers.ts` and `bench/readme-media.ts` do that work here.
- One `examples/` folder serves the clone and the website, as above. The website lays the demos out in its own design, so the examples give it data and a way to start each demo, not a page.
- Demos are procedural first, as above.
- The examples page of a clone lists the demos by group in a sidebar, and runs one in a panel beside it, as above. Each pick loads a new page. `startDemo` names no preset, so the engine picks one for each device. The sidebar shows no thumbnails: they would need image files, and the website's copy of the folder has none.
- Every demo and comparison shows the engine's stats overlay. The overlay shows memory, triangle, object and GPU-time figures, and the page has a switch for it. A three.js page prints the same figures in the same layout.
- The comparison tier's speed runs, the ramp and the fixed counts, run with the overlay collapsed in both engines. A collapsed overlay samples nothing, so the headline figures carry no overlay cost. The three.js side uses the same overlay code and the same rule ([D-116](decisions/D-116-stats-overlay-figures.md#the-overlays-layout-and-rules)).
- The demos must show the engine's power, not one call each. Each feature demo has a rich scene. A showcase tier holds larger scenes from the benchmarks. A feature with no demo gets one.
- The comparison demos show where null3D leads by most, by the figures in [Benchmark results](benchmark-results.md). These are animated crowds (S5's mechanism: 120 against 18 frames per second on a Mac) and deep hierarchies (S2: 3 to 16% of three.js's CPU time). They are also a town with shadows and many lights (S4 and S3). The set is Battle, Factory and Night town. City, from the separate repository, is left out: most of its objects stand still, where three.js ties. Swarms of identical boxes are left out too: they are GPU-bound on phones, and the scene code takes most of the frame.
- Each comparison's headline figure is the largest count that each engine holds on the viewer's device, as [The ramp](#the-ramp) judges it. A ramp finds it by raising the count. At a fixed count, both engines often hold the display rate, which hides the gap. Before a comparison ships, a device sitting runs its ramp on a Mac, the S24+, a Pixel, the iPad and a WebGL-only iPhone. null3D must hold the higher count on every device class.
- The comparisons have a high-fidelity look: shadows, environment light, fog, bloom, ambient occlusion and grading. Each engine draws each effect with its own best technique for the same intent ([D-52](decisions/D-52-intent-parity.md)). The owner reviews both engines' held frames before a scene ships. An effect need not draw pixel for pixel alike in both engines to be on. Each effect stays a switch, and each device class gets one effect level that both engines use.
- Every demo runs by itself and is always interactive, with no switch. It has the camera hand-over and the pointer steering that [Always-on interaction](#always-on-interaction) describes.

## The look of the rendering demos

The owner's bar for every feature demo is the generators demo. Eight more demos take that look (M2-EX9). They are picking, sprites and lines, the large world, the security camera, the glTF model, the character, environment light and post effects. Each stays one sketch under 150 lines that makes its look inline. The three demos that show loading keep their loaded files, and everything around those files is made in code.

| Demo | What it shows |
| --- | --- |
| picking | Six pieces in glazed, chrome, gold, lacquer, satin and gloss finishes stand on pedestals on a turning plinth in a dark gallery. Three spotlights light them, two of which cast shadows, and the built-in room environment gives the reflections. Hover, click, outline and labels work, and a plan on the wall marks each click where it lands |
| sprites-lines | A fountain of sparks at nightfall over a dark pool, inside a stone rim. A reflection pass draws the sparks, the neon helix and the dashed loop in the water, and ripples bend the reflection. The sparks and the lines have colors above white, so bloom spreads them |
| large-world | The drive at golden hour from `timeOfDay`, lit by the sky's environment, with fog that thickens with distance and glows toward the sun. The asphalt, with a white line along each edge, and the grass are textures made in code. Each stretch has its own batch of low hills, 250 to 900 m from the road |
| security-camera | A wet yard at nightfall under a floodlight. The monitor shows the feed as a night camera does: gray, brightened, with scan lines and a band that rolls down, and its panel shows LCD stripes and dead cells up close |
| gltf-model | The BoomBox turns on a turntable in a dark studio. The turntable's polished top mirrors it through a reflection pass. A key light casts its shadow, the room environment gives its reflections, the neutral tone curve keeps its colors true, and depth of field blurs the floor beyond it |
| character | The Knight walks in the snowy yard of a small keep, and each step presses a print. The print comes from the gait's own place in its cycle, which the sketch counts as the engine's blend does. Snow lies on the walls and the boulders by the shader library's cover, and bare beeches stand outside |
| environment | The spheres stand over a polished floor that reflects them and the background. The cycle is the sunset from the HDR file, the studio from the EXR file, the light of the generated sky, in place of the built-in room, and a dusk sky that the sketch computes for `environmentFromData` (`dusk.ts`). The files show blurred behind the spheres. The dusk shows with no blur, and its clouds show as soft streaks. Its sun is a soft gold glow, low and to one side: in the first cycle its light shows on the metal spheres, and in later cycles it turns into view. Its calm sea mirrors the sky, so the metal spheres are gold below, as in the other steps. The studio and the dusk load after the first frame. In hold mode the setup waits for the dusk, so held frames show it, and the studio's held step shows the sunset |
| post-effects | The crates stand at the dead end of a neon alley at night, on wet asphalt that mirrors the neon through screen-space reflections. Depth of field focuses on the outlined crate, an amber bar joins the pink and cyan neon, and a lens grade adds color fringes, an anamorphic streak and grain |

The rules that these demos follow, and why:

- The four demos with a pass use only the directional light, the ambient light and the environment. The security camera's floodlight is the directional light, and a glowing lamp on the pole shows where it comes from. The post effects demo's wet ground has no reflection pass. Smooth puddles from a roughness texture shine with the lamps instead.
- A glowing material, a sprite and a line all draw in a reflection pass. The pool in the sprites demo reflects the sparks, the helix and the dashes.
- The `'night'` preset of `timeOfDay` gives a black sky: three.js's sky model goes dark once its sun is 2 degrees under the horizon. So the two night scenes take `'blueHour'`, which gives a deep blue sky and the moon as the main light. They keep their exposure low, 2 and 1.4, below the preset's 2.9. At the preset's exposure, the neon of the sprites demo turns white and loses its colors.
- Fog that thins with height measures its height from the world's origin. The large world's road is 6,378 km above it, so fog with a height falloff would be clear there. The large world uses plain fog, which thickens with distance alone.
- The cobblestones' normal map comes from the slope of each stone's height in closed form, in the same loop as the color. A pass of finite differences over a height array takes more lines than the 150-line limit leaves.
- Picking turns its plinth and its pieces from `time.now`. Adding `dt` each frame would make the held frame depend on the frame rate.
- Depth of field draws nothing on the Low preset, which phones start on, as [Post-processing](../docs/api/post.md#depth-of-field) says. The two demos look right without it.
- Some demos make the room or the sky environment, or load large files. Their image tests may take 60 s, as the math, instances and generators demos do.
- The post effects demo has screen-space reflections and the lens kit (M2-EX43, [D-172](decisions/D-172-neon-harbour-follow-ups.md)). Its puddles are almost mirror smooth, so the neon and the crates streak down into the asphalt while the dry ground stays matte. The kit adds color fringes, an anamorphic streak read from bloom's chain, and grain that changes 24 times a second, and it owns the demo's grade, sharpening and vignette, so the demo writes no effect of its own. The switch that turns the reflections on for a device that leaves them off lives in `examples/lib/ssr.ts`, which every demo with them shares.
- The comparison scenes keep a lens grade of their own, in `examples/lib/lens.ts`, with a three.js twin that draws the same effect in that engine's half. A comparison draws one description in both engines, so the effect they carry stays the same in the two, and neither takes the lens kit. A scene that is not a comparison takes the kit.
- The security camera demo's monitor has the LCD look (M2-EX43, [D-172](decisions/D-172-neon-harbour-follow-ups.md)). Its shader lives in `monitor.ts` beside the sketch. It draws the panel's red, green and blue stripes when the screen is near enough to show them, and a few dead cells.
- The area lights demo has screen-space reflections (M2-EX43). Its road is smooth where the puddles lie, so the glowing shop windows, the neon sign and the street around them mirror in it, beside each light's own shaped highlight. The reflections stop at a roughness of 0.35, so the dry asphalt stays matte.
- The picking demo has a clickable plan on its wall (M2-EX43, [D-172](decisions/D-172-neon-harbour-follow-ups.md)). The module `screen.ts` beside the sketch draws it from code, with a grid and a square for each click. A click's event carries `uv` and `hasUv` (M3-A1), so the plan marks the square from the hit itself, where the pointer points. The texture changes only when a click adds a mark, so a held frame is the same on every run.

### Frame rates of the rendering demos on a Mac

The figures come from Chrome on a Mac with an Apple M5 Max. Each demo ran at the preset that the engine chose, with the governor on. The display runs at 120 Hz. Each figure is the stats overlay's reading, 15 seconds after the start, five readings a second apart.

| Demo | WebGPU, High | WebGL2, Medium |
| --- | --- | --- |
| picking | 120 fps, GPU 4.9 to 5.4 ms | 120 fps, GPU 3.2 to 6.1 ms |
| sprites-lines | 120 fps, GPU 3.8 ms | 120 fps, GPU 3.9 ms |
| large-world | 120 fps, GPU 2.7 ms | 120 fps, GPU 4.7 ms |
| security-camera | 120 fps, GPU 3.3 ms | 120 fps, GPU 4.0 ms |
| gltf-model | 120 fps, GPU 3.6 to 5.3 ms | 120 fps, GPU 4.8 to 12.5 ms |
| character | 120 fps, GPU 4.4 ms | 120 fps, GPU 4.4 ms |
| environment | 120 fps, GPU 2.2 ms | 120 fps, GPU 4.9 ms |
| post-effects | 120 fps, GPU 4.5 to 5.5 ms | 120 fps, GPU 11.7 to 13.5 ms |

On WebGL2, the two demos with depth of field read 10 to 13.5 ms of GPU time, more than one frame at 120 Hz. The overlay still counted 120 fps. Other helpers loaded the computer during the run, so the WebGL2 timer may count time that the GPU spent on their work. A phone or tablet check at Medium settles it. Depth of field draws nothing on Low.

## The translucency demo (M2-EX36)

The translucency demo shows light through thin surfaces ([D-153](decisions/D-153-subsurface-and-translucency.md)): a garden at golden hour with the low sun behind broad leaves and coral tulips, and a paper lantern that glows from the lamp inside it. The broad leaves and the plants' places are made in code in `examples/translucency/plants.ts`, which also stands the shared ferns, stones and birches round them.

These points set the look:

- Light through a leaf shows only where the camera sees the side away from the light. A camera that looks down on leaves that face up sees their sunlit tops, and few leaves glow. So the camera stands low, under the arching leaves, and looks toward the sun.
- The sun stands to one side of the view. In the middle of the view, its glare and bloom wash out the frame. The demo takes 17:06 of `timeOfDay`, a little higher than its golden hour preset, since a sun 5 degrees up sends too little light through the leaves' undersides.
- The fog and the bloom are lower than the other golden hour demos'. At their values, the haze turns the leaves pale and the sky white.
- One leaf texture serves three slots: its color as the base color map, its alpha as the diffuse transmission map, which lets less light through the veins, and so the veins show dark against the sun.
- The lantern's lamp has an intensity of 0.4. Inside a sphere of 0.2 m, a brighter lamp turns the paper white.
- The tulips' petals lean out at most 0.6 radians, so they open as cups. With the leaves' lean, up to 1.05 radians, they lie flat like umbrellas.

## The subsurface demo (M2-EX36)

The subsurface demo shows light under the surface of wax candles, a jade knot and a soap egg by candlelight ([D-153](decisions/D-153-subsurface-and-translucency.md)). A tea light that casts shadows moves on a scripted loop, and the pointer can lead it.

- The loop passes through the jade knot, one of the demo's best moments (the owner's ruling). Its light threads a gap of the knot and never enters the tube. A shadowed point light inside a closed caster lights nothing outside it ([Shadows](../docs/concepts/shadows.md#which-objects-cast-and-receive)).
- The first loop put the light inside the tube twice and inside the soap egg once in each 25 s. The whole room went dark and bright again in single frames.
- The gap is narrow: the light keeps about 5 mm from the tube, at a height of 5.5 cm. A change of a few millimeters in that height, the loop or the knot's place takes the light into the jade again.
- The pointer can lead the tea light anywhere on the table. A guard (`TeaLightGuard` in `candles.ts`) keeps the light out of the jade, the soap and the candles in every frame.
- Each solid is a set of tubes around segments: the knot's center line, the egg's axis and each candle's axis. The light moves in 2 mm steps and slides along any tube that it meets.
- A push straight out of a solid would jump the light to the far side as the pointer crossed the solid's middle. So the guard keeps the light's place from frame to frame.
- The light heads straight for its goal while nothing stands between them. A straight slide alone can stop in the knot's hole, or in a hollow of the knot's slice at the light's height. The goal then lies beyond the wall.
- So when a solid stands in the way, the light follows a route over a grid of 2 mm cells. A route passes only through cells whose centers keep half a cell's diagonal from every solid. A straight move between two such cells that touch then stays clear.
- The light heads for the furthest cell of its route in sight, up to 32 cells ahead, and so rounds a solid smoothly.
- A goal inside a solid gives way to the nearest place outside it, which a route also reaches. The grid covers the pointer area and every solid's whole place on the table, because that place can lie just outside the area.
- A route counts cells outward from its end and stops a few cells past the light. It counts again only when its end moves more than 8 cells, or when it stops leading the light nearer.
- In Bun on an M3 Max at a load average of 58, the guard takes under 0.1 ms in 99 of 100 frames. It takes up to about 1.4 ms in 999 of 1,000. A count across the whole table takes the longest frames.
- A slide ends with the step that reaches its goal. When a solid holds the goal, the push puts that step back on the surface. Each further step would land there again and gain only the goal's depth in the solid.
- Before this rule, a goal 1e-9 m inside a solid stalled one call of the guard. The call took 1.4 s (a candle) to 9.8 s (the jade). That was in Bun 1.4.3 on the M3 Max at a load average of about 75. The demo's eased pointer reaches such depths now and then.
- With the rule, the same calls take at most 8 ms. A test in `path.test.ts` times a goal a hair inside the soap, the jade and each candle.
- The test of whether a tube holds a place and the push out of it share one helper. When they summed the offset's squares in two ways, rounding made them disagree on a band about 2e-11 m wide at each surface. A goal in that band counted as free, but its last step was pushed out. So the light never reached it, and the follow loop ran all 1,024 legs in each frame, up to 1.5 ms.
- A test holds goals on the very edge of the soap and each candle, 64 rays round each. Before the shared helper, 53 of those goals were missed by about 2.3e-11 m.
- In a frame the light travels as far as its goal moved, plus 0.5 m/s to catch up. So it glides after a solid held it back.
- The guard keeps the light from the candles by the tea light's radius, so that its cup rests against the wax. The cup itself can still cut into the jade and the soap, as on the loop.
- With no pointer, as in hold mode and the picture tests, the guard leaves the scripted loop as it is. A jump in scene time starts the light again from the loop.
- `examples/subsurface/path.test.ts` checks the loop: the light keeps 4 mm from the tube and the egg, and passes through the knot.
- The tests step the pointer's easing with the shared helper's own step, `PointerEase` in `examples/lib/interact.ts`, as the demo does.
- Three tests hold the pointer for 3 s over each place of a 2 cm grid over the pointer area. They run at 24, 60 and 144 frames a second. The light must end within 2 mm of the place, or of the nearest place outside the solids.
- With straight slides alone, 573 of those 6,348 runs ended more than 1 cm short, the worst 55 cm. With the routes, the worst ends 0.8 mm short.
- Other tests point once and let the pointer rest, and sweep the pointer across the table in rows 1 cm apart.
- In every frame the light must keep its margin, and move at most 0.6 m/s faster than its goal. It must end back on its loop.
- Without the guard, the pointer takes the light 14 mm into the jade, to the middle of its tube. It takes it 41 mm into the soap and 58 mm into a candle.
- The 4 mm margin keeps a small change to the loop, the light's height or the knot's place from taking the light inside.
- The near clip of the shadow views does not matter for these solids. It is a thousandth of the range, 3 mm here. The solids draw one side, so their shadows hold only their far sides.
