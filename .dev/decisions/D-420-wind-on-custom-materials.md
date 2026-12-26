# D-420: Wind on custom materials

Status: decided by the owner, and built. Wind stays a custom material's vertex offset, and custom materials gain the standard material's cut-out features. The owner ruled that wind per vertex is the trees' default; the branch-pose path was measured and removed. The fluid wind is an add-on of its own, `@null3d/wind`. Task: M3-V2, M3-V7, M3-V10, M3-V15.

Summary: Wind stays a custom material's vertex offset, and custom materials gain alpha to coverage, the alpha hash, distance fades and a masked shadow caster. The trees sway per vertex at every preset: branch poses were measured and set aside. The fluid wind is an add-on of its own, which the plants and other readers sample.

## Question

How does wind reach masked leaf cards without losing their edges, fades and shadows, and which method moves the trees?

## Rule

A custom material keeps the standard material's cut-out features, and the wind is a vertex offset on it. The method that draws fastest at the look the owner accepts wins; a preset may switch only when its figure holds the frame ceiling ([D-241](D-241-vegetation-foundation.md)).

## Data

**Why custom materials lose their cut-out features.** Custom materials build into the standard material's lit template (`crates/null3d-shaders/shaders.toml`, `[shaders.lit]`), but they leave out several of its builds:

- The template has `ALPHA_COVERAGE`, `SAMPLE_MASK`, `ALPHA_HASH` and `LOD_FADE` builds, and custom materials build none of them. Their levels and distance bands switch at once, and `materials.shader` refuses `alphaToCoverage` and the `'hash'` mode with E1217.
- A custom material's shadow caster builds (`caster_variant` in `crates/null3d-shaders/src/material.rs`) have no fragment stage, so a masked custom material casts its whole shape. Its motion builds cut no holes either ([D-140](D-140-motion-vectors.md)).
- `ROW_VALUES` is kept apart from `ALPHA_COVERAGE` and `ALPHA_HASH` (`APART` in `crates/null3d-gpu/src/drawlist.rs`). A batch with row colors or values therefore tests a plain cutoff, for the standard material too.
- A vertex offset's `VertexInput` holds the position, the normal, two sets of texture coordinates and the row, but not the vertex color.

## Decision

1. **Wind on custom materials, which keep their cut-out features.** Wind stays a custom material's vertex offset, as [D-117](D-117-showcase-features-before-1-0.md) has it. Custom materials gain:
   - alpha to coverage and the alpha hash;
   - fades between levels and at the edges of distance bands;
   - a masked shadow caster that runs the material's alpha;
   - motion builds that cut the material's holes.

   Batches with row values may also take alpha to coverage and the hash. `VertexInput` gains the vertex color for wind data. The coverage and hash builds go only to WGSL that sets or reads the surface's alpha, as transmission's builds do. This holds build time and size. The task measures build time and shader file size with and without them.

## The choices the design left open

The owner settled the design's open questions that still hold, as the design recommended.

- **The trees' wind method.** The trees sway per vertex at every preset. M3-V10 measured branch poses beside it, and the owner set them aside ([below](#wind-by-branch-poses-built-and-measured)).
- **Wind in Creek.** The owner requires the Creek showcase to show wind on its plants. The trees sway and the grass and shrubs move. A still valley does not meet the bar.

## Wind by bones

This section says what wind driven by bones takes in null3D, and whether it is better.

**What it is.** Each tree has a skeleton of branches. A pass computes each branch's pose once per frame, and each vertex follows its branch.

**What null3D needs.** The core needs no skinning of instance batches. The plants' code runs an H1 compute pass ([D-240](D-240-compute-passes.md)), with its fragment form on WebGL2. The pass writes each near tree's branch poses into a texture, for this frame and the last. The leaf and bark materials' vertex offsets then read their branch's pose with `textureLoad`. Three engine changes make this sound, and M3-V3 builds them:

- A vertex offset reads a compute pass's output in every build that runs it: the main, shadow caster, motion and pick builds.
- The render graph orders such a pass before every pass that draws the material, the shadow views included. No shadow then shows the last frame's pose.
- The motion builds' call for the last frame can tell that it is that call (`lastFrame`), so it reads the last frame's poses. D-140 counts uniforms and row values as unchanged since the last frame, so they cannot tell it.

