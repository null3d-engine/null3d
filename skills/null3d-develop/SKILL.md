---
name: null3d-develop
description: Build, extend, debug and speed up 3D web experiences made with the null3D engine (also written null3d, Null3D or null 3d), such as games, product viewers, configurators, product and marketing pages, data visualizations and interactive scenes. Use this skill whenever a task touches a null3D project or the @null3d packages, even for short requests like add a spinning cube, load this model, soften the shadows, click to select units, add a water shader, why is it slow on my phone, or make it load faster. Also use it to start a new null3D project, to write WGSL materials, post effects or render passes for null3D, and to test or profile null3D scenes. Use it for a project built with the engine, not for work on the engine's own Rust core or GPU backend. To convert existing three.js or React Three Fiber code, use the null3d-port-threejs skill instead.
compatibility: Needs Node.js 20.19 or a later 20 release, or Node.js 22.12 or newer, and a null3D project. The engine docs ship inside the engine package, so their version always matches the installed engine.
metadata:
  skill-version: 0.1.0
  engine-versions: "0.3.2"
---

# Building with null3D

null3D is a high-performance 3D engine for AAA-quality graphics in the browser, with a Rust core compiled to WebAssembly. Sketch code runs in a worker, the engine draws from another worker, and scene data lives in shared typed arrays. The same code draws on WebGPU and WebGL2. Most mistakes come from writing null3D as if it were three.js.

## 1. Find the docs that match the installed engine

The engine docs are the source of truth. This skill describes null3D 0.3.2. A project may use another; check.

1. Find the engine version: `bunx @null3d/cli --version`, or the `@null3d/engine` entry in `package.json`.
2. Read docs pages by ID, in this order:
   - inside the null3D repository itself: `docs/<id>.md`;
   - in a null3D project: `node_modules/@null3d/engine/docs/<id>.md`.
3. Use only APIs that the installed docs and type declarations show; invent no name. When a page names a limit that affects the task, tell the user and use its workaround.
4. When the docs and this skill disagree, follow the docs and report the difference.

Doc IDs appear in backticks, for example `concepts/architecture`.

## 2. The model

In null3D, a 3D scene is a sketch: the `sketch.ts` module that builds it with `defineSketch` and updates it every frame.

```
page.ts (main thread)        sketch.ts (sketch worker)          render worker
---------------------        -------------------------          -------------
HTML, CSS, UI, audio   -->   input, onUpdate, scene changes -->  GPU uploads and drawing
creates the engine           shared typed arrays                 never runs your code
```

- `page.ts` owns the DOM, HTML UI and Web Audio. `sketch.ts` has no `document` or `window`. `createEngine({ sketchThread: 'main' })` runs the sketch on the main thread. Use it only for DOM-heavy apps and debugging: its frames share the page thread. They talk by `engine.postToSketch` and `page.onMessage`, and `page.post` and `engine.onSketchMessage`; the setup reads `createEngine`'s `sketchData` as `ctx.data`. (`concepts/architecture`, `api/page`)
- Scene objects are small wrappers around 30-bit integer handles. Change them with setters such as `setPosition`; never assign properties like `mesh.position.x = 1`. (`concepts/handles`, `api/objects`)
- For many objects, write typed arrays directly: instance batches and dynamic objects, where null3D gets its speed. (`concepts/instances`)
- Objects are static by default: they cost nothing per frame until a setter changes them. Objects with `dynamic: true` are recomputed every frame and may be written through arrays. (`concepts/static-dynamic`)
- The engine renders every frame. Sketch code has no render call and no `requestAnimationFrame`; per-frame logic goes in `onUpdate(dt)`.
- The same code runs on WebGPU and WebGL2. The page's `engine.capabilities` reports optional features; never check browser or GPU names. (`concepts/backends`)

A complete minimal project:

```ts
// page.ts (main thread)
import { createEngine } from '@null3d/engine';

await createEngine({
  canvas: document.querySelector('canvas')!,
  sketch: new URL('./sketch.ts', import.meta.url),
});
```

