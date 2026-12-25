<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/logo-on-dark.png" />
    <img src=".github/assets/logo-on-light.png" alt="null3D" width="570" height="240" />
  </picture>
</h1>

<p align="center">
  <strong>High-performance 3D engine for AAA-quality graphics in the browser.</strong>
</p>

<p align="center">
  Built for maximum compatibility. Its tests have run on Macs and on more than 20 models of phone
  and tablet. They cover six browsers: Chrome, Safari, Firefox, Edge, Brave and Samsung Internet.
  Powered by Rust. Made for coding agents.
</p>

<div align="center">

[![CI](https://github.com/null3d-engine/null3d/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/null3d-engine/null3d/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/@null3d/engine.svg?label=npm)](https://www.npmjs.com/package/@null3d/engine)
[![License: MIT OR Apache-2.0](https://img.shields.io/badge/license-MIT%20OR%20Apache--2.0-blue.svg)](#license)

</div>

<p align="center">
  <a href="https://null3d.dev/">Website</a>
  · <a href="https://null3d.dev/demos/">Live demos</a>
  · <a href="#where-it-runs">Where it runs</a>
  · <a href="#performance">Performance</a>
  · <a href="https://null3d.dev/docs/">Docs</a>
  · <a href="#quickstart">Quickstart</a>
</p>

<p align="center">
  <a href="https://null3d.dev/demos/">
    <picture>
      <source media="(prefers-reduced-motion: reduce)" srcset="https://raw.githubusercontent.com/null3d-engine/null3d/readme-media/readme-video-still.png" />
      <source type="image/avif" srcset="https://raw.githubusercontent.com/null3d-engine/null3d/readme-media/readme-video-720.avif" />
      <img src="https://raw.githubusercontent.com/null3d-engine/null3d/readme-media/readme-video-960.webp" alt="A looping video of null3D demos. The camera flies over an island, from the open sea to a church, up to a hilltop tower, and down an avenue of cypresses. In a speed test on one laptop, three.js draws 14 fps and null3D 120 fps. The video then shows a misty creek, a wind-blown meadow and a city at night. The same scene runs on a laptop, a tablet and a phone. The video ends on the evening sea under the null3D logo." width="880" />
    </picture>
  </a>
  <br />
  <sub>Demos from <a href="https://null3d.dev/demos/">null3d.dev</a></sub>
</p>

## Why null3D

null3D aims at four things: AAA-quality graphics, wide device compatibility, speed and coding with agents.

- **AAA-quality graphics.** The engine has physically based materials, sun and lamp shadows, reflections, probe lighting, layered clouds, fog, depth of field and color grading. [Features](#features) lists them, and the [live demos](https://null3d.dev/demos/) show them.
- **Tested on a wide range of devices and browsers.** The same scene runs on computers, tablets and phones. The engine draws with WebGPU, or with WebGL2 where WebGPU is missing, and fits its work to each device. [Where it runs](#where-it-runs) names the devices that pass its full check.
- **High performance.** The work of a frame runs on several threads, and on WebGPU the GPU itself picks what to draw. [Performance](#performance) has the benchmarks, and speed tests that you can run in your own browser.
- **Made for coding agents.** [Two agent skills](#for-ai-agents) come with the engine, and the prompt below starts a scene or a port. Every engine error has a code and a fix, with a [page that explains it](https://null3d.dev/docs/errors/index/). The command line tool lets an agent see and change the live scene.

The core is Rust compiled to WebAssembly, and it runs on worker threads. The page's main thread stays free for the page. You write scenes in TypeScript.

## Ways to use null3D

| | Best for | Start |
| --- | --- | --- |
| **Your coding agent** | Claude Code, Codex, Cursor or any agent that runs commands: describe the scene or the port, and the agent builds it, draws frames and fixes what it sees | [Paste this into your agent](#paste-this-into-your-agent), and install the skills with `bunx skills add` |
| **A new project by hand** | Building a sketch in TypeScript | [Quickstart](#quickstart) |
| **A port from three.js** | Moving an existing three.js or React Three Fiber app to null3D, keeping its look | [Porting from three.js](#porting-from-threejs) and the `null3d-port-threejs` skill |
| **The command line** | Frames without a person watching, image tests, benchmarks and a live connection to the scene | [The `null3d` command](https://null3d.dev/docs/cli/null3d/) |

## Paste this into your agent

Claude Code, Codex, Cursor or any other agent that runs commands builds a scene or a port from these prompts. Change the bold part to your own scene or project.

**New scene**

> Make a null3D scene: **a product viewer with a phone turning on a stone pedestal**.
> Create the project with `bunx @null3d/cli create my-scene`, then run `bun install` in it (needs Bun 1.4.3 or newer). Install the `null3d-develop` skill with `bunx skills add https://null3d.dev/skills/null3d-develop` if it is not installed, and read it. The engine docs are in `node_modules/@null3d/engine/docs/`; start with `getting-started/first-scene` and `concepts/architecture`.
> Write the scene in `src/sketch.ts` with `defineSketch`, and keep HTML and page code in `src/page.ts`. Use only calls that the docs and the engine's type declarations show, and check the `@null3d/*` add-on packages before you write a generator, control or effect yourself. Make no objects, arrays or strings inside `onUpdate`.
> Draw a frame with `bunx @null3d/cli shot --out frame.png`, open the image, and fix what you see. When an engine call or the page fails, read the error code, the fix it prints, and the page `docs/errors/<code>.md` in the engine's docs. Run `bunx @null3d/cli test` before you report the work as done. Show me the final images and the sketch.

**Port from three.js**

> Port the three.js project at **/path/to/project** to null3D in a new folder `my-port`.
> Create the project with `bunx @null3d/cli create my-port`, then run `bun install` in it (needs Bun 1.4.3 or newer). Install the `null3d-port-threejs` skill with `bunx skills add https://null3d.dev/skills/null3d-port-threejs` if it is not installed, and read it.
> Run the skill's scanner on the original project first. Tell me what needs a hand rewrite, what is unsupported, and the workaround you propose for each, before you write code. Capture baseline frames of the original app, then keep the same look and compare each frame with `bunx @null3d/cli shot`. Use only calls that the installed engine's docs and type declarations show. When an engine call or the page fails, read the error code, the fix it prints, and the page `docs/errors/<code>.md`. Run `bunx @null3d/cli test` before you report the work as done. Show me the final frames beside the originals.

**Another engine**

Babylon.js, Unity, Godot and plain WebGL projects have no scanner or mapping. The port is a rewrite by intent. Use the new-scene prompt with the porting instruction: install `null3d-develop` with `bunx skills add https://null3d.dev/skills/null3d-develop` and read it, map each part of the original to a null3D concept from the docs, capture baseline frames of the original before you start, and compare with `bunx @null3d/cli shot`.

Needs Bun 1.4.3 or newer. The prompt reads the engine's docs from the installed package, so it matches the installed version. When an engine call or the page fails, the engine prints the error code, the fix and a link to its page, and the command line tool prints the page and dev server errors that the frame collected. For example:

```text
E1438: the render worker runs null3D 0.1.5, and this page runs null3D 0.1.6.
```

[For AI agents](#for-ai-agents) lists the skills, the MCP server and the files that `create` writes.

## Quickstart

You need [Bun](https://bun.sh/) 1.4.3 or newer. The command line tool writes a new project:

```sh
bunx @null3d/cli create my-game
cd my-game
bun install
bunx vite
```

Open the address that Vite prints. A blue cube turns on a dark background.

In null3D, a scene is called a **sketch**. A sketch is a TypeScript module that builds its scene and updates it every frame, in a worker of its own. This is the new project's `src/sketch.ts`:

```ts
import { defineSketch } from '@null3d/engine';

export default defineSketch(({ scene, geometry, materials }) => {
  scene.setBackground('#101418');

  const camera = scene.createPerspectiveCamera({ fov: 60, position: [0, 1.5, 4], target: [0, 0, 0] });
  scene.setActiveCamera(camera);

  scene.createDirectionalLight({ direction: [-1, -2, -1], intensity: 3 });
  scene.createAmbientLight({ intensity: 0.4 });

  const cube = scene.createMesh({
    mesh: geometry.box({ width: 1, height: 1, depth: 1 }),
    material: materials.standard({ color: '#4a8cff' }),
    dynamic: true, // it moves every frame
  });

  let angle = 0;
  return {
    onUpdate(dt) {
      angle += dt * 0.8;
      cube.setRotationEuler(0, angle, 0);
    },
  };
});
```

[Your first scene](https://null3d.dev/docs/getting-started/first-scene/) explains each line. To add null3D to a Vite project that you already have, follow [Install null3D](https://null3d.dev/docs/getting-started/install/).

When you put the game online:

- **Send two HTTP headers.** They let null3D run on several threads. [Hosting](https://null3d.dev/docs/getting-started/hosting/) shows them for common hosts.
- **Serve the page over HTTPS.** Browsers give WebGPU only to secure pages. Over plain HTTP, the engine draws with WebGL2.

## Performance

null3D is faster than three.js in all three speed tests below, and in five of its six benchmark scenes.

### Speed tests against three.js

Each speed test draws one scene in both engines. It adds load until the frame rate drops below 20 fps, or until the test reaches its top. These results come from a MacBook Pro with an Apple M3 Max, in Chrome 158.

| Speed test | null3D | three.js |
| --- | --- | --- |
| [Battle](https://null3d.dev/demos/compare/battle/): soldiers and mechs, each with its own skeleton and animation | 10,000 at 30 fps, the test's top | Below 20 fps at 597 |
| [Factory](https://null3d.dev/demos/compare/factory/): moving parts of robot arms | 50,000 at 58 fps, the test's top | Below 20 fps at 8,600 |
| [Night town](https://null3d.dev/demos/compare/night-town/): lights in a rainy town | 1,020 lights at 55.9 fps | 1,020 lights at 22.8 fps |

The top of a test is where the test stops, not a limit of null3D. Each test's page plays a recording of both engines side by side, and **Run it yourself** runs the test live in your browser.

Battle builds its characters the usual way in both engines. Each soldier and mech is its own copy of the model, with its own skeleton and animation. In three.js, each copy has its own `AnimationMixer`. The test does not cover crowds that share poses or draw far characters as flat pictures.

### Benchmarks

The benchmarks run the same scene code in both engines. They time the CPU work per frame on the busiest thread, against the faster of three.js's two renderers. These figures come from Chrome 156 on a MacBook Pro, with null3D on WebGPU. Lower is better.

| Benchmark | null3D | three.js |
| --- | --- | --- |
| 500 animated characters with shadows | 1.32 ms (120 fps) | 44.83 ms (22 fps) |
| A scene graph of 5,096 objects, 6 levels deep | 0.35 ms | 3.18 ms |
| A town of 5,000 still objects and 200 cars, with shadows, 16 street lights and fog | 0.34 ms | 1.85 ms |
| 100,000 boxes that move every frame, the engine's own work | 0.22 ms | 0.44 ms |
| A desert of 63,469 objects and about 1.74 billion triangles, time between frames | 1.55 to 2.72 ms | 2.45 to 8.33 ms |
| The same 100,000 boxes, standing still | 0.20 ms | 0.07 ms |

- null3D loses when nothing moves. Any WebGPU frame costs about 0.075 ms of CPU time in Chrome, even an empty one. three.js's WebGL renderer draws the still boxes in about 0.07 ms.
- The moving boxes' figure leaves out the code that moves them, which costs the same in both engines. The whole frame took 2.62 ms against 3.17 ms.
- The desert runs against three.js's meshlet renderer, which is built for huge meshes. Its range covers a walk and a flight, with and without shadows.

From a clone of this repository, `bun run bench:run` measures the moving boxes in both engines on your own computer. The [performance guide](https://null3d.dev/docs/guides/performance/) shows how to measure your own scene fairly.

### Why it is faster

three.js keeps each object as a JavaScript object. In every frame, it walks the scene graph one object at a time, on the page's main thread. That work grows with the object count.

null3D keeps scene data in flat arrays in WebAssembly memory. Job workers process the arrays in bulk, and your code writes straight into them:

```ts
const rocks = scene.createInstances(rockMesh, 10_000, { material: rockMaterial, dynamic: true });

// In onUpdate: one typed-array loop, no allocation, no per-object calls.
const p = rocks.positions; // Float32Array, 3 floats per row
for (let i = 0; i < rocks.count; i++) p[i * 3 + 1] += 0.5 * dt;
```

The work runs on several threads:

```mermaid
flowchart LR
    page["Main thread<br/>the page"] -- "input, through<br/>shared memory" --> sketch["Sketch worker<br/>your code + Rust core"]
    sketch <-- "parallel loops" --> jobs["Job workers<br/>transforms, culling,<br/>animation"]
    sketch -- "frame snapshot" --> render["Render worker<br/>WebGPU or WebGL2"]
```

1. **Your sketch runs in a worker.** It reads and writes scene data in shared arrays, with no copies and no messages.
2. **The Rust core works in parallel.** Job workers update transforms, sample animation and cull objects over flat arrays, with SIMD instructions that work on several numbers at once. Then they record binary draw lists.
3. **One worker owns the GPU.** The render worker replays the draw lists and runs no sketch code, so a garbage-collection pause in your code does not hold up the GPU.

On WebGPU, the GPU then culls the objects and counts the draws itself. The core's WebAssembly file stays under 503 KB after Brotli compression, and the build fails a larger one. [Architecture: threads and the frame](https://null3d.dev/docs/concepts/architecture/) explains each part.

## Where it runs

A null3D scene runs in every current browser on computers, tablets and phones, and you write no code for a browser or a GPU. At startup the engine tests what the browser can do and picks its GPU path. Four [quality presets](https://null3d.dev/docs/concepts/quality-presets/) and dynamic resolution then fit the work to the device. On phones and tablets, the engine lowers its settings when frames take too long.

| Device and browser | GPU path |
| --- | --- |
| Chrome and Edge 113+ on Windows, macOS and ChromeOS | WebGPU |
| Safari 26 on macOS, iOS and iPadOS | WebGPU |
| Firefox 141+ on Windows, and 147+ on Apple silicon Macs | WebGPU |
| Chrome 121+ on Android 12+ with ARM, Qualcomm or Intel GPUs | WebGPU |
| Chrome 146+ on devices with only OpenGL ES 3.1 or Direct3D 11 | WebGPU compatibility mode |
| iPhones and iPads on iOS and iPadOS 18 | WebGL2 |
| Android phones without WebGPU, such as those with Samsung Xclipse GPUs | WebGL2 |
| Firefox on Android and Linux | WebGL2 |

On a high-end Android phone in Chrome without WebGPU, the engine picks WebGL2 and its Low preset. There the Ocean, Wet street, Galaxy and Character demos run at 60 fps at full resolution.

<!-- tested devices: bun tools/tested-devices.ts --readme writes this part -->

null3D aims to support 90% of the phones, tablets and computers first sold in the last five years (as of December 2026). We support devices first sold in the last five years and promise that the engine works on them. Some older devices have been tested and work on the paths shown; we do not promise that they work. <!-- outside date -->

The engine's device tests pass on these real devices, in the listed browsers or in the native app:

- **Phones:** Galaxy M32 5G (SM-M326B) (Chrome), Galaxy S23 (SM-S911B) (Chrome), Galaxy S24 (SM-S921B) (Chrome), Galaxy S24+ (SM-S926B) (Brave), Galaxy S24+ (SM-S926B) (Chrome), Galaxy S25 (SM-S931B) (Chrome), Galaxy S25 (SM-S931B) (Edge), Galaxy S25 (SM-S931B) (Firefox), Galaxy S25 (SM-S931B) (Samsung Internet), iPhone 13 (Safari), iPhone 14 (Safari), iPhone 16 (Safari), iPhone 16 Pro (Safari), iPhone 17 (Chromium on iOS), iPhone 17 (Safari), iPhone 17 Pro Max (Safari), iPhone 18 Pro (Safari), Pixel 6 (Chrome), Pixel 7 (Chrome), Pixel 9 (Chrome), Pixel 10 (Chrome), Pixel 11 (Chrome).
- **Tablets:** Galaxy Tab A9+ (SM-X216B) (Chrome), Galaxy Tab S8 (SM-X706B) (Chrome), Galaxy Tab S11 (SM-X730) (Chrome), Galaxy Tab S11 (SM-X736B) (Chrome), iPad (10th generation) (Safari), iPad Pro 11-inch (2018) (Brave), iPad Pro 11-inch (2018) (Safari), iPad Pro 13-inch (2025) (Safari).
- **Native app:** Galaxy S20 (SM-G981B), Galaxy S23 (SM-S911B), Galaxy S24 Ultra (SM-S928B), Galaxy Tab A9+ (SM-X216B), Galaxy Tab S10 Plus (SM-X826B), HONOR X9a 5G (RMO-NX1), OnePlus Nord CE 3 (CPH2569), Oppo A96 (CPH2333), Oppo Reno8 (CPH2359), Pixel 7, Pixel 9, Pixel 10, Pixel 11, Vivo T1 5G (V2141).

Galaxy M32 5G (SM-M326B), Galaxy S20 (SM-G981B), iPad Pro 11-inch (2018), iPhone 13, Pixel 6 are older than five years: the tests passed, but the five-year promise does not cover them.

[Tested devices](https://null3d.dev/docs/concepts/tested-devices/) gives the system, the browser version, the GPU paths, the date, the version and where each ran.

<!-- end of tested devices -->

Older browsers, down to Safari 18, Chrome and Edge 91, and Firefox 89, get WebGL2. In browsers older than those, `createEngine` fails with a clear error. [Phones](https://null3d.dev/docs/guides/phones/) shows how to build a scene that runs well on a phone, and desktop apps can ship the game in [Electron](https://null3d.dev/docs/guides/electron/).

## Demos

Every demo runs live in your browser at [null3d.dev/demos](https://null3d.dev/demos/), with its code one click away.

| | | |
| :---: | :---: | :---: |
| [<img src="https://null3d.dev/assets/demos/creek.jpg" alt="A garden with a creek on a cliff above a sea of cloud" width="260" />](https://null3d.dev/demos/creek/)<br />**Creek** | [<img src="https://null3d.dev/assets/demos/island.jpg" alt="A Mediterranean town on a hilly island in the open sea" width="260" />](https://null3d.dev/demos/island/)<br />**Island** | [<img src="https://null3d.dev/assets/demos/skyway.jpg" alt="A rainy megacity at night, seen from a hover car" width="260" />](https://null3d.dev/demos/skyway/)<br />**Skyway** |
| [<img src="https://null3d.dev/assets/demos/light-shafts.jpg" alt="Sun rays through a pine wood at sunset" width="260" />](https://null3d.dev/demos/light-shafts/)<br />**Light shafts** | [<img src="https://null3d.dev/assets/demos/wet-street.jpg" alt="Neon signs mirrored in the puddles of a wet street at night" width="260" />](https://null3d.dev/demos/wet-street/)<br />**Wet street** | [<img src="https://null3d.dev/assets/demos/compare-battle.jpg" alt="Two armies of soldiers and mechs on a field at dusk" width="260" />](https://null3d.dev/demos/compare/battle/)<br />**Battle speed test** |

## Features

- **Materials.** [Physically based materials](https://null3d.dev/docs/api/materials/), with [layers](https://null3d.dev/docs/api/material-layers/) for clear coat, sheen, transmission, iridescence, anisotropy and light under the surface. [Decals](https://null3d.dev/docs/api/materials/#decals) project onto any surface, and the engine works in [linear color](https://null3d.dev/docs/concepts/color-management/).
- **Lights and shadows.** Point, spot, area and hemisphere [lights](https://null3d.dev/docs/api/lights/), and [shadows](https://null3d.dev/docs/concepts/shadows/) that blend between cascades. [Sky, fog and environment light](https://null3d.dev/docs/api/environment/), with layered clouds, reflection probes, a light probe grid and one setting for the time of day. The engine also loads [baked light maps and probe grids](https://null3d.dev/docs/guides/baked-light-data/).
- **Post effects.** [Bloom, ambient occlusion, screen-space reflections](https://null3d.dev/docs/api/post/), depth of field, automatic exposure, outlines and color grading. The [lens kit](https://null3d.dev/docs/guides/lens-kit/) example adds film grain, color fringes and an anamorphic streak.
- **Custom shaders and passes.** You write [WGSL](https://null3d.dev/docs/guides/custom-shaders/) once, and the build translates it for WebGL2. A surface function changes a material's look and keeps the engine's lighting. [Custom passes](https://null3d.dev/docs/guides/custom-passes/) add full-screen effects, compute work, reflections and drawing into textures.
- **Models and animation.** [glTF models](https://null3d.dev/docs/api/assets/) with [skinned and morph animation](https://null3d.dev/docs/api/animation/), blending and layers. [KTX2 textures](https://null3d.dev/docs/api/textures/) stay compressed on the GPU.
- **Large scenes.** [Batches](https://null3d.dev/docs/concepts/instances/) of thousands of copies of one mesh, [levels of detail](https://null3d.dev/docs/concepts/lod/), including [leaf crowns that thin their cards](https://null3d.dev/docs/concepts/lod/#leaf-cards) with no visible step, and [culling](https://null3d.dev/docs/concepts/culling/) on the GPU that also skips hidden objects. [Worlds far from the origin](https://null3d.dev/docs/concepts/large-worlds/) stay precise.
- **Lines, points and sprites.** [Lines](https://null3d.dev/docs/api/lines/) of any width that look the same on WebGPU and WebGL2. [Point clouds](https://null3d.dev/docs/api/points/) for stars, dust or scans, and [sprite batches](https://null3d.dev/docs/api/sprites/) that your code writes straight into engine memory.
- **Cameras and views.** [Split screens, picture in picture and mirrors](https://null3d.dev/docs/guides/multiple-views/) draw in the same frame. [Render layers](https://null3d.dev/docs/concepts/render-layers/) choose what each camera draws.
- **Screens and video.** [In-world screens](https://null3d.dev/docs/guides/screens/) that your code draws with the 2D canvas API, and [videos](https://null3d.dev/docs/guides/video-textures/) on any surface.
- **Interaction.** Keyboard, pointer, touch and gamepad [input](https://null3d.dev/docs/api/input/), [picking](https://null3d.dev/docs/api/raycast/), camera controls, and [HTML labels](https://null3d.dev/docs/api/ui/) that follow objects. A [physics library](https://null3d.dev/docs/guides/physics/) of your choice runs in your sketch.
- **Fits each device.** Four [quality presets](https://null3d.dev/docs/concepts/quality-presets/), chosen from facts about the device and never from browser or GPU names. On phones and tablets, dynamic resolution and a frame budget hold the frame rate. A desktop keeps its picture. Sketches run on [phones and tablets](https://null3d.dev/docs/guides/phones/) with no changes.
- **Fast start.** The [start guide](https://null3d.dev/docs/guides/start-time/) cuts the wait before the first frame. [Loading screens](https://null3d.dev/docs/guides/loading-screens/) name the step that the viewer waits for.
- **Shipping.** [Deploying](https://null3d.dev/docs/guides/deploying/) covers hosts and their headers. A site with its own build follows [Add null3D to an existing website](https://null3d.dev/docs/guides/existing-websites/). Games can [play offline](https://null3d.dev/docs/guides/offline-play/) after the first visit and ship as [desktop apps with Electron](https://null3d.dev/docs/guides/electron/). The [accessibility guide](https://null3d.dev/docs/guides/accessibility/) shows how the page tells screen readers what the scene shows.
- **Testing.** [Image tests](https://null3d.dev/docs/guides/testing/) draw the same frame on every run. A [deterministic simulation](https://null3d.dev/docs/guides/deterministic-simulation/) keeps game rules replayable, for example to check a score on a server.
- **Tools.** The [command line tool](https://null3d.dev/docs/cli/null3d/) makes projects, draws frames, runs image tests and measures your page. Each error has a code and a [page that says how to fix it](https://null3d.dev/docs/errors/index/).

Add-on packages add more to the world:

| Package | What it does |
| --- | --- |
| [`@null3d/engine`](packages/engine) | The engine: the TypeScript API, the workers and both WebAssembly builds |
| [`@null3d/vite-plugin`](packages/vite-plugin) | The Vite setup that every null3D project needs, with the shader compiler |
| [`@null3d/cli`](packages/cli) | The command line tool: new projects, frames, image tests, benchmarks, model preparation and a Model Context Protocol server for agents |
| [`@null3d/controls`](packages/controls) | Orbit, map, fly and first-person camera controls, and gizmos that move, turn and scale objects |
| [`@null3d/geometry`](packages/geometry) | Shape generators: torus knots, polyhedra, lathes, extrusions and tubes |
| [`@null3d/water`](packages/water) | Rivers and lakes with waves, ripples, caustics, foam and a view from under the surface |
| [`@null3d/terrain`](packages/terrain) | Terrain from a height field, with a surface painted from several materials |
| [`@null3d/grass`](packages/grass) | Grass that the GPU builds, and that sways in the wind |
| [`@null3d/wind`](packages/wind) | One field of air that plants, flags, smoke and water read |
| [`@null3d/particles`](packages/particles) | GPU particles: emitters, bursts, sub-emitters, soft particles and flipbooks |
| [`@null3d/splats`](packages/splats) | Gaussian splats, with levels of detail and depth mixing with meshes |
| [`@null3d/impostors`](packages/impostors) | Stand-in cards and merged far geometry for many distant objects |
| [`@null3d/sound`](packages/sound) | Sound at places in the scene: loops, groups of many sources and one-shots |
| [`@null3d/three-compat`](packages/three-compat) | three.js's tone curves and outline look, for scenes ported from three.js |

## Porting from three.js

These are a few entries of the three.js to null3D mapping:

| three.js | null3D |
| --- | --- |
| `WebGLRenderer` / `WebGPURenderer` | `createEngine({ canvas, sketch })` on the page; scene code moves into `defineSketch()` in a worker |
| `MeshStandardMaterial` | `materials.standard({ color, map, metalness, roughness, ... })` |
| `InstancedMesh` with `setMatrixAt` | `scene.createInstances(mesh, count, { material, dynamic })`, then write the batch's typed arrays |
| `OrbitControls` | `createOrbitControls(ctx, camera, { ... })` from `@null3d/controls` |
| `GLTFLoader` | `await assets.loadGltf(url)`, then `scene.instantiate(prefab)` |
| `Raycaster` | `camera.screenToRay(x, y, ray)`, then `scene.raycast(...)` |

The full [three.js to null3D mapping](https://null3d.dev/docs/porting/threejs-mapping/) covers renderers, materials, loaders, animation, post-processing and more. The [porting skill](skills/null3d-port-threejs/SKILL.md) walks a coding agent through a port, and its scanner lists every three.js feature an app uses.

## For AI agents

- Two agent skills come with the engine. [null3d-develop](skills/null3d-develop/SKILL.md) builds and speeds up null3D projects. [null3d-port-threejs](skills/null3d-port-threejs/SKILL.md) ports three.js and React Three Fiber apps.
- `bunx @null3d/cli create` writes an `AGENTS.md` into each new project, and a hook that Claude Code and Codex both run. The hook checks the rules in that file before each command and each edit.
- `bunx @null3d/cli mcp` serves the running scene to an agent over the Model Context Protocol. The agent lists and changes objects, captures a frame, and reads the figures, errors and render graph. [Debugging](https://null3d.dev/docs/guides/debugging/) shows how.
- Every docs page has an ID, such as `concepts/architecture`, so an agent finds the page for an API by name. The pages ship inside the engine package, so they match the installed engine.

Install both skills in Claude Code, Codex, Cursor or another agent tool with [`skills`](https://github.com/vercel-labs/skills):

```sh
bunx skills add https://null3d.dev/skills/null3d-develop
bunx skills add https://null3d.dev/skills/null3d-port-threejs
```

[Working with AI agents](https://null3d.dev/docs/guides/agents/) shows how to install the skills in claude.ai, the Claude desktop app and other agent tools, and holds the prompts above.

## Limits

- Until version 1.0, a minor release can change the API. The [releases page](https://github.com/null3d-engine/null3d/releases) lists every change.
- The engine has no physics of its own. A [physics library](https://null3d.dev/docs/guides/physics/) such as Rapier or cannon-es runs in the sketch worker.
- A still scene costs more CPU than three.js. Any WebGPU frame costs about 0.075 ms of CPU time in Chrome even when empty, so on the benchmark of 100,000 still boxes null3D takes 0.20 ms and three.js's WebGL renderer takes 0.07 ms. When objects move, null3D is faster.
- Browsers give WebGPU only to secure pages. Over plain HTTP, the engine draws with WebGL2.

## Contributing

Questions and bug reports go to [GitHub Issues](https://github.com/null3d-engine/null3d/issues). To work on the engine itself, install [Bun](https://bun.sh/), the Rust toolchain through [rustup](https://rustup.rs/), Node.js 24 or newer, and [mkcert](https://github.com/FiloSottile/mkcert). The repository builds and tests on macOS and Linux.

```sh
git clone https://github.com/null3d-engine/null3d.git
cd null3d
bun install              # installs the tools and the git hooks
bun run build            # builds both WebAssembly files and prints their sizes
bun run chrome:install   # installs the Chrome that the browser tests drive
bun run dev-cert         # makes the local HTTPS certificate
bun run test             # unit tests
bun run test:browser     # image tests on WebGPU and WebGL2 in Chrome
bun run dev              # serves the demos at https://localhost:5174/examples/
```

[AGENTS.md](AGENTS.md) has the rules, the commands and the commit checks.

## License

Copyright (C) 2026 [Ramesh Nair](https://hiddentao.com).

null3D is licensed under either of the [Apache License 2.0](LICENSE-APACHE) or the [MIT license](LICENSE-MIT), at your option. Unless you explicitly state otherwise, any contribution you intentionally submit for inclusion in the work, as defined in the Apache-2.0 license, shall be dual licensed as above, without any additional terms or conditions.