**What it gains.**

- **Less vertex work:** the sway is computed once per branch, not once per vertex in each pass that draws the tree. Those passes are the main view, the motion pass (which runs the offset twice), each shadow cascade and the reflections.
- **Branches that react:** branches can hold state, so they spring back after a gust and give way to a character.

**What it does not gain.**

- Shadows of moving trees still redraw every frame, as Epic's docs say for Unreal.
- Unreal's main reasons, cluster bounds and its rasterizer, do not apply to null3D's renderer.
- Leaf flutter, grass and small plants stay per vertex in either design.

No source gives phone figures for either method on the web. So M3-V10 builds branch poses beside the per-vertex wind of M3-V7 and measures both on a Mac, the iPad and an S24-class phone. The owner then picks the trees' default from the figures.

## Wind by branch poses, built and measured

M3-V10 built the pass that "Wind by bones" asks for, measured it beside the per-vertex sway, and
removed it on the owner's ruling.

**What a page gave it.** A page made the pass for a variant with `plantPoses`. It gave the pass the copies of that variant that the scene places. It also gives the most of them that stand within
the sway distance at once. In each frame the page chooses a slot for each copy inside the distance. It also
sends the pass the trees' places and normal matrices. The pass writes an instance header, the
field's settings and one row of pose texels for each slot. The leaf and bark offsets read the turn
of their own branch, from the row of their copy's slot. A copy without a slot therefore stands
still. A device that keeps no 16-bit float target draws no poses, and the plants keep the
per-vertex sway.

**The spring.** A branch's turn follows the steady sway through a spring, whose rate grows with the
branch's level. The pass keeps its state across runs, as the wind grid's pass does. A branch
therefore reads the turn and the speed of the run before. A gust leaves the branch lagging and
overshooting, and the branch settles after the air stops. The pose table keeps two states too, so
the motion pass reads the frame before's pose and a leaf keeps its motion data.

**What stays per vertex.** The trunk's cantilever bend and the leaves' flutter stay in the offset in
either method. The two methods therefore differ only in the branch turns. The pass reads the air
once at the tree's base and turns the whole tree from it. The per-vertex method reads the air at
each vertex.

**What it does not gain.** Moving branches redraw their shadows every frame, as they do per vertex.
Leaf flutter, grass and small plants stay per vertex. The pass adds a compute dispatch and a small
upload in the frame. A page pays those beside the vertex work that it saves.

**The pictures.** Four tests draw the pose method on WebGPU, compatibility mode and WebGL2: the
grove through the pose materials at two hold times, its motion view, and a still that borrows the
per-vertex method's reference. The nine reference pictures pass in all 12 runs of
`CI=1 bun run test:images -g "vegetation-poses"`. The spring test also reads the pose pass live, so
it shows a branch turning on after the air stops and settling back. The owner's ruling removes the
pass, so these four tests and their nine references are deleted with it.

**The owner's ruling.** The owner ruled that wind per vertex is the trees' default, with no
preset switch, and that the branch-pose path is removed. The figures below measure
both methods on the same grove, and they are the comparison that led to the ruling. A preset may
switch only when its figure holds D-241's frame ceiling.

**Guides from a loaded machine.** These single runs were taken while other sessions used a Mac, so
they direct the work and are not the record's figures. The grove was dense, as the page's measurement
places it. The quarter-scale rows drew with the sun's shadows off.

| Device, path, preset | Frame, per vertex (ms) | Frame, poses (ms) | Vertex view, per vertex (ms) | Vertex view, poses (ms) |
| --- | --- | --- | --- | --- |
| Mac, WebGPU, High | 6.75 | 6.62 | 3.87 | 2.85 |
| Mac, WebGL2, Medium | 15.05 | 17.71 | - | - |
| iPad, WebGPU, Low | 6.14 | 6.62 | 4.49 | 5.56 |
| iPad, WebGPU, Medium | 33.91 | 34.93 | 6.24 | 6.30 |
| iPad, WebGPU, High | 43.36 | 44.68 | 6.48 | 6.18 |
| iPad, compatibility, Low | 6.40 | 6.38 | - | - |
| iPad, compatibility, Medium | 38.01 | 51.74 | - | - |