```ts
// sketch.ts (sketch worker)
import { defineSketch } from '@null3d/engine';

export default defineSketch(({ scene, geometry, materials }) => {
  const camera = scene.createPerspectiveCamera({ fov: 60, position: [0, 1.5, 4], target: [0, 0, 0] });
  scene.setActiveCamera(camera);
  scene.createDirectionalLight({ direction: [-1, -2, -1], intensity: 3 });
  scene.createAmbientLight({ intensity: 0.4 });

  const cube = scene.createMesh({
    mesh: geometry.box({ width: 1, height: 1, depth: 1 }),
    material: materials.standard({ color: '#4a8cff' }),
    dynamic: true, // it moves every frame
  });

  return {
    onUpdate(dt) {
      cube.rotateY(dt * 0.8);
    },
  };
});
```

## 3. Workflow for every task

1. Pin down the target when the request leaves it open: devices, frame rate and the WebGL2 path. Assume phones matter unless told otherwise.
2. Read the doc pages for the features involved (section 1).
3. Make the change in small steps. Scene logic and sounds go in `sketch.ts`; DOM, HTML UI and the audio's start go in `page.ts`.
4. Look at the result. `bunx vite` serves the project. `bunx @null3d/cli shot --out shot.png` renders one frame. Open the image: code that compiles can still draw nothing. Check the console and network on each changed page; fix every warning and error. Read `references/testing-and-debugging.md`.
5. Check a production build's cost with `bunx @null3d/cli bench frames`, or `await engine.measure(5)`, or `?stats`. For a speed request, state the before-and-after method even when you cannot run it. Compare the frame phases with the preset's budget (`references/performance.md`).
6. Add or update a test. Anything visual gets a hold-mode image test in `null3d.json` (`references/testing-and-debugging.md`). Run `bunx @null3d/cli test`, and open each failed image. An app or a game also gets a browser suite that drives the real page (`references/e2e-testing.md`).
7. If the change touches rendering or performance, check the WebGL2 path: add `?gpu=webgl2` to the dev URL, or run `bunx @null3d/cli shot --gpu webgl2`. Many Android phones do.
8. Summarize what changed, how you verified it (images, numbers), and the engine and device limits.

### A new scene looks AAA by default

The user need not ask. These techniques are not optional.

1. Before you build, list every technique in `references/aaa-look.md` whose subject the scene contains.
2. Turn all of them on in the first version. "No subject", such as rain in a dry scene, is the only reason to leave one out.
3. Only the presets and the governor turn one off, at runtime. Never drop one for cost or phones.
4. Where the engine lacks one, use the guide's substitute and practices.
5. Give the list and the substitutes in your summary.

### A first visit on a phone

For phones. Computers hide these faults.

1. On a framework's site, start the engine from a script in the server's HTML. `useEffect` runs after hydration, seconds late. (`guides/existing-websites#start-before-hydration`)
2. Put the build's `head` files in the page's head, and name the scene's features in `preload`. (`guides/existing-websites`, `guides/first-use-shaders`)
3. Make first-view materials, with a mesh and placeholder maps, and start `scene.warmUp()` before painting textures. Android gains. (`guides/loading-screens#what-a-warm-up-does-for-a-first-visit`)
4. Share WGSL and options, vary values, heed build warnings. (`guides/start-time#fewer-shader-programs-a-faster-start`) Name unused lighting in `leaveOut`.
5. Keep a loading stage after the setup for the wait on pipelines, moved by `onProgress`. Hide the loader at `engine.firstFrame`. (`guides/loading-screens`)
6. After deploying, check compression: `bunx @null3d/cli bench start --url <address>`. (`getting-started/hosting`)
7. Time first and repeat visits on real iPhones and Android phones, or say you did not. (`guides/start-time#pipelines-on-phones`)

To optimize or review a scene, follow `references/performance.md` section 13: load, frames and content.

Tests: push suites force no GPU path, read no pixels (`references/scene-testing.md`). Use builder and adversarial reviewer subagents, with a five-minute check-in (`references/agent-teams.md`).

## 4. Rules that keep null3D fast

