---
id: pages
title: All pages
generated: true
summary: The docs pages of each area and group.
---

# All pages

> The docs generator writes this list from the docs inventory and each page's front matter. [Error codes](errors/index.md) lists every error code.

## Getting started

### First steps

| Page | What it covers |
| --- | --- |
| [Install null3D](getting-started/install.md) | The npm packages; the Vite plugin, which every Vite build needs; package versions always match; the optional `null3d` command. |
| [Your first scene](getting-started/first-scene.md) | page.ts with createEngine; sketch.ts with defineSketch; camera, light, mesh; running it with Vite. |
| [Project structure](getting-started/project-structure.md) | Starting from the `empty`, `product` or `game` template with `bunx @null3d/cli create`; page.ts, sketch.ts, AGENTS.md and the agent hook; what runs where. |
| [Glossary](getting-started/glossary.md) | The words the docs use for the engine's parts, from sketch and page to handle, mesh and add-on. |

### Hosting and licenses

| Page | What it covers |
| --- | --- |
| [Hosting and cross-origin isolation](getting-started/hosting.md) | The headers that let the engine use threads, its files on your host or a CDN, and the single-threaded fallback. |
| [A page with no bundler: the CDN build](getting-started/cdn.md) | The CDN build from the engine's source; its production and development entries; one HTML file with no bundler; import maps; the policy and CORS headers; both thread modes; what needs a build step. |
| [Network use](getting-started/network-use.md) | What null3D downloads, when each file loads, the build's one download, and how to keep a page on its own origin. |
| [Third-party notices](getting-started/third-party-notices.md) | The third-party code in each null3D package, with its version and license, and the notices file that a build writes beside the page. |

## Concepts

### How the engine runs

| Page | What it covers |
| --- | --- |
| [Architecture: threads and the frame](concepts/architecture.md) | Main thread, sketch worker, render worker, job workers; where the sketch runs; the pipelined frame and its passes; grid cells; latency modes. |
| [Handles and objects](concepts/handles.md) | 30-bit handles; wrapper objects; stale-handle errors; keeping per-object data in your own arrays. |
| [Static and dynamic objects](concepts/static-dynamic.md) | When to mark objects static; setters versus direct array writes; dirty ranges. |
| [Instances and batching](concepts/instances.md) | createInstances; typed-array views; markDirty; automatic batching; per-row colors and values. |
| [Assets and prefabs](concepts/assets.md) | glTF, KTX2, meshopt, Draco; prefabs and instantiate; upload budgets; memory. |
| [The particle buffer](concepts/particle-buffer.md) | What a particle buffer holds: its 32-byte records, its values and its frame's values; how an emitter or sketch code writes births into it; and the limits that it meets. |

### Devices and quality

| Page | What it covers |
| --- | --- |
| [GPU tiers and backends](concepts/backends.md) | WebGPU core, compatibility mode and WebGL2; color, anti-aliasing and depth on each tier; capability flags; the portable budget; never branching on GPU names. |
| [Tested devices](concepts/tested-devices.md) | The phones, tablets and computers that pass null3D's device tests, with the browser, the GPU path and the date of each. |
| [Quality presets, dynamic resolution and frame budgets](concepts/quality-presets.md) | Low to Ultra; pixel-ratio caps; the calibration of a first run; switching presets; the frame-budget governor; quality events for sketch code. |
| [Quality preset tables](concepts/quality-preset-tables.md) | Each preset's starting devices, GPU path caps, calibration rules and settings. |

### Drawing a frame

| Page | What it covers |
| --- | --- |
| [Color management](concepts/color-management.md) | Linear working space; sRGB hex colors and linear arrays; texture color spaces; HDR color; exposure and tone mapping; transparent canvases. |
| [Materials, pipelines and transparency](concepts/materials.md) | Built-in materials; shader variants; pipeline warm-up; why a new combination of shader features costs a build; alpha modes; the transparent pass and its sort; weighted and moment blending. |
| [Lighting](concepts/lighting.md) | Light types, units and exposure; clustered forward shading; ambient and hemisphere lights; lights as objects and in scene passes. |
| [Sky, fog and environment light](concepts/environment.md) | Environment maps, reflection probes and the light probe grid; sky and physical-sky backgrounds; fog and volumetric fog; time of day. |
| [Shadows](concepts/shadows.md) | Cascades that stay still as the camera turns and blend where they meet; contact shadows where small objects touch the ground; the shadow atlas of spot and point lights; update rates and filtering per preset; bias settings and the scene units they assume. |
| [Render layers](concepts/render-layers.md) | 32-bit layer masks that choose which cameras draw which objects and instance batches. |
| [The render graph](concepts/render-graph.md) | Declared reads and writes; automatic order; transient memory; validation errors; the text dump. |