A Mac's vertex view is where the method saves the most, at High: 3.87 ms against 2.85 ms. Its
opaque pass reads 2.92 against 1.41 ms. At Low on the iPad, few trees stand inside the eight meter
sway distance. The pass's own work then costs more than the branches save, so the pose method is
slower. The compatibility mode rows at Medium came from unpaired pages of the cancelled first plan.
They are guides only, and the record's runs place the methods in turns.

**The record's runs.** A Mac, the iPad Pro 13 and the Galaxy S25 ran both methods in turns at each
preset and path. The Galaxy S25 stands in for the S24 class, by the owner's ruling. The run's WebGL2
and compatibility pages drew Medium's settings above Medium, so their rows stop there. Each figure is the median GPU
time per frame over five seconds, after a three second settle. The vertex view is the same page at a
quarter of the render scale with the sun's shadows off. Its frame then follows the vertex work that
the two methods differ in. A Mac ran with the machine to itself. The iPad and the S25 are cloud
sessions, whose heat and refresh rate are not controlled. Their rows are close comparisons in turns,
not tight budgets. The run files are the `vegetation-poses` runs `20261031-021631` on a Mac and
`20261031-020718` on the iPad and the S25, which main's commit `cbdd718e4` holds in the tested-devices
folder.

| Device and path | Preset | Frame, per vertex (ms) | Frame, poses (ms) | Vertex view, per vertex (ms) | Vertex view, poses (ms) |
| --- | --- | --- | --- | --- | --- |
| Mac, WebGPU | Low | 4.52 | 4.13 | 3.41 | 3.80 |
| Mac, WebGPU | Medium | 4.33 | 4.52 | 3.74 | 4.13 |
| Mac, WebGPU | High | 4.72 | 5.11 | 4.00 | 3.87 |
| Mac, WebGPU | Ultra | 4.85 | 5.18 | 4.13 | 4.13 |
| Mac, compatibility | Low | 4.33 | 4.46 | - | - |
| Mac, compatibility | Medium | 4.46 | 4.46 | - | - |
| Mac, WebGL2 | Low | 7.82 | 10.47 | 2.41 | 3.95 |
| Mac, WebGL2 | Medium | 14.44 | 16.84 | 2.60 | 6.71 |
| iPad, WebGPU | Low | 6.14 | 6.62 | 4.49 | 5.56 |
| iPad, WebGPU | Medium | 33.91 | 34.93 | 6.24 | 6.30 |
| iPad, WebGPU | High | 43.36 | 44.68 | 6.48 | 6.18 |
| iPad, WebGPU | Ultra | 43.90 | 47.54 | 5.95 | 6.22 |
| iPad, compatibility | Low | 6.56 | 6.89 | - | - |
| iPad, compatibility | Medium | 37.98 | 38.69 | - | - |
| Galaxy S25, WebGPU | Low | 25.69 | 25.89 | 13.96 | 14.71 |
| Galaxy S25, WebGPU | Medium | 328.53 | 335.15 | 26.61 | 26.87 |
| Galaxy S25, WebGPU | High | 379.06 | 508.56 | 26.97 | 25.46 |
| Galaxy S25, WebGPU | Ultra | 405.93 | 548.08 | 26.21 | 25.40 |
| Galaxy S25, compatibility | Low | 25.76 | 25.85 | - | - |
| Galaxy S25, compatibility | Medium | 406.06 | 372.97 | - | - |

The S25's frames at Low sit near its 30 Hz display's period, and the higher presets run far past
it, so the runner marks its timings unreliable; its rows compare the methods in turns only, and the
pick does not rest on them.

The iPad's and the S25's WebGL2 pages give the CPU time of the busiest thread instead of a GPU time.
It does not separate the methods: 1.24 to 3.47 ms on the iPad and 0.71 to 0.99 ms on the S25, across
both methods and both presets. A Mac's WebGL2 timer gives the answer there.