1. Allocate nothing in `onUpdate`, `onFixedUpdate` or `onLateUpdate`: no `new`, no array or object literals, no closures, no `map` or `filter`. Create scratch values at setup, such as `const tmp = vec3.create()`. A garbage collection pause stalls the frame.
2. Use an instance batch for many copies of one mesh: one engine object and one typed array, where `createMesh` calls would mean many objects. (`concepts/instances`)
3. Move many objects by writing arrays, not by setters in a loop: each setter crosses into WebAssembly, a typed-array write does not.
4. Create `dynamic: true` objects only for what changes most frames; write arrays for those and batches.
5. Pool short-lived objects such as bullets in a batch with a fixed capacity and `setActiveCount`. A structural change (create, destroy, a new mesh or material) rebuilds the draw tables; `setVisible` and `setActiveCount` do not. Create meshes, materials and batches at setup: the engine sizes memory for what the scene holds.
6. Every scene but a content page ships with a loader: start, download, decode, build, prepare the GPU, ready. A determinate phase shows its value; an indeterminate one moves; concurrent work gets a sub-bar. Hide the loader once `engine.firstFrame` and `engine.texturesResident` resolve, or `engine.resident()` with a later texture `group`. Counts, `engine.settled`, failure, tests: `references/recipes.md` §8.

   Plan the first view at the mock-up stage: 20 s, 20 MiB, 80 MiB textures and 24 pipelines on a phone (`references/performance.md` §2). List the first view's files in `downloads` and start the rest after the first frame. Build only the first view in the setup, stage the rest hidden with `scene.warmUp()` and `engine.resident(group)`, then show them. Create every shader variant before play (`guides/loading-screens#change-the-scene-without-a-cold-start`, `guides/start-time#budget-a-start`).
7. Keep the DOM on the page and messages rare: send events, not per-frame state. Labels that follow objects use `ui.trackLabel`, which needs no messages. (`guides/ui-overlays`)
8. Use layer masks to limit work. A camera with a mask draws fewer objects, and a raycast with a mask tests fewer. (`concepts/render-layers`)
9. Respect the quality preset: leave it to the first-run calibration on every device (recommended); fixing one is your choice. The governor lowers the quality on slow phones and tablets; desktops need `quality.set({ governor: true })`.

   Keep your own values per preset, such as particle counts or AI update rates, in one table keyed by `quality.preset`, and apply them in `quality.onChange`. (`concepts/quality-presets`) Give each game a menu with the level, and then pass no `preset` option. (`cookbook/index`)
10. Ship optimized assets: GPU-compressed KTX2 textures and glTF models with integer vertices. `bunx @null3d/cli assets optimize <in> <out>` makes both, or a `.glb?optimized` import through the Vite plugin. It compresses with meshopt, stores raycast trees, bakes normal detail into roughness mips and pads UV islands (`assets pad` pads alone, keeping geometry). Then `assets audit` checks images against a budget file. It records each model's shader features, so the engine builds only those pipelines. Decoders load themselves: set no path or worker file. (`api/textures`, `guides/assets-pipeline`, `concepts/assets`)
11. Keep custom WGSL portable: only the three language features every browser shares, and flat interpolation as `@interpolate(flat, either)`. The build rejects other features, `enable` lines and `f16`, but cannot check the portable limits or `textureSample` in branches. Test those on each GPU path. (`shaders/wgsl-rules`)
12. Never branch on GPU names or user agents; read `engine.capabilities`. A name does not say what is enabled; `capabilities.drawPath` says why the direct path is on or off.
13. Put performance-sensitive work in Rust, where the engine's per-frame loops run; your TypeScript is an interface to it. Use bulk calls over many objects. For a loop that grows with the scene, use a Rust WebAssembly module on the job workers through `runTask`; a task answers between frames, so a loop for the current frame belongs in the engine's calls. Keep setup, wiring and page logic in TypeScript. (`guides/performance`, `api/tasks`)
14. Night scenes: make the sky's stand-in light follow the hour. A fixed ambient or hemisphere light lights sand and walls as bright at night as at noon. Scale and cool it; set exposure at the hour shown longest. (`concepts/lighting`)
15. A far card must read as its mesh: five by five views or more, unlit sRGB, a normal per texel, matched crop. One side view serves cards of a few tens of pixels; hand over and bake there. (`api/impostors`)
16. A repeat visit keeps the engine's stored calibration and its transcoded textures. Keep generated arrays in the engine's cache of derived data, `assets.cache(name, version)`: a new version deletes the older entries. (`api/assets`, `getting-started/hosting` "Caches between visits")