### Large scenes

| Page | What it covers |
| --- | --- |
| [Large worlds and precision](concepts/large-worlds.md) | Cell-relative positions and per-frame camera-to-cell offsets; reversed depth; largeWorld mode; batch origins; floating-origin geometry. |
| [Culling](concepts/culling.md) | How the engine skips what no view sees: frustum culling on each GPU path, whole grid cells, and occlusion culling behind opaque objects. |
| [Levels of detail](concepts/lod.md) | LOD groups; levels that meshes made in code plan on the job workers; generated LODs; cluster patches; staged downloads; per-instance selection; small-object hiding. |

### Effects after the scene

| Page | What it covers |
| --- | --- |
| [The post-processing chain](concepts/post-processing.md) | The passes after the scene: ambient occlusion, capsule shadows, reflections, custom effects, depth of field, motion blur, bloom, exposure, outlines and the final pass's tone mapping. |

## Guides

### Working with agents

| Page | What it covers |
| --- | --- |
| [Working with AI agents](guides/agents.md) | Installing the null3D skills in Claude Code, claude.ai and other agent tools; prompts that build a new scene or port a project; docs by ID; the test loop; the MCP server and the in-page inspector. |

### Performance and loading

| Page | What it covers |
| --- | --- |
| [Performance guide](guides/performance.md) | Measuring; the frame budget on computers, phones and tablets; common causes of slow frames and their fixes. |
| [Phones and tablets](guides/phones.md) | Pixel-ratio caps; memory budgets; heat; testing on real devices. |
| [Loading screens and warm-up](guides/loading-screens.md) | The progress loader and its phases; determinate and indeterminate bars; sub-bars for work that runs at the same time; the download list; preload; onProgress; loads one after another; failure, retry and reset; accessibility; tests; scene.warmUp; shader files that load up front; later texture groups; a reduced first map; the calibration at a game's first run; upload budgets; frames that upload without drawing; switching presets behind a loading screen. |
| [Shaders that load on first use](guides/first-use-shaders.md) | The features whose shaders download on first use, which createEngine's preload takes. |
| [A fast start](guides/start-time.md) | Where a page's start goes, on a simulated phone link and on real phones; a budget model with the rates to plan it; compression, cache headers, the compiled core and HTTP/2 on the host; the early core script; what the engine does while the core downloads; downloads of the first view and of the rest, residency groups and progressive first maps for the textures that the first view does not need or needs at less detail; reading a model's materials once; the calibration of a first run; pipelines on phones; testing and measuring a start, with bench start and on an Android phone. |

### Shaders and rendering

| Page | What it covers |
| --- | --- |
| [The AAA look](guides/aaa-look.md) | Every rendering technique for the AAA look: what each one does, when a scene uses it and the setting that turns it on; what the presets turn off; what the engine does not have; and what a browser cannot run. |
| [Custom shaders](guides/custom-shaders.md) | WGSL in sketch code; shader errors; surface functions; full shaders; functions that shaders share; uniforms, textures and typed materials; hot reload. |
| [Custom passes and render targets](guides/custom-passes.md) | Custom effects and tone curves in WGSL; declaring passes; reading and writing named textures; layer masks; reflections and a water recipe; full-screen passes, a soft outline glow and effects that read textures. |
| [Baked light data](guides/baked-light-data.md) | Baked light outside the engine: a probe grid is one JSON file, and a light map is a small metadata file with binary radiance and direction payloads beside it. The page lists the members, the loading calls, the engine's own bake and the faults that the loader names. |
| [Multiple views](guides/multiple-views.md) | Split screens and picture in picture with scene.createView: a camera and a rectangle of the canvas, drawn after the camera's view in the same frame; per-view culling; the cost of each view. |

