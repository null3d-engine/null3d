# D-120: Planar reflections

Status: decided by the helper of M2-EX15, for the owner's review. Built: planar reflections are on main (`ea5cb60eb`). The owner ruled on the Medium preset's size; the review of the rest is pending. Task: M2-EX15.

Summary: `render.addPass({ kind: 'reflection', writes, plane })` draws the camera's view mirrored across a plane into a texture. The plane is the projection's oblique near plane, so nothing below it shows and no shader pays for the clip. The reflection draws the scene's background and the point and spot lights that it sees. A custom material reads the texture with `null3d::reflection::reflection_uv`. It sets the surface's `reflection`, which the engine lights in place of the environment's reflection. The presets draw it at a quarter, half, half and the whole render size, from Low to Ultra. In S1 on a Mac's GPU, it added 0.63 ms per frame at half size and 0.73 ms at full size on WebGPU, and 0.35 and 0.24 ms on WebGL2.

## Question

The showcase scenes need water that reflects its banks, and polished floors ([D-117](D-117-showcase-features-before-1-0.md)). Scene passes ([D-104](D-104-scene-passes.md)) can draw a mirror by hand, but with no clip plane, so whatever lies below the water shows in its reflection. They draw no sky either. How does a sketch declare a reflection, what does the reflection draw, how does a material read it, and what does it cost?

## Rule