## 5. When a request names no engine feature

A request may name an effect and no engine feature. Find how to build it before you design the scene. The user brings three things:

- What they want to see on screen, with a reference picture or the effect in another engine.
- The devices and browsers it must run on, such as a mid-range Android phone.
- The cost it may take, in milliseconds per frame or lowest frame rate.

1. Search first: the docs page (section 1), `references/api-quickref.md`, then the add-on table in section 6.
2. Use only calls and options that the docs or type declarations show; never invent one. Tell the user about a limit that the request meets; use the page's workaround.
3. If no page covers the need, build it above the public API: a custom material, vertex offset, post effect or render pass. Keep that code in the project; never imitate engine API, which breaks on the next update.
4. Never write a second version of a feature in the add-on table. A hand-rolled copy gets no fixes.
5. Say in your summary what the engine does not do, what you used instead, and which code lives in the project.

## 6. Choosing the right tool

### Search before you hand-roll

Check this table before you write a generator, control, effect or loader.

| Need | Use | Docs |
| --- | --- | --- |
| Orbit, map, fly or first-person cameras, and drag, rotate or scale handles | `@null3d/controls` | `api/controls` |
| Torus knots, polyhedra, lathes, extrusions and tubes | `@null3d/geometry` | `api/geometry` |
| Far objects as camera-facing cards, or one mesh per far grid cell | `@null3d/impostors` | `api/impostors` |
| Fire, smoke, sparks, rain, leaves | `@null3d/particles` | `api/particles` |
| Gaussian splats from SPZ or `KHR_gaussian_splatting` files | `@null3d/splats` | `api/splats` |
| Ground from a height field | `@null3d/terrain` | `api/terrain` |
| Grass in the wind | `@null3d/grass` | `api/grass` |
| Rigid bodies, joints and character movement | Rapier or cannon-es, run in the sketch worker; null3D has no physics API | `guides/physics` (recipe 11) |
| Text in the scene | HTML labels with `ui.trackLabel`, a text texture, or a text mesh baked into glTF; null3D draws no text of its own | `api/ui` |
| Flags, laundry, awnings and ropes in the wind | `@null3d/cloth` | `api/cloth` (recipe 27) |
| A river, a lake, a waterfall or an open sea, with foam, soft shores and an underwater view | `@null3d/water` | `api/water` |
| Trees that sway in the wind | a glTF or code-made mesh, with a material that reads `@null3d/wind`'s field | `api/wind` (recipe 24) |
| Wind that plants, cloth and smoke read, with gusts and pushes | `@null3d/wind` | `api/wind` |
| Sound placed in the scene, from a sea bed to a street of cars | `@null3d/sound` | `api/sound` |
| three.js's Reinhard and Cineon tone curves and `OutlinePass`'s soft outline. It runs no three.js code: port a scene with null3d-port-threejs | `@null3d/three-compat` | `api/three-compat` |

Drawing:

| Situation | Use | Docs |
| --- | --- | --- |
| A few distinct objects | `scene.createMesh` | `api/scene` |
| A loaded model, once or many times | `assets.loadGltf`, then `scene.instantiate` | `api/assets` |
| Hundreds to millions of copies of one mesh | `scene.createInstances` with typed arrays | `concepts/instances` |
| Objects that move every frame | `dynamic: true`, or a dynamic batch | `concepts/static-dynamic` |
| Less detail far away | Code meshes, an add-on's too, plan levels themselves (`levels: false` opts out); `mesh.setLevels` by hand; `assets optimize --lod` for files | `concepts/lod`, `guides/add-ons` |
| A large static mesh, detailed near and coarse far | `assets optimize --clusters`: a tree of patches for a mesh that draws once, on both GPU paths | `concepts/lod` |
| Camera-facing quads that the sketch moves itself | `scene.createSprites` | `api/sprites` |
| Point clouds | `scene.createPoints` | `api/points` |
| Lines with pixel or world widths | `scene.createLines` | `api/lines` |
| Shapes for debugging only | `debug.line`, `debug.box`, `debug.axes` | `api/debug` |