### Pages and UI

| Page | What it covers |
| --- | --- |
| [HTML UI around the scene](guides/ui-overlays.md) | HTML UI on the page; labels that follow objects; GUI panels. |
| [3D scenes on content pages](guides/content-pages.md) | Product and marketing pages: the fallback pages, stills until the scene has built and calibrated, a corner progress indicator, a speed check on weak devices, pausing off screen, scroll-driven cameras, second visits, crashes and tests. |
| [Accessibility](guides/accessibility.md) | What the canvas tells assistive technology; keyboard use; reduced motion; pausing; loading and errors. |
| [Video textures](guides/video-textures.md) | engine.registerVideo on the page and textures.fromVideo in the sketch; frame sizes and the upload budget; browser limits. |

### Game systems

| Page | What it covers |
| --- | --- |
| [Using a physics library](guides/physics.md) | Running Rapier or cannon-es in the sketch worker; copying transforms. |
| [Using null3D with a deterministic simulation](guides/deterministic-simulation.md) | The maths entry a simulation may import; createMath with an exact math library; input, picking and physics that decide a result stay out of the sketch; createEngine's input option; a camera that the player aims from recorded input. |
| [Sound in a scene](guides/audio.md) | Sound that follows the scene with @null3d/sound: beds whose level the scene sets, sources at places, groups of many sources, and events. |

### Testing and debugging

| Page | What it covers |
| --- | --- |
| [Testing your sketch](guides/testing.md) | Hold mode; image tests; reading results; frames that stay the same on every run; browser tests of a whole app; readiness marks for timing tools; a very large scene on a software renderer. |
| [Debugging](guides/debugging.md) | Error codes; the in-page inspector; the MCP server; the render-graph dump; common failures. |

### Building and shipping

| Page | What it covers |
| --- | --- |
| [The asset pipeline (the `assets` command)](guides/assets-pipeline.md) | optimize, convert, pack-orm, normal-from-bump, masks, env, impostor, pad, audit; LODs; texture compression; blockers and stored trees; budget reports; texture budget files. |
| [Ship only the shaders you draw with](guides/shader-builds.md) | Recording the permutation words that your pages draw with, building only their shader builds, and shipping a subset of the GPU paths. |
| [Deploying](guides/deploying.md) | Headers on common hosts; HTTP/2; asset caching; size budgets. |
| [Choose the devices that your game supports](guides/choose-devices.md) | Test your game on real devices; name its browsers; exclude devices on Google Play and the App Store; let the player choose the quality. |
| [Add null3D to an existing website](guides/existing-websites.md) | Build the engine and sketch as static files, load them from a page your site builds, start the downloads from its head, pass state, handle navigation, record the shader list and choose the isolation header. |
| [Offline play](guides/offline-play.md) | Cache a null3D game's files in a service worker so it plays with no network, using the file list that a production build writes. |
| [Desktop apps with Electron](guides/electron.md) | Ship a null3D game in an Electron app, with the isolation headers that let the engine run on worker threads. |

### Add-ons

| Page | What it covers |
| --- | --- |
| [Building an add-on](guides/add-ons.md) | One package with one entry; claim a namespace and the plugin interface range; import only the public entry points; compile the shaders on both paths; name a page; run the check. |
| [Car paint](guides/car-paint.md) | An example add-on you copy: a paint material over the clear coat, with glinting metal flakes that stop shimmering, panel seams that follow the pixel, and an optional carbon weave with direction-dependent shine. |
| [Lens kit](guides/lens-kit.md) | An example add-on you copy: one look for the camera's marks: a grade, a sharpening, a vignette, film grain, color fringes, an anamorphic streak read from bloom, and a speed blur. |
| [In-world screens](guides/screens.md) | An example add-on you copy: displays painted on an OffscreenCanvas in the sketch, with a refresh rate for each screen, uploads of only the changed rectangles, an LCD look that changes with distance, a boot glitch, and clicks mapped back to the canvas's coordinates. |

## Cookbook

| Page | What it covers |
| --- | --- |
| [Cookbook](cookbook/index.md) | Recipes for one common task each: selection, cameras, characters, loading, sky and effects, screens, and hiding what walls hide. |