- Nothing below the plane shows in the reflection, on all three GPU paths.
- A reflection looks as a mirror does: the sky and the environment's background are in it.
- One way to declare it, in the style of `render.addPass`. A port of three.js's `Reflector` and `Water` maps onto it.
- The reflection draws in every frame by default, with an option for one frame in N. It draws at half the render size by default, and each quality preset has a size.
- No allocation per frame while the camera moves ([AGENTS.md](../../AGENTS.md#hard-rules), hard rule 1).
- The code that a page downloads at its start grows as little as it can. Without reflections, the pipelined start takes 137.8 KB of 140 KB after Brotli.

## Options

### The declaration

| Option | What a sketch writes | Verdict |
| --- | --- | --- |
| A: a kind of pass, `render.addPass({ kind: 'reflection', writes, plane })`, read through `textures.fromPass` | One pass and one material | Chosen |
| B: a mesh or material option, such as `materials.standard({ reflection: { plane } })` | One material | Rejected. Each reflective material would need its own pass, and a standard material would need a new build bit for every map combination. Most of those builds load at the start |
| C: a mirrored camera that a scene pass draws from, with a clip plane option on scene passes | A camera, a pass and code that mirrors the camera each frame | Rejected. Each sketch would repeat the mirror's math, and the pass would lag the camera by a frame |

Option A reuses what scene passes have: `textures.fromPass`, `setPassEnabled`, `removePass`, `dumpGraph` and the graph's errors. It also keeps the rule that a pass never draws an object that shows its own texture, so the water never reflects itself. The pass follows the active camera, its lens and the canvas's shape, so it needs no camera of its own. Its texture follows the render size, a share of it each way, as ambient occlusion's targets do.

### The mirrored view

The view keeps positions relative to the camera, as the camera's view does. Its view matrix is the camera's after the reflection across the plane, with x turned around. The reflection alone reverses every triangle's winding. WebGPU fixes the front face in each pipeline, so every material would need a second pipeline. Turning x around reverses the winding again, and the image comes out mirrored across x. `reflection_uv` turns the screen's x around when it reads the texture, and on the HDR WebGPU path it turns the rows of v too, because that path draws the reflection straight into its target ([D-104](D-104-scene-passes.md#image-orientation)). three.js's `Reflector` makes the same image another way. Its virtual camera looks at the mirrored target with the mirrored up vector, which gives the same matrix.

Positions stay relative to the real camera, not to the mirrored one, for three reasons. The sun's shadow cascades take positions relative to the camera that fitted them. So shadows in the reflection fall in the right place. The cascade that a point reads is picked by its distance from that camera, which is how the cascades were fitted. And the view needs no grid cell of its own for the mirrored camera. The shaders' direction toward the camera reads the mirrored camera's place, which the frame's values give as a point. So highlights in the reflection are right.

The sky and cube backgrounds draw a box around the camera. The box stands around the frame's camera place, which is the origin for every other view, so only the reflection's box moves.

### The clip at the plane

| Option | Cost | Verdict |
| --- | --- | --- |
| A: an oblique near plane, the plane itself, in the projection matrix (Eric Lengyel's method, as three.js's `Reflector` uses) | None in any shader. Depth precision falls a little, which a mirror image does not show | Chosen |
| B: clip distances in the vertex shader | WebGPU's `clip-distances` is an optional feature, and WebGL2 has none | Rejected: no fallback on WebGL2 |
| C: a test and a discard in each fragment shader | A second build of every material that a reflection draws, and the discard turns off early depth tests on many GPUs | Rejected |

The engine draws with reversed depth, so the method changes the depth row of the projection. Depth is w less a multiple of the plane's value. A point on the plane has depth 1, the near plane, and the GPU clips points below the plane. The far plane passes through the far corner of the view that lies farthest along the plane's normal. So it clips nothing that the camera's own far plane keeps. The view's culling frustum comes from the same matrix, so the culling leaves out objects wholly below the plane too. Unit tests in `mirror.rs` check the mirrored camera and the clip on both lenses, against points on both sides of the plane.

The view draws nothing when the camera stands on the plane or below it, or when no part of the mirrored view lies in front of the plane. Its texture then keeps its last image.

### How a material reads it

| Option | Verdict |
| --- | --- |
| A: a library function, `reflection_uv(clip, offset)`, and a new field of the surface, `reflection` | Chosen |
| B: a standard material option that samples the texture | Rejected for 0.2, as option B of the declaration |
| C: the color in the surface's `emissive`, with `envIntensity: 0` | Rejected. The sketch would have to apply the Fresnel term itself, and the environment's diffuse light would go too |

A rippled surface reads the texture with `rippled_reflection(view_projection, position, normal, plane, reach)`. It takes the surface's normal and the plane's in the world, bounces the line of sight off the ripple, and finds where the flat mirror shows that light. So the reflection moves as far as a mirror that truly leans would move it, for any camera and any plane. `reach` is about how far the mirrored things stand from the surface, since a ripple moves a far thing further than a near one. A ripple may look past the mirror's picture, or down into the plane. A lookup a little past the border folds back into the picture, and the function also returns a share that falls to 0 further out. The environment's light fills the rest, so no border texel smears. A plain shift by the normal's tilt was rejected: it is right for one direction of the camera only. `reflection_uv` keeps an offset, to the right and down the screen, which every GPU path turns the same way.

`tests/image/reflections.spec.ts` compares a tilted normal with a mirror that leans, from three sides, on WebGPU, in compatibility mode with full-range and with 8-bit color, and on WebGL2.

The surface's `reflection` holds the light from the mirror direction in `rgb`, and in `a` its share of the environment's reflection. The engine's lighting mixes it into the radiance of the environment's specular term, before the split-sum terms weigh it. So the material's Fresnel, metalness and specular values apply, with or without an environment. Water at a normal angle reflects about 2% of the light, and at a low angle nearly all of it. The field exists only in custom materials' builds, so the shaders of other materials compute what they computed before. Roughness does not blur the reflection: the texture has one level. A blurred reflection would need a mip chain or a blur pass, as drei's `MeshReflectorMaterial` draws, and that can come later.

`reflection_uv` takes the point's clip position, from the `camera.viewProjection` that custom materials read.

### What the reflection draws

| Part | In the reflection | Why |
| --- | --- | --- |
| Objects, the sun and its shadows, the ambient light, the environment's light and fog | Yes | As in a scene pass |
| The background: color, texture, environment, cube map or sky | Yes | A mirror shows the sky. The background pass records in the reflection's opaque pass as in the camera's |
| Point and spot lights | Yes | Each camera view has a light grid of its own (below) |
| Ambient occlusion | No | It reads the camera's depth, which the reflection does not have |

The light grid lists each cluster's lights for a view, and a shader finds a point's cluster from the view's own matrix. Each camera view has its own grid, the reflection's included ([D-104](D-104-scene-passes.md#point-and-spot-lights-in-scene-passes)). The reflection's grid takes its planes from the reflection's own matrix. So a shader finds the right cluster, and the reflection draws the lamps that it sees. The camera's grid would find the wrong cluster through the reflection's matrix. Reading it right would need the camera's matrix in every view's values and a change to every lit shader. It would still miss the lamps by the banks that only the mirror sees.

The 8-bit path serves WebGL2 without float targets, and any page with `?hdr=off`. Compatibility mode with MSAA leaves it as soon as a sketch adds a reflection pass. On the 8-bit path, the reflection's texture holds tone mapped color, as a scene pass's does ([D-104](D-104-scene-passes.md#display-color-on-the-8-bit-path)). The material applies the tone curve again, so the reflected sky looks grayer there.

### Size and pace

A reflection draws the scene a second time, so its cost follows its pixels and what it sees. The option `scale` takes 1, 0.5 or 0.25 of the render size each way. Without it, the preset's `reflectionScale` sets it, and a change during play makes the texture again on the next frame. The option `every` draws the pass in one frame of N, the first included, through the view's own turns in the core: no sketch code runs per frame. The texture keeps its image between, so the reflection lags a moving camera by up to N - 1 frames. A view with its own size culls once, without occlusion culling, so the reflection does too.

The texture has the render size's share, and the engine makes it again when the render scale changes (`Size::Scaled` in the render graph). Each pixel of the texture maps to one of the pass, and a material reads it from 0 to 1 across. The reflection gets cheaper with the render scale. Governor steps come seconds apart, so making the texture again costs little: one new texture and new bind groups in that frame. A reflection that draws in one frame of N draws at once into a texture of a new size, which holds no image yet. Two other sizes are rejected:

- A texture of the canvas's size, whose top-left corner the pass draws into below a render scale of 1, as the scene's own targets do. The library function `reflection_uv` reads the whole texture, so the floor shows black at a render scale of 0.5 (the image test `reflection-scale-50`). Reading the corner in `reflection_uv` instead would give every material the render scale. A ripple's offset would also read past the corner's edge into texels that the pass did not draw.
- A texture of a share of the canvas's size, which the pass fills at any render scale. The reflection would then cost the same when the governor lowers the render scale, which it does exactly when the GPU is late.

## Data

GPU time per frame, S1 with 100,000 boxes and the water under them (`?reflection=half` or `full`), the camera orbiting so the reflection sees most of the swarm. MacBook Pro M5 Max, Chrome, through `bun run bench:run -- --scenes s1 --pages null3d-webgpu,null3d-webgl2 --runs 3 --seconds 10`, with a Mac's load at about 6. Medians of 3 runs:

| Reflection | WebGPU GPU ms | Change | WebGL2 GPU ms | Change | Draw calls, WebGPU and WebGL2 | Busiest thread CPU ms, WebGPU and WebGL2 |
| --- | --- | --- | --- | --- | --- | --- |
| None | 2.13 | | 3.40 | | 2 and 3 | 1.64 and 1.73 |
| Half size | 2.76 | +0.63 | 3.75 | +0.35 | 5 and 7 | 1.67 and 1.87 |
| Full size | 2.86 | +0.73 | 3.64 | +0.24 | 5 and 7 | 1.91 and 2.09 |

The runs of one page spread by about 0.15 ms, so on WebGL2 half and full size cost the same within the noise. S1's boxes are small, so most of the reflection's cost is the second culling and the vertices of the boxes it sees, which do not shrink with its size. The reflection's pixels cost little on a Mac's GPU. Phones have far less fill rate, so the size matters more there: the cloud phone check below measures it.

The benchmark page passes only a fixed list of switches to its sketch, and `reflection` is on it. The draw calls show whether the switch reached the sketch: without the reflection they stay at 2 and 3.

**Cloud phone check, a rough guide.** BrowserStack Automate ran the check at ea5cb60eb on the Galaxy S25 and the Pixel 9. They ran the reflection image tests and the device runner's `reflection` plan. The plan plays S1 with 100,000 boxes, with no water and with the water's reflection at a quarter and at half size. It runs 3 rounds of 10 measured seconds, in turns within one session. Both phones chose Low. The runs: `20261009-031016-checks` and `20261009-032055-reflection`.

- The 9 reflection image tests passed on both phones, on WebGPU, compatibility mode and WebGL2.
- WebGPU GPU time per frame, the median of the 3 runs' medians:

| Phone | No reflection | A quarter | Half |
| --- | --- | --- | --- |
| Galaxy S25 (Adreno 830), Chrome 152 | 13.14 ms | 21.92 ms (+8.78) | 22.02 ms (+8.88) |
| Pixel 9 (Mali-G715), Chrome 152 | 11.30 ms | 13.96 ms (+2.66) | 14.09 ms (+2.79) |

- On the S25, the reflection's own passes took about 3.4 ms at either size. The second culling took 0.59 ms more and the mirrored scene 2.69 ms. The copy that turns the image upright took 0.07 ms at a quarter and 0.13 ms at half. The rest of the change, 5.4 ms, came in the main pass, which grew from 8.39 to 13.76 ms. That is the water's own material over much of the screen, which every size pays.
- On the Pixel 9, the mirrored scene took about 1.25 ms at a quarter and 2.3 ms at half. Mali's passes overlap, so the passes' times do not add up to the frame's.
- One S25 run at a quarter size measured 15.37 ms, with every pass faster: the GPU's clock changed during it. The median of the three runs leaves it out.
- WebGL2 has no GPU timer on either phone. Every WebGL2 page drew a frame each 33.3 ms, with and without the reflection. That is the S25's 30 Hz display and half the Pixel 9's 60 Hz. The draw calls went from 3 to 7.

Half size costs more than 2 ms on the S25: 8.9 ms against no reflection, and about 3.4 ms in the reflection's own passes. But a quarter costs within 0.1 ms of half on both phones. In S1, the reflection's cost follows the swarm's 100,000 boxes and the water's shading, not the reflection's pixels. So a quarter would save almost nothing in this scene. A scene with fewer, larger objects would show more of the pixels' share.

**The owner's ruling.** Medium keeps the reflection at half size. A rule set before the check would have moved Medium to a quarter, since half size costs more than 2 ms on the S25. A quarter saved only 0.1 ms on both phones: 22.0 against 21.9 ms on the S25, and 14.1 against 14.0 ms on the Pixel 9. On the S25 most of the cost is the water's own shading, about 5.4 ms, not the reflection's passes, about 3.4 ms. A smaller reflection does not touch the shading. So a preset draws the reflection smaller only where a quarter size saves at least 1 ms on a phone.

The water's shading cost on phones is a known item for the Creek scene. Its water covers much of the screen, as S1's does, so the shading, not the reflection, sets its cost there.

Allocation, `bun run bench:allocation --reflection`, S1 with 100,000 boxes and the reflection under them, the camera orbiting, on a Mac (Chrome): every place within its budget on both paths. On WebGPU the sketch worker took 318 bytes per frame and the render worker 708. The replay took 335 bytes, 137 more than without the reflection. The browser returns an encoder object for each of the reflection's three passes, about 46 bytes each: its culling, its scene, and the copy that turns its image upright. The check allows 64 bytes per pass with `--reflection`, as it allows bloom's and the custom effects' passes. On WebGL2 the sketch worker took 403 bytes per frame and the render worker 150, within their budgets with no allowance.

Size, `bun run build:check-size` against the branch's base after Brotli: the page's start file grew 42 bytes, for the preset row, and the sketch worker's 99 bytes, for the reflection's branch of `render.addPass`. The render worker's shrank 20 bytes. So the pipelined start grew about 0.12 KB, to 137.9 KB. `render.addPass` returns the pass at once, so its code cannot load on first use. Two choices keep the growth small. The option lists that only development checks read live in those checks, which release builds leave out. One core call, `addPass`, adds both kinds of pass. Without them the start grows by 0.3 KB. The core's generated glue, which no start counts, grew 2.0 to 2.3% for that call's arguments and `setReflectionScale`. The WebAssembly files grew 0.5%.

GPU check, `bun run bench:gpu-check` against the branch's base: not judged, as the branch changes the benchmark pages (the `reflection` switch). Every shader that S4 and S6 draw with is the same as the base's, byte for byte. The lit shaders of materials without a surface function must keep their text. A change as small as a value that becomes a variable moves S4 at High from 2.57 to 2.86 ms per frame. S4 draws no background, so its GPU work is the same. Three runs gave S4 at High +12.8%, +5.8% and +7.5%, and at Medium -6.0%, +0.2% and -2.4%. S6 moved by -2.3% to +3.9%. Each figure stays below the check's line of 25% and 0.3 ms, and the two presets move in opposite ways, so the runs show noise.

Image tests: `reflection-mirror`, `reflection-water` and `reflection-quarter` on WebGPU, compatibility mode and WebGL2, with references on a Mac's GPU and on SwiftShader. `reflections.spec.ts` checks that each box's reflection hangs below it on its own side, and that the magenta box below the plane never shows. With the clip turned off on purpose, that check failed on all three paths.

## Mirrors draw no depth prepass

Where the preset or an effect draws the depth prepass, a reflection used to draw one too. It then drew every opaque object twice. On Island at 30 s, on WebGL2 at High, the mirror's list held 4.9 million triangles in one count, and the mirror drew 8.8 million.

A mirror now draws each object once. Its objects keep their shader builds and take a pipeline that writes depth. That pipeline also draws where the depth is equal, so of two surfaces at one depth the later one shows, as it does after a prepass. The picture is the same to the pixel, which `mirror-prepass.spec.ts` checks on the three GPU paths, with masked leaves, see-through panes, sprites, a sky, fog and two boxes in one place. An opaque custom shader that uses `discard` or writes its own depth is the exception: a prepass draws another depth than its pixels have, so the mirror shows it right only without one.

- No pass reads a mirror's depth before its opaque pass. Ambient occlusion, contact shadows, bounce light and screen-space reflections read the camera's.
- WebGL2 builds no program for it, since only the depth state differs. WebGPU builds one more pipeline from the same shader for each kind of opaque object, in scenes that have a mirror and a prepass. The mirrors keep the prepass until those pipelines are built.
- Without the prepass, a mirror can shade a pixel more than once. A mirror at half size has a quarter of the pixels and all the vertices, so the vertices weigh more there than in the camera's view.
- A phone's GPU sorts the objects into tiles before it shades. A second pass over the vertices also fills its tile lists twice, so a mirror with many triangles should gain more there than on a desktop. Many phone GPUs drop hidden opaque pixels themselves, but masked leaves hinder that. This is an expectation from how these GPUs work, not a measurement.

`?mirror-prepass=on` draws the prepass in mirrors again, to compare the time.

## Decision

Options A throughout: a reflection pass, an oblique near plane, and the surface's `reflection` read through `reflection_uv`. Presets: Low draws the reflection at a quarter of the render size each way, a sixteenth of its pixels, since phones start on Low and their fill rate is low. Medium and High draw it at half size, as the task asked. Ultra, which only desktops start with, draws it whole: on a Mac it cost 0.1 ms more than half size. By the owner's ruling (above), a preset drops the size only where a quarter saves at least 1 ms on a phone.

## Consequences

- Code: `crates/null3d-render/src/mirror.rs` (the plane, the mirrored view and the oblique projection), `view.rs` (mirror views, sizes as a share of the render size, and turns), `frame.rs` (the mirrored view's values, `pace_views`, the background in mirror views), `frame_graph.rs`, both builders, `crates/null3d-wasm/src/lib.rs` (`addPass`, which adds scene and reflection passes in one call, and `setReflectionScale`), `packages/engine/src/scene/render.ts`, the preset table's `reflectionScale`, `lit.wgsl` (the surface's `reflection`), `lib/backdrop.wgsl` (the box around the frame's camera) and `lib/reflection.wgsl`.
- Docs: `api/render` (reflection passes), `shaders/surface-functions` (reflections), `api/materials`, `guides/custom-passes` (reflections and the water recipe), the shader library, the quality preset tables, and the mapping entries `reflector` and `ssr`.
- Skills: the develop skill's recipe 19, quick reference, shaders reference and task table, and the port skill's materials and post-processing notes.
- Tests: `mirror.rs` and `view.rs` unit tests, the reflection image tests and spec (which include the panel that reads the reflection's texture and must not show in it), the library test of `reflection_uv`, which gives each GPU path its own row order, and `--reflection` in `bench:allocation`.
- Known item: the water's shading costs about 5.4 ms of GPU time per frame on the S25 in S1, more than the reflection's passes. The Creek scene's water must be measured and made cheaper on phones.