Materials:

| Need | Use | Docs |
| --- | --- | --- |
| Most lit surfaces | `materials.standard` | `api/materials` |
| Flat color or texture without lighting | `materials.unlit` | `api/materials` |
| A ground plane that only shows shadows | `materials.shadowCatcher` | `api/materials` |
| A sharp shadow on one subject, such as a car in a showroom | `sun.setShadow({ hero: mesh })`, with the mesh's `castShadows` on | `concepts/shadows` |
| A custom look that still gets lights, shadows and fog | `materials.shader({ wgsl })` with `fn surface` in the WGSL | `shaders/surface-functions` |
| A fully custom effect, such as a hologram | `materials.shader({ wgsl })` with a `@vertex` entry point that takes an `InstanceIn`, and a `@fragment` one | `guides/custom-shaders` |

Lighting and shadows: surfaces take up to four directional lights (the first visible casts shadows), ambient and hemisphere lights, and clustered point and spot lights. A shadowed directional light suits most scenes; its layers choose the casters. Hemisphere light is cheap fill; point and spot lights cost little unshadowed, and rectangle and tube lights several times a point light. Contact shadows ground small objects on High, Ultra and WebGL2's Medium. An environment gives standard materials reflections and soft diffuse light; the GPU filters its map in one frame. The atmosphere hazes distant land blue. Indoors, give rooms reflection probes. A `bakeProbes` grid counts constant standard `emissive` and the scene's lamps; create them first (`api/environment#lamps-and-lit-windows`). (`api/lights`, `concepts/lighting`, `concepts/environment`, `concepts/shadows`; options in `references/api-quickref.md` section 7.)

Interaction:

| Need | Use | Docs |
| --- | --- | --- |
| Click or hover on objects | Present both: `obj.on('click', fn)` for a few objects where every object is pickable, and `camera.screenToRay` with `scene.raycast` and a layer mask to pick only units | `api/input`, `api/raycast`, `concepts/render-layers` |
| Keys, pointer, touch, gamepad | `input.isDown`, `input.wasPressed`, `input.value`, `input.pointer`, `input.touches`, `input.actions.define` | `api/input` |
| Rules a server replays | `@null3d/engine/math`, `createMath`, `input: false` | `guides/deterministic-simulation` |
| HTML UI and settings panels | On the page, sending messages to the sketch | `guides/ui-overlays` |
| Labels above objects | `ui.trackLabel` in the sketch, `engine.labels.bind` on the page | `api/ui` |
| A product or marketing page | Fallback page first, stills and no loader, the canvas at `engine.settled`, pause off screen | `guides/content-pages`, `references/content-pages.md` |
| A scene on an existing website | Engine and sketch as one static folder; start before hydration (section 3) | `guides/existing-websites` |
| Accessibility and reduced motion | Meaning in HTML around the canvas; `preferences.reducedMotion` brings decorative motion to rest | `guides/accessibility` |

Effects:

| Need | Use | Docs |
| --- | --- | --- |
| Tone mapping and exposure | `post.set({ toneMapping, exposure })`; `ev100` for lights in real units | `api/post` |
| A sign, panel or heads-up display that keeps its exact color | `materials.unlit({ color, toneMapped: false })`; on the HDR path a blended surface keeps the curve | `api/materials`, `concepts/color-management` |
| Bloom | `post.set({ bloom: { intensity, threshold, knee, blend, weights } })`; quality setting `bloomSize` | `api/post`, `concepts/post-processing` |
| Color grading from a `.cube` or `.3dl` file, and a vignette | `post.set({ lut: await assets.loadLut(url), vignette: { intensity, size } })` | `api/post`, `api/assets` |
| Color grading made in code, with no file | `post.set({ lut: await assets.lutFromData({ size, data }) })`: three numbers per texel, red fastest, as a `.cube` file | `api/assets` |
| Outlines around chosen meshes | `post.set({ outline: { color, width } })` and `mesh.setOutlined(true)` | `api/post`, `api/objects` |
| Ambient occlusion | `post.set({ ao: { radius, intensity } })`; it draws on High and Ultra | `api/post`, `concepts/post-processing` |
| Capsule shadows | `scene.setCapsuleShadows(capsules, count)` | `api/scene` |
| Wet streets, polished floors and metal that reflect the scene | `post.set({ ssr: { maxDistance, thickness } })` with smooth materials; `ssrScale` 0 on Low; an environment shows where rays miss. A flat mirror: a reflection pass | `api/post`, `concepts/post-processing` || Depth of field, a camera's lens | `camera.setFocalLength(mm)` and `post.set({ dof: { aperture, focusDistance or focusPoint } })`; quality setting `dofSamples`, 0 on Low | `api/post`, `api/cameras`, `concepts/post-processing` |
| Motion blur | `post.set({ motionBlur })`, `post.cut()` | `api/post` |
| Automatic exposure | `post.set({ autoExposure: { minEv, maxEv, speedUp, speedDown, compensation } })`, from the camera's `exposure` or `ev100`; quality setting `exposureMeter` | `api/post`, `concepts/post-processing` |
| Lifted shade, dimmed sky: local exposure | `post.set({ localExposure })` | `api/post` |
| Crisper edges and detail | `post.set({ sharpen })`, 0 to 1, from 0.5 | `api/post` |
| A custom full-screen effect, tone curve, or lens look of grain, fringes, a streak and a speed blur | `post.addEffect({ wgsl, uniforms, order })` or `post.set({ toneMapping: wgsl })`; the lens-kit example add-on for a look | `guides/custom-passes`, `guides/lens-kit` || Render to a texture: a minimap, a camera's screen | `render.addPass({ kind: 'scene', camera, writes, size })` and `textures.fromPass(pass)` | `api/render`, `guides/custom-passes` |
| Mirrors and polished floors that reflect the scene | `render.addPass({ kind: 'reflection', writes, plane: { point } })`, and a custom material that sets `s.reflection` | `api/render`, `shaders/surface-functions`, `guides/custom-passes` |
| Water waves, noise fields or any texture that a compute shader makes each frame | `render.addPass({ kind: 'compute', description, wgsl, format, values, fallback })` and `textures.fromPass(pass)`; WebGPU only, with the fallback fragment form on WebGL2 | `api/render`, `api/features` |
| Glass, gems and water that show what lies behind, bent and blurred | `materials.standard({ transmission: 1, thickness, ior, roughness })`, or a custom material that sets `s.transmission` | `api/material-layers`, `shaders/surface-functions` || Leaves and paper lit from behind | `materials.standard({ diffuseTransmission })` | `api/material-layers` |
| Skin and wax | `materials.standard({ subsurfaceRadius })`, blur on High/Ultra, lookup on Low/Medium | `api/material-layers` |
| Car paint, varnish, velvet and cloth | `materials.standard({ clearcoat: 1, clearcoatRoughness })` or `{ sheenColor, sheenRoughness }`, or a custom material that sets `s.clearcoat` or `s.sheenColor` | `api/material-layers`, `shaders/surface-functions` |
| Rain-wet surfaces and waterlines | `materials.standard({ wetness })`; weather add-on `wet.apply` | `api/materials#wetness-and-waterlines` |
| Soap bubbles, beetle shells; brushed metal | `materials.standard({ iridescence })` or `{ anisotropy }` | `api/material-layers`, `shaders/surface-functions` |
| Decals: scorch marks, mud, cracks, stains | `geometry.box()` with `materials.decal({ map, normalMap, metalnessRoughnessMap, angleFade, edgeFade })`; `mode: 'stain'`, `'multiply'` or `'gloss'` keeps the texture; +z points out | `api/materials` |
| Tiled stone, plaster or ground | `materials.standard({ hexTiling: true })`; no height or light map | `api/materials` |
| Fog, mist or sky | `scene.setFog`, without a `color` for the sky's; `scene.setBackground({ sky })`; a physical sky that hazes distance: `scene.setBackground({ atmosphere })` | `api/environment` |
| An aurora, a second layer of clouds, or a backdrop of space over the sky | `scene.setSkyLayer(description, { wgsl })` with a feature description at the `'background'` point and WGSL that declares `fn skyLayer(input: SkyLayerInput) -> SkyLayer`; it draws over the core sky on every path, reaches its map, and lights the scene | `api/environment` |
| Light shafts, rays through trees, glowing cones under lamps and headlights | `scene.setFog({ color, density, heightFalloff, volumetric: { intensity, anisotropy, distance } })`; quality setting `fogSlices`, 0 on Low, where the fog keeps its `sunGlow` | `api/environment`, `concepts/environment` |
| Light from the sky, pixels you compute, or a time of day | `scene.setEnvironment(await assets.skyEnvironment())`; `assets.environmentFromData(image)`; `timeOfDay(hours)` values for the sky, the sun, the fog and the exposure | `concepts/environment` |
| Reflections of a room or a street on floors and metal | `scene.createReflectionProbe({ box: { min, max }, position })`, one per room; `refresh: 'always'` for moving things | `api/environment` |