## Shaders

| Page | What it covers |
| --- | --- |
| [Surface functions](shaders/surface-functions.md) | The surface record; normals for the diffuse light and the sky's light; occlusion counted once; uniforms and textures; reflections; transmission; light through thin surfaces; clear coat and sheen; vertex-offset functions; the coverage of a shadow caster and where its lookup reads; a material's own lobe; values per row of a batch; second texture coordinates, pixel position and instance index. |
| [Built-in shader inputs](shaders/builtins.md) | Camera, time, object and instance values available to custom shaders, with the camera's and the object's matrices and ids. |
| [Shader library and imports](shaders/library.md) | The WGSL modules that ship with the engine: math, noise, color, lighting, fog, vertex, depth and signed distance helpers, and how to import them. |
| [WGSL rules for portable shaders](shaders/wgsl-rules.md) | The three shared language features; optional features; flat interpolation; a warning for atomic compare-exchange; limits budget; rules the build cannot check. |

## Porting from three.js

| Page | What it covers |
| --- | --- |
| [Porting from three.js](porting/threejs-overview.md) | A port is a rewrite; the limits a port meets; the porting workflow; what gets faster; what needs rewriting. |
| [three.js to null3D mapping](porting/threejs-mapping.md) | Every three.js API a port is likely to meet, with its null3D equivalent. |
| [The render loop, threads and the DOM](porting/threejs-loop-and-threads.md) | What moves to the sketch worker; what stays on the page; messages. |
| [Porting materials and textures](porting/threejs-materials.md) | Parameter-by-parameter conversion; color spaces; approximations. |
| [Porting shaders: GLSL, onBeforeCompile and TSL](porting/threejs-shaders.md) | GLSL to WGSL; three.js built-ins to engine built-ins; worked examples. |
| [Porting post-processing](porting/threejs-postprocessing.md) | EffectComposer passes and pmndrs effects to post.set settings; ShaderPass to post.addEffect; three.js tone mappings to custom tone curves. |
| [Porting React Three Fiber](porting/react-three-fiber.md) | Canvas, useFrame, drei helpers; keeping React for the page UI. |
| [Unsupported three.js features](porting/threejs-unsupported.md) | three.js features with no null3D equivalent, with workarounds. |
| [Verifying a port](porting/verification.md) | Parity images per camera view; performance comparison; the WebGL2 path; phones. |

## API

### Page and sketch

| Page | What it covers |
| --- | --- |
| [Page API: createEngine](api/engine.md) | createEngine options and start errors; memory; the material table; capabilities and mode; pausing, detaching, failures, measuring, captureFrame, messages, pointer lock, swapping the scene and destroy. |
| [Sketch API: defineSketch and the context](api/sketch.md) | The context object: the start data, scene, assets, materials, geometry, textures, input, time, engine, quality, post, render, page, ui, debug; the callbacks; the options, with the download list. |
| [Messages between sketch and page](api/page.md) | page.post and page.onMessage in the sketch; engine.postToSketch and engine.onSketchMessage on the page; start data that the setup reads as ctx.data. |

### Scene and objects