**What the figures say.** The pose method wins in some cells and loses in others, and the figures do
not support a preset switch. On a Mac's WebGPU at Low its frame is 4.13 ms against 4.52 ms, 8.7
per cent faster, while its vertex view is 11.5 per cent slower. At High its vertex view is 3.87 ms
against 4.00 ms, 3.3 per cent faster, while its frame is 8.3 per cent slower. Its frame is 4.6 to
8.3 per cent slower at a Mac's other WebGPU presets. On the iPad its frames are 1.9 to 8.3 per
cent slower, and its vertex view is 23.9 and 1.0 per cent slower at Low and Medium, 4.6 per cent
faster at High and 4.6 per cent slower at Ultra. The S25's rows are marked unreliable, and they
show no more: its vertex view is 5.4 and 1.0 per cent slower at Low and Medium, and 5.6 and 3.1
per cent faster at High and Ultra. The compatibility mode rows in a Mac's run read the same
figure twice, within its timer's steps. On WebGL2 the pose method is clearly slower: 34 and 16.6
per cent on the frame, and 63.6 and 158 per cent in the vertex view.

The WebGL2 form explains its own cost. It draws one fragment for every pose texel. Each of the two
texels that hold a branch's turn recomputes the whole ancestor chain, with a spring step at each
ancestor. A branch of depth four therefore pays eight integrations and its texture reads for each of
the two texels. The grove's four variants then cost the 1.3 to 2.6 ms that the WebGL2 vertex views
show. A history pass also keeps three copies of the table on WebGL2 and copies one state in each
run. That is small beside the fragment work.

**Why the posing lost.** The look review found the pose method's motion better: boughs bend and
spring instead of the canopy sliding. Its cost and its softening did not carry the pick. Its two
wins sit inside the noise of the devices it was measured on, and its cost is clear wherever many
trees stand near the camera or the WebGL2 form runs. Its pictures also carried about a quarter less
leaf-edge energy at both holds, and its WebGL2 grove moved about a quarter as much a frame as the
other two paths. The branch-pose pass, its two shaders, its plan, its spring test and its picture
tests and references are removed, so the per-vertex offset is the trees' only path,
and the trees' own figures above are the ceiling that each preset keeps.

## Options rejected

- **A vertex-offset hook on the standard material.**
  - It would be a second API for what custom materials' vertex offsets already do.
  - Leaves need custom shading anyway: crown-bent normals, crown occlusion and a tint per leaf.
  - The row-value exclusion would still take alpha to coverage away from batched trees.