## 7. Custom shaders in brief

Prefer surface functions. You describe the surface; the engine adds lighting, shadows, fog and instancing, on both backends. Its WGSL goes in a tagged `wgsl` option, and the material takes every `materials.standard` option. Animate the WGSL from `frame.time`; use a uniform only for requested reduced-motion control.

```ts
const rings = materials.shader({
  color: '#e04040', roughness: 0.5,
  wgsl: /* wgsl */ `
    fn surface(input: SurfaceInput) -> Surface {
      var s = defaultSurface(input);
      let ring = step(0.5, fract(input.uv.y * 6.0));
      s.baseColor = mix(s.baseColor, vec3f(1.0), ring);
      return s;
    }`,
});
rings.set({ roughness: 0.2 }); // the standard values, which defaultSurface reads
```

`references/shaders.md` has the full contract: every field of `SurfaceInput` and `Surface`, uniforms (`struct Uniforms` in the WGSL, read from `material`), the names to avoid, and the WGSL rules. Vertex offsets (`fn vertexOffset` in the same WGSL), a lobe that adds specular beside the base lobe for every directional, point and spot light (`fn lobe(input: LobeInput) -> vec3f`), and the built-in values (`frame`, `camera`, `object`) are built too. So are full shaders (`guides/custom-shaders`), and textures: `var name: texture_2d<f32>;` in the WGSL and the `textures` option.

## 8. When something goes wrong

Most faults come from a page that is not cross-origin isolated, an object changed without a setter, the wrong texture color space, allocations in per-frame code, or a pipeline built during play. `references/testing-and-debugging.md` section 8 pairs every symptom with its cause and fix. Section 7 lists the error codes, and section 9 is the release checklist. An `EngineError` names its fix, then the docs page `errors/<code>`. For browser tests that fail on some machines, read `references/e2e-testing.md`, section 7.

## 9. References in this skill

Read when needed:

- `references/api-quickref.md`: the API by area, with the doc for each part, before its first use in a session.
- `references/aaa-look.md`: every technique for the AAA look, its setting, and substitutes for missing ones. Read it before a new scene.
- `references/recipes.md`: patterns for common tasks. Cameras, models, pooling, picking, labels, loading screens, UI, physics, video, effects, large worlds and terrain.
- `references/performance.md`: frame and start gates, measuring, symptom-to-fix tables, phone rules, slow loads, caching and a review order.
- `references/shaders.md`: the surface-function contract, uniforms, textures, portable WGSL rules, custom effects and passes.
- `references/testing-and-debugging.md`: `bunx @null3d/cli test`, image tests, device tests, the inspector, error codes and troubleshooting.
- `references/e2e-testing.md`: a Playwright suite for a whole app or game.
- `references/scene-testing.md`: headless CI lanes.
- `references/content-pages.md`: product and marketing pages with a 3D scene: stills, scroll-driven cameras, caching and crashes.

## 10. Before you finish

- A new scene uses every technique in its list.
- An app's browser suite passes on the dev server and on the production build. It waits for a hook, never a fixed sleep, and asserts state, not screenshots (`references/e2e-testing.md`).
- Before a release, also work through "Before you ship" in `references/testing-and-debugging.md`. Name a game's devices from real runs (`guides/choose-devices`).