| Page | What it covers |
| --- | --- |
| [Scene](api/scene.md) | Creating objects; models and copies; find; multiple views of one scene; the active camera; the material override; capsule shadows; the lighting report and check; warmUp. |
| [Objects and transforms](api/objects.md) | Setters and getters; parents; flags; destroy; pointer events. |
| [Cameras](api/cameras.md) | Perspective and orthographic cameras; a perspective camera's focal length; lens shift; screenToRay; worldToScreen; layers. |
| [Lights](api/lights.md) | Directional, point, spot, hemisphere, ambient, rectangle and tube lights; shadow options. |
| [Sky, environment and fog](api/environment.md) | The background and sky; the environment map; reflection probes; the light probe grid; fog and volumetric fog; time of day. |
| [Geometry](api/geometry.md) | Generators of common shapes; extra shapes in @null3d/geometry; meshes from arrays; morph targets; vertices that change; levels of detail that meshes plan on the job workers; vertex formats; large meshes. |
| [Materials](api/materials.md) | standard, unlit, shader, shadowCatcher; every option. |
| [Material layers](api/material-layers.md) | Specular reflection, transmission, diffuse transmission, subsurface, clear coat, sheen, iridescence and anisotropy. |
| [Ground blending (@null3d/engine/ground)](api/ground.md) | groundPicture and groundedMaterial: rocks, walls and roots that wear the ground's own maps near their foot, so moss and grass climb them and no hard line shows where they meet the ground. |
| [Textures](api/textures.md) | loadTexture options; KTX2 files; fromData; fromImageBitmap; fromCanvas; fromVideo; fromPass. |
| [Assets](api/assets.md) | loadGltf, registerGltfExtension, loadTexture, loadImageBitmap, loadLut, lutFromData, starMapFromData, loadEnvironment, environmentFromData, builtinEnvironment, skyEnvironment, loadCubemap, loadLightProbeGrid, loadLightMap, lightProbeGridFile, loadJson, loadBinary, preload, onProgress, cache. |
| [Animation](api/animation.md) | The animator; play, crossFade, clip weights, start times, 1D blends, layers, joint masks, additive clips, joint overrides and look-at, events; property animation of lights, cameras and materials, glTF's KHR_animation_pointer; morph weights. |

### Sprites, points, lines and vertex draws

| Page | What it covers |
| --- | --- |
| [Sprites](api/sprites.md) | createSprites; world and screen size modes; atlases. |
| [Points](api/points.md) | createPoints; size attenuation; textures. |
| [Lines](api/lines.md) | createLines; strips, loops and pairs; pixel and world widths; dashes; lit lines. |
| [Draws from a vertex count](api/vertex-draws.md) | scene.createVertexDraw: a custom material and a vertex count with no mesh data, the vertex and instance index in the shader, a bounds sphere, and helpers that wrap positions around the camera. |

### Interaction

| Page | What it covers |
| --- | --- |
| [Input](api/input.md) | Pointer, keyboard, touch and gamepad; action maps; pointer events on objects. |
| [Raycasting and spatial queries](api/raycast.md) | raycast, raycastAny, raycastAll, raycastBatch, overlap queries, pointer events on objects. |
| [Labels that follow objects](api/ui.md) | ui.trackLabel in the sketch; engine.labels.bind on the page. |
| [Controls (@null3d/controls)](api/controls.md) | Orbit and map controls; fly and first-person controls, with pointer lock; drag, rotate and scale gizmos. |

### Rendering and quality

| Page | What it covers |
| --- | --- |
| [Post-processing API](api/post.md) | post.set for tone mapping, exposure and a camera's EV100, automatic and local exposure, bloom, ambient occlusion, screen-space reflections, depth of field, outlines, color grading tables and controls, the vignette, sharpening and temporal anti-aliasing; custom effects with post.addEffect, custom tone curves, and still views. |
| [Render graph API](api/render.md) | render.addPass for scene passes, reflection passes, full-screen passes and compute passes of your own WGSL that write into textures; half and quarter render sizes; the outline mask as an input; switching and removing passes; render.dumpGraph. |
| [Quality API](api/quality.md) | quality.preset, quality.set, quality.setPreset, the calibration, the frame-budget governor, budgets for a sketch's own systems, quality events. |
| [Debug drawing and views](api/debug.md) | debug.line, box, sphere, arrow, axes, grid, frustum, light and skeleton; debug.view, the light-map views and the lit channels, debug.cullingSpheres, the ?view switch and add-on views; the light-map switches and the debug start option; debug.probePixel; debug.shadowCamera; the in-page inspector and engine.inspect. |
| [Stats overlay and frame measurement](api/stats.md) | The stats overlay, its cards and figures; debug.frameStats and @null3d/engine/stats; engine.measure and its frame metrics; the memory figures and GPU time. |

### Utilities

| Page | What it covers |
| --- | --- |
| [Time](api/time.md) | dt, time.now, fixed steps. |
| [Math helpers](api/math.md) | vec3, quat, mat4 and color on plain arrays; math.clamp, lerp, damp and a random generator that hold mode seeds; the maths entry and createMath for a deterministic simulation. |

### Add-on packages