- **Skinning of instance batches in the core.** Each row of a batch would get its own joint palette, through the skin, caster, motion, fade and row-value builds of both paths. It is a large core change for what an H1 pass and a vertex offset give.
- **One sine sway for each tree.** It loops visibly, and viewers judge wind by its frequencies and amplitudes.
- **The wind field inside a plant add-on.** A page with flags and smoke but no plants would then need that add-on for its wind. [Fluid wind is an add-on of its own](#fluid-wind-is-an-add-on-of-its-own) gives the reasons.

## Addendum: how custom materials cut their shape

M3-V2 built this record's cut-out features. The owner's focus holds the build time and the shader
files' sizes. So the work keeps a custom material's builds as few as it can. These
are the choices the task left open, and the reasons for them.

- **The alpha in the WGSL gates the builds.** The compiler of custom materials looks for `.alpha` in
  a material's tokens. Only such a material builds alpha to coverage, the alpha hash, their sample
  mask, and a shadow caster that runs the surface's alpha. A material with a vertex offset gains a
  motion build that runs it too; one without an offset has no motion build, so the motion pass cuts
  no holes of its own. A coverage-only material that moves by its object's transform therefore
  writes motion in its holes: the generic motion build tests no coverage function, since the motion
  pass has no light to give it. A material whose WGSL never names the alpha keeps the builds it had,
  plus the fading level of detail's. A development build refuses `alphaToCoverage` and the `hash`
  mode for such a material with E1217; a production build does not, and draws it at the cutoff,
  with the `hash` mode as the mask mode and no alpha to coverage. This mirrors the rule for
  `transmission`, whose builds only WGSL that sets it has.
- **A coverage function stays the caster's own hook.** A material that declares `fn coverage` casts
  that function's shape, which reads the light's view. The two hooks agree: the feature that marks
  a material for the renderer is set by either, and the coverage wins where both exist. The
  impostor cards declare both, and their coverage samples the crown from the side that the light
  sees.
- **The caster and the motion test the cutoff.** A shadow map holds one depth for each pixel, and
  the motion target holds one value. Neither can hold a share of them. A masked custom material's
  caster and motion therefore test the surface's alpha against the material's cutoff, and against
  the alpha hash where the material tests it. Alpha to coverage keeps its fade in the camera's view
  alone. Those builds bind no copy of the camera's depth, so a surface that reads the depth with
  `sceneDepth` or `sceneDistance` reads the stand-in there, 0 and the far plane, and cuts another
  shape in its shadow.
- **One feature marks the material for the renderer.** `feature::CASTER_COVERAGE` is set from the
  compiled WGSL, for the surface's alpha or for a coverage function, and the frame builders read it
  before they choose a custom caster or a custom motion build. The feature word's 32 bits are all
  taken, so the surface's alpha does not add a bit of its own: the coverage flag already says that
  the caster and the motion cut their shape, and this task widens what sets it. A material without
  it casts its mesh's whole shape, as it did before.
- **WebGPU runs the caster's fragment stage.** The custom template takes `depthFragment` for a
  material that names the alpha or a coverage. The engine's masked caster templates do the same. Its
  prepass keeps no fragment stage, since a prepass that drops pixels is no prepass. WebGL2 needed no
  change: its depth pass always compiled the template's fragment shader.
- **The depth and motion layouts reach the fragment stage.** A masked custom material's caster
  and its motion build run the surface function in a fragment stage, and that function reads the
  material's custom values, the table that holds its uniforms and its texture layers. The depth
  layout and the motion layout showed that texture to the vertex stage alone, because only a
  vertex offset had read it. A textured or a uniform-driven material therefore failed to build
  its caster's pipeline with E1408 on WebGPU, while a leaf of plain values built. Both layouts
  show the texture to the fragment stage too, where the bind group already held it.
- **The masked builds give the surface the same inputs.** A masked custom material's caster, and
  its motion build where it has a vertex offset, run the surface function, so they give it the
  inputs that
  [Surface functions](../../docs/shaders/surface-functions.md#cut-out-shapes) documents. Several
  faults broke that. The caster wrote no object matrices into `object`, though its vertex stage
  passed them. It placed the fragment in the shadow map's pixels, where the surface reads the
  camera's. The motion build passed the mesh's normal, not the world's. And the motion build never
  set `frontFacing`. Both also read the light where the surface reads the camera's `viewDirection`.
  The built-in `camera` and `frame.resolution` were the shadow view's and the shadow map's.
  The surface now sees the scene camera's view-projection, view, projection, near and far, target
  size and eye in light views, carried in the shadow frame. The frame's uniform data grows by 96
  bytes, and `FRAME_UNIFORM_BYTES` rises from 992 to 1,088. The caster fills the object's matrices,
  places the fragment in the camera's pixel, and reads the camera's place for `viewDirection`. The
  motion build passes the world normal and the face it draws. A surface that reads any of them
  therefore cuts the same holes in its shadow and its motion as where it shades. The
  `custom-surface-inputs` test compares a card whose alpha reads all of them against the same card
  without them, in the shadow and in the motion view. A shadow caster draws the triangles that face
  away from the light, so `frontFacing` and the side that `normal` faces can be the caster's own, as
  the surface docs say. A caster and a motion build bind no copy of the camera's depth, so a surface
  that reads `sceneDepth` or `sceneDistance` still cuts another shape there, as the docs now say.
- **Row values keep the mask's own test.** `ROW_VALUES` is no longer kept apart from
  `ALPHA_COVERAGE` or `ALPHA_HASH` in `APART`. The frame builder also stops exempting a batch's
  rows from the mask's own test. So a batch's rows test a mask by the cutoff, by coverage or by the
  hash, for every material. A tree drawn in a batch now takes alpha to coverage.
- **`VertexInput.colors` costs one attribute.** A vertex offset reads the mesh's vertex color, which
  the compiler grants only to WGSL that names it. The material then needs a mesh with colors, and
  nothing else pays for it. The field is `colors`, so it does not read as the surface input's
  `vertexColor`, whose value the row color multiplies.

The cost of the work, measured on this branch:

- **The engine's start and feature files.** `surface_place` builds the surface input's code for a
  custom material's masked caster and motion builds, under the custom def alone, so an engine lit
  build carries none of it. The start's files still grow, for the material gating that reads the
  compiled WGSL and the custom template's depth stage. The engine's own builds rose too: a batch
  whose rows bring values now takes its mask's own test, so the lit templates build each mask
  family over the row bit. The shader build budget rises with them
  ([Implementation notes](../implementation-notes.md#the-count-the-manifest-may-not-pass)).
- **A custom material's builds.** A material that names the alpha gains the builds of coverage, the
  hash and the sample mask, each of which picks up the template's other bits, and the masking of
  its caster and motion. The Vite plugin's build time and the page's module grow for such a
  material, and not for one that never cuts its shape.

### Measured

The Vite plugin's build time is the time its shader compiler takes for one custom material,
measured through `compileWgsl`, 5 runs after a warm-up:

| Material | Before | After |
| --- | --- | --- |
| a surface function that never names the alpha | 4,071 ms, 144 builds | 6,531 ms, 240 builds |
| a leaf: vertex offset, surface with alpha (and the vertex color after) | 4,999 ms, 177 builds | 18,178 ms, 625 builds |

The build counts do not depend on the machine's load: the landing's compiler builds the same 240 and 625 variants. A compile of the same two materials took 9,113 ms and 22,719 ms in a busy window there, so the times follow the load. Two things raise a material's builds. The
fading level of detail's builds double every material's shading builds, because they load with the
material's first use. Alpha to coverage, the alpha hash and their sample mask then multiply the
builds of a material that names the alpha, and its caster and motion gain the mask's test. The
figures for the manifest's count and the start's files sit in
[Implementation notes](../implementation-notes.md#the-count-the-manifest-may-not-pass) and
[D-14](D-14-js-budget.md).


## Fluid wind is an add-on of its own

The M3 plan measures fluid-simulation wind, settable by preset and adjusted by the governor. The
owner ruled that the wind is an add-on of its own, which the plants read. The reasons:

- Plants are not the wind's only readers. The plan also gives the field to dust, smoke and rain in
  the particles add-on (M3-V17), and to flags and water surfaces, which M3-V14 times. The battle
  demo's flags read it too, because M3-V12 moves each demo's own wind formula to the field.
- It passes [D-173](D-173-addon-hooks.md) ruling 4's test, because other add-ons build on it.
- A page pays nothing for a feature that it does not use ([D-54](D-54-addon-modules.md)). A game
  with flags and smoke but no plants must not need a plant package to get wind.
- A split before the API freezes in M4 breaks no page. The same split after the freeze
  would.

The cost is one more package to publish, version and document. The grass depends on the wind
add-on, and [D-173](D-173-addon-hooks.md) gives the rule for one add-on that depends on another.

| The wind add-on, `@null3d/wind` | Its readers |
| --- | --- |
| The analytic field of place and time. It is the whole field on the lowest tier, and the far field and the grid's inflow on every tier | The grass's blades, which read the field at their roots (M3-V8) |
| The grid that follows the camera, the solver and the fixed step | The demos' plant material, which reads the field per vertex (`examples/lib/sway.ts`) |
| The base wind, gusts and pushes at a point | The engine's particles, which read the field once for each particle |
| The one sampling function, in the wind add-on's own WGSL namespace (M3-D8) | Each reader's copy of that function, which the wind add-on's own test holds equal to it |
| Its feature's settings, budgets, governor steps and overlay row. Its budget is its own, not a share of the vegetation's | |

- The grass lists the wind add-on as a dependency, so one install gives grass that moves.
- Other readers take a plain input in the plan: the wind texture and its box. Examples are the
  particles add-on (M3-V17), water ripples and a flag. The page connects the two. A sample
  is one texture read through the box, so they need no code from the wind add-on and no dependency
  on it. M3-V14 times that read.
- The engine changes stay engine hooks that any add-on may use, such as M3-V13's compute passes that
  keep their state between frames.
- M3-V15 builds the wind add-on, and M3-V16 declares the wind's feature in it.

## The wind add-on's cost and budget

The wind's own cost at each preset, and the rows and the budget that each preset proposes, are in
[D-283](D-283-fluid-wind-cost.md). That record is the plan's addendum for the fluid wind: it gives
the field's cost on a Mac, the iPhone 17 and the Galaxy S24, the readers on the grove, and what
each figure is, whether measured, modelled from measured parts or a bound. It also names the rows
that M3-V16 declares, and what the look runs and the owner's ruling still owe.