| Page | What it covers |
| --- | --- |
| [Wind (@null3d/wind)](api/wind.md) | createWind: one field of air that plants, flags, smoke and water read, from an analytic wind of place and time with traveling gusts, long gusts and pushes, held in a grid that follows the camera. |
| [Particles (@null3d/particles)](api/particles.md) | createParticles: emitters, bursts and sub-emitters; closed-form GPU motion; soft particles; flipbooks made in code. createLeaves: leaves that settle, float and blow away. createHeatShimmer: air that wobbles over hot ground, roofs and fire. |
| [Impostors (@null3d/impostors)](api/impostors.md) | createImpostors: far objects as camera-facing cards that blend the three stored views nearest the camera and light from baked normals; mergeFarGeometry: one mesh per far grid cell. |
| [Terrain (@null3d/terrain)](api/terrain.md) | createTerrain: a height field drawn as a camera-centered quadtree of blocks, lit per pixel from baked normals, with a height-blended splat surface, full material maps for each layer, wide variation and wet ground, and heightAt and normalAt for placing objects. |
| [Grass (@null3d/grass)](api/grass.md) | createGrass: tufts of bent blades over a ground, placed by integer hashes, built in a compute pass on WebGPU with the sun's shadows, swaying in the wind add-on's field, with a share for each quality preset. |
| [Gaussian splats (@null3d/splats)](api/splats.md) | createSplats: SPZ files, streamed chunk files and KHR_gaussian_splatting models drawn as Gaussian splats, with detail levels, a budget that follows the preset and the GPU path, and a soft mix with meshes. |
| [Cloth (@null3d/cloth)](api/cloth.md) | createCloth: flags, awnings, laundry, curtains, sails, bunting and ropes that move in the wind, solved on the job workers near the camera and bent in the vertex shader far from it. |
| [Water (@null3d/water)](api/water.md) | createWater: a river and a lake from one shape, with waves that the current carries, ripples, caustics, foam, rain rings, waves and foam that objects push and that keep their state, a soft shore that reads the scene's depth or the shape's bed, a reflection whose cadence follows the preset, and createUnderwater for the view from below the surface. createWaterfall: a fall from a river's lip, with spray and mist. createOcean: an open sea of spectra transformed on the GPU, which also reads a state grid and breaks on a shore with a wash that dries. |
| [Sound (@null3d/sound)](api/sound.md) | createSound and connectSound: loops, groups and one-shots placed in the scene, played with the browser's audio and driven from the sketch on the audio thread. |
| [three.js looks (@null3d/three-compat)](api/three-compat.md) | Reinhard and Cineon tone curves for post.set, and an outline with three.js OutlinePass's glow, pulse and blurred edge. It runs no three.js code. |

### Building add-ons

| Page | What it covers |
| --- | --- |
| [Add-on feature descriptions](api/features.md) | One description for an add-on's render work: the frame point, the reads and writes, the callbacks, the outputs with neutral defaults, the lighting slots, the order band and the view mask. |
| [Add-on feature draws](api/feature-draws.md) | scene.addFeatureDraw turns a draw feature description into a draw of your WGSL, your vertices, your uniforms and the description's sort place, on both GPU paths and in every thread mode; scene.addFeatureInstances repeats that shape once for each row of a batch. |
| [Add-on feature effects](api/feature-effects.md) | post.addFeatureEffect turns a full-screen feature description into a pass of your WGSL over the scene's color, at the resolve point, on both GPU paths and in every thread mode, and draws it only while the feature is ready. |
| [Add-on instance draws](api/feature-instances.md) | scene.addComputeInstances draws a capacity of instances from your own buffer, with a count that the GPU writes, on WebGPU, and an instance batch that the CPU fills on WebGL2. |
| [Tasks on the job workers](api/tasks.md) | runTask: an add-on's code and WebAssembly on the job workers; shared memory; ordering with the frames; failures. |

## Command-line tool

| Page | What it covers |
| --- | --- |
| [The `null3d` command](cli/null3d.md) | create, upgrade, shot, replay, timed scripts, test, bench frames, bench start, mcp, check-addon, lighting-report, assets (including masks, lightmap, uv-audit, impostor, pad and audit), shaders record, shaders verify. |

## Errors

| Page | What it covers |
| --- | --- |
| [Error codes](errors/index.md) | Every EngineError code with its cause and fix. |
